import { useRef, useState } from "react";
import { HiOutlineArrowUpTray, HiOutlineCheckCircle, HiOutlineTrash } from "react-icons/hi2";
import { GatewayError, uploadSellerDocument, type UploadedDocument } from "@/lib/gateway-client";

/**
 * One private KYC document (passbook page, licence copy).
 *
 * The file is uploaded the moment it is picked — `POST /media/upload-url` → PUT to the presigned R2
 * URL → `POST /media/confirm` — and the form only ever carries the resulting key, exactly like the
 * mobile flow. A failed upload keeps the previous document and reports the real reason.
 */
export function DocumentField({
  id,
  label,
  hint,
  accept = "image/jpeg,image/png,image/webp,application/pdf",
  value,
  onChange,
  getToken,
  ownerId,
  error,
}: {
  id: string;
  label: string;
  hint?: string;
  accept?: string;
  value: UploadedDocument | null;
  onChange: (next: UploadedDocument | null) => void;
  /** Fresh ID token at the moment of upload (they expire after an hour). */
  getToken: () => Promise<string>;
  ownerId: string;
  error?: string | undefined;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [uploadError, setUploadError] = useState("");
  const [name, setName] = useState("");

  async function pick(file: File | undefined) {
    if (!file) return;
    setUploadError("");
    setBusy(true);
    try {
      const uploaded = await uploadSellerDocument(await getToken(), file, ownerId);
      onChange(uploaded);
      setName(file.name);
    } catch (err) {
      setUploadError(
        err instanceof GatewayError
          ? err.message
          : "That file could not be uploaded. Check your connection and try again.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <div className="sell-upload">
        {value ? (
          <>
            <span className="sell-upload-state">
              <HiOutlineCheckCircle aria-hidden="true" />
              <span>{name || "Uploaded"}</span>
            </span>
            <button
              type="button"
              className="sell-upload-remove"
              aria-label={`Remove the ${label.toLowerCase()}`}
              onClick={() => {
                onChange(null);
                setName("");
              }}
            >
              <HiOutlineTrash aria-hidden="true" />
            </button>
          </>
        ) : (
          <button
            type="button"
            className="btn btn-outline sell-upload-button"
            disabled={busy}
            onClick={() => inputRef.current?.click()}
          >
            <HiOutlineArrowUpTray aria-hidden="true" />
            {busy ? "Uploading…" : "Choose a file"}
          </button>
        )}
        <input
          ref={inputRef}
          id={id}
          type="file"
          accept={accept}
          tabIndex={-1}
          className="sell-honeypot"
          aria-hidden="true"
          onChange={(event) => {
            void pick(event.target.files?.[0]);
            event.target.value = "";
          }}
        />
      </div>
      {hint ? <p className="field-hint">{hint}</p> : null}
      {error ? <p className="field-error">{error}</p> : null}
      {uploadError ? (
        <p className="field-error" role="alert">
          {uploadError}
        </p>
      ) : null}
    </div>
  );
}
