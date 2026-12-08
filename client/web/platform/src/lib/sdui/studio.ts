// Visual SDUI Studio vocabulary: the locked native widget presets, the screen each section belongs
// to, and the pure list operations the editor needs. Everything here is presentation metadata — no
// product, store or price data ever comes from this module.

import type { SduiSection } from "@/data/types";

export type StudioScreen = "home" | "mart" | "food" | "pharma";

export const STUDIO_SCREENS: { key: StudioScreen; label: string }[] = [
  { key: "home", label: "Main Home" },
  { key: "mart", label: "Mart Home" },
  { key: "food", label: "Food Home" },
  { key: "pharma", label: "Pharma Home" },
];

/** The locked section kinds the Go compiler and the React Native renderer both know. */
export const SECTION_KINDS = [
  "heroCarousel",
  "adShelves",
  "promoPair",
  "productRail",
  "adRail",
  "storeRail",
  "recentRail",
  "geoRail",
  "audienceGrid",
  "chipGrid",
] as const;

export type SectionKind = (typeof SECTION_KINDS)[number];

/**
 * Pre-`kind` layout documents still live in Mongo. Their section ids imply the widget they render as;
 * this table is the Studio's copy of the Go `LegacySectionKinds` map and the app's `LEGACY_KIND`, so a
 * legacy row shows its real kind, icon and geometry instead of "kind unset".
 */
export const LEGACY_SECTION_KIND: Record<string, SectionKind> = {
  adBanner: "heroCarousel",
  diningSpecials: "productRail",
  hotBrandDeals: "adShelves",
  coinsPromo: "promoPair",
  dealsOfDay: "productRail",
  sponsoredRail: "adRail",
  mostRatedDining: "storeRail",
  recentlyViewedMart: "recentRail",
  recentlyViewedFood: "recentRail",
  recentlyViewedPharma: "recentRail",
  nearbyOffers: "geoRail",
  mens: "audienceGrid",
  womens: "audienceGrid",
  childrens: "audienceGrid",
  hairSkinCare: "audienceGrid",
  filterFeed: "chipGrid",
};

/** Human names for the inspector header and the canvas row title. */
export const KIND_LABELS: Record<SectionKind, string> = {
  heroCarousel: "Hero Banner Carousel",
  adShelves: "Sponsored Ad Shelves",
  promoPair: "Promo Banner Pair",
  productRail: "Product Rail",
  adRail: "Sponsored Ad Rail",
  storeRail: "Store / Restaurant Rail",
  recentRail: "Recently Viewed Rail",
  geoRail: "Nearby Offers Rail",
  audienceGrid: "3-Col Product Grid",
  chipGrid: "Discover Chip Grid",
};

/** Kinds whose rows the compile pass resolves: only these own data-source controls. */
export const DATA_DRIVEN_KINDS: readonly SectionKind[] = [
  "productRail",
  "audienceGrid",
  "chipGrid",
  "storeRail",
  "geoRail",
];

/** The row orders the gateway applies (`sdui.SortModes`). */
export const SORT_MODES = [
  { key: "newest", label: "Newest", hint: "Feeder order — newest approved rows first." },
  { key: "discount", label: "Highest discount", hint: "Biggest markdown off MRP first." },
  { key: "top_rated", label: "Top rated", hint: "Highest rating first." },
  { key: "price_asc", label: "Price low–high", hint: "Cheapest first." },
] as const;

export type SortMode = (typeof SORT_MODES)[number]["key"];

/**
 * A pure geometry description of one widget, drawn by `WidgetThumbnail`. It carries counts and
 * ratios only — never data, colours or prices — so the palette cannot drift into a fake preview.
 */
export type WireframeSpec =
  | { glyph: "hero"; ratio: [number, number]; dots: number }
  | { glyph: "rail"; cards: number; peek: 0.15 }
  | { glyph: "grid"; columns: number; rows: number }
  | { glyph: "chips"; pills: number; columns: number; rows: number }
  | { glyph: "store"; ratio: [number, number]; cards: number; footer: boolean }
  | { glyph: "shelves"; shelves: number; cells: number }
  | { glyph: "geo"; pills: number; cards: number }
  | { glyph: "pair"; bars: number };

