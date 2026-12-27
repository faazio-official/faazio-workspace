import { describe, expect, it } from "vitest";
import { resolveLiveProductStoreId, type ProductStoreOption } from "./productStoreScope";

const stores: ProductStoreOption[] = [
  { storeId: "offline-first", isLive: false },
  { storeId: "live-second", isLive: true },
  { storeId: "live-third", isLive: true },
];

describe("resolveLiveProductStoreId", () => {
  it("keeps a preferred live store", () => {
    expect(resolveLiveProductStoreId(stores, ["live-third", "live-second"])).toBe("live-third");
  });

  it("skips an offline preferred store and falls back to the active live store", () => {
    expect(resolveLiveProductStoreId(stores, ["offline-first", "live-third"])).toBe("live-third");
  });

  it("falls back to the first live store when no preferred store is live", () => {
    expect(resolveLiveProductStoreId(stores, ["offline-first"])).toBe("live-second");
  });

  it("returns an empty id when no live store can accept products", () => {
    expect(resolveLiveProductStoreId([{ storeId: "offline-first", isLive: false }], [])).toBe("");
  });
});
