import { describe, expect, it } from "vitest";
import {
  POSTER_ASPECT,
  clampPosterOffset,
  posterCoverScale,
  posterCropRect,
  posterOffFrame,
  posterSizeLabel,
} from "./poster";

describe("POSTER_ASPECT", () => {
  it("is the fixed 7:2 hero frame", () => {
    expect(POSTER_ASPECT).toBeCloseTo(7 / 2, 2);
  });
});

describe("posterCoverScale", () => {
  it("fills the frame with no empty edges", () => {
    // A square picture in a wide frame is driven by width.
    expect(posterCoverScale({ width: 280, height: 80 }, { width: 1000, height: 1000 })).toBeCloseTo(0.28);
    // A wide picture in a narrow frame is driven by height.
    expect(posterCoverScale({ width: 280, height: 80 }, { width: 1000, height: 200 })).toBeCloseTo(0.4);
  });

  it("returns 0 until both frame and image are known", () => {
    expect(posterCoverScale({ width: 0, height: 0 }, { width: 1000, height: 1000 })).toBe(0);
    expect(posterCoverScale({ width: 280, height: 80 }, { width: 0, height: 0 })).toBe(0);
  });
});

describe("clampPosterOffset", () => {
  const frame = { width: 280, height: 80 };
  const display = { width: 1000, height: 400 };

  it("never lets the picture uncover the frame", () => {
    expect(clampPosterOffset({ x: 50, y: -50 }, frame, display)).toEqual({ x: 0, y: -50 });
    expect(clampPosterOffset({ x: -5000, y: -5000 }, frame, display)).toEqual({ x: -720, y: -320 });
    expect(clampPosterOffset({ x: 0, y: 0 }, frame, display)).toEqual({ x: 0, y: 0 });
  });
});

describe("posterCropRect", () => {
  const frame = { width: 280, height: 80 };

  it("maps the visible frame back to source pixels", () => {
    expect(posterCropRect(frame, { x: -100, y: -40 }, 0.4)).toEqual({
      x: 250,
      y: 100,
      width: 700,
      height: 200,
    });
  });

  it("treats a non-positive scale as 1 rather than dividing by zero", () => {
    expect(posterCropRect(frame, { x: -100, y: -40 }, 0)).toEqual({
      x: 100,
      y: 40,
      width: 280,
      height: 80,
    });
  });
});

describe("posterOffFrame", () => {
  const frameHeight = Math.round(1600 / POSTER_ASPECT);

  it("accepts a poster cropped to the 7:2 frame", () => {
    expect(posterOffFrame({ width: 1600, height: frameHeight })).toBe(false);
  });

  it("rejects a 16:10 original the app would zoom-crop", () => {
    expect(posterOffFrame({ width: 1600, height: 1000 })).toBe(true);
  });

  it("stays quiet until the picture has loaded", () => {
    expect(posterOffFrame(null)).toBe(false);
    expect(posterOffFrame({ width: 0, height: 0 })).toBe(false);
  });

  it("names the stored size so the admin knows what to fix", () => {
    expect(posterSizeLabel({ width: 1600, height: 1000 })).toBe("1600×1000 (1.60:1)");
  });
});
