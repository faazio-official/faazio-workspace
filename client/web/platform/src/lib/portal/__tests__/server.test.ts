import { afterEach, describe, expect, it } from "vitest";
import { gatewayBase } from "@/lib/portal/server";

describe("gatewayBase", () => {
  const original = process.env["NEXT_PUBLIC_GATEWAY_URL"];

  afterEach(() => {
    if (original === undefined) delete process.env["NEXT_PUBLIC_GATEWAY_URL"];
    else process.env["NEXT_PUBLIC_GATEWAY_URL"] = original;
  });

  it("accepts a gateway origin and strips a trailing slash", () => {
    process.env["NEXT_PUBLIC_GATEWAY_URL"] = "https://api.faazio.com/";

    expect(gatewayBase()).toBe("https://api.faazio.com");
  });

  it.each([
    "https://api.faazio.com/api",
    "https://api.faazio.com/v1",
    "https://user:password@api.faazio.com",
    "https://api.faazio.com?target=other",
    "not a URL",
  ])("rejects a malformed gateway base: %s", (value) => {
    process.env["NEXT_PUBLIC_GATEWAY_URL"] = value;

    expect(gatewayBase()).toBe("");
  });
});
