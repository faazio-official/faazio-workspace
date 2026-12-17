import { cn } from "@/lib/utils";
import type { Sector } from "@/data/types";
import { humanLabel, STATUS_LABEL, STATUS_TONE, type StatusTone } from "@/lib/labels";
import { sectorLabel } from "@/lib/sector";

const SECTOR_DOT: Record<Sector, string> = {
  MART: "bg-mart",
  FOOD: "bg-food",
  PHARMA: "bg-pharma",
};

/** Marketplace section chip: Mart / Food / Pharmacy with a small colour dot. */
export function SectorPill({ sector }: { sector: Sector }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-[12px] text-muted-foreground">
      <span aria-hidden className={cn("size-1.5 rounded-full", SECTOR_DOT[sector])} />
      {sectorLabel(sector)}
    </span>
  );
}

const TONE_DOT: Record<StatusTone, string> = {
  neutral: "bg-muted-foreground",
  success: "bg-success",
  warning: "bg-warning",
  danger: "bg-destructive",
  info: "bg-primary",
};

/** Status is meta: a toned dot and quiet text, never a glowing pill. */
export function StatusPill({ status }: { status: string }) {
  const tone = STATUS_TONE[status] ?? "neutral";
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-[12px] text-muted-foreground">
      <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", TONE_DOT[tone])} />
      {humanLabel(STATUS_LABEL, status)}
    </span>
  );
}