export interface WidgetPreset {
  key: SectionKind;
  label: string;
  hint: string;
  /** New section id prefix; the editor suffixes a counter so ids stay unique in the document. */
  idPrefix: string;
  title: string;
  preset: Record<string, unknown>;
  /** The palette thumbnail: the exact shape this widget takes on the phone. */
  wireframe: WireframeSpec;
}

/** One-click palette entries: the same geometry the phone renders, so a new section already fits. */
export const WIDGET_PALETTE: WidgetPreset[] = [
  {
    key: "heroCarousel",
    label: "Hero Banner 7:2",
    hint: "Full-bleed paged hero. Posters publish on the widget plane.",
    idPrefix: "hero",
    title: "",
    preset: { ratio: "7:2", paged: true, fullBleed: true },
    wireframe: { glyph: "hero", ratio: [7, 2], dots: 3 },
  },
  {
    key: "productRail",
    label: "Product Rail",
    hint: "Horizontal product cards with a 3.15-card peek.",
    idPrefix: "rail",
    title: "New rail",
    preset: { columns: "rail", peek: true },
    wireframe: { glyph: "rail", cards: 3, peek: 0.15 },
  },
  {
    key: "audienceGrid",
    label: "3-Col Product Grid",
    hint: "Wrapped 3-up grid of square product cards.",
    idPrefix: "grid",
    title: "New grid",
    preset: { columns: 3, imageAspect: "1:1" },
    wireframe: { glyph: "grid", columns: 3, rows: 2 },
  },
  {
    key: "chipGrid",
    label: "Discover Chip Grid",
    hint: "Chip rail above an infinite 3-col feed.",
    idPrefix: "discover",
    title: "Discover",
    preset: { columns: 3, chipRail: true, batchMount: true },
    wireframe: { glyph: "chips", pills: 4, columns: 3, rows: 2 },
  },
  {
    key: "storeRail",
    label: "Store / Restaurant Rail",
    hint: "Wide 280dp store cards for dining rails.",
    idPrefix: "stores",
    title: "Store rail",
    preset: { cardWidth: 280, imageAspect: "16:9", peek: true },
    wireframe: { glyph: "store", ratio: [16, 9], cards: 2, footer: true },
  },
  {
    key: "adShelves",
    label: "Sponsored Ad Shelves",
    hint: "Two shelves of three paid cells, ads context supplies the rows.",
    idPrefix: "ads",
    title: "Sponsored",
    preset: { shelves: 2, perSlide: 3, autoAdvanceMs: 4500, placement: "HOME_TOP" },
    wireframe: { glyph: "shelves", shelves: 2, cells: 3 },
  },
  {
    key: "geoRail",
    label: "Nearby Offers Geo-Rail",
    hint: "Radius-scoped product rail for the shopper's location.",
    idPrefix: "nearby",
    title: "Nearby Offers",
    preset: { radiusKm: 25, limit: 6, app: "MART", collapseWhenEmpty: true },
    wireframe: { glyph: "geo", pills: 2, cards: 3 },
  },
  {
    key: "promoPair",
    label: "Promo Banner Pair",
    hint: "Two stacked promo cards (navy / gold) above the rails.",
    idPrefix: "promo",
    title: "",
    preset: { variant: "navy-gold", action: "openYou" },
    wireframe: { glyph: "pair", bars: 2 },
  },
];

/** Ids whose screen is not implied by their prefix. */
const SCREEN_BY_ID: Record<string, StudioScreen> = {
  mostRatedVenues: "food",
  foodSpecials: "food",
  pharmaPopular: "pharma",
};

/** The renderer's own rule: prefix first, then id, then Main Home. */
export function screenOf(section: Pick<SduiSection, "id">): StudioScreen {
  const byId = SCREEN_BY_ID[section.id];
  if (byId) return byId;
  if (section.id.startsWith("mart")) return "mart";
  if (section.id.startsWith("food")) return "food";
  if (section.id.startsWith("pharma")) return "pharma";
  return "home";
}

export function kindOf(section: Pick<SduiSection, "id" | "kind">): SectionKind | null {
  if (section.kind && (SECTION_KINDS as readonly string[]).includes(section.kind)) {
    return section.kind as SectionKind;
  }
  return LEGACY_SECTION_KIND[section.id] ?? null;
}

