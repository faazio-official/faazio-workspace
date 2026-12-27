import type { ProductStatus } from "@/data/types";

/**
 * One catalog.products row viewed as a variant option. `ProductRecord` satisfies this shape
 * directly, so a seller console slice can be folded without a projection step.
 */
export interface VariantOptionView {
  productId: string;
  variantGroupId?: string | undefined;
  variantLabel?: string | undefined;
  variantOrder?: number | undefined;
  /** Derived display pack size ("500 g"); the fallback label when no variantLabel was written. */
  unit?: string | undefined;
  status?: ProductStatus | undefined;
}

export interface VariantGroup<T> {
  key: string;
  /** Options in variantOrder (then label) order; `primary` is the first. */
  options: T[];
  primary: T;
  multi: boolean;
  /** True when every option is orderable — the card's single availability fact. */
  inStock: boolean;
  /** Aggregated moderation state; see `groupStatusOf`. */
  status: ProductStatus | undefined;
  /** Pack labels in the same order as `options` ("250 g · 500 g"). */
  labels: string[];
}

/** Siblings share a variant_group_id; a standalone listing is its own group. */
export function groupKeyOf(option: VariantOptionView): string {
  return option.variantGroupId || option.productId;
}

export function packLabelOf(option: VariantOptionView): string {
  return option.variantLabel || option.unit || "Pack";
}

/** A group is only as healthy as its worst option — one rejected pack fails the whole card. */
const STATUS_PRECEDENCE: readonly ProductStatus[] = [
  "REJECTED",
  "CHANGES_REQUESTED",
  "PENDING_REVIEW",
  "DRAFT",
];

/**
 * Aggregated moderation state for a folded group:
 * REJECTED > CHANGES_REQUESTED > PENDING_REVIEW > DRAFT > ACTIVE (every option) > DELISTED.
 * A group can genuinely hold mixed states, so the card must never read `options[0]` and call it
 * the product's status.
 */
export function groupStatusOf(options: readonly VariantOptionView[]): ProductStatus | undefined {
  if (options.length === 0) return undefined;
  for (const status of STATUS_PRECEDENCE) {
    if (options.some((o) => o.status === status)) return status;
  }
  return options.every((o) => o.status === "ACTIVE") ? "ACTIVE" : "DELISTED";
}

/**
 * Folds a flat option list into one group per product, sorted the way the console shows them.
 * `usable` is the caller's availability fact (stock, expiry, …); every option must pass for the
 * group to count as in stock.
 */
export function foldGroups<T>(
  list: readonly T[],
  optionOf: (item: T) => VariantOptionView,
  usable: (item: T) => boolean = () => true,
): VariantGroup<T>[] {
  const map = new Map<string, T[]>();
  for (const item of list) {
    const key = groupKeyOf(optionOf(item));
    const at = map.get(key);
    if (at) at.push(item);
    else map.set(key, [item]);
  }
  return Array.from(map.entries()).map(([key, items]) => {
    const sorted = items
      .slice()
      .sort(
        (a, b) =>
          (optionOf(a).variantOrder ?? 0) - (optionOf(b).variantOrder ?? 0) ||
          packLabelOf(optionOf(a)).localeCompare(packLabelOf(optionOf(b))),
      );
    const views = sorted.map(optionOf);
    return {
      key,
      options: sorted,
      primary: sorted[0] as T,
      multi: sorted.length > 1,
      inStock: sorted.every((item) => usable(item)),
      status: groupStatusOf(views),
      labels: views.map(packLabelOf),
    };
  });
}
