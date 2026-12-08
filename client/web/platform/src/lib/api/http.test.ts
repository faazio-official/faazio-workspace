import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("sonner", () => ({ toast: { error: vi.fn(), message: vi.fn(), success: vi.fn() } }));
vi.mock("./sync", () => ({ notifyPortalWrite: vi.fn(), recordReachability: vi.fn() }));

const json = (body: unknown, status: number) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("gateway request retry policy", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv("NEXT_PUBLIC_GATEWAY_URL", "https://gateway.test");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("does not replay a publish PUT on 503", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(json({ error: { code: "cold", message: "starting" } }, 503));
    vi.stubGlobal("fetch", fetchMock);

    const { remote } = await import("./http");
    await expect(remote.put("/admin/sdui/home", { sections: [] })).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not replay a publish POST on 503", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(json({ error: { code: "cold", message: "starting" } }, 503));
    vi.stubGlobal("fetch", fetchMock);

    const { remote } = await import("./http");
    await expect(remote.post("/admin/sdui/layouts/publish", {})).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("retries a read once on 503", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json({ error: { code: "cold", message: "starting" } }, 503))
      .mockResolvedValueOnce(json({ sections: [] }, 200));
    vi.stubGlobal("fetch", fetchMock);

    const { remote } = await import("./http");
    await expect(remote.get("/admin/sdui/home")).resolves.toEqual({ sections: [] });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  }, 10_000);
});
