"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Crop, Loader2, Minus, Plus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Slider } from "@/components/ui/slider";
import {
  POSTER_ASPECT,
  POSTER_HEIGHT,
  POSTER_WIDTH,
  clampPosterOffset,
  posterCoverScale,
  posterCropRect,
  renderPosterCrop,
  type PosterOffset,
  type PosterSize,
} from "@/lib/sdui/poster";

export interface PosterSource {
  file: File;
  /** Object URL for `file`; revoked by the parent when it is replaced or unmounted. */
  url: string;
}

interface Props {
  open: boolean;
  source: PosterSource | null;
  /** The parent is uploading the previous crop — block a second apply. */
  busy: boolean;
  onCancel: () => void;
  onApply: (cropped: File) => void | Promise<void>;
  /**
   * Frame shape and encoded size. Defaults are the hero poster (7:2 → 1600×457). The Mart category
   * rail passes a square (1:1 → 512×512) so tile art is authored with exactly the same cropper.
   */
  aspect?: number;
  output?: { width: number; height: number };
  /** Sentence after "slide to zoom." in the dialog copy. */
  frameHint?: string;
}

const MIN_ZOOM = 1;
const MAX_ZOOM = 4;

/**
 * Fixed-frame poster cropper. The frame is locked to the hero's 7:2 ratio, so the admin cannot pick
 * an arbitrary shape — they only drag the picture to reposition it and slide/wheel to zoom it in or
 * out inside that frame. On apply the visible region is re-rendered to `POSTER_WIDTH×POSTER_HEIGHT`.
 */
