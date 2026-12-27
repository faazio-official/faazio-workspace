import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const shells = readFileSync(join(__dirname, "shells.tsx"), "utf8");
const ordersPage = readFileSync(
  join(__dirname, "../../../app/seller/orders/page.client.tsx"),
  "utf8",
);

describe("seller pickup handover UI", () => {
  it("has no global header pickup OTP shortcut", () => {
    expect(shells).not.toContain('aria-label="Pickup OTP"');
    expect(shells).not.toMatch(/Pickup QR|pickup-qr/i);
    expect(ordersPage).not.toContain("OrdersHeaderIcons");
    expect(ordersPage).toMatch(/<OrdersTopBar\s*\/>/);
  });

  it("opens Pickup OTP only from a PACKED order card, bound to that card's order", () => {
    expect(ordersPage).toMatch(
      /\{o\.status === "PACKED" \? \([\s\S]{0,220}onClick=\{onShowOtp\}[\s\S]{0,220}Pickup OTP/,
    );
    expect(ordersPage.match(/Pickup OTP\s*<\/button>/g) ?? []).toHaveLength(1);
    expect(ordersPage).toContain("onShowOtp={() => void openPickupOtp(o)}");
    expect(ordersPage).toMatch(
      /setPickupOtp\(await fetchSellerPickupOtp\(order\.orderId\)\)|fetchSellerPickupOtp\(order\.orderId\)/,
    );
  });

  it("drops a late OTP response from a previously opened card", () => {
    expect(ordersPage).toContain("const request = ++otpRequest.current;");
    expect(ordersPage).toContain("if (request !== otpRequest.current) return;");
    expect(ordersPage).toContain("otpRequest.current += 1;");
  });
});
