import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

describe("seller pickup handover UI", () => {
  it("labels the pickup action as OTP and has no pickup QR control", () => {
    const shells = readFileSync(join(__dirname, "shells.tsx"), "utf8");
    expect(shells).toContain('aria-label="Pickup OTP"');
    expect(shells).not.toMatch(/Pickup QR|pickup-qr/i);
  });
});
