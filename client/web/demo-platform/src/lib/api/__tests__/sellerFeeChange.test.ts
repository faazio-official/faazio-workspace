import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  const state: { session: unknown; auditLogs: unknown[] } = {
    session: { sellerId: "sel-1", role: "SELLER" },
    auditLogs: [],
  };
  const set = vi.fn((updater: unknown) => {
    const patch =
      typeof updater === "function"
        ? (updater as (s: typeof state) => Partial<typeof state>)(state)
        : (updater as Partial<typeof state>);
    Object.assign(state, patch);
  });
  return { state, set, remoteGet: vi.fn(), remotePost: vi.fn() };
});

vi.mock("@/lib/config", () => ({ remoteConfigured: vi.fn(() => true) }));

vi.mock("@/lib/api/http", () => ({
  ApiError: class ApiError extends Error {
    constructor(
      public status: number,
      public code: string,
      message: string,
    ) {
      super(message);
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

vi.mock("@/lib/portal/auth", () => ({
  armProactiveRefresh: vi.fn(),
  cancelProactiveRefresh: vi.fn(),
  loginPortal: vi.fn(),
  logoutPortal: vi.fn(),
  restorePortalSession: vi.fn(),
}));

vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn(), message: vi.fn() } }));

vi.mock("@/lib/api/store", () => ({
  usePortalStore: { getState: () => ({ ...h.state, set: h.set }) },
}));

import { remoteConfigured } from "@/lib/config";
import { listSellerFeeChangeRequests } from "@/lib/api/index";

const request = {
  requestId: "fee-1",
  sellerId: "sel-1",
  storeId: "store-1",
  currentFeePct: 8,
  requestedFeePct: 10,
  status: "PENDING",
  requestedAt: "2026-02-01T10:00:00Z",
};

beforeEach(() => {
  h.state.session = { sellerId: "sel-1", role: "SELLER" };
  h.state.auditLogs = [];
  h.set.mockClear();
  h.remoteGet.mockReset();
  h.remotePost.mockReset();
  vi.mocked(remoteConfigured).mockReturnValue(true);
});

describe("listSellerFeeChangeRequests", () => {
  it("reads the caller-scoped history endpoint", async () => {
    h.remoteGet.mockResolvedValue([request]);

    const rows = await listSellerFeeChangeRequests("sel-1");

    expect(h.remoteGet).toHaveBeenCalledWith("/sellers/sel-1/platform-fee-requests");
    expect(rows).toEqual([request]);
  });

  it("returns an empty list (never fixtures) when the gateway is unconfigured", async () => {
    vi.mocked(remoteConfigured).mockReturnValue(false);

    expect(await listSellerFeeChangeRequests("sel-1")).toEqual([]);
    expect(h.remoteGet).not.toHaveBeenCalled();
  });
});
