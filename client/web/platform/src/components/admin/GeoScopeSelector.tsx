"use client";
import { useMemo, useState } from "react";
import { MapPin, Search, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import type { HierarchyGeo } from "@/lib/api/hierarchy";

export interface GeoValue {
  districtCode: string;
  districts: string[];
  jillas: string[];
  zones: string[];
}

interface Props {
  geo: HierarchyGeo | null;
  role: string;
  value: GeoValue;
  onChange: (next: GeoValue) => void;
  disabled?: boolean | undefined;
}

type Mode = "none" | "district" | "jilla" | "zonal" | "districts";

function modeFor(role: string): Mode {
  switch (role) {
    case "SUPER_SUB_ADMIN":
      return "none";
    case "SUPER_ZONAL_ADMIN":
      return "districts";
    case "JILLA_ADMIN":
    case "JILLA_SUB_ADMIN":
      return "jilla";
    case "ZONAL_ADMIN":
    case "ZONAL_SUB_ADMIN":
      return "zonal";
    case "DISTRICT_ADMIN":
    case "DISTRICT_SUB_ADMIN":
      return "district";
    default:
      return "none";
  }
}

/** One multi-select chip picker with a filtered search box. */
function ChipPicker({
  options,
  value,
  onChange,
  label,
  placeholder,
  disabled,
}: {
  options: { code: string; name: string }[];
  value: string[];
  onChange: (next: string[]) => void;
  label: string;
  placeholder: string;
  disabled?: boolean | undefined;
}) {
  const [query, setQuery] = useState("");
  const chosen = useMemo(() => new Set(value), [value]);
  const byCode = useMemo(() => new Map(options.map((o) => [o.code, o] as const)), [options]);
  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return options
      .filter((o) => !chosen.has(o.code))
      .filter((o) => o.name.toLowerCase().includes(q) || o.code.toLowerCase().includes(q))
      .slice(0, 8);
  }, [options, query, chosen]);

  return (
    <div className="space-y-1.5">
      <Label>{label}</Label>
      {value.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {value.map((code) => (
            <Badge key={code} variant="secondary" className="gap-1 font-normal">
              {byCode.get(code)?.name ?? code}
              <button
                type="button"
                disabled={disabled}
                aria-label={`Remove ${byCode.get(code)?.name ?? code}`}
                onClick={() => onChange(value.filter((c) => c !== code))}
                className="rounded-full hover:text-destructive disabled:opacity-50"
              >
                <X className="size-3" />
              </button>
            </Badge>
          ))}
        </div>
      ) : null}
      <div className="relative">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={placeholder}
          className="h-8 pl-8 text-[13px]"
          aria-label={label}
          disabled={disabled}
        />
        {matches.length > 0 && (
          <ul className="absolute z-20 mt-1 w-full overflow-hidden rounded-md border border-border bg-popover">
            {matches.map((o) => (
              <li key={o.code}>
                <button
                  type="button"
                  onClick={() => {
                    onChange([...value, o.code]);
                    setQuery("");
                  }}
                  className="flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left text-[13px] hover:bg-accent"
                >
                  <span>{o.name}</span>
                  <span className="text-[11px] uppercase text-muted-foreground">{o.code}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

/**
 * Role-aware geographic scope picker. A district login reads one district; a zonal login reads one
 * district plus zones; a jilla login reads jillas; a super zonal login reads a district set. The
 * gateway enforces the same mapping regardless of what this control offers.
 */
export function GeoScopeSelector({ geo, role, value, onChange, disabled }: Props) {
  const mode = modeFor(role);
  const districts = geo?.districts ?? [];
  const districtOptions = useMemo(
    () => districts.map((d) => ({ code: d.districtCode, name: d.districtName })),
    [districts],
  );
  const jillaOptions = useMemo(
    () => (geo?.jillas ?? []).map((j) => ({ code: j, name: j })),
    [geo],
  );
  const zoneOptions = useMemo(
    () => (geo?.zones ?? []).map((z) => ({ code: z, name: z })),
    [geo],
  );

  if (mode === "none") {
    return (
      <p className="rounded-md border border-border bg-muted/30 px-3 py-2 text-[12px] text-muted-foreground">
        Global scope — every district.
      </p>
    );
  }

  return (
    <div className="space-y-3">
      {(mode === "district" || mode === "zonal") && (
        <div className="space-y-1.5">
          <Label>District</Label>
          <Select
            value={value.districtCode}
            onValueChange={(next) => onChange({ ...value, districtCode: next, zones: [] })}
            disabled={disabled}
          >
            <SelectTrigger className="h-9 text-[13px]">
              <SelectValue placeholder="Choose a district" />
            </SelectTrigger>
            <SelectContent>
              {districtOptions.map((d) => (
                <SelectItem key={d.code} value={d.code}>
                  {d.code} · {d.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}

      {mode === "districts" && (
        <ChipPicker
          options={districtOptions}
          value={value.districts}
          onChange={(next) => onChange({ ...value, districts: next })}
          label="Districts"
          placeholder="Add a district"
          disabled={disabled}
        />
      )}

      {mode === "jilla" && (
        <ChipPicker
          options={jillaOptions}
          value={value.jillas}
          onChange={(next) => onChange({ ...value, jillas: next })}
          label="Jillas"
          placeholder="Add a jilla"
          disabled={disabled}
        />
      )}

      {mode === "zonal" && (
        <ChipPicker
          options={zoneOptions}
          value={value.zones}
          onChange={(next) => onChange({ ...value, zones: next })}
          label="Zones"
          placeholder="Add a zone"
          disabled={disabled}
        />
      )}

      <p className={cn("flex items-center gap-1.5 text-[11.5px] text-muted-foreground")}>
        <MapPin className="size-3.5" />
        {mode === "district" && "Exactly one district."}
        {mode === "zonal" && "One district, at least one zone."}
        {mode === "jilla" && "At least one jilla."}
        {mode === "districts" && "One or more districts."}
      </p>
    </div>
  );
}
