// Browser-safe media resolver. Seed rows carry `mock://img/<id>.jpg` placeholders
// that map to bundled photos for the demo. Uploads go through the gateway media
// registry to Cloudflare R2 (`POST /media/upload`, server-side PutObject — no
// browser PUT, so no bucket CORS rule is needed); the stored value is an `r2:<key>`
// reference resolved here to the CDN origin. When the gateway is unset, uploads
// fall back to a data URL so local development keeps working.
import { config, remoteConfigured } from "@/lib/config";
import { normalizeMediaUrl } from "@/lib/media/mediaUrl";
import { remote } from "@/lib/api/http";
import { assertUploadableImage, blobToDataUrl, uploadMimeFor } from "./imageCompression";
import fmM1 from "@/assets/products/fm-m1.jpg";
import mdM1 from "@/assets/products/md-1.jpg";
import fmF1 from "@/assets/products/fm-f1.jpg";
import grP7 from "@/assets/products/gr-p7.jpg";
import fd1 from "@/assets/products/fd-1.jpg";
import fd2 from "@/assets/products/fd-2.jpg";
import ph1 from "@/assets/products/ph-1.jpg";
import ph2 from "@/assets/products/ph-2.jpg";

// Vite resolves image imports to a URL string; Next resolves them to
// { src, width, height }. Normalise in this one place so <img src> stays a
// plain string everywhere (ProductThumb, ImageUploader, previews).
type ImageModule = string | { src: string };

function toUrl(image: ImageModule): string {
  return typeof image === "string" ? image : image.src;
}

const SEEDED: Record<string, string> = {
  "fm-m1": toUrl(fmM1),
  "md-1": toUrl(mdM1),
  "fm-f1": toUrl(fmF1),
  "gr-p7": toUrl(grP7),
  "fd-1": toUrl(fd1),
  "fd-2": toUrl(fd2),
  "ph-1": toUrl(ph1),
  "ph-2": toUrl(ph2),
};

/** Prefix for a Cloudflare R2 object reference stored in a product's image fields. */
export const R2_PREFIX = "r2:";

export interface ProductImageSource {
  productId: string;
  imageUrl?: string | undefined;
  galleryUrls?: string[] | undefined;
}

/**
 * Resolves a stored value to a displayable URL. Handles remote URLs, data URLs
 * and `r2:<key>` R2 references. Seeded `mock://` placeholders (and any legacy
 * storage key without a scheme) resolve to null — never silently to a remote image.
 */
export function resolveImage(value: string | undefined): string | null {
  if (!value) return null;
  if (value.startsWith("mock://")) return null;
  if (value.startsWith("data:") || value.startsWith("blob:")) return value;
  if (/^https?:\/\//.test(value)) return normalizeMediaUrl(value, config.mediaCdnBase);
  if (value.startsWith(R2_PREFIX)) {
    const key = value.slice(R2_PREFIX.length).replace(/^\/+/, "");
    return config.mediaCdnBase ? `${config.mediaCdnBase}/${key}` : null;
  }
  return null;
}

/**
 * Primary image for a product card, table row or detail header. The bundled seed photo is only
 * used when the row carries no image at all (or the explicit `mock://` seed placeholder); a real
 * URL that fails to resolve stays null instead of being masked by the bundled photo.
 */
export function productImage(product: ProductImageSource): string | null {
  const resolved = resolveImage(product.imageUrl);
  if (resolved) return resolved;
  if (product.imageUrl && !product.imageUrl.startsWith("mock://")) return null;
  return SEEDED[product.productId] ?? null;
}

/** Every image for a product, primary first, de-duplicated. */
export function productGallery(product: ProductImageSource): string[] {
  const primary = productImage(product);
  const extras = (product.galleryUrls ?? [])
    .map(resolveImage)
    .filter((u): u is string => u !== null);
  return [...new Set([...(primary ? [primary] : []), ...extras])];
}

export const MAX_PRODUCT_IMAGES = 5;

/**
 * Uploads an already-cropped square photo (from `SquareImageCropModal`, encoded as WebP at ≤1024px).
 * With the gateway configured the bytes are POSTed to the gateway, which writes them to Cloudflare R2
 * and answers the `r2:<key>` reference; without it, the cropped blob becomes a data URL so local
 * development keeps working.
 *
 * The bytes go through the gateway rather than a presigned browser PUT: a cross-origin PUT needs the
 * R2 bucket's CORS preflight, which the object-scoped credentials cannot configure, so app.faazio.com
 * got "No 'Access-Control-Allow-Origin' header is present" and the photo silently became a data URL.
 * A configured gateway now fails loudly instead of degrading to one.
 *
 * `dimensions` (the actual saved square's pixel size) is declared to the gateway so the media asset
 * record carries width/height and the 1:1 confirm guard can hold.
 */
export async function uploadProductImage(
  file: File,
  ownerType = "PRODUCT",
  dimensions?: { width: number; height: number },
): Promise<string> {
  assertUploadableImage(file);
  if (!remoteConfigured()) return blobToDataUrl(file);

  const mime = uploadMimeFor(file);
  if (!mime) throw new Error("unsupported image type");
  const query = new URLSearchParams({ kind: "PUBLIC", ownerType });
  if (dimensions && dimensions.width > 0 && dimensions.height > 0) {
    query.set("width", String(dimensions.width));
    query.set("height", String(dimensions.height));
  }
  const stored = await remote.postBinary<{ assetId: string; key: string; url: string }>(
    `/media/upload?${query.toString()}`,
    file,
    mime,
  );
  return `${R2_PREFIX}${stored.key}`;
}
