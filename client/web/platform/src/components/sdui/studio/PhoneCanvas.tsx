"use client";

// The Studio's phone canvas: a 375px frame that renders the customer app's header and sections 1:1 —
// same side gutter (12px), same gap (8px), same card widths, same `View all ›` header link.
//
// Every row it draws is real: a pinned section resolves its pinned catalog ids, and a
// `fillMode: "auto"` section draws what `POST /admin/sdui/preview` compiled from the live catalog.
// When a section truly has no rows, it says so — the canvas never invents a product.

import Image from "next/image";
import { ArrowDown, ArrowUp, Copy, Eye, EyeOff, GripVertical, Trash2 } from "lucide-react";
import type { SduiSection } from "@/data/types";
import { isAdPlane, isHero, kindOf, KIND_LABELS } from "@/lib/sdui/studio";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  EMPTY_SECTION,
  SectionHeaderReplica,
  SectionPreview,
  type CanvasSectionData,
} from "@/components/sdui/studio/CanvasSections";

/** HeaderPreview is the published header theme, as the app will draw it. */
export interface HeaderPreview {
  backgroundHex: string;
  searchBarBgHex: string;
  statusBarStyle: "light" | "dark";
  placeholders: string[];
  tiles: {
    id: string;
    label: string;
    badge: string;
    accentHex: string;
    /** Authored tile artwork; the canvas draws the accent chip when it is absent. */
    imageUrl?: string | null;
    enabled: boolean;
  }[];
}

interface Props {
  sections: SduiSection[];
  selectedId: string | null;
  header: HeaderPreview | null;
  /** Per-section rows: pinned catalog ids, live compile rows, or genuinely none. */
  sectionData: Record<string, CanvasSectionData>;
  onSelect: (id: string) => void;
  onMove: (id: string, delta: number) => void;
  onToggleHidden: (id: string) => void;
  onDuplicate: (id: string) => void;
  onRemove: (id: string) => void;
  hiddenIds: string[];
}

/**
 * Sections that carry no title row in the app, so the canvas must not draw one either.
 *
 * A `heroCarousel` is an image-only poster: the app paints no title above it (its section copy is
 * never rendered), so the canvas draws no header there either — an "Offers" label would be an
 * invention the shopper never sees.
 */
function hasHeader(section: SduiSection): boolean {
  if (isHero(section)) return false;
  const kind = kindOf(section);
  return isAdPlane(section) ? true : kind !== "promoPair" && kind !== "adRail";
}

