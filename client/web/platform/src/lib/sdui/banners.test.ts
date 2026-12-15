import { describe, expect, it } from "vitest";
import {
  BANNER_SURFACES,
  bannerIssues,
  bannerWidgets,
  draftFromWidget,
  surfaceByKey,
  withBanner,
  withoutBanner,
} from "./banners";
import { SDUI_SCHEMA_VERSION, validateLayout } from "./layoutSchema";

const draft = {
  imageUrl: "https://img.faazio.com/banner.webp",
  startsAt: "",
  endsAt: "",
};

const home = surfaceByKey("HOME");
const mart = surfaceByKey("MART");

describe("banner surfaces", () => {
  it("covers every banner placement once with a unique widget id", () => {
    const ids = BANNER_SURFACES.map((s) => s.widgetId);
    expect(new Set(ids).size).toBe(ids.length);
    expect(BANNER_SURFACES.map((s) => s.key)).toEqual(["HOME", "MART", "FOOD", "PHARMA"]);
  });
});

describe("bannerIssues", () => {
  it("accepts a complete draft", () => {
    expect(bannerIssues(draft)).toEqual([]);
  });

  it("requires an https poster", () => {
    expect(bannerIssues({ ...draft, imageUrl: "" })).toContain("A poster image is required.");
    expect(bannerIssues({ ...draft, imageUrl: "http://x/y.jpg" })).toContain(
      "The poster must be an https CDN URL.",
    );
  });

  it("needs both dates or neither, and an ordered window", () => {
    expect(bannerIssues({ ...draft, startsAt: "2026-12-01" })).toContain(
      "Set both dates, or leave both blank to run until replaced.",
    );
    expect(bannerIssues({ ...draft, endsAt: "2026-12-01" })).toContain(
      "Set both dates, or leave both blank to run until replaced.",
    );
    expect(
      bannerIssues({ ...draft, startsAt: "2026-12-05", endsAt: "2026-12-01" }),
    ).toContain("End must be after start.");
  });
});

describe("withBanner", () => {
  it("creates a one-widget, image-only layout when none exists", () => {
    const layout = withBanner(null, home, draft);
    expect(layout.widgets).toHaveLength(1);
    expect(layout.widgets[0]?.widget_id).toBe("hero_home");
    expect(layout.widgets[0]?.priority).toBe(1);
    expect(layout.widgets[0]?.media?.url).toBe(draft.imageUrl);
    expect(layout.widgets[0]?.media?.aspect_ratio).toBe("7:2");
    expect(layout.widgets[0]?.copy).toBeUndefined();
    expect(layout.widgets[0]?.action).toBeUndefined();
    expect(layout.widgets[0]?.schedule).toBeUndefined();
  });

  it("replaces in place and keeps other widgets", () => {
    const first = withBanner(null, mart, draft);
    const second = withBanner(first, mart, { ...draft, imageUrl: "https://img.faazio.com/new.webp" });
    expect(second.widgets).toHaveLength(1);
    expect(second.widgets[0]?.media?.url).toBe("https://img.faazio.com/new.webp");
  });

  it("evicts a stale higher-priority hero so the published poster wins the slot", () => {
    // The shape production shipped: a `0148` bootstrap hero at priority 1 plus its fallback at 2,
    // and the poster the admin just uploaded appended at priority 3. The app renders the first live
    // hero, so the poster could never appear until the older heroes are gone.
    const stale = {
      schema_version: "1.2" as const,
      header_theme: { background_hex: "#2B0909", search_bar_bg_hex: "#421414", status_bar_style: "light" as const },
      widgets: [
        {
          widget_id: "hero_rush_091",
          type: "HERO_PROMO_BANNER" as const,
          slot: "hero_banner" as const,
          priority: 1,
          copy: { headline: "Flat 40% OFF", code: "FESTIVE40" },
        },
        {
          widget_id: "hero_default_001",
          type: "HERO_PROMO_BANNER" as const,
          slot: "hero_banner" as const,
          priority: 2,
          copy: { headline: "Hot meals, 30 minutes" },
        },
      ],
    };
    const published = withBanner(stale, surfaceByKey("FOOD"), draft);
    expect(published.widgets).toHaveLength(1);
    expect(published.widgets[0]?.widget_id).toBe("hero_food");
    expect(published.widgets[0]?.priority).toBe(1);
    expect(published.widgets[0]?.media?.url).toBe(draft.imageUrl);
  });

  it("promotes the surface hero to priority 1 and renumbers the rest", () => {
    const layout = withBanner(null, home, draft);
    const result = withBanner({ ...layout, widgets: [...layout.widgets] }, home, draft);
    expect(result.widgets.map((w) => w.priority)).toEqual([1]);
  });

  it("emits a schedule only when both dates are set", () => {
    const scheduled = withBanner(null, home, { ...draft, startsAt: "2026-12-01", endsAt: "2026-12-31" });
    const widget = scheduled.widgets[0];
    expect(widget?.schedule?.starts_at_utc).toBe("2026-12-01T00:00:00.000Z");
    expect(widget?.schedule?.expires_at_utc).toBe("2026-12-31T23:59:59.000Z");
    expect(widget?.schedule?.on_expire_action).toBe("LOCK_OVERLAY");
  });

  it("starts a first Mart publish from the Mart header, not the Home hub blue", () => {
    const layout = withBanner(null, mart, draft);
    expect(layout.header_theme).toEqual({
      background_hex: "#FFC107",
      search_bar_bg_hex: "#FFFFFF",
      status_bar_style: "dark",
    });
  });
});

