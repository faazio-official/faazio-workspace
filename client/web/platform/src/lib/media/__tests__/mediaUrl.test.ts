import { describe, expect, it } from "vitest";
import { normalizeMediaCdnBase, normalizeMediaUrl, normalizeMediaUrls } from "../mediaUrl";

describe("normalizeMediaUrl", () => {
  it("rewrites the retired media host while retaining the object path and query", () => {
    expect(normalizeMediaUrl("https://img.faazio.in/media/7d/object.webp?v=2")).toBe(
      "https://img.faazio.com/media/7d/object.webp?v=2",
    );
  });

  it("leaves unrelated hosts and malformed values unchanged", () => {
    expect(normalizeMediaUrl("https://images.example.com/photo.webp")).toBe(
      "https://images.example.com/photo.webp",
    );
    expect(normalizeMediaUrl("not a url")).toBe("not a url");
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
      normalizeMediaUrls({
        media: { url: "https://img.faazio.in/media/7d/object.webp" },
        label: "Banner",
      }),
    ).toEqual({
      media: { url: "https://img.faazio.com/media/7d/object.webp" },
      label: "Banner",
    });
  });

  it("preserves identity when the payload has no legacy media URL", () => {
    const payload = { media: { url: "https://img.faazio.com/media/7d/object.webp" } };
    expect(normalizeMediaUrls(payload)).toBe(payload);
  });
});
