// Private KYC uploads: the gateway writes a PRIVATE asset's bytes to R2 itself (`POST /media/upload`);
// a presigned browser PUT would need a bucket CORS rule. No data-URL fallback — a missing gateway is a
// hard error.
import { remoteConfigured } from "@/lib/config";
import { ApiError, remote } from "@/lib/api/http";
import { fileToProductImage, uploadMimeFor } from "./imageCompression";

export interface PrivateUpload {
  key: string;
  assetId: string;
}

/** Uploads a private document (FSSAI certificate, passbook) and returns its R2 key + asset id. */
export async function uploadPrivateDocument(file: File): Promise<PrivateUpload> {
  if (!remoteConfigured()) throw new ApiError(0, "unconfigured", "Gateway is not configured");
  const dataUrl = await fileToProductImage(file);
  const blob = await (await fetch(dataUrl)).blob();
  const mime = uploadMimeFor(blob);
  if (!mime) throw new ApiError(400, "bad_request", "unsupported image type");
  const stored = await remote.postBinary<{ assetId: string; key: string }>(
    "/media/upload?kind=PRIVATE&ownerType=KYC",
    blob,
    mime,
  );
  return { key: stored.key, assetId: stored.assetId };
}
