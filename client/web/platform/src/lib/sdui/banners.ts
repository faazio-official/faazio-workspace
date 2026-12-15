// Banner authoring model. The control plane (`admins.sdui_layout_*`, schema 1.2) is the only banner
// authority: it holds one `HERO_PROMO_BANNER` widget per surface, served by `GET /sdui/layout` and
// rendered by `components/sdui/SduiHeroBand` on Home, Mart, Food and Pharma.
//
// A banner is one poster image (the artwork carries any copy), optionally scheduled. The same
// upload — already cropped to the hero's 7:2 frame by the poster cropper — is published to any
// surface. There is no house/editorial fallback: an unset or unpublished surface simply has no hero.
import { config } from "@/lib/config";
import { normalizeMediaUrl } from "@/lib/media/mediaUrl";
import {
  defaultHeaderThemeFor,
  type SduiLayoutPayload,
  type SduiScreen,
  type SduiVertical,
  type SduiWidget,
} from "@/lib/sdui/layoutSchema";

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
    where: "Top of the customer Home feed, flush under the header.",
  },
  {
    key: "MART",
    label: "Mart home",
    apps: ["Mart"],
    vertical: "mart",
    screen: "home",
    widgetId: "hero_mart",
    where: "Inside the Mart header band, under the search bar and category rail.",
  },
  {
    key: "FOOD",
    label: "Food home",
    apps: ["Food"],
    vertical: "food",
    screen: "home",
    widgetId: "hero_food",
    where: "Under the Food diet-toggle header, above the category rail.",
  },
  {
    key: "PHARMA",
    label: "Pharma home",
    apps: ["Pharma"],
    vertical: "pharma",
    screen: "home",
    widgetId: "hero_pharma",
    where: "Inside the Pharma header band, under the search bar.",
  },
];

export function surfaceByKey(key: BannerSurfaceKey): BannerSurface {
  const found = BANNER_SURFACES.find((s) => s.key === key);
  if (!found) throw new Error(`unknown banner surface ${key}`);
  return found;
}

/** Everything the banner form holds: one poster, and an optional schedule. */
export interface BannerDraft {
  /** CDN URL of the (already 16:10) poster image. */
  imageUrl: string;
  /** ISO date (YYYY-MM-DD) or "" for no window. */
  startsAt: string;
  endsAt: string;
}

export const EMPTY_BANNER_DRAFT: BannerDraft = {
  imageUrl: "",
  startsAt: "",
  endsAt: "",
};

/** Problems the gateway would reject, surfaced inline before a publish is attempted. */
export function bannerIssues(draft: BannerDraft): string[] {
  const issues: string[] = [];
  if (!draft.imageUrl.trim()) issues.push("A poster image is required.");
  if (draft.imageUrl.trim() && !draft.imageUrl.trim().startsWith("https://")) {
    issues.push("The poster must be an https CDN URL.");
  }
  const hasStart = Boolean(draft.startsAt);
  const hasEnd = Boolean(draft.endsAt);
  if (hasStart !== hasEnd) {
    issues.push("Set both dates, or leave both blank to run until replaced.");
  }
  if (hasStart && hasEnd && Date.parse(draft.endsAt) <= Date.parse(draft.startsAt)) {
    issues.push("End must be after start.");
  }
  return issues;
}

function isoUtc(date: string, endOfDay: boolean): string {
  return new Date(`${date}T${endOfDay ? "23:59:59" : "00:00:00"}Z`).toISOString();
}

/** The compiled control-plane widget for this banner: one poster, optional window, no action. */
export function bannerWidget(
  surface: BannerSurface,
  draft: BannerDraft,
  priority: number,
  widgetId: string = surface.widgetId,
): SduiWidget {
  const { startsAt, endsAt } = draft;
  return {
    widget_id: widgetId,
    type: "HERO_PROMO_BANNER",
    slot: "hero_banner",
    priority,
    // The app's hero frame is 7:2 and the super-admin cropper uploads the poster at exactly that
    // shape, so the widget must say 7:2 — any other value is a lie the next renderer would trust.
    media: { kind: "image", url: normalizeMediaUrl(draft.imageUrl.trim(), config.mediaCdnBase), aspect_ratio: "7:2" },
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

/**
 * The widget list for a surface carrying every slide of its hero: one `HERO_PROMO_BANNER` per draft,
 * in authored order. Slide 1 keeps the surface's fixed widget id so a publish replaces the live hero
 * instead of stacking a copy; later slides get `<id>_2`.. and priorities 2..n.
 */
export function bannerWidgets(surface: BannerSurface, drafts: BannerDraft[]): SduiWidget[] {
  return drafts.map((draft, i) =>
    bannerWidget(surface, draft, i + 1, i === 0 ? surface.widgetId : `${surface.widgetId}_${i + 1}`),
  );
}

/**
 * Keep exactly one hero in the published layout: this surface's. A screen has one hero slot, so any
 * other banner left in the scope (an older seed, a district override, a hand-applied test creative)
 * would compete for that slot. The surface hero takes priority 1 and the rest are renumbered 2..n, so
 * no earlier widget can outrank the poster the admin just published.
 */
function keepOnlySurfaceHero(
  widgets: SduiWidget[],
  surface: BannerSurface,
  replacement: SduiWidget,
): SduiWidget[] {
  const survivors = widgets.filter(
    (w) => w.widget_id === surface.widgetId || w.type !== "HERO_PROMO_BANNER",
  );
  const hasSurface = survivors.some((w) => w.widget_id === surface.widgetId);
  const ordered = hasSurface ? survivors : [replacement, ...survivors];
  return ordered
    .sort((a, b) =>
      a.widget_id === surface.widgetId ? -1 : b.widget_id === surface.widgetId ? 1 : 0,
    )
    .map((w, i) =>
      w.widget_id === surface.widgetId ? { ...replacement, priority: i + 1 } : { ...w, priority: i + 1 },
    );
}

/**
 * Insert or replace this surface's banner in a layout. A null layout starts from a minimal
 * one-widget layout (the schema requires at least one widget). The published layout carries exactly
 * one hero — this surface's — so a stale higher-priority hero cannot win the slot.
 */
export function withBanner(
  layout: SduiLayoutPayload | null,
  surface: BannerSurface,
  draft: BannerDraft,
): SduiLayoutPayload {
  const base: SduiLayoutPayload = layout ?? {
    schema_version: "1.2",
    header_theme: defaultHeaderThemeFor(surface.vertical),
    widgets: [],
  };
  const widget = bannerWidget(surface, draft, 1);
  return { ...base, widgets: keepOnlySurfaceHero(base.widgets, surface, widget) };
}

/** Drop this surface's banner. Null when it is the layout's only widget, so clearing would leave the layout bare. */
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
  const start = widget.schedule?.starts_at_utc;
  const end = widget.schedule?.expires_at_utc;
  return {
    imageUrl: widget.media?.url ? normalizeMediaUrl(widget.media.url, config.mediaCdnBase) : "",
    startsAt: start ? start.slice(0, 10) : "",
    endsAt: end ? end.slice(0, 10) : "",
  };
}
