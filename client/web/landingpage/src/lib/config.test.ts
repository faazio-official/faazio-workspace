import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_GATEWAY_URL, gatewayUrl } from "@/lib/config";

/**
 * The gateway origin decides where a seller application is submitted, so the precedence is pinned
 * here: `GATEWAY_URL` (server, request time) beats `VITE_GATEWAY_URL` (build-time fallback).
 * Only a production build may fall back to the live gateway; a dev/test build must fail loudly.
 */
describe("gatewayUrl", () => {
  const original = process.env["GATEWAY_URL"];

  beforeEach(() => {
    vi.stubEnv("VITE_GATEWAY_URL", "https://staging-gateway.example");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    if (original === undefined) delete process.env["GATEWAY_URL"];
    else process.env["GATEWAY_URL"] = original;
  });

  it("uses the server GATEWAY_URL when set", () => {
    process.env["GATEWAY_URL"] = "http://localhost:8080";
    expect(gatewayUrl()).toBe("http://localhost:8080");
  });

  it("strips a trailing slash so the path never doubles", () => {
    process.env["GATEWAY_URL"] = "https://api.faazio.com///";
    expect(gatewayUrl()).toBe("https://api.faazio.com");
  });

  it("falls back to the build VITE_GATEWAY_URL when the server env is blank", () => {
    process.env["GATEWAY_URL"] = "   ";
    expect(gatewayUrl()).toBe("https://staging-gateway.example");
  });

  it("uses the production default only in a production build", () => {
    delete process.env["GATEWAY_URL"];
    vi.stubEnv("VITE_GATEWAY_URL", "");
    vi.stubEnv("MODE", "production");
    expect(gatewayUrl()).toBe(DEFAULT_GATEWAY_URL);
    vi.stubEnv("MODE", "test");
  });

  it("refuses the silent production fallback in a non-production build", () => {
    delete process.env["GATEWAY_URL"];
    vi.stubEnv("VITE_GATEWAY_URL", "");
    vi.stubEnv("MODE", "test");
    expect(() => gatewayUrl()).toThrow(/VITE_GATEWAY_URL/);
  });
});
