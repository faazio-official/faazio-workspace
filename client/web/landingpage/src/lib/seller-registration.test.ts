import { describe, expect, it } from "vitest";
import {
  buildApplication,
  newBusinessDraft,
  newPayoutDraft,
  newVendorDraft,
  readWebDraft,
  shopCategories,
  shopLeaves,
  validateBusiness,
  withShopCategories,
  WEB_DRAFT_KEY,
  type VendorDraft,
} from "./seller-registration";

/** A vendor draft with the answers a submitted FOOD shop needs, and nothing else. */
function foodShop(patch: Partial<VendorDraft> = {}): VendorDraft {
  return {
    ...newVendorDraft(),
    app: "FOOD",
    name: "Paradise Biryani House",
    phone: "9876543210",
    address: "1 Market Road, Lalgudi",
    latitude: 10.9254,
    longitude: 79.838,
    photos: [
      { assetId: "asset-1", key: "shop/1.avif", url: "https://cdn.example/1.avif" },
    ],
    categoryId: "food-biryani",
    categoryIds: ["food-biryani"],
    subCategoryId: "",
    subCategoryIds: [],
    ...patch,
  };
}

/** A vendor draft with the answers a submitted MART shop needs, and nothing else. */
function martShop(patch: Partial<VendorDraft> = {}): VendorDraft {
  return {
    ...foodShop(),
    app: "MART",
    categoryId: "mart-groceries",
    categoryIds: [],
    subCategoryId: "mart-groceries-rice",
    subCategoryIds: ["mart-groceries-rice"],
    ...patch,
  };
}

function business() {
  return {
    ...newBusinessDraft(),
    ownerName: "Faizal Basha",
    contactPhone: "9876500000",
    contactEmail: "owner@example.com",
  };
}

describe("shopCategories", () => {
  it("reads the picked set and falls back to the single category", () => {
    expect(shopCategories({ categoryIds: [], categoryId: "food-x" })).toEqual(["food-x"]);
    expect(shopCategories({ categoryIds: ["food-a", "food-b"], categoryId: "food-a" })).toEqual([
      "food-a",
      "food-b",
    ]);
    expect(shopCategories({ categoryIds: [], categoryId: "" })).toEqual([]);
  });
});

describe("withShopCategories", () => {
  it("keeps the single field on the first pick and drops blanks and repeats", () => {
    expect(withShopCategories({ categoryIds: ["food-b", "", "food-a", "food-b"] })).toEqual({
      categoryIds: ["food-b", "food-a"],
      categoryId: "food-b",
    });
    expect(withShopCategories({ categoryIds: [] })).toEqual({ categoryIds: [], categoryId: "" });
  });
});

describe("validateBusiness", () => {
  it("accepts a Food shop with several restaurant types and no leaf", () => {
    const vendor = foodShop({ categoryIds: ["food-biryani", "food-bakery"] });
    expect(validateBusiness(business(), vendor)).toBeNull();
  });

  it("refuses a Food shop with no restaurant type", () => {
    const vendor = foodShop({ categoryId: "", categoryIds: [] });
    expect(validateBusiness(business(), vendor)).toBe("Pick at least one restaurant type this shop sells.");
  });

  it("still demands the category and its leaves for a Mart shop", () => {
    expect(validateBusiness(business(), martShop())).toBeNull();
    expect(validateBusiness(business(), martShop({ subCategoryId: "", subCategoryIds: [] }))).toBe(
      "Pick the shop's sub-category (one or more).",
    );
    expect(validateBusiness(business(), martShop({ categoryId: "", subCategoryId: "" }))).toBe(
      "Pick the shop's category.",
    );
  });
});

describe("buildApplication", () => {
  const payout = {
    ...newPayoutDraft(),
    pan: "ABCDE1234F",
    stateCode: "TN",
    districtCode: "TIR",
    bankBeneficiary: "Faizal Basha",
    bankName: "HDFC Bank",
    bankAccountNumber: "123456789012",
    bankIfsc: "HDFC0001234",
    passbook: { key: "kyc/passbook.jpg", assetId: "passbook-1" },
  };

  it("sends every picked restaurant type for Food, mirroring the first", () => {
    const vendor = foodShop({ categoryIds: ["food-biryani", "food-bakery"], categoryId: "food-biryani" });
    const application = buildApplication({
      business: business(),
      vendor,
      payout,
      tierCode: "STANDARD",
      commissionPct: 10,
    });
    expect(application.vendors[0]!.categoryId).toBe("food-biryani");
    expect(application.vendors[0]!.categoryIds).toEqual(["food-biryani", "food-bakery"]);
    expect(shopLeaves(vendor)).toEqual([]);
  });

  it("sends the one category and its leaves for Mart, and no restaurant type set", () => {
    const application = buildApplication({
      business: business(),
      vendor: martShop(),
      payout,
      tierCode: "STANDARD",
      commissionPct: 10,
    });
    expect(application.vendors[0]!.categoryId).toBe("mart-groceries");
    expect(application.vendors[0]!.categoryIds).toBeUndefined();
    expect(application.vendors[0]!.subCategoryIds).toEqual(["mart-groceries-rice"]);
  });
});

describe("readWebDraft", () => {
  it("restores a Food draft's restaurant types and keeps the single field on the first", () => {
    window.localStorage.setItem(
      WEB_DRAFT_KEY,
      JSON.stringify({
        version: 1,
        updatedAt: Date.now(),
        step: 1,
        business: business(),
        vendor: foodShop({ categoryId: "food-biryani", categoryIds: ["food-biryani", "food-bakery"] }),
        payout: newPayoutDraft(),
        tierCode: "",
      }),
    );
    const draft = readWebDraft();
    expect(draft?.vendor.categoryIds).toEqual(["food-biryani", "food-bakery"]);
    expect(draft?.vendor.categoryId).toBe("food-biryani");
    window.localStorage.clear();
  });
});
