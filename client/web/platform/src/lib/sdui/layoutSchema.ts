"use client";
// SDUI layout contract (schema 1.2), mirrored from the Go validator in
// server/gateway/internal/sdui/control.go. The Go check is authoritative on publish; this Zod
// schema gives the admin inline feedback and blocks a malformed import before it leaves the browser.
import { z } from "zod";

export const SDUI_SCHEMA_VERSION = "1.2";
export const SDUI_TTL_SECONDS = 60;

/**
 * A banner vertical. One per customer surface that renders a hero; `grocery` was folded into Mart
 * and never had a surface, so it is not a scope a layout can be published into.
 */
export const SDUI_VERTICALS = ["home", "mart", "food", "pharma"] as const;

/** Only `home` has a renderer today; `category_landing` has no screen on the client. */
export const SDUI_SCREENS = ["home"] as const;

/** `hero_banner` is the only slot a banner layout uses. */
export const SDUI_SLOTS = ["hero_banner"] as const;

/** One widget type: the promo hero. The rail/pill/strip types had no renderer and no author. */
export const SDUI_WIDGET_TYPES = ["HERO_PROMO_BANNER"] as const;

export const SDUI_MEDIA_KINDS = ["image"] as const;
export const SDUI_EXPIRE_ACTIONS = ["SWAP_TO_FALLBACK", "LOCK_OVERLAY"] as const;
export const SDUI_ASPECT_RATIOS = ["7:2", "16:10", "16:9", "1:1", "4:3", "3:2", "2:3", "9:16"] as const;

const hex = z.string().regex(/^#[0-9A-Fa-f]{6}$/, "must be a #RRGGBB hex colour");
const widgetId = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_]{2,63}$/, "lower-case letters, digits, underscores (3-64 chars)");
const httpsUrl = z
  .string()
  .refine((v) => v === "" || v.startsWith("https://"), "must be an https:// CDN URL");

/** The sub-apps a sector tile can open. Cross-sub-app access happens only through Home. */
export const SDUI_SECTOR_APPS = ["mart", "food", "pharma"] as const;

export const sduiSectorTileSchema = z
  .object({
    id: widgetId,
    label: z.string().min(1, "required").max(24),
    subtitle: z.string().max(40).optional(),
    badge: z.string().max(12).optional(),
    accent_hex: hex,
    app: z.enum(SDUI_SECTOR_APPS),
    route: z
      .string()
      .refine((v) => v === "" || v.startsWith("faazio://"), "must start with faazio://")
      .optional(),
    /** Optional authored tile artwork: an https CDN URL or a registry media key. */
    image_url: z
      .string()
      .max(512)
      .refine(
        (v) => v === "" || /^(https?:\/\/|r2:|\/)/.test(v),
        "must be an https image URL or a media key",
      )
      .optional(),
    enabled: z.boolean(),
  })
  .strict();

export const sduiHeaderThemeSchema = z
  .object({
    background_hex: hex,
    search_bar_bg_hex: hex,
    status_bar_style: z.enum(["light", "dark"]),
    /** Rotating search hints; empty means the app's built-in hint. */
    search_placeholders: z.array(z.string().min(1).max(48)).max(6).optional(),
    /** App-switcher chips under the search bar; empty means the app's default three. */
    sector_tiles: z.array(sduiSectorTileSchema).max(6).optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    const seen = new Set<string>();
    (val.sector_tiles ?? []).forEach((tile, i) => {
      if (seen.has(tile.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["sector_tiles", i, "id"],
          message: "duplicate sector tile id",
        });
      }
      seen.add(tile.id);
    });
  });

export const sduiMediaSchema = z
  .object({
    kind: z.enum(SDUI_MEDIA_KINDS),
    url: httpsUrl,
    fallback_image_url: httpsUrl.optional(),
    aspect_ratio: z.enum(SDUI_ASPECT_RATIOS),
  })
  .strict();

