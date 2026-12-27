"use client";

// 1:1 visual replicas of the native customer-app sections, drawn inside the Studio's 375px canvas.
//
// Geometry is mirrored from the app, not approximated: `client/mobile/src/theme/cards.ts` defines
// BASELINE_W 375, gutter 12 and gap 8, the 3-column product card width, the 3.15-card rail peek and
// the 280dp store card. The rows themselves are real: a pinned section draws its pinned catalog rows
// and a `fillMode: "auto"` section draws what `POST /admin/sdui/preview` resolved from the live
// catalog. A section with genuinely no rows says so instead of drawing sample products.

import Image from "next/image";
import { ChevronRight, MapPin, Star } from "lucide-react";
import type { SduiSection } from "@/data/types";
import { cn } from "@/lib/utils";
import {
  gridColumns,
  isAdPlane,
  isDataDriven,
  isStoreRail,
  kindOf,
  type SectionKind,
} from "@/lib/sdui/studio";

/** The canvas card width: (375 − 12·2 − 8·2) / 3, the app's 3-up grid card. */
export const CARD_W = 111.67;
/** Rail peek: 3 full cards plus .15 of the fourth, exactly `RAIL_VISIBLE_CARDS`. */
export const RAIL_PEEK = 3.15;
/** Store rail card width in dp (`MostRatedRestaurantsSection` uses `hs(280)`). */
export const STORE_W = 280;

/** One real product row: pinned catalog data and/or the live compile, never invented. */
export interface CanvasProduct {
  id: string;
  name: string;
  imageUrl: string | null;
  pricePaisa: number;
  mrpPaisa: number | null;
  unit: string | null;
}

/** One real store row for dining rails. */
export interface CanvasStore {
  id: string;
  name: string;
  coverUrl: string | null;
  rating: number | null;
  eta: string | null;
  distance: string | null;
}

/** One real dish row for a dish rail — the wide horizontal card the Food screens draw. */
export interface CanvasDish {
  id: string;
  name: string;
  restaurant: string;
  imageUrl: string | null;
  pricePaisa: number;
  mrpPaisa: number | null;
  isVeg: boolean | null;
  /** Menu taxonomy placement, so the canvas can show where the dish is filed. */
  sectionName: string | null;
  subCategoryName: string | null;
  inStock: boolean;
}

/** Rows a section resolves to, plus where they came from (so an empty section stays honest). */
export interface CanvasSectionData {
  products: CanvasProduct[];
  stores: CanvasStore[];
  /** Dishes of a Food dish rail (`directory.menus`), never a catalogue row. */
  dishes: CanvasDish[];
  source: "live" | "pinned" | "none";
}

export const EMPTY_SECTION: CanvasSectionData = { products: [], stores: [], dishes: [], source: "none" };

export function formatPaisa(paisa: number): string {
  return `₹${Math.round(paisa / 100)}`;
}

/** The app's `SectionHeader`: title left, `{seeAllLabel} ›` right in the accent colour. */
export function SectionHeaderReplica({
  title,
  accent,
  seeAllLabel,
}: {
  title: string;
  accent: string;
  seeAllLabel?: string | null | undefined;
}) {
  return (
    <div className="mb-1.5 flex items-baseline justify-between gap-2">
      <span className="min-w-0 truncate text-[13px] font-semibold leading-tight">
        {title || <span className="text-muted-foreground">Untitled section</span>}
      </span>
      {seeAllLabel ? (
        <span
          className="flex shrink-0 items-center gap-0.5 text-[11px] font-medium"
          style={{ color: accent ? accessibleAccent(accent) : undefined }}
        >
          {seeAllLabel}
          <ChevronRight className="h-3 w-3" aria-hidden />
        </span>
      ) : null}
    </div>
  );
}

function parseHex(hex: string): [number, number, number] | null {
  const value = hex.trim().replace("#", "");
  if (!/^[0-9a-f]{3}$|^[0-9a-f]{6}$/i.test(value)) return null;
  const full = value.length === 3 ? value.split("").map((c) => c + c).join("") : value;
  return [parseInt(full.slice(0, 2), 16), parseInt(full.slice(2, 4), 16), parseInt(full.slice(4, 6), 16)];
}