/** true when the widget's rows are resolved by the compile pass (data-source controls apply). */
export function isDataDriven(section: Pick<SduiSection, "id" | "kind">): boolean {
  const kind = kindOf(section);
  return kind !== null && DATA_DRIVEN_KINDS.includes(kind);
}

/** true when the widget renders a hero carousel and owns a multi-slide manager. */
export function isHero(section: Pick<SduiSection, "id" | "kind">): boolean {
  return kindOf(section) === "heroCarousel";
}

/** true when the widget renders a store/dining rail (sort by rating, max stores). */
export function isStoreRail(section: Pick<SduiSection, "id" | "kind">): boolean {
  return kindOf(section) === "storeRail";
}

/** true when the widget is a sponsored ad plane (placement + slide cap + empty collapse). */
export function isAdPlane(section: Pick<SduiSection, "id" | "kind">): boolean {
  const kind = kindOf(section);
  return kind === "adShelves" || kind === "adRail";
}

/** true when the widget paints image-only posters: no title copy, accent or see-all CTA. */
export function isImageOnly(section: Pick<SduiSection, "id" | "kind">): boolean {
  const kind = kindOf(section);
  return kind === "heroCarousel" || kind === "promoPair";
}

/** The authored grid width: the canvas and the inspector both draw this many columns. */
export function gridColumns(section: SduiSection): 2 | 3 {
  return numberPreset(section, "columns", 3) === 2 ? 2 : 3;
}

export function presetOf(section: SduiSection): Record<string, unknown> {
  return (section.preset as Record<string, unknown> | undefined) ?? {};
}

export function numberPreset(section: SduiSection, key: string, fallback: number): number {
  const value = presetOf(section)[key];
  return typeof value === "number" ? value : fallback;
}

export function stringPreset(section: SduiSection, key: string, fallback: string): string {
  const value = presetOf(section)[key];
  return typeof value === "string" ? value : fallback;
}

/** Human geometry line for the canvas: locked, never editable in the inspector. */
export function geometryLabel(section: SduiSection): string {
  const kind = kindOf(section);
  const preset = presetOf(section);
  if (kind === "heroCarousel") return "7:2 · paged · full bleed";
  if (kind === "storeRail") {
    const width = typeof preset["cardWidth"] === "number" ? preset["cardWidth"] : 280;
    return `${width}dp cards · rail`;
  }
  if (kind === "audienceGrid" || kind === "chipGrid") {
    const columns = typeof preset["columns"] === "number" ? preset["columns"] : 3;
    return `${columns}-col grid`;
  }
  if (kind === "productRail") return "rail · 3.15 peek";
  if (kind === "adShelves") return "2 shelves × 3 cells";
  if (kind === "geoRail") {
    const radius = typeof preset["radiusKm"] === "number" ? preset["radiusKm"] : 25;
    return `rail · ${radius} km`;
  }
  if (kind === "promoPair") return "2 stacked cards";
  return "locked preset";
}

/** true when the section's rows come from the compile pass (so an empty district may collapse it). */
export function isDynamic(section: SduiSection): boolean {
  if ((section.taxonomyCategoryIds ?? []).length > 0) return true;
  if (section.fillMode === "auto" || section.fillMode === "pinned_auto") return true;
  const kind = kindOf(section);
  return kind === "productRail" || kind === "audienceGrid" || kind === "chipGrid" || kind === "storeRail";
}

/** The flag the renderer honours; dynamic sections collapse by default. */
export function collapsesWhenEmpty(section: SduiSection): boolean {
  return section.hideWhenEmpty ?? false;
}

export function makeSection(kind: SectionKind, existing: SduiSection[]): SduiSection {
  const widget =
    WIDGET_PALETTE.find((entry) => entry.key === kind) ??
    ({ idPrefix: "section", title: "New section", preset: {} } as unknown as WidgetPreset);
  let counter = 1;
  let id = `${widget.idPrefix}${counter}`;
  while (existing.some((section) => section.id === id)) {
    counter += 1;
    id = `${widget.idPrefix}${counter}`;
  }
  return {
    id,
    title: widget.title,
    subtitle: "",
    accent: "#1627E9",
    kind,
    fillMode: kind === "heroCarousel" ? undefined : "auto",
    limit: kind === "heroCarousel" ? undefined : 12,
    preset: { ...widget.preset },
    taxonomyCategoryIds: [],
    hideWhenEmpty: kind === "heroCarousel" ? false : true,
    productIds: [],
    storeIds: [],
    chips: [],
    banners: [],
    campaigns: [],
  };
}

