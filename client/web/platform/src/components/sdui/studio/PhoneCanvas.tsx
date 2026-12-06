"use client";

// The Studio's phone canvas: a 375px frame that renders the same header and the same section order
// the app draws, plus the row controls (select / reorder / hide / duplicate / delete). It is a
// preview of authored data only: every thumbnail, price and count comes from the section being
// edited (or from the live catalog rows the inspector offers), never from a placeholder list.

import Image from "next/image";
import { ArrowDown, ArrowUp, Copy, Eye, EyeOff, GripVertical, Trash2 } from "lucide-react";
import type { SduiSection } from "@/data/types";
import {
  geometryLabel,
  isAdPlane,
  isDataDriven,
  isHero,
  isStoreRail,
  kindOf,
  modeOf,
  KIND_LABELS,
} from "@/lib/sdui/studio";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { resolveImage } from "@/lib/media/productImages";

/** HeaderPreview is the published header theme, as the app will draw it. */
export interface HeaderPreview {
  backgroundHex: string;
  searchBarBgHex: string;
  statusBarStyle: "light" | "dark";
  placeholders: string[];
  tiles: { id: string; label: string; badge: string; accentHex: string; enabled: boolean }[];
}

/** ProductPreview is one live catalog row, keyed by product id. */
export interface ProductPreview {
  name: string;
  imageUrl: string;
  pricePaisa: number;
}

interface Props {
  sections: SduiSection[];
  selectedId: string | null;
  header: HeaderPreview | null;
  productPreview: Record<string, ProductPreview>;
  onSelect: (id: string) => void;
  onMove: (id: string, delta: number) => void;
  onToggleHidden: (id: string) => void;
  onDuplicate: (id: string) => void;
  onRemove: (id: string) => void;
  hiddenIds: string[];
}

function formatPaisa(paisa: number): string {
  return `₹${Math.round(paisa / 100)}`;
}

/** sourceLine describes what the compiler will resolve for this row, in planner language. */
function sourceLine(section: SduiSection): string {
  if (isHero(section)) {
    return `${(section.banners ?? []).length} slide${(section.banners ?? []).length === 1 ? "" : "s"}`;
  }
  if (isAdPlane(section)) {
    return "Sponsored · live ads only";
  }
  if (isStoreRail(section)) {
    const pinned = section.storeIds?.length ?? 0;
    return pinned > 0 ? `${pinned} stores pinned` : "Auto · top rated stores";
  }
  if (isDataDriven(section)) {
    const mode = modeOf(section);
    if (mode === "pinned") {
      const count = section.productIds.length;
      return count > 0 ? `${count} products pinned` : "Pinned · no ids yet";
    }
    const leaves = section.taxonomyCategoryIds?.length ?? 0;
    const modeLabel =
      mode === "discounted" ? "discounted" : mode === "newest" ? "newest" : "by sub-category";
    return leaves > 0 ? `Auto · ${modeLabel} · ${leaves} leaves` : `Auto · ${modeLabel}`;
  }
  if (kindOf(section) === "chipGrid") {
    return `${(section.chips ?? []).length} chips`;
  }
  return "Authored banners";
}

export function PhoneCanvas({
  sections,
  selectedId,
  header,
  productPreview,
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
                  className="flex min-w-0 flex-1 flex-col gap-1 rounded-lg px-2 py-1.5"
                  style={{ backgroundColor: tile.accentHex }}
                >
                  <span className="truncate text-[11px] font-semibold text-white">{tile.label}</span>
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

      <div className="flex-1 overflow-y-auto p-2">
        {sections.length === 0 ? (
          <p className="p-6 text-center text-xs text-muted-foreground">
            No sections in this layout. Apply a preset from the palette to start.
          </p>
        ) : null}

        {sections.map((section, index) => {
          const kind = kindOf(section);
          const hidden = hiddenIds.includes(section.id);
          const selected = selectedId === section.id;
          const banners = section.banners ?? [];
          const previews = section.productIds
            .map((id) => productPreview[id])
            .filter((row): row is ProductPreview => Boolean(row));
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
                "mb-2 rounded-lg border bg-card p-2 text-left transition",
                selected ? "border-primary ring-2 ring-primary/30" : "hover:border-muted-foreground/40",
                hidden ? "opacity-50" : "",
              )}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate text-xs font-semibold">
                    {section.title || <span className="text-muted-foreground">Untitled</span>}
                  </p>
                  {section.titleTa ? (
                    <p className="truncate text-[11px] text-muted-foreground" lang="ta">
                      {section.titleTa}
                    </p>
                  ) : null}
                  <p className="truncate text-[10px] text-muted-foreground">
                    {kind ? KIND_LABELS[kind] : "Unknown kind"} · {geometryLabel(section)}
                  </p>
                  <p className="truncate text-[10px] text-muted-foreground">
                    {sourceLine(section)}
                    {section.sort ? ` · sort ${section.sort}` : ""}
                  </p>
                </div>
                <div className="flex shrink-0 items-center">
                  <GripVertical className="h-3 w-3 text-muted-foreground" aria-hidden />
                </div>
              </div>

              <div className="mt-1 flex flex-wrap gap-1">
                {hidden ? <Badge variant="outline">Hidden</Badge> : null}
                {section.activeFrom || section.activeTo ? (
                  <Badge variant="secondary">
                    IST {section.activeFrom || "00:00"}–{section.activeTo || "24:00"}
                  </Badge>
                ) : null}
                {(section.districtIds?.length ?? 0) > 0 ? (
                  <Badge variant="secondary">{section.districtIds?.length} districts</Badge>
                ) : null}
                {section.hideWhenEmpty ? <Badge variant="outline">Hide if empty</Badge> : null}
                {section.seeAllLabel ? (
                  <Badge variant="secondary">{section.seeAllLabel} ›</Badge>
                ) : null}
              </div>

              {/* Hero: the real 7:2 posters, with the slide count. */}
              {isHero(section) && banners.length > 0 ? (
                <div className="mt-2 flex gap-1 overflow-x-auto">
                  {banners.map((banner, slide) => (
                    <div key={`${banner.id}-${slide}`} className="w-40 shrink-0">
                      {banner.imageUrl && resolveImage(banner.imageUrl) ? (
                        <Image
                          src={resolveImage(banner.imageUrl) as string}
                          alt={banner.title || `Slide ${slide + 1}`}
                          width={1600}
                          height={457}
                          unoptimized
                          className="aspect-[7/2] w-full rounded border object-cover"
                        />
                      ) : (
                        <div className="flex aspect-[7/2] items-center justify-center rounded border border-dashed text-[9px] text-muted-foreground">
                          No poster
                        </div>
                      )}
                      <p className="truncate text-[9px] text-muted-foreground">
                        {banner.couponCode ? `${banner.couponCode} · ` : ""}
                        {banner.route ?? "no route"}
                      </p>
                    </div>
                  ))}
                </div>
              ) : null}

              {/* Product rows: the live thumbnails and prices of the pinned ids. */}
              {previews.length > 0 ? (
                <div className="mt-2 flex gap-1 overflow-x-auto">
                  {previews.slice(0, 8).map((row) => (
                    <div key={row.name} className="w-16 shrink-0">
                      {row.imageUrl ? (
                        <Image
                          src={row.imageUrl}
                          alt={row.name}
                          width={64}
                          height={64}
                          unoptimized
                          className="aspect-square w-full rounded border object-cover"
                        />
                      ) : (
                        <div className="aspect-square w-full rounded border border-dashed" />
                      )}
                      <p className="truncate text-[9px]">{row.name}</p>
                      <p className="text-[9px] font-medium">{formatPaisa(row.pricePaisa)}</p>
                    </div>
                  ))}
                </div>
              ) : null}

              {/* Discover chips: the pills the grid will draw. */}
              {kind === "chipGrid" && (section.chips ?? []).length > 0 ? (
                <div className="mt-2 flex flex-wrap gap-1">
                  {(section.chips ?? []).map((chip) => (
                    <span
                      key={chip.id}
                      className="rounded-full px-2 py-0.5 text-[10px] font-medium text-white"
                      style={{ backgroundColor: chip.accent }}
                    >
                      {chip.label}
                    </span>
                  ))}
                </div>
              ) : null}

              {/* Store rail: the pinned covers, in order. */}
              {isStoreRail(section) && (section.storeIds?.length ?? 0) > 0 ? (
                <div className="mt-2 flex gap-1 overflow-x-auto">
                  {(section.storeIds ?? []).slice(0, 6).map((id, i) => (
                    <div key={id} className="w-24 shrink-0 rounded border p-1.5">
                      <p className="text-[10px] font-medium">Store {i + 1}</p>
                      <p className="truncate font-mono text-[9px] text-muted-foreground">{id}</p>
                    </div>
                  ))}
                </div>
              ) : null}

              <div className="mt-1 flex items-center justify-end gap-0.5">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={`Move ${section.id} up`}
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
                  aria-label={`Move ${section.id} down`}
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
                  aria-label={`${hidden ? "Show" : "Hide"} ${section.id}`}
                  onClick={(event) => {
                    event.stopPropagation();
                    onToggleHidden(section.id);
                  }}
                >
                  {hidden ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={`Duplicate ${section.id}`}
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
                  aria-label={`Delete ${section.id}`}
                  onClick={(event) => {
                    event.stopPropagation();
                    onRemove(section.id);
                  }}
                >
                  <Trash2 className="h-3 w-3" />
                </Button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
