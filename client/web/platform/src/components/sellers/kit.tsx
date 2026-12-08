"use client";
// Seller console UI primitives, ported from the seller app vite reference (../seller app vite
// reference/src/components/app/kit.tsx). Only consumer is @/components/sellers + app/seller/*.
// Money note: the portal stores integer paisa everywhere; `inr()` here mirrors the reference and
// takes RUPEE float — pages convert paisa with `paisa / 100` or use formatINR() instead.
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { ArrowLeft, Languages, Menu as MenuIcon, Package, X } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { hasLatinLetters, transliterateTa } from "@/lib/transliterateTa";
import type { TamilWord } from "@/lib/transliterateLive";
import { sectorChip, sectorLabel } from "@/lib/sector";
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
        "group relative h-6 w-10 shrink-0 rounded-full transition-colors",
        checked ? "bg-success" : "bg-border",
        disabled && "cursor-not-allowed opacity-50",
      )}
    >
      <span
        className={cn(
          "absolute left-0.5 top-0.5 h-5 w-5 rounded-full bg-card shadow transition-transform duration-[var(--motion-press)] ease-entrance group-active:scale-110",
          checked ? "translate-x-[18px]" : "translate-x-0",
        )}
      />
    </button>
  );
}

export function Sheet({
  open,
  onClose,
  title,
  children,
  footer,
}: {
  open: boolean;
  onClose: () => void;
  title?: string;
  children: ReactNode;
  footer?: ReactNode;
}) {
  // Keep the footer reachable above the on-screen keyboard: visualViewport tells us how much of the
  // window the keyboard covers (--kb). Body scroll locks while the sheet is open so the page behind
  // cannot move under it.
  useEffect(() => {
    if (!open) return;
    const vv = window.visualViewport;
    const root = document.documentElement;
    const update = () => {
      const kb = vv ? Math.max(0, window.innerHeight - vv.height - vv.offsetTop) : 0;
      root.style.setProperty("--kb", `${Math.round(kb)}px`);
    };
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    update();
    vv?.addEventListener("resize", update);
    vv?.addEventListener("scroll", update);
    window.addEventListener("resize", update);
    return () => {
      vv?.removeEventListener("resize", update);
      vv?.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
      document.body.style.overflow = prevOverflow;
      root.style.removeProperty("--kb");
    };
  }, [open]);

  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-50 flex justify-center md:left-60"
      style={{ paddingBottom: "var(--kb, 0px)" }}
    >
      <div className="absolute inset-0 animate-fade bg-foreground/50" onClick={onClose} />
      <div className="relative mt-auto flex max-h-[calc(88dvh-var(--kb,0px))] w-full max-w-[430px] flex-col">
        <button
          onClick={onClose}
          aria-label="Close"
          className="mx-auto mb-3 flex h-9 w-9 items-center justify-center rounded-full bg-foreground text-background"
        >
          <X className="h-4 w-4" />
        </button>
        <div className="animate-sheet flex min-h-0 flex-col rounded-t-3xl bg-card">
          {title && <h3 className="px-5 pt-5 text-lg font-bold">{title}</h3>}
          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-3">{children}</div>
          {footer && (
            <div className="shrink-0 border-t border-border px-5 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3">
              {footer}
            </div>
          )}
        </div>
      </div>
    </div>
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
  const pathname = usePathname();
  return (
    <header className="sticky top-0 z-30 flex items-center gap-3 border-b border-border bg-card px-4 pb-3 pt-[max(0.75rem,env(safe-area-inset-top))]">
      {back === false ? (
        <span className="w-7 shrink-0" aria-hidden />
      ) : (
        <button
          aria-label="Back"
          onClick={onBack ?? (() => router.back())}
          className="-ml-1 shrink-0 rounded-full p-1 hover:bg-muted"
        >
          <ArrowLeft className="h-5 w-5" />
        </button>
      )}
      <div className="min-w-0 flex-1">
        {sub && (
          <p className="truncate text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
            {sub}
          </p>
        )}
        <h1 className="truncate text-base font-bold">{title}</h1>
      </div>
      {/* The actions sit on one line: they keep their natural width and the title truncates first,
          so a long shop/page name never pushes a button onto a second row. */}
      {right ? <div className="flex shrink-0 items-center gap-2 whitespace-nowrap">{right}</div> : null}
      {pathname === "/seller/explore" ? null : (
        <Link
          href="/seller/explore"
          aria-label="Explore more"
          className="shrink-0 rounded-full p-1.5 hover:bg-muted"
        >
          <MenuIcon className="h-5 w-5" />
        </Link>
      )}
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
  return (
    <div className="no-scrollbar flex gap-2 overflow-x-auto">
      {tabs.map((t) => (
        <button
          key={t.key}
          onClick={() => onChange(t.key)}
          className={cn(
            "flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3.5 py-1.5 text-xs font-semibold transition-colors",
            value === t.key
              ? "bg-foreground text-background"
              : "text-muted-foreground hover:bg-muted",
          )}
        >
          {t.label}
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
  return (
    <div className="flex flex-wrap border-b border-border bg-card">
      {tabs.map((t) => (
        <button
          key={t.key}
          onClick={() => onChange(t.key)}
          className={cn(
            "shrink-0 whitespace-nowrap border-b-2 px-3 py-2.5 text-sm font-semibold transition-colors",
            value === t.key
              ? "border-info text-info"
              : "border-transparent text-muted-foreground",
          )}
        >
          {t.label}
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
        "rounded-2xl border border-border bg-card p-4 shadow-sm",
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
  return <h2 className="px-1 pb-2 pt-5 text-base font-bold">{children}</h2>;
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