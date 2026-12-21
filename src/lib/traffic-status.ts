import { CAMERAS, DIRECTIONS, TRAFFIC_LABELS, EDGE_TRAFFIC_LABELS, type TrafficLabelKey } from "./constants";

export const CAMERA_TTL_SECONDS = 45;
export const EDGE_TTL_SECONDS = 30;
export const EDGE_CAMERA_TTL_SECONDS = 45;
export const ACTIVE_CAMERA_IDS = CAMERAS.filter(c => c.aiInput).map(c => c.id);

/** Display-only congestion bands derived from a fresh vehicle count, not YOLO classes. */
export const VEHICLE_COUNT_LEVELS = [
  { id: 0, label: "Thông thoáng", min: 0, max: 10, range: "≤ 10 xe", color: "green" },
  { id: 1, label: "Bình thường", min: 11, max: 20, range: "11–20 xe", color: "cyan" },
  { id: 2, label: "Đông xe", min: 21, max: 40, range: "21–40 xe", color: "amber" },
  { id: 3, label: "Kẹt xe", min: 41, max: null, range: "≥ 41 xe", color: "red" },
] as const;

export type VehicleCountLevel = (typeof VEHICLE_COUNT_LEVELS)[number];

export function vehicleCountLevel(count: number | null | undefined): VehicleCountLevel | null {
  if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0) return null;
  return VEHICLE_COUNT_LEVELS.find(level => count >= level.min && (level.max === null || count <= level.max)) ?? null;
}

/** Evaluate matured vehicle-count forecasts and their count-derived traffic bands. */
export function evaluateVehicleCountForecast(points: Array<{ timestamp: number; actual: number; forecast: number }>) {
  const rows = points.flatMap(point => {
    const actualLevel = vehicleCountLevel(point.actual);
    const forecastLevel = vehicleCountLevel(point.forecast);
    if (!Number.isFinite(point.timestamp) || point.timestamp <= 0 || !actualLevel || !forecastLevel) return [];
    return [{ timestamp: point.timestamp, actual: point.actual, forecast: point.forecast,
      actualLevel, forecastLevel, labelMatch: actualLevel.id === forecastLevel.id }];
  });
  const countErrors = rows.map(row => row.forecast - row.actual);
  const classErrors = rows.map(row => Math.abs(row.forecastLevel.id - row.actualLevel.id));
  const labelMatches = rows.filter(row => row.labelMatch).length;
  return {
    rows,
    samples: rows.length,
    mae: countErrors.length ? countErrors.reduce((sum, error) => sum + Math.abs(error), 0) / countErrors.length : null,
    rmse: countErrors.length ? Math.sqrt(countErrors.reduce((sum, error) => sum + error * error, 0) / countErrors.length) : null,
    labelAccuracy: rows.length ? labelMatches / rows.length : null,
    meanLevelError: classErrors.length ? classErrors.reduce((sum, error) => sum + error, 0) / classErrors.length : null,
  };
}

export { EDGE_TRAFFIC_LABELS } from "./constants";

export function edgePayloadIsFresh(data: any, nowMs = Date.now()) {
  const generatedAt = Number(data?.generated_at);
  const now = nowMs / 1000;
  return data?.status?.online === true && Number.isFinite(generatedAt) && generatedAt > 0 &&
    now >= generatedAt && now - generatedAt <= EDGE_TTL_SECONDS;
}

