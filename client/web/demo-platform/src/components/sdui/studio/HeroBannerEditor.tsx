"use client";

// Hero banner editor for the SDUI Studio. One surface = one 7:2 poster on the widget plane
// (`HERO_PROMO_BANNER`), the only hero source for Home, Mart, Food and Pharma. Uploads go through the
// existing cropper + `/admin/sdui/media`; publishing writes the surface's canonical `hero_<vertical>`
// widget alongside the stored sections and header theme.

import { useCallback, useEffect, useRef, useState } from "react";
import Image from "next/image";
import { ImagePlus, Loader2, Trash2 } from "lucide-react";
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
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PosterCropper, type PosterSource } from "@/components/sdui/PosterCropper";
import { uploadSduiPoster } from "@/lib/api/sduiLayouts";
import { resolveImage } from "@/lib/media/productImages";
import { heroIssues, type HeroDraft, type HeroSurface } from "@/lib/sdui/hero";
import type { SduiWidget } from "@/lib/sdui/layoutSchema";

const POSTER_IMAGE_TYPES = /^image\/(webp|jpeg|png)$/i;

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  surface: HeroSurface;
  draft: HeroDraft;
  liveWidget: SduiWidget | null;
  saving: boolean;
  dirty: boolean;
  onChange: (patch: Partial<HeroDraft>) => void;
  onPublish: () => void;
  onClear: () => void;
}