export const sduiScheduleSchema = z
  .object({
    starts_at_utc: z.string().datetime({ offset: false }).or(z.string().datetime()),
    expires_at_utc: z.string().datetime({ offset: false }).or(z.string().datetime()),
    on_expire_action: z.enum(SDUI_EXPIRE_ACTIONS),
    fallback_widget_id: z.string().optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    const start = Date.parse(val.starts_at_utc);
    const end = Date.parse(val.expires_at_utc);
    if (!Number.isNaN(start) && !Number.isNaN(end) && end <= start) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["expires_at_utc"],
        message: "must be after starts_at_utc",
      });
    }
    if (val.on_expire_action === "SWAP_TO_FALLBACK" && !val.fallback_widget_id?.trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["fallback_widget_id"],
        message: "required when on_expire_action is SWAP_TO_FALLBACK",
      });
    }
  });

export const sduiActionSchema = z
  .object({
    type: z.enum(["DEEP_LINK", "NONE"]),
    route: z.string().optional(),
    auto_apply_coupon: z
      .string()
      .regex(/^[A-Z0-9]{3,24}$/, "3-24 upper-case letters or digits")
      .optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.type === "DEEP_LINK" && !val.route?.startsWith("faazio://")) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["route"],
        message: "must start with faazio://",
      });
    }
  });

export const sduiCopySchema = z
  .object({
    eyebrow: z.string().max(32).optional(),
    headline: z.string().max(60).optional(),
    accent_headline: z.string().max(12).optional(),
    body: z.string().max(120).optional(),
    code_label: z.string().max(12).optional(),
    code: z.string().max(24).optional(),
    cta: z.string().max(28).optional(),
  })
  .strict();

/** `HH:MM` in IST. Empty means "no window". */
export const DAYPART_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export const sduiWidgetSchema = z
  .object({
    widget_id: widgetId,
    type: z.enum(SDUI_WIDGET_TYPES),
    slot: z.enum(SDUI_SLOTS),
    priority: z.number().int().min(1, "must be 1 or greater"),
    media: sduiMediaSchema.optional(),
    schedule: sduiScheduleSchema.optional(),
    action: sduiActionSchema.optional(),
    copy: sduiCopySchema.optional(),
    // Section knobs mirrored from the feed plane, so a widget that names one round-trips through
    // publish instead of being rejected by this strict object. Bounds match the gateway.
    activeWindows: z
      .array(
        z.object({
          start: z.string().regex(DAYPART_RE, "Use HH:MM"),
          end: z.string().regex(DAYPART_RE, "Use HH:MM"),
        }),
      )
      .max(8)
      .optional(),
    maxDistanceKm: z.number().min(0).max(100).optional(),
    inlineAds: z.boolean().optional(),
  })
  .strict();

export const sduiLayoutSchema = z
  .object({
    schema_version: z.literal(SDUI_SCHEMA_VERSION),
    header_theme: sduiHeaderThemeSchema,
    // Empty is valid: a header theme can publish before any hero widget exists.
    widgets: z.array(sduiWidgetSchema).max(6),
  })
  .strict()
  .superRefine((val, ctx) => {
    const ids = new Set<string>();
    const priorities = new Set<number>();
    val.widgets.forEach((w, i) => {
      if (ids.has(w.widget_id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["widgets", i, "widget_id"],
          message: "duplicate widget_id",
        });
      }
      ids.add(w.widget_id);
      if (priorities.has(w.priority)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["widgets", i, "priority"],
          message: "duplicate priority",
        });
      }
      priorities.add(w.priority);
    });
    val.widgets.forEach((w, i) => {
      const fb = w.schedule?.fallback_widget_id;
      if (!fb) return;
      if (fb === w.widget_id) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["widgets", i, "schedule", "fallback_widget_id"],
          message: "cannot point at itself",
        });
      } else if (!ids.has(fb)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["widgets", i, "schedule", "fallback_widget_id"],
          message: `fallback widget ${fb} is not in this layout`,
        });
      }
    });
  });

