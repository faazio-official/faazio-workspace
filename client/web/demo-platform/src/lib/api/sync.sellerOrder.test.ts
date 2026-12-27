import { describe, expect, it } from "vitest";
import { mapSellerOrderRow } from "./sync";

const ctx = {
  sellerId: "sel-1",
  sessionStateCode: "TN",
  sellerStateCode: "TN",
  storeById: new Map<string, { stateCode?: string; sector?: string }>(),
  ownedStoreIds: ["st-1"],
};

describe("mapSellerOrderRow price breakdown", () => {
  it("keeps server fee fields so seller card can show items + fees", () => {
    const record = mapSellerOrderRow(
      {
        id: "ORD-1",
        status: "NEW",
        placedAt: "2026-12-23T12:00:00Z",
        storeId: "st-1",
        lineItems: [{ unitPrice: 45, qty: 1 }],
        productTaxPaisa: 214,
        platformFeePaisa: 360,
        deliveryFeePaisa: 2500,
        totalChargedPaisa: 7000,
      },
      ctx,
    );

    expect(record.priceBreakdown).toEqual({
      itemsPaisa: 4500,
      productTaxPaisa: 214,
      platformFeePaisa: 360,
      platformGstPaisa: 0,
      deliveryFeePaisa: 2500,
      totalChargedPaisa: 7000,
    });
  });
});
