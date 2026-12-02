"use client";
// Banner poster authoring. The customer hero draws every poster full-bleed at one fixed frame
// (7:2), so the super admin positions any picture inside that frame in the cropper, and only the
// chosen region is scaled, re-encoded as a WebP and uploaded. The result is always a WebP at
// POSTER_WIDTH×POSTER_HEIGHT, so the same widget renders cleanly on Home, Mart, Food and Pharma.
export const POSTER_WIDTH = 1600;
export const POSTER_HEIGHT = 457;
/** The one frame the hero draws. `POSTER_WIDTH×POSTER_HEIGHT` rounds to this ratio. */
export const POSTER_ASPECT = POSTER_WIDTH / POSTER_HEIGHT; // ≈ 7:2

/** A rectangle of the source picture, in its natural pixels. */
export interface PosterCrop {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PosterSize {
  width: number;
  height: number;
}

/** A poster this far from the 7:2 frame is zoom-cropped by the app hero, so it must not ship. */
const POSTER_ASPECT_TOLERANCE = 0.04;

/**
 * True when a poster's own shape is off the hero frame. The app draws a fixed 7:2 box with
 * `resizeMode="cover"`, so anything else loses its edges (a 16:10 poster is zoomed into a strip).
 */
export function posterOffFrame(size: PosterSize | null): boolean {
  if (!size || !size.width || !size.height) return false;
  return Math.abs(size.width / size.height - POSTER_ASPECT) > POSTER_ASPECT * POSTER_ASPECT_TOLERANCE;
}

/** "1600×1000 (16:10)" — for telling the super admin what the stored picture actually is. */
export function posterSizeLabel(size: PosterSize): string {
  const ratio = size.width / size.height;
  return `${size.width}×${size.height} (${ratio.toFixed(2)}:1)`;
}

export interface PosterOffset {
  x: number;
  y: number;
}

/**
 * The scale that makes `image` cover a `frame` with no empty edges at zoom 1. Sizes are all in the
 * same unit (CSS px for the viewport, natural px for the source — only the ratio matters here).
 */
export function posterCoverScale(frame: PosterSize, image: PosterSize): number {
  if (!frame.width || !frame.height || !image.width || !image.height) return 0;
  return Math.max(frame.width / image.width, frame.height / image.height);
}

/** Keep the picture covering the frame: the top-left can never leave [frame-size, 0]. */
export function clampPosterOffset(
  offset: PosterOffset,
  frame: PosterSize,
  display: PosterSize,
): PosterOffset {
  return {
    x: Math.min(0, Math.max(frame.width - display.width, offset.x)),
    y: Math.min(0, Math.max(frame.height - display.height, offset.y)),
  };
}

/**
 * Map the on-screen frame back to the source picture: the rectangle (natural px) currently visible
 * inside the frame for a picture drawn at `scale` with its top-left at `offset`.
 */
export function posterCropRect(
  frame: PosterSize,
  offset: PosterOffset,
  scale: number,
): PosterCrop {
  const safe = scale > 0 ? scale : 1;
  return {
    x: Math.max(0, -offset.x / safe),
    y: Math.max(0, -offset.y / safe),
    width: frame.width / safe,
    height: frame.height / safe,
  };
}

function posterName(file: File, ext: string): string {
  return `${file.name.replace(/\.[^.]+$/, "") || "banner"}.${ext}`;
}

function canvasToBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

/**
 * Draw the chosen `crop` (source px) of `image` into a POSTER_WIDTH×POSTER_HEIGHT canvas and return a
 * WebP `File`. Falls back to PNG when the browser cannot encode WebP. Throws when the browser has no
 * 2D canvas at all (nothing can be cropped then).
 */
export async function renderPosterCrop(
  image: HTMLImageElement,
  crop: PosterCrop,
  file: File,
  quality = 0.92,
  output: PosterSize = { width: POSTER_WIDTH, height: POSTER_HEIGHT },
): Promise<File> {
  const sourceW = image.naturalWidth;
  const sourceH = image.naturalHeight;
  const canvas = document.createElement("canvas");
  canvas.width = output.width;
  canvas.height = output.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("This browser cannot crop images.");

  // Clamp the crop inside the source so a rounding error can never bleed the frame's edges.
  const x = Math.min(Math.max(0, crop.x), Math.max(0, sourceW - 1));
  const y = Math.min(Math.max(0, crop.y), Math.max(0, sourceH - 1));
  const width = Math.min(crop.width, sourceW - x);
  const height = Math.min(crop.height, sourceH - y);

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(image, x, y, width, height, 0, 0, output.width, output.height);

  const webp = await canvasToBlob(canvas, "image/webp", quality);
  if (webp && webp.type === "image/webp") {
    return new File([webp], posterName(file, "webp"), { type: "image/webp" });
  }
  const png = await canvasToBlob(canvas, "image/png");
  if (!png) throw new Error("This browser cannot crop images.");
  return new File([png], posterName(file, "png"), { type: "image/png" });
}