export function HeroBannerEditor({
  open,
  onOpenChange,
  surface,
  draft,
  liveWidget,
  saving,
  dirty,
  onChange,
  onPublish,
  onClear,
}: Props) {
  const [source, setSource] = useState<PosterSource | null>(null);
  const [cropOpen, setCropOpen] = useState(false);
  const [uploading, setUploading] = useState(false);
  const sourceRef = useRef<PosterSource | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const dropSource = useCallback(() => {
    const previous = sourceRef.current;
    if (previous) URL.revokeObjectURL(previous.url);
    sourceRef.current = null;
    setSource(null);
    setCropOpen(false);
  }, []);

  useEffect(() => dropSource, [dropSource]);

  const pickFile = useCallback(
    (file: File | undefined) => {
      if (!file) return;
      if (!POSTER_IMAGE_TYPES.test(file.type)) {
        const message = `Poster must be a WebP, JPEG or PNG image — ${file.name} is ${file.type || "of unknown type"}.`;
        console.error("[sdui] hero poster rejected", { name: file.name, type: file.type, size: file.size });
        toast.error(message);
        return;
      }
      dropSource();
      const next: PosterSource = { file, url: URL.createObjectURL(file) };
      sourceRef.current = next;
      setSource(next);
      setCropOpen(true);
    },
    [dropSource],
  );

  const applyCrop = useCallback(
    async (cropped: File) => {
      setUploading(true);
      try {
        const url = await uploadSduiPoster(cropped);
        onChange({ imageUrl: url });
        setCropOpen(false);
        toast.success("Poster cropped and uploaded to the CDN");
      } catch (error) {
        const message = error instanceof Error ? error.message : "Poster upload failed";
        console.error("[sdui] hero poster upload failed", error);
        toast.error(message);
      } finally {
        setUploading(false);
      }
    },
    [onChange],
  );

  const issues = heroIssues(draft);
  const preview = resolveImage(draft.imageUrl);
  const livePoster = resolveImage(liveWidget?.media?.url);

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-h-[92dvh] max-w-2xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{surface.label} hero banner</DialogTitle>
            <DialogDescription>
              One 7:2 poster for {surface.label}. {surface.where}
            </DialogDescription>
          </DialogHeader>

          <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_220px]">
            <div className="space-y-4">
              <div className="space-y-2">
                <Label>Poster</Label>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={uploading || saving}
                    onClick={() => fileRef.current?.click()}
                  >
                    {uploading ? (
                      <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    ) : (
                      <ImagePlus className="mr-2 h-4 w-4" />
                    )}
                    Upload poster
                  </Button>
                  {source ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={uploading || saving}
                      onClick={() => setCropOpen(true)}
                    >
                      Adjust crop
                    </Button>
                  ) : null}
                  <span className="text-xs text-muted-foreground">or paste an https URL</span>
                </div>
                <input
                  ref={fileRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="hidden"
                  onChange={(event) => {
                    pickFile(event.target.files?.[0]);
                    event.target.value = "";
                  }}
                />
                <Input
                  value={draft.imageUrl}
                  onChange={(event) => onChange({ imageUrl: event.target.value })}
                  placeholder="https://img.faazio.com/hero.webp"
                  aria-label="Poster URL"
                />
              </div>

              <div className="space-y-2">
                <Label htmlFor="hero-route">Tap route (optional)</Label>
                <Input
                  id="hero-route"
                  value={draft.route}
                  onChange={(event) => onChange({ route: event.target.value })}
                  placeholder="faazio://product/fm-m1"
                  className="font-mono text-xs"
                />
                <p className="text-xs text-muted-foreground">
                  A deep link a tap opens (product, store, venue or offer code); leave blank for a
                  non-tappable poster.
                </p>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label htmlFor="hero-starts">Starts (optional)</Label>
                  <Input
                    id="hero-starts"
                    type="date"
                    value={draft.startsAt}
                    onChange={(event) => onChange({ startsAt: event.target.value })}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="hero-ends">Ends (optional)</Label>
                  <Input
                    id="hero-ends"
                    type="date"
                    value={draft.endsAt}
                    onChange={(event) => onChange({ endsAt: event.target.value })}
                  />
                </div>
              </div>
              <p className="text-xs text-muted-foreground">
                Leave both dates blank to run until replaced. Set both for a scheduled poster.
              </p>

              {issues.length > 0 ? (
                <ul
                  className="space-y-1 rounded-md bg-warning-soft px-3 py-2 text-xs text-warning"
                  aria-live="polite"
                >
                  {issues.map((issue) => (
                    <li key={issue}>{issue}</li>
                  ))}
                </ul>
              ) : null}
            </div>

            <div className="space-y-3">
              <div>
                <p className="mb-1 text-xs font-medium text-muted-foreground">Preview (7:2)</p>
                <div className="relative aspect-[7/2] w-full overflow-hidden rounded-lg border bg-muted">
                  {preview ? (
                    <Image
                      src={preview}
                      alt="Hero preview"
                      width={1600}
                      height={457}
                      unoptimized
                      className="h-full w-full object-cover"
                    />
                  ) : source ? (
                    // The picked picture is a local blob URL; next/image cannot optimise it.
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={source.url} alt="" className="h-full w-full object-cover opacity-70" />
                  ) : null}
                </div>
              </div>
              <div>
                <p className="mb-1 text-xs font-medium text-muted-foreground">Live now</p>
                {liveWidget ? (
                  <div className="space-y-1.5">
                    <div className="relative aspect-[7/2] w-full overflow-hidden rounded-lg border bg-muted">
                      {livePoster ? (
                        <Image
                          src={livePoster}
                          alt="Live hero"
                          width={1600}
                          height={457}
                          unoptimized
                          className="h-full w-full object-cover"
                        />
                      ) : null}
                    </div>
                    <p className="text-[11px] text-muted-foreground">
                      Widget {liveWidget.widget_id}
                    </p>
                  </div>
                ) : (
                  <p className="rounded-md border border-dashed p-2 text-xs text-muted-foreground">
                    No hero published for this surface.
                  </p>
                )}
              </div>
            </div>
          </div>

          <DialogFooter className="gap-2 sm:gap-0">
            {liveWidget ? (
              <Button
                type="button"
                variant="outline"
                disabled={saving || uploading}
                onClick={onClear}
              >
                <Trash2 className="mr-2 h-4 w-4" />
                Clear hero
              </Button>
            ) : null}
            <Button
              type="button"
              disabled={saving || uploading || issues.length > 0 || !dirty}
              onClick={onPublish}
            >
              {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
              {liveWidget ? "Update hero" : "Publish hero"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <PosterCropper
        open={cropOpen && Boolean(source)}
        source={source}
        busy={uploading}
        onCancel={() => setCropOpen(false)}
        onApply={applyCrop}
      />
    </>
  );
}