export function PosterCropper({
  open,
  source,
  busy,
  onCancel,
  onApply,
  aspect = POSTER_ASPECT,
  output = { width: POSTER_WIDTH, height: POSTER_HEIGHT },
  frameHint = "The frame is locked to 7:2 — the exact shape the customer hero draws.",
}: Props) {
  const frameRef = useRef<HTMLDivElement | null>(null);
  const frameObserver = useRef<ResizeObserver | null>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const dragRef = useRef<{ id: number; startX: number; startY: number; origin: PosterOffset } | null>(
    null,
  );
  const lastFile = useRef<File | null>(null);

  const [frame, setFrame] = useState<PosterSize>({ width: 0, height: 0 });
  const [natural, setNatural] = useState<PosterSize>({ width: 0, height: 0 });
  const [zoom, setZoom] = useState(MIN_ZOOM);
  const [offset, setOffset] = useState<PosterOffset | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [applying, setApplying] = useState(false);

  // A different picture is a clean slate; reopening the same one keeps the last position.
  useEffect(() => {
    if (source?.file === lastFile.current) return;
    lastFile.current = source?.file ?? null;
    setZoom(MIN_ZOOM);
    setOffset(null);
    setNatural({ width: 0, height: 0 });
    setError(null);
  }, [source?.file]);

  // Measure the frame (it only exists while the dialog is open). Width drives height via 7:2.
  // A callback ref, not an effect on `open`: Radix mounts the dialog content a commit after `open`
  // flips, so an effect reads the ref too early and the frame would stay 0×0 (image hidden, drag
  // and zoom dead, Apply a silent no-op).
  const measureFrame = useCallback(() => {
    const el = frameRef.current;
    if (!el) return;
    const width = el.clientWidth;
    const height = el.clientHeight;
    if (!width || !height) return;
    setFrame((prev) => (prev.width === width && prev.height === height ? prev : { width, height }));
  }, []);

  const attachFrame = useCallback(
    (el: HTMLDivElement | null) => {
      frameObserver.current?.disconnect();
      frameObserver.current = null;
      frameRef.current = el;
      if (!el) return;
      measureFrame();
      const observer = new ResizeObserver(measureFrame);
      observer.observe(el);
      frameObserver.current = observer;
    },
    [measureFrame],
  );

  const cover = useMemo(() => posterCoverScale(frame, natural), [frame, natural]);
  const scale = cover * zoom;
  const display = useMemo<PosterSize>(
    () => ({ width: natural.width * scale, height: natural.height * scale }),
    [natural, scale],
  );

  const resolved = useMemo<PosterOffset>(() => {
    if (!display.width || !display.height) return { x: 0, y: 0 };
    if (offset) return clampPosterOffset(offset, frame, display);
    return {
      x: (frame.width - display.width) / 2,
      y: (frame.height - display.height) / 2,
    };
  }, [offset, frame, display]);

  const changeZoom = useCallback(
    (next: number) => {
      const bounded = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, next));
      if (!cover) {
        setZoom(bounded);
        return;
      }
      // Keep the frame centre over the same picture pixel while zooming.
      const current = cover * zoom;
      const centreX = (frame.width / 2 - resolved.x) / current;
      const centreY = (frame.height / 2 - resolved.y) / current;
      const nextScale = cover * bounded;
      const displayNext = { width: natural.width * nextScale, height: natural.height * nextScale };
      setZoom(bounded);
      setOffset(
        clampPosterOffset(
          {
            x: frame.width / 2 - centreX * nextScale,
            y: frame.height / 2 - centreY * nextScale,
          },
          frame,
          displayNext,
        ),
      );
    },
    [cover, zoom, resolved, frame, natural],
  );

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!display.width) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = {
      id: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      origin: resolved,
    };
  };

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.id !== event.pointerId) return;
    setOffset(
      clampPosterOffset(
        {
          x: drag.origin.x + (event.clientX - drag.startX),
          y: drag.origin.y + (event.clientY - drag.startY),
        },
        frame,
        display,
      ),
    );
  };

  const onPointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    if (dragRef.current?.id === event.pointerId) dragRef.current = null;
  };

  const onWheel = (event: React.WheelEvent<HTMLDivElement>) => {
    if (!display.width) return;
    event.preventDefault();
    changeZoom(zoom - event.deltaY * 0.0015);
  };

  const apply = async () => {
    const image = imgRef.current;
    if (!image || !natural.width || !frame.width || !source) {
      const message = "The crop is not ready — the picture has not finished loading. Try again.";
      console.error("[sdui] poster crop ignored", {
        hasImage: Boolean(image),
        naturalWidth: natural.width,
        frameWidth: frame.width,
        hasSource: Boolean(source),
      });
      setError(message);
      toast.error(message);
      return;
    }
    setApplying(true);
    setError(null);
    try {
      const cropped = await renderPosterCrop(
        image,
        posterCropRect(frame, resolved, scale),
        source.file,
        0.92,
        output,
      );
      await onApply(cropped);
    } catch (err) {
      const message = err instanceof Error ? err.message : "That crop could not be applied.";
      console.error("[sdui] poster crop failed", err);
      setError(message);
      toast.error(message);
    } finally {
      setApplying(false);
    }
  };

  const loading = open && Boolean(source) && !natural.width && !error;
  const working = applying || busy;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !working) onCancel();
      }}
    >
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>Position the poster</DialogTitle>
          <DialogDescription>
            Drag the picture to move it and slide to zoom. {frameHint}
          </DialogDescription>
        </DialogHeader>

        <div
          ref={attachFrame}
          role="img"
          aria-label="Poster crop preview. Drag to reposition."
          tabIndex={0}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          onWheel={onWheel}
          onKeyDown={(event) => {
            const step = event.shiftKey ? 24 : 8;
            if (event.key === "ArrowLeft") setOffset(clampPosterOffset({ x: resolved.x - step, y: resolved.y }, frame, display));
            else if (event.key === "ArrowRight") setOffset(clampPosterOffset({ x: resolved.x + step, y: resolved.y }, frame, display));
            else if (event.key === "ArrowUp") setOffset(clampPosterOffset({ x: resolved.x, y: resolved.y - step }, frame, display));
            else if (event.key === "ArrowDown") setOffset(clampPosterOffset({ x: resolved.x, y: resolved.y + step }, frame, display));
            else return;
            event.preventDefault();
          }}
          className="relative w-full cursor-move touch-none select-none overflow-hidden rounded-lg bg-muted outline-none focus-visible:ring-2 focus-visible:ring-ring"
          style={{ aspectRatio: `${aspect}` }}
        >
          {source ? (
            <img
              ref={imgRef}
              src={source.url}
              alt=""
              draggable={false}
              onLoad={(event) =>
                setNatural({
                  width: event.currentTarget.naturalWidth,
                  height: event.currentTarget.naturalHeight,
                })
              }
              onError={() => setError("That picture could not be opened. Try a JPG, PNG or WebP.")}
              className="pointer-events-none absolute max-w-none"
              style={{
                width: display.width || 0,
                height: display.height || 0,
                left: resolved.x,
                top: resolved.y,
                visibility: display.width ? "visible" : "hidden",
              }}
            />
          ) : null}
          {loading ? (
            <div className="absolute inset-0 grid place-items-center">
              <Loader2 className="size-6 animate-spin text-muted-foreground" />
            </div>
          ) : null}
          {error ? (
            <div className="absolute inset-0 grid place-items-center px-8 text-center text-[13px] text-warning">
              {error}
            </div>
          ) : null}
        </div>

        <div className="flex items-center gap-3">
          <Minus className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <Slider
            value={[zoom]}
            min={MIN_ZOOM}
            max={MAX_ZOOM}
            step={0.01}
            disabled={!natural.width}
            onValueChange={(value) => changeZoom(value[0] ?? MIN_ZOOM)}
            aria-label="Zoom"
          />
          <Plus className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <span className="num w-12 shrink-0 text-right text-[12px] text-muted-foreground">
            {zoom.toFixed(2).replace(/0+$/, "").replace(/\.$/, "")}×
          </span>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onCancel} disabled={working}>
            Cancel
          </Button>
          <Button onClick={() => void apply()} disabled={!natural.width || working}>
            {working ? <Loader2 className="size-4 animate-spin" /> : <Crop className="size-4" />}
            Use this crop
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
