"use client";
// Seller console UI primitives, ported from the seller app vite reference (../seller app vite
// reference/src/components/app/kit.tsx). Only consumer is @/components/sellers + app/seller/*.
// Money note: the portal stores integer paisa everywhere; `inr()` here mirrors the reference and
// takes RUPEE float — pages convert paisa with `paisa / 100` or use formatINR() instead.
import { useRouter } from "next/navigation";
import { ArrowLeft, Languages, Package, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type FocusEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/utils";
import { useVisibleViewport } from "./useVisibleViewport";
import { hasLatinLetters, transliterateTa } from "@/lib/transliterateTa";
import type { TamilWord } from "@/lib/transliterateLive";
import { sectorChip, sectorLabel } from "@/lib/sector";
import { useSellerT } from "@/lib/i18n/seller";
import type { Sector } from "@/data/types";

export function Toggle({
  checked,
  onChange,
  label,
  disabled = false,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label?: string;
  /** A locked switch stays visible but refuses the click (e.g. going live before approval). */
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      aria-disabled={disabled || undefined}
      disabled={disabled}
      onClick={(e) => {
        e.stopPropagation();
        onChange(!checked);
      }}
      className={cn(
        "group relative inline-flex h-11 w-12 shrink-0 items-center justify-center",
        disabled && "cursor-not-allowed opacity-50",
      )}
    >
      <span
        className={cn(
          "relative block h-6 w-10 rounded-full transition-colors",
          checked ? "bg-success" : "bg-border",
        )}
      >
        <span
          className={cn(
            "absolute left-0.5 top-0.5 h-5 w-5 rounded-full bg-card transition-transform duration-[var(--motion-press)] ease-entrance group-active:scale-110",
            checked ? "translate-x-[18px]" : "translate-x-0",
          )}
        />
      </span>
    </button>
  );
}

export function Sheet({
  open,
  onClose,
  title,
  children,
  footer,
  side = false,
}: {
  open: boolean;
  onClose: () => void;
  title?: string;
  children: ReactNode;
  footer?: ReactNode;
  /**
   * Desk layout: on ≥ md the sheet becomes a right-hand slide-over (the board behind stays
   * visible) while phones keep the bottom sheet. Default false keeps every existing sheet as it is.
   */
  side?: boolean | undefined;
}) {
  // Portalled out of the page: a seller sheet is often opened from a sticky header (`z-30`), and a
  // `position: sticky` + `z-index` header is a stacking context — anything inside it paints below
  // the floating bottom nav (`z-40`) no matter its own `z-50`. The portal is what keeps the whole
  // sheet, footer included, above the nav and stops the nav being tapped behind the scrim.
  const box = useVisibleViewport(open);
  const panelRef = useRef<HTMLDivElement>(null);
  const restoreFocus = useRef<HTMLElement | null>(null);
  // Pages pass an inline `onClose`, so it is read through a ref: the effect below must not re-run on
  // every parent render, or its cleanup would keep handing focus back to the opener mid-typing.
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    if (!open || typeof document === "undefined") return;
    const active = document.activeElement;
    restoreFocus.current = active instanceof HTMLElement ? active : null;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // Only the topmost sheet answers Escape, so a picker opened from inside another sheet does
      // not close the form behind it at the same time.
      const dialogs = document.querySelectorAll('[role="dialog"]');
      if (dialogs[dialogs.length - 1] !== panelRef.current) return;
      closeRef.current();
    };
    // Body scroll locks while the sheet is open so the page behind cannot move under it.
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
      restoreFocus.current?.focus();
    };
  }, [open]);

  // A field the keyboard would cover is scrolled to the middle of the sheet's own scroller once
  // the keyboard's resize has landed. This is the only thing that helps a pan-only WebView, which
  // reports no smaller viewport at all.
  const keepFieldVisible = (event: FocusEvent<HTMLDivElement>) => {
    const field = event.target;
    if (!(field instanceof HTMLElement)) return;
    if (!field.matches("input, select, textarea, [contenteditable='true']")) return;
    window.setTimeout(() => field.scrollIntoView({ block: "center", inline: "nearest" }), 250);
  };

  if (!open) return null;
  if (typeof document === "undefined") return null;

  return createPortal(
    <div
      ref={panelRef}
      role="dialog"
      aria-modal="true"
      aria-label={title ?? "Options"}
      className={cn(
        "fixed inset-x-0 z-50 flex justify-center md:left-60",
        side && "md:justify-end",
      )}
      // The visible box, not the window: with the keyboard up the sheet still ends above it.
      style={{ top: box ? box.top : 0, height: box ? box.height : "100%" }}
    >
      <button
        type="button"
        aria-label="Close"
        tabIndex={-1}
        onClick={onClose}
        className="absolute inset-0 animate-fade bg-foreground/50"
      />
      <div
        className={cn(
          "relative mt-auto flex max-h-[calc(100%-0.5rem)] w-full max-w-[430px] flex-col",
          side && "md:mt-0 md:h-full md:max-h-none md:max-w-xl md:pb-0",
        )}
      >
        <button
          onClick={onClose}
          aria-label="Close"
          className={cn(
            "mx-auto mb-3 flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-foreground text-background",
            side && "md:hidden",
          )}
        >
          <X className="h-4 w-4" />
        </button>
        <div
          className={cn(
            "animate-sheet flex min-h-0 flex-col rounded-t-3xl bg-card",
            side && "md:h-full md:rounded-none md:border-l md:border-border",
          )}
        >
          {(title || side) && (
            <div className="flex items-center gap-2 px-5 pt-5">
              {title && <h3 className="min-w-0 flex-1 text-lg font-bold">{title}</h3>}
              {side && (
                <button
                  onClick={onClose}
                  aria-label="Close"
                  className="hidden shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-muted md:flex md:h-11 md:w-11"
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>
          )}
          <div
            onFocus={keepFieldVisible}
            className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-3 [scroll-padding-block:0.75rem]"
          >
            {children}
          </div>
          {footer && (
            <div className="shrink-0 border-t border-border px-5 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3">
              {footer}
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

/**
 * Fixed bottom action bar for seller flows. Owns the safe-area + floating-nav
 * offset so pages never hard-code `bottom-[76px]`. On ≥ md it aligns with the
 * content column (right of the sidebar) instead of centring on the viewport.
 */
export function FixedActionBar({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "fixed z-40 flex w-full gap-2 border-t border-border bg-card p-3",
        "bottom-[calc(var(--seller-nav-gap)+var(--seller-nav-h)+env(safe-area-inset-bottom))] left-1/2 -translate-x-1/2",
        "md:bottom-0 md:left-[calc(50%+7.5rem)] md:w-[min(1024px,calc(100vw-15rem))] md:max-w-[1024px] md:pb-3",
        className,
      )}
    >
      {children}
    </div>
  );
}

export function PageHeader({
  title,
  sub,
  right,
  onBack,
  back,
}: {
  title: string;
  sub?: string | undefined;
  right?: ReactNode | undefined;
  onBack?: (() => void) | undefined;
  /** false hides the back button (tab roots); default/true keeps it. */
  back?: boolean | undefined;
}) {
  const router = useRouter();
  // The page title and its kicker are chrome: they follow the console's language, so every page
  // that renders `SellerPageFrame`/`PageHeader` is translated without touching the page itself.
  const t = useSellerT();
  return (
    <header className="sticky top-0 z-30 flex items-center gap-3 border-b border-border bg-card px-4 pb-3 pt-[max(0.75rem,env(safe-area-inset-top))]">
      {back === false ? (
        <span className="w-7 shrink-0" aria-hidden />
      ) : (
        <button
          aria-label={t("Back")}
          onClick={onBack ?? (() => router.back())}
          className="-mr-2 inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full hover:bg-muted sm:-mr-1 sm:h-auto sm:w-auto sm:p-1"
        >
          <ArrowLeft className="h-5 w-5" />
        </button>
      )}
      <div className="min-w-0 flex-1">
        {sub && (
          <p className="truncate text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
            {t(sub)}
          </p>
        )}
        <h1 className="truncate text-base font-bold">{t(title)}</h1>
      </div>
      {/* The actions sit on one line: they keep their natural width and the title truncates first,
          so a long shop/page name never pushes a button onto a second row. */}
      {right ? <div className="flex shrink-0 items-center gap-2 whitespace-nowrap">{right}</div> : null}
    </header>
  );
}

export function PillTabs<T extends string>({
  tabs,
  value,
  onChange,
}: {
  tabs: { key: T; label: string; count?: number }[];
  value: T;
  onChange: (v: T) => void;
}) {
  // Tab chips are chrome: their labels follow the console's language, so a page's filter row is
  // translated with the rest of it. The local `t` below is the tab, not the translate function.
  const translate = useSellerT();
  return (
    <div className="no-scrollbar flex gap-2 overflow-x-auto">
      {tabs.map((t) => (
        <button
          key={t.key}
          onClick={() => onChange(t.key)}
          className={cn(
            "flex min-h-11 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3.5 py-1.5 text-xs font-semibold transition-colors sm:min-h-0",
            value === t.key
              ? "bg-foreground text-background"
              : "text-muted-foreground hover:bg-muted",
          )}
        >
          {translate(t.label)}
          {t.count !== undefined && (
            <span
              className={cn(
                "rounded-full px-1.5 text-[10px]",
                value === t.key ? "bg-background text-foreground" : "bg-muted",
              )}
            >
              {t.count}
            </span>
          )}
        </button>
      ))}
    </div>
  );
}

export function UnderlineTabs<T extends string>({
  tabs,
  value,
  onChange,
}: {
  tabs: { key: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
}) {
  // Same contract as PillTabs: the underline tab labels are console chrome.
  const translate = useSellerT();
  return (
    <div className="flex flex-wrap border-b border-border bg-card">
      {tabs.map((t) => (
        <button
          key={t.key}
          onClick={() => onChange(t.key)}
          className={cn(
            "inline-flex min-h-11 shrink-0 items-center whitespace-nowrap border-b-2 px-3 py-2.5 text-sm font-semibold transition-colors",
            value === t.key
              ? "border-info text-info"
              : "border-transparent text-muted-foreground",
          )}
        >
          {translate(t.label)}
        </button>
      ))}
    </div>
  );
}

export function Radio({ checked }: { checked: boolean }) {
  return (
    <span
      className={cn(
        "flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-2",
        checked ? "border-foreground" : "border-border",
      )}
    >
      {checked && <span className="h-2.5 w-2.5 rounded-full bg-foreground" />}
    </span>
  );
}

export function RadioRow({
  label,
  sub,
  checked,
  onClick,
}: {
  label: string;
  sub?: string;
  checked: boolean;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className="flex w-full items-center justify-between gap-3 border-b border-border py-3.5 text-left last:border-0"
    >
      <span>
        <span className="block text-sm font-medium">{label}</span>
        {sub && <span className="block text-xs text-muted-foreground">{sub}</span>}
      </span>
      <Radio checked={checked} />
    </button>
  );
}

export function Card({
  children,
  className,
  onClick,
}: {
  children: ReactNode;
  className?: string;
  onClick?: () => void;
}) {
  return (
    <div
      onClick={onClick}
      className={cn(
        "rounded-2xl border border-border bg-card p-4",
        onClick && "cursor-pointer",
        className,
      )}
    >
      {children}
    </div>
  );
}

export function EmptyState({ text, icon }: { text: string; icon?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center px-8 py-16 text-center">
      <div className="mb-4 flex h-24 w-24 items-center justify-center rounded-3xl bg-muted text-muted-foreground">
        {icon ?? <Package className="h-12 w-12" strokeWidth={1.2} />}
      </div>
      <p className="text-sm text-muted-foreground">{text}</p>
    </div>
  );
}

export function VegMark({ veg }: { veg: boolean }) {
  return (
    <span
      className={cn(
        "flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-[3px] border",
        veg ? "border-success" : "border-brand",
      )}
    >
      <span className={cn("h-1.5 w-1.5 rounded-full", veg ? "bg-success" : "bg-brand")} />
    </span>
  );
}

/** Sector chip ("Mart" / "Food" / "Pharmacy") with the shared token colors. */
export function SectorBadge({
  sector,
  className,
}: {
  sector?: Sector | null;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "shrink-0 rounded px-1.5 py-0.5 text-[9px] font-bold uppercase",
        sectorChip(sector),
        className,
      )}
    >
      {sectorLabel(sector)}
    </span>
  );
}

export function PrimaryButton({
  children,
  onClick,
  disabled,
  variant = "dark",
  className,
}: {
  children: ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  variant?: "dark" | "outline" | "info";
  className?: string;
}) {
  return (
    <button
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "rounded-xl px-4 py-3 text-sm font-semibold transition-[opacity,transform] duration-[var(--motion-press)] ease-entrance active:scale-[0.97] disabled:opacity-40",
        variant === "dark" && "bg-foreground text-background",
        variant === "outline" && "border border-border bg-card text-foreground",
        variant === "info" && "bg-info text-primary-foreground",
        className,
      )}
    >
      {children}
    </button>
  );
}