/** Live Genio output is shown separately from the legacy, ten-vote traffic state. */
export function edgeCameraView(record: any, payloadFresh: boolean, nowMs = Date.now()) {
  const observedAt = Number(record?.observed_at);
  const now = nowMs / 1000;
  const hasTimestamp = Number.isFinite(observedAt) && observedAt > 0 && now >= observedAt;
  const ageSeconds = hasTimestamp ? now - observedAt : null;
  const status = String(record?.status || "").toLowerCase();
  const rawCount = Number.isInteger(record?.vehicle_count) && record.vehicle_count >= 0
    ? Number(record.vehicle_count) : null;
  const rawLabel = String(record?.label || "");
  const validRawLabel = EDGE_TRAFFIC_LABELS[rawLabel] ? rawLabel : null;
  const stability = record?.classification_stability || null;
  const stabilizationMode = ["disabled", "shadow", "display"].includes(String(stability?.mode))
    ? String(stability.mode) : "legacy";
  const stableState = String(stability?.stable_state || "");
  const stableLabel = stability?.data_status === "VALID" && stability?.data_valid === true &&
    EDGE_TRAFFIC_LABELS[stableState] ? stableState : null;
  const stableAt = Number(stability?.last_valid_timestamp);
  const stableAge = Number(stability?.observation_age_seconds);
  const stableFresh = payloadFresh && stabilizationMode === "display" && stableLabel !== null &&
    Number.isFinite(stableAge) && stableAge >= 0 && stableAge <= EDGE_TTL_SECONDS &&
    Number.isFinite(stableAt) && stableAt > 0 && now >= stableAt && now - stableAt <= EDGE_TTL_SECONDS;
  // A reused image may retain its result until expiry, but never advances observation time.
  const observationFresh = payloadFresh && hasTimestamp && ageSeconds !== null &&
    ageSeconds <= EDGE_CAMERA_TTL_SECONDS && ["fresh", "reused"].includes(status);
  const count = observationFresh ? rawCount : null;
  // Xe con quy đổi (PCE, xe con = 1) của ảnh mới nhất và hệ số cơ cấu k trong cửa sổ trượt.
  const rawPce = Number(record?.pce);
  const pce = count !== null && record?.pce != null && Number.isFinite(rawPce) && rawPce >= 0 ? rawPce : null;
  const rawMix = Number(record?.pce_mix?.k);
  const mixFactor = record?.pce_mix?.k != null && Number.isFinite(rawMix) && rawMix > 0 ? rawMix : null;
  const label = stabilizationMode === "display" ? (stableFresh ? stableLabel : null)
    : observationFresh ? validRawLabel : null;
  const effectiveObservedAt = hasTimestamp ? observedAt : stableFresh ? stableAt : NaN;
  const effectiveAge = Number.isFinite(effectiveObservedAt) ? now - effectiveObservedAt : null;
  const available = Number.isFinite(effectiveObservedAt) && (rawCount !== null || stableLabel !== null || validRawLabel !== null);
  const fresh = count !== null || label !== null;
  const pending = stability?.pending_transition;
  const stabilizationText = stabilizationMode !== "display" ? null
    : stability?.data_status === "STALE" ? "Nhãn ổn định đã cũ"
    : pending?.state ? `Đang xác nhận (${pending.count}/${pending.required} ảnh)`
    : "Chưa đủ ảnh xác nhận";
  return {
    available, fresh, count, pce, mixFactor, label, newObservation: observationFresh && status === "fresh", labelInfo: label ? EDGE_TRAFFIC_LABELS[label] : null,
    rawLabel: validRawLabel, rawLabelInfo: validRawLabel ? EDGE_TRAFFIC_LABELS[validRawLabel] : null,
    stableLabel, stableLabelInfo: stableLabel ? EDGE_TRAFFIC_LABELS[stableLabel] : null,
    stableConfidence: Number.isFinite(stability?.stable_confidence) && stability.stable_confidence >= 0 && stability.stable_confidence <= 1 ? Number(stability.stable_confidence) : null,
    stabilizationMode, stabilizationStatus: stability?.data_status || "UNKNOWN", stabilizationText,
    pendingTransition: pending || null, observedAt: Number.isFinite(effectiveObservedAt) ? effectiveObservedAt : null,
    ageSeconds: effectiveAge, status,
    labelSource: typeof record?.label_source === "string" ? record.label_source : null,
  };
}

