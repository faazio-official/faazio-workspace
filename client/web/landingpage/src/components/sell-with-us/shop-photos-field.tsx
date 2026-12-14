import { useId, useRef, useState } from "react";
import { HiOutlineCamera, HiOutlineTrash } from "react-icons/hi2";
import { uploadShopPhoto, GatewayError } from "@/lib/gateway-client";
import type { PhotoRef } from "@/lib/seller-registration";

const MAX_EDGE = 1600;
const MAX_BYTES = 20 * 1024 * 1024;
const MAX_PHOTOS = 5;

async function toJpegFile(file: File): Promise<File> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas unavailable");
  ctx.drawImage(bitmap, 0, 0, width, height);
  bitmap.close?.();
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (result) => (result ? resolve(result) : reject(new Error("Canvas unavailable"))),
      "image/jpeg",
      0.82,
    );
  });
  return new File([blob], "shop-photo.jpg", { type: "image/jpeg" });
}

export function ShopPhotosField({
  photos,
  onChange,
  error,
}: {
  photos: PhotoRef[];
  onChange: (next: PhotoRef[]) => void;
  error?: string | undefined;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const inputId = useId();
  const labelId = useId();
  const hintId = useId();
  const [busy, setBusy] = useState(false);
  const [uploadError, setUploadError] = useState("");

  async function pick(files: FileList | null) {
    if (!files?.length) return;
    setUploadError("");
    const room = MAX_PHOTOS - photos.length;
    if (room <= 0) {
      setUploadError(`Up to ${MAX_PHOTOS} photos.`);
      return;
    }
    const chosen = Array.from(files).slice(0, room);
    setBusy(true);
    const next = [...photos];
    for (const file of chosen) {
      if (!file.type.startsWith("image/")) {
        setUploadError("Those are not images. Use JPG or PNG photos of your shop.");
        continue;
      }
      if (file.size > MAX_BYTES) {
        setUploadError("One of those photos is over 20 MB. Pick a smaller one.");
        continue;
      }
      try {
        const photo = await uploadShopPhoto(await toJpegFile(file));
        next.push(photo);
        onChange([...next]);
      } catch (err) {
        // An upload the registry did not answer as a new draft is refused here, in Step 1, so the
        // merchant re-picks the photo now instead of reaching the submit with a dead reference.
        setUploadError(
          err instanceof GatewayError
            ? err.message
            : "One of those photos could not be uploaded. Try a different one.",
        );
      }
    }
    setBusy(false);
  }

  return (
    <div className="field">
      <span className="sell-photos-label" id={labelId}>
        Photos of your shop <span className="sell-photos-required">(at least one)</span>
      </span>
      <p className="field-hint" id={hintId}>
        A photo of the shop front helps the partner team and is what customers see once you go live.
      </p>

      <div className="sell-photos" role="group" aria-labelledby={labelId}>
        {photos.map((photo, index) => (
          <figure key={photo.assetId} className="sell-photo">
            {photo.url ? (
              <img src={photo.url} alt={`Shop photo ${index + 1}`} loading="lazy" />
            ) : (
              <span className="sell-photo-fallback">Photo {index + 1}</span>
            )}
            <button
              type="button"
              className="sell-photo-remove"
              aria-label={`Remove shop photo ${index + 1}`}
              onClick={() => onChange(photos.filter((p) => p.assetId !== photo.assetId))}
            >
              <HiOutlineTrash aria-hidden="true" />
            </button>
          </figure>
        ))}

        {photos.length < MAX_PHOTOS ? (
          <button
            type="button"
            className="sell-photo-add"
            disabled={busy}
            aria-describedby={hintId}
            onClick={() => inputRef.current?.click()}
          >
            <HiOutlineCamera aria-hidden="true" />
            <span>{busy ? "Uploading…" : photos.length ? "Add another" : "Add a photo"}</span>
          </button>
        ) : null}
      </div>

      <input
        ref={inputRef}
        id={inputId}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        multiple
        className="sell-honeypot"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(event) => {
          void pick(event.target.files);
          event.target.value = "";
        }}
      />

      {error ? <p className="field-error">{error}</p> : null}
      {uploadError ? (
        <p className="field-error" role="alert">
          {uploadError}
        </p>
      ) : null}
    </div>
  );
}
