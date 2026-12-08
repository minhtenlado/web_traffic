"use client";

import { useEffect, useState } from "react";
import { Cpu, Timer, ShieldAlert, Settings2 } from "lucide-react";
import { useTrafficStore } from "@/lib/store";
import { SIGNAL_PHASES } from "@/lib/constants";
import { emergencyCommandFeedback, isControllerOnline, sendControllerCommand, TIMING_LIMITS, type TimingKey, type AxisPlan } from "@/lib/controller";
import { SectionCard, StatusBadge } from "@/components/shared/ui";
import { pcuStateInfo } from "@/lib/traffic-status";

const TIMING_LABELS: Record<TimingKey, string> = {
  green: "Xanh đi thẳng (hai trục)", yellow: "Vàng đi thẳng",
  left: "Xanh rẽ trái (hai trục)", allred: "Khoảng toàn đỏ",
};
const FUZZY_SET_NAMES_STATE4 = ["Thông thoáng", "Bình thường", "Đông xe", "Kẹt xe"];
const finiteOrNull = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : null;

/** Per-axis view of the Genio Fuzzy output; amounts are PCU when demandUnit is "pcu". */
function fuzzyAxis(fuzzy: any, key: "A" | "B") {
  const unit = fuzzy?.demandUnit === "pcu" ? "PCU" : "xe";
  const raw = fuzzy?.axisMembership?.[key];
  const membership = Array.isArray(raw) && raw.length >= 2 && raw.every((v: unknown) => typeof v === "number" && v >= 0 && v <= 1)
    ? raw as number[] : null;
  const names = Array.isArray(fuzzy?.inputSetNames) && membership && fuzzy.inputSetNames.length === membership.length && fuzzy?.fuzzyInputSets !== "state4"
    ? fuzzy.inputSetNames.map(String) : FUZZY_SET_NAMES_STATE4;
  return {
    unit, amount: finiteOrNull(fuzzy?.directionCounts?.[key]),
    state: pcuStateInfo(fuzzy?.axisState?.[key]),
    observed: finiteOrNull(fuzzy?.demandComponents?.observed?.[key]),
    predicted: finiteOrNull(fuzzy?.demandComponents?.predicted?.[key]),
    membership, setNames: names,
  };
}
const MODE_LABELS = { auto: "Tự động", manual: "Thủ công", setting: "Cài đặt tại mạch", emergency: "Khẩn cấp — toàn đỏ" };
const AXIS_PLAN_FIELDS: { display: keyof AxisPlan; controller: keyof AxisPlan; label: string; min: number; max: number }[] = [
  { display: "greenNS", controller: "greenEW", label: "Xanh thẳng Bắc–Nam", min: 5, max: 90 },
  { display: "greenEW", controller: "greenNS", label: "Xanh thẳng Đông–Tây", min: 5, max: 90 },
  { display: "leftNS", controller: "leftEW", label: "Xanh rẽ trái Bắc–Nam", min: 5, max: 30 },
  { display: "leftEW", controller: "leftNS", label: "Xanh rẽ trái Đông–Tây", min: 5, max: 30 },
  { display: "yellow", controller: "yellow", label: "Vàng", min: 2, max: 9 },
  { display: "allred", controller: "allred", label: "Toàn đỏ", min: 1, max: 9 },
];

function displayPhysicalAxes<T extends { greenNS?: number; greenEW?: number; leftNS?: number; leftEW?: number }>(plan: T) {
  return { ...plan, greenNS: plan.greenEW, greenEW: plan.greenNS, leftNS: plan.leftEW, leftEW: plan.leftNS };
}