export type SduiLayoutPayload = z.infer<typeof sduiLayoutSchema>;
export type SduiWidget = z.infer<typeof sduiWidgetSchema>;
export type SduiHeaderTheme = z.infer<typeof sduiHeaderThemeSchema>;
export type SduiVertical = (typeof SDUI_VERTICALS)[number];
export type SduiScreen = (typeof SDUI_SCREENS)[number];

/**
 * The header every screen paints before its first publish. The Studio starts a scope with no
 * published document from this theme rather than inventing one per call site, so a first publish has a
 * valid header to send (the apps fall back to the same colours in their built-in header).
 */
export const DEFAULT_HEADER_THEME: SduiHeaderTheme = {
  background_hex: "#1627E9",
  search_bar_bg_hex: "#2F80ED",
  status_bar_style: "light",
};

/**
 * The built-in header each surface actually paints with no document published, so a first publish
 * starts from what the customer app already shows: the blue hub on Home, and the Mart / Pharma
 * brand band (with its white search pill) on those sub-apps. Publishing a Mart banner therefore
 * leaves the Mart header looking as it did instead of repainting it with Home's blue.
 * Food publishes its own document today, so its default stays the Home one.
 */
export const SURFACE_DEFAULT_HEADER_THEMES: Record<SduiVertical, SduiHeaderTheme> = {
  home: DEFAULT_HEADER_THEME,
  mart: { background_hex: "#FFC107", search_bar_bg_hex: "#FFFFFF", status_bar_style: "dark" },
  food: DEFAULT_HEADER_THEME,
  pharma: { background_hex: "#14B8A6", search_bar_bg_hex: "#FFFFFF", status_bar_style: "dark" },
};

/** The pre-publish header theme for a surface (an unknown vertical gets the Home hub default). */
export function defaultHeaderThemeFor(vertical: string): SduiHeaderTheme {
  const theme = SURFACE_DEFAULT_HEADER_THEMES[vertical as SduiVertical];
  return { ...(theme ?? DEFAULT_HEADER_THEME) };
}

export interface LayoutIssue {
  path: string;
  message: string;
}

/** Validate a layout object and flatten its issues into `path: message` rows for the error panel. */
export function validateLayout(input: unknown): { data?: SduiLayoutPayload; issues: LayoutIssue[] } {
  const parsed = sduiLayoutSchema.safeParse(input);
  if (parsed.success) return { data: parsed.data, issues: [] };
  return {
    issues: parsed.error.issues.map((issue) => ({
      path: issue.path.length ? issue.path.join(".") : "$",
      message: issue.message,
    })),
  };
}

// ── Section contract (feed plane) ────────────────────────────────────────────────────────────────
// Bounds mirror `validSections` in server/gateway/internal/sdui/handler.go, which stays authoritative
// on publish. This schema exists so the Inspector can refuse an obviously broken edit before the
// round-trip, and so the JSON editor's errors name the exact field.

/** Deep links the trailing CTA may open. Anything else must be a `faazio://` route of the same shape. */
export const SDUI_ROUTE_PRESETS = [
  { value: "faazio://mart", label: "Mart home" },
  { value: "faazio://food", label: "Food home" },
  { value: "faazio://pharma", label: "Pharma home" },
  { value: "faazio://deals", label: "Deals" },
] as const;

/**
 * The deep-link shapes the CTA may carry:
 *  - `faazio://<vertical>` — the vertical's own screen;
 *  - `faazio://<vertical>/category/<id>` — a category or sub-category vertical list;
 *  - `faazio://<vertical>/stores` — the vertical's venue list;
 *  - `faazio://deals/section/<sectionId>` — the full list of a metric-only rail.
 * Any other `faazio://<app>/<path>` route an older document already carries stays valid so it
 * round-trips through publish instead of being rejected.
 */
const SDUI_ROUTE_RE =
  /^faazio:\/\/[a-z0-9][a-z0-9-]*(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)*(?:\?[^\s]*)?$/i;

/** True for a route the mobile resolver understands (`faazio://<app>[/<path>]`). */
export function isValidSduiRoute(route: string): boolean {
  const value = route.trim();
  return value.length > 0 && value.length <= 256 && SDUI_ROUTE_RE.test(value);
}

