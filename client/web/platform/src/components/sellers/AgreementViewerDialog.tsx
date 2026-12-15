"use client";
// Scrollable legal agreement viewer for "Set up your shop" (0232). The seller must reach the end of
// the document before the agreement checkbox unlocks — the same clickwrap idea the app has always
// had, now enforced on the screen that records the signature. It renders as a bottom sheet on a
// phone viewport and a centred modal on desktop.
import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowDown, Check, X } from "lucide-react";
import { cn } from "@/lib/utils";
import type { LegalDocument } from "@/data/types";

/** Distance (px) from the bottom that counts as "reached the end". */
const BOTTOM_TOLERANCE = 16;

export function AgreementViewerDialog({
  document,
  agreed,
  onAgreedChange,
  onClose,
}: {
  document: LegalDocument | null;
  agreed: boolean;
  onAgreedChange: (next: boolean) => void;
  onClose: () => void;
}) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [reachedBottom, setReachedBottom] = useState(false);

  // Each document (and each new version of one) starts unscrolled with the checkbox locked again.
  useEffect(() => {
    if (!document) return;
    setReachedBottom(false);
    const el = scrollRef.current;
    if (el) el.scrollTop = 0;
  }, [document?.slug, document?.version, document]);

  const checkBottom = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (el.scrollTop + el.clientHeight >= el.scrollHeight - BOTTOM_TOLERANCE) {
      setReachedBottom(true);
    }
  }, []);

  useEffect(() => {
    if (!document) return;
    // A short document may already fit without scrolling: measure once it is painted.
    const id = window.setTimeout(checkBottom, 0);
    return () => window.clearTimeout(id);
  }, [document, checkBottom]);

  if (!document) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-foreground/50 sm:items-center">
      <button
        type="button"
        aria-label="Close agreement"
        className="absolute inset-0 h-full w-full cursor-default"
        onClick={onClose}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={document.title}
        className="relative flex max-h-[88vh] w-full flex-col rounded-t-2xl border border-border bg-card shadow-xl sm:max-w-2xl sm:rounded-2xl"
      >
        <div className="flex items-start justify-between gap-3 border-b border-border px-4 py-3">
          <div className="min-w-0">
            <p className="truncate text-sm font-bold">{document.title}</p>
            <p className="text-[11px] text-muted-foreground">
              Version v{document.version}
              {document.updatedAt
                ? ` · updated ${new Date(document.updatedAt).toLocaleDateString("en-IN")}`
                : ""}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="rounded-lg p-1.5 text-muted-foreground hover:bg-muted"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="relative">
          <div
            ref={scrollRef}
            onScroll={checkBottom}
            tabIndex={0}
            className="max-h-[60vh] overflow-y-auto px-4 py-3 text-[13px] leading-6 text-foreground"
          >
            {document.summary ? (
              <p className="mb-3 text-xs italic text-muted-foreground">{document.summary}</p>
            ) : null}
            <div className="whitespace-pre-wrap break-words">{document.bodyMd}</div>
          </div>
          {!reachedBottom ? (
            <button
              type="button"
              onClick={() => {
                const el = scrollRef.current;
                if (!el) return;
                el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
                // The smooth scroll lands on the bottom; mark it reached so the checkbox unlocks
                // even when the browser does not deliver the final scroll event.
                window.setTimeout(() => setReachedBottom(true), 400);
              }}
              className="absolute bottom-3 right-4 inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-3 py-1.5 text-[11px] font-semibold shadow-md"
            >
              Scroll to bottom <ArrowDown className="h-3.5 w-3.5" />
            </button>
          ) : null}
        </div>

        <div className="border-t border-border px-4 py-3">
          <label
            className={cn(
              "flex items-start gap-2.5 text-[13px]",
              reachedBottom ? "cursor-pointer" : "cursor-not-allowed text-muted-foreground",
            )}
          >
            <button
              type="button"
              role="checkbox"
              aria-checked={agreed}
              aria-label={`I have read and agree to ${document.title}`}
              disabled={!reachedBottom}
              onClick={() => onAgreedChange(!agreed)}
              className={cn(
                "mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded border",
                agreed ? "border-success bg-success text-background" : "border-border",
                !reachedBottom && "opacity-50",
              )}
            >
              {agreed ? <Check className="h-3.5 w-3.5" /> : null}
            </button>
            <span>
              I have read and agree to <strong>{document.title}</strong>
              {!reachedBottom ? (
                <span className="block text-[11px] text-muted-foreground">
                  Scroll to the bottom to enable agreement checkbox
                </span>
              ) : null}
            </span>
          </label>
          <div className="mt-3 flex gap-2">
            <button
              type="button"
              onClick={onClose}
              className="min-h-11 flex-1 rounded-xl border border-border bg-card px-4 text-sm font-semibold"
            >
              Close
            </button>
            <button
              type="button"
              disabled={!agreed}
              onClick={onClose}
              className="min-h-11 flex-1 rounded-xl bg-foreground px-4 text-sm font-semibold text-background disabled:opacity-40"
            >
              Done
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
