// Hero authoring model. The control plane (`admins.sdui_layout_*`, schema 1.2) is the only hero
// authority: each surface has one `HERO_PROMO_BANNER` widget, served by `GET /sdui/layout` and
// rendered by `components/sdui/SduiHeroBand` on Home, Mart, Food and Pharma.
//
// A hero is one 7:2 poster (the artwork carries any copy), optionally a deep-link target and an
// optional schedule. There is no section-plane hero and no house/editorial fallback.
import { config } from "@/lib/config";
import { normalizeMediaUrl } from "@/lib/media/mediaUrl";
import {
  defaultHeaderThemeFor,
  type SduiLayoutPayload,
  type SduiScreen,
  type SduiVertical,
  type SduiWidget,
} from "@/lib/sdui/layoutSchema";

export const HERO_SURFACES: {
  screen: SduiVertical;
  vertical: SduiVertical;
  label: string;
  widgetId: string;
  where: string;
}[] = [
  {
    screen: "home",
    vertical: "home",
    label: "Main Home",
    widgetId: "hero_home",
    where: "Top of the customer Home feed, flush under the header.",
  },
  {
    screen: "mart",
    vertical: "mart",
    label: "Mart Home",
    widgetId: "hero_mart",
    where: "First scroll row of the Mart feed, under the searched header.",
  },
  {
    screen: "food",
    vertical: "food",
    label: "Food Home",
    widgetId: "hero_food",
    where: "Under the Food header, above the category rail.",
  },
  {
    screen: "pharma",
    vertical: "pharma",
    label: "Pharma Home",
    widgetId: "hero_pharma",
    where: "First scroll row of the Pharma feed, under the search header.",
  },
];

export type HeroSurface = (typeof HERO_SURFACES)[number];
export type HeroScreen = (typeof HERO_SURFACES)[number]["screen"];

export function heroSurfaceFor(screen: HeroScreen) {
  const found = HERO_SURFACES.find((surface) => surface.screen === screen);
  if (!found) throw new Error(`unknown hero surface ${screen}`);
  return found;
}

/** Everything the hero form holds: one poster, a tap target and an optional schedule. */
export interface HeroDraft {
  /** CDN URL of the (already 7:2) poster image. */
  imageUrl: string;
  /** Optional `faazio://` deep link a tap opens. Empty means the poster is inert. */
  route: string;
  /** ISO date (YYYY-MM-DD) or "" for no window. */
  startsAt: string;
  endsAt: string;
}

export const EMPTY_HERO_DRAFT: HeroDraft = {
  imageUrl: "",
  route: "",
  startsAt: "",
  endsAt: "",
};

/** Problems the gateway would reject, surfaced inline before a publish is attempted. */
export function heroIssues(draft: HeroDraft): string[] {
  const issues: string[] = [];
  if (!draft.imageUrl.trim()) issues.push("A poster image is required.");
  if (draft.imageUrl.trim() && !draft.imageUrl.trim().startsWith("https://")) {
    issues.push("The poster must be an https CDN URL.");
  }
  const route = draft.route.trim();
  if (route && !route.startsWith("faazio://")) {
    issues.push("The tap route must be a faazio:// deep link.");
  }
  if (route.length > 256) issues.push("The tap route is too long.");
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

/** The single canonical hero widget for this surface: one poster, optional tap and schedule. */
export function heroWidget(
  surface: (typeof HERO_SURFACES)[number],
  draft: HeroDraft,
): SduiWidget {
  const { startsAt, endsAt } = draft;
  const route = draft.route.trim();
  return {
    widget_id: surface.widgetId,
    type: "HERO_PROMO_BANNER",
    slot: "hero_banner",
    priority: 1,
    // The app's hero frame is 7:2 and the Studio cropper uploads the poster at exactly that shape,
    // so the widget must say 7:2 — any other value is a lie the next renderer would trust.
    media: {
      kind: "image",
      url: normalizeMediaUrl(draft.imageUrl.trim(), config.mediaCdnBase),
      aspect_ratio: "7:2",
    },
    ...(route ? { action: { type: "DEEP_LINK" as const, route } } : {}),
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
 * Insert or replace this surface's hero in a layout. A screen has one hero slot, so every
 * other `HERO_PROMO_BANNER` in the scope is evicted and the published widget takes priority 1.
 * A null layout starts from a minimal header-only layout (the schema allows zero widgets).
 */
export function withHero(
  layout: SduiLayoutPayload | null,
  surface: (typeof HERO_SURFACES)[number],
  draft: HeroDraft,
): SduiLayoutPayload {
  const base: SduiLayoutPayload = layout ?? {
    schema_version: "1.2",
    header_theme: defaultHeaderThemeFor(surface.vertical),
    widgets: [],
  };
  const others = base.widgets.filter((w) => w.type !== "HERO_PROMO_BANNER");
  return { ...base, widgets: [heroWidget(surface, draft), ...others] };
}

/** Drop every hero widget from a layout: the surface keeps its header theme and no hero. */
export function withoutHero(
  layout: SduiLayoutPayload,
  _surface?: (typeof HERO_SURFACES)[number],
): SduiLayoutPayload {
  return { ...layout, widgets: layout.widgets.filter((w) => w.type !== "HERO_PROMO_BANNER") };
}

/** Read a live hero widget back into the form. */
export function heroDraftFromWidget(widget: SduiWidget | undefined | null): HeroDraft | null {
  if (!widget) return null;
  const start = widget.schedule?.starts_at_utc;
  const end = widget.schedule?.expires_at_utc;
  return {
    imageUrl: widget.media?.url ? normalizeMediaUrl(widget.media.url, config.mediaCdnBase) : "",
    route: widget.action?.type === "DEEP_LINK" ? (widget.action.route ?? "") : "",
    startsAt: start ? start.slice(0, 10) : "",
    endsAt: end ? end.slice(0, 10) : "",
  };
}

/** The surface's canonical live hero widget (or any live HERO_PROMO_BANNER as a legacy fallback). */
export function liveHeroWidget(
  widgets: SduiWidget[],
  surface: (typeof HERO_SURFACES)[number],
): SduiWidget | null {
  return (
    widgets.find((w) => w.type === "HERO_PROMO_BANNER" && w.widget_id === surface.widgetId) ??
    widgets.find((w) => w.type === "HERO_PROMO_BANNER") ??
    null
  );
}

/** Screen scope for a hero surface (every hero surface renders the `home` screen). */
export function heroScreen(surface: (typeof HERO_SURFACES)[number]): SduiScreen {
  return "home";
}
