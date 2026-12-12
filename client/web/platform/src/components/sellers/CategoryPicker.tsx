"use client";
// The one category picker for the seller console: a bottom sheet that opens showing the list (no
// keyboard on open — an auto-focused search field is what used to hide the list behind the
// keyboard), searches on demand, ticks the current pick and closes on a single tap.
//
// Products (new + edit) and the food menu use this, so one picker replaces the old mix of a
// native <select> on the edit screens and a bespoke sheet on the create screen.
import { useEffect, useMemo, useRef, useState } from "react";
import { Check, Search, X } from "lucide-react";
import { Sheet } from "./kit";

export interface CategoryPickerOption {
  id: string;
  name: string;
  /** Section / parent category shown above the name (e.g. "Milk & Dairy"). */
  group?: string | undefined;
  /** One short fact about the leaf, e.g. "GST 5%". */
  hint?: string | undefined;
  /** How many listings already sit in this leaf. Absent = no badge (a new leaf). */
  count?: number | undefined;
}

export function CategoryPicker({
  open,
  onClose,
  title = "Sub-category",
  value,
  options,
  onChange,
  placeholder = "Search sub-categories",
  emptyText = "No sub-category matches that search.",
  emptyNote,
}: {
  open: boolean;
  onClose: () => void;
  title?: string;
  value: string;
  options: CategoryPickerOption[];
  /** Called with the leaf's id and name; the picker closes itself afterwards. */
  onChange: (id: string, name: string) => void;
  placeholder?: string;
  emptyText?: string;
  /** Shown instead of the list when there is nothing to pick at all. */
  emptyNote?: string | undefined;
}) {
  const [query, setQuery] = useState("");
  const listRef = useRef<HTMLDivElement>(null);

  // A fresh search each time it opens, and the current pick scrolled into view so the seller can
  // see where the listing sits without hunting for the tick.
  useEffect(() => {
    if (!open) return;
    setQuery("");
    const id = window.setTimeout(() => {
      listRef.current?.querySelector<HTMLElement>('[data-selected="true"]')?.scrollIntoView({
        block: "center",
      });
    }, 60);
    return () => window.clearTimeout(id);
  }, [open]);

  const needle = query.trim().toLowerCase();
  const filtered = useMemo(
    () =>
      needle
        ? options.filter(
            (option) =>
              option.name.toLowerCase().includes(needle) ||
              (option.group ?? "").toLowerCase().includes(needle),
          )
        : options,
    [needle, options],
  );

  return (
    <Sheet open={open} onClose={onClose} title={title}>
      {options.length === 0 ? (
        <p className="py-3 text-[12px] text-muted-foreground">
          {emptyNote ?? "No sub-category is configured for this shop yet. Ask an admin to add one."}
        </p>
      ) : (
        <>
          <div className="sticky top-0 z-10 -mx-1 bg-card px-1 pb-2">
            <div className="flex items-center gap-2 rounded-xl border border-border bg-card px-3 py-2">
              <Search className="h-4 w-4 shrink-0 text-muted-foreground" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={placeholder}
                inputMode="search"
                enterKeyHint="search"
                className="w-full bg-transparent text-[16px] outline-none md:text-sm"
              />
              {query ? (
                <button
                  type="button"
                  aria-label="Clear search"
                  onClick={() => setQuery("")}
                  className="-mr-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-muted-foreground"
                >
                  <X className="h-4 w-4" />
                </button>
              ) : null}
            </div>
          </div>
          <div ref={listRef}>
            {filtered.length === 0 ? (
              <p className="px-1 py-6 text-center text-[12px] text-muted-foreground">
                {emptyText}
              </p>
            ) : (
              filtered.map((option) => {
                const selected = option.id === value;
                const sub = [option.group, option.hint].filter(Boolean).join(" · ");
                return (
                  <button
                    key={option.id}
                    type="button"
                    data-selected={selected ? "true" : undefined}
                    aria-pressed={selected}
                    onClick={() => {
                      onChange(option.id, option.name);
                      onClose();
                    }}
                    className="flex min-h-12 w-full items-center justify-between gap-3 border-b border-border py-3 text-left last:border-0"
                  >
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium">{option.name}</span>
                      <span className="block truncate text-[11px] text-muted-foreground">
                        {sub || "—"}
                      </span>
                    </span>
                    <span className="flex shrink-0 items-center gap-2">
                      {/* How many dishes already sit here: the seller can see a populated leaf
                          from an empty one without opening it. */}
                      {option.count !== undefined ? (
                        <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-semibold text-muted-foreground">
                          {option.count}
                        </span>
                      ) : null}
                      {selected ? <Check className="h-4 w-4 shrink-0 text-success" /> : null}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </>
      )}
    </Sheet>
  );
}
