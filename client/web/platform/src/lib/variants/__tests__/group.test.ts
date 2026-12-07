import { describe, expect, it } from "vitest";
import { filterProducts } from "@/lib/api";
import { foldGroups, groupKeyOf, groupStatusOf, packLabelOf } from "@/lib/variants/group";
import type { ProductRecord } from "@/data/types";

function product(overrides: Partial<ProductRecord> & { productId: string }): ProductRecord {
  return {
    sellerId: "seller-1",
    storeId: "store-1",
    name: "Ghee",
    description: "",
    sector: "MART",
    category: "Oil & Ghee",
    emoji: "",
    imageUrl: "",
    unit: "250 g",
    pricePaisa: 24500,
    isVeg: true,
    isPrescription: false,
    status: "ACTIVE",
    createdAt: "2025-01-01T00:00:00Z",
    ...overrides,
  };
}

const ghee250 = product({
  productId: "p-250",
  variantGroupId: "vg-ghee",
  variantLabel: "250 g",
  variantOrder: 0,
  packType: "PACKET",
  netQty: 250,
  netUnit: "g",
});
const ghee500 = product({
  productId: "p-500",
  variantGroupId: "vg-ghee",
  variantLabel: "500 g",
  variantOrder: 1,
  pricePaisa: 48000,
  packType: "PACKET",
  netQty: 500,
  netUnit: "g",
});
const rice = product({
  productId: "p-rice",
  name: "Rice",
  category: "Staples",
  variantGroupId: "vg-rice",
  variantLabel: "1 kg",
  status: "PENDING_REVIEW",
});

describe("groupKeyOf / packLabelOf", () => {
  it("keys a variant by its group and a singleton by its own id", () => {
    expect(groupKeyOf(ghee250)).toBe("vg-ghee");
    expect(groupKeyOf(product({ productId: "solo" }))).toBe("solo");
  });

  it("prefers the variant label, then the display unit, then a neutral pack", () => {
    expect(packLabelOf(ghee500)).toBe("500 g");
    expect(packLabelOf(product({ productId: "u", unit: "100 ml" }))).toBe("100 ml");
    expect(packLabelOf(product({ productId: "u", unit: "" }))).toBe("Pack");
  });
});

describe("groupStatusOf", () => {
  it("orders urgency REJECTED > CHANGES_REQUESTED > PENDING_REVIEW > DRAFT", () => {
    expect(groupStatusOf([ghee250, { ...rice, status: "REJECTED" }])).toBe("REJECTED");
    expect(groupStatusOf([ghee250, { ...rice, status: "CHANGES_REQUESTED" }])).toBe(
      "CHANGES_REQUESTED",
    );
    expect(groupStatusOf([ghee250, rice])).toBe("PENDING_REVIEW");
    expect(groupStatusOf([ghee250, { ...rice, status: "DRAFT" }])).toBe("DRAFT");
  });

  it("is ACTIVE only when every option is ACTIVE, else DELISTED", () => {
    expect(groupStatusOf([ghee250, ghee500])).toBe("ACTIVE");
    expect(groupStatusOf([ghee250, { ...ghee500, status: "DELISTED" }])).toBe("DELISTED");
    expect(groupStatusOf([])).toBeUndefined();
  });
});

describe("foldGroups", () => {
  it("folds option rows into one ordered product group", () => {
    const groups = foldGroups([ghee500, rice, ghee250], (p) => p);
    expect(groups).toHaveLength(2);
    const ghee = groups.find((g) => g.key === "vg-ghee");
    expect(ghee?.multi).toBe(true);
    expect(ghee?.primary.productId).toBe("p-250");
    expect(ghee?.options.map((o) => o.productId)).toEqual(["p-250", "p-500"]);
    expect(ghee?.status).toBe("ACTIVE");
    expect(ghee?.labels).toEqual(["250 g", "500 g"]);
    const solo = groups.find((g) => g.key === "vg-rice");
    expect(solo?.multi).toBe(false);
    expect(solo?.status).toBe("PENDING_REVIEW");
  });

  it("aggregates availability through the caller's predicate", () => {
    const rows = [
      { product: ghee250, inStock: true },
      { product: ghee500, inStock: false },
    ];
    const [group] = foldGroups(
      rows,
      (r) => r.product,
      (r) => r.inStock,
    );
    expect(group?.inStock).toBe(false);
  });
});

describe("filterProducts query", () => {
  it("matches a pack size and keeps the whole product group in the result", () => {
    const out = filterProducts([ghee250, ghee500, rice], { query: "250g" });
    expect(out.map((p) => p.productId).sort()).toEqual(["p-250", "p-500"]);
  });

  it("matches a spaced pack size, the pack type and the variant label", () => {
    expect(filterProducts([ghee250, ghee500, rice], { query: "500 g" })).toHaveLength(2);
    expect(filterProducts([ghee250, ghee500, rice], { query: "pack" })).toHaveLength(2);
    expect(filterProducts([ghee250, ghee500, rice], { query: "1 kg" })).toEqual([rice]);
  });

  it("still matches name and id, and honours the other filters", () => {
    expect(filterProducts([ghee250, ghee500, rice], { query: "rice" })).toEqual([rice]);
    expect(filterProducts([ghee250, ghee500, rice], { query: "p-500" })).toHaveLength(2);
    expect(filterProducts([ghee250, ghee500, rice], { query: "ghee", sector: "PHARMA" })).toEqual(
      [],
    );
    expect(
      filterProducts([ghee250, ghee500, rice], { query: "ghee", status: "PENDING_REVIEW" }),
    ).toEqual([]);
  });

  it("keeps every option when one pack matches the status filter", () => {
    const rejected500 = { ...ghee500, status: "REJECTED" as const };
    const filtered = filterProducts([ghee250, rejected500, rice], { status: "REJECTED" });
    expect(filtered.map((p) => p.productId).sort()).toEqual(["p-250", "p-500"]);
    expect(filterProducts([ghee250, rejected500, rice], { status: "ACTIVE" })).toEqual([
      ghee250,
      rejected500,
    ]);
  });
});
