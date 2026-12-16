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

import { GET, POST } from "../../../../app/api/gateway/[...path]/route";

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
const createProductCtx = { params: Promise.resolve({ path: ["seller", "products"] }) };

/** Slot 0's cookies: the legacy unsuffixed names every pre-switcher session still uses. */
const SLOT_0 = "faazio_active_slot=0; faazio_pat=access-0; faazio_prt=refresh-0";

function get(url: string, cookie: string) {
  return new NextRequest(url, { headers: { cookie } });
}

function post(url: string, cookie: string, body: string) {
  return new NextRequest(url, {
    method: "POST",
    headers: { cookie, "Content-Type": "application/json" },
    body,
  });
}

function call(cookie = SLOT_0) {
  return GET(get("https://portal.test/api/gateway/seller-drafts", cookie), ctx);
}

function postProduct() {
  return POST(
    post(
      "https://portal.test/api/gateway/seller/products",
      SLOT_0,
      JSON.stringify({ storeId: "store-1", name: "Product" }),
    ),
    createProductCtx,
  );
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
    expect(res.headers.get("Cache-Control")).toBe(
      "private, no-store, no-cache, must-revalidate, max-age=0",
    );
    expect(res.headers.get("CDN-Cache-Control")).toBe("no-store");
    expect(res.headers.get("Cloudflare-CDN-Cache-Control")).toBe("no-store");
    expect(res.headers.get("Pragma")).toBe("no-cache");
    expect(res.headers.get("Expires")).toBe("0");
    expect(res.headers.get("Vary")).toBe(
      "Authorization, Cookie, If-None-Match, Accept-Encoding",
    );
    await expect(res.json()).resolves.toEqual([{ id: "d1" }]);
  });

  it("keeps the no-store block on an error response and drops an upstream Age header", async () => {
    gw.callGateway.mockResolvedValue(
      new Response(JSON.stringify({ code: "not_found" }), {
        status: 404,
        headers: {
          "Content-Type": "application/json",
          Age: "7200",
          "Cache-Control": "public, max-age=7200",
        },
      }),
    );

    const res = await postProduct();

    expect(res.status).toBe(404);
    expect(res.headers.get("Age")).toBeNull();
    expect(res.headers.get("Cloudflare-CDN-Cache-Control")).toBe("no-store");
    expect(res.headers.get("CDN-Cache-Control")).toBe("no-store");
    expect(res.headers.get("Cache-Control")).toBe(
      "private, no-store, no-cache, must-revalidate, max-age=0",
    );
  });

  it("attaches the active slot's own bearer token", async () => {
    gw.callGateway.mockResolvedValue(
      new Response(JSON.stringify([]), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );

    await call();

    const [, init] = gw.callGateway.mock.calls[0] as [string, RequestInit];
    expect((init.headers as Record<string, string>)["Authorization"]).toBe("Bearer access-0");
  });

  it("forwards seller product creation to the matching gateway path and preserves upstream 404s", async () => {
    gw.callGateway.mockResolvedValue(
      new Response(JSON.stringify({ code: "not_found", error: "store not found or not owned" }), {
        status: 404,
        headers: { "Content-Type": "application/json" },
      }),
    );

    const res = await postProduct();

    expect(gw.callGateway).toHaveBeenCalledWith(
      "/seller/products",
      expect.objectContaining({ method: "POST" }),
    );
    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toMatchObject({ code: "not_found" });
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

  it("answers 401 session_expired instead of borrowing slot 0 when no slot is active", async () => {
    // No `faazio_active_slot` cookie at all: running the call as slot 0 would read another seller's
    // data, so the proxy must refuse rather than fall back.
    const res = await GET(
      get("https://portal.test/api/gateway/seller-drafts", "faazio_pat=access-0"),
      ctx,
    );

    expect(gw.callGateway).not.toHaveBeenCalled();
    expect(res.status).toBe(401);
    await expect(res.json()).resolves.toMatchObject({ code: "session_expired" });
    expect(res.headers.get("X-Portal-Slot-Cleared")).toBe("all");
    expect(res.headers.get("Cloudflare-CDN-Cache-Control")).toBe("no-store");
    expect(res.headers.get("CDN-Cache-Control")).toBe("no-store");
  });

  it("names the cleared slot when the active slot's tokens are gone", async () => {
    // The pointer names slot 2, which holds no token (its refresh family died).
    const res = await GET(
      get(
        "https://portal.test/api/gateway/seller-drafts",
        "faazio_active_slot=2; faazio_pat.2=; faazio_prt.2=",
      ),
      ctx,
    );

    expect(gw.callGateway).not.toHaveBeenCalled();
    expect(res.status).toBe(401);
    await expect(res.json()).resolves.toMatchObject({ code: "session_expired" });
    expect(res.headers.get("X-Portal-Slot-Cleared")).toBe("2");
  });
});
