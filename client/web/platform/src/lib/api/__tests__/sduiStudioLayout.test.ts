import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ remoteGet: vi.fn(), remotePost: vi.fn() }));

vi.mock("@/lib/api/http", () => ({
  ApiError: class ApiError extends Error {
    constructor(
      public status: number,
      public code: string,
      message: string,
    ) {
      super(message);
      this.name = "ApiError";
    }
  },
  remote: {
    get: h.remoteGet,
    post: h.remotePost,
    put: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
  },
  toCamel: (v: unknown) => v,
  writeAwaited: vi.fn(async () => undefined),
}));

vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn(), message: vi.fn() } }));

import { fetchSduiHomeSections, publishSduiLayout } from "@/lib/api/sduiLayouts";
import { SDUI_SCHEMA_VERSION } from "@/lib/sdui/layoutSchema";

const headerTheme = {
  background_hex: "#1627E9",
  search_bar_bg_hex: "#2F80ED",
  status_bar_style: "light" as const,
};

const stored = {
  schema_version: SDUI_SCHEMA_VERSION,
  version_num: 4,
  district_id: "CHN",
  sections: [{ id: "martRail1", title: "Deals of the day", accent: "#1162D3", productIds: [] }],
  sections_published: true,
  sections_inherited: false,
};

/** The request body the helper sent, without trusting the mock's indexing type. */
const sentBody = (): Record<string, unknown> => {
  const call = h.remotePost.mock.calls[0] as unknown as [string, Record<string, unknown>];
  return call[1];
};

beforeEach(() => {
  h.remoteGet.mockReset();
  h.remotePost.mockReset();
});

describe("fetchSduiHomeSections", () => {
  it("reads the authoring document from the super-admin route, never the public one", async () => {
    h.remoteGet.mockResolvedValue(stored);

    await fetchSduiHomeSections("mart", "home", "CHN");

    expect(h.remoteGet).toHaveBeenCalledWith("/admin/sdui/layout", {
      query: { vertical: "mart", screen: "home", district_id: "CHN" },
      cache: "no-store",
    });
  });

  it("says when the read answered the nationwide document for a district", async () => {
    h.remoteGet.mockResolvedValue({ ...stored, district_id: "", sections_inherited: true });

    const read = await fetchSduiHomeSections("mart", "home", "TRICHY");

    expect(read.sectionsInherited).toBe(true);
    expect(read.version).toBe(4);
    expect(read.sectionsPublished).toBe(true);
  });

  it("keeps an unpublished scope honest", async () => {
    h.remoteGet.mockResolvedValue({
      schema_version: SDUI_SCHEMA_VERSION,
      version_num: 0,
      district_id: "",
      sections: [],
      sections_published: false,
    });

    const read = await fetchSduiHomeSections("food", "home");

    expect(read.sectionsPublished).toBe(false);
    expect(read.sectionsInherited).toBe(false);
  });
});

describe("publishSduiLayout", () => {
  it("sends the loaded version as the publish's base", async () => {
    h.remotePost.mockResolvedValue({ id: "v-5", versionNum: 5 });

    await publishSduiLayout({
      vertical: "mart",
      screen: "home",
      districtId: "CHN",
      payload: {
        schema_version: SDUI_SCHEMA_VERSION,
        header_theme: headerTheme,
        widgets: [],
        sections: [],
      },
      note: "rail",
      baseVersionNum: 4,
    });

    expect(sentBody()["base_version_num"]).toBe(4);
  });

  it("sends base 0 for a first publish, so a lost race is refused rather than overwritten", async () => {
    h.remotePost.mockResolvedValue({ id: "v-1", versionNum: 1 });

    await publishSduiLayout({
      vertical: "pharma",
      screen: "home",
      districtId: "",
      payload: {
        schema_version: SDUI_SCHEMA_VERSION,
        header_theme: headerTheme,
        widgets: [],
        sections: [],
      },
      note: "first",
      baseVersionNum: 0,
    });

    expect(sentBody()["base_version_num"]).toBe(0);
  });

  it("omits the precondition only when the caller has no base at all", async () => {
    h.remotePost.mockResolvedValue({ id: "v-1", versionNum: 1 });

    await publishSduiLayout({
      vertical: "pharma",
      screen: "home",
      districtId: "",
      payload: {
        schema_version: SDUI_SCHEMA_VERSION,
        header_theme: headerTheme,
        widgets: [],
        sections: [],
      },
      note: "unconditional",
    });

    expect(sentBody()).not.toHaveProperty("base_version_num");
  });

  it("carries the stored sections when only a theme or hero is published", async () => {
    h.remoteGet.mockResolvedValue(stored);
    h.remotePost.mockResolvedValue({ id: "v-5", versionNum: 5 });

    await publishSduiLayout({
      vertical: "mart",
      screen: "home",
      districtId: "CHN",
      payload: { schema_version: SDUI_SCHEMA_VERSION, header_theme: headerTheme, widgets: [] },
      note: "hero",
      baseVersionNum: 4,
    });

    expect(sentBody()["payload"]).toMatchObject({ sections: stored.sections });
  });
});