function relativeLuminance(rgb: [number, number, number]): number {
  const linear = (channel: number) => {
    const s = channel / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(rgb[0]) + 0.7152 * linear(rgb[1]) + 0.0722 * linear(rgb[2]);
}

function contrastRatio(a: [number, number, number], b: [number, number, number]): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

const WHITE: [number, number, number] = [255, 255, 255];
const INK: [number, number, number] = [0, 0, 0];

/** Picks black or white chip text, whichever contrasts more with the chip fill. */
export function readableOn(background: string): string {
  const rgb = parseHex(background);
  if (!rgb) return "#ffffff";
  return contrastRatio(rgb, WHITE) >= contrastRatio(rgb, INK) ? "#ffffff" : "#000000";
}

/** Darkens an accent until it reaches body-text contrast on a light surface. */
export function accessibleAccent(color: string): string {
  const rgb = parseHex(color);
  if (!rgb) return color;
  if (contrastRatio(rgb, WHITE) >= 5) return color;
  const [r, g, b] = rgb;
  return `#${[r, g, b].map((c) => Math.round(c * 0.55).toString(16).padStart(2, "0")).join("")}`;
}

/** One product card: square image, 1-line name, stacked MRP over price, `+ Add` pill. */
export function ProductCard({ product, className }: { product: CanvasProduct; className?: string }) {
  return (
    <div className={cn("min-w-0", className)}>
      <div className="relative aspect-square w-full overflow-hidden rounded-md bg-muted">
        {product.imageUrl ? (
          <Image
            src={product.imageUrl}
            alt={product.name}
            width={224}
            height={224}
            unoptimized
            className="h-full w-full object-cover"
          />
        ) : null}
      </div>
      <p className="mt-1 line-clamp-2 text-[10px] leading-tight">{product.name}</p>
      <div className="mt-0.5 leading-none">
        {product.mrpPaisa && product.mrpPaisa > product.pricePaisa ? (
          <p className="text-[9px] text-muted-foreground line-through">
            {formatPaisa(product.mrpPaisa)}
          </p>
        ) : null}
        <p className="text-[11px] font-semibold">{formatPaisa(product.pricePaisa)}</p>
      </div>
      <div className="mt-1 flex h-5 items-center justify-center rounded border border-primary/50 text-[9px] font-semibold uppercase tracking-wide text-primary">
        Add
      </div>
    </div>
  );
}

function ProductRail({ products }: { products: CanvasProduct[] }) {
  return (
    <div className="flex gap-2 overflow-x-auto pb-1">
      {products.map((product) => (
        // CARD_W is the 3-up card width; the .15 peek is the fourth card's edge showing past it.
        <div key={product.id} className="shrink-0" style={{ width: CARD_W }}>
          <ProductCard product={product} />
        </div>
      ))}
    </div>
  );
}

function ProductGrid({
  products,
  columns = 3,
}: {
  products: CanvasProduct[];
  columns?: 2 | 3;
}) {
  return (
    <div className={cn("grid gap-2", columns === 2 ? "grid-cols-2" : "grid-cols-3")}>
      {products.map((product) => (
        <ProductCard key={product.id} product={product} />
      ))}
    </div>
  );
}

function ChipRail({ section }: { section: SduiSection }) {
  const chips = section.chips ?? [];
  if (chips.length === 0) return null;
  return (
    <div className="mb-2 flex gap-1.5 overflow-x-auto pb-1">
      {chips.map((chip) => (
        <span
          key={chip.id}
          className="shrink-0 rounded-full px-2 py-1 text-[10px] font-medium"
          style={{ backgroundColor: chip.accent, color: readableOn(chip.accent) }}
        >
          {chip.label}
        </span>
      ))}
    </div>
  );
}

function StoreCard({ store }: { store: CanvasStore }) {
  return (
    <div className="shrink-0 overflow-hidden rounded-lg border bg-card" style={{ width: STORE_W / 2 }}>
      <div className="relative aspect-[16/9] w-full bg-muted">
        {store.coverUrl ? (
          <Image
            src={store.coverUrl}
            alt={store.name}
            width={560}
            height={315}
            unoptimized
            className="h-full w-full object-cover"
          />
        ) : null}
        {store.rating !== null ? (
          <span className="absolute left-1 top-1 flex items-center gap-0.5 rounded-full bg-background/90 px-1 py-0.5 text-[9px] font-semibold">
            <Star className="h-2 w-2 fill-current" aria-hidden />
            {store.rating.toFixed(1)}
          </span>
        ) : null}
      </div>
      <div className="p-1.5">
        <p className="truncate text-[11px] font-medium">{store.name}</p>
        <p className="truncate text-[9px] text-muted-foreground">
          {[store.eta, store.distance].filter(Boolean).join(" · ") || "Delivery time pending"}
        </p>
      </div>
    </div>
  );
}

function StoreRail({ stores }: { stores: CanvasStore[] }) {
  return (
    <div className="flex gap-2 overflow-x-auto pb-1">
      {stores.map((store) => (
        <StoreCard key={store.id} store={store} />
      ))}
    </div>
  );
}

function AdShelves({ products }: { products: CanvasProduct[] }) {
  // Two shelves of three cells, as `SponsoredAdsSection` lays them out. Paid rows carry no "Ad" badge.
  const shelves: CanvasProduct[][] = [products.slice(0, 3), products.slice(3, 6)].filter(
    (shelf) => shelf.length > 0,
  );
  return (
    <div className="space-y-2">
      {shelves.map((shelf, index) => (
        <div key={index} className="grid grid-cols-3 gap-2">
          {shelf.map((product) => (
            <ProductCard key={product.id} product={product} />
          ))}
        </div>
      ))}
    </div>
  );
}

function PromoPair() {
  return (
    <div className="space-y-1.5">
      <div className="flex h-12 items-center justify-between rounded-lg bg-slate-900 px-2.5">
        <span className="h-1.5 w-20 rounded-full bg-white/80" />
        <span className="h-3 w-10 rounded-full bg-amber-300/80" />
      </div>
      <div className="flex h-12 items-center justify-between rounded-lg bg-amber-400 px-2.5">
        <span className="h-1.5 w-16 rounded-full bg-slate-900/70" />
        <span className="h-3 w-9 rounded-full bg-slate-900/40" />
      </div>
    </div>
  );
}

function EmptyRows({ source }: { source: CanvasSectionData["source"] }) {
  return (
    <div className="mt-1 rounded border border-dashed px-2 py-3 text-center text-[10px] text-muted-foreground">
      {source === "live"
        ? "No live rows match this filter right now"
        : "No rows yet — pin products or pick a data source"}
    </div>
  );
}

/**
 * One dish rail card exactly as `FoodSduiDishRail` draws it on the Food screens: a square photo with
 * the veg mark, the sold-out badge and the Add pill over it, then price / MRP / discount, the dish
 * name and its restaurant. Sold out keeps the card (the app still shows it, with the Add disabled).
 */
function DishCard({ dish }: { dish: CanvasDish }) {
  const mrp = dish.mrpPaisa && dish.mrpPaisa > dish.pricePaisa ? dish.mrpPaisa : null;
  const discount = mrp ? Math.round(((mrp - dish.pricePaisa) * 100) / mrp) : 0;
  const soldOut = !dish.inStock;
  return (
    <div className="min-w-0 overflow-hidden rounded-xl">
      <div className="relative aspect-square w-full overflow-hidden rounded-xl bg-muted">
        {dish.imageUrl ? (
          <Image
            src={dish.imageUrl}
            alt={dish.name}
            width={224}
            height={224}
            unoptimized
            className="h-full w-full object-cover"
          />
        ) : null}
        <span
          className={cn(
            "absolute left-1.5 top-1.5 inline-block h-2.5 w-2.5 rounded-sm border bg-background",
            dish.isVeg === false ? "border-red-600" : "border-emerald-600",
          )}
          aria-hidden
        />
        {soldOut ? (
          <span className="absolute right-1.5 top-1.5 rounded bg-black/70 px-1.5 py-0.5 text-[8px] font-bold text-white">
            Sold out
          </span>
        ) : null}
        <span className="absolute -bottom-1.5 right-1.5 flex h-5 items-center justify-center rounded border border-primary/50 bg-background px-2 text-[9px] font-semibold uppercase tracking-wide text-primary">
          Add
        </span>
      </div>
      <div className="px-1 pb-1 pt-2">
        <div className="flex items-center gap-1 leading-none">
          {mrp ? (
            <p className="text-[9px] text-muted-foreground line-through">{formatPaisa(mrp)}</p>
          ) : null}
          <p className="text-[11px] font-semibold">{formatPaisa(dish.pricePaisa)}</p>
          {discount > 0 ? (
            <span className="rounded bg-primary/10 px-1 py-0.5 text-[8px] font-extrabold text-primary">
              {discount}% OFF
            </span>
          ) : null}
        </div>
        <p className="mt-0.5 line-clamp-2 text-[10px] font-semibold leading-tight">{dish.name}</p>
        {dish.restaurant ? (
          <p className="mt-0.5 truncate text-[9px] text-muted-foreground">{dish.restaurant}</p>
        ) : null}
      </div>
    </div>
  );
}

/**
 * A dish rail scrolls horizontally with the same 3.15-card peek `ProductRail` and the app's
 * `FoodSduiDishRail` use, capped by the rail's own limit — never stacked vertical rows.
 */
function DishRail({ dishes, limit }: { dishes: CanvasDish[]; limit: number }) {
  return (
    <div className="flex gap-2 overflow-x-auto pb-1">
      {dishes.slice(0, limit).map((dish) => (
        <div key={dish.id} className="shrink-0" style={{ width: CARD_W }}>
          <DishCard dish={dish} />
        </div>
      ))}
    </div>
  );
}

/** The visual body of one section, per widget kind. */
export function SectionPreview({
  section,
  data,
}: {
  section: SduiSection;
  data: CanvasSectionData;
}) {
  const kind = kindOf(section);

  if (isAdPlane(section)) {
    return data.products.length > 0 ? (
      <AdShelves products={data.products} />
    ) : (
      <EmptyRows source={data.source} />
    );
  }

  if (kind === "promoPair") {
    return <PromoPair />;
  }

  // A dish rail draws directory.menus rows (the horizontal Food dish card rail), never catalog
  // products, so the canvas shows what the Food screen would actually list for the picked section.
  if (kind === "dishRail") {
    const cap = section.limit && section.limit > 0 ? section.limit : 4;
    return data.dishes.length > 0 ? (
      <DishRail dishes={data.dishes} limit={cap} />
    ) : (
      <EmptyRows source={data.source} />
    );
  }

  if (isStoreRail(section)) {
    return data.stores.length > 0 ? (
      <StoreRail stores={data.stores} />
    ) : (
      <EmptyRows source={data.source} />
    );
  }

  if (kind === "chipGrid") {
    return (
      <div>
        <ChipRail section={section} />
        {data.products.length > 0 ? (
          <ProductGrid columns={gridColumns(section)} products={data.products} />
        ) : (
          <EmptyRows source={data.source} />
        )}
      </div>
    );
  }

  if (isDataDriven(section)) {
    if (data.products.length === 0) return <EmptyRows source={data.source} />;
    // Audience grids wrap; every other data-driven rail scrolls horizontally like the app.
    return kind === "audienceGrid" ? (
      <ProductGrid
        columns={gridColumns(section)}
        products={data.products.slice(0, section.limit ?? 6)}
      />
    ) : (
      <ProductRail products={data.products} />
    );
  }

  return data.products.length > 0 ? (
    <ProductRail products={data.products} />
  ) : (
    <EmptyRows source={data.source} />
  );
}
