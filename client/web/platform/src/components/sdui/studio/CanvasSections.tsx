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
import type { SduiBanner, SduiSection } from "@/data/types";
import { resolveImage } from "@/lib/media/productImages";
import { cn } from "@/lib/utils";
import {
  gridColumns,
  isAdPlane,
  isDataDriven,
  isHero,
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
          style={{ color: accent || undefined }}
        >
          {seeAllLabel}
          <ChevronRight className="h-3 w-3" aria-hidden />
        </span>
      ) : null}
    </div>
  );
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
          className="shrink-0 rounded-full px-2 py-1 text-[10px] font-medium text-white"
          style={{ backgroundColor: chip.accent }}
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

/**
 * The hero carousel is strictly image-only, exactly as the customer app draws it: one poster per
 * slide on the app's 7:2 frame, no title, subtitle or countdown over the artwork. A poster URL is
 * resolved through the media CDN so a stored `r2:` key (or an old API asset host) still loads.
 */
function HeroSlides({ banners, accent }: { banners: SduiBanner[]; accent: string }) {
  return (
    <div className="relative">
      <div className="flex gap-1 overflow-x-auto">
        {banners.map((banner, slide) => {
          const poster = resolveImage(banner.imageUrl);
          return (
            <div key={`${banner.id}-${slide}`} className="w-full shrink-0">
              <div className="relative aspect-[7/2] w-full overflow-hidden rounded-lg bg-muted">
                {poster ? (
                  <Image
                    src={poster}
                    alt=""
                    width={1600}
                    height={457}
                    unoptimized
                    className="h-full w-full object-cover"
                  />
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
      {banners.length > 1 ? (
        <div className="mt-1 flex items-center justify-center gap-1">
          {banners.map((banner, slide) => (
            <span
              key={`${banner.id}-dot-${slide}`}
              className="h-1 w-1 rounded-full"
              style={{ backgroundColor: slide === 0 ? accent || "#111827" : "currentColor" }}
            />
          ))}
        </div>
      ) : null}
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
 * One dish row exactly as `MenuItemRow` draws it on the Food screens: veg mark + name + restaurant +
 * price on the left, a square photo with the Add pill on the right. A sold-out dish keeps its row and
 * shows "Sold out" instead of Add, because that is what the customer sees.
 */
function DishRow({ dish }: { dish: CanvasDish }) {
  return (
    <div className="flex items-start justify-between gap-2 border-b border-muted pb-2">
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1">
          <span
            className={cn(
              "inline-block h-2 w-2 shrink-0 rounded-sm border",
              dish.isVeg === false ? "border-red-600" : "border-emerald-600",
            )}
            aria-hidden
          />
          <p className="truncate text-[11px] font-semibold">{dish.name}</p>
        </div>
        {dish.restaurant ? (
          <p className="truncate text-[9px] text-muted-foreground">{dish.restaurant}</p>
        ) : null}
        <p className="truncate text-[9px] text-muted-foreground">
          {[dish.sectionName, dish.subCategoryName].filter(Boolean).join(" › ") || "No section"}
        </p>
        <div className="mt-0.5 leading-none">
          {dish.mrpPaisa && dish.mrpPaisa > dish.pricePaisa ? (
            <p className="text-[9px] text-muted-foreground line-through">
              {formatPaisa(dish.mrpPaisa)}
            </p>
          ) : null}
          <p className="text-[11px] font-semibold">{formatPaisa(dish.pricePaisa)}</p>
        </div>
      </div>
      <div className="shrink-0">
        <div className="h-[56px] w-[56px] overflow-hidden rounded-lg bg-muted">
          {dish.imageUrl ? (
            <Image
              src={dish.imageUrl}
              alt=""
              width={110}
              height={110}
              unoptimized
              className="h-full w-full object-cover"
            />
          ) : null}
        </div>
        {dish.inStock ? (
          <div className="mt-1 flex h-4 items-center justify-center rounded border border-primary/50 px-1 text-[8px] font-semibold uppercase tracking-wide text-primary">
            Add
          </div>
        ) : (
          <div className="mt-1 flex h-4 items-center justify-center rounded bg-muted px-1 text-[8px] font-semibold uppercase tracking-wide text-muted-foreground">
            Sold out
          </div>
        )}
      </div>
    </div>
  );
}

/** A dish rail renders the wide dish rows a Food screen shows, capped by the rail's own limit. */
function DishRail({ dishes, limit }: { dishes: CanvasDish[]; limit: number }) {
  return (
    <div className="space-y-1">
      {dishes.slice(0, limit).map((dish) => (
        <DishRow key={dish.id} dish={dish} />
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
  const accent = section.accent || "";

  if (isHero(section)) {
    const banners = section.banners ?? [];
    if (banners.length === 0) return <EmptyRows source={data.source} />;
    return <HeroSlides banners={banners} accent={accent} />;
  }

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

  // A dish rail draws directory.menus rows (the wide Food dish card), never catalog products, so
  // the canvas shows what the Food screen would actually list for the picked section.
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
