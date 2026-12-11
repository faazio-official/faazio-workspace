"use client";
import { useMemo, useState } from "react";
import { Check, ImageOff, Megaphone, Pencil, Plus, Search } from "lucide-react";
import { toast } from "sonner";
import { HubHeader } from "@/components/sellers/shells";
import { Card, EmptyState, PrimaryButton, TextField, Sheet as PhoneSheet } from "@/components/sellers/kit";
import { useIsDesktop } from "@/components/sellers/useIsDesktop";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { formatINR, formatNumber } from "@/lib/format";
import { productImage } from "@/lib/media/productImages";
import type { ProductRecord } from "@/data/types";
import {
  createAdOrder,
  patchAdOrder,
  setAdOrderStatus,
  type AdCampaignInput,
  type AdOrder,
} from "@/lib/api";
import { usePortalStore } from "@/lib/api/store";
import { useAdOrders, useAdRateCard, useAdSummary, useProducts, useSellerScope } from "@/lib/api/hooks";

/** Status pill copy: the engine's own four states plus the budget-exhausted one. */
const STATUS_PILL: Record<string, string> = {
  ACTIVE: "bg-success-soft text-success",
  SCHEDULED: "bg-info-soft text-info",
  PAUSED: "bg-warning-soft text-warning",
  EXHAUSTED: "bg-brand-soft text-brand",
  ENDED: "bg-muted text-muted-foreground",
};

const BUDGET_CHIPS = [500, 1000, 2500];

function toPaisa(rupees: string): number {
  const n = Number(rupees);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.round(n * 100);
}

/** "Now" for a running campaign, otherwise the authored window ("12 Dec – 18 Dec"). */
function scheduleLabel(order: AdOrder): string {
  const start = new Date(order.startsAt);
  const end = order.endsAt ? new Date(order.endsAt) : null;
  const day = (d: Date) => d.toLocaleDateString("en-IN", { day: "2-digit", month: "short" });
  if (!end) return `Now · from ${day(start)}`;
  return `${day(start)} – ${day(end)}`;
}

