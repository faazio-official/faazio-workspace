"use client";

// Searchable store pin list for the SDUI Studio's store rail. Operators pick from the portal's own
// store registry (name shown, id carried) and order the pins with the arrows — the rail draws the
// stores in exactly this order. Ids already stored on a section stay visible so a save never drops
// one the registry no longer lists.

import { useMemo, useState } from "react";

import { cn } from "@/lib/utils";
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
import { ArrowDown, ArrowUp, Check, ChevronsUpDown, X } from "lucide-react";

/** One selectable store row of the picker (id + display name). */
export interface StorePickerOption {
  id: string;
  name: string;
}

export function StorePicker({
  options,
  value,
  onChange,
  ariaLabel,
  placeholder = "Search stores…",
}: {
  options: StorePickerOption[];
  value: string[];
  onChange: (ids: string[]) => void;
  ariaLabel: string;
  placeholder?: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");

  const byId = useMemo(() => new Map(options.map((o) => [o.id, o])), [options]);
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

  const move = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= value.length) return;
    const next = [...value];
    const [row] = next.splice(index, 1);
    if (!row) return;
    next.splice(target, 0, row);
    onChange(next);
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
              {value.length ? `${value.length} pinned` : "Pick stores…"}
            </span>
            <ChevronsUpDown className="size-4 shrink-0 opacity-50" />
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-80 p-0" align="start">
          <Command shouldFilter={false}>
            <CommandInput value={query} onValueChange={setQuery} placeholder={placeholder} />
            <CommandList>
              <CommandEmpty>No store matches.</CommandEmpty>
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
                  </CommandItem>
                ))}
              </CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      {value.length ? (
        <ol className="space-y-1">
          {value.map((id, index) => {
            const name = byId.get(id)?.name ?? id;
            return (
              <li
                key={id}
                className="flex items-center gap-1 rounded border border-border bg-muted/40 px-1.5 py-0.5 text-xs"
                title={id}
              >
                <span className="w-4 shrink-0 text-center font-mono text-[10px] text-muted-foreground">
                  {index + 1}
                </span>
                <span className="min-w-0 flex-1 truncate">{name}</span>
                <button
                  type="button"
                  aria-label={`Move ${name} up`}
                  disabled={index === 0}
                  className="text-muted-foreground hover:text-foreground disabled:opacity-30"
                  onClick={() => move(index, -1)}
                >
                  <ArrowUp className="size-3" />
                </button>
                <button
                  type="button"
                  aria-label={`Move ${name} down`}
                  disabled={index === value.length - 1}
                  className="text-muted-foreground hover:text-foreground disabled:opacity-30"
                  onClick={() => move(index, 1)}
                >
                  <ArrowDown className="size-3" />
                </button>
                <button
                  type="button"
                  aria-label={`Remove ${name}`}
                  className="text-muted-foreground hover:text-foreground"
                  onClick={() => toggle(id)}
                >
                  <X className="size-3" />
                </button>
              </li>
            );
          })}
        </ol>
      ) : (
        <p className="text-xs text-muted-foreground">
          No store pinned — publish pins at least one, or the rail collapses.
        </p>
      )}
    </div>
  );
}