export function SectionTitle({ children }: { children: ReactNode }) {
  // Every page's section headings are chrome the console authors, so they render in the seller's
  // language like the tab labels: one primitive, so a new section is translated by its heading
  // alone. A non-string child (a count, a link) passes through untouched.
  const t = useSellerT();
  return <h2 className="px-1 pb-2 pt-5 text-base font-bold">{typeof children === "string" ? t(children) : children}</h2>;
}

export function TextField({
  label,
  value,
  onChange,
  placeholder,
  type = "text",
  disabled,
  lang,
  required,
  error,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string | undefined;
  type?: string;
  disabled?: boolean;
  /** BCP-47 tag for the input text (e.g. `ta`), so the browser picks a script-capable font. */
  lang?: string;
  /** Marks the label and input as required (accessibility + a red asterisk). */
  required?: boolean;
  /** Shown below the input; also paints the border as a failed field. */
  error?: string | null | undefined;
}) {
  return (
    <label className="block py-2">
      <span className="mb-1 block text-xs font-medium text-muted-foreground">
        {label}
        {required ? <span className="ml-0.5 text-brand">*</span> : null}
      </span>
      <input
        type={type}
        value={value}
        placeholder={placeholder}
        disabled={disabled}
        lang={lang}
        required={required}
        aria-invalid={error ? true : undefined}
        onChange={(e) => onChange(e.target.value)}
        className={cn(
          "w-full rounded-xl border bg-card px-3 py-2.5 text-[16px] outline-none focus:border-info disabled:opacity-50 md:text-sm",
          error ? "border-brand" : "border-border",
        )}
      />
      {error ? <span className="mt-1 block text-[11px] text-brand">{error}</span> : null}
    </label>
  );
}

