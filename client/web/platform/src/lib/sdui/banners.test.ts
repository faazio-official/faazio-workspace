import { describe, expect, it } from "vitest";
import {
  BANNER_SURFACES,
  bannerIssues,
  bannerRoute,
  draftFromWidget,
  surfaceByKey,
  withBanner,
  withHouseBanner,
  withoutBanner,
} from "./banners";
import type { SduiSection } from "@/data/types";

const draft = {
  headline: "Weekend sale",
  subtitle: "Up to 40% off",
  cta: "Shop Now",
  imageUrl: "https://img.faazio.in/banner.webp",
  couponCode: "",
  startsAt: "",
  endsAt: "",
};

const home = surfaceByKey("HOME");
const mart = surfaceByKey("MART");

function section(id: string, banners: SduiSection["banners"] = []): SduiSection {
  return { id, title: id, accent: "#000000", productIds: [], banners };
}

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

  it("rejects a bad coupon and an inverted window", () => {
    expect(bannerIssues({ ...draft, couponCode: "bad code" })).toHaveLength(1);
    expect(
      bannerIssues({ ...draft, startsAt: "2026-12-05", endsAt: "2026-12-01" }),
    ).toContain("End must be after start.");
  });
});

describe("bannerRoute", () => {
  it("builds the only deep link the app resolves", () => {
    expect(bannerRoute({ ...draft, couponCode: " Save40 " })).toBe("faazio://food/offers/SAVE40");
    expect(bannerRoute(draft)).toBe("");
  });
});

describe("withBanner", () => {
  it("creates a one-widget layout when none exists", () => {
    const layout = withBanner(null, home, draft);
    expect(layout.widgets).toHaveLength(1);
    expect(layout.widgets[0]?.widget_id).toBe("hero_home");
    expect(layout.widgets[0]?.priority).toBe(1);
    expect(layout.widgets[0]?.media?.aspect_ratio).toBe("16:9");
    expect(layout.widgets[0]?.action?.type).toBe("NONE");
  });

  it("replaces in place and keeps other widgets", () => {
    const first = withBanner(null, home, draft);
    const second = withBanner(first, home, { ...draft, headline: "New" });
    expect(second.widgets).toHaveLength(1);
    expect(second.widgets[0]?.copy?.headline).toBe("New");

    const third = withBanner(second, home, draft);
    expect(third.widgets.map((w) => w.widget_id)).toEqual(["hero_home"]);
    expect(third.widgets[0]?.priority).toBe(1);
  });

  it("emits a schedule only when both dates are set, and a deep link only with a coupon", () => {
    const scheduled = withBanner(null, home, { ...draft, startsAt: "2026-12-01", endsAt: "2026-12-31", couponCode: "XMAS" });
    const widget = scheduled.widgets[0];
    expect(widget?.schedule?.starts_at_utc).toBe("2026-12-01T00:00:00.000Z");
    expect(widget?.schedule?.expires_at_utc).toBe("2026-12-31T23:59:59.000Z");
    expect(widget?.schedule?.on_expire_action).toBe("LOCK_OVERLAY");
    expect(widget?.action).toEqual({ type: "DEEP_LINK", route: "faazio://food/offers/XMAS" });
    expect(widget?.copy?.code).toBe("XMAS");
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
    const widget = withBanner(null, home, { ...draft, couponCode: "SAVE40", startsAt: "2026-12-01", endsAt: "2026-12-31" })
      .widgets[0];
    expect(draftFromWidget(widget)).toEqual({
      headline: "Weekend sale",
      subtitle: "Up to 40% off",
      cta: "Shop Now",
      imageUrl: "https://img.faazio.in/banner.webp",
      couponCode: "SAVE40",
      startsAt: "2026-12-01",
      endsAt: "2026-12-31",
    });
    expect(draftFromWidget(null)).toBeNull();
  });
});

describe("withHouseBanner", () => {
  const sections = [section("adBanner", [{ id: "hbh-1", title: "Old" }]), section("dealsOfDay")];

  it("replaces the fallback leaf and leaves other sections alone", () => {
    const next = withHouseBanner(sections, home, draft);
    expect(next[0]?.banners).toEqual([
      { id: "adBanner-1", title: "Weekend sale", subtitle: "Up to 40% off", imageUrl: "https://img.faazio.in/banner.webp" },
    ]);
    expect(next[1]).toEqual(sections[1]);
    expect(sections[0]?.banners).toHaveLength(1);
  });

  it("clears the fallback with a null draft", () => {
    expect(withHouseBanner(sections, home, null)[0]?.banners).toEqual([]);
  });

  it("is a no-op for a surface without a house section", () => {
    const food = surfaceByKey("FOOD");
    const next = withHouseBanner(sections, food, draft);
    expect(next[0]).toEqual(sections[0]);
  });
});
