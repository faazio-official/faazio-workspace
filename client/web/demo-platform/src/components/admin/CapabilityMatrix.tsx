"use client";
import { useMemo, useState } from "react";
import { Search, ShieldAlert, UserCog } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import type { CapabilityMeta, DelegableRole, HierarchyCatalog } from "@/lib/api/hierarchy";
import { cn } from "@/lib/utils";

interface Props {
  catalog: HierarchyCatalog;
  role: DelegableRole;
  value: string[];
  onChange: (next: string[]) => void;
  /** The admin's current grant when editing, so an unticked capability shows as Removed. */
  original?: string[] | undefined;
  disabled?: boolean;
}

/** The filter pills above the list: one flat row, no nested menus. */
type Filter = "all" | "enabled" | "overrides" | "dual" | "owner";

const FILTERS: { key: Filter; label: string }[] = [
  { key: "all", label: "All" },
  { key: "enabled", label: "Enabled" },
  { key: "overrides", label: "Custom overrides" },
  { key: "dual", label: "Needs 2nd admin" },
  { key: "owner", label: "Owner only" },
];

/**
 * The grant editor: every capability the role can be given, grouped under the console section an
 * operator recognises. Baseline permissions are shown ticked-and-locked so the owner sees the
 * effective set, not just the extra grant. Every row carries one plain-English title, the pages it
 * unlocks, an optional risk pill and one `Example:` line; the raw key is only a tooltip.
 */