export function cameraView(record: any, nowMs = Date.now()) {
  const now = nowMs / 1000;
  const observed = Number(record?.last_update);
  const fresh = record?.status === "ONLINE" && Number.isFinite(observed) && observed > 0 &&
    now >= observed && now - observed <= CAMERA_TTL_SECONDS &&
    (record?.valid_until == null || Number(record.valid_until) > now);
  const aggregation = record?.aggregation;
  const label = record?.mapped_label as TrafficLabelKey;
  const votes = Object.values(aggregation?.counts || {});
  const validVotes = aggregation?.window_size === 10 && aggregation?.sample_count === 10 &&
    votes.length === 5 && votes.every(v => Number.isInteger(v) && Number(v) >= 0) &&
    votes.reduce<number>((sum, v) => sum + Number(v), 0) === 10;
  const ready = fresh && validVotes && aggregation?.status === "READY" &&
    aggregation?.label === label && !!TRAFFIC_LABELS[label];
  const count = fresh && Number.isFinite(record?.count) && record.count >= 0 ? Number(record.count) : null;
  const text = ready ? TRAFFIC_LABELS[label].text : !record ? "Chưa có dữ liệu AI" :
    record.status === "ERROR" ? "Lỗi thu thập" : !fresh ? "Chưa có dữ liệu mới" :
    aggregation?.status === "TIE" ? "Chưa rõ (hòa phiếu)" :
    `Đang thu thập ${aggregation?.sample_count ?? 0}/10`;
  const cls = ready ? TRAFFIC_LABELS[label].cls : record?.status === "ERROR" ? "red" : "cyan";
  return { fresh, ready, label: ready ? label : null, count, text, cls,
    aggregation: fresh ? aggregation : null };
}

/** Display-only adapter for the historic five-bin aggregate. Raw IDs stay untouched. */
const LEGACY_DISPLAY_CLASS: Record<string, string> = {
  Duong_vang: "Khong_ket", Binh_thuong: "Khong_ket", Dong_xe: "Dong", Sap_ket: "Ket_nhe", Ket_xe: "Ket_nang",
};
export const EDGE_LABEL_SEVERITY: Record<string, number> = { Khong_ket: 0, Dong: 1, Ket_nhe: 2, Ket_nang: 3 };

/** The Genio feed owns all current views once present, including missing/expired cameras. */
export function selectedCameraView(id: string, records: Record<string, any> | null | undefined,
  edgeAI: any, nowMs = Date.now()) {
  if (edgeAI != null) {
    const view = edgeCameraView(edgeAI.cameras?.[id], edgePayloadIsFresh(edgeAI, nowMs), nowMs);
    const text = view.labelInfo?.text || (!view.fresh ? view.available ? "Dữ liệu AI đã cũ" : "Chưa có kết quả AI"
      : view.stabilizationMode === "display" ? view.stabilizationText || "Đang xác nhận nhãn"
      : view.count !== null ? "Đã đếm xe · chưa có nhãn YOLO" : "Chưa có nhãn YOLO");
    return { ...view, ready: view.label !== null, text,
      cls: view.labelInfo?.cls || (!view.fresh && view.available ? "amber" as const : "cyan" as const),
      source: "edge" as const, aggregation: null };
  }
  const record = records?.[id];
  const legacy = cameraView(record, nowMs);
  const label = legacy.label ? LEGACY_DISPLAY_CLASS[legacy.label] ?? null : null;
  const observedAt = Number(record?.last_update);
  const at = Number.isFinite(observedAt) && observedAt > 0 && observedAt <= nowMs / 1000 ? observedAt : null;
  return { ...edgeCameraView(null, false, nowMs), ...legacy, label,
    labelInfo: label ? EDGE_TRAFFIC_LABELS[label] : null, text: label ? EDGE_TRAFFIC_LABELS[label].text : legacy.text,
    cls: label ? EDGE_TRAFFIC_LABELS[label].cls : legacy.cls,
    source: "legacy" as const, available: at !== null, observedAt: at,
    ageSeconds: at === null ? null : nowMs / 1000 - at, newObservation: legacy.fresh };
}

