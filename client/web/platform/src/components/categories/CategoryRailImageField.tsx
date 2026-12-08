"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { ImagePlus, Loader2, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { PosterCropper, type PosterSource } from "@/components/sdui/PosterCropper";
import { uploadSduiPoster } from "@/lib/api/sduiLayouts";

/** Square tile art: 1:1 frame, 512×512 WebP — the size the app draws in its category rail. */
const TILE_EDGE = 512;

/**
 * Category rail tile art field. The superadmin picks a picture, positions it in the same cropper the
 * banner hero uses (locked to the square the rail draws), and the crop uploads to R2 through the
 * gateway. Empty is a valid state: the app then draws the category icon.
 */
export function CategoryRailImageField({
  value,
  onChange,
  onBusyChange,
}: {
  value: string;
  onChange: (url: string) => void;
  /** Lets the parent disable Save while the crop is uploading. */
  onBusyChange?: (busy: boolean) => void;
}) {
  const [source, setSource] = useState<PosterSource | null>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const revoke = useCallback(() => {
    setSource((current) => {
      if (current) URL.revokeObjectURL(current.url);
      return null;
    });
  }, []);

  useEffect(() => revoke, [revoke]);

  function pick(file: File | undefined) {
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      setError("Pick an image file.");
      return;
    }
    setError(null);
    revoke();
    setSource({ file, url: URL.createObjectURL(file) });
  }

  async function applyCrop(cropped: File) {
    setUploading(true);
    onBusyChange?.(true);
    try {
      // Category art lives under categories/image/ — never the shared hero-poster prefix.
        const url = await uploadSduiPoster(cropped, "categories");
      onChange(url);
      revoke();
    } catch (err) {
      setError(err instanceof Error ? err.message : "That image could not be uploaded.");
    } finally {
      setUploading(false);
      onBusyChange?.(false);
    }
  }

  return (
    <div className="space-y-2 rounded-lg border border-border p-3">
      <div className="flex items-start justify-between gap-3">
        <div>
          <Label>Rail image</Label>
          <p className="text-[11px] text-muted-foreground">
            Square 1:1 tile (512×512) for the home category rail. Leave empty to show the icon.
          </p>
        </div>
        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={uploading}
            onClick={() => fileRef.current?.click()}
          >
            {uploading ? (
              <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
            ) : (
              <ImagePlus className="mr-1.5 h-4 w-4" />
            )}
            {value ? "Replace" : "Upload"}
          </Button>
          {value ? (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="Remove rail image"
              disabled={uploading}
              onClick={() => onChange("")}
            >
              <Trash2 className="h-4 w-4" />
            </Button>
          ) : null}
        </div>
      </div>

      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          pick(e.target.files?.[0]);
          e.target.value = "";
        }}
      />

      {value ? (
        <div className="flex items-center gap-3">
          {/* The tile is drawn at the rail's aspect so the admin sees the cropping the app shows. */}
          <img
            src={value}
            alt="Rail tile preview"
            className="h-16 w-16 rounded-lg border border-border object-cover"
          />
          <span className="truncate text-[11px] text-muted-foreground">{value}</span>
        </div>
      ) : (
        <p className="text-[11px] text-muted-foreground">
          No rail image — the app shows this category&apos;s icon.
        </p>
      )}

      {error ? <p className="text-[11px] text-destructive">{error}</p> : null}

      <PosterCropper
        open={source !== null}
        source={source}
        busy={uploading}
        aspect={1}
        output={{ width: TILE_EDGE, height: TILE_EDGE }}
        frameHint="The frame is locked to 1:1 — the exact tile shape the home category rail draws."
        onCancel={revoke}
        onApply={applyCrop}
      />
    </div>
  );
}
