"use client";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { BadgePercent, Plus, Trash2 } from "lucide-react";
import { FestivalOptins } from "@/components/sellers/FestivalOptins";
import { remote } from "@/lib/api/http";
import { useActiveStore } from "@/lib/api/hooks";

interface StoreOffer {
  couponId: string;
  code: string;
  title: string;
  storeId: string;
  valuePercent: number;
  minOrderPaisa: number;
  maxDiscountPaisa: number;
  validTill: string;
  active: boolean;
  currentUses: number;
  maxTotalUses: number;
  approvalStatus: string;
  sellerShareBps: number;
  platformShareBps: number;
  stackingPolicy: string;
  budgetCapPaisa: number;
  spentPaisa: number;
}

type Raw = Record<string, unknown>;

function mapOffer(raw: Raw): StoreOffer {
  return {
    couponId: String(raw["couponId"] ?? ""),
    code: String(raw["code"] ?? ""),
    title: String(raw["title"] ?? ""),
    storeId: String(raw["storeId"] ?? ""),
    valuePercent: Number(raw["valuePercent"] ?? 0),
    minOrderPaisa: Number(raw["minOrderPaisa"] ?? 0),
    maxDiscountPaisa: Number(raw["maxDiscountPaisa"] ?? 0),
    validTill: String(raw["validTill"] ?? ""),
    active: Boolean(raw["active"]),
    currentUses: Number(raw["currentUses"] ?? 0),
    maxTotalUses: Number(raw["maxTotalUses"] ?? 0),
    approvalStatus: String(raw["approvalStatus"] ?? ""),
    sellerShareBps: Number(raw["sellerShareBps"] ?? 10000),
    platformShareBps: Number(raw["platformShareBps"] ?? 0),
    stackingPolicy: String(raw["stackingPolicy"] ?? ""),
    budgetCapPaisa: Number(raw["budgetCapPaisa"] ?? 0),
    spentPaisa: Number(raw["spentPaisa"] ?? 0),
  };
}

const rupees = (paisa: number) => `₹${Math.round(paisa / 100)}`;

