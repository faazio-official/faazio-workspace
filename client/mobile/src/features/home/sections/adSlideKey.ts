/**
 * Stable list keys for the sponsored carousel cards. The ad plane always ships `slotId`; a shelf
 * compiled from the SDUI document has no slot, so fall back to the product id, then to the position —
 * and disambiguate a repeated id — so React never sees an undefined or duplicate key.
 */
export function adSlideKeys(ads: ReadonlyArray<{ id?: string; slotId?: string }>): string[] {
  const seen = new Set<string>();
  return ads.map((ad, index) => {
    const base = ad.slotId?.trim() || ad.id?.trim() || `slot-${index}`;
    const key = seen.has(base) ? `${base}#${index}` : base;
    seen.add(key);
    return key;
  });
}
