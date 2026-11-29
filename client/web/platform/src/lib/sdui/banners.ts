// Banner authoring model. The control plane (`admins.sdui_layout_*`, schema 1.2) is the only banner
// authority: it holds one `HERO_PROMO_BANNER` widget per surface, served by `GET /sdui/layout` and
// rendered by `components/sdui/SduiHeroBand` on Home, Mart, Food and Pharma.
//
// The Mongo `sdui_layouts` doc keeps a `banners[]` leaf per surface only as the editorial fallback
// shown when that surface has no published widget, so one publish still writes both. This module is
// the pure mapping between the form draft, a control-plane widget and a house `SduiBanner` — no
// React, no fetch, unit-testable.
import type { SduiBanner, SduiSection } from "@/data/types";
import type { SduiLayoutPayload, SduiScreen, SduiVertical, SduiWidget } from "@/lib/sdui/layoutSchema";

export const BANNER_SURFACE_KEYS = ["HOME", "MART", "FOOD", "PHARMA"] as const;
export type BannerSurfaceKey = (typeof BANNER_SURFACE_KEYS)[number];

export interface BannerSurface {
  key: BannerSurfaceKey;
  label: string;
  /** Customer sub-apps this surface reaches (display only). */
  apps: string[];
  /** Control-plane scope the compiled widget is published into. */
  vertical: SduiVertical;
  screen: SduiScreen;
  /** Fixed widget id, so publishing replaces the surface's banner instead of stacking copies. */
  widgetId: string;
  /** Mongo `sdui_layouts` section carrying the house fallback, when one exists. */
  houseSectionId?: string;
  /** Where the banner appears, in plain English. */
  where: string;
}

export const BANNER_SURFACES: BannerSurface[] = [
  {
    key: "HOME",
    label: "Home hub",
    apps: ["Mart", "Food", "Pharma"],
    vertical: "home",
    screen: "home",
    widgetId: "hero_home",
    houseSectionId: "adBanner",
    where: "Top of the customer Home feed, under the header.",
  },
  {
    key: "MART",
    label: "Mart home",
    apps: ["Mart"],
    vertical: "mart",
    screen: "home",
    widgetId: "hero_mart",
    houseSectionId: "martHero",
    where: "Top of the Mart tab, above the Sponsored picks rail.",
  },
  {
    key: "FOOD",
    label: "Food home",
    apps: ["Food"],
    vertical: "food",
    screen: "home",
    widgetId: "hero_food",
    houseSectionId: "foodHero",
    where: "Under the Food diet-toggle header, above the category rail.",
  },
  {
    key: "PHARMA",
    label: "Pharma home",
    apps: ["Pharma"],
    vertical: "pharma",
    screen: "home",
    widgetId: "hero_pharma",
    houseSectionId: "pharmaHero",
    where: "Top band of the Pharma tab, above the house banner.",
  },
];

export function surfaceByKey(key: BannerSurfaceKey): BannerSurface {
  const found = BANNER_SURFACES.find((s) => s.key === key);
  if (!found) throw new Error(`unknown banner surface ${key}`);
  return found;
}

/** Everything the banner form holds. Image is required; copy is optional but the headline drives the CTA. */
export interface BannerDraft {
  headline: string;
  subtitle: string;
  cta: string;
  imageUrl: string;
  /** Coupon code — the only deep link the app resolves today (`faazio://food/offers/<CODE>`). */
  couponCode: string;
  /** ISO date (YYYY-MM-DD) or "" for no window. */
  startsAt: string;
  endsAt: string;
}

export const CTA_PRESETS = ["Shop Now", "Order Now", "Explore"] as const;

export const EMPTY_BANNER_DRAFT: BannerDraft = {
  headline: "",
  subtitle: "",
  cta: CTA_PRESETS[0],
  imageUrl: "",
  couponCode: "",
  startsAt: "",
  endsAt: "",
};

const COUPON_RE = /^[A-Z0-9]{3,24}$/;

/** Coupons are upper-case in the gateway validator; the form accepts lower-case typing. */
function normaliseCoupon(value: string): string {
  return value.trim().toUpperCase();
}

/** The deep link a coupon banner carries; empty when the banner is not tappable. */
export function bannerRoute(draft: BannerDraft): string {
  const code = normaliseCoupon(draft.couponCode);
  return code ? `faazio://food/offers/${code}` : "";
}

/** Problems the gateway would reject, surfaced inline before a publish is attempted. */
export function bannerIssues(draft: BannerDraft): string[] {
  const issues: string[] = [];
  if (!draft.imageUrl.trim()) issues.push("A poster image is required.");
  if (draft.imageUrl.trim() && !draft.imageUrl.trim().startsWith("https://")) {
    issues.push("The poster must be an https CDN URL.");
  }
  if (draft.headline.trim().length > 60) issues.push("Headline must be 60 characters or fewer.");
  if (draft.subtitle.trim().length > 120) issues.push("Subtitle must be 120 characters or fewer.");
  if (draft.cta.trim().length > 28) issues.push("CTA must be 28 characters or fewer.");
  if (draft.couponCode.trim() && !COUPON_RE.test(normaliseCoupon(draft.couponCode))) {
    issues.push("Coupon code must be 3-24 upper-case letters or digits.");
  }
  if (draft.startsAt && draft.endsAt && Date.parse(draft.endsAt) <= Date.parse(draft.startsAt)) {
    issues.push("End must be after start.");
  }
  return issues;
}