export default function SellerOffers() {
  const { activeStore } = useActiveStore();
  const [offers, setOffers] = useState<StoreOffer[]>([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await remote.get<Raw[] | { items?: Raw[] }>(`/seller/store-offers`);
      const rows = Array.isArray(data) ? data : Array.isArray(data?.items) ? data.items : [];
      setOffers(rows.map(mapOffer));
    } catch {
      setOffers([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const toggle = async (offer: StoreOffer) => {
    try {
      await remote.put(`/seller/store-offers/${encodeURIComponent(offer.couponId)}`, {
        title: offer.title,
        valuePercent: offer.valuePercent,
        maxDiscountRupees: Math.round(offer.maxDiscountPaisa / 100),
        minOrderRupees: Math.round(offer.minOrderPaisa / 100),
        validTill: offer.validTill,
        active: !offer.active,
      });
      await load();
    } catch {
      toast.error("Could not update the offer");
    }
  };

  const remove = async (offer: StoreOffer) => {
    try {
      await remote.delete(`/seller/store-offers/${encodeURIComponent(offer.couponId)}`);
      setOffers((rows) => rows.filter((o) => o.couponId !== offer.couponId));
      toast.success("Offer removed");
    } catch {
      toast.error("Could not remove the offer");
    }
  };

  return (
    <div className="space-y-6">
      <section aria-labelledby="store-offers">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 id="store-offers" className="flex items-center gap-2 text-base font-semibold text-foreground">
              <BadgePercent className="size-4 text-primary" aria-hidden />
              Store offers
            </h2>
            <p className="text-sm text-muted-foreground">Customer discounts scoped to this store.</p>
          </div>
          <button
            type="button"
            onClick={() => setCreating((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground"
          >
            <Plus className="size-4" aria-hidden /> New offer
          </button>
        </div>

        {creating && (
          <StoreOfferForm
            storeId={activeStore?.storeId ?? ""}
            onDone={() => {
              setCreating(false);
              void load();
            }}
          />
        )}

        {loading ? (
          <p className="mt-4 text-sm text-muted-foreground">Loading offers…</p>
        ) : offers.length === 0 ? (
          <p className="mt-4 text-sm text-muted-foreground">No store offers yet.</p>
        ) : (
          <ul className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {offers.map((offer) => (
              <li
                key={offer.couponId}
                className="rounded-lg border border-border bg-card p-4"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="text-sm font-semibold text-foreground">{offer.title}</p>
                    <p className="font-mono text-xs text-muted-foreground">{offer.code}</p>
                  </div>
                  <span
                    className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                      offer.approvalStatus === "ACTIVE" && offer.active
                        ? "bg-success/10 text-success"
                        : offer.approvalStatus === "REJECTED" || offer.approvalStatus === "KILLED"
                          ? "bg-destructive/10 text-destructive"
                          : "bg-muted text-muted-foreground"
                    }`}
                  >
                    {offer.approvalStatus === "PENDING_REVIEW"
                      ? "In review"
                      : offer.approvalStatus === "KILLED"
                        ? "Killed"
                        : offer.approvalStatus === "REJECTED"
                          ? "Rejected"
                          : offer.active
                            ? "Live"
                            : "Paused"}
                  </span>
                </div>
                {offer.approvalStatus === "PENDING_REVIEW" && (
                  <p className="mt-2 text-xs text-muted-foreground">
                    Waiting for admin approval before customers can see this offer.
                  </p>
                )}
                <dl className="mt-3 grid grid-cols-3 gap-2 text-center text-xs">
                  <div className="rounded-md bg-muted p-2">
                    <dt className="text-muted-foreground">Off</dt>
                    <dd className="font-semibold text-foreground">{offer.valuePercent}%</dd>
                  </div>
                  <div className="rounded-md bg-muted p-2">
                    <dt className="text-muted-foreground">Min order</dt>
                    <dd className="font-semibold text-foreground">{rupees(offer.minOrderPaisa)}</dd>
                  </div>
                  <div className="rounded-md bg-muted p-2">
                    <dt className="text-muted-foreground">Used</dt>
                    <dd className="font-semibold text-foreground">
                      {offer.currentUses}
                      {offer.maxTotalUses > 0 ? `/${offer.maxTotalUses}` : ""}
                    </dd>
                  </div>
                </dl>
                <div className="mt-2 space-y-1 text-xs text-muted-foreground">
                  <p>
                    Funding: you {Math.round(offer.sellerShareBps / 100)}% · Faazio{" "}
                    {Math.round(offer.platformShareBps / 100)}%
                    {offer.stackingPolicy ? ` · stacking: ${offer.stackingPolicy}` : ""}
                  </p>
                  {offer.budgetCapPaisa > 0 && (
                    <div>
                      <p className="tabular-nums">
                        Budget used: {rupees(offer.spentPaisa)} / {rupees(offer.budgetCapPaisa)}
                      </p>
                      <div className="mt-1 h-1.5 rounded-full bg-muted" aria-hidden>
                        <div
                          className="h-1.5 rounded-full bg-primary"
                          style={{
                            width: `${Math.min(100, Math.round((offer.spentPaisa / offer.budgetCapPaisa) * 100))}%`,
                          }}
                        />
                      </div>
                    </div>
                  )}
                </div>
                <div className="mt-3 flex items-center justify-between">
                  <button
                    type="button"
                    onClick={() => void toggle(offer)}
                    className="rounded-md border border-border px-2.5 py-1 text-xs font-medium text-foreground"
                  >
                    {offer.active ? "Pause" : "Resume"}
                  </button>
                  <button
                    type="button"
                    onClick={() => void remove(offer)}
                    aria-label={`Delete offer ${offer.title}`}
                    className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground hover:text-red-600"
                  >
                    <Trash2 className="size-3.5" aria-hidden /> Delete
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <FestivalOptins
        title="Festival campaigns"
        sub="Growth"
        intro="Pick a product, then join the live festival campaign with the discount you want to offer. Live prices change after a district admin approves the opt-in."
        sectorScoped
      />
    </div>
  );
}

function StoreOfferForm({ storeId, onDone }: { storeId: string; onDone: () => void }) {
  const [title, setTitle] = useState("");
  const [percent, setPercent] = useState(10);
  const [maxRupees, setMaxRupees] = useState(100);
  const [minRupees, setMinRupees] = useState(199);
  const [validTill, setValidTill] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      toast.error("Give the offer a name");
      return;
    }
    if (!validTill) {
      toast.error("Pick the date the offer ends");
      return;
    }
    setBusy(true);
    try {
      await remote.post("/seller/store-offers", {
        title: title.trim(),
        storeId,
        valuePercent: percent,
        maxDiscountRupees: maxRupees,
        minOrderRupees: minRupees,
        validTill: new Date(`${validTill}T23:59:59`).toISOString(),
      });
      toast.success("Offer created");
      onDone();
    } catch {
      toast.error("Could not create the offer");
    } finally {
      setBusy(false);
    }
  };

  const field = "w-full rounded-md border border-border bg-card px-2.5 py-1.5 text-sm";
  return (
    <form onSubmit={submit} className="mt-4 grid gap-3 rounded-lg border border-border bg-card p-4 sm:grid-cols-2 xl:grid-cols-5">
      <label className="text-xs font-medium text-muted-foreground sm:col-span-2 xl:col-span-1">
        Name
        <input className={field} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Monsoon 15% off" />
      </label>
      <label className="text-xs font-medium text-muted-foreground">
        % off
        <input type="number" min={1} max={90} className={field} value={percent} onChange={(e) => setPercent(Number(e.target.value))} />
      </label>
      <label className="text-xs font-medium text-muted-foreground">
        Max discount ₹
        <input type="number" min={1} className={field} value={maxRupees} onChange={(e) => setMaxRupees(Number(e.target.value))} />
      </label>
      <label className="text-xs font-medium text-muted-foreground">
        Min order ₹
        <input type="number" min={0} className={field} value={minRupees} onChange={(e) => setMinRupees(Number(e.target.value))} />
      </label>
      <label className="text-xs font-medium text-muted-foreground">
        Valid till
        <input type="date" className={field} value={validTill} onChange={(e) => setValidTill(e.target.value)} />
      </label>
      <div className="sm:col-span-2 xl:col-span-5">
        <button
          type="submit"
          disabled={busy}
          className="rounded-lg bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground disabled:opacity-60"
        >
          {busy ? "Saving…" : "Create offer"}
        </button>
      </div>
    </form>
  );
}
