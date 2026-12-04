// Delivery UPI QR upload. Uses the gateway byte-upload path (`POST /media/upload`, the gateway does the
// R2 PutObject server-side; a presigned browser PUT would need a bucket CORS rule) with the QR owner
// type (migration 0077). Returns the displayable public URL plus the R2 asset id; the superadmin saves
// both through `updateDeliveryUpipQr`. Falls back to a data URL in seed mode.
import { remoteConfigured } from "@/lib/config";
import { remote } from "@/lib/api/http";
import { fileToProductImage, uploadMimeFor } from "./imageCompression";
import { R2_PREFIX, resolveImage } from "./productImages";

/** Uploads the delivery UPI QR as a PUBLIC R2 asset. Falls back to a data URL in seed mode. */
export async function uploadDeliveryQr(file: File): Promise<{ qrUrl: string; assetId?: string }> {
  const dataUrl = await fileToProductImage(file);
  if (!remoteConfigured()) return { qrUrl: dataUrl };

  const blob = await (await fetch(dataUrl)).blob();
  const mime = uploadMimeFor(blob);
  if (!mime) throw new Error("unsupported image type");
  const stored = await remote.postBinary<{ assetId: string; key: string }>(
    "/media/upload?kind=PUBLIC&ownerType=QR",
    blob,
    mime,
  );
  return { qrUrl: resolveImage(`${R2_PREFIX}${stored.key}`) ?? "", assetId: stored.assetId };
}