function SellerAds() {
  const { sellerId, activeStore } = useSellerScope();
  const session = usePortalStore((s) => s.session);
  const ordersRead = useAdOrders(sellerId);
  const summaryRead = useAdSummary(sellerId);
  const rates = useAdRateCard().data ?? [];
  const products = useProducts({ sellerId, storeId: activeStore?.storeId ?? undefined });
  const orders = useMemo(() => ordersRead.data ?? [], [ordersRead.data]);

  const sector = activeStore?.sector ?? "MART";
  const district = session?.districtCode ?? "";
  const rateFor = (sectorId: string): number => {
    const exact = rates.find((r) => r.placement === "SECTOR_RAIL" && r.sector === sectorId && r.isActive);
    const any = rates.find((r) => r.placement === "SECTOR_RAIL" && r.sector === "" && r.isActive);
    return exact?.cpcPaisa ?? any?.cpcPaisa ?? (sectorId === "MART" ? 200 : 400);
  };
  const cpcPaisa = rateFor(sector);

  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<AdOrder | null>(null);
  const [tab, setTab] = useState<"current" | "upcoming">("current");

  const current = orders.filter((o) => o.status === "ACTIVE" || o.status === "PAUSED" || o.status === "EXHAUSTED");
  const upcoming = orders.filter((o) => o.status === "SCHEDULED");
  const rows = tab === "current" ? current : upcoming;

  const activeCount = orders.filter((o) => o.status === "ACTIVE").length;
  const views = orders.reduce((t, o) => t + o.views, 0);
  const clicks = orders.reduce((t, o) => t + o.clicks, 0);
  const deducted = summaryRead.data?.spendPaisa ?? orders.reduce((t, o) => t + o.spentPaisa, 0);

  const openCreate = () => {
    setEditing(null);
    setOpen(true);
  };
  const openEdit = (order: AdOrder) => {
    setEditing(order);
    setOpen(true);
  };

  const setStatus = async (order: AdOrder, status: string) => {
    try {
      await setAdOrderStatus(order.orderId, status);
      await ordersRead.refresh();
      toast.success(status === "ACTIVE" ? "Campaign continued" : `Campaign ${status.toLowerCase()}`);
    } catch {
      toast.error("Couldn't update the campaign");
    }
  };

  return (
    <>
      <HubHeader />
      <div className="space-y-3 px-4 pt-3 pb-10">
        <div className="grid grid-cols-4 gap-2">
          {[
            { label: "Active", value: formatNumber(activeCount) },
            { label: "Views", value: formatNumber(views) },
            { label: "Clicks", value: formatNumber(clicks) },
            { label: "Sales deducted", value: formatINR(deducted) },
          ].map((kpi) => (
            <Card key={kpi.label} className="px-2 py-2">
              <p className="text-[10px] text-muted-foreground">{kpi.label}</p>
              <p className="num text-sm font-extrabold">{kpi.value}</p>
            </Card>
          ))}
        </div>

        <div className="flex items-center justify-between">
          <div className="grid grid-cols-2 gap-1 rounded-xl border border-border bg-muted/40 p-1">
            {(["current", "upcoming"] as const).map((key) => (
              <button
                key={key}
                type="button"
                onClick={() => setTab(key)}
                className={cn(
                  "rounded-lg px-3 py-1.5 text-[11px] font-semibold capitalize transition-colors",
                  tab === key ? "bg-card text-foreground shadow-sm" : "text-muted-foreground",
                )}
              >
                {key}
              </button>
            ))}
          </div>
          <PrimaryButton onClick={openCreate}>
            <span className="inline-flex items-center gap-1">
              <Plus className="h-3.5 w-3.5" /> Create campaign
            </span>
          </PrimaryButton>
        </div>

        {rows.length === 0 ? (
          <EmptyState
            icon={<Megaphone className="h-10 w-10" strokeWidth={1.2} />}
            text={tab === "current" ? "No running campaigns" : "No scheduled campaigns"}
          />
        ) : (
          <div className="space-y-2">
            {rows.map((order) => (
              <Card key={order.orderId} className="p-3">
                <div className="flex items-start gap-2">
                  <div className="flex -space-x-2">
                    {order.items.slice(0, 3).map((item) => {
                      const image = productImage({ imageUrl: item.imageUrl } as ProductRecord);
                      return (
                        <span
                          key={item.slotId}
                          className="flex h-8 w-8 items-center justify-center overflow-hidden rounded-lg border border-card bg-muted"
                        >
                          {image ? (
                            <img src={image} alt="" className="h-full w-full object-cover" />
                          ) : item.emoji ? (
                            <span className="text-sm">{item.emoji}</span>
                          ) : (
                            <ImageOff className="h-3.5 w-3.5 text-muted-foreground" />
                          )}
                        </span>
                      );
                    })}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-bold">
                      {order.title || order.items[0]?.name || "Campaign"}
                      {order.items.length > 1 ? ` +${order.items.length - 1}` : ""}
                    </p>
                    <p className="truncate text-[10px] text-muted-foreground">
                      {scheduleLabel(order)} · {order.districtCodes[0] ?? district ?? "—"}
                    </p>
                  </div>
                  <span
                    className={cn(
                      "shrink-0 rounded px-1.5 py-0.5 text-[9px] font-bold uppercase",
                      STATUS_PILL[order.status] ?? "bg-muted text-muted-foreground",
                    )}
                  >
                    {order.status}
                  </span>
                </div>

                <div className="mt-2">
                  <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                    <div
                      className="h-full rounded-full bg-brand"
                      style={{
                        width: `${Math.min(100, order.budgetPaisa ? (order.spentPaisa / order.budgetPaisa) * 100 : 0)}%`,
                      }}
                    />
                  </div>
                  <div className="mt-1 flex items-center justify-between text-[10px] text-muted-foreground">
                    <span className="num">
                      {formatINR(order.spentPaisa)} / {formatINR(order.budgetPaisa)}
                    </span>
                    <span className="num">
                      {formatNumber(order.views)} · {formatNumber(order.clicks)} ·{" "}
                      {formatNumber(order.ordersAttributed)}
                    </span>
                  </div>
                </div>

                <div className="mt-2 flex items-center justify-end gap-3 text-[11px] font-semibold">
                  {order.status === "ACTIVE" ? (
                    <button type="button" className="text-warning" onClick={() => void setStatus(order, "PAUSED")}>
                      Pause
                    </button>
                  ) : null}
                  {order.status === "PAUSED" || order.status === "SCHEDULED" ? (
                    <button type="button" className="text-success" onClick={() => void setStatus(order, "ACTIVE")}>
                      Continue
                    </button>
                  ) : null}
                  <button type="button" className="inline-flex items-center gap-1 text-info" onClick={() => openEdit(order)}>
                    <Pencil className="h-3 w-3" /> Edit
                  </button>
                  {order.status !== "ENDED" ? (
                    <button type="button" className="text-brand" onClick={() => void setStatus(order, "ENDED")}>
                      End
                    </button>
                  ) : null}
                </div>
              </Card>
            ))}
          </div>
        )}
      </div>

      <CampaignDrawer
        open={open}
        onClose={() => setOpen(false)}
        editing={editing}
        products={products.filter((p) => p.status === "ACTIVE")}
        sector={sector}
        cpcPaisa={cpcPaisa}
        district={district}
        onSaved={async () => {
          await Promise.all([ordersRead.refresh(), summaryRead.refresh()]);
          setOpen(false);
        }}
      />
    </>
  );
}