export function CapabilityMatrix({ catalog, role, value, onChange, original, disabled }: Props) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [onlyChanges, setOnlyChanges] = useState(false);

  const baseline = useMemo(() => new Set(catalog.baselines[role] ?? []), [catalog.baselines, role]);
  const previous = useMemo(() => new Set(original ?? []), [original]);
  const selected = useMemo(() => new Set(value), [value]);

  const stateOf = (c: CapabilityMeta) => {
    const inherited = baseline.has(c.key);
    const on = inherited || selected.has(c.key);
    const added = !inherited && selected.has(c.key);
    const removed = !inherited && !selected.has(c.key) && previous.has(c.key);
    return { inherited, on, added, removed };
  };

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return catalog.capabilities.filter((c) => {
      if (q) {
        const hit =
          c.label.toLowerCase().includes(q) ||
          c.key.toLowerCase().includes(q) ||
          c.description.toLowerCase().includes(q) ||
          (c.example ?? "").toLowerCase().includes(q) ||
          (c.pages ?? []).some((p) => p.toLowerCase().includes(q));
        if (!hit) return false;
      }
      const inherited = baseline.has(c.key);
      const on = inherited || selected.has(c.key);
      const added = !inherited && selected.has(c.key);
      const removed = !inherited && !selected.has(c.key) && previous.has(c.key);
      switch (filter) {
        case "enabled":
          return on;
        case "overrides":
          return added || removed;
        case "dual":
          return Boolean(c.dualControl);
        case "owner":
          return c.risk === "owner-only";
        default:
          return true;
      }
    });
  }, [catalog.capabilities, filter, query, baseline, selected, previous]);

  const groups = useMemo(() => {
    const map = new Map<string, CapabilityMeta[]>();
    for (const c of rows) {
      const section = c.category ?? "Other";
      map.set(section, [...(map.get(section) ?? []), c]);
    }
    return [...map.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [rows]);

  const summary = useMemo(() => {
    let enabled = 0;
    let added = 0;
    let removed = 0;
    const pages = new Set<string>();
    for (const c of catalog.capabilities) {
      const inherited = baseline.has(c.key);
      const on = inherited || selected.has(c.key);
      if (on) {
        enabled += 1;
        for (const p of c.pages ?? []) pages.add(p);
      }
      if (!inherited && selected.has(c.key)) added += 1;
      if (!inherited && !selected.has(c.key) && previous.has(c.key)) removed += 1;
    }
    return { enabled, added, removed, pages: pages.size };
  }, [catalog.capabilities, baseline, selected, previous]);

  const toggle = (key: string, on: boolean) => {
    const next = new Set(value);
    if (on) next.add(key);
    else next.delete(key);
    onChange([...next]);
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-1.5">
        {FILTERS.map((f) => (
          <button
            key={f.key}
            type="button"
            onClick={() => setFilter(f.key)}
            className={cn(
              "rounded-full border px-2.5 py-1 text-[11.5px] font-medium transition-colors",
              filter === f.key
                ? "border-primary bg-primary/10 text-primary"
                : "border-border text-muted-foreground hover:bg-accent",
            )}
          >
            {f.label}
          </button>
        ))}
        <button
          type="button"
          onClick={() => setOnlyChanges((v) => !v)}
          disabled={disabled}
          className={cn(
            "ml-auto rounded-full border px-2.5 py-1 text-[11.5px] font-medium transition-colors disabled:opacity-50",
            onlyChanges
              ? "border-primary bg-primary/10 text-primary"
              : "border-border text-muted-foreground hover:bg-accent",
          )}
        >
          Show only changes
        </button>
      </div>

      <div className="relative">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search pages, actions, or permissions — e.g. payout, orders, rider"
          className="h-8 pl-8 text-[13px]"
          aria-label="Search permissions"
        />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-muted/30 px-2.5 py-1.5">
        <p className="num text-[11.5px] text-muted-foreground" aria-live="polite">
          {summary.pages} pages · {summary.enabled} actions enabled
          {summary.added || summary.removed
            ? ` (${summary.added} added${summary.removed ? `, ${summary.removed} removed` : ""})`
            : ""}
        </p>
        <button
          type="button"
          onClick={() => onChange([])}
          disabled={disabled || value.length === 0}
          className="text-[11.5px] font-medium text-primary hover:underline disabled:opacity-50"
        >
          Reset to role defaults
        </button>
      </div>

      <div className="max-h-[46vh] space-y-4 overflow-y-auto pr-1">
        {groups.length === 0 && (
          <p className="py-6 text-center text-[13px] text-muted-foreground">No permission matches.</p>
        )}
        {groups.map(([section, caps]) => {
          const grantable = caps.filter((c) => c.risk !== "owner-only");
          const shown = caps.filter((c) => {
            if (!onlyChanges) return true;
            const inherited = baseline.has(c.key);
            const added = !inherited && selected.has(c.key);
            const removed = !inherited && !selected.has(c.key) && previous.has(c.key);
            return added || removed;
          });
          if (shown.length === 0) return null;
          const allOn =
            grantable.length > 0 &&
            grantable.every((c) => selected.has(c.key) || baseline.has(c.key));
          return (
            <section key={section} className="space-y-1.5">
              <header className="flex items-center justify-between gap-2">
                <h4 className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                  {section}
                </h4>
                {grantable.length > 0 && (
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => {
                      const next = new Set(value);
                      for (const c of grantable) {
                        if (allOn) next.delete(c.key);
                        else next.add(c.key);
                      }
                      onChange([...next]);
                    }}
                    className="text-[11px] font-medium text-primary hover:underline disabled:opacity-50"
                  >
                    {allOn ? "Clear" : "All"}
                  </button>
                )}
              </header>
              <ul className="space-y-1">
                {shown.map((c) => {
                  const inherited = baseline.has(c.key);
                  const on = inherited || selected.has(c.key);
                  const added = !inherited && selected.has(c.key);
                  const removed = !inherited && !selected.has(c.key) && previous.has(c.key);
                  const ownerOnly = c.risk === "owner-only";
                  const pages = c.pages ?? [];
                  return (
                    <li
                      key={c.key}
                      title={c.key}
                      className={cn(
                        "flex items-start gap-2 rounded-md border border-transparent px-1.5 py-1",
                        on && "border-border bg-muted/40",
                      )}
                    >
                      <Checkbox
                        id={`cap-${c.key}`}
                        checked={on}
                        disabled={disabled || inherited || ownerOnly}
                        onCheckedChange={(checked) => toggle(c.key, checked === true)}
                        className="mt-0.5"
                      />
                      <label htmlFor={`cap-${c.key}`} className="min-w-0 flex-1 cursor-pointer">
                        <span className="flex flex-wrap items-center gap-1.5 text-[13px] font-medium">
                          {c.label}
                          {inherited && (
                            <span className="rounded-full bg-accent px-1.5 py-0.5 text-[10px] font-medium text-accent-foreground">
                              Role default
                            </span>
                          )}
                          {added && (
                            <span className="rounded-full bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-400">
                              Added
                            </span>
                          )}
                          {removed && (
                            <span className="rounded-full bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-400">
                              Removed
                            </span>
                          )}
                          {c.dualControl && (
                            <span className="rounded-full bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-400">
                              Needs 2nd admin
                            </span>
                          )}
                          {ownerOnly && (
                            <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                              Owner only
                            </span>
                          )}
                        </span>
                        {pages.length > 0 && (
                          <span className="mt-1 flex flex-wrap gap-1">
                            {pages.slice(0, 3).map((page) => (
                              <span
                                key={page}
                                className="rounded border border-border bg-background px-1.5 py-0.5 text-[10px] text-muted-foreground"
                              >
                                {page}
                              </span>
                            ))}
                            {pages.length > 3 && (
                              <span className="text-[10px] text-muted-foreground">
                                +{pages.length - 3} more
                              </span>
                            )}
                          </span>
                        )}
                        <span className="mt-1 block text-[11.5px] leading-snug text-muted-foreground">
                          {c.description}
                        </span>
                        {c.example ? (
                          <span className="mt-0.5 block text-[11px] leading-snug text-muted-foreground/80">
                            {c.example}
                          </span>
                        ) : null}
                      </label>
                      {c.dualControl ? (
                        <ShieldAlert
                          className="mt-1 size-3.5 shrink-0 text-amber-600 dark:text-amber-400"
                          aria-hidden
                        />
                      ) : ownerOnly ? (
                        <UserCog className="mt-1 size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })}
      </div>
    </div>
  );
}
