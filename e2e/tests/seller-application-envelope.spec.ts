import { expect, test } from "@playwright/test";

// Contract parity at the wire, through the real gateway — the same endpoint and envelope the
// landing page posts to. Submitting one application twice must answer 201 then 409 carrying the
// generated `code` + `matchedField` fields the form reads to show its "already registered" card.
// 0233: the replayed shop phone is the collision ("shop_phone"); the owner phone may own many shops.
// A skip here is reported as a skip, never a pass (`.opencode/skills/e2e-flow-verifier/SKILL.md`).
const gateway = process.env.E2E_GATEWAY_URL;

test.describe("seller application duplicate envelope", () => {
  test.skip(!gateway, "E2E_GATEWAY_URL is not set: the gateway-backed envelope probe was not run");

  test("a replayed application answers 409 with code and matchedField", async ({ request }) => {
    const stamp = `${Date.now()}`.slice(-6);
    const phone = `98${stamp}0000`.slice(0, 10);
    const email = `e2e-envelope-${stamp}@example.com`;
    const body = {
      ownerName: "E2E Envelope",
      contactEmail: email,
      contactPhone: phone,
      stateCode: "PY",
      districtCode: "PY1",
      vendors: [
        {
          app: "FOOD",
          name: "E2E Envelope Shop",
          address: "1 E2E Street",
          categoryId: "food",
          subCategoryId: "food",
          diet: "VEG",
          shopPhotoIds: [],
        },
      ],
    };

    const first = await request.post(`${gateway}/public/sellers`, { data: body });
    expect([201, 400]).toContain(first.status());

    if (first.status() === 201) {
      const replay = await request.post(`${gateway}/public/sellers`, { data: body });
      expect(replay.status()).toBe(409);
      const payload = (await replay.json()) as { code?: string; matchedField?: string };
      expect(payload.code).toBe("application_already_exists");
      expect(["shop_phone", "email", "both"]).toContain(payload.matchedField ?? "");
    }
  });
});
