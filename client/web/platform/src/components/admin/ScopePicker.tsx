"use client";
import { useMemo, useState } from "react";
import { MapPin, Search, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import type { DistrictInfo } from "@/lib/api";

interface Props {
  districts: DistrictInfo[];
  value: string[];
  onChange: (next: string[]) => void;
  /** Empty selection means "every district in my scope" — say so where that is the default. */
  emptyLabel: string;
  disabled?: boolean;
}

/**
 * District scope for a delegated admin. Zonal admins and district sub-admins are scoped to a list;
 * leaving it empty means "all districts in the creator's own scope", which the gateway clamps for
 * district admins, so the copy must say which is meant.
 */
export function ScopePicker({ districts, value, onChange, emptyLabel, disabled }: Props) {
  const [query, setQuery] = useState("");
  const chosen = useMemo(() => new Set(value), [value]);
  const byCode = useMemo(
    () => new Map(districts.map((d) => [d.districtCode, d] as const)),
    [districts],
  );
  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return districts
      .filter((d) => !chosen.has(d.districtCode))
      .filter((d) => d.name.toLowerCase().includes(q) || d.districtCode.includes(q))
      .slice(0, 8);
  }, [districts, query, chosen]);

  const add = (code: string) => {
    onChange([...value, code]);
    setQuery("");
  };

  return (
    <div className="space-y-2">
      {value.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {value.map((code) => (
            <Badge key={code} variant="secondary" className="gap-1 font-normal">
              {byCode.get(code)?.name ?? code}
              <button
                type="button"
                disabled={disabled}
                onClick={() => onChange(value.filter((c) => c !== code))}
                aria-label={`Remove ${byCode.get(code)?.name ?? code}`}
                className="rounded-full hover:text-destructive disabled:opacity-50"
              >
                <X className="size-3" />
              </button>
            </Badge>
          ))}
        </div>
      ) : (
        <p className="flex items-center gap-1.5 text-[12.5px] text-muted-foreground">
          <MapPin className="size-3.5" />
          {emptyLabel}
        </p>
      )}

      <div className="relative">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Add a district"
          className="h-8 pl-8 text-[13px]"
          aria-label="Add a district"
          disabled={disabled}
        />
        {matches.length > 0 && (
          <ul className="absolute z-20 mt-1 w-full overflow-hidden rounded-md border border-border bg-popover shadow-md">
            {matches.map((d) => (
              <li key={d.districtCode}>
                <button
                  type="button"
                  onClick={() => add(d.districtCode)}
                  className="flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left text-[13px] hover:bg-accent"
                >
                  <span>{d.name}</span>
                  <span className="text-[11px] uppercase text-muted-foreground">{d.stateCode}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