export function SelectField({
  label,
  value,
  onChange,
  children,
  disabled,
  required,
  error,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  children: ReactNode;
  disabled?: boolean;
  required?: boolean;
  error?: string | null | undefined;
}) {
  return (
    <label className="block py-2">
      <span className="mb-1 block text-xs font-medium text-muted-foreground">
        {label}
        {required ? <span className="ml-0.5 text-brand">*</span> : null}
      </span>
      <select
        value={value}
        disabled={disabled}
        required={required}
        aria-invalid={error ? true : undefined}
        onChange={(e) => onChange(e.target.value)}
        className={cn(
          "w-full rounded-xl border bg-card px-3 py-2.5 text-[16px] outline-none focus:border-info disabled:opacity-50 md:text-sm",
          error ? "border-brand" : "border-border",
        )}
      >
        {children}
      </select>
      {error ? <span className="mt-1 block text-[11px] text-brand">{error}</span> : null}
    </label>
  );
}

export const inr = (n: number) =>
  "₹" + n.toLocaleString("en-IN", { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 });

/**
 * A Tamil-only field with a Latin input beside it, for sellers typing on an English keyboard.
 * Typing in the Latin box transliterates into the field (local, offline); the field itself stays
 * editable so the seller can fix a spelling the phonetics cannot know. The gateway still validates
 * Tamil-only, so this never lets Latin text through.
 */