export function SignalControl() {
  const signal = useTrafficStore((s) => s.signalState);
  const status = useTrafficStore((s) => s.controllerStatus);
  const setMode = useTrafficStore((s) => s.setSignalMode);
  const setDuration = useTrafficStore((s) => s.setSignalDuration);
  const next = useTrafficStore((s) => s.nextSignalPhase);
  const emergency = useTrafficStore((s) => s.emergencyStop);
  const clearEmergency = useTrafficStore((s) => s.clearEmergencyStop);
  const setFuzzyControlMode = useTrafficStore((s) => s.setFuzzyControlMode);
  const fuzzyControl = useTrafficStore((s) => s.fuzzyControl);
  const user = useTrafficStore((s) => s.user);
  const [axisPlan, setAxisPlan] = useState<AxisPlan>({greenNS:30,greenEW:30,leftNS:10,leftEW:10,yellow:3,allred:2});
  const fuzzy = useTrafficStore((s) => s.fuzzyStatus);
  const [pending, setPending] = useState("");
  const [message, setMessage] = useState("");
  const [emergencyMessage, setEmergencyMessage] = useState("");
  const [emergencyUi, setEmergencyUi] = useState<{ target: boolean; commandId?: string; confirmed: boolean } | null>(null);
  const [fuzzyControlPending, setFuzzyControlPending] = useState(false);
  const [values, setValues] = useState(signal.phaseDurations);
  // Store ticks each second, so online/freshness updates even without new telemetry.
  const tick = useTrafficStore((s) => s._tickCount);
  // Client-side enablement tolerates Edge/SSE fallback polling. The API checks
  // the current Firebase telemetry with a strict 3-second limit before enqueue.
  const online = isControllerOnline(status) && Date.now() - signal.timestamp * 1000 < 10_000;
  void tick;
  const phase = SIGNAL_PHASES.find((p) => p.id === signal.currentPhase);
  const localControl = signal.localControl === true;
  const readOnlyTelemetry = status?.readOnlyTelemetry === true || status?.controlEnabled === false;
  const commandChannelUnavailable = status?.commandChannelConnected === false || status?.remoteLease === false;
  const disabled = !online || readOnlyTelemetry || !!pending || localControl;
  useEffect(() => { setValues(signal.phaseDurations); }, [signal.phaseDurations.green, signal.phaseDurations.yellow, signal.phaseDurations.left, signal.phaseDurations.allred]);
  useEffect(() => {
    if (!pending || pending === "sending") return;
    const started = Date.now();
    const timer = setInterval(async () => {
      try {
        const response = await fetch(`/api/commands/${pending}`, { cache: "no-store" });
        if (response.ok) {
          const result = await response.json();
          setMessage(`${result.status}: ${result.message || 'Đang xử lý'}`);
          if (!["PENDING", "QUEUED"].includes(result.status)) {
            if (emergencyUi?.commandId === pending) {
              if (result.status === "APPLIED") {
                setEmergencyUi((current) => current?.commandId === pending
                  ? { target: current.target, confirmed: true } : current);
                setEmergencyMessage(emergencyCommandFeedback(emergencyUi.target, result.status, result.message));
              } else {
                setEmergencyMessage(emergencyCommandFeedback(emergencyUi.target, result.status, result.message));
                setEmergencyUi(null);
              }
            }
            setPending("");
          }
        }
      } catch {}
      if (Date.now()-started > 310000) { setPending(""); setMessage('Chưa có kết quả cuối. Kiểm tra trạng thái trước khi gửi lại.'); }
    }, 500);
    return () => clearInterval(timer);
  }, [pending, emergencyUi]);
  useEffect(() => {
    if (emergencyUi?.confirmed && (signal.mode === "emergency") === emergencyUi.target) setEmergencyUi(null);
  }, [emergencyUi, signal.mode]);
  async function run(action: () => Promise<string>) {
    setPending("sending");
    setMessage("");
    try {
      setPending(await action());
      setMessage("Đã gửi yêu cầu. Đang chờ STM32 xác nhận vào hàng đợi.");
    } catch (error) {
      setPending("");
      setMessage(error instanceof Error ? error.message : "Không gửi được lệnh");
    }
  }
  async function toggleEmergency() {
    const active = emergencyUi?.target ?? (signal.mode === "emergency");
    const target = !active;
    setEmergencyUi({ target, confirmed: false });
    setEmergencyMessage("");
    setPending("sending");
    setMessage("");
    try {
      const commandId = await (target ? emergency() : clearEmergency());
      setEmergencyUi({ target, commandId, confirmed: false });
      setPending(commandId);
      setEmergencyMessage(target ? "Đã gửi yêu cầu dừng. Đang chờ STM32 xác nhận." : "Đã gửi yêu cầu hủy dừng. Đang chờ STM32 xác nhận.");
    } catch (error) {
      setEmergencyUi(null);
      setPending("");
      setEmergencyMessage(error instanceof Error ? error.message : "Không gửi được lệnh khẩn cấp");
    }
  }
  async function changeFuzzyControlMode(mode: "AUTO" | "MANUAL_OVERRIDE") {
    setFuzzyControlPending(true);
    setMessage("");
    try {
      await setFuzzyControlMode(mode);
      setMessage(mode === "MANUAL_OVERRIDE"
        ? "Đã lưu yêu cầu ghi đè. Chờ Genio xác nhận tạm dừng Fuzzy trước khi chỉnh tay."
        : "Đã trả quyền AUTO cho Fuzzy. Genio sẽ xác nhận trước khi tiếp tục điều chỉnh.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Không đổi được quyền điều khiển Fuzzy");
    } finally {
      setFuzzyControlPending(false);
    }
  }
  const button = "rounded-lg border px-4 py-2 text-sm font-medium hover:bg-muted disabled:opacity-40 disabled:cursor-not-allowed";
  const fuzzyLabels: Record<string, string> = {
    APPLIED: "STM32 đã áp dụng", QUEUED: "Đang chờ STM32 áp dụng",
    SHADOW_READY: "Đang theo dõi · chưa gửi", READY_NO_MATERIAL_CHANGE: "Đang chạy · giữ thời lượng",
    WAITING_FOR_AUTO_MODE: "Chờ AUTO", WAITING_FOR_NEW_CAMERA_SAMPLE: "Chờ ảnh mới",
    WAITING_FOR_VALID_CAMERA_DATA: "Chờ đủ ảnh mới", STM32_OFFLINE: "STM32 mất kết nối",
    LOCAL_CONTROL_ACTIVE_OR_UNKNOWN: "Điều khiển tại mạch", GENIO_HEARTBEAT_STALE: "Genio heartbeat cũ",
    REMOTE_COMMAND_LEASE_EXPIRED: "Lease điều khiển hết hạn", WEB_COMMAND_PENDING: "Ưu tiên lệnh Web",
    RATE_LIMITED: "Đang giới hạn tần suất", COMMAND_QUEUE_UNAVAILABLE: "Không đọc được hàng lệnh",
    REJECTED: "STM32 từ chối kế hoạch", UNCERTAIN: "Chưa xác nhận kết quả",
    DISCONNECTED: "Mất UART", PLANNER_ERROR: "Planner lỗi",
    MANUAL_OVERRIDE: "Đã nhường quyền chỉnh tay",
    FUZZY_CONTROL_STATE_UNKNOWN: "Chưa xác minh quyền điều khiển",
  };
  const fuzzyStatusLabel = (fuzzy?.planStatus && fuzzyLabels[fuzzy.planStatus]) || fuzzy?.planStatus || "Chờ dữ liệu";
  const fuzzyStatusColor: "green" | "amber" = fuzzy?.planStatus === "APPLIED" ? "green"
    : fuzzy?.planStatus === "QUEUED" || fuzzy?.planStatus === "SHADOW_READY" || fuzzy?.planStatus?.startsWith("WAITING") ? "amber"
      : fuzzy?.planStatus?.startsWith("READY") ? "green" : "amber";
  const fuzzyFresh = !!fuzzy?.timestamp && Date.now() - fuzzy.timestamp * 1000 < 30000;
  const fuzzyControlMode = fuzzyControl?.mode || "AUTO";
  const fuzzyOverrideAcknowledged = fuzzyFresh && fuzzyControlMode === "MANUAL_OVERRIDE" && fuzzy?.controlMode === "MANUAL_OVERRIDE";
  const fuzzyOverrideConfirmed = fuzzyOverrideAcknowledged && fuzzy?.planStatus !== "QUEUED";
  const fuzzyOwnsAuto = signal.mode === "auto" && fuzzy?.autoEnabled !== false;
  const manualTimingBlocked = fuzzyOwnsAuto && !fuzzyOverrideConfirmed;
  const timingDisabled = disabled || signal.mode === "emergency" || manualTimingBlocked;
  // Fuzzy group A drives the STM32 NS phase, which the tabletop shows as the
  // east–west lamps (TD-032, displayPhysicalAxes). Label demand the same way.
  const situationLabels: Record<string, string> = {
    NORMAL: "Lưu lượng ổn định", BOTH_HEAVY: "Hai hướng đông",
    A_HEAVY: "Đông–Tây đông", B_HEAVY: "Bắc–Nam đông",
  };
  const situationLabel = fuzzy?.situation ? situationLabels[fuzzy.situation] || fuzzy.situation : "Chưa xác định";
  const fuzzyPlanQueuedOrApplied = ["APPLIED", "QUEUED"].includes(fuzzy?.planStatus || "");
  const fuzzyPlan = fuzzyPlanQueuedOrApplied ? fuzzy?.appliedPlan || fuzzy?.plan : null;
  const fuzzyCandidatePlan = !fuzzyPlanQueuedOrApplied ? fuzzy?.plan : null;
  const visibleFuzzyPlan = fuzzyFresh ? fuzzyPlan || fuzzyCandidatePlan : null;
  const liveStm32PlanId = online && typeof signal.planId === "number"
    && Number.isInteger(signal.planId) && signal.planId > 0 ? signal.planId : null;
  const liveSignalPlan = signal.protocol === 2 ? {
    greenNS: signal.phaseDurations.green, greenEW: signal.greenEW,
    leftNS: signal.phaseDurations.left, leftEW: signal.leftEW,
    yellow: signal.phaseDurations.yellow, allred: signal.phaseDurations.allred,
  } : null;
  const livePhysicalPlan = liveSignalPlan ? displayPhysicalAxes(liveSignalPlan) : null;
  return (
    <div className="space-y-5">
      <SectionCard title="Bộ điều khiển đèn STM32F105RCT6" icon={Cpu}
        action={<StatusBadge color={online ? "green" : "amber"} pulse={online}>{online ? "STM32: Online" : "STM32: Chưa có kết nối mới"}</StatusBadge>}>
        <div className="space-y-4">
          {localControl && <p className="rounded-lg border border-amber-500 p-3 text-sm text-amber-600">Điều khiển tại mạch — nhấn TỰ ĐỘNG (PC11) trên bo để trả quyền điều khiển cho Web. Dừng khẩn cấp vẫn có hiệu lực.</p>}
          <p className="text-lg font-semibold">{signal.timestamp ? MODE_LABELS[signal.mode] : "Chờ telemetry STM32"}</p>
          <p className="text-2xl font-bold">{phase?.name || "Chưa xác định pha"}</p>
          <p className="text-4xl font-mono">{!online ? "—" : signal.mode === "emergency" ? "STOP" : signal.hold ? "GIỮ PHA" : `${signal.countdown} s`}</p>
          {!online && <p className="text-sm text-amber-600">Trạng thái cũ không xác nhận đèn hiện tại. Các lệnh điều khiển đang khóa.</p>}
          {online && readOnlyTelemetry && commandChannelUnavailable && !localControl && <p className="text-sm text-amber-600">STM32 vẫn đang phản hồi qua UART; kênh nhận lệnh Web đang kết nối lại nên nút điều khiển tạm khóa.</p>}
          {online && readOnlyTelemetry && !commandChannelUnavailable && <p className="text-sm text-amber-600">Đang nhận telemetry UART ở chế độ chỉ đọc; mọi lệnh điều khiển vẫn bị khóa.</p>}
          <div className="flex flex-wrap gap-3">
            <button className={button} disabled={disabled || signal.mode === "emergency"} onClick={() => run(() => setMode("auto"))}>AUTO</button>
            <button className={button} disabled={disabled || signal.mode === "emergency"} onClick={() => run(() => setMode("manual"))}>MANUAL</button>
            <button className={button} disabled={disabled || signal.mode !== "manual" || !signal.hold} onClick={() => run(next)}>NEXT — chuyển pha</button>
          </div>
          <p role="status" className="text-sm">{message}</p>
        </div>
      </SectionCard>
      <SectionCard title="Thời lượng trên STM32" icon={Settings2}>
        <div className="grid gap-4 sm:grid-cols-2">
          {(Object.keys(TIMING_LIMITS) as TimingKey[]).map((key) => {
            const [min, max] = TIMING_LIMITS[key];
            return <div key={key} className="space-y-2 rounded-lg border p-3">
              <label htmlFor={`timing-${key}`} className="block text-sm font-medium">{TIMING_LABELS[key]} · hiện tại {signal.phaseDurations[key]} s</label>
              <div className="flex gap-2">
                <input id={`timing-${key}`} type="number" min={min} max={max} step={1} value={values[key]}
                  className="w-24 rounded border bg-background px-2" disabled={timingDisabled}
                  onChange={(e) => setValues({ ...values, [key]: Number(e.target.value) })} />
                <button className={button} disabled={timingDisabled || !Number.isInteger(values[key]) || values[key] < min || values[key] > max}
                  onClick={() => run(() => setDuration(key, values[key]))}>Gửi</button>
              </div>
            </div>;
          })}
        </div>
      </SectionCard>
      <SectionCard title="Kế hoạch riêng từng trục" icon={Settings2}>
        <p className="mb-3 text-sm">Kế hoạch đang áp dụng: {signal.planId || 0} · Xanh thẳng Bắc–Nam/Đông–Tây: {livePhysicalPlan?.greenNS ?? signal.greenEW ?? signal.phaseDurations.green}/{livePhysicalPlan?.greenEW ?? signal.phaseDurations.green} s · Rẽ trái Bắc–Nam/Đông–Tây: {livePhysicalPlan?.leftNS ?? signal.leftEW ?? signal.phaseDurations.left}/{livePhysicalPlan?.leftEW ?? signal.phaseDurations.left} s</p>
        <div className="grid gap-3 sm:grid-cols-3">
          {AXIS_PLAN_FIELDS.map(({ display, controller, label, min, max }) => {
            return <label key={display} className="text-sm">{label}<input type="number" className="ml-2 w-20 rounded border bg-background p-1" min={min} max={max} value={axisPlan[controller]} disabled={timingDisabled || user?.role !== "admin" || signal.mode !== "auto" || signal.protocol !== 2} onChange={(e) => setAxisPlan({...axisPlan,[controller]:Number(e.target.value)})} /></label>;
          })}
        </div>
        <button className={`${button} mt-3`} disabled={timingDisabled || user?.role !== 'admin' || signal.mode !== 'auto' || signal.protocol !== 2}
          onClick={() => run(() => sendControllerCommand({action:'set_plan',plan:axisPlan,planId:(crypto.getRandomValues(new Uint32Array(1))[0]%0xFFFFFF)+1,validUntil:Math.floor(Date.now()/1000)+300}))}>Gửi kế hoạch cho chu kỳ tiếp theo</button>
      </SectionCard>
      <SectionCard title="Khẩn cấp" icon={ShieldAlert}>
        <button className={`${button} bg-destructive text-destructive-foreground`}
          disabled={!online || readOnlyTelemetry || !!pending || (!!emergencyUi?.confirmed && (signal.mode === "emergency") !== emergencyUi.target)}
          aria-pressed={emergencyUi?.target ?? (signal.mode === "emergency")}
          onClick={toggleEmergency}>{(emergencyUi?.target ?? (signal.mode === "emergency")) ? "Hủy dừng khẩn cấp" : "Dừng khẩn cấp"}</button>
        {emergencyMessage && <p role="status" aria-live="polite" className="mt-3 text-sm text-amber-600">{emergencyMessage}</p>}
        {!online && <p className="mt-3 text-sm text-amber-600">STM32 chưa gửi trạng thái mới trong 3 giây; lệnh đèn đang khóa để tránh điều khiển theo dữ liệu cũ.</p>}
        {online && readOnlyTelemetry && commandChannelUnavailable && !localControl && <p className="mt-3 text-sm text-amber-600">STM32 vẫn phản hồi, nhưng kênh lệnh Web/Firebase chưa sẵn sàng. Lệnh khẩn cấp đang khóa cho đến khi lease được xác nhận.</p>}
        {online && readOnlyTelemetry && !commandChannelUnavailable && <p className="mt-3 text-sm text-amber-600">STM32 đang ở chế độ chỉ đọc; chờ đường điều khiển và heartbeat Genio sẵn sàng rồi thử lại.</p>}
        {emergencyUi?.confirmed && (signal.mode === "emergency") !== emergencyUi.target && <p className="mt-3 text-sm text-amber-600">Lệnh đã được STM32 xác nhận; đang chờ telemetry mới xác nhận trạng thái đèn.</p>}
      </SectionCard>
      <SectionCard title="Điều khiển thích ứng Fuzzy" icon={Timer}
        action={<div className="flex flex-wrap justify-end gap-2">
          <StatusBadge color={fuzzyFresh ? fuzzyStatusColor : "amber"} pulse={fuzzyFresh}>{fuzzyFresh ? fuzzyStatusLabel : "Dữ liệu cũ"}</StatusBadge>
          {fuzzy?.advisoryOnly && <StatusBadge color="amber">{liveStm32PlanId ? "Đề xuất mới chưa gửi" : "Chưa gửi kế hoạch mới"}</StatusBadge>}
        </div>}>
        {(fuzzyOwnsAuto || fuzzyControlMode === "MANUAL_OVERRIDE") && <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border/80 p-3">
          <div className="min-w-0 text-sm">
            <p className="font-medium">{fuzzyOverrideConfirmed
              ? "Đã nhường quyền cho chỉnh tay"
              : fuzzyControlMode === "MANUAL_OVERRIDE"
                ? fuzzyOverrideAcknowledged
                  ? "Đã dừng lệnh Fuzzy mới; đang chờ kế hoạch đã gửi kết thúc"
                  : "Đang chờ Genio xác nhận tạm dừng Fuzzy"
                : fuzzy?.controlMode === "MANUAL_OVERRIDE"
                  ? "Đang chờ Genio nhận lệnh trả quyền Fuzzy"
                  : "Fuzzy đang giữ quyền điều chỉnh khi STM32 ở AUTO"}</p>
          </div>
          {user?.role === "admin" && <button type="button" className={button}
            disabled={fuzzyControlPending || (fuzzyControlMode !== "MANUAL_OVERRIDE" && (!online || readOnlyTelemetry || localControl))}
            onClick={() => void changeFuzzyControlMode(fuzzyControlMode === "MANUAL_OVERRIDE" ? "AUTO" : "MANUAL_OVERRIDE")}>
            {fuzzyControlPending ? "Đang lưu..." : fuzzyControlMode === "MANUAL_OVERRIDE" ? "Trả quyền AUTO cho Fuzzy" : "Bật ghi đè thủ công"}
          </button>}
        </div>}
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-muted/40 px-3 py-2">
          <span className="text-sm font-medium">{fuzzyFresh ? situationLabel : "Đang chờ dữ liệu mới"}</span>
          <span className="text-sm text-muted-foreground">STM32 · {MODE_LABELS[fuzzy?.controllerState?.mode as keyof typeof MODE_LABELS] || MODE_LABELS[signal.mode]}</span>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          {([
            { key: "B", title: "Điểm nhu cầu · Bắc–Nam", value: fuzzy?.demandB },
            { key: "A", title: "Điểm nhu cầu · Đông–Tây", value: fuzzy?.demandA },
          ] as const).map((item) => {
            const axis = fuzzyAxis(fuzzy, item.key);
            return (
              <div key={item.key} className="rounded-lg border border-border/80 p-3">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs text-muted-foreground">{item.title}</p>
                  {fuzzyFresh && axis.state && <StatusBadge color={axis.state.color}>{axis.state.label}</StatusBadge>}
                </div>
                <div className="mt-1 flex items-baseline justify-between gap-2">
                  <span className="text-2xl font-semibold tabular-nums">{fuzzyFresh && item.value != null ? Number(item.value).toFixed(1) : "—"}</span>
                  {fuzzyFresh && axis.amount != null && <span className="text-sm text-muted-foreground">{axis.amount} {axis.unit}</span>}
                </div>
                {fuzzyFresh && (axis.observed != null || axis.predicted != null) && <p className="mt-1 text-xs tabular-nums text-muted-foreground">
                  Quan sát {axis.observed != null ? axis.observed.toFixed(1) : "—"} · Dự báo TCN {axis.predicted != null ? axis.predicted.toFixed(1) : "không dùng"}
                </p>}
                {fuzzyFresh && axis.membership && <div className="mt-2 grid grid-cols-4 gap-1" aria-label="Độ thuộc các tập mờ">
                  {axis.membership.map((mu, index) => <div key={index} title={`${axis.setNames[index]}: ${mu.toFixed(2)}`}>
                    <div className="h-1.5 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full bg-primary" style={{ width: `${Math.round(mu * 100)}%` }} /></div>
                    <p className="mt-0.5 truncate text-[10px] text-muted-foreground">{axis.setNames[index]} {mu > 0 ? mu.toFixed(2).replace(".", ",") : ""}</p>
                  </div>)}
                </div>}
              </div>
            );
          })}
        </div>
        {fuzzyFresh && fuzzy?.demandUnit === "pcu" && <p className="mt-2 text-xs text-muted-foreground">
          Đầu vào là tổng PCU của trục (N<sub>ref</sub> = {fuzzy?.demandNRef?.A ?? 100} PCU), {fuzzy?.fuzzyInputSets === "state4" ? "4 tập mờ: Thông thoáng · Bình thường · Đông xe · Kẹt xe" : "5 tập mờ"}; D = 0,7·quan sát + 0,3·dự báo.
        </p>}

        <div className="mt-4 grid gap-3 lg:grid-cols-2">
          {[
            { title: "Thời lượng đang chạy", plan: online ? livePhysicalPlan : null, badge: signal.planId ? `Kế hoạch #${signal.planId}` : "STM32" },
            { title: fuzzyPlanQueuedOrApplied ? "Kế hoạch Fuzzy" : "Đề xuất Fuzzy", plan: visibleFuzzyPlan ? displayPhysicalAxes(visibleFuzzyPlan) : null, badge: visibleFuzzyPlan ? `#${fuzzy?.planId ?? "—"}` : "Chưa có" },
          ].map((item) => (
            <div key={item.title} className="rounded-lg border border-border/80 p-3">
              <div className="mb-3 flex items-center justify-between gap-2">
                <h4 className="text-sm font-medium">{item.title}</h4>
                <span className="text-xs text-muted-foreground">{item.badge}</span>
              </div>
              <div className="grid grid-cols-2 gap-2 text-sm">
                <div className="rounded-md bg-muted/40 p-2"><span className="block text-xs text-muted-foreground">Xanh thẳng Bắc–Nam / Đông–Tây</span><span className="font-medium tabular-nums">{item.plan ? `${item.plan.greenNS ?? "—"} / ${item.plan.greenEW ?? "—"} giây` : "—"}</span></div>
                <div className="rounded-md bg-muted/40 p-2"><span className="block text-xs text-muted-foreground">Rẽ trái Bắc–Nam / Đông–Tây</span><span className="font-medium tabular-nums">{item.plan ? `${item.plan.leftNS ?? "—"} / ${item.plan.leftEW ?? "—"} giây` : "—"}</span></div>
              </div>
            </div>
          ))}
        </div>
      </SectionCard>
    </div>
  );
}
