import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  type Row = {
    productId: string;
    variantGroupId?: string | undefined;
    name: string;
    status: string;
  };
  const state: { products: Row[]; auditLogs: unknown[]; session: null } = {
    products: [],
    auditLogs: [],
    session: null,
  };
  const set = vi.fn((updater: unknown) => {
    const patch =
      typeof updater === "function"
        ? (updater as (s: typeof state) => Record<string, unknown>)(state)
        : (updater as Record<string, unknown>);
    Object.assign(state, patch);
  });
  return { state, set, writeAwaited: vi.fn() };
});

vi.mock("@/lib/config", () => ({ remoteConfigured: vi.fn(() => true) }));

vi.mock("@/lib/api/http", () => ({
  ApiError: class ApiError extends Error {},
  remote: { get: vi.fn() },
  toCamel: (v: unknown) => v,
  writeAwaited: h.writeAwaited,
}));

vi.mock("@/lib/api/store", () => ({
  usePortalStore: { getState: () => ({ ...h.state, set: h.set }) },
}));

import { deleteProductGroup } from "@/lib/api";

function product(productId: string, variantGroupId?: string) {
  return { productId, variantGroupId, name: productId, status: "ACTIVE" };
}

describe("deleteProductGroup", () => {
  beforeEach(() => {
    h.state.products = [
      product("p-250", "vg-ghee"),
      product("p-500", "vg-ghee"),
      product("p-rice", "vg-rice"),
    ];
    h.state.auditLogs = [];
    h.writeAwaited.mockReset();
  });

  it("removes every option optimistically and sends the encoded group id", async () => {
    h.writeAwaited.mockResolvedValue(undefined);
    await deleteProductGroup("vg-ghee", "Discontinued");
    expect((h.state.products as { productId: string }[]).map((p) => p.productId)).toEqual([
      "p-rice",
    ]);
    expect(h.writeAwaited).toHaveBeenCalledWith(
      "delete",
      "/seller/products/group/vg-ghee?reason=Discontinued",
    );
  });

  it("restores the options and rethrows when the gateway rejects the write", async () => {
    h.writeAwaited.mockRejectedValue(new Error("network down"));
    await expect(deleteProductGroup("vg-ghee")).rejects.toThrow("network down");
    expect((h.state.products as { productId: string }[]).map((p) => p.productId)).toEqual([
      "p-250",
      "p-500",
      "p-rice",
    ]);
  });

  it("refuses an empty group id without touching the list", async () => {
    await expect(deleteProductGroup("   ")).rejects.toThrow("variant group is required");
    expect(h.writeAwaited).not.toHaveBeenCalled();
    expect(h.state.products).toHaveLength(3);
  });
});
