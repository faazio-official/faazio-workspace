import { expect, test } from "@playwright/test";

// Contract parity at the wire, through the real gateway — the same endpoint and envelope the
// landing page posts to. Submitting one application twice must answer 201 then 409 carrying the
// generated `code` + `matchedField` fields the form reads to show its "already registered" card.
// 0233: the replayed shop phone is the collision ("shop_phone"); the owner phone may own many shops.
// The body is the complete createSellerRequest contract (bank, passbook key, clickwrap, contract
// tier, seeded FOOD root category, seeded PY1 district) and a real shop photo: the gateway refuses
// an application without one, so the probe needs an unclaimed DRAFT AVIF asset id
// (E2E_SHOP_PHOTO_ID, seeded per run by scripts/verify-e2e.sh).
// A skip here is reported as a skip, never a pass (`.opencode/skills/e2e-flow-verifier/SKILL.md`).
const gateway = process.env.E2E_GATEWAY_URL;
const shopPhotoId = process.env.E2E_SHOP_PHOTO_ID;
const missing = !gateway ? "E2E_GATEWAY_URL" : !shopPhotoId ? "E2E_SHOP_PHOTO_ID" : "";

test.describe("seller application duplicate envelope", () => {
  test("a replayed application answers 409 with code and matchedField", async ({ request }) => {
    if (missing) {
      throw new Error(
        `E2E setup error: ${missing} is not set; the gateway-backed envelope probe cannot run`,
      );
    }
    // One run identifier per run: the replay is the duplicate, a re-run must never trip a guard
    // left behind by an earlier run (the gateway keeps the shop phone and the contact email).
    const stamp = `${Date.now()}`.slice(-8);
    const ownerPhone = `98${stamp}`;
    const shopPhone = `97${stamp}`;
    const email = `e2e-envelope-${stamp}@example.com`;
    const body = {
      ownerName: "E2E Envelope",
      pan: "ABCDE1234F",
      contactPhone: ownerPhone,
      contactEmail: email,
      stateCode: "PY",
      districtCode: "PY1",
      businessAddress: "12 Market Road, Karaikal",
      contractTier: "STANDARD",
      termsAccepted: true,
      partnerAgreementAccepted: true,
      ipLicenseGranted: true,
      bankName: "HDFC Bank",
      bankAccountNumber: "123456789012",
      bankIfsc: "HDFC0001234",
      bankBeneficiary: "E2E Envelope",
      passbookFileKey: "media/e2e/passbook.jpg",
      vendors: [
        {
          app: "FOOD",
          name: "E2E Envelope Shop",
          address: "12 Market Road, Karaikal",
          categoryId: "cat-chicken",
          platformFeePct: 10,
          phone: `+91${shopPhone}`,
          latitude: 10.9254,
          longitude: 79.838,
          shopPhotoIds: [shopPhotoId],
        },
      ],
    };

    const first = await request.post(`${gateway}/public/sellers`, { data: body });
    expect(first.status(), `first submit answered ${first.status()}: ${await first.text()}`).toBe(
      201,
    );

    const replay = await request.post(`${gateway}/public/sellers`, { data: body });
    expect(replay.status(), `replay answered ${replay.status()}: ${await replay.text()}`).toBe(409);
    const payload = (await replay.json()) as { code?: string; matchedField?: string };
    expect(payload.code).toBe("application_already_exists");
    expect(["shop_phone", "email", "both"]).toContain(payload.matchedField ?? "");
  });
});
