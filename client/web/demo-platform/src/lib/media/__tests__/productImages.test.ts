import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ postBinary: vi.fn(), toDataUrl: vi.fn() }));

vi.mock("@/lib/config", () => ({
  config: { mediaCdnBase: "https://img.faazio.com" },
  remoteConfigured: () => true,
}));
vi.mock("@/lib/api/http", () => ({
  ApiError: class ApiError extends Error {},
  remote: { postBinary: h.postBinary },
}));
vi.mock("@/lib/media/imageCompression", () => ({
  // Validation and encoding are covered by their own tests; this suite covers the gateway upload.
  assertUploadableImage: () => undefined,
  blobToDataUrl: h.toDataUrl,
  uploadMimeFor: (blob: Blob) => (blob.type === "image/webp" ? "image/webp" : "image/jpeg"),
}));

import { resolveImage, uploadProductImage } from "@/lib/media/productImages";

// Regression test for the CORS failure on app.faazio.com: a portal image upload must go through the
// gateway (`POST /media/upload`, server-side PutObject) and must never PUT to the R2 S3 host, whose
// bucket CORS rule the deployment cannot configure. The browser PUT is what produced
// "No 'Access-Control-Allow-Origin' header is present on the requested resource".
describe("resolveImage", () => {
  it("rewrites persisted legacy media hosts to the current CDN", () => {
    expect(resolveImage("https://img.faazio.in/media/7d/object.webp")).toBe(
      "https://img.faazio.com/media/7d/object.webp",
    );
  });

  it("rewrites a persisted gateway /assets reference onto the CDN", () => {
    expect(resolveImage("https://api.faazio.com/assets/media/7d/object.webp")).toBe(
      "https://img.faazio.com/media/7d/object.webp",
    );
  });

  it("does not rewrite unrelated hosts", () => {
    expect(resolveImage("https://images.example.com/photo.webp")).toBe(
      "https://images.example.com/photo.webp",
    );
  });
});

describe("uploadProductImage", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    h.postBinary.mockReset();
    h.toDataUrl.mockReset();
    h.toDataUrl.mockResolvedValue("data:image/jpeg;base64,AAAA");
  });

  it("posts the cropped WebP bytes to the gateway and returns the r2 key", async () => {
    h.postBinary.mockResolvedValue({
      assetId: "a-1",
      key: "media/8f/8f12a7.webp",
      url: "https://img.faazio.com/media/8f/8f12a7.webp",
      bytes: 3,
      status: "ACTIVE",
    });

    const cropped = new File([new Uint8Array([1])], "p.webp", { type: "image/webp" });
    const stored = await uploadProductImage(cropped, "PRODUCT", { width: 1024, height: 1024 });

    expect(stored).toBe("r2:media/8f/8f12a7.webp");
    expect(h.postBinary).toHaveBeenCalledTimes(1);
    const [path, body, contentType] = h.postBinary.mock.calls[0]!;
    expect(path).toBe("/media/upload?kind=PUBLIC&ownerType=PRODUCT&width=1024&height=1024");
    expect(body).toBe(cropped);
    expect(contentType).toBe("image/webp");
  });

  it("declares a smaller square's real size instead of assuming 1024", async () => {
    h.postBinary.mockResolvedValue({ assetId: "a-1", key: "media/8f/a.webp", url: "", bytes: 3 });

    const cropped = new File([new Uint8Array([1])], "p.webp", { type: "image/webp" });
    await uploadProductImage(cropped, "MENU", { width: 640, height: 640 });

    const [path] = h.postBinary.mock.calls[0]!;
    expect(path).toBe("/media/upload?kind=PUBLIC&ownerType=MENU&width=640&height=640");
  });

  it("never issues a cross-origin R2 PUT", async () => {
    h.postBinary.mockResolvedValue({ assetId: "a-1", key: "media/8f/a.webp", url: "", bytes: 3 });
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    const cropped = new File([new Uint8Array([1])], "p.webp", { type: "image/webp" });
    await uploadProductImage(cropped, "PRODUCT");

    for (const [input, init] of fetchSpy.mock.calls) {
      expect(String(input)).not.toContain("r2.cloudflarestorage.com");
      expect(init?.method ?? "GET").not.toBe("PUT");
    }
  });

  it("fails loudly instead of storing a data URL when the gateway rejects the upload", async () => {
    h.postBinary.mockRejectedValue(new Error("could not store the image"));

    const cropped = new File([new Uint8Array([1])], "p.webp", { type: "image/webp" });
    await expect(uploadProductImage(cropped, "PRODUCT")).rejects.toThrow(
      "could not store the image",
    );
  });
});
