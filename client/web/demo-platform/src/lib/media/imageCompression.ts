// Browser-only image compression shared by product, dish and KYC uploads. Kept separate from the
// product-image resolver so non-product flows do not pull the bundled product photos as assets.
/** The gateway's per-upload cap: enforced on the compressed output, never on the raw pick. */
export const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;
/** Largest raw pick accepted — a 24-48 MP phone camera photo (JPEG or HEIC) still fits. */
export const MAX_INPUT_BYTES = 25 * 1024 * 1024;
/** Downscale edge applied before the crop canvas, so a 48-108 MP capture cannot exhaust the
 *  Android WebView renderer's memory by allocating its full RGBA bitmap. */
export const MAX_DECODE_EDGE = 1600;
// Ordinary browser uploads stay on the plain <img> path; only big phone photos take the bound.
const DECODE_BOUND_BYTES = 2 * 1024 * 1024;

// 1024px square covers the largest surface any shopper sees (a full-width 3x phone hero is ≈1050px)
// while staying far under the gateway's 8 MiB cap.
export const SQUARE_IMAGE_SIZE = 1024;
export const WEBP_QUALITY = 0.82;
export const MIN_CROP_ZOOM = 1;
export const MAX_CROP_ZOOM = 3;

// Mirror the gateway media allowlist (media/handler.go). Compression normally returns WebP, but the
// fallback below can return JPEG, so never assume the output MIME.
const UPLOAD_MIMES: Record<string, string> = {
  "image/jpeg": "image/jpeg",
  "image/png": "image/png",
  "image/webp": "image/webp",
  "image/avif": "image/avif",
};

/** The MIME to declare when uploading `blob`, or null when the gateway would reject it. */
export function uploadMimeFor(blob: Blob): string | null {
  return UPLOAD_MIMES[blob.type] ?? null;
}

// Accepted picks: the upload allowlist plus the HEIC/HEIF that Android cameras and the system photo
// picker hand back. Both are re-encoded to WebP below, so the gateway allowlist still holds.
const PICKABLE_MIMES = new Set([...Object.keys(UPLOAD_MIMES), "image/heic", "image/heif"]);
const IMAGE_EXTENSION_MIMES: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  avif: "image/avif",
  heic: "image/heic",
  heif: "image/heif",
};

function mimeFromName(name: string): string {
  return IMAGE_EXTENSION_MIMES[name.slice(name.lastIndexOf(".") + 1).toLowerCase()] ?? "";
}

/** Some SAF providers hand the WebView a file with an empty `type`; the filename then decides. */
function pickedMime(file: File): string {
  return file.type || mimeFromName(file.name);
}

/** Rejects a picked file before it is decoded, with a message the seller can act on. */
export function assertUploadableImage(file: File): void {
  const type = pickedMime(file);
  if (!type.startsWith("image/")) {
    throw new Error("That file is not an image. Use a JPG, PNG, WebP, AVIF or HEIC photo.");
  }
  if (!PICKABLE_MIMES.has(type)) {
    throw new Error("That image type is not supported. Use a JPG, PNG, WebP, AVIF or HEIC photo.");
  }
  if (file.size > MAX_INPUT_BYTES) {
    throw new Error("That image is larger than 25 MB. Please pick a smaller photo.");
  }
}

/**
 * Reads a picked file and returns a compressed JPEG data URL for document uploads (KYC, delivery QR)
 * that never go through the square product pipeline. Runs in the browser only.
 */
export async function fileToProductImage(file: File): Promise<string> {
  const type = pickedMime(file);
  if (!type.startsWith("image/")) {
    throw new Error("That file is not an image. Use a JPG, PNG or WebP photo.");
  }
  if (file.size > MAX_INPUT_BYTES) {
    throw new Error("That image is larger than 25 MB. Please pick a smaller photo.");
  }

  const dataUrl = await blobToDataUrl(file.type ? file : new Blob([file], { type }));

  try {
    return await compress(dataUrl, 900, 0.82);
  } catch {
    return dataUrl;
  }
}