export function PhoneCanvas({
  sections,
  selectedId,
  header,
  sectionData,
  onSelect,
  onMove,
  onToggleHidden,
  onDuplicate,
  onRemove,
  hiddenIds,
}: Props) {
  const lightText = !header || header.statusBarStyle === "light";

  return (
    <div
      className="mx-auto flex h-full w-[375px] flex-col overflow-hidden rounded-2xl border bg-background shadow-sm"
      aria-label="Phone preview"
    >
      {/* Header: exactly the surface, search bar and sector tiles the app paints. */}
      <div
        className="shrink-0 px-3 pb-2 pt-3"
        style={{ backgroundColor: header?.backgroundHex ?? undefined }}
      >
        <div className="flex items-center justify-between">
          <span
            className={cn("text-sm font-semibold", lightText ? "text-white" : "text-neutral-900")}
          >
            Home
          </span>
          <span
            className={cn("font-mono text-[10px]", lightText ? "text-white/70" : "text-black/50")}
          >
            {header ? "published header" : "no header theme published"}
          </span>
        </div>
        <div
          className="mt-2 flex items-center gap-2 rounded-full px-3 py-2 text-xs"
          style={{
            backgroundColor: header?.searchBarBgHex ?? undefined,
            color: lightText ? "rgba(255,255,255,0.85)" : "rgba(0,0,0,0.6)",
          }}
        >
          <span className="truncate">
            {header?.placeholders[0] ?? "Search products, brands and stores"}
          </span>
        </div>
        {header && header.tiles.filter((tile) => tile.enabled).length > 0 ? (
          <div className="mt-2 flex gap-2 overflow-hidden">
            {header.tiles
              .filter((tile) => tile.enabled)
              .map((tile) => (
                <div
                  key={tile.id}
                  className="relative flex min-w-0 flex-1 flex-col gap-1 overflow-hidden rounded-lg px-2 py-1.5"
                  style={{ backgroundColor: tile.accentHex }}
                >
                  {/* Authored tile art, exactly as the app draws it; the accent chip is the fallback. */}
                  {tile.imageUrl ? (
                    <Image
                      src={tile.imageUrl}
                      alt=""
                      width={160}
                      height={80}
                      unoptimized
                      className="absolute inset-0 h-full w-full object-cover"
                    />
                  ) : null}
                  <span className="relative truncate text-[11px] font-semibold text-white">
                    {tile.label}
                  </span>
                  {tile.badge ? (
                    <span className="w-fit rounded-full bg-white/25 px-1.5 text-[9px] font-medium text-white">
                      {tile.badge}
                    </span>
                  ) : null}
                </div>
              ))}
          </div>
        ) : (
          <p
            className={cn(
              "mt-2 text-[10px]",
              lightText ? "text-white/60" : "text-black/40",
            )}
          >
            No enabled sector tiles
          </p>
        )}
      </div>

      {/* Content: 12px side gutters and 8px between sections, the app's own spacing. */}
      <div className="flex-1 overflow-y-auto px-3 py-2">
        {sections.length === 0 ? (
          <p className="p-6 text-center text-xs text-muted-foreground">
            No sections in this layout. Apply a preset from the palette to start.
          </p>
        ) : null}

        <div className="space-y-2">
          {sections.map((section) => {
            const hidden = hiddenIds.includes(section.id);
            const selected = selectedId === section.id;
            const kind = kindOf(section);
            const data = sectionData[section.id] ?? EMPTY_SECTION;
            const fullBleed = isHero(section);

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
                  "group relative rounded-lg py-1 transition",
                  fullBleed ? "-mx-3 px-3" : "",
                  selected
                    ? "ring-2 ring-primary/40"
                    : "ring-1 ring-transparent hover:ring-muted-foreground/25",
                  hidden ? "opacity-45" : "",
                )}
              >
                {/* Row controls stay out of the way: they appear on hover or when selected. */}
                <div
                  className={cn(
                    "absolute right-1 top-0 z-10 flex items-center gap-0.5 rounded-md border bg-background/95 px-0.5 shadow-sm transition",
                    selected ? "opacity-100" : "opacity-0 group-hover:opacity-100",
                  )}
                >
                  <GripVertical className="mx-0.5 h-3 w-3 text-muted-foreground" aria-hidden />
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    className="h-5 w-5"
                    aria-label="Move up"
                    onClick={(event) => {
                      event.stopPropagation();
                      onMove(section.id, -1);
                    }}
                  >
                    <ArrowUp className="h-3 w-3" />
                  </Button>
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    className="h-5 w-5"
                    aria-label="Move down"
                    onClick={(event) => {
                      event.stopPropagation();
                      onMove(section.id, 1);
                    }}
                  >
                    <ArrowDown className="h-3 w-3" />
                  </Button>
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    className="h-5 w-5"
                    aria-label={hidden ? "Show section" : "Hide section"}
                    onClick={(event) => {
                      event.stopPropagation();
                      onToggleHidden(section.id);
                    }}
                  >
                    {hidden ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
                  </Button>
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    className="h-5 w-5"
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
                    size="icon"
                    variant="ghost"
                    className="h-5 w-5 text-destructive"
                    aria-label="Delete section"
                    onClick={(event) => {
                      event.stopPropagation();
                      onRemove(section.id);
                    }}
                  >
                    <Trash2 className="h-3 w-3" />
                  </Button>
                </div>

                {hasHeader(section) ? (
                  <SectionHeaderReplica
                    title={section.title ?? ""}
                    accent={section.accent}
                    seeAllLabel={section.seeAllLabel}
                  />
                ) : null}
                <SectionPreview section={section} data={data} />

                {/* Edit-mode caption: only while selected, so the rest of the canvas stays the app. */}
                {selected ? (
                  <p className="mt-1 truncate text-[9px] text-muted-foreground">
                    {kind ? KIND_LABELS[kind] : "Unknown kind"} ·{" "}
                    {data.source === "live"
                      ? `live · ${data.products.length} products${
                          data.dishes.length ? ` · ${data.dishes.length} dishes` : ""
                        }${data.stores.length ? ` · ${data.stores.length} stores` : ""}`
                      : data.source === "pinned"
                        ? `pinned · ${data.products.length + data.dishes.length + data.stores.length} rows`
                        : "no rows"}
                    {section.seeAllRoute ? ` · ${section.seeAllRoute}` : ""}
                  </p>
                ) : null}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
