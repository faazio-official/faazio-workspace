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
      const rows = await remote.get<Raw[]>(`/seller/store-offers`);
      setOffers((Array.isArray(rows) ? rows : []).map(mapOffer));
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
            <h2 id="store-offers" className="flex items-center gap-2 text-base font-semibold text-[var(--heading)]">
              <BadgePercent className="size-4 text-[var(--accent)]" aria-hidden />
              Store offers
            </h2>
            <p className="text-sm text-[var(--muted)]">Customer discounts scoped to this store.</p>
          </div>
          <button
            type="button"
            onClick={() => setCreating((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-[var(--radius)] bg-[var(--accent)] px-3 py-1.5 text-sm font-medium text-white"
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
          <p className="mt-4 text-sm text-[var(--muted)]">Loading offers…</p>
        ) : offers.length === 0 ? (
          <p className="mt-4 text-sm text-[var(--muted)]">No store offers yet.</p>
        ) : (
          <ul className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {offers.map((offer) => (
              <li
                key={offer.couponId}
                className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--card)] p-4"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="text-sm font-semibold text-[var(--heading)]">{offer.title}</p>
                    <p className="font-mono text-xs text-[var(--muted)]">{offer.code}</p>
                  </div>
                  <span
                    className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                      offer.active
                        ? "bg-[var(--accent-soft,rgba(14,124,91,.12))] text-[var(--accent)]"
                        : "bg-[var(--border)] text-[var(--muted)]"
                    }`}
                  >
                    {offer.active ? "Live" : "Paused"}
                  </span>
                </div>
                <dl className="mt-3 grid grid-cols-3 gap-2 text-center text-xs">
                  <div className="rounded-md bg-[var(--bg,#F7F8FA)] p-2">
                    <dt className="text-[var(--muted)]">Off</dt>
                    <dd className="font-semibold text-[var(--heading)]">{offer.valuePercent}%</dd>
                  </div>
                  <div className="rounded-md bg-[var(--bg,#F7F8FA)] p-2">
                    <dt className="text-[var(--muted)]">Min order</dt>
                    <dd className="font-semibold text-[var(--heading)]">{rupees(offer.minOrderPaisa)}</dd>
                  </div>
                  <div className="rounded-md bg-[var(--bg,#F7F8FA)] p-2">
                    <dt className="text-[var(--muted)]">Used</dt>
                    <dd className="font-semibold text-[var(--heading)]">
                      {offer.currentUses}
                      {offer.maxTotalUses > 0 ? `/${offer.maxTotalUses}` : ""}
                    </dd>
                  </div>
                </dl>
                <div className="mt-3 flex items-center justify-between">
                  <button
                    type="button"
                    onClick={() => void toggle(offer)}
                    className="rounded-md border border-[var(--border)] px-2.5 py-1 text-xs font-medium text-[var(--heading)]"
                  >
                    {offer.active ? "Pause" : "Resume"}
                  </button>
                  <button
                    type="button"
                    onClick={() => void remove(offer)}
                    aria-label={`Delete offer ${offer.title}`}
                    className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-[var(--muted)] hover:text-red-600"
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
    setBusy(true);
    try {
      await remote.post("/seller/store-offers", {
        title: title.trim(),
        storeId,
        valuePercent: percent,
        maxDiscountRupees: maxRupees,
        minOrderRupees: minRupees,
        validTill,
      });
      toast.success("Offer created");
      onDone();
    } catch {
      toast.error("Could not create the offer");
    } finally {
      setBusy(false);
    }
  };

  const field = "w-full rounded-md border border-[var(--border)] bg-white px-2.5 py-1.5 text-sm";
  return (
    <form onSubmit={submit} className="mt-4 grid gap-3 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--card)] p-4 sm:grid-cols-2 xl:grid-cols-5">
      <label className="text-xs font-medium text-[var(--muted)] sm:col-span-2 xl:col-span-1">
        Name
        <input className={field} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Monsoon 15% off" />
      </label>
      <label className="text-xs font-medium text-[var(--muted)]">
        % off
        <input type="number" min={1} max={90} className={field} value={percent} onChange={(e) => setPercent(Number(e.target.value))} />
      </label>
      <label className="text-xs font-medium text-[var(--muted)]">
        Max discount ₹
        <input type="number" min={1} className={field} value={maxRupees} onChange={(e) => setMaxRupees(Number(e.target.value))} />
      </label>
      <label className="text-xs font-medium text-[var(--muted)]">
        Min order ₹
        <input type="number" min={0} className={field} value={minRupees} onChange={(e) => setMinRupees(Number(e.target.value))} />
      </label>
      <label className="text-xs font-medium text-[var(--muted)]">
        Valid till
        <input type="date" className={field} value={validTill} onChange={(e) => setValidTill(e.target.value)} />
      </label>
      <div className="sm:col-span-2 xl:col-span-5">
        <button
          type="submit"
          disabled={busy}
          className="rounded-[var(--radius)] bg-[var(--accent)] px-3 py-1.5 text-sm font-medium text-white disabled:opacity-60"
        >
          {busy ? "Saving…" : "Create offer"}
        </button>
      </div>
    </form>
  );
}
