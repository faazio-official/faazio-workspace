import { useRef, useState } from "react";
import { HiOutlineArrowUpTray, HiOutlineCheckCircle, HiOutlineTrash } from "react-icons/hi2";
import { GatewayError, uploadKycDocument, type UploadedDocument } from "@/lib/gateway-client";

const MAX_BYTES = 8 * 1024 * 1024;

export function DocumentField({
  id,
  label,
  hint,
  accept = "image/jpeg,image/png,image/webp",
  value,
  onChange,
}: {
  id: string;
  label: string;
  hint?: string;
  accept?: string;
  value: UploadedDocument | null;
  onChange: (next: UploadedDocument | null) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [uploadError, setUploadError] = useState("");
  const [name, setName] = useState("");

  async function pick(file: File | undefined) {
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      setUploadError("Use a JPG, PNG or WebP image of the document.");
      return;
    }
    if (file.size > MAX_BYTES) {
      setUploadError("The document must be 8 MB or smaller.");
      return;
    }
    setUploadError("");
    setBusy(true);
    try {
      const uploaded = await uploadKycDocument(file);
      onChange(uploaded);
      setName(file.name);
    } catch (err) {
      setUploadError(
        err instanceof GatewayError
          ? err.message
          : "The document could not be uploaded. Check your connection and try again.",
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
              <span>{name || "Uploaded securely"}</span>
            </span>
            <button
              type="button"
              className="sell-upload-remove"
              aria-label={`Remove ${label.toLowerCase()}`}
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
            {busy ? "Uploading…" : "Choose document"}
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
      {uploadError ? (
        <p className="field-error" role="alert">
          {uploadError}
        </p>
      ) : null}
    </div>
  );
}
