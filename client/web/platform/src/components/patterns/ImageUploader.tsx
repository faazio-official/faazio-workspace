"use client";
import { useEffect, useRef, useState } from "react";
import { ImagePlus, Loader2, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ComponentHelp } from "@/components/patterns/ComponentHelp";
import { SquareImageCropModal } from "@/components/media/SquareImageCropModal";
import { resolveImage, uploadProductImage } from "@/lib/media/productImages";
import { assertUploadableImage } from "@/lib/media/imageCompression";
import { isNativeApp, requestNativePermission } from "@/lib/appContext";
import { cn } from "@/lib/utils";

/**
 * Product cover photo: one image per listing, used as the item's cover in the
 * customer app. Every pick goes through the locked 1:1 crop step, which saves a
 * ≤1024px WebP; the gateway stores it in R2 and the value kept is an `r2:<key>`
 * reference (a data URL when no gateway is configured, so local dev works).
 */
export function ImageUploader({
  image,
  onChange,
  label = "Product photo",
  hint = "Cropped to 1:1 square and compressed to WebP automatically for fast mobile loading.",
}: {
  image: string | null;
  onChange: (next: string | null) => void;
  label?: string;
  hint?: string;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [pendingFile, setPendingFile] = useState<File | null>(null);

  function ingest(files: FileList | null) {
    const file = files?.[0];
    if (!file) return;
    try {
      assertUploadableImage(file);
      setPendingFile(file);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "That image could not be added.");
    }
  }

  async function store(cropped: File, dimensions: { width: number; height: number }) {
    setPendingFile(null);
    setBusy(true);
    try {
      onChange(await uploadProductImage(cropped, "PRODUCT", dimensions));
      toast.success("Photo added");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "That image could not be added.");
    } finally {
      setBusy(false);
    }
  }

  // Inside the native seller shell ask for camera + media once, before the first tap: the WebView
  // only offers "Camera" in its chooser while CAMERA is granted, and awaiting the bridge inside the
  // tap would burn Chromium's user activation and the picker would never open.
  useEffect(() => {
    if (!isNativeApp()) return;
    requestNativePermission("media").catch(() => undefined);
  }, []);

  function pick() {
    inputRef.current?.click();
  }

  return (
    <div className="space-y-2">
      <div>
        <div className="flex items-center gap-1.5">
          <p className="text-[13px] font-medium">{label}</p>
          <ComponentHelp helpKey="pattern:image-uploader" label="About uploading a photo" />
        </div>
        <p className="text-[12px] text-muted-foreground">{hint}</p>
      </div>

      <div className="flex flex-wrap gap-2">
        {image ? (
          <div className="group relative size-24 overflow-hidden rounded-lg border border-border bg-muted">
            <img src={resolveImage(image) ?? image} alt="Product cover photo" className="size-full object-cover" />
            <div className="absolute inset-x-1 bottom-1 flex justify-end opacity-0 transition-opacity group-hover:opacity-100">
              <button
                type="button"
                title="Remove photo"
                aria-label="Remove photo"
                className="rounded bg-card/95 p-1 text-destructive shadow-sm"
                onClick={() => onChange(null)}
              >
                <Trash2 className="size-3.5" />
              </button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => void pick()}
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              ingest(e.dataTransfer.files);
            }}
            className={cn(
              "flex size-24 flex-col items-center justify-center gap-1 rounded-lg border border-dashed text-[11px] transition-colors",
              dragging
                ? "border-primary bg-primary/5 text-primary"
                : "border-border text-muted-foreground hover:border-primary hover:text-primary",
            )}
          >
            {busy ? (
              <Loader2 className="size-5 animate-spin" />
            ) : (
              <>
                <ImagePlus className="size-5" />
                Upload
              </>
            )}
          </button>
        )}
      </div>

      <SquareImageCropModal
        file={pendingFile}
        onCancel={() => setPendingFile(null)}
        onConfirm={(cropped, dimensions) => void store(cropped, dimensions)}
      />

      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          ingest(e.target.files);
          e.target.value = "";
        }}
      />

      <div className="flex items-center gap-3">
        <Button type="button" size="sm" variant="outline" onClick={() => void pick()} disabled={busy}>
          {image ? "Replace photo" : "Choose a photo"}
        </Button>
      </div>
    </div>
  );
}
