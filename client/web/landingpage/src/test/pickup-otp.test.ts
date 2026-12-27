import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SELLER_JOURNEY_CHAPTERS } from "@/lib/tutorials/seller-journey";
import { SCREENS } from "@/components/tutorial/tour-stage";

const steps = SELLER_JOURNEY_CHAPTERS.flatMap((chapter) => chapter.steps);

describe("seller pickup handover walkthrough", () => {
  it("walks the seller and rider through OTP, not QR", () => {
    const ids = steps.map((step) => step.id);
    expect(ids).toContain("orders-otp");
    expect(ids).toContain("orders-otp-entry");
    expect(JSON.stringify(steps)).not.toMatch(/pickup[- ]qr/i);
  });

  it("renders the Pickup OTP button on the packed order card", () => {
    const html = renderToStaticMarkup(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (SCREENS as any)["orders-board"]({ activeTarget: "order-otp" }),
    );
    expect(html).toContain('data-tour-target="order-otp"');
    expect(html).toContain("Pickup OTP");
  });

  it("renders the OTP entry sheet the rider uses", () => {
    const html = renderToStaticMarkup(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (SCREENS as any)["pickup-otp"]({ activeTarget: "otp-code" }),
    );
    expect(html).toContain('data-tour-target="otp-code"');
    expect(html).toContain("Pickup OTP");
  });
});
