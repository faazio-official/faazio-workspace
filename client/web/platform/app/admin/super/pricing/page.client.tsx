"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Bike, Loader2, RotateCcw, Save, Store } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import * as api from "@/lib/api";
import { computeBill, formatPaisa, type BillRates, type FulfillmentMode } from "@/lib/pricing/bill";

/** Every editable number, held as text so a half-typed value never becomes NaN. */
interface Draft {
  menuMarkupPct: string;
  deliveryChargePct: string;
  pickupChargePct: string;
  baseDistanceKm: string;
  baseFeePaisa: string;
  perExtraKmPaisa: string;
  rainSurgePaisa: string;
  festivalDiscountPct: string;
}

const asNumber = (text: string): number => {
  const n = Number.parseFloat(text.replace(/[^0-9.]/g, ""));
  return Number.isFinite(n) ? n : 0;
};
const rupeesToPaisa = (text: string): number => Math.round(asNumber(text) * 100);
const paisaToRupees = (paisa: number): string => (paisa % 100 === 0 ? String(paisa / 100) : (paisa / 100).toFixed(2));

const toDraft = (card: api.OrderPricingCard): Draft => ({
  menuMarkupPct: String(card.menuMarkupPct),
  deliveryChargePct: String(card.deliveryChargePct),
  pickupChargePct: String(card.pickupChargePct),
  baseDistanceKm: String(card.baseDistanceKm),
  baseFeePaisa: paisaToRupees(card.baseFeePaisa),
  perExtraKmPaisa: paisaToRupees(card.perExtraKmPaisa),
  rainSurgePaisa: paisaToRupees(card.rainSurgePaisa),
  festivalDiscountPct: String(card.festivalDiscountPct),
});

const toCard = (draft: Draft): api.OrderPricingCard => ({
  menuMarkupPct: asNumber(draft.menuMarkupPct),
  deliveryChargePct: asNumber(draft.deliveryChargePct),
  pickupChargePct: asNumber(draft.pickupChargePct),
  baseDistanceKm: asNumber(draft.baseDistanceKm),
  baseFeePaisa: rupeesToPaisa(draft.baseFeePaisa),
  perExtraKmPaisa: rupeesToPaisa(draft.perExtraKmPaisa),
  rainSurgePaisa: rupeesToPaisa(draft.rainSurgePaisa),
  festivalDiscountPct: asNumber(draft.festivalDiscountPct),
});

const toRates = (draft: Draft): BillRates => {
  const card = toCard(draft);
  return {
    menuMarkupPct: card.menuMarkupPct,
    deliveryChargePct: card.deliveryChargePct,
    pickupChargePct: card.pickupChargePct,
    rainSurgePaisa: card.rainSurgePaisa,
    festivalDiscountPct: card.festivalDiscountPct,
    baseDistanceKm: card.baseDistanceKm,
    baseFeePaisa: card.baseFeePaisa,
    perExtraKmPaisa: card.perExtraKmPaisa,
  };
};

