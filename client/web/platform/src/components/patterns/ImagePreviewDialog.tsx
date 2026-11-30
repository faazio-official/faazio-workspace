"use client";
import { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, ExternalLink, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";

/** One previewable file: a resolved URL plus the caption shown above it. */
export interface PreviewItem {
  url: string;
  label: string;
}

const isPdf = (url: string) => /\.pdf($|\?)/i.test(url);

/**
 * In-page viewer for seller documents and shop photos: images open in a dialog instead of a new tab,
 * with the whole frame visible (contain, never cropped), previous/next when several are passed, and a
 * PDF fallback (embed plus a direct link) for licence scans uploaded as PDF. `onLoad` lets the caller
 * resolve a private URL lazily when the dialog opens.
 */
export function ImagePreviewDialog({
  open,
  onOpenChange,
  items,
  index = 0,
  loading = false,
  title = "Preview",
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  items: PreviewItem[];
  index?: number;
  loading?: boolean;
  title?: string;
}) {
  const [at, setAt] = useState(index);
  useEffect(() => {
    if (open) setAt(Math.min(index, Math.max(items.length - 1, 0)));
  }, [open, index, items.length]);

  const item = items[at];
  const many = items.length > 1;
  const go = (delta: number) => setAt((n) => (n + delta + items.length) % items.length);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-h-[92dvh] w-[min(96vw,64rem)] max-w-none gap-3 overflow-hidden p-4"
        onKeyDown={(e) => {
          if (!many) return;
          if (e.key === "ArrowRight") go(1);
          if (e.key === "ArrowLeft") go(-1);
        }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2 pr-8">
          <div className="min-w-0">
            <DialogTitle className="truncate text-[14px]">{item?.label || title}</DialogTitle>
            <DialogDescription className="text-[12px]">
              {many ? `${at + 1} of ${items.length}` : "Press Esc to close"}
            </DialogDescription>
          </div>
          <div className="flex items-center gap-1.5">
            {many ? (
              <>
                <Button size="sm" variant="outline" onClick={() => go(-1)} aria-label="Previous file">
                  <ChevronLeft className="size-4" aria-hidden />
                </Button>
                <Button size="sm" variant="outline" onClick={() => go(1)} aria-label="Next file">
                  <ChevronRight className="size-4" aria-hidden />
                </Button>
              </>
            ) : null}
            {item ? (
              <Button size="sm" variant="outline" asChild>
                <a href={item.url} target="_blank" rel="noopener noreferrer">
                  Open in tab
                  <ExternalLink className="size-3.5" aria-hidden />
                </a>
              </Button>
            ) : null}
          </div>
        </div>

        <div className="flex min-h-0 items-center justify-center overflow-auto rounded-lg border border-border bg-muted/40">
          {loading ? (
            <span className="flex items-center gap-2 p-12 text-[13px] text-muted-foreground">
              <Loader2 className="size-4 animate-spin" aria-hidden /> Loading preview
            </span>
          ) : !item ? (
            <p className="p-12 text-[13px] text-muted-foreground">No file to preview</p>
          ) : isPdf(item.url) ? (
            <iframe
              src={item.url}
              title={item.label}
              className="h-[78dvh] w-full bg-background"
            />
          ) : (
            <img
              src={item.url}
              alt={item.label}
              className="max-h-[78dvh] w-auto max-w-full object-contain"
            />
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