/** Where the image sits inside a `size`-px square for a pan/zoom transform. */
export interface SquareCrop {
  /** 1 = the image exactly covers the square; 3 = zoomed in three times. */
  zoom: number;
  /** Pan inside the slack, -1 (left/top limit) to 1 (right/bottom limit). */
  offsetX: number;
  offsetY: number;
}

export const IDENTITY_CROP: SquareCrop = { zoom: 1, offsetX: 0, offsetY: 0 };

export interface CropRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * The destination rectangle for `drawImage`. The base scale is `cover` (the image always fills the
 * square) and panning is clamped to the slack that scale leaves, so no gap can ever open up.
 */
export function squareCropRect(
  imageWidth: number,
  imageHeight: number,
  size: number,
  crop: SquareCrop,
): CropRect {
  const zoom = clamp(crop.zoom, MIN_CROP_ZOOM, MAX_CROP_ZOOM);
  const scale = Math.max(size / imageWidth, size / imageHeight) * zoom;
  const width = imageWidth * scale;
  const height = imageHeight * scale;
  const slackX = Math.max(0, (width - size) / 2);
  const slackY = Math.max(0, (height - size) / 2);
  return {
    x: (size - width) / 2 + clamp(crop.offsetX, -1, 1) * slackX,
    y: (size - height) / 2 + clamp(crop.offsetY, -1, 1) * slackY,
    width,
    height,
  };
}

/** Pixel size of the saved square: 1024, or the real crop resolution when the source is smaller. */
export function squareOutputSize(
  imageWidth: number,
  imageHeight: number,
  crop: SquareCrop,
): number {
  const zoom = clamp(crop.zoom, MIN_CROP_ZOOM, MAX_CROP_ZOOM);
  // With `cover`, the visible square spans max(width, height) source pixels at 1×; zoom crops into
  // that window, so it never invents pixels beyond the source.
  const sourceSide = Math.max(imageWidth, imageHeight) / zoom;
  return clamp(Math.round(sourceSide), 1, SQUARE_IMAGE_SIZE);
}

/** Draws the locked 1:1 crop onto an existing 2D context. Shared by the live preview and the save. */
export function drawSquareCrop(
  ctx: CanvasRenderingContext2D,
  image: CanvasImageSource,
  imageWidth: number,
  imageHeight: number,
  size: number,
  crop: SquareCrop,
): void {
  const rect = squareCropRect(imageWidth, imageHeight, size, crop);
  ctx.clearRect(0, 0, size, size);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(image, rect.x, rect.y, rect.width, rect.height);
}

/** Renders the final square at full output resolution, ready to encode. */
export function renderSquareCanvas(image: HTMLImageElement, crop: SquareCrop): HTMLCanvasElement {
  const imageWidth = image.naturalWidth || image.width;
  const imageHeight = image.naturalHeight || image.height;
  const size = squareOutputSize(imageWidth, imageHeight, crop);
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("This browser cannot crop images. Try another browser.");
  drawSquareCrop(ctx, image, imageWidth, imageHeight, size, crop);
  return canvas;
}

/**
 * Encodes a canvas as WebP at 0.82. Browsers that cannot encode WebP silently substitute PNG from
 * `toBlob`, so the produced MIME is checked and only then falls back to JPEG on white.
 */
export async function canvasToWebpBlob(canvas: HTMLCanvasElement): Promise<{
  blob: Blob;
  mime: string;
}> {
  const webp = await toBlob(canvas, "image/webp");
  if (webp && webp.type === "image/webp") return { blob: webp, mime: "image/webp" };
  const jpeg = await toBlob(flattenOnWhite(canvas), "image/jpeg");
  if (!jpeg) throw new Error("Could not encode that image.");
  return { blob: jpeg, mime: "image/jpeg" };
}

