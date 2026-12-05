"use client";

// The Studio's phone canvas: a 375px frame that renders the same pinned header and the same section
// order the app draws, plus the row controls (select / reorder / hide / duplicate / delete). It is a
// schematic preview — it never invents product rows; a dynamic section reports its data source and
// cap instead of fake cards.

import { ArrowDown, ArrowUp, Copy, Eye, EyeOff, ImageIcon, Layers, Trash2 } from "lucide-react";
import type { SduiSection } from "@/data/types";
import {
  collapsesWhenEmpty,
  geometryLabel,
  isDynamic,
  kindOf,
  presetOf,
} from "@/lib/sdui/studio";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const HEADER_BG = "#0B1B3F";

interface Props {
  sections: SduiSection[];
  selectedId: string | null;
  hiddenIds: Set<string>;
  onSelect: (id: string) => void;
  onMove: (id: string, direction: -1 | 1) => void;
  onToggleVisible: (id: string) => void;
  onDuplicate: (id: string) => void;
  onDelete: (id: string) => void;
}

function sourceLine(section: SduiSection): string {
  const leaves = section.taxonomyCategoryIds ?? [];
  if (leaves.length > 0) return `${leaves.length} taxonomy leaves`;
  if (section.fillMode === "auto" && section.productIds.length === 0) return "district newest";
  if (section.productIds.length > 0) return `${section.productIds.length} pinned`;
  if (kindOf(section) === "heroCarousel" || kindOf(section) === "adShelves") return "hero widget";
  return "no rows";
}