export function TamilTextField({
  label,
  value,
  onChange,
  placeholder,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
}) {
  const [latin, setLatin] = useState("");
  return (
    <div>
      <TextField label={label} value={value} lang="ta" placeholder={placeholder} onChange={onChange} />
      <label className="-mt-1 block pb-2">
        <span className="mb-1 flex items-center gap-1 text-[11px] text-muted-foreground">
          <Languages className="h-3 w-3" aria-hidden />
          Type in English — converts to Tamil as you type
        </span>
        <input
          value={latin}
          placeholder="e.g. pazham"
          onChange={(e) => {
            setLatin(e.target.value);
            onChange(transliterateTa(e.target.value));
          }}
          className="w-full rounded-xl border border-dashed border-border bg-card px-3 py-2 text-[16px] outline-none focus:border-info md:text-sm"
        />
        {value && hasLatinLetters(value) ? (
          <button
            type="button"
            onClick={() => {
              const converted = transliterateTa(value);
              setLatin("");
              onChange(converted);
            }}
            className="mt-1 text-[11px] font-semibold text-info"
          >
            Convert English letters to Tamil
          </button>
        ) : null}
      </label>
    </div>
  );
}

/**
 * Pickable alternatives for a live Tamil spelling: the other whole-name readings first, then each
 * word's other plausible spelling labelled with its English source so the seller knows what moves.
 */
export function TamilSuggestions({
  value,
  candidates,
  words,
  onPick,
}: {
  value: string;
  candidates: string[];
  words: TamilWord[];
  onPick: (v: string) => void;
}) {
  const picks = useMemo(() => {
    const out = new Map<string, string>();
    for (const c of candidates) if (c && c !== value) out.set(c, c);
    for (const w of words) {
      for (const c of w.candidates) {
        if (!c || c === w.text) continue;
        const next = value.split(w.text).join(c);
        if (next !== value) out.set(next, `${w.source}: ${c}`);
      }
    }
    return [...out.entries()].slice(0, 4);
  }, [value, candidates, words]);
  if (!picks.length) return null;
  return (
    <div className="mb-2 flex flex-wrap gap-1.5">
      {picks.map(([next, label]) => (
        <button
          key={next}
          type="button"
          onClick={() => onPick(next)}
          className="rounded-full border border-border bg-card px-2.5 py-1 text-[11px] text-muted-foreground transition-colors hover:border-info hover:text-info"
        >
          {label}
        </button>
      ))}
    </div>
  );
}