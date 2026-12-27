import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ remoteGet: vi.fn() }));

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
  remote: { get: h.remoteGet, post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  toCamel: (v: unknown) => v,
  writeAwaited: vi.fn(async () => undefined),
}));

vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn(), message: vi.fn() } }));

import { ApiError } from "@/lib/api/http";
import { fetchSduiLiveLayout } from "@/lib/api/sduiLayouts";

const martScope = { vertical: "mart" as const, screen: "home" as const, districtId: "" };

const missing = () =>
  new ApiError(404, "sdui_layout_missing", "no layout is published for this screen");

beforeEach(() => {
  h.remoteGet.mockReset();
});

describe("fetchSduiLiveLayout", () => {
  it("answers the compiled widget plane for a published scope", async () => {
    h.remoteGet.mockResolvedValue({
      schema_version: "1.2",
      server_timestamp_utc: "2026-12-15T10:00:00Z",
      ttl_seconds: 60,
      district_id: "CHN",
      version_num: 3,
      sdui_version_epoch: 12,
      header_theme: { background_hex: "#0B5FFF", search_bar_bg_hex: "#2F80ED", status_bar_style: "light" },
      widgets: [],
    });

    const live = await fetchSduiLiveLayout(martScope, { allowMissing: true });

    expect(live.published).toBe(true);
    expect(live.versionNum).toBe(3);
    expect(live.headerTheme?.background_hex).toBe("#0B5FFF");
  });

  it("turns the never-published 404 into an explicit 'nothing published' answer", async () => {
    h.remoteGet.mockRejectedValue(missing());

    const live = await fetchSduiLiveLayout(martScope, { fresh: true, allowMissing: true });

    // A first publish has no live document to carry: an empty plane, version 0, and no theme.
    expect(live.published).toBe(false);
    expect(live.headerTheme).toBeNull();
    expect(live.widgets).toEqual([]);
    expect(live.versionNum).toBe(0);
  });

  it("still fails a caller that did not ask for a missing document", async () => {
    h.remoteGet.mockRejectedValue(missing());

    await expect(fetchSduiLiveLayout(martScope, { fresh: true })).rejects.toMatchObject({
      status: 404,
      code: "sdui_layout_missing",
    });
  });

  it("never swallows another failure as 'nothing published'", async () => {
    h.remoteGet.mockRejectedValue(new ApiError(503, "sdui_unavailable", "could not read the layout"));

    await expect(fetchSduiLiveLayout(martScope, { allowMissing: true })).rejects.toMatchObject({
      status: 503,
    });
  });
});
