"use client";
// Variant + modifier group editor for one dish (0234). Variants are portion choices (Half / Full,
// exactly one picked), modifiers are paid add-ons. Presets are the superadmin taxonomy facet groups
// for the dish's sub-category, applied in one tap and then fully editable.
import { useEffect, useState } from "react";
import { Loader2, Plus, X } from "lucide-react";
import { listMenuPresets, type DishOptionDto, type DishOptionGroupDto } from "@/lib/api";
import { cn } from "@/lib/utils";

const rupees = (paisa: number) => (paisa === 0 ? "" : String(paisa / 100));
const paisa = (value: string) => {
  const n = Number.parseFloat(value);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : 0;
};

interface Props {
  subCategoryId: string;
  isVegDish: boolean;
  variants: DishOptionGroupDto[];
  modifiers: DishOptionGroupDto[];
  onChange: (kind: "variants" | "modifiers", groups: DishOptionGroupDto[]) => void;
}

export function DishOptionsEditor({ subCategoryId, isVegDish, variants, modifiers, onChange }: Props) {
  const [presets, setPresets] = useState<DishOptionGroupDto[] | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    setPresets(null);
  }, [subCategoryId]);

  function loadPresets() {
    if (!subCategoryId) return;
    setLoading(true);
    listMenuPresets(subCategoryId)
      .then((rows) => setPresets(rows.filter((p) => p.options.length > 0)))
      .catch(() => setPresets([]))
      .finally(() => setLoading(false));
  }

  function applyPreset(kind: "variants" | "modifiers", preset: DishOptionGroupDto) {
    const list = kind === "variants" ? variants : modifiers;
    if (list.some((g) => g.name === preset.name)) return;
    onChange(kind, [
      ...list,
      {
        ...preset,
        id: "",
        options: preset.options.map((o, i) => ({ ...o, id: "", isDefault: kind === "variants" && i === 0 })),
      },
    ]);
    setPresets((prev) => (prev ? prev.filter((p) => p.id !== preset.id) : prev));
  }

  function patch(kind: "variants" | "modifiers", gi: number, next: DishOptionGroupDto) {
    const list = kind === "variants" ? variants : modifiers;
    onChange(kind, list.map((g, i) => (i === gi ? next : g)));
  }

  function remove(kind: "variants" | "modifiers", gi: number) {
    const list = kind === "variants" ? variants : modifiers;
    onChange(kind, list.filter((_, i) => i !== gi));
  }

  return (
    <div className="space-y-3">
      {(["variants", "modifiers"] as const).map((kind) => {
        const list = kind === "variants" ? variants : modifiers;
        const label = kind === "variants" ? "Portion variants" : "Add-on groups";
        const hint =
          kind === "variants"
            ? "Half / Full style choices — the customer picks exactly one."
            : "Extras the customer can add, each with its own price.";
        return (
          <div key={kind} className="rounded-xl border border-border bg-card p-3">
            <div className="flex items-center justify-between gap-2">
              <div>
                <p className="text-sm font-semibold">{label}</p>
                <p className="text-[10px] text-muted-foreground">{hint}</p>
              </div>
              <button
                type="button"
                onClick={() =>
                  onChange(kind, [
                    ...list,
                    {
                      id: "",
                      name: "",
                      minSelect: kind === "variants" ? 1 : 0,
                      maxSelect: 1,
                      options: [{ id: "", label: "", priceDelta: 0, isVeg: isVegDish }],
                    },
                  ])
                }
                className="inline-flex items-center gap-1 rounded-xl border border-border px-2.5 py-1.5 text-[11px] font-semibold hover:bg-muted"
              >
                <Plus className="h-3.5 w-3.5" /> Group
              </button>
            </div>

            {list.length === 0 ? (
              subCategoryId ? (
                <button
                  type="button"
                  onClick={loadPresets}
                  className="mt-2 inline-flex items-center gap-1.5 rounded-xl bg-brand-soft px-2.5 py-1.5 text-[11px] font-semibold text-brand hover:bg-brand/15"
                >
                  {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                  Browse presets for this dish type
                </button>
              ) : (
                <p className="mt-2 text-[11px] text-muted-foreground">
                  Pick a sub-category first to browse presets.
                </p>
              )
            ) : (
              <div className="mt-2 space-y-2">
                {list.map((group, gi) => (
                  <div key={gi} className="rounded-lg border border-border bg-muted/20 p-2">
                    <div className="flex items-center gap-2">
                      <input
                        value={group.name}
                        onChange={(e) => patch(kind, gi, { ...group, name: e.target.value })}
                        placeholder={kind === "variants" ? "Portion" : "Extras"}
                        maxLength={80}
                        className="min-w-0 flex-1 rounded-lg border border-border bg-card px-2 py-1.5 text-sm outline-none focus:border-info"
                      />
                      {kind === "variants" ? (
                        <span className="whitespace-nowrap text-[10px] text-muted-foreground">
                          pick 1 of {group.options.length}
                        </span>
                      ) : (
                        <span className="flex items-center gap-1 whitespace-nowrap text-[10px] text-muted-foreground">
                          min
                          <input
                            type="number"
                            min={0}
                            max={group.options.length}
                            value={group.minSelect}
                            onChange={(e) =>
                              patch(kind, gi, {
                                ...group,
                                minSelect: Math.max(0, Number.parseInt(e.target.value) || 0),
                              })
                            }
                            className="w-10 rounded border border-border bg-card px-1 py-0.5 text-center"
                          />
                          max
                          <input
                            type="number"
                            min={group.minSelect}
                            max={group.options.length}
                            value={group.maxSelect}
                            onChange={(e) =>
                              patch(kind, gi, {
                                ...group,
                                maxSelect: Math.max(group.minSelect, Number.parseInt(e.target.value) || 0),
                              })
                            }
                            className="w-10 rounded border border-border bg-card px-1 py-0.5 text-center"
                          />
                        </span>
                      )}
                      <button
                        type="button"
                        aria-label="Remove group"
                        onClick={() => remove(kind, gi)}
                        className="rounded-lg p-1 text-muted-foreground hover:bg-muted"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </div>
                    <div className="mt-1.5 space-y-1">
                      {group.options.map((opt, oi) => (
                        <div key={oi} className="flex items-center gap-1.5">
                          <input
                            value={opt.label}
                            onChange={(e) =>
                              patch(kind, gi, {
                                ...group,
                                options: group.options.map((o, i) =>
                                  i === oi ? { ...o, label: e.target.value } : o,
                                ),
                              })
                            }
                            placeholder={kind === "variants" ? "Full" : "Extra cheese"}
                            maxLength={80}
                            className="min-w-0 flex-1 rounded-lg border border-border bg-card px-2 py-1 text-[13px] outline-none focus:border-info"
                          />
                          <div className="flex items-center gap-0.5 text-[11px] text-muted-foreground">
                            ₹
                            <input
                              type="number"
                              step="0.01"
                              value={rupees(opt.priceDelta)}
                              onChange={(e) =>
                                patch(kind, gi, {
                                  ...group,
                                  options: group.options.map((o, i) =>
                                    i === oi ? { ...o, priceDelta: paisa(e.target.value) } : o,
                                  ),
                                })
                              }
                              placeholder="0"
                              className="w-14 rounded border border-border bg-card px-1 py-1 text-right tabular-nums outline-none focus:border-info"
                            />
                          </div>
                          {kind === "modifiers" ? (
                            <button
                              type="button"
                              aria-label={opt.isVeg ? "Veg add-on" : "Non-veg add-on"}
                              onClick={() =>
                                patch(kind, gi, {
                                  ...group,
                                  options: group.options.map((o, i) =>
                                    i === oi ? { ...o, isVeg: !o.isVeg } : o,
                                  ),
                                })
                              }
                              title={opt.isVeg ? "Veg" : "Non-veg"}
                              className={cn(
                                "flex h-4 w-4 shrink-0 items-center justify-center rounded-sm border-2",
                                opt.isVeg ? "border-success" : "border-red-600",
                              )}
                            >
                              <span
                                className={cn(
                                  "h-1.5 w-1.5 rounded-full",
                                  opt.isVeg ? "bg-success" : "bg-red-600",
                                )}
                              />
                            </button>
                          ) : (
                            <button
                              type="button"
                              aria-label={opt.isDefault ? "Default portion" : "Set as default"}
                              onClick={() =>
                                patch(kind, gi, {
                                  ...group,
                                  options: group.options.map((o, i) =>
                                    i === oi ? { ...o, isDefault: !o.isDefault } : { ...o, isDefault: false },
                                  ),
                                })
                              }
                              title={opt.isDefault ? "Default portion" : "Mark as default"}
                              className={cn(
                                "rounded-full px-1.5 py-0.5 text-[9px] font-bold uppercase",
                                opt.isDefault
                                  ? "bg-foreground text-background"
                                  : "bg-muted text-muted-foreground",
                              )}
                            >
                              Def
                            </button>
                          )}
                          <button
                            type="button"
                            aria-label="Remove option"
                            onClick={() =>
                              patch(kind, gi, {
                                ...group,
                                options: group.options.filter((_, i) => i !== oi),
                              })
                            }
                            className="rounded p-0.5 text-muted-foreground hover:bg-muted"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </div>
                      ))}
                      <button
                        type="button"
                        onClick={() =>
                          patch(kind, gi, {
                            ...group,
                            maxSelect: kind === "variants" ? 1 : Math.max(group.maxSelect, group.options.length + 1),
                            options: [...group.options, { id: "", label: "", priceDelta: 0, isVeg: isVegDish }],
                          })
                        }
                        className="inline-flex items-center gap-1 text-[11px] font-semibold text-info hover:underline"
                      >
                        <Plus className="h-3 w-3" /> Option
                      </button>
                    </div>
                  </div>
                ))}
                {subCategoryId ? (
                  <button
                    type="button"
                    onClick={loadPresets}
                    className="text-[11px] font-semibold text-brand hover:underline"
                  >
                    {loading ? "Loading presets…" : "Browse presets"}
                  </button>
                ) : null}
              </div>
            )}

            {/* Preset rail: one chip per unused facet group of this dish type. */}
            {presets && presets.length > 0 ? (
              <div className="mt-2 flex flex-wrap gap-1.5 border-t border-border pt-2">
                {presets
                  .filter((p) => (p.required ? !list.some((g) => g.name === p.name) : true))
                  .map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => applyPreset(p.required ? "variants" : "modifiers", p)}
                      className="rounded-full border border-brand/40 bg-brand-soft px-2.5 py-1 text-[11px] font-semibold text-brand hover:bg-brand/15"
                    >
                      + {p.name} ({p.options.length})
                    </button>
                  ))}
              </div>
            ) : null}
            {presets && presets.length === 0 ? (
              <p className="mt-2 text-[10px] text-muted-foreground">
                No presets are defined for this dish type yet.
              </p>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

export type { DishOptionDto };