/** One labelled number field with a unit suffix and a hint under it. */
function NumberField({
  id,
  label,
  value,
  onChange,
  unit,
  step = "any",
  hint,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (next: string) => void;
  unit: string;
  step?: string;
  hint?: string;
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id} className="text-[12px] text-muted-foreground">
        {label}
      </Label>
      <div className="relative">
        <Input
          id={id}
          type="number"
          inputMode="decimal"
          min="0"
          step={step}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="h-10 pr-9 text-[14px] tabular-nums"
        />
        <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-[12px] text-muted-foreground">
          {unit}
        </span>
      </div>
      {hint ? <p className="text-[11px] text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

/** One bill line in the phone preview: label left, amount right, hint under the label. */
function BillRow({ label, hint, value, muted }: { label: string; hint?: string; value: string; muted?: boolean }) {
  return (
    <div className="flex items-start justify-between gap-3 py-1.5">
      <div className="min-w-0">
        <p className="text-[12px] leading-4 text-statement-foreground">{label}</p>
        {hint ? <p className="text-[10px] leading-4 text-statement-muted">{hint}</p> : null}
      </div>
      <p
        className={`shrink-0 text-[12px] tabular-nums ${muted ? "text-statement-muted" : "text-statement-foreground"}`}
      >
        {value}
      </p>
    </div>
  );
}

export default function OrderPricingPage() {
  const [card, setCard] = useState<api.OrderPricingCard | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [mode, setMode] = useState<FulfillmentMode>("DELIVERY");
  const [menuRupees, setMenuRupees] = useState("200");
  const [distanceKm, setDistanceKm] = useState("1.2");
  const [couponRupees, setCouponRupees] = useState("0");

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const saved = await api.getOrderPricing();
      setCard(saved);
      setDraft(toDraft(saved));
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Could not load the pricing card.");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const dirty = useMemo(
    () => Boolean(card && draft && JSON.stringify(toCard(draft)) !== JSON.stringify({
      menuMarkupPct: card.menuMarkupPct,
      deliveryChargePct: card.deliveryChargePct,
      pickupChargePct: card.pickupChargePct,
      baseDistanceKm: card.baseDistanceKm,
      baseFeePaisa: card.baseFeePaisa,
      perExtraKmPaisa: card.perExtraKmPaisa,
      rainSurgePaisa: card.rainSurgePaisa,
      festivalDiscountPct: card.festivalDiscountPct,
    })),
    [card, draft],
  );

  const set = (key: keyof Draft) => (next: string) =>
    setDraft((prev) => (prev ? { ...prev, [key]: next } : prev));

  const bill = useMemo(
    () =>
      draft
        ? computeBill(rupeesToPaisa(menuRupees), toRates(draft), mode, asNumber(distanceKm), rupeesToPaisa(couponRupees))
        : null,
    [draft, menuRupees, mode, distanceKm, couponRupees],
  );

  const save = async () => {
    if (!draft) return;
    setSaving(true);
    try {
      const saved = await api.saveOrderPricing(toCard(draft));
      setCard(saved);
      setDraft(toDraft(saved));
      toast.success("Order pricing saved — customers now see these numbers.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save the pricing card.");
    } finally {
      setSaving(false);
    }
  };

  const reset = () => {
    if (card) setDraft(toDraft(card));
  };

  return (
    <>
      <header className="mb-7 flex flex-wrap items-end justify-between gap-x-8 gap-y-3 border-b border-border pb-5">
        <div className="max-w-[64ch]">
          <p className="mb-2 text-[10.5px] font-semibold uppercase tracking-[0.16em] text-muted-foreground">
            Rate sheet
          </p>
          <h1 className="font-display text-[30px] leading-[1.12] text-foreground">Order pricing</h1>
          <p className="mt-2 text-[13px] leading-6 text-muted-foreground">
            Every number on the customer&rsquo;s bill, in one place. The delivery card here is the same one the
            live customer quote charges, so the preview and the checkout can never disagree.
          </p>
        </div>
        <div className="flex items-center gap-2 pb-1">
          {dirty ? (
            <Button variant="ghost" size="sm" onClick={reset} disabled={saving}>
              <RotateCcw className="mr-1.5 h-3.5 w-3.5" /> Discard
            </Button>
          ) : null}
          <Button size="sm" onClick={() => void save()} disabled={saving || !dirty}>
            {saving ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Save className="mr-1.5 h-3.5 w-3.5" />}
            {dirty ? "Save card" : "Saved"}
          </Button>
        </div>
      </header>

      {loadError ? (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3">
          <p className="text-[13px] text-destructive">{loadError}</p>
          <Button variant="outline" size="sm" onClick={() => void load()}>
            Try again
          </Button>
        </div>
      ) : null}

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_360px]">
        <section className="divide-y divide-border rounded-[18px] border border-border bg-card">
          {!draft ? (
            <div className="space-y-4 p-5">
              <Skeleton className="h-28 w-full" />
              <Skeleton className="h-28 w-full" />
            </div>
          ) : (
            <>
              <div className="px-5 py-5">
                <h2 className="font-display text-[16px] text-foreground">Menu markup</h2>
                <p className="mt-1 max-w-[58ch] text-[12px] leading-5 text-muted-foreground">
                  What Faazio adds over the restaurant&apos;s own menu price. The customer sees both lines.
                </p>
                <div className="mt-4 grid gap-4 sm:grid-cols-2">
                  <NumberField
                    id="menu-markup"
                    label="Markup over restaurant menu"
                    value={draft.menuMarkupPct}
                    onChange={set("menuMarkupPct")}
                    unit="%"
                    hint={`₹200 menu → ${formatPaisa(20000 + Math.round((20000 * asNumber(draft.menuMarkupPct)) / 100))} Faazio menu`}
                  />
                </div>
              </div>

              <div className="px-5 py-5">
                <h2 className="font-display text-[16px] text-foreground">GST &amp; other charges</h2>
                <p className="mt-1 max-w-[58ch] text-[12px] leading-5 text-muted-foreground">
                  Charged on the Faazio menu price. A delivered order and a self pickup order pay different shares.
                </p>
                <div className="mt-4 grid gap-4 sm:grid-cols-2">
                  <NumberField
                    id="delivery-charge"
                    label="Delivery order"
                    value={draft.deliveryChargePct}
                    onChange={set("deliveryChargePct")}
                    unit="%"
                    hint={`₹206 menu → ${formatPaisa(Math.round((20600 * asNumber(draft.deliveryChargePct)) / 100))}`}
                  />
                  <NumberField
                    id="pickup-charge"
                    label="Self pickup order"
                    value={draft.pickupChargePct}
                    onChange={set("pickupChargePct")}
                    unit="%"
                    hint={`₹206 menu → ${formatPaisa(Math.round((20600 * asNumber(draft.pickupChargePct)) / 100))}`}
                  />
                </div>
              </div>

              <div className="px-5 py-5">
                <h2 className="font-display text-[16px] text-foreground">Delivery card</h2>
                <p className="mt-1 max-w-[58ch] text-[12px] leading-5 text-muted-foreground">
                  Shared with the live customer quote: the base fee covers the first distance, then every extra km is added.
                </p>
                <div className="mt-4 grid gap-4 sm:grid-cols-3">
                  <NumberField
                    id="base-distance"
                    label="Included distance"
                    value={draft.baseDistanceKm}
                    onChange={set("baseDistanceKm")}
                    unit="km"
                    step="0.1"
                  />
                  <NumberField
                    id="base-fee"
                    label="Base fee"
                    value={draft.baseFeePaisa}
                    onChange={set("baseFeePaisa")}
                    unit="₹"
                    step="0.5"
                  />
                  <NumberField
                    id="per-extra-km"
                    label="Each extra km"
                    value={draft.perExtraKmPaisa}
                    onChange={set("perExtraKmPaisa")}
                    unit="₹"
                    step="0.5"
                  />
                </div>
              </div>

              <div className="px-5 py-5">
                <h2 className="font-display text-[16px] text-foreground">Surge &amp; offers</h2>
                <p className="mt-1 max-w-[58ch] text-[12px] leading-5 text-muted-foreground">
                  A rain surge is added to delivered orders only; the festival offer is taken off every order.
                </p>
                <div className="mt-4 grid gap-4 sm:grid-cols-2">
                  <NumberField
                    id="rain-surge"
                    label="Rain-time surge"
                    value={draft.rainSurgePaisa}
                    onChange={set("rainSurgePaisa")}
                    unit="₹"
                    step="0.5"
                    hint="0 means no rain charge"
                  />
                  <NumberField
                    id="festival-offer"
                    label="Festival offer"
                    value={draft.festivalDiscountPct}
                    onChange={set("festivalDiscountPct")}
                    unit="%"
                    hint="Taken off the Faazio menu price"
                  />
                </div>
              </div>

              {card?.updatedAt ? (
                <p className="px-5 py-3 text-[11px] text-muted-foreground">
                  Last saved {new Date(card.updatedAt).toLocaleString("en-IN")}
                  {card.updatedBy ? ` by ${card.updatedBy}` : ""}.
                </p>
              ) : null}
            </>
          )}
        </section>

        <aside className="xl:sticky xl:top-4 xl:self-start">
          <div className="mx-auto w-full max-w-[340px] rounded-[26px] border border-border bg-card p-3 shadow-sm">
            <div className="mb-2 flex items-center justify-between px-2">
              <p className="text-[10.5px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
                Bill as the customer reads it
              </p>
              {dirty ? (
                <span className="rounded-full bg-statement-rule/60 px-2 py-0.5 text-[10px] font-medium text-statement-foreground">
                  unsaved
                </span>
              ) : null}
            </div>

            <div className="rounded-[18px] border border-statement-rule bg-statement p-3 text-statement-foreground">
              <div className="grid grid-cols-2 gap-1 rounded-full bg-statement-rule/40 p-1" aria-label="Preview mode">
                <button
                  type="button"
                  onClick={() => setMode("DELIVERY")}
                  className={`flex items-center justify-center gap-1.5 rounded-full px-3 py-1.5 text-[12px] font-medium transition-colors ${
                    mode === "DELIVERY"
                      ? "bg-statement-foreground text-statement"
                      : "text-statement-muted hover:text-statement-foreground"
                  }`}
                  aria-pressed={mode === "DELIVERY"}
                >
                  <Bike className="h-3.5 w-3.5" /> Delivery
                </button>
                <button
                  type="button"
                  onClick={() => setMode("PICKUP")}
                  className={`flex items-center justify-center gap-1.5 rounded-full px-3 py-1.5 text-[12px] font-medium transition-colors ${
                    mode === "PICKUP"
                      ? "bg-statement-foreground text-statement"
                      : "text-statement-muted hover:text-statement-foreground"
                  }`}
                  aria-pressed={mode === "PICKUP"}
                >
                  <Store className="h-3.5 w-3.5" /> Self pickup
                </button>
              </div>

              <div className="mt-3 grid grid-cols-3 gap-2">
                <div className="space-y-1">
                  <Label htmlFor="preview-menu" className="text-[10px] text-statement-muted">
                    Menu ₹
                  </Label>
                  <Input
                    id="preview-menu"
                    type="number"
                    min="0"
                    step="1"
                    value={menuRupees}
                    onChange={(e) => setMenuRupees(e.target.value)}
                    className="h-8 border-statement-rule bg-statement px-2 text-[12px] tabular-nums text-statement-foreground"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="preview-distance" className="text-[10px] text-statement-muted">
                    Distance km
                  </Label>
                  <Input
                    id="preview-distance"
                    type="number"
                    min="0"
                    step="0.1"
                    value={distanceKm}
                    onChange={(e) => setDistanceKm(e.target.value)}
                    disabled={mode === "PICKUP"}
                    className="h-8 border-statement-rule bg-statement px-2 text-[12px] tabular-nums text-statement-foreground disabled:opacity-50"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="preview-coupon" className="text-[10px] text-statement-muted">
                    Coupon ₹
                  </Label>
                  <Input
                    id="preview-coupon"
                    type="number"
                    min="0"
                    step="1"
                    value={couponRupees}
                    onChange={(e) => setCouponRupees(e.target.value)}
                    className="h-8 border-statement-rule bg-statement px-2 text-[12px] tabular-nums text-statement-foreground"
                  />
                </div>
              </div>

              <div className="mt-3">
                {bill ? (
                  <>
                    <BillRow
                      label="Restaurant menu price"
                      hint={`${bill.markupPct}% markup added next`}
                      value={formatPaisa(bill.restaurantMenuPaisa)}
                    />
                    <BillRow
                      label="Faazio menu price"
                      hint={`+${formatPaisa(bill.markupPaisa)} markup`}
                      value={formatPaisa(bill.faazioMenuPaisa)}
                    />
                    <BillRow
                      label="GST & other charges"
                      hint={`${bill.chargesPct}% of the Faazio menu price`}
                      value={formatPaisa(bill.chargesPaisa)}
                    />
                    {bill.mode === "DELIVERY" ? (
                      <BillRow
                        label={`Delivery · first ${bill.baseDistanceKm} km`}
                        value={formatPaisa(bill.baseFeePaisa)}
                      />
                    ) : null}
                    {bill.extraKmPaisa > 0 ? (
                      <BillRow
                        label="Delivery · extra distance"
                        hint={`${Math.max(0, bill.distanceKm - bill.baseDistanceKm).toFixed(1)} km × ${formatPaisa(bill.perExtraKmPaisa)}`}
                        value={formatPaisa(bill.extraKmPaisa)}
                      />
                    ) : null}
                    {bill.rainSurgePaisa > 0 ? (
                      <BillRow label="Rain-time surge" value={`+${formatPaisa(bill.rainSurgePaisa)}`} />
                    ) : null}
                    <BillRow
                      label="Festival offer"
                      hint="Taken off the Faazio menu price"
                      value={bill.festivalDiscountPaisa > 0 ? `−${formatPaisa(bill.festivalDiscountPaisa)}` : "(−)"}
                      muted={bill.festivalDiscountPaisa === 0}
                    />
                    <BillRow
                      label="Discount code"
                      value={bill.couponDiscountPaisa > 0 ? `−${formatPaisa(bill.couponDiscountPaisa)}` : "(−)"}
                      muted={bill.couponDiscountPaisa === 0}
                    />
                    <div className="mt-1 border-t border-statement-rule pt-2">
                      <div className="flex items-baseline justify-between gap-3">
                        <p className="text-[12px] text-statement-muted">Total amount</p>
                        <p className="font-display text-[22px] leading-7 tabular-nums text-statement-foreground">
                          {formatPaisa(bill.totalPaisa)}
                        </p>
                      </div>
                      <p className="mt-1 text-[11px] leading-4 text-statement-muted">
                        {formatPaisa(bill.totalPaisa)} in total for{" "}
                        {bill.mode === "DELIVERY"
                          ? `delivery over ${bill.distanceKm.toFixed(1)} km`
                          : "self pickup"}{" "}
                        — what the customer sees before paying.
                      </p>
                    </div>
                  </>
                ) : (
                  <Skeleton className="h-40 w-full" />
                )}
              </div>
            </div>
          </div>
          <p className="mx-auto mt-3 max-w-[340px] text-center text-[11px] leading-4 text-muted-foreground">
            This is the bill a customer reads before paying. Self pickup drops the delivery card and the rain surge.
          </p>
        </aside>
      </div>
    </>
  );
}
