import { describe, expect, it } from "vitest";
import {
  BANNER_SURFACES,
  bannerIssues,
  draftFromWidget,
  surfaceByKey,
  withBanner,
  withoutBanner,
} from "./banners";

const draft = {
  imageUrl: "https://img.faazio.in/banner.webp",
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
    expect(layout.widgets[0]?.media?.aspect_ratio).toBe("16:10");
    expect(layout.widgets[0]?.copy).toBeUndefined();
    expect(layout.widgets[0]?.action).toBeUndefined();
    expect(layout.widgets[0]?.schedule).toBeUndefined();
  });

  it("replaces in place and keeps other widgets", () => {
    const first = withBanner(null, mart, draft);
    const second = withBanner(first, mart, { ...draft, imageUrl: "https://img.faazio.in/new.webp" });
    expect(second.widgets).toHaveLength(1);
    expect(second.widgets[0]?.media?.url).toBe("https://img.faazio.in/new.webp");
  });

  it("emits a schedule only when both dates are set", () => {
    const scheduled = withBanner(null, home, { ...draft, startsAt: "2026-12-01", endsAt: "2026-12-31" });
    const widget = scheduled.widgets[0];
    expect(widget?.schedule?.starts_at_utc).toBe("2026-12-01T00:00:00.000Z");
    expect(widget?.schedule?.expires_at_utc).toBe("2026-12-31T23:59:59.000Z");
    expect(widget?.schedule?.on_expire_action).toBe("LOCK_OVERLAY");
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
      imageUrl: "https://img.faazio.in/banner.webp",
      startsAt: "2026-12-01",
      endsAt: "2026-12-31",
    });
    expect(draftFromWidget(null)).toBeNull();
  });
});
