"use client";

import { useMemo } from "react";
import { Activity, BarChart3, Camera, CarFront, Gauge, MapPinned } from "lucide-react";
import { useTrafficStore } from "@/lib/store";
import { CAMERAS } from "@/lib/constants";
import { selectedCameraView } from "@/lib/traffic-status";
import { PcuBreakdown } from "@/components/shared/PcuBreakdown";
import { formatNumber } from "@/lib/formatters";
import { SectionCard, StatCard, StatusBadge } from "@/components/shared/ui";
import { TrafficVotes } from "@/components/shared/TrafficVotes";
import { TrafficHistoryChart } from "./TrafficHistoryChart";
import { AICameraCharts } from "./AICameraCharts";

export function Analytics() {
  const records = useTrafficStore((state) => state.realtimeCams);
  const edgeAI = useTrafficStore((state) => state.edgeAI);
  const routes = useTrafficStore((state) => state.routeStats);
  const tick = useTrafficStore((state) => state._tickCount);
  const cameras = useMemo(() => CAMERAS.filter((camera) => camera.aiInput).map((camera) => ({
    ...camera, view: selectedCameraView(camera.id, records, edgeAI), record: records?.[camera.id],
  })), [records, edgeAI, tick]);
  const countedCameras = cameras.filter((camera) => camera.view.count !== null);
  const totalVehicles = countedCameras.length
    ? countedCameras.reduce((sum, camera) => sum + (camera.view.count ?? 0), 0) : null;
  const pcuCameras = cameras.filter((camera) => camera.view.pcu !== null);
  const totalPcu = pcuCameras.length ? pcuCameras.reduce((sum, camera) => sum + (camera.view.pcu ?? 0), 0) : null;
  // Rank by the level actually used (PCU when published), then by its value.
  const levelled = cameras.filter((camera) => camera.view.level);
  const highestCountCamera = levelled.reduce<(typeof levelled)[number] | null>((highest, camera) => {
    if (!highest) return camera;
    const a = camera.view.level!.id, b = highest.view.level!.id;
    return a > b || (a === b && (camera.view.pcu ?? camera.view.count ?? 0) > (highest.view.pcu ?? highest.view.count ?? 0)) ? camera : highest;
  }, null);
  const highestCountLevel = highestCountCamera?.view.level ?? null;
  const routesWithData = routes.filter((route) => route.hasData).length;

  return <div className="space-y-6">
    <div className="flex flex-wrap items-end justify-between gap-3 border-b border-border pb-4">
      <div>
        <h2 className="text-2xl font-semibold tracking-tight">Số xe, PCU & dự báo</h2>
      </div>
      <div className="text-right">
        <StatusBadge color={countedCameras.length === cameras.length && cameras.length ? "green" : countedCameras.length ? "amber" : "cyan"}>
          {countedCameras.length}/{cameras.length} camera có số đếm mới
        </StatusBadge>
      </div>
    </div>

    <div className="grid grid-cols-2 gap-3 xl:grid-cols-5">
      <StatCard icon={CarFront} label="Xe trong ảnh mới" value={totalVehicles === null ? "—" : formatNumber(totalVehicles)} unit="xe" color="primary" />
      <StatCard icon={Gauge} label="Quy đổi PCU" value={totalPcu === null ? "—" : formatNumber(totalPcu)} unit="PCU" color="primary" />
      <StatCard icon={Camera} label="Camera có số đếm mới" value={`${countedCameras.length}/${cameras.length}`} unit="camera" color="cyan" />
      <StatCard icon={MapPinned} label="Hướng có dữ liệu mới" value={`${routesWithData}/${routes.length}`} unit="hướng" color="green" />
      <StatCard icon={Activity} label="Mức cao nhất theo ảnh" value={highestCountLevel?.label || "—"} unit={highestCountCamera ? `${highestCountCamera.name} · ${highestCountCamera.view.pcu !== null ? `${highestCountCamera.view.pcu} PCU` : `${highestCountCamera.view.count} xe`}` : undefined} color={highestCountLevel?.color || "cyan"} />
    </div>

    <TrafficHistoryChart />

    <SectionCard title="Camera phân tích AI" icon={Camera}>
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {cameras.map(({ id, name, label, view, record }) => {
          const countLevel = view.level;
          return (
            <article key={id} className="min-w-0 rounded-xl border border-border/80 bg-background/35 p-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="font-semibold">{name}</h3>
                  <p className="mt-0.5 truncate text-sm text-muted-foreground" title={label}>{label}</p>
                </div>
                <StatusBadge color={view.fresh ? "green" : view.cls}>{view.fresh ? "Ảnh mới" : view.text}</StatusBadge>
              </div>
              <div className="mt-4 flex items-end justify-between gap-3 border-t border-border/70 pt-3">
                <div><span className="text-3xl font-semibold tabular-nums">{view.count ?? "—"}</span><span className="ml-2 text-sm text-muted-foreground">xe</span>
                  {view.pcu !== null && <span className="ml-3 text-xl font-semibold tabular-nums text-primary">{view.pcu}<span className="ml-1 text-sm font-normal text-muted-foreground">PCU</span></span>}</div>
                <p className="text-right text-xs text-muted-foreground">{view.observedAt ? new Date(view.observedAt * 1000).toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "Chưa có thời điểm"}</p>
              </div>
              <div className="mt-3 border-t border-border/70 pt-3">
                {countLevel ? <>
                  <div className="flex flex-wrap items-center justify-between gap-2"><span className="text-xs text-muted-foreground">{countLevel.unit === "pcu" ? "Mức theo PCU" : "Mức theo số xe"}</span><StatusBadge color={countLevel.color}>{countLevel.label} · {countLevel.range}</StatusBadge></div>
                  {view.minuteState && <div className="mt-2 flex flex-wrap items-center justify-between gap-2"><span className="text-xs text-muted-foreground">Trạng thái phút (ổn định)</span><StatusBadge color={view.minuteState.color}>{view.minuteState.label}</StatusBadge></div>}
                  <PcuBreakdown kinds={view.kinds} className="mt-3" />
                </> : view.labelInfo ? <p className="text-sm">Nhãn YOLO: <strong>{view.labelInfo.text}</strong></p>
                  : <span className="text-sm text-muted-foreground">—</span>}
              </div>
              {view.ready && view.source === "legacy" && <TrafficVotes record={record} />}
            </article>
          );
        })}
      </div>
    </SectionCard>

    <SectionCard title="Tình trạng theo hướng" icon={Activity}>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {routes.map((route) => <article key={route.id} className="rounded-xl border border-border/80 bg-background/35 p-4">
          <div className="flex items-center justify-between gap-2"><h3 className="font-medium">{route.name}</h3><StatusBadge color={route.statusColor}>{route.status}</StatusBadge></div>
          <p className="mt-5 text-2xl font-semibold tabular-nums">{route.hasData ? formatNumber(route.vehicleCount) : "—"}<span className="ml-2 text-sm font-normal text-muted-foreground">xe</span>
            {route.pcu !== null && <span className="ml-3 text-lg text-primary">{formatNumber(route.pcu)}<span className="ml-1 text-sm font-normal text-muted-foreground">PCU</span></span>}</p>
        </article>)}
      </div>
    </SectionCard>

    <SectionCard title="Lịch sử, hiện tại và dự báo theo camera" icon={BarChart3}>
      <AICameraCharts />
    </SectionCard>
  </div>;
}
