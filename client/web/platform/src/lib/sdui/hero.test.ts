import { describe, expect, it } from "vitest";
import {
  EMPTY_HERO_DRAFT,
  HERO_SURFACES,
  heroDraftFromWidget,
  heroIssues,
  heroSurfaceFor,
  heroWidget,
  liveHeroWidget,
  withHero,
  withoutHero,
} from "./hero";

const draft = {
  imageUrl: "https://img.faazio.com/sdui/image/a.webp",
  route: "faazio://mart/category/sub_v3_sm_milk",
  startsAt: "",
  endsAt: "",
};

describe("HERO_SURFACES", () => {
  it("has one canonical widget per surface", () => {
    expect(HERO_SURFACES.map((s) => s.screen)).toEqual(["home", "mart", "food", "pharma"]);
    expect(HERO_SURFACES.map((s) => s.widgetId)).toEqual([
      "hero_home",
      "hero_mart",
      "hero_food",
      "hero_pharma",
    ]);
  });
});

describe("heroIssues", () => {
  it("accepts a poster with an optional route", () => {
    expect(heroIssues(draft)).toEqual([]);
    expect(heroIssues({ ...EMPTY_HERO_DRAFT, imageUrl: draft.imageUrl })).toEqual([]);
  });

  it("requires an https poster and a valid route", () => {
    expect(heroIssues({ ...EMPTY_HERO_DRAFT, imageUrl: "" })).toContain("A poster image is required.");
    expect(heroIssues({ ...EMPTY_HERO_DRAFT, imageUrl: "http://x/y.jpg" })).toContain(
      "The poster must be an https CDN URL.",
    );
    expect(heroIssues({ ...draft, route: "https://example.com" })).toContain(
      "The tap route must be a faazio:// deep link.",
    );
  });

  it("requires both dates or neither", () => {
    expect(heroIssues({ ...draft, startsAt: "2026-12-01" })).toContain(
      "Set both dates, or leave both blank to run until replaced.",
    );
    expect(heroIssues({ ...draft, startsAt: "2026-12-05", endsAt: "2026-12-01" })).toContain(
      "End must be after start.",
    );
  });
});

describe("heroWidget", () => {
  it("builds the surface's canonical 7:2 hero with its route", () => {
    const surface = heroSurfaceFor("mart");
    const widget = heroWidget(surface, draft);
    expect(widget.widget_id).toBe("hero_mart");
    expect(widget.type).toBe("HERO_PROMO_BANNER");
    expect(widget.slot).toBe("hero_banner");
    expect(widget.priority).toBe(1);
    expect(widget.media).toEqual({
      kind: "image",
      url: "https://img.faazio.com/sdui/image/a.webp",
      aspect_ratio: "7:2",
    });
    expect(widget.action).toEqual({ type: "DEEP_LINK", route: draft.route });
  });

  it("maps a schedule to the widget's UTC window", () => {
    const widget = heroWidget(heroSurfaceFor("home"), {
      ...draft,
      startsAt: "2026-12-01",
      endsAt: "2026-12-31",
    });
    expect(widget.schedule).toEqual({
      starts_at_utc: "2026-12-01T00:00:00.000Z",
      expires_at_utc: "2026-12-31T23:59:59.000Z",
      on_expire_action: "LOCK_OVERLAY",
    });
  });
});

describe("withHero", () => {
  it("starts a first publish from the surface's header and the canonical hero", () => {
    const layout = withHero(null, heroSurfaceFor("food"), draft);
    expect(layout.header_theme).toEqual({
      background_hex: "#1627E9",
      search_bar_bg_hex: "#2F80ED",
      status_bar_style: "light",
    });
    expect(layout.widgets.map((w) => w.widget_id)).toEqual(["hero_food"]);
  });

  it("evicts stale higher-priority heroes so the published poster wins", () => {
    const stale = {
      schema_version: "1.2" as const,
      header_theme: { background_hex: "#1627E9", search_bar_bg_hex: "#2F80ED", status_bar_style: "light" as const },
      widgets: [
        { widget_id: "hero_rush_091", type: "HERO_PROMO_BANNER" as const, slot: "hero_banner" as const, priority: 1 },
        { widget_id: "hero_default_001", type: "HERO_PROMO_BANNER" as const, slot: "hero_banner" as const, priority: 2 },
      ],
    };
    const published = withHero(stale, heroSurfaceFor("food"), draft);
    expect(published.widgets.map((w) => w.widget_id)).toEqual(["hero_food"]);
    expect(published.widgets[0]?.priority).toBe(1);
  });

  it("replaces the surface hero on a second publish instead of stacking", () => {
    const first = withHero(null, heroSurfaceFor("mart"), draft);
    const second = withHero(first, heroSurfaceFor("mart"), {
      ...draft,
      imageUrl: "https://img.faazio.com/new.webp",
    });
    expect(second.widgets).toHaveLength(1);
    expect(second.widgets[0]?.media?.url).toBe("https://img.faazio.com/new.webp");
  });
});

describe("withoutHero", () => {
  it("clears the hero and keeps the header theme", () => {
    const layout = withHero(null, heroSurfaceFor("home"), draft);
    const cleared = withoutHero(layout);
    expect(cleared.widgets).toEqual([]);
    expect(cleared.header_theme).toEqual(layout.header_theme);
  });
});

describe("heroDraftFromWidget", () => {
  it("reads the poster, route and schedule back", () => {
    const widget = heroWidget(heroSurfaceFor("home"), {
      ...draft,
      startsAt: "2026-12-01",
      endsAt: "2026-12-31",
    });
    expect(heroDraftFromWidget(widget)).toEqual({
      imageUrl: "https://img.faazio.com/sdui/image/a.webp",
      route: draft.route,
      startsAt: "2026-12-01",
      endsAt: "2026-12-31",
    });
    expect(heroDraftFromWidget(null)).toBeNull();
  });

  it("normalizes a retired media host when loading a stored widget", () => {
    const widget = heroWidget(heroSurfaceFor("home"), draft);
    widget.media!.url = "https://img.faazio.in/media/7d/object.webp";
    expect(heroDraftFromWidget(widget)?.imageUrl).toBe("https://img.faazio.com/media/7d/object.webp");
  });
});

describe("liveHeroWidget", () => {
  it("prefers the surface's canonical widget over a legacy id", () => {
    const surface = heroSurfaceFor("food");
    const legacy = heroWidget(surface, draft);
    legacy.widget_id = "hero_rush_091";
    const canonical = heroWidget(surface, draft);
    expect(liveHeroWidget([legacy, canonical], surface)?.widget_id).toBe("hero_food");
    expect(liveHeroWidget([legacy], surface)?.widget_id).toBe("hero_rush_091");
    expect(liveHeroWidget([], surface)).toBeNull();
  });
});
