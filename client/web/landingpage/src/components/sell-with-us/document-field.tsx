import { useRef, useState } from "react";
import { HiOutlineArrowUpTray, HiOutlineCheckCircle, HiOutlineTrash } from "react-icons/hi2";
import { GatewayError, uploadKycDocument, type UploadedDocument } from "@/lib/gateway-client";

const MAX_BYTES = 8 * 1024 * 1024;

/** Upload lifecycle of one document field, so the form can block submit while a file is in flight. */
export type UploadState = "idle" | "busy" | "error";

export function DocumentField({
  id,
  label,
  hint,
  accept = "image/jpeg,image/png,image/webp",
  value,
  onChange,
  onStateChange,
}: {
  id: string;
  label: string;
  hint?: string;
  accept?: string;
  value: UploadedDocument | null;
  onChange: (next: UploadedDocument | null) => void;
  onStateChange?: (state: UploadState) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [uploadState, setUploadState] = useState<UploadState>("idle");
  const [uploadError, setUploadError] = useState("");
  const [name, setName] = useState("");
  const busy = uploadState === "busy";

  function track(next: UploadState) {
    setUploadState(next);
    onStateChange?.(next);
  }

  async function pick(file: File | undefined) {
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      setUploadError("Use a JPG, PNG or WebP image of the document.");
      track("error");
      return;
    }
    if (file.size > MAX_BYTES) {
      setUploadError("The document must be 8 MB or smaller.");
      track("error");
      return;
    }
    setUploadError("");
    track("busy");
    try {
      const uploaded = await uploadKycDocument(file);
      onChange(uploaded);
      setName(file.name);
      track("idle");
    } catch (err) {
      setUploadError(
        err instanceof GatewayError
          ? err.message
          : "The document could not be uploaded. Check your connection and try again.",
      );
      track("error");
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
                setUploadError("");
                track("idle");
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