/** Crops, downscales to the 1024 square ceiling and encodes the picked file as WebP. */
export async function squareCropFile(
  file: File,
  crop: SquareCrop,
): Promise<{ file: File; width: number; height: number }> {
  const loaded = await loadImageFile(file);
  try {
    const canvas = renderSquareCanvas(loaded.image, crop);
    const { blob, mime } = await canvasToWebpBlob(canvas);
    if (blob.size > MAX_UPLOAD_BYTES) {
      throw new Error("That photo is still larger than 8 MB after compression. Try another photo.");
    }
    const baseName = file.name.replace(/\.[^.]+$/, "") || "photo";
    const ext = mime === "image/webp" ? "webp" : "jpg";
    return {
      file: new File([blob], `${baseName}.${ext}`, { type: mime }),
      width: canvas.width,
      height: canvas.height,
    };
  } finally {
    loaded.release();
  }
}

/** Reads the MIME a pick really has from its leading bytes (Android SAF may report none). */
async function sniffImageType(file: Blob): Promise<string | null> {
  try {
    const bytes = new Uint8Array(await file.slice(0, 16).arrayBuffer());
    const ascii = (start: number, end: number) =>
      String.fromCharCode(...Array.from(bytes.slice(start, end)));
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
      return "image/png";
    }
    if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
    if (ascii(4, 8) === "ftyp") {
      const brand = ascii(8, 12);
      if (brand === "avif" || brand === "avis") return "image/avif";
      if (["heic", "heix", "hevc", "hevx", "mif1", "msf1"].includes(brand)) return "image/heic";
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Large phone photos are decoded through createImageBitmap with a MAX_DECODE_EDGE bound first, so
 * the renderer never materialises a 48-108 MP RGBA bitmap (hundreds of MB) and crashes. Small
 * browser uploads pass through untouched.
 */
async function prepareForDecode(file: Blob): Promise<Blob> {
  const typed = file.type ? file : await sniffImageType(file).then((type) => (type ? new Blob([file], { type }) : file));
  if (typed.size <= DECODE_BOUND_BYTES || typeof createImageBitmap !== "function") return typed;
  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await createImageBitmap(typed, {
      resizeWidth: MAX_DECODE_EDGE,
      resizeQuality: "high",
    });
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return typed;
    ctx.drawImage(bitmap, 0, 0);
    const bounded = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/webp", 0.95),
    );
    return bounded ?? typed;
  } catch {
    // Formats createImageBitmap cannot decode (HEIC in some WebView builds) still get the <img> try.
    return typed;
  } finally {
    bitmap?.close();
  }
}

/** Decodes a picked file into an <img>; call `release` when the bitmap is no longer needed. */
export async function loadImageFile(
  file: Blob,
): Promise<{ image: HTMLImageElement; release: () => void }> {
  const url = URL.createObjectURL(await prepareForDecode(file));
  const image = new Image();
  image.decoding = "async";
  try {
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error("Could not decode that image."));
      image.src = url;
    });
    return { image, release: () => URL.revokeObjectURL(url) };
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
}

export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("Could not read that image."));
    reader.readAsDataURL(blob);
  });
}

function toBlob(canvas: HTMLCanvasElement, mime: string): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, mime, WEBP_QUALITY));
}

function flattenOnWhite(canvas: HTMLCanvasElement): HTMLCanvasElement {
  const flat = document.createElement("canvas");
  flat.width = canvas.width;
  flat.height = canvas.height;
  const ctx = flat.getContext("2d");
  if (!ctx) return canvas;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, flat.width, flat.height);
  ctx.drawImage(canvas, 0, 0);
  return flat;
}

function compress(dataUrl: string, maxEdge: number, quality: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => {
      const scale = Math.min(1, maxEdge / Math.max(image.width, image.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(image.width * scale));
      canvas.height = Math.max(1, Math.round(image.height * scale));
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        reject(new Error("Canvas unavailable"));
        return;
      }
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
      resolve(canvas.toDataURL("image/jpeg", quality));
    };
    image.onerror = () => reject(new Error("Could not decode that image."));
    image.src = dataUrl;
  });
}
