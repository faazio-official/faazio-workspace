"use client";
// A small, honest mobile mockup for one buyable rail placement. It shows the exact screen context
// (header, surrounding bands, and where "Sponsored picks" sits) with the seller's own product
// previewed inside the rail — no device chrome, no marketing gloss.
import { Check, ImageOff } from "lucide-react";
import { cn } from "@/lib/utils";
import { formatINR } from "@/lib/format";
import { resolveImage } from "@/lib/media/productImages";

export type AdPreviewProduct = {
  name: string;
  imageUrl?: string;
  emoji?: string;
  pricePaisa: number;
};

export type AdPlacement = {
  id: "HOME_TOP" | "SPONSORED_SHOWCASE" | "SECTOR_RAIL";
  label: string;
  where: string;
};

export const AD_PLACEMENTS: AdPlacement[] = [
  {
    id: "HOME_TOP",
    label: "Home tab feed",
    where: "Mid-feed — the 12th section of 23, labelled “Sponsored picks”.",
  },
  {
    id: "SPONSORED_SHOWCASE",
    label: "Mart home",
    where: "First shelf, directly above Deals of the Day.",
  },
  {
    id: "SECTOR_RAIL",
    label: "Deals landing",
    where: "Header rail above the deal list (reached from any “View all”).",
  },
];

function ProductCard({ product }: { product?: AdPreviewProduct | undefined }) {
  const image = resolveImage(product?.imageUrl);
  return (
    <div className="w-[74px] shrink-0 rounded-lg border border-border bg-card p-1.5">
      <div className="flex h-12 items-center justify-center overflow-hidden rounded-md bg-muted">
        {image ? (
          <img src={image} alt="" className="h-full w-full object-cover" />
        ) : product?.emoji ? (
          <span className="text-xl">{product.emoji}</span>
        ) : (
          <ImageOff className="h-4 w-4 text-muted-foreground" aria-hidden />
        )}
      </div>
      <p className="mt-1 truncate text-[8px] font-semibold leading-tight">
        {product?.name || "Your product"}
      </p>
      <p className="text-[8px] font-bold text-brand">
        {product ? formatINR(product.pricePaisa) : "—"}
      </p>
    </div>
  );
}

function SponsoredShelf({ product }: { product?: AdPreviewProduct | undefined }) {
  return (
    <div className="rounded-lg border border-dashed border-brand/50 bg-brand-soft/40 p-2">
      <div className="mb-1 flex items-center gap-1">
        <span className="rounded bg-brand px-1 py-0.5 text-[7px] font-bold uppercase text-white">
          Ad
        </span>
        <span className="text-[9px] font-extrabold">Sponsored picks</span>
      </div>
      <div className="flex gap-1.5 overflow-hidden">
        <ProductCard product={product} />
        <ProductCard />
        <ProductCard />
      </div>
    </div>
  );
}

function Band({ label, muted = true }: { label: string; muted?: boolean }) {
  return (
    <div
      className={cn(
        "flex h-7 items-center rounded-md px-2 text-[8px] font-semibold",
        muted ? "bg-muted text-muted-foreground" : "bg-card text-foreground",
      )}
    >
      {label}
    </div>
  );
}

/** Renders the placement-specific feed context around the sponsored rail. */
function MockScreen({
  placement,
  product,
}: {
  placement: AdPlacement["id"];
  product?: AdPreviewProduct | undefined;
}) {
  if (placement === "HOME_TOP") {
    return (
      <div className="space-y-1.5 rounded-xl bg-background p-2">
        <Band label="Header · search · location" muted={false} />
        <Band label="Top hero band" />
        {Array.from({ length: 4 }).map((_, i) => (
          <Band key={i} label={`Section ${i + 1}`} />
        ))}
        <div className="rounded-md border border-border bg-card px-2 py-1 text-[8px] font-semibold text-muted-foreground">
          … sections 5–11 …
        </div>
        <SponsoredShelf product={product} />
        <Band label="Section 13 → 23" />
      </div>
    );
  }
  if (placement === "SPONSORED_SHOWCASE") {
    return (
      <div className="space-y-1.5 rounded-xl bg-background p-2">
        <Band label="Mart header · categories" muted={false} />
        <Band label="Header poster band" />
        <SponsoredShelf product={product} />
        <Band label="Deals of the Day" />
        <Band label="Daily Essentials" />
        <Band label="Mart Deals" />
      </div>
    );
  }
  return (
    <div className="space-y-1.5 rounded-xl bg-background p-2">
      <Band label="Deals landing · header" muted={false} />
      <SponsoredShelf product={product} />
      <Band label="Deal list · brand campaigns" />
      <Band label="Deal list · more rows" />
    </div>
  );
}

export function AdPlacementPreview({
  placement,
  selected,
  product,
  onToggle,
}: {
  placement: AdPlacement;
  selected: boolean;
  product?: AdPreviewProduct | undefined;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-pressed={selected}
      className={cn(
        "rounded-2xl border bg-card p-3 text-left transition-colors",
        selected ? "border-brand ring-1 ring-brand/30" : "border-border hover:border-brand/40",
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-bold">{placement.label}</p>
          <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">{placement.where}</p>
        </div>
        <span
          className={cn(
            "mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border",
            selected ? "border-brand bg-brand text-white" : "border-border text-transparent",
          )}
          aria-hidden
        >
          <Check className="h-3.5 w-3.5" />
        </span>
      </div>
      <div className="mx-auto mt-3 w-full max-w-[260px] rounded-[18px] border-2 border-border bg-muted/40 p-1.5">
        <MockScreen placement={placement.id} product={product} />
      </div>
    </button>
  );
}