describe("bannerWidgets", () => {
  // The studio publishes every slide of the hero carousel; it used to publish only slide 0 and to
  // refuse to publish at all without a poster. Both slides must reach the widget plane, and a hero
  // with no usable poster must still leave a publishable (header-only) layout.
  it("maps every carousel slide to its own hero widget", () => {
    const widgets = bannerWidgets(home, [
      draft,
      { ...draft, imageUrl: "https://img.faazio.com/second.webp" },
    ]);
    expect(widgets.map((w) => w.widget_id)).toEqual(["hero_home", "hero_home_2"]);
    expect(widgets.map((w) => w.priority)).toEqual([1, 2]);
    expect(widgets.map((w) => w.media?.url)).toEqual([
      "https://img.faazio.com/banner.webp",
      "https://img.faazio.com/second.webp",
    ]);
    expect(new Set(widgets.map((w) => w.widget_id)).size).toBe(widgets.length);
  });

  it("keeps the surface widget id on the first slide so a publish replaces the live hero", () => {
    const widgets = bannerWidgets(surfaceByKey("FOOD"), [draft]);
    expect(widgets).toHaveLength(1);
    expect(widgets[0]?.widget_id).toBe("hero_food");
  });

  it("builds no widgets for an empty hero, and the header-only layout still validates", () => {
    expect(bannerWidgets(home, [])).toEqual([]);
    const headerTheme = {
      background_hex: "#2B0909",
      search_bar_bg_hex: "#421414",
      status_bar_style: "light" as const,
    };
    const check = validateLayout({
      schema_version: SDUI_SCHEMA_VERSION,
      header_theme: headerTheme,
      widgets: [],
    });
    expect(check.issues).toEqual([]);
    expect(check.data?.widgets).toEqual([]);
  });

  it("validates the full published payload with several hero widgets", () => {
    const check = validateLayout({
      schema_version: SDUI_SCHEMA_VERSION,
      header_theme: {
        background_hex: "#2B0909",
        search_bar_bg_hex: "#421414",
        status_bar_style: "light",
      },
      widgets: bannerWidgets(home, [draft, { ...draft, imageUrl: "https://img.faazio.com/b.webp" }]),
    });
    expect(check.issues).toEqual([]);
    expect(check.data?.widgets).toHaveLength(2);
  });
});

describe("withoutBanner", () => {
  it("removes the surface widget and renumbers priorities", () => {
    const layout = withBanner(null, mart, draft);
    expect(withoutBanner(layout, home)?.widgets.map((w) => w.widget_id)).toEqual(["hero_mart"]);
  });

  it("returns null when the banner is the only widget", () => {
    const layout = withBanner(null, home, draft);
    expect(withoutBanner(layout, home)).toBeNull();
  });
});

describe("draftFromWidget", () => {
  it("round-trips a published banner", () => {
    const widget = withBanner(null, home, { ...draft, startsAt: "2026-12-01", endsAt: "2026-12-31" })
      .widgets[0];
    expect(draftFromWidget(widget)).toEqual({
      imageUrl: "https://img.faazio.com/banner.webp",
      startsAt: "2026-12-01",
      endsAt: "2026-12-31",
    });
    expect(draftFromWidget(null)).toBeNull();
  });

  it("normalizes a retired media host when loading a stored widget", () => {
    const widget = withBanner(null, home, draft).widgets[0]!;
    widget.media!.url = "https://img.faazio.com/media/7d/object.webp";
    expect(draftFromWidget(widget)?.imageUrl).toBe("https://img.faazio.com/media/7d/object.webp");
  });
});
