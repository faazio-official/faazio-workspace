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
  "dishRail",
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
  // Mart / Food / Pharma verticals: the published hero is a banner carousel and the rails are
  // product rails; the rated venues are the store rail.
  martHero: "heroCarousel",
  martDeals: "productRail",
  martEssentials: "productRail",
  foodHero: "heroCarousel",
  foodSpecials: "dishRail",
  mostRatedVenues: "storeRail",
  pharmaHero: "heroCarousel",
  pharmaPopular: "productRail",
  pharmaEssentials: "productRail",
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
  adShelves: "Sponsored Product Shelves",
  promoPair: "Promo Banner Pair",
  productRail: "Product Rail",
  dishRail: "Dish Rail",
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
  "dishRail",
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
  {
    key: "most_bought",
    label: "Most bought",
    hint: "Recent paid-order unit volume (last 90 days) first.",
  },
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

/** One-click palette entries: the same geometry the phone renders, so a new section already fits.
 *
 * A preset carries only the knobs the phone or the compile pass actually reads — the authored grid
 * width. Every other geometry (hero ratio, card width, image aspect, chip rail, promo variant) is the
 * native widget's, locked in the app, so publishing it changed nothing on the phone. */
export const WIDGET_PALETTE: WidgetPreset[] = [
  {
    key: "heroCarousel",
    label: "Hero Banner 7:2",
    hint: "Full-bleed paged hero. Posters publish on the widget plane.",
    idPrefix: "hero",
    title: "",
    preset: {},
    wireframe: { glyph: "hero", ratio: [7, 2], dots: 3 },
  },
  {
    key: "productRail",
    label: "Product Rail",
    hint: "Horizontal product cards with a 3.15-card peek.",
    idPrefix: "rail",
    title: "New rail",
    preset: {},
    wireframe: { glyph: "rail", cards: 3, peek: 0.15 },
  },
  {
    key: "dishRail",
    label: "Dish Rail",
    hint: "A restaurant menu rail: the district's newest dishes, scoped to a Food section.",
    idPrefix: "dishes",
    title: "New dish rail",
    preset: {},
    wireframe: { glyph: "rail", cards: 3, peek: 0.15 },
  },
  {
    key: "audienceGrid",
    label: "3-Col Product Grid",
    hint: "Wrapped 3-up grid of square product cards.",
    idPrefix: "grid",
    title: "New grid",
    preset: { columns: 3 },
    wireframe: { glyph: "grid", columns: 3, rows: 2 },
  },
  {
    key: "chipGrid",
    label: "Discover Chip Grid",
    hint: "Chip rail above an infinite 3-col feed.",
    idPrefix: "discover",
    title: "Discover",
    preset: { columns: 3 },
    wireframe: { glyph: "chips", pills: 4, columns: 3, rows: 2 },
  },
  {
    key: "storeRail",
    label: "Store / Restaurant Rail",
    hint: "Wide 280dp store cards for dining rails.",
    idPrefix: "stores",
    title: "Store rail",
    preset: {},
    wireframe: { glyph: "store", ratio: [16, 9], cards: 2, footer: true },
  },
  {
    key: "geoRail",
    label: "Nearby Offers Geo-Rail",
    hint: "Radius-scoped product rail for the shopper's location.",
    idPrefix: "nearby",
    title: "Nearby Offers",
    preset: {},
    wireframe: { glyph: "geo", pills: 2, cards: 3 },
  },
  {
    key: "promoPair",
    label: "Promo Banner Pair",
    hint: "Two stacked promo cards (navy / gold) above the rails.",
    idPrefix: "promo",
    title: "",
    preset: {},
    wireframe: { glyph: "pair", bars: 2 },
  },
];

/** Ids whose screen is not implied by their prefix. */
const SCREEN_BY_ID: Record<string, StudioScreen> = {
  mostRatedVenues: "food",
  foodSpecials: "food",
  pharmaPopular: "pharma",
};

/**
 * The surface a stored section belongs to. `vertical` is authoritative when it is set — exactly as
 * the Go compile pass reads it (`server/gateway/internal/sdui/layouts.go`, `surfaceOf`) — so the
 * Studio and the gateway never disagree about which screen owns a section. A document that predates
 * the field keeps the id-based ownership both sides were built around.
 */
export function screenOf(section: Pick<SduiSection, "id"> & { vertical?: string | undefined }): StudioScreen {
  const vertical = section.vertical?.trim().toLowerCase();
  if (vertical === "home" || vertical === "mart" || vertical === "food" || vertical === "pharma") {
    return vertical;
  }
  const byId = SCREEN_BY_ID[section.id];
  if (byId) return byId;
  if (section.id.startsWith("mart")) return "mart";
  if (section.id.startsWith("food")) return "food";
  if (section.id.startsWith("pharma")) return "pharma";
  return "home";
}

export function kindOf(section: Pick<SduiSection, "id" | "kind">): SectionKind | null {
  // `foodSpecials` kept its id while its card shape changed from product rows to menu dishes; a
  // document published before that still says `productRail`, so the id wins here exactly as the Go
  // compile pass does (sdui.KindOf).
  if (section.id === "foodSpecials") return "dishRail";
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
  return kind === "adRail";
}

/** true when the widget paints image-only posters: no title copy, accent or see-all CTA. */
export function isImageOnly(section: Pick<SduiSection, "id" | "kind">): boolean {
  const kind = kindOf(section);
  return kind === "heroCarousel" || kind === "promoPair";
}

/**
 * The vertical a section's "View all" deep link drills into. A vertical surface names itself; Main
 * Home derives it from the widget kind, because a dish or store rail still lists Food rows there.
 */