interface CampaignDrawerProps {
  open: boolean;
  onClose: () => void;
  editing: AdOrder | null;
  products: ProductRecord[];
  sector: string;
  cpcPaisa: number;
  district: string;
  onSaved: () => Promise<void>;
}

/**
 * The one campaign drawer: pick items, confirm the schedule/district, set a budget. Three inputs,
 * no wallet and no placement choice — the billed clicks are deducted from the sales payout.
 */
function CampaignDrawer({
  open,
  onClose,
  editing,
  products,
  sector,
  cpcPaisa,
  district,
  onSaved,
}: CampaignDrawerProps) {
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [budget, setBudget] = useState("1000");
  const [launchNow, setLaunchNow] = useState(true);
  const [startsAt, setStartsAt] = useState("");
  const [endsAt, setEndsAt] = useState("");
  const [busy, setBusy] = useState(false);
  const desktop = useIsDesktop();

  // A fresh drawer reads the campaign being edited (or the launch defaults) once it opens.
  const [seeded, setSeeded] = useState<string | null>(null);
  const seedKey = editing?.orderId ?? "new";
  if (open && seeded !== seedKey) {
    setSeeded(seedKey);
    setPicked(editing ? editing.items.map((i) => i.productId) : []);
    setBudget(editing ? String(Math.round(editing.budgetPaisa / 100)) : "1000");
    const scheduled = Boolean(editing && editing.status === "SCHEDULED");
    setLaunchNow(!scheduled);
    setStartsAt(editing ? editing.startsAt.slice(0, 10) : "");
    setEndsAt(editing?.endsAt ? editing.endsAt.slice(0, 10) : "");
    setQuery("");
  }

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return products
      .filter((p) => (q ? p.name.toLowerCase().includes(q) : true))
      .slice(0, 60);
  }, [products, query]);

  const budgetPaisa = toPaisa(budget);
  const estimatedClicks = cpcPaisa > 0 ? Math.floor(budgetPaisa / cpcPaisa) : 0;

  const toggle = (id: string) =>
    setPicked((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));

  const save = async () => {
    if (picked.length === 0) {
      toast.error("Pick at least one item");
      return;
    }
    if (budgetPaisa < 100) {
      toast.error("Set a campaign budget");
      return;
    }
    const input: AdCampaignInput = {
      title: editing?.title,
      budgetPaisa,
      itemIds: picked,
      ...(launchNow ? {} : { startsAt: `${startsAt}T00:00:00+05:30` }),
      ...(!launchNow && endsAt ? { endsAt: `${endsAt}T23:59:59+05:30` } : {}),
    };
    setBusy(true);
    try {
      if (editing) await patchAdOrder(editing.orderId, input);
      else await createAdOrder(input);
      toast.success(editing ? "Campaign updated" : "Campaign launched");
      await onSaved();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't save the campaign");
    } finally {
      setBusy(false);
    }
  };

  const fields = (
    <div className="space-y-4">
      <section className="space-y-2">
        <p className="text-xs font-bold">Items ({picked.length})</p>
        <div className="flex items-center gap-2 rounded-xl border border-border px-2.5 py-2">
          <Search className="h-4 w-4 text-muted-foreground" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search your items"
            className="w-full bg-transparent text-[16px] outline-none md:text-sm"
          />
        </div>
        <div className="max-h-64 space-y-1 overflow-y-auto">
          {visible.map((p) => {
            const selected = picked.includes(p.productId);
            const image = productImage(p);
            return (
              <button
                key={p.productId}
                type="button"
                onClick={() => toggle(p.productId)}
                className={cn(
                  "flex w-full items-center gap-2 rounded-xl border px-2 py-1.5 text-left",
                  selected ? "border-brand bg-brand-soft/40" : "border-border",
                )}
              >
                <span className="flex h-8 w-8 items-center justify-center overflow-hidden rounded-lg bg-muted">
                  {image ? (
                    <img src={image} alt="" className="h-full w-full object-cover" />
                  ) : p.emoji ? (
                    <span className="text-sm">{p.emoji}</span>
                  ) : (
                    <ImageOff className="h-3.5 w-3.5 text-muted-foreground" />
                  )}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[12px] font-semibold">{p.name}</span>
                  <span className="block truncate text-[10px] text-muted-foreground">
                    {p.category || "—"} · {formatINR(cpcPaisa)}/click
                  </span>
                </span>
                {selected ? <Check className="h-4 w-4 text-brand" /> : null}
              </button>
            );
          })}
          {visible.length === 0 ? (
            <p className="py-4 text-center text-[11px] text-muted-foreground">No live items</p>
          ) : null}
        </div>
      </section>

      <section className="space-y-2">
        <p className="text-xs font-bold">Schedule & district</p>
        <div className="flex items-center justify-between rounded-xl border border-border px-2.5 py-2">
          <span className="text-[11px] font-semibold">{district || "—"}</span>
          <span className="text-[10px] text-muted-foreground">Runs during item & store hours</span>
        </div>
        <div className="grid grid-cols-2 gap-1 rounded-xl border border-border bg-muted/40 p-1">
          {[
            { key: true, label: "Launch now" },
            { key: false, label: "Schedule dates" },
          ].map((option) => (
            <button
              key={String(option.key)}
              type="button"
              onClick={() => setLaunchNow(option.key)}
              className={cn(
                "rounded-lg px-2 py-1.5 text-[11px] font-semibold",
                launchNow === option.key ? "bg-card text-foreground shadow-sm" : "text-muted-foreground",
              )}
            >
              {option.label}
            </button>
          ))}
        </div>
        {!launchNow ? (
          <div className="grid grid-cols-2 gap-2">
            <TextField label="Starts" type="date" value={startsAt} onChange={setStartsAt} />
            <TextField label="Ends (optional)" type="date" value={endsAt} onChange={setEndsAt} />
          </div>
        ) : null}
      </section>

      <section className="space-y-2">
        <p className="text-xs font-bold">Campaign budget</p>
        <TextField label="Budget (₹)" type="number" value={budget} onChange={setBudget} />
        <div className="flex gap-2">
          {BUDGET_CHIPS.map((amount) => (
            <button
              key={amount}
              type="button"
              onClick={() => setBudget(String(amount))}
              className={cn(
                "flex-1 rounded-xl border px-2 py-1.5 text-[11px] font-semibold",
                Number(budget) === amount ? "border-brand bg-brand-soft text-brand" : "border-border",
              )}
            >
              ₹{amount}
            </button>
          ))}
        </div>
        <p className="text-[11px] text-muted-foreground">
          Deducted from sales payouts · Est. ~{formatNumber(estimatedClicks)} clicks
        </p>
      </section>
    </div>
  );

  const action = (
    <PrimaryButton className="w-full" disabled={busy} onClick={() => void save()}>
      {busy ? "Saving…" : editing ? "Save & relaunch" : "Launch campaign"}
    </PrimaryButton>
  );

  // Phones get the bottom sheet with the action pinned in its footer, so the budget field and the
  // Launch button stay above the keyboard; a wide screen keeps the campaign side drawer.
  if (!desktop) {
    return (
      <PhoneSheet
        open={open}
        onClose={onClose}
        title={editing ? "Edit campaign" : "Create campaign"}
        footer={action}
      >
        {fields}
      </PhoneSheet>
    );
  }

  return (
    <Sheet open={open} onOpenChange={(next) => (next ? undefined : onClose())}>
      <SheetContent side="right" className="w-full overflow-y-auto sm:max-w-md">
        <SheetHeader>
          <SheetTitle>{editing ? "Edit campaign" : "Create campaign"}</SheetTitle>
        </SheetHeader>

        <div className="mt-4">{fields}</div>
        <div className="mt-4">{action}</div>
      </SheetContent>
    </Sheet>
  );
}

export default SellerAds;
