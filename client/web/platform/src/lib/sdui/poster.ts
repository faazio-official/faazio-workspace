"use client";
// Banner poster normalisation. The customer hero draws every poster full-bleed at one ratio (16:10),
// so instead of refusing an upload that is too small or wrongly shaped we centre-crop and scale any
// picture the super admin picks to that exact frame. The result is always a WebP at
// POSTER_WIDTH×POSTER_HEIGHT, so the same widget renders cleanly on Home, Mart, Food and Pharma.
export const POSTER_WIDTH = 1600;
export const POSTER_HEIGHT = 1000;

async function decode(file: File): Promise<ImageBitmap | null> {
  if (typeof createImageBitmap !== "function") return null;
  try {
    return await createImageBitmap(file);
  } catch {
    return null;
  }
}

/**
 * Centre-crop `file` to 16:10 and encode it as a WebP at POSTER_WIDTH×POSTER_HEIGHT. Returns the
 * original file unchanged when the browser cannot decode/encode it (the gateway accepts JPEG/PNG).
 */
export async function preparePoster(file: File, quality = 0.9): Promise<File> {
  const bitmap = await decode(file);
  if (!bitmap || typeof OffscreenCanvas !== "function") return file;
  try {
    const canvas = new OffscreenCanvas(POSTER_WIDTH, POSTER_HEIGHT);
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;
    const scale = Math.max(POSTER_WIDTH / bitmap.width, POSTER_HEIGHT / bitmap.height);
    const drawW = bitmap.width * scale;
    const drawH = bitmap.height * scale;
    ctx.drawImage(bitmap, (POSTER_WIDTH - drawW) / 2, (POSTER_HEIGHT - drawH) / 2, drawW, drawH);
    const blob = await canvas.convertToBlob({ type: "image/webp", quality });
    if (!blob || blob.type !== "image/webp") return file;
    const base = file.name.replace(/\.[^.]+$/, "") || "banner";
    return new File([blob], `${base}.webp`, { type: "image/webp" });
  } catch {
    return file;
  } finally {
    bitmap.close();
  }
}
