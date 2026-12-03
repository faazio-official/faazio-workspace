"use client";
import { useRef, useState } from "react";
import { ImagePlus, Loader2, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ComponentHelp } from "@/components/patterns/ComponentHelp";
import { resolveImage, uploadProductImage } from "@/lib/media/productImages";
import { isNativeApp, requestNativePermission } from "@/lib/appContext";
import { cn } from "@/lib/utils";

/**
 * Product cover photo: one image per listing, used as the item's cover in the
 * customer app. With Supabase configured the value stored is a Storage object
 * key; otherwise a compressed data URL keeps local development working.
 */
export function ImageUploader({
  image,
  onChange,
  label = "Product photo",
  hint = "One photo per listing. It is the cover image shoppers see on cards, search and the product page. JPG, PNG or WebP up to 8 MB.",
}: {
  image: string | null;
  onChange: (next: string | null) => void;
  label?: string;
  hint?: string;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);

  async function ingest(files: FileList | null) {
    const file = files?.[0];
    if (!file) return;
    setBusy(true);
    try {
      onChange(await uploadProductImage(file));
      toast.success("Photo added");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "That image could not be added.");
    } finally {
      setBusy(false);
    }
  }

  async function pick() {
    // Inside the native seller shell the WebView file chooser needs the OS storage
    // grant on legacy Android; the bridge asks natively and resolves on every platform.
    if (isNativeApp()) await requestNativePermission("storage");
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
              void ingest(e.dataTransfer.files);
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

      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          void ingest(e.target.files);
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
