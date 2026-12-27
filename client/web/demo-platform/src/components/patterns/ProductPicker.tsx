"use client";

import { useMemo, useState } from "react";

import { cn } from "@/lib/utils";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Check, ChevronsUpDown, X } from "lucide-react";

/** One selectable catalog row of the picker (id + display name). */
export interface ProductPickerOption {
  id: string;
  name: string;
  sector?: string;
}

/**
 * Searchable multi-select over ACTIVE catalog products. Replaces the raw
 * "Product ids" textarea on the Super Admin SDUI editor: admins pick real rows
 * (name shown, id carried), and unknown ids already on a section stay visible
 * as raw chips so nothing is silently dropped on save.
 */
export function ProductPicker({
  options,
  value,
  onChange,
  ariaLabel,
  placeholder = "Search products…",
}: {
  options: ProductPickerOption[];
  value: string[];
  onChange: (ids: string[]) => void;
  ariaLabel: string;
  placeholder?: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");

  const byId = useMemo(() => new Map(options.map((o) => [o.id, o])), [options]);
  const selected = useMemo(
    () =>
      value.map((id) => ({
        id,
        name: byId.get(id)?.name ?? "",
      })),
    [value, byId],
  );
  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options.slice(0, 30);
    return options
      .filter((o) => o.name.toLowerCase().includes(q) || o.id.toLowerCase().includes(q))
      .slice(0, 30);
  }, [options, query]);

  const toggle = (id: string) => {
    onChange(value.includes(id) ? value.filter((v) => v !== id) : [...value, id]);
  };

  return (
    <div className="space-y-1.5">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            variant="outline"
            role="combobox"
            aria-expanded={open}
            aria-label={ariaLabel}
            className="h-9 w-full justify-between font-normal"
          >
            <span className="truncate text-muted-foreground">
              {value.length ? `${value.length} pinned` : "Pick products…"}
            </span>
            <ChevronsUpDown className="size-4 shrink-0 opacity-50" />
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-80 p-0" align="start">
          <Command shouldFilter={false}>
            <CommandInput value={query} onValueChange={setQuery} placeholder={placeholder} />
            <CommandList>
              <CommandEmpty>No product matches.</CommandEmpty>
              <CommandGroup>
                {matches.map((o) => (
                  <CommandItem key={o.id} value={o.id} onSelect={() => toggle(o.id)}>
                    <Check
                      className={cn(
                        "mr-2 size-4",
                        value.includes(o.id) ? "opacity-100" : "opacity-0",
                      )}
                    />
                    <span className="flex-1 truncate">{o.name || o.id}</span>
                    {o.sector ? (
                      <span className="ml-2 text-xs text-muted-foreground">{o.sector}</span>
                    ) : null}
                  </CommandItem>
                ))}
              </CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      {selected.length ? (
        <div className="flex flex-wrap gap-1">
          {selected.map((s) => (
            <span
              key={s.id}
              className="inline-flex max-w-full items-center gap-1 rounded border border-border bg-muted/40 px-1.5 py-0.5 text-xs"
              title={s.id}
            >
              <span className="truncate">{s.name || s.id}</span>
              <button
                type="button"
                aria-label={`Remove ${s.name || s.id}`}
                className="text-muted-foreground hover:text-foreground"
                onClick={() => toggle(s.id)}
              >
                <X className="size-3" />
              </button>
            </span>
          ))}
        </div>
      ) : null}
      <Input
        value={value.join(", ")}
        onChange={(e) =>
          onChange(
            e.target.value
              .split(/[\s,]+/)
              .map((s) => s.trim())
              .filter(Boolean),
          )
        }
        aria-label={`${ariaLabel} raw ids`}
        placeholder="Or paste ids: md-1, md-2, …"
        className="h-8 text-xs"
      />
    </div>
  );
}
