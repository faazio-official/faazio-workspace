// One product is one listing with N options (sizes/shades/packs), all sharing a
// `variant_group_id`. The seller console must fold those option rows into a single card — the same
// fold every seller surface (Products, Inventory) uses, so "Ghee 250 g" and "Ghee 500 g" never
// appear as two unrelated products.
import type { ProductStatus } from "@/data/types";

/** The variant columns every `catalog.products` row exposes (seller row, stock row, edit form). */
export interface VariantFields {
  productId: string;
  variantGroupId?: string | undefined;
  variantLabel?: string | undefined;
  variantOrder?: number | undefined;
  unit?: string | undefined;
  status: ProductStatus;
}

/** A row's group key: the shared variant group, or its own id for a single-option product. */
export function groupKeyOf(item: VariantFields): string {
  return item.variantGroupId || item.productId;
}

/** The pack label the console shows for one option ("500 g", "32 GB", or a neutral "Pack"). */
export function packLabelOf(item: VariantFields): string {
  return item.variantLabel || item.unit || "Pack";
}

/**
 * The review status one folded product shows, most urgent first: a single rejected pack makes the
 * whole listing read REJECTED; otherwise CHANGES_REQUESTED > PENDING_REVIEW > DRAFT; an all-ACTIVE
 * group is ACTIVE and anything else (DELISTED, or a mix) is DELISTED.
 */
export function groupStatusOf(statuses: readonly ProductStatus[]): ProductStatus {
  for (const status of ["REJECTED", "CHANGES_REQUESTED", "PENDING_REVIEW", "DRAFT"] as const) {
    if (statuses.includes(status)) return status;
  }
  return statuses.length > 0 && statuses.every((s) => s === "ACTIVE") ? "ACTIVE" : "DELISTED";
}

export interface VariantGroup<T> {
  /** Stable key for the folded card: its `variant_group_id`, or the singleton's product id. */
  key: string;
  /** Every option in the group, ordered by `variantOrder` then pack label. */
  options: T[];
  /** The option a group action (Edit, Delete, add another size) targets. */
  primary: T;
  multi: boolean;
  /** True when every option is sellable (the caller's own availability predicate). */
  inStock: boolean;
  /** Aggregated review status of the options. */
  status: ProductStatus;
}

/**
 * Folds option rows into product groups keyed by `groupKeyOf`. `fieldsOf` reads the variant columns
 * off the caller's row shape (a `ProductRecord`, a stock row, …) and `isUsable` supplies the
 * availability the group should aggregate (defaults to true for surfaces with no stock switch).
 */
export function foldGroups<T>(
  list: T[],
  fieldsOf: (item: T) => VariantFields,
  isUsable: (item: T) => boolean = () => true,
): VariantGroup<T>[] {
  const map = new Map<string, T[]>();
  for (const item of list) {
    const key = groupKeyOf(fieldsOf(item));
    const at = map.get(key);
    if (at) at.push(item);
    else map.set(key, [item]);
  }
  return Array.from(map.entries()).map(([key, options]) => {
    const sorted = options
      .slice()
      .sort(
        (a, b) =>
          (fieldsOf(a).variantOrder ?? 0) - (fieldsOf(b).variantOrder ?? 0) ||
          packLabelOf(fieldsOf(a)).localeCompare(packLabelOf(fieldsOf(b))),
      );
    return {
      key,
      options: sorted,
      primary: sorted[0] as T,
      multi: sorted.length > 1,
      inStock: sorted.every((item) => isUsable(item)),
      status: groupStatusOf(sorted.map((item) => fieldsOf(item).status)),
    };
  });
}
