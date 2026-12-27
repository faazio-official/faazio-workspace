"use client";
// Row 4 of the dish form: one nested slide-over for optional sizes and paid extras. It hosts the
// existing DishOptionsEditor (Half / Full variants, modifier groups, taxonomy presets) and the
// paid add-on checklist + quick create, so the main dish form stays one clean screen and the
// save payload keeps sending the same variantGroups / modifierGroups / add-on links.
import { Sheet } from "./kit";
import { DishOptionsEditor } from "./DishOptionsEditor";
import { formatINR } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { AddonRecord } from "@/data/types";
import type { DishOptionGroupDto } from "@/lib/api";

export interface NewAddonState {
  name: string;
  group: string;
  price: string;
  isVeg: boolean;
}

export function DishExtrasSheet({
  open,
  onClose,
  subCategoryId,
  isVegDish,
  variants,
  modifiers,
  onOptionsChange,
  addons,
  addonsLoading,
  selectedAddons,
  onSelectedAddonsChange,
  newAddon,
  onNewAddonChange,
  creatingAddon,
  onCreateAddon,
}: {
  open: boolean;
  onClose: () => void;
  subCategoryId: string;
  isVegDish: boolean;
  variants: DishOptionGroupDto[];
  modifiers: DishOptionGroupDto[];
  onOptionsChange: (kind: "variants" | "modifiers", groups: DishOptionGroupDto[]) => void;
  addons: AddonRecord[];
  addonsLoading: boolean;
  selectedAddons: string[];
  onSelectedAddonsChange: (ids: string[]) => void;
  newAddon: NewAddonState;
  onNewAddonChange: (next: NewAddonState) => void;
  creatingAddon: boolean;
  onCreateAddon: () => void;
}) {
  const groups = new Map<string, AddonRecord[]>();
  for (const a of addons) {
    const key = a.groupName?.trim() || "Extras";
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(a);
  }
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Half / Full or Extras"
      side
      footer={
        <button
          type="button"
          onClick={onClose}
          className="w-full rounded-xl bg-foreground px-3 py-3 text-sm font-semibold text-background"
        >
          Done
        </button>
      }
    >
      <div className="space-y-4 pb-1">
        <DishOptionsEditor
          subCategoryId={subCategoryId}
          isVegDish={isVegDish}
          variants={variants}
          modifiers={modifiers}
          onChange={onOptionsChange}
        />

        <div>
          <p className="mb-1 text-xs font-semibold text-muted-foreground">Paid extras</p>
          {addonsLoading && addons.length === 0 ? (
            <p className="text-[11px] text-muted-foreground">Loading extras…</p>
          ) : addons.length === 0 ? (
            <p className="text-[11px] text-muted-foreground">No extras yet — add one below.</p>
          ) : (
            [...groups.entries()].map(([group, rows]) => (
              <div key={group} className="mb-2">
                <p className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                  {group}
                </p>
                {rows.map((a) => {
                  const checked = selectedAddons.includes(a.addonId);
                  return (
                    <button
                      key={a.addonId}
                      type="button"
                      aria-pressed={checked}
                      onClick={() =>
                        onSelectedAddonsChange(
                          checked
                            ? selectedAddons.filter((x) => x !== a.addonId)
                            : [...selectedAddons, a.addonId],
                        )
                      }
                      className="flex w-full items-center gap-2 border-b border-border py-2 text-left last:border-0"
                    >
                      <span
                        className={cn(
                          "flex h-4 w-4 shrink-0 items-center justify-center rounded border text-[10px] font-bold",
                          checked
                            ? "border-foreground bg-foreground text-background"
                            : "border-border",
                        )}
                      >
                        {checked ? "✓" : ""}
                      </span>
                      <span className="min-w-0 flex-1 truncate text-xs">{a.name}</span>
                      <span className="text-[10px] text-muted-foreground">
                        {formatINR(a.pricePaisa)}
                      </span>
                    </button>
                  );
                })}
              </div>
            ))
          )}

          <div className="rounded-xl border border-border p-2.5">
            <p className="mb-1 text-[11px] font-semibold">+ Quick Create Add-On</p>
            <div className="flex gap-2">
              <input
                value={newAddon.name}
                onChange={(e) => onNewAddonChange({ ...newAddon, name: e.target.value })}
                placeholder="Extra Cheese"
                className="min-w-0 flex-1 rounded-lg border border-border bg-card px-2 py-1.5 text-xs outline-none focus:border-info"
              />
              <input
                value={newAddon.price}
                onChange={(e) => onNewAddonChange({ ...newAddon, price: e.target.value })}
                placeholder="₹"
                type="number"
                className="w-16 rounded-lg border border-border bg-card px-2 py-1.5 text-xs outline-none focus:border-info"
              />
            </div>
            <div className="mt-2 flex items-center gap-2">
              <input
                value={newAddon.group}
                onChange={(e) => onNewAddonChange({ ...newAddon, group: e.target.value })}
                placeholder="Group (Extras)"
                className="min-w-0 flex-1 rounded-lg border border-border bg-card px-2 py-1.5 text-xs outline-none focus:border-info"
              />
              <button
                type="button"
                disabled={creatingAddon}
                onClick={onCreateAddon}
                className="rounded-lg bg-foreground px-3 py-1.5 text-[11px] font-semibold text-background disabled:opacity-50"
              >
                {creatingAddon ? "Adding…" : "Add"}
              </button>
            </div>
          </div>
        </div>
      </div>
    </Sheet>
  );
}