export function buildRouteStats(records: Record<string, any>, nowMs = Date.now(), edgeAI: any = null) {
  return DIRECTIONS.map(direction => {
    const cameras = CAMERAS.filter(c => c.direction === direction.id && c.aiInput);
    const views = cameras.map(c => selectedCameraView(c.id, records, edgeAI, nowMs));
    type RouteState = { severity: number; text: string; color: "green" | "amber" | "red" | "cyan"; source: "count" | "classifier" };
    const states: RouteState[] = [];
    views.forEach(view => {
      // Keep a valid classifier state when present; otherwise show the requested count-derived band.
      if (view.label) {
        states.push({ severity: EDGE_LABEL_SEVERITY[view.label] ?? 0,
          text: view.labelInfo?.text || "Chưa rõ", color: view.labelInfo?.cls || "cyan", source: "classifier" });
        return;
      }
      const countLevel = vehicleCountLevel(view.count);
      if (countLevel) states.push({ severity: countLevel.id, text: countLevel.label, color: countLevel.color, source: "count" });
    });
    const worst = states.sort((a, b) => b.severity - a.severity)[0] ?? null;
    const severity = worst?.severity ?? null;
    const coverage = views.filter(view => view.count !== null).length;
    return {
      id: direction.id, name: direction.name, cameras: cameras.map(c => c.name),
      isReference: cameras.length === 0,
      vehicleCount: views.reduce((sum, v) => sum + (v.count ?? 0), 0),
      hasData: coverage > 0, hasStatus: worst !== null,
      coverage, expectedCameras: cameras.length, statusSource: worst?.source ?? null,
      // Worst per-camera display level. Never classify the sum across distinct camera images.
      density: severity === null ? 0 : severity / 3 * 100, severity,
      status: worst?.text || "Chưa đủ dữ liệu",
      statusColor: worst?.color || "cyan" as const,
    };
  });
}

/** Controller service publishes /traffic/controllerStatus about once a second. */
export const CONTROLLER_STATUS_TTL_SECONDS = 30;
/** STM32 telemetry older than this is "chưa phản hồi" (same thresholds as the header badge). */
export const STM32_ONLINE_SECONDS = 10;
export const STM32_FRESH_SECONDS = 3;

function ageOf(seconds: unknown, nowMs: number) {
  const at = Number(seconds);
  return Number.isFinite(at) && at > 0 ? nowMs / 1000 - at : null;
}

/** Genio AI link: fresh edge payload within EDGE_TTL_SECONDS. */
export function genioLinkStatus(edgeAI: any, nowMs = Date.now()) {
  return { online: edgePayloadIsFresh(edgeAI, nowMs), ageSeconds: ageOf(edgeAI?.generated_at, nowMs),
    known: edgeAI != null };
}

/** Controller service (on the Genio) and the STM32 signal head behind it. */
export function controllerLinkStatus(status: any, nowMs = Date.now()) {
  const serviceAge = ageOf(status?.timestamp, nowMs);
  const stm32Age = ageOf(status?.lastSeen, nowMs);
  const serviceOnline = serviceAge !== null && serviceAge >= -2 && serviceAge <= CONTROLLER_STATUS_TTL_SECONDS;
  const stm32Online = status?.online === true && stm32Age !== null && stm32Age >= -2 && stm32Age < STM32_ONLINE_SECONDS;
  const reconnects = Number(status?.reconnectCount);
  return {
    known: status != null, serviceOnline, serviceAge, stm32Online, stm32Age,
    stm32Fresh: stm32Online && stm32Age !== null && stm32Age < STM32_FRESH_SECONDS,
    uartConnected: typeof status?.uartConnected === "boolean" ? status.uartConnected as boolean : null,
    reconnectCount: Number.isFinite(reconnects) && reconnects >= 0 ? reconnects : null,
  };
}

/** Alerts for lost links: Genio AI processor and the signal head. Shown first in the list.
 * User-facing text says "trụ đèn", never the MCU model: signal heads use different controllers. */
