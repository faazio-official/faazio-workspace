import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  GatewayError,
  submitSellerApplication,
  type SellerApplicationInput,
} from "@/lib/gateway-client";

/**
 * The gateway writes two different error envelopes, and the landing page renders the merchant's
 * recovery from them, so both are pinned here: `httpx.Fail` writes `{"error": "<message>", "code": …}`
 * and the duplicate-application 409 nests `{"error": {"code", "message"}}` next to the row it names.
 * Reading only the nested shape turned every other refusal into "Request failed (500)."
 */

/** A complete application body; only the response below matters to the reader. */
const input: SellerApplicationInput = {
  ownerName: "Owner",
  gstin: "",
  pan: "ABCDE1234F",
  businessAddress: "1 Market Road",
  contactPhone: "+919876543210",
  contactEmail: "owner@example.com",
  stateCode: "PY",
  districtCode: "PY1",
  otpVerified: false,
  source: "web",
  vendors: [
    {
      name: "Owner Mart",
      app: "FOOD",
      categoryId: "food_restaurants",
      platformFeePct: 10,
      address: "1 Market Road",
      phone: "+919876543210",
      latitude: 10.9,
      longitude: 79.8,
      shopPhotoIds: ["img_1"],
    },
  ],
  bankName: "HDFC Bank",
  bankAccountNumber: "123456789012",
  bankIfsc: "HDFC0001234",
  bankBeneficiary: "Owner",
  passbookFileKey: "kyc/passbook.jpg",
  contractTier: "STANDARD",
  termsAccepted: true,
  partnerAgreementAccepted: true,
  ipLicenseGranted: true,
};

function failWith(status: number, body: unknown): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok: false, status, json: async () => body })),
  );
}

function failWithNonJson(status: number): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok: false,
      status,
      json: async () => {
        throw new SyntaxError("not json");
      },
    })),
  );
}

/** Submit and return the GatewayError the reader built. */
async function rejection(): Promise<GatewayError> {
  try {
    await submitSellerApplication(input);
  } catch (err) {
    if (err instanceof GatewayError) return err;
    throw err;
  }
  throw new Error("expected the submission to be refused");
}

describe("submitSellerApplication error envelope", () => {
  beforeEach(() => {
    // The reader records every refusal with console.error; the assertions are on the error itself.
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("reads the message from a string `error`", async () => {
    failWith(500, { error: "could not create seller", code: "seller_create_failed" });
    const err = await rejection();
    expect(err.status).toBe(500);
    expect(err.code).toBe("seller_create_failed");
    expect(err.message).toBe("could not create seller");
    expect(err.application).toBeUndefined();
  });

  it("reads the nested duplicate envelope and its card fields", async () => {
    failWith(409, {
      error: { code: "application_already_exists", message: "A seller application for this shop phone number already exists." },
      code: "application_already_exists",
      status: "PENDING_REVIEW",
      businessName: "Owner Mart",
      maskedPhone: "+91 98****3210",
      matchedField: "shop_phone",
    });
    const err = await rejection();
    expect(err.code).toBe("application_already_exists");
    expect(err.application).toEqual({
      status: "PENDING_REVIEW",
      businessName: "Owner Mart",
      maskedPhone: "+91 98****3210",
      matchedField: "shop_phone",
      portalLoginExists: false,
      existingSellerId: "",
    });
  });

  it("reads the login_email_in_use 409 as the portal-login conflict", async () => {
    failWith(409, {
      error: {
        code: "login_email_in_use",
        message:
          "This email is already registered to an existing portal login. Sign in to the Seller Console or use a different email.",
      },
      code: "login_email_in_use",
      message:
        "This email is already registered to an existing portal login. Sign in to the Seller Console or use a different email.",
      status: "ACTIVE",
      businessName: "Owner Mart",
      maskedPhone: "+91 98****3210",
      matchedField: "login_email",
      portalLoginExists: true,
      existingSellerId: "sel-holder",
      existingUserId: "pu-holder",
    });
    const err = await rejection();
    expect(err.code).toBe("login_email_in_use");
    expect(err.application).toEqual({
      status: "ACTIVE",
      businessName: "Owner Mart",
      maskedPhone: "+91 98****3210",
      matchedField: "login_email",
      portalLoginExists: true,
      existingSellerId: "sel-holder",
    });
  });

  it("treats the app's email_taken 409 as the same conflict", async () => {
    failWith(409, {
      error: "a seller application with this contact email already exists",
      code: "email_taken",
    });
    const err = await rejection();
    expect(err.message).toBe("a seller application with this contact email already exists");
    expect(err.application?.matchedField).toBe("email");
    expect(err.application?.businessName).toBe("");
  });

  it("falls back to the status when the body is not JSON", async () => {
    failWithNonJson(502);
    const err = await rejection();
    expect(err.code).toBe("http_502");
    expect(err.message).toBe("Request failed (502).");
  });
});
