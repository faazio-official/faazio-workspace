"use client";
// Poster resolution gate before an SDUI banner upload. The Home hero renders edge to edge at
// 16:10 with its copy baked into the artwork, so a small or off-ratio file is rejected here
// instead of looking soft on device.
export const POSTER_MIN_WIDTH = 1600;
export const POSTER_MIN_HEIGHT = 1000;
const POSTER_ASPECT = 16 / 10;
const ASPECT_TOLERANCE = 0.04;

async function readSize(file: File): Promise<{ width: number; height: number } | null> {
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(file);
      const size = { width: bitmap.width, height: bitmap.height };
      bitmap.close();
      return size;
    } catch {
      return null;
    }
  }
  return null;
}

/** Returns a message for a poster that cannot ship, or null when it is usable. */
export async function posterProblem(file: File): Promise<string | null> {
  const size = await readSize(file);
  if (!size) return null;
  if (size.width < POSTER_MIN_WIDTH || size.height < POSTER_MIN_HEIGHT) {
    return `Poster is ${size.width}×${size.height}. Use at least ${POSTER_MIN_WIDTH}×${POSTER_MIN_HEIGHT}.`;
  }
  const aspect = size.width / size.height;
  if (Math.abs(aspect - POSTER_ASPECT) / POSTER_ASPECT > ASPECT_TOLERANCE) {
    return `Poster is ${size.width}×${size.height}. Use a 16:10 image (for example 1600×1000).`;
  }
  return null;
}