function seeAllVerticalFor(vertical: StudioScreen, section: SduiSection): "mart" | "food" | "pharma" {
  if (vertical === "mart" || vertical === "food" || vertical === "pharma") return vertical;
  const kind = kindOf(section);
  if (kind === "dishRail" || kind === "storeRail") return "food";
  if (section.id.startsWith("pharma")) return "pharma";
  return "mart";
}

/**
 * The `seeAllRoute` a section's "View all" CTA should carry, derived from what the admin already
 * authored — never typed by hand:
 *  - a picked category or sub-category drills into that category's vertical list
 *    (`faazio://<vertical>/category/<id>`);
 *  - a store rail without a category opens its vertical's venue list (`faazio://food` on Food,
 *    `faazio://mart/stores` elsewhere);
 *  - a metric-only rail (discount / newest / top rated) opens the full list for its own section id
 *    (`faazio://deals/section/<sectionId>`).
 * Mirrors the Go `autoSeeAllRoute` the gateway applies when hydrating a section, so a document
 * published before auto-wiring keeps working.
 */
export function deriveAutoSeeAllRoute(vertical: StudioScreen, section: SduiSection): string {
  const target = seeAllVerticalFor(vertical, section);
  const categoryId = section.taxonomyCategoryIds?.[0]?.trim();
  if (categoryId) return `faazio://${target}/category/${categoryId}`;
  if (kindOf(section) === "storeRail") {
    return target === "food" ? "faazio://food" : `faazio://${target}/stores`;
  }
  return `faazio://deals/section/${section.id}`;
}

/** Human wording for the auto-linked destination pill in the Inspector. */
export function describeAutoSeeAllRoute(
  vertical: StudioScreen,
  section: SduiSection,
  categoryLabel?: string,
): string {
  const categoryId = section.taxonomyCategoryIds?.[0]?.trim();
  if (categoryId) {
    return `Opens vertical list for: ${categoryLabel?.trim() || categoryId}`;
  }
  const sortLabel =
    SORT_MODES.find((mode) => mode.key === (section.sort ?? "newest"))?.label ?? "Newest";
  if (kindOf(section) === "storeRail") {
    return `Opens the venue list for: ${sortLabel}`;
  }
  return `Opens full list for: ${sortLabel}`;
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

/** true when the section's rows come from the compile pass (so an empty district may collapse it). */
export function isDynamic(section: SduiSection): boolean {
  if ((section.taxonomyCategoryIds ?? []).length > 0) return true;
  if (section.fillMode === "auto" || section.fillMode === "pinned_auto") return true;
  const kind = kindOf(section);
  return (
    kind === "productRail" ||
    kind === "dishRail" ||
    kind === "audienceGrid" ||
    kind === "chipGrid" ||
    kind === "storeRail"
  );
}

/** The flag the renderer honours; dynamic sections collapse by default. */
export function collapsesWhenEmpty(section: SduiSection): boolean {
  return section.hideWhenEmpty ?? false;
}

/**
 * A new section for one surface. The surface is stamped on the section (`vertical`) and, on every
 * surface but Main Home, also carried by its id prefix — the same ownership rule the gateway reads.
 *
 * The id's uniqueness loop runs **after** the surface prefix is applied, so adding a second
 * `productRail` (or `storeRail`) under Mart gives `martRail1`, `martRail2` / `martStores1`,
 * `martStores2` instead of a duplicate id the publish endpoint rejects with a 422.
 */
export function makeSection(
  kind: SectionKind,
  existing: SduiSection[],
  screen: StudioScreen = "home",
): SduiSection {
  const widget =
    WIDGET_PALETTE.find((entry) => entry.key === kind) ??
    ({ idPrefix: "section", title: "New section", preset: {} } as unknown as WidgetPreset);
  const surfacePrefix = screen === "home" ? "" : `${screen}${capitalise(widget.idPrefix)}`;
  let counter = 1;
  let id = `${surfacePrefix}${counter}`;
  while (existing.some((section) => section.id === id)) {
    counter += 1;
    id = `${surfacePrefix}${counter}`;
  }
  return {
    id,
    title: widget.title,
    subtitle: "",
    accent: "#1627E9",
    kind,
    // Ownership is explicit, so the Studio, the publish validation and the compile pass all read
    // the same surface rather than each inferring it from the id.
    vertical: screen,
    screen: "home",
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
    // The nearby rail's radius is the section's own `maxDistanceKm` (the compile pass applies it),
    // so a new geo rail starts inside the 25 km the native preset draws.
    ...(kind === "geoRail" ? { maxDistanceKm: 25 } : {}),
  };
}

/** `rail` → `Rail`, so a prefixed id reads `martRail1` exactly as before. */
function capitalise(value: string): string {
  return value.length === 0 ? value : `${value.charAt(0).toUpperCase()}${value.slice(1)}`;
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
  { key: "discounted", label: "Auto Discounted", hint: "Live rows with an active markdown." },
  { key: "newest", label: "Auto Newest", hint: "Newest approved rows in the shopper's district." },
  { key: "pinned", label: "Curated Pins", hint: "Exactly the ids you pin, in this order." },
] as const;

export type DataSourceMode = (typeof DATA_SOURCE_MODES)[number]["key"];

/** The mode is stored as the contract's `fillMode` plus `sort`, so the gateway applies it as-is. */
export function modeOf(section: SduiSection): DataSourceMode {
  if (section.fillMode === "pinned") return "pinned";
  if (section.sort === "discount") return "discounted";
  if (section.sort === "newest") return "newest";
  return "auto";
}

export function withMode(section: SduiSection, mode: DataSourceMode): Partial<SduiSection> {
  switch (mode) {
    case "pinned":
      return { fillMode: "pinned", taxonomyCategoryIds: [], sort: undefined };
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