export function PhoneCanvas({
  sections,
  selectedId,
  hiddenIds,
  onSelect,
  onMove,
  onToggleVisible,
  onDuplicate,
  onDelete,
}: Props) {
  return (
    <div className="mx-auto w-full max-w-[375px]">
      <div className="overflow-hidden rounded-[28px] border-4 border-neutral-900 bg-neutral-50 shadow-2xl">
        {/* Pinned header — the exact colours the RN header uses. */}
        <div className="px-3 pb-2 pt-3" style={{ backgroundColor: HEADER_BG }}>
          <div className="flex items-center justify-between text-[10px] text-white/70">
            <span className="inline-flex items-center gap-1">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
              Deliver to · Anna Nagar
            </span>
            <span className="rounded-full bg-white/10 px-2 py-0.5">₹0 coins</span>
          </div>
          <div className="mt-2 flex h-9 items-center rounded-lg bg-white px-3 text-[11px] text-neutral-400">
            Search “milk”, “biryani”, “paracetamol”…
          </div>
          <div className="mt-2 grid grid-cols-3 gap-1.5">
            {["Mart", "Food", "Pharma"].map((label) => (
              <div
                key={label}
                className="rounded-md bg-white/10 py-2 text-center text-[10px] font-medium text-white"
              >
                {label}
              </div>
            ))}
          </div>
        </div>

        {/* Section stack */}
        <div className="max-h-[560px] space-y-2 overflow-y-auto p-2">
          {sections.length === 0 ? (
            <p className="p-6 text-center text-[11px] text-muted-foreground">
              No sections on this screen yet. Add one from the palette.
            </p>
          ) : null}
          {sections.map((section, index) => {
            const kind = kindOf(section);
            const hidden = hiddenIds.has(section.id);
            const selected = section.id === selectedId;
            const dynamic = isDynamic(section);
            return (
              <div
                key={section.id}
                role="button"
                tabIndex={0}
                onClick={() => onSelect(section.id)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") onSelect(section.id);
                }}
                className={cn(
                  "cursor-pointer rounded-lg border bg-white p-2 transition",
                  selected ? "border-primary ring-2 ring-primary/30" : "border-neutral-200",
                  hidden && "opacity-60",
                )}
              >
                <div className="flex items-start gap-2">
                  <span className="mt-0.5 text-[10px] font-mono text-neutral-400">{index + 1}</span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span
                        className="h-2.5 w-2.5 shrink-0 rounded-full border border-black/10"
                        style={{ backgroundColor: section.accent || "#1627E9" }}
                      />
                      <span className="truncate text-[11px] font-semibold text-neutral-900">
                        {section.title || "(no title)"}
                      </span>
                    </div>
                    <p className="mt-0.5 truncate text-[9px] text-neutral-500">
                      {section.id} · {kind ?? "kind unset"} · {geometryLabel(section)} ·{" "}
                      {dynamic ? `limit ${section.limit || "—"}` : sourceLine(section)}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-0.5">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="h-6 w-6"
                      aria-label="Move up"
                      disabled={index === 0}
                      onClick={(event) => {
                        event.stopPropagation();
                        onMove(section.id, -1);
                      }}
                    >
                      <ArrowUp className="h-3 w-3" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="h-6 w-6"
                      aria-label="Move down"
                      disabled={index === sections.length - 1}
                      onClick={(event) => {
                        event.stopPropagation();
                        onMove(section.id, 1);
                      }}
                    >
                      <ArrowDown className="h-3 w-3" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="h-6 w-6"
                      aria-label={hiddenIds.has(section.id) ? "Show section" : "Hide section"}
                      onClick={(event) => {
                        event.stopPropagation();
                        onToggleVisible(section.id);
                      }}
                    >
                      {hiddenIds.has(section.id) ? (
                        <EyeOff className="h-3 w-3" />
                      ) : (
                        <Eye className="h-3 w-3" />
                      )}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="h-6 w-6"
                      aria-label="Duplicate section"
                      onClick={(event) => {
                        event.stopPropagation();
                        onDuplicate(section.id);
                      }}
                    >
                      <Copy className="h-3 w-3" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="h-6 w-6 text-destructive"
                      aria-label="Delete section"
                      onClick={(event) => {
                        event.stopPropagation();
                        onDelete(section.id);
                      }}
                    >
                      <Trash2 className="h-3 w-3" />
                    </Button>
                  </div>
                </div>

                {/* Schematic body: the rail/grid shape, never invented product rows. */}
                {kind === "heroCarousel" ? (
                  <div className="mt-2 flex aspect-[7/2] items-center justify-center rounded-md bg-neutral-900/90 text-[10px] text-white/70">
                    {typeof presetOf(section)["ratio"] === "string"
                      ? `Hero ${String(presetOf(section)["ratio"])}`
                      : "Hero 7:2"}
                  </div>
                ) : null}
                {kind === "audienceGrid" || kind === "chipGrid" ? (
                  <div className="mt-2 grid grid-cols-3 gap-1">
                    {Array.from({ length: 6 }).map((_, cell) => (
                      <div key={cell} className="aspect-square rounded bg-neutral-100" />
                    ))}
                  </div>
                ) : null}
                {kind === "productRail" ? (
                  <div className="mt-2 flex gap-1 overflow-hidden">
                    {Array.from({ length: 4 }).map((_, cell) => (
                      <div
                        key={cell}
                        className="h-12 shrink-0 basis-[30%] rounded bg-neutral-100"
                      />
                    ))}
                  </div>
                ) : null}
                {kind === "adShelves" || kind === "promoPair" || kind === "geoRail" ? (
                  <div className="mt-2 flex items-center gap-2 rounded bg-neutral-100 px-2 py-1.5 text-[9px] text-neutral-500">
                    <Layers className="h-3 w-3" />
                    {kind === "promoPair" ? "Promo pair" : sourceLine(section)}
                  </div>
                ) : null}
                {hidden ? (
                  <p className="mt-1 text-[9px] font-medium text-amber-600">
                    Hidden in the editor — will not be published.
                  </p>
                ) : null}
              </div>
            );
          })}
          <div className="pb-6 pt-2 text-center text-[9px] text-neutral-400">
            <ImageIcon className="mr-1 inline h-3 w-3" />
            preview ends · tab bar clearance
          </div>
        </div>
      </div>
      <p className="mt-2 text-center text-[11px] text-muted-foreground">
        {sections.length} sections ·{" "}
        {sections.filter((section) => collapsesWhenEmpty(section)).length} collapse when empty
      </p>
    </div>
  );
}