function isoUtc(date: string, endOfDay: boolean): string {
  return new Date(`${date}T${endOfDay ? "23:59:59" : "00:00:00"}Z`).toISOString();
}

/** The compiled control-plane widget for this banner. */
export function bannerWidget(surface: BannerSurface, draft: BannerDraft, priority: number): SduiWidget {
  const route = bannerRoute(draft);
  const code = normaliseCoupon(draft.couponCode);
  const { startsAt, endsAt } = draft;
  return {
    widget_id: surface.widgetId,
    type: "HERO_PROMO_BANNER",
    slot: "hero_banner",
    priority,
    media: { kind: "image", url: draft.imageUrl.trim(), aspect_ratio: "16:9" },
    copy: {
      eyebrow: surface.label.toUpperCase(),
      headline: draft.headline.trim(),
      ...(draft.subtitle.trim() ? { body: draft.subtitle.trim() } : {}),
      ...(code ? { code_label: "CODE:", code } : {}),
      cta: draft.cta.trim() || CTA_PRESETS[0],
    },
    action: route ? { type: "DEEP_LINK", route } : { type: "NONE" },
    ...(startsAt && endsAt
      ? {
          schedule: {
            starts_at_utc: isoUtc(startsAt, false),
            expires_at_utc: isoUtc(endsAt, true),
            on_expire_action: "LOCK_OVERLAY" as const,
          },
        }
      : {}),
  };
}

function nextPriority(widgets: SduiWidget[]): number {
  return widgets.reduce((max, w) => Math.max(max, w.priority), 0) + 1;
}

/**
 * Insert or replace this surface's banner in a layout, keeping every other widget intact. A null
 * layout starts from a minimal one-widget layout (the schema requires at least one widget).
 */
export function withBanner(
  layout: SduiLayoutPayload | null,
  surface: BannerSurface,
  draft: BannerDraft,
): SduiLayoutPayload {
  const base: SduiLayoutPayload = layout ?? {
    schema_version: "1.2",
    header_theme: { background_hex: "#1627E9", search_bar_bg_hex: "#2F80ED", status_bar_style: "light" },
    widgets: [],
  };
  const existing = base.widgets.find((w) => w.widget_id === surface.widgetId);
  const widget = bannerWidget(surface, draft, existing?.priority ?? nextPriority(base.widgets));
  const widgets = existing
    ? base.widgets.map((w) => (w.widget_id === surface.widgetId ? widget : w))
    : [...base.widgets, widget];
  return { ...base, widgets };
}

/** Drop this surface's banner. Null when it is the layout's only widget (the schema forbids empty). */
export function withoutBanner(
  layout: SduiLayoutPayload,
  surface: BannerSurface,
): SduiLayoutPayload | null {
  const widgets = layout.widgets.filter((w) => w.widget_id !== surface.widgetId);
  if (widgets.length === 0) return null;
  return { ...layout, widgets: widgets.map((w, i) => ({ ...w, priority: i + 1 })) };
}

/** Read a live layout back into the form. */
export function draftFromWidget(widget: SduiWidget | undefined | null): BannerDraft | null {
  if (!widget) return null;
  const copy = widget.copy ?? {};
  const start = widget.schedule?.starts_at_utc;
  const end = widget.schedule?.expires_at_utc;
  return {
    headline: copy.headline ?? "",
    subtitle: copy.body ?? "",
    cta: copy.cta ?? CTA_PRESETS[0],
    imageUrl: widget.media?.url ?? "",
    couponCode: copy.code ?? "",
    startsAt: start ? start.slice(0, 10) : "",
    endsAt: end ? end.slice(0, 10) : "",
  };
}

/** The house fallback leaf stored in the Mongo SDUI doc for this surface. */
export function houseBanner(draft: BannerDraft, id: string): SduiBanner {
  return {
    id,
    title: draft.headline.trim() || "Faazio",
    ...(draft.subtitle.trim() ? { subtitle: draft.subtitle.trim() } : {}),
    imageUrl: draft.imageUrl.trim(),
  };
}

/**
 * Replace this surface's house banner (a single leaf of its section). Every other section and every
 * campaign/chip is untouched. A null draft clears the fallback.
 */
export function withHouseBanner(
  sections: SduiSection[],
  surface: BannerSurface,
  draft: BannerDraft | null,
): SduiSection[] {
  if (!surface.houseSectionId) return sections;
  return sections.map((s) => {
    if (s.id !== surface.houseSectionId) return s;
    const leaf = draft ? houseBanner(draft, `${surface.houseSectionId}-1`) : null;
    return { ...s, banners: leaf ? [leaf] : [] };
  });
}