/** Deep enough copy of one section so undo/duplicate never shares arrays with the draft. */
export function cloneSection(section: SduiSection): SduiSection {
  return {
    ...section,
    preset: { ...presetOf(section) },
    taxonomyCategoryIds: [...(section.taxonomyCategoryIds ?? [])],
    productIds: [...section.productIds],
    storeIds: [...(section.storeIds ?? [])],
    chips: (section.chips ?? []).map((chip) => ({ ...chip, productIds: [...chip.productIds] })),
    banners: (section.banners ?? []).map((banner) => ({ ...banner })),
    campaigns: (section.campaigns ?? []).map((campaign) => ({
      ...campaign,
      productIds: [...campaign.productIds],
    })),
  };
}

/**
 * Moves one section up or down **within its screen**: the document keeps a single global order, so the
 * move swaps the section with its nearest neighbour of the same screen and never reorders another
 * screen's rails.
 */
export function moveWithinScreen(
  sections: SduiSection[],
  screen: StudioScreen,
  id: string,
  direction: -1 | 1,
): SduiSection[] {
  const mine = sections.filter((section) => screenOf(section) === screen);
  const index = mine.findIndex((section) => section.id === id);
  const target = mine[index + direction];
  if (index < 0 || !target) return sections;
  const from = sections.findIndex((section) => section.id === id);
  const to = sections.findIndex((section) => section.id === target.id);
  const next = [...sections];
  next[from] = target;
  next[to] = mine[index]!;
  return next;
}

/** Appends a section so it lands last on its own screen, not after another screen's rails. */
export function appendForScreen(sections: SduiSection[], section: SduiSection): SduiSection[] {
  const screen = screenOf(section);
  let last = -1;
  sections.forEach((row, index) => {
    if (screenOf(row) === screen) last = index;
  });
  if (last < 0) return [...sections, section];
  const next = [...sections];
  next.splice(last + 1, 0, section);
  return next;
}

export const DATA_SOURCE_MODES = [
  { key: "auto", label: "Auto-Fill", hint: "Live rows from the picked taxonomy leaves." },
  {
    key: "pinned_auto",
    label: "Pinned + Auto-Fill",
    hint: "Your pins first, then live rows until the cap.",
  },
  { key: "discounted", label: "Auto Discounted", hint: "Live rows with an active markdown." },
  { key: "newest", label: "Auto Newest", hint: "Newest approved rows in the shopper's district." },
  { key: "pinned", label: "Curated Pins", hint: "Exactly the ids you pin, in this order." },
] as const;

export type DataSourceMode = (typeof DATA_SOURCE_MODES)[number]["key"];

/** The mode is stored as the contract's `fillMode` plus `sort`, so the gateway applies it as-is. */
export function modeOf(section: SduiSection): DataSourceMode {
  if (section.fillMode === "pinned_auto") return "pinned_auto";
  if (section.fillMode === "pinned") return "pinned";
  if (section.sort === "discount") return "discounted";
  if (section.sort === "newest") return "newest";
  return "auto";
}

export function withMode(section: SduiSection, mode: DataSourceMode): Partial<SduiSection> {
  switch (mode) {
    case "pinned":
      return { fillMode: "pinned", taxonomyCategoryIds: [], sort: undefined };
    case "pinned_auto":
      return { fillMode: "pinned_auto", taxonomyCategoryIds: [], sort: undefined };
    case "discounted":
      return { fillMode: "auto", taxonomyCategoryIds: [], sort: "discount" };
    case "newest":
      return { fillMode: "auto", taxonomyCategoryIds: [], sort: "newest" };
    default:
      return {
        fillMode: "auto",
        taxonomyCategoryIds: section.taxonomyCategoryIds ?? [],
        sort: undefined,
      };
  }
}