export function buildSystemAlerts(edgeAI: any, controllerStatus: any, previous: any[], nowMs = Date.now()) {
  const alerts: any[] = [];
  const keep = (id: string, sinceMs: number | null) => {
    const old = previous.find(a => a.id === id);
    return { timestamp: old?.timestamp ?? new Date(Math.min(sinceMs ?? nowMs, nowMs)).toISOString(),
      acknowledged: old?.acknowledged ?? false };
  };
  const genio = genioLinkStatus(edgeAI, nowMs);
  if (genio.known && !genio.online) {
    const id = "alert-system-genio";
    const generatedAt = Number(edgeAI?.generated_at);
    const since = Number.isFinite(generatedAt) && generatedAt > 0 ? (generatedAt + EDGE_TTL_SECONDS) * 1000 : null;
    alerts.push({ id, type: "system_ai", label: "Bộ xử lý AI", color: "red", severity: "critical",
      message: "Bộ xử lý AI (Genio 350) mất kết nối: không nhận được dữ liệu mới, đếm xe và dự báo TCN đang dừng",
      ...keep(id, since) });
  }
  const ctrl = controllerLinkStatus(controllerStatus, nowMs);
  if (ctrl.known && !ctrl.stm32Online) {
    const id = "alert-system-stm32";
    const message = !ctrl.serviceOnline
      ? "Trụ đèn không phản hồi: bộ điều khiển trên Genio không gửi trạng thái, không xác định được trụ đèn"
      : ctrl.uartConnected === false
        ? `Trụ đèn không phản hồi: mất kết nối UART với trụ đèn${ctrl.reconnectCount ? ` (đã thử lại ${ctrl.reconnectCount} lần)` : ""}, kiểm tra cáp USB–UART`
        : "Trụ đèn không phản hồi: không nhận được trạng thái mới từ trụ đèn";
    const lastSeen = Number(controllerStatus?.lastSeen);
    const since = Number.isFinite(lastSeen) && lastSeen > 0 ? (lastSeen + STM32_ONLINE_SECONDS) * 1000 : null;
    alerts.push({ id, type: "signal_error", label: "Trụ đèn", color: "red", severity: "critical", message,
      ...keep(id, since) });
  }
  return alerts;
}

/** System link alerts first; per-camera "stale" alerts are dropped while the AI processor itself is offline. */
export function buildAlerts(records: Record<string, any>, previous: any[], nowMs = Date.now(), edgeAI: any = null,
  controllerStatus: any = null) {
  const system = buildSystemAlerts(edgeAI, controllerStatus, previous, nowMs);
  const genioDown = system.some(a => a.id === "alert-system-genio");
  const cameras = buildCameraAlerts(records, previous, nowMs, edgeAI).filter(a => !(genioDown && a.type === "camera_error"));
  return [...system, ...cameras];
}

export function buildCameraAlerts(records: Record<string, any>, previous: any[], nowMs = Date.now(), edgeAI: any = null) {
  return ACTIVE_CAMERA_IDS.flatMap(id => {
    const view = selectedCameraView(id, records, edgeAI, nowMs);
    const error = (edgeAI != null || !!records[id]) && !view.fresh;
    const congestion = view.ready && (view.label === "Ket_nang" || view.label === "Ket_nhe");
    if (!error && !congestion) return [];
    const key = `alert-${id}-${error ? "err" : "cong"}`;
    const old = previous.find(a => a.id === key);
    const sourceAt = (view.observedAt ?? 0) * 1000;
    const estimatedAt = sourceAt > 0 ? error ? sourceAt + CAMERA_TTL_SECONDS * 1000 : sourceAt : nowMs;
    return [{ id: key, type: error ? "camera_error" : "congestion", label: error ? "Dữ liệu camera" : "Giao thông đông",
      color: error || view.label === "Ket_nhe" ? "amber" : "red", severity: error || view.label === "Ket_nhe" ? "warning" : "critical",
      message: `${CAMERAS.find(c => c.id === id)?.name}: ${view.text}`,
      timestamp: old?.timestamp ?? new Date(Math.min(estimatedAt, nowMs)).toISOString(), acknowledged: old?.acknowledged ?? false, camera: id }];
  });
}

