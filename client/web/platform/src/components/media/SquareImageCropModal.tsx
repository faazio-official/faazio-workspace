"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Crop, Loader2, Move, ZoomIn } from "lucide-react";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import {
  IDENTITY_CROP,
  MAX_CROP_ZOOM,
  MIN_CROP_ZOOM,
  type SquareCrop,
  drawSquareCrop,
  loadImageFile,
  squareCropFile,
  squareCropRect,
  squareOutputSize,
} from "@/lib/media/imageCompression";

const PREVIEW_PX = 320;

export interface SquareImageCropModalProps {
  /** The picked file, or null when the modal is closed. */
  file: File | null;
  onCancel: () => void;
  onConfirm: (cropped: File, dimensions: { width: number; height: number }) => void;
}

/**
 * Locked 1:1 seller crop step. The frame has no aspect handles — every product and dish photo is a
 * square — and the canvas draws the exact transform `squareCropFile` saves, so the preview is
 * literally what shoppers get. Canvas + pointer events only: no cropper dependency.
 */
export function SquareImageCropModal({ file, onCancel, onConfirm }: SquareImageCropModalProps) {
  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const [crop, setCrop] = useState<SquareCrop>(IDENTITY_CROP);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const dragRef = useRef<{ x: number; y: number } | null>(null);

  const releaseRef = useRef<null | (() => void)>(null);
  const releaseImage = useCallback(() => {
    releaseRef.current?.();
    releaseRef.current = null;
  }, []);

  // Decode the picked file once per open; a new pick resets pan and zoom.
  useEffect(() => {
    setCrop(IDENTITY_CROP);
    setError("");
    setSaving(false);
    if (!file) {
      releaseImage();
      setImage(null);
      return;
    }
    let cancelled = false;
    loadImageFile(file)
      .then((loaded) => {
        if (cancelled) {
          loaded.release();
          return;
        }
        releaseImage();
        releaseRef.current = loaded.release;
        setImage(loaded.image);
      })
      .catch((loadError: unknown) => {
        if (cancelled) return;
        setImage(null);
        setError(loadError instanceof Error ? loadError.message : "Could not open that image.");
      });
    return () => {
      cancelled = true;
    };
  }, [file, releaseImage]);

  useEffect(() => releaseImage, [releaseImage]);

  // Redraw the live frame whenever the image or transform changes.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !image) return;
    const dpr = Math.min(3, Math.max(1, window.devicePixelRatio || 1));
    const px = Math.round(PREVIEW_PX * dpr);
    if (canvas.width !== px || canvas.height !== px) {
      canvas.width = px;
      canvas.height = px;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    drawSquareCrop(
      ctx,
      image,
      image.naturalWidth || image.width,
      image.naturalHeight || image.height,
      px,
      crop,
    );
  }, [image, crop]);

  const panBy = useCallback(
    (dx: number, dy: number) => {
      if (!image) return;
      const display = canvasRef.current?.clientWidth || PREVIEW_PX;
      const imageWidth = image.naturalWidth || image.width;
      const imageHeight = image.naturalHeight || image.height;
      const rect = squareCropRect(imageWidth, imageHeight, display, crop);
      const slackX = rect.width - display;
      const slackY = rect.height - display;
      setCrop((current) => ({
        ...current,
        offsetX:
          slackX > 0
            ? Math.min(1, Math.max(-1, current.offsetX + (dx * 2) / slackX))
            : current.offsetX,
        offsetY:
          slackY > 0
            ? Math.min(1, Math.max(-1, current.offsetY + (dy * 2) / slackY))
            : current.offsetY,
      }));
    },
    [crop, image],
  );

  async function save() {
    if (!file || !image || saving) return;
    setSaving(true);
    setError("");
    try {
      const cropped = await squareCropFile(file, crop);
      onConfirm(cropped.file, { width: cropped.width, height: cropped.height });
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Could not crop that image.");
      setSaving(false);
    }
  }

  const imageWidth = image ? image.naturalWidth || image.width : 0;
  const imageHeight = image ? image.naturalHeight || image.height : 0;
  const outputSize = image ? squareOutputSize(imageWidth, imageHeight, crop) : 0;

  return (
    <Dialog
      open={file !== null}
      onOpenChange={(open) => {
        if (!open && !saving) onCancel();
      }}
    >
      <DialogContent className="max-w-sm gap-3 p-4 sm:p-5">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <Crop className="h-4 w-4 text-brand" aria-hidden />
            Crop to a square
          </DialogTitle>
          <DialogDescription className="text-xs leading-relaxed">
            Drag to position &amp; zoom — shoppers see this exact 1:1 square frame on cards and detail
            pages.
          </DialogDescription>
        </DialogHeader>

        <div className="flex justify-center">
          <div className="relative aspect-square w-full max-w-[320px] overflow-hidden rounded-xl border border-border bg-muted">
            <canvas
              ref={canvasRef}
              role="img"
              aria-label="1:1 crop preview — drag to reposition the photo"
              className="h-full w-full cursor-grab touch-none select-none active:cursor-grabbing"
              onPointerDown={(event) => {
                if (!image) return;
                event.currentTarget.setPointerCapture(event.pointerId);
                dragRef.current = { x: event.clientX, y: event.clientY };
              }}
              onPointerMove={(event) => {
                const start = dragRef.current;
                if (!start) return;
                panBy(event.clientX - start.x, event.clientY - start.y);
                dragRef.current = { x: event.clientX, y: event.clientY };
              }}
              onPointerUp={(event) => {
                dragRef.current = null;
                if (event.currentTarget.hasPointerCapture(event.pointerId)) {
                  event.currentTarget.releasePointerCapture(event.pointerId);
                }
              }}
              onPointerCancel={() => {
                dragRef.current = null;
              }}
            />
            {/* Corner ticks: the locked frame, not a resizable one. */}
            {(["tl", "tr", "bl", "br"] as const).map((corner) => (
              <span
                key={corner}
                aria-hidden
                className={[
                  "pointer-events-none absolute h-5 w-5 border-brand/70",
                  corner === "tl" ? "left-0 top-0 border-l-2 border-t-2 rounded-tl" : "",
                  corner === "tr" ? "right-0 top-0 border-r-2 border-t-2 rounded-tr" : "",
                  corner === "bl" ? "bottom-0 left-0 border-b-2 border-l-2 rounded-bl" : "",
                  corner === "br" ? "bottom-0 right-0 border-b-2 border-r-2 rounded-br" : "",
                ].join(" ")}
              />
            ))}
            {!image && !error ? (
              <div className="absolute inset-0 flex items-center justify-center">
                <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
              </div>
            ) : null}
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-[11px] font-medium text-muted-foreground">
            <span className="flex items-center gap-1">
              <ZoomIn className="h-3 w-3" aria-hidden />
              Zoom
            </span>
            <span className="tabular-nums text-foreground">{crop.zoom.toFixed(2)}×</span>
          </div>
          <Slider
            aria-label="Zoom"
            min={MIN_CROP_ZOOM}
            max={MAX_CROP_ZOOM}
            step={0.01}
            value={[crop.zoom]}
            disabled={!image}
            onValueChange={([zoom]) =>
              setCrop((current) => ({ ...current, zoom: zoom ?? current.zoom }))
            }
            className="[&_[role=slider]]:h-5 [&_[role=slider]]:w-5"
          />
          <p className="flex items-center gap-1 text-[11px] text-muted-foreground">
            <Move className="h-3 w-3" aria-hidden />
            Drag the photo to frame the square. Saved at {outputSize || "—"}×{outputSize || "—"} px
            WebP.
          </p>
        </div>

        {error ? (
          <p role="alert" className="rounded-lg bg-destructive/10 px-2.5 py-2 text-xs text-destructive">
            {error}
          </p>
        ) : null}

        <DialogFooter className="gap-2 sm:gap-2">
          <Button type="button" variant="outline" onClick={onCancel} disabled={saving}>
            Cancel
          </Button>
          <Button type="button" onClick={() => void save()} disabled={!image || saving}>
            {saving ? (
              <>
                <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden />
                Cropping…
              </>
            ) : (
              "Crop & Save"
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
