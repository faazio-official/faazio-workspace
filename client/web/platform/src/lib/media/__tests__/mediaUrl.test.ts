import { describe, expect, it } from "vitest";
import { normalizeMediaCdnBase, normalizeMediaUrl, normalizeMediaUrls } from "../mediaUrl";

describe("normalizeMediaUrl", () => {
  it("rewrites the retired media host while retaining the object path and query", () => {
    expect(normalizeMediaUrl("https://img.faazio.in/media/7d/object.webp?v=2")).toBe(
      "https://img.faazio.com/media/7d/object.webp?v=2",
    );
  });

  it("keeps the canonical CDN host untouched", () => {
    expect(normalizeMediaUrl("https://img.faazio.com/media/7d/object.webp")).toBe(
      "https://img.faazio.com/media/7d/object.webp",
    );
  });

  it("rewrites a gateway /assets reference onto the CDN origin", () => {
    expect(
      normalizeMediaUrl(
        "https://api.faazio.com/assets/sdui/image/9-poster.webp",
        "https://img.faazio.com",
      ),
    ).toBe("https://img.faazio.com/sdui/image/9-poster.webp");
    expect(normalizeMediaUrl("/assets/sdui/image/9-poster.webp", "https://img.faazio.com/")).toBe(
      "https://img.faazio.com/sdui/image/9-poster.webp",
    );
  });

  it("leaves a gateway /assets reference alone when no CDN base is configured", () => {
    expect(normalizeMediaUrl("https://api.faazio.com/assets/sdui/image/9-poster.webp")).toBe(
      "https://api.faazio.com/assets/sdui/image/9-poster.webp",
    );
  });

  it("leaves unrelated hosts, other /assets paths and malformed values unchanged", () => {
    expect(normalizeMediaUrl("https://images.example.com/photo.webp", "https://img.faazio.com")).toBe(
      "https://images.example.com/photo.webp",
    );
    expect(
      normalizeMediaUrl("https://img.faazio.com/assets/photo.webp", "https://img.faazio.com"),
    ).toBe("https://img.faazio.com/assets/photo.webp");
    expect(normalizeMediaUrl("not a url", "https://img.faazio.com")).toBe("not a url");
  });
});

describe("normalizeMediaCdnBase", () => {
  it("corrects an old CDN env value and removes trailing slashes", () => {
    expect(normalizeMediaCdnBase(" https://img.faazio.in/// ")).toBe("https://img.faazio.com");
  });

  it("keeps an empty base empty", () => {
    expect(normalizeMediaCdnBase("  ")).toBe("");
  });
});

describe("normalizeMediaUrls", () => {
  it("normalizes nested persisted media URLs without changing other fields", () => {
    expect(
      normalizeMediaUrls(
        {
          media: { url: "https://api.faazio.com/assets/media/7d/object.webp" },
          label: "Banner",
        },
        "https://img.faazio.com",
      ),
    ).toEqual({
      media: { url: "https://img.faazio.com/media/7d/object.webp" },
      label: "Banner",
    });
  });

  it("preserves identity when the payload has no legacy media URL", () => {
    const payload = { media: { url: "https://img.faazio.com/media/7d/object.webp" } };
    expect(normalizeMediaUrls(payload, "https://img.faazio.com")).toBe(payload);
  });
});
