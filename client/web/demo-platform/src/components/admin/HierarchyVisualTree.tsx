"use client";
import { Plus } from "lucide-react";
import { cn } from "@/lib/utils";

export interface TierNode {
  /** Filter key used by the roster (role value, or "paused"). */
  key: string;
  label: string;
  role?: string;
  count: number;
}

interface Props {
  scope: "super" | "district";
  tiers: TierNode[];
  activeKey: string | null;
  onSelect: (key: string | null) => void;
  onAdd: (role: string) => void;
  uncovered?: { code: string; name: string; kind: "district" | "jilla" }[];
  onAssign?: (code: string) => void;
}

/** Crisp inline glyph per rank — a shield, a cluster, a district pin, a zone ring. */
function TierGlyph({ kind }: { kind: string }) {
  switch (kind) {
    case "crown":
      return (
        <svg viewBox="0 0 24 24" className="size-4" fill="none" aria-hidden>
          <path d="M4 8l3.5 3L12 5l4.5 6L20 8l-1.5 10h-13L4 8z" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
        </svg>
      );
    case "shield":
      return (
        <svg viewBox="0 0 24 24" className="size-4" fill="none" aria-hidden>
          <path d="M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6l7-3z" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
          <path d="M9 12l2 2 4-4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case "cluster":
      return (
        <svg viewBox="0 0 24 24" className="size-4" fill="none" aria-hidden>
          <circle cx="12" cy="6" r="2.2" stroke="currentColor" strokeWidth="1.6" />
          <circle cx="6" cy="17" r="2.2" stroke="currentColor" strokeWidth="1.6" />
          <circle cx="18" cy="17" r="2.2" stroke="currentColor" strokeWidth="1.6" />
          <path d="M12 8.2v3.3M10.5 13l-2.7 2.2M13.5 13l2.7 2.2" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
      );
    case "district":
      return (
        <svg viewBox="0 0 24 24" className="size-4" fill="none" aria-hidden>
          <path d="M12 21s6-5.2 6-10a6 6 0 10-12 0c0 4.8 6 10 6 10z" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
          <circle cx="12" cy="11" r="2" stroke="currentColor" strokeWidth="1.6" />
        </svg>
      );
    default:
      return (
        <svg viewBox="0 0 24 24" className="size-4" fill="none" aria-hidden>
          <circle cx="12" cy="12" r="7" stroke="currentColor" strokeWidth="1.6" />
          <circle cx="12" cy="12" r="3" stroke="currentColor" strokeWidth="1.6" />
        </svg>
      );
  }
}

const GLYPH: Record<string, string> = {
  SUPER_SUB_ADMIN: "shield",
  SUPER_ZONAL_ADMIN: "district",
  JILLA_ADMIN: "cluster",
  JILLA_SUB_ADMIN: "cluster",
  DISTRICT_ADMIN: "district",
  DISTRICT_SUB_ADMIN: "district",
  ZONAL_ADMIN: "ring",
  ZONAL_SUB_ADMIN: "ring",
};

/**
 * The visual hierarchy strip: one node per tier with a live count, an inline glyph and a
 * connecting SVG spine. Clicking a node filters the roster; the + opens the drawer pre-set to
 * that role; the uncovered chips jump straight to a missing region.
 */
export function HierarchyVisualTree({
  scope,
  tiers,
  activeKey,
  onSelect,
  onAdd,
  uncovered = [],
  onAssign,
}: Props) {
  const spine = scope === "super" ? "M12 20 H388" : "M12 20 H388";
  return (
    <div className="space-y-3">
      <div className="relative overflow-x-auto">
        <div className="relative min-w-[640px]">
          {/* connecting spine behind the nodes */}
          <svg
            viewBox="0 0 400 40"
            preserveAspectRatio="none"
            className="pointer-events-none absolute inset-x-0 top-8 h-10 w-full text-border"
            aria-hidden
          >
            <path d={spine} stroke="currentColor" strokeWidth="1.5" strokeDasharray="3 3" />
          </svg>

          <ol
            className={cn(
              "relative grid gap-2",
              scope === "super" ? "grid-cols-2 sm:grid-cols-3 lg:grid-cols-5" : "grid-cols-2 sm:grid-cols-3",
            )}
          >
            {tiers.map((node) => {
              const active = activeKey === node.key;
              return (
                <li key={node.key} className="flex flex-col items-stretch gap-1.5">
                  <button
                    type="button"
                    onClick={() => onSelect(active ? null : node.key)}
                    aria-pressed={active}
                    className={cn(
                      "flex flex-col items-start gap-1 rounded-xl border px-3 py-2.5 text-left transition-colors",
                      active
                        ? "border-primary bg-primary/5 shadow-sm"
                        : "border-border bg-card hover:bg-accent/40",
                    )}
                  >
                    <span className="flex w-full items-center justify-between gap-2 text-muted-foreground">
                      <TierGlyph kind={GLYPH[node.role ?? ""] ?? "district"} />
                      <span className="num text-[11px] font-medium">{node.count}</span>
                    </span>
                    <span className="text-[12.5px] font-medium leading-tight">{node.label}</span>
                  </button>
                  {node.role ? (
                    <button
                      type="button"
                      onClick={() => onAdd(node.role!)}
                      className="flex h-[36px] items-center justify-center gap-1 rounded-lg border border-dashed border-border px-2 text-[11px] font-medium text-muted-foreground transition-colors hover:border-primary hover:text-primary"
                    >
                      <Plus className="size-3" /> Add
                    </button>
                  ) : null}
                </li>
              );
            })}
          </ol>
        </div>
      </div>

      {uncovered.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2.5 text-[12.5px]">
          <span className="text-muted-foreground">Uncovered:</span>
          {uncovered.slice(0, 14).map((u) => (
            <button
              key={`${u.kind}-${u.code}`}
              type="button"
              onClick={() => onAssign?.(u.code)}
              title={`Assign an admin for ${u.name}`}
              className="num inline-flex h-[36px] items-center rounded-md border border-warning/40 bg-warning/10 px-2 text-[11px] font-medium text-warning transition-colors hover:bg-warning/20"
            >
              + Assign {u.code}
            </button>
          ))}
          {uncovered.length > 14 ? (
            <span className="text-[11px] text-muted-foreground">+{uncovered.length - 14} more</span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
