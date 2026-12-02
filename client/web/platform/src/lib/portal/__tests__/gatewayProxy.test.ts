import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const gw = vi.hoisted(() => ({ callGateway: vi.fn() }));

vi.mock("@/lib/portal/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/portal/server")>();
  return {
    ...actual,
    portalEnabled: () => true,
    gatewayBase: () => "https://gateway.test",
    callGateway: gw.callGateway,
    refreshTokensSingleflight: vi.fn(),
  };
});

import { GET } from "../../../../app/api/gateway/[...path]/route";

/** A JSON response whose body errors part-way, the way a gateway socket dropped mid-payload does. */
function droppedJSON(): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('[{"id":"d1"'));
      controller.error(new Error("socket closed"));
    },
  });
  return new Response(body, {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

const ctx = { params: Promise.resolve({ path: ["seller-drafts"] }) };

function call() {
  return GET(new NextRequest("https://portal.test/api/gateway/seller-drafts"), ctx);
}

describe("gateway proxy", () => {
  beforeEach(() => {
    gw.callGateway.mockReset();
    vi.spyOn(console, "log").mockImplementation(() => {});
  });

  it("buffers a JSON body and forwards the status", async () => {
    gw.callGateway.mockResolvedValue(
      new Response(JSON.stringify([{ id: "d1" }]), {
        status: 200,
        headers: { "Content-Type": "application/json", ETag: '"abc"' },
      }),
    );

    const res = await call();

    expect(res.status).toBe(200);
    expect(res.headers.get("ETag")).toBe('"abc"');
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    await expect(res.json()).resolves.toEqual([{ id: "d1" }]);
  });

  it("answers a dropped JSON payload with a retryable 503, not a truncated 200", async () => {
    gw.callGateway.mockResolvedValue(droppedJSON());

    const res = await call();

    expect(res.status).toBe(503);
    const body = (await res.json()) as { code: string };
    expect(body.code).toBe("gateway_unavailable");
    expect(res.headers.get("X-Request-Id")).toBeTruthy();
  });

  it("keeps media responses streaming", async () => {
    const media = new Response(new Uint8Array([1, 2, 3]), {
      status: 200,
      headers: { "Content-Type": "image/jpeg" },
    });
    gw.callGateway.mockResolvedValue(media);

    const res = await call();

    expect(res.status).toBe(200);
    expect(res.body).toBeInstanceOf(ReadableStream);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
  });
});
