"use client";

import { Scale } from "lucide-react";
import { DEFAULT_PCU_FACTORS, pcuBoundaries, pcuLevels } from "@/lib/traffic-status";
import { SectionCard, StatusBadge } from "@/components/shared/ui";
import { cn } from "@/lib/utils";

const KIND_NAMES: Record<string, string> = {
  motorcycle: "Xe máy", car: "Ô tô", bus: "Xe buýt", truck: "Xe tải", container: "Container",
};
const KIND_ORDER = ["motorcycle", "car", "bus", "truck", "container"] as const;

function publishedFactors(edgeAI: any): Record<string, number> {
  const raw = edgeAI?.pcu?.factors;
  const ok = raw && KIND_ORDER.every((key) => typeof raw[key] === "number" && Number.isFinite(raw[key]) && raw[key] > 0);
  return ok ? raw : DEFAULT_PCU_FACTORS;
}

/** Vehicle mix of one camera image with each class's PCU contribution. */
export function PcuBreakdown({ kinds, factors = DEFAULT_PCU_FACTORS, className }: {
  kinds: Record<string, number> | null | undefined; factors?: Record<string, number>; className?: string;
}) {
  if (!kinds) return null;
  const rows = KIND_ORDER.filter((key) => (kinds[key] ?? 0) > 0);
  if (!rows.length) return null;
  return <div className={cn("flex flex-wrap gap-1.5 text-xs", className)}>
    {rows.map((key) => <span key={key} className="rounded-md bg-muted/60 px-2 py-1 tabular-nums text-muted-foreground"
      title={`${kinds[key]} × ${factors[key]} = ${(kinds[key] * factors[key]).toFixed(1)} PCU`}>
      {KIND_NAMES[key]} <strong className="text-foreground">{kinds[key]}</strong>
      <span className="ml-1 opacity-70">×{String(factors[key]).replace(".", ",")}</span>
    </span>)}
  </div>;
}

/** The conversion factors and the per-camera PCU state table exactly as Genio publishes them. */
export function PcuConfigCard({ edgeAI }: { edgeAI: any }) {
  const factors = publishedFactors(edgeAI);
  const levels = pcuLevels(pcuBoundaries(edgeAI));
  const table = edgeAI?.pcu?.state_table;
  const fromGenio = Boolean(edgeAI?.pcu);
  return <SectionCard title="Quy đổi PCU & bảng trạng thái" icon={Scale}
    action={<StatusBadge color={fromGenio ? "green" : "amber"}>{fromGenio ? "Theo cấu hình Genio" : "Giá trị mặc định"}</StatusBadge>}>
    <div className="grid gap-5 lg:grid-cols-2">
      <div>
        <p className="mb-2 text-sm font-medium">Hệ số quy đổi {edgeAI?.pcu?.standard ? `(${String(edgeAI.pcu.standard)})` : "(TCVN 4054:2005)"}</p>
        <div className="grid grid-cols-5 overflow-hidden rounded-lg border border-border text-center text-sm">
          {KIND_ORDER.map((key) => <div key={key} className="border-r border-border last:border-r-0">
            <div className="bg-muted/50 px-1 py-1.5 text-xs text-muted-foreground">{KIND_NAMES[key]}</div>
            <div className="py-2 font-semibold tabular-nums">{String(factors[key]).replace(".", ",")}</div>
          </div>)}
        </div>
        <p className="mt-2 text-xs text-muted-foreground">PCU mỗi ảnh = Σ (số xe từng loại × hệ số), làm tròn nửa lên thành số nguyên.</p>
      </div>
      <div>
        <p className="mb-2 text-sm font-medium">Trạng thái theo PCU mỗi camera</p>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {levels.map((level) => <div key={level.id} className="rounded-lg border border-border/80 bg-background/35 p-2 text-center">
            <StatusBadge color={level.color}>{level.label}</StatusBadge>
            <p className="mt-1.5 text-sm font-semibold tabular-nums">{level.range}</p>
          </div>)}
        </div>
        <p className="mt-2 text-xs text-muted-foreground">
          Trạng thái phút dùng trễ ±{Number.isSafeInteger(table?.margin) ? table.margin : 1} PCU và cần {Number.isSafeInteger(table?.confirm_minutes) ? table.confirm_minutes : 2} phút xác nhận. Dự báo TCN vẫn tính bằng số xe rồi nhân tỷ lệ PCU/xe 15 phút gần nhất.
        </p>
      </div>
    </div>
  </SectionCard>;
}
