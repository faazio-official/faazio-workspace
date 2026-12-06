import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildApplication, newAccountDraft, newShopDraft } from "@/lib/seller-registration";
import { isValidPhone, toE164 } from "@/lib/phone";

/**
 * The landing page and the gateway are separate deployables with no shared type. The gateway decodes
 * `POST /sellers` into `createSellerRequest` and 400s on an unknown key, so this pins the payload this
 * page builds to the structs the Go handler declares — read straight from the repo, not retyped.
 */
const GO_HANDLER = (() => {
  const relative = path.join("server", "gateway", "internal", "sellers", "handler.go");
  let dir = __dirname;
  for (;;) {
    const candidate = path.join(dir, relative);
    if (existsSync(candidate)) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) throw new Error(`could not locate ${relative} above ${__dirname}`);
    dir = parent;
  }
})();

/** JSON keys declared on a Go struct, read from the source. */
function goStructFields(name: string): Set<string> {
  const src = readFileSync(GO_HANDLER, "utf8");
  const start = src.indexOf(`type ${name} struct`);
  if (start === -1) throw new Error(`${name} not found in handler.go`);
  const body = src.slice(start, src.indexOf("\n}", start));
  const fields = new Set<string>();
  for (const match of body.matchAll(/json:"([^"]+)"/g)) {
    fields.add(match[1]!.split(",")[0]!);
  }
  return fields;
}

const account = {
  ...newAccountDraft(),
  ownerName: "Ravi Kumar",
  contactPhone: "9876543210",
  contactEmail: "ravi@example.com",
  pan: "abcde1234f",
  bankName: "HDFC Bank",
  bankAccountNumber: "1234 5678 9012",
  bankIfsc: "hdfc0001234",
  bankBeneficiary: "Ravi Kumar",
  passbook: { key: "media/bb/passbook.pdf", assetId: "img_passbook" },
};

const shop = {
  ...newShopDraft(),
  name: "Ravi Stores",
  phone: "9876543211",
  address: "12 Bharathiar Street, Karaikal",
  categoryId: "cat_grocery",
  subCategoryId: "sub_rice",
  latitude: 10.9254,
  longitude: 79.838,
  photos: [{ assetId: "img_shop1", key: "media/aa/shop.avif", url: "https://cdn/shop.avif" }],
};

const payload = buildApplication({
  account,
  shop,
  geo: { stateCode: "PY", districtCode: "PY1" },
  tierCode: "STANDARD",
});

describe("seller application wire contract", () => {
  it("sends only fields the gateway's createSellerRequest declares", () => {
    const accepted = goStructFields("createSellerRequest");
    expect(accepted.size).toBeGreaterThan(0);
    expect(Object.keys(payload).filter((key) => !accepted.has(key))).toEqual([]);
  });

  it("sends only fields the gateway's vendorApplication declares", () => {
    const accepted = goStructFields("vendorApplication");
    const vendor = payload.vendors[0]!;
    expect(accepted.size).toBeGreaterThan(0);
    expect(Object.keys(vendor).filter((key) => !accepted.has(key))).toEqual([]);
  });

  it("tags the application as coming from the landing page", () => {
    expect(payload.source).toBe("web");
  });

  it("marks the phone as verified — the gate ran before this payload existed", () => {
    expect(payload.otpVerified).toBe(true);
    expect(payload.termsAccepted).toBe(true);
    expect(payload.partnerAgreementAccepted).toBe(true);
    expect(payload.ipLicenseGranted).toBe(true);
  });

  it("sends shop photo asset ids, not the whole photo object", () => {
    expect(payload.vendors[0]!.shopPhotoIds).toEqual(["img_shop1"]);
    expect(payload.vendors[0]).not.toHaveProperty("photos");
  });

  it("normalises phones and codes to what the gateway expects", () => {
    expect(payload.contactPhone).toBe("+919876543210");
    expect(payload.vendors[0]!.phone).toBe("+919876543211");
    expect(payload.pan).toBe("ABCDE1234F");
    expect(payload.bankIfsc).toBe("HDFC0001234");
    expect(payload.bankAccountNumber).toBe("123456789012");
  });

  it("carries the master codes the pin resolved, not the place names", () => {
    expect(payload).toMatchObject({ stateCode: "PY", districtCode: "PY1" });
    expect(payload).not.toHaveProperty("stateName");
  });

  it("omits the account pin when the shop has none instead of sending null", () => {
    const unpinned = buildApplication({
      account,
      shop: { ...shop, latitude: null, longitude: null },
      geo: { stateCode: "PY", districtCode: "PY1" },
      tierCode: "STANDARD",
    });
    expect(unpinned).not.toHaveProperty("latitude");
    expect(unpinned).not.toHaveProperty("longitude");
  });
});

describe("phone helpers", () => {
  it("agrees with itself: valid exactly when it normalises", () => {
    for (const value of ["9876543210", "1234", "+919876543210", "98765 43210"]) {
      expect(isValidPhone(value)).toBe(toE164(value) !== "");
    }
  });

  it("normalises national input and honours an explicit +", () => {
    expect(toE164("98765 43210")).toBe("+919876543210");
    expect(toE164("+44 7700 900123")).toBe("+447700900123");
    expect(toE164("12345")).toBe("");
  });
});