export type CameraHistoryPoint = { timestamp: number; time: string; total?: number } & Record<string, number | string | undefined>;

/** Sample on new camera observation timestamps, never on SSE arrival or heartbeat. */
export function appendCameraHistory(history: CameraHistoryPoint[], records: Record<string, any>, edgeAI: any, nowMs = Date.now()) {
  const source = edgeAI != null ? "edge" : "legacy";
  const old = history.at(-1)?.source === source ? history : [];
  const previous = old.at(-1);
  const views = ACTIVE_CAMERA_IDS.map(id => ({ id, view: selectedCameraView(id, records, edgeAI, nowMs) }));
  const changed = views.filter(({ id, view }) => view.count !== null && view.observedAt !== null &&
    view.observedAt > Number(previous?.[`${id}_observedAt`] || 0));
  if (!changed.length) return old;
  const at = Math.max(...changed.map(({ view }) => view.observedAt!));
  if (previous && at < previous.timestamp) return old;
  const point: CameraHistoryPoint = { timestamp: at, time: new Date(at * 1000).toLocaleTimeString("vi-VN", { hour12: false }), source };
  for (const { id, view } of views) {
    point[`${id}_observedAt`] = Math.max(Number(previous?.[`${id}_observedAt`] || 0), view.count !== null ? view.observedAt || 0 : 0);
    if (view.count !== null) point[id] = view.count;
  }
  for (const route of buildRouteStats(records, nowMs, edgeAI)) {
    if (route.hasData) {
      point[route.id] = route.vehicleCount;
      point[`${route.id}_coverage`] = `${route.coverage}/${route.expectedCameras}`;
    }
  }
  point.total = views.reduce((sum, { view }) => sum + (view.count ?? 0), 0);
  // Multiple cameras may publish the same observation timestamp separately.
  return [...(previous?.timestamp === at ? old.slice(0, -1) : old), point].slice(-360);
}

type MinuteHistoryRow = { timestamp: number; counts: Record<string, { count: number | null } | undefined> };

/** Per-direction sums from the Genio minute history (last ~120 min), so the trend chart has a real 1-hour window on page load. */
export function minuteHistoryChartPoints(history: MinuteHistoryRow[]): CameraHistoryPoint[] {
  const points: CameraHistoryPoint[] = [];
  for (const row of history) {
    if (!Number.isFinite(row?.timestamp) || row.timestamp <= 0) continue;
    const point: CameraHistoryPoint = { timestamp: row.timestamp, time: new Date(row.timestamp * 1000).toLocaleTimeString("vi-VN", { hour12: false }), source: "minute" };
    let total = 0;
    let hasValue = false;
    for (const direction of DIRECTIONS) {
      const cameras = CAMERAS.filter(camera => camera.direction === direction.id && camera.aiInput);
      const counts = cameras.map(camera => row.counts?.[camera.id]?.count)
        .filter((value): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0);
      if (!counts.length) continue;
      const sum = counts.reduce((acc, value) => acc + value, 0);
      point[direction.id] = sum;
      point[`${direction.id}_coverage`] = `${counts.length}/${cameras.length}`;
      total += sum;
      hasValue = true;
    }
    if (!hasValue) continue;
    point.total = total;
    points.push(point);
  }
  return points.sort((a, b) => a.timestamp - b.timestamp);
}

/** Minute history before the first live sample, then the live per-image samples of this page session. */
export function mergeTrafficTrend(minutePoints: CameraHistoryPoint[], livePoints: CameraHistoryPoint[]) {
  const firstLive = livePoints[0]?.timestamp ?? Number.POSITIVE_INFINITY;
  return [...minutePoints.filter(point => point.timestamp < firstLive), ...livePoints];
}