export const SDUI_SECTION_KINDS = [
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

const ref = z.string().min(1).max(64);

export const sduiSectionSchema = z.object({
  id: z
    .string()
    .min(1)
    .max(32)
    .regex(/^[A-Za-z0-9_-]+$/, "Use letters, digits, - and _ only"),
  title: z.string().max(120),
  subtitle: z.string().max(200).optional(),
  accent: z.string().max(16),
  // Empty stays valid: documents published before the kind field existed compile via their id.
  kind: z.enum(SDUI_SECTION_KINDS).or(z.literal("")).optional(),
  fillMode: z.enum(["pinned", "pinned_auto", "auto"]).optional(),
  limit: z.number().int().min(0).max(100).optional(),
  sort: z.enum(["newest", "discount", "top_rated", "price_asc", "most_bought"]).optional(),
  hideWhenEmpty: z.boolean().optional(),
  productIds: z.array(ref).max(100),
  storeIds: z.array(ref).max(100).optional(),
  // A picked root category matches its whole subtree server-side (the product row carries the
  // leaf), so both a root category and a leaf sub-category are valid here.
  taxonomyCategoryIds: z.array(ref).max(40).optional(),
  districtIds: z.array(ref).max(60).optional(),
  // IST selling windows (migration 0195 semantics). Empty means all day, 00:00–23:59; non-empty means
  // live inside any one window, so a breakfast and a dinner slot share one section row.
  activeWindows: z
    .array(
      z.object({
        start: z.string().regex(DAYPART_RE, "Use HH:MM"),
        end: z.string().regex(DAYPART_RE, "Use HH:MM"),
      }),
    )
    .max(8)
    .optional(),
  // Straight-line band from the shopper's fix; 0 means unbounded. Applied server-side per request.
  maxDistanceKm: z.number().min(0).max(100).optional(),
  // Inline sponsored ads inside this rail (0208). Absent = ON; the engine owns the count.
  inlineAds: z.boolean().optional(),
  // Explicit "View all >" label and its deep link. The destination is auto-derived from the
  // section's own taxonomyCategoryIds / kind / sort (see `deriveAutoSeeAllRoute` in
  // lib/sdui/studio.ts); the route stays stored so an older document and a manual override
  // round-trip unchanged.
  seeAllLabel: z.string().max(40).optional(),
  seeAllRoute: z
    .string()
    .max(256)
    .refine((value) => value === "" || isValidSduiRoute(value), "Must be a faazio:// deep link")
    .optional(),
  activeFrom: z.string().regex(DAYPART_RE, "Use HH:MM").optional().or(z.literal("")),
  activeTo: z.string().regex(DAYPART_RE, "Use HH:MM").optional().or(z.literal("")),
  preset: z.record(z.string(), z.unknown()).optional(),
  chips: z.array(z.record(z.string(), z.unknown())).max(20).optional(),
  banners: z.array(z.record(z.string(), z.unknown())).max(8).optional(),
  campaigns: z.array(z.record(z.string(), z.unknown())).max(20).optional(),
  // Surface + display fields the Studio authors and the gateway now persists verbatim. The surface is
  // what keeps a rail on its own screen; the document order is what orders it.
  vertical: z.enum(["home", "mart", "food", "pharma"]).optional(),
  screen: z.enum(["home", "mart", "food", "pharma"]).optional(),
  hidden: z.boolean().optional(),
});

export type SduiSectionDraft = z.infer<typeof sduiSectionSchema>;

/** Validate one section JSON document, returning the parsed section or path-addressed issues. */
export function validateSection(input: unknown): {
  data?: SduiSectionDraft;
  issues: LayoutIssue[];
} {
  const parsed = sduiSectionSchema.safeParse(input);
  if (parsed.success) return { data: parsed.data, issues: [] };
  return {
    issues: parsed.error.issues.map((issue) => ({
      path: issue.path.length ? issue.path.join(".") : "$",
      message: issue.message,
    })),
  };
}
