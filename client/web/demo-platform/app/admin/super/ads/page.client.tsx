"use client";
import { useMemo, useState } from "react";
import { ChevronDown, Megaphone, Pencil, Plus, Search } from "lucide-react";
import { toast } from "sonner";
import { PageHeader } from "@/components/patterns/PageHeader";
import { SuperHubTabs } from "@/components/admin/SuperHubTabs";
import { SectionCard } from "@/components/patterns/SectionCard";
import { KpiStrip } from "@/components/patterns/KpiCard";
import { DataShell, EmptyState } from "@/components/patterns/DataState";
import { StatusPill } from "@/components/patterns/Pills";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatINR, formatNumber } from "@/lib/format";
import {
  createAdOrderForSeller,
  patchAdOrder,
  setAdOrderStatus,
  updateAdRate,
  type AdCampaignInput,
  type AdOrder,
  type AdRate,
} from "@/lib/api";
import {
  useAdminSellerAds,
  useAdOrders,
  useAdRateCard,
  useAdSellerSearch,
  useProducts,
} from "@/lib/api/hooks";
import { cn } from "@/lib/utils";
import { SECTOR_LABELS } from "@/lib/sector";

/** One editable CPC row. Local draft, saved explicitly so a half-typed number never hits the DB. */
function RateRow({ rate, onSaved }: { rate: AdRate; onSaved: () => Promise<unknown> }) {
  const [cpc, setCpc] = useState(String(rate.cpcPaisa / 100));
  const [saving, setSaving] = useState(false);
  const save = async () => {
    setSaving(true);
    try {
      await updateAdRate({
        placement: rate.placement,
        sector: rate.sector,
        cpcPaisa: Math.round(Number(cpc) * 100),
      });
      await onSaved();
      toast.success("Rate updated");
    } catch {
      toast.error("Couldn't update the rate");
    } finally {
      setSaving(false);
    }
  };
  return (
    <TableRow className="h-12">
      <TableCell className="font-medium">{rate.placement}</TableCell>
      <TableCell className="num text-xs text-muted-foreground">
        {rate.sector ? (SECTOR_LABELS[rate.sector as keyof typeof SECTOR_LABELS] ?? rate.sector) : "Default"}
      </TableCell>
      <TableCell className="text-right">
        <input
          type="number"
          value={cpc}
          onChange={(e) => setCpc(e.target.value)}
          className="w-20 rounded-lg border border-border bg-card px-2 py-1 text-right text-sm"
          aria-label={`Cost per click for ${rate.placement} ${rate.sector || "default"}`}
          title="CPC"
        />
      </TableCell>
      <TableCell className="text-right">
        <Button size="sm" disabled={saving} onClick={() => void save()}>
          {saving ? "Saving…" : "Save"}
        </Button>
      </TableCell>
    </TableRow>
  );
}

function SuperAds() {
  const allOrders = useAdOrders().data ?? [];
  const rates = useAdRateCard();
  const [search, setSearch] = useState("");
  const sellers = useAdSellerSearch(search).data ?? [];
  const [selected, setSelected] = useState<string>("");
  const [rateOpen, setRateOpen] = useState(false);

  const active = allOrders.filter((o) => o.status === "ACTIVE").length;
  const views = allOrders.reduce((t, o) => t + o.views, 0);
  const clicks = allOrders.reduce((t, o) => t + o.clicks, 0);
  const deducted = allOrders.reduce((t, o) => t + o.spentPaisa, 0);

  return (
    <div className="space-y-4">
      <SuperHubTabs hub="offers" />

      <PageHeader title="Ads" description="Sponsored campaigns, billed per click." />

      <KpiStrip
        items={[
          { label: "Active campaigns", value: formatNumber(active) },
          { label: "Views", value: formatNumber(views) },
          { label: "Clicks", value: formatNumber(clicks) },
          { label: "Sales deducted", value: formatINR(deducted) },
        ]}
      />

      <SectionCard
        title="Cost per click"
        description="Per-click rate by app."
        actions={
          <Button variant="outline" size="sm" onClick={() => setRateOpen((v) => !v)}>
            <ChevronDown className={cn("h-4 w-4 transition-transform", rateOpen && "rotate-180")} />
          </Button>
        }
      >
        {rateOpen ? (
          <DataShell
            loading={rates.loading && (rates.data ?? []).length === 0}
            isEmpty={(rates.data ?? []).length === 0}
            empty={<EmptyState title="No rates" description="Add a cost-per-click rate to start billing." />}
          >
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Placement</TableHead>
                  <TableHead>App</TableHead>
                  <TableHead className="text-right" title="CPC">Cost per click (₹)</TableHead>
                  <TableHead className="text-right">Action</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(rates.data ?? []).map((rate) => (
                  <RateRow key={`${rate.placement}-${rate.sector}`} rate={rate} onSaved={() => rates.refresh()} />
                ))}
              </TableBody>
            </Table>
          </DataShell>
        ) : (
          <div className="flex flex-wrap gap-2">
            {["MART", "FOOD", "PHARMA"].map((sector) => {
              const row = (rates.data ?? []).find(
                (r) => r.placement === "SECTOR_RAIL" && r.sector === sector && r.isActive,
              );
              return (
                <span key={sector} className="rounded-lg border border-border px-2 py-1 text-[11px] font-semibold">
                  {SECTOR_LABELS[sector as keyof typeof SECTOR_LABELS] ?? sector} · {formatINR(row?.cpcPaisa ?? 0)}
                </span>
              );
            })}
          </div>
        )}
      </SectionCard>

      <SectionCard title="Seller ads" description="Search a seller to run their campaigns.">
        <div className="flex items-center gap-2 rounded-xl border border-border px-2.5 py-2">
          <Search className="h-4 w-4 text-muted-foreground" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search shop, owner, phone, or email…"
            className="w-full bg-transparent text-sm outline-none"
          />
        </div>
        <div className="mt-2 space-y-1">
          {sellers.map((seller) => (
            <button
              key={seller.sellerId}
              type="button"
              onClick={() => setSelected(seller.sellerId)}
              className={cn(
                "flex w-full items-center justify-between rounded-xl border px-2.5 py-2 text-left",
                selected === seller.sellerId ? "border-brand bg-brand-soft/40" : "border-border",
              )}
            >
              <span className="min-w-0">
                <span className="block truncate text-[12px] font-semibold">{seller.shopName || seller.ownerName}</span>
                <span className="block truncate text-[10px] text-muted-foreground">
                  {seller.sellerId} · {seller.districtCode || "—"}
                </span>
              </span>
              <span className="num text-[11px] font-bold">{formatINR(seller.spendPaisa)}</span>
            </button>
          ))}
          {sellers.length === 0 ? (
            <p className="py-2 text-center text-[11px] text-muted-foreground">No sellers</p>
          ) : null}
        </div>
      </SectionCard>

      {selected ? <SellerAdsPanel sellerId={selected} onChanged={() => setSearch(search)} /> : null}
    </div>
  );
}

/** One seller's campaigns: pause/continue/edit and the same minimal create drawer. */
function SellerAdsPanel({ sellerId, onChanged }: { sellerId: string; onChanged: () => void }) {
  const read = useAdminSellerAds(sellerId);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<AdOrder | null>(null);
  const seller = read.data?.seller;
  const orders = read.data?.orders ?? [];

  const setStatus = async (order: AdOrder, status: string) => {
    try {
      await setAdOrderStatus(order.orderId, status);
      await read.refresh();
      onChanged();
      toast.success(`Campaign ${status.toLowerCase()}`);
    } catch {
      toast.error("Couldn't update the campaign");
    }
  };

  return (
    <>
      <SectionCard
        title={seller?.shopName || sellerId}
        description={
          seller
            ? `${seller.cycle} · deducted ${formatINR(seller.spendPaisa)}${
                read.data?.netPayablePaisa !== undefined
                  ? ` · payable ${formatINR(read.data.netPayablePaisa)}`
                  : ""
              }`
            : undefined
        }
        bodyClassName="p-0"
        actions={
          <Button
            size="sm"
            onClick={() => {
              setEditing(null);
              setOpen(true);
            }}
          >
            <Plus className="mr-1 h-3.5 w-3.5" /> Create ad
          </Button>
        }
      >
        <DataShell
          loading={read.loading && orders.length === 0}
          isEmpty={orders.length === 0}
          empty={<EmptyState title="No campaigns" description="Create one for this seller." />}
        >
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Campaign</TableHead>
                <TableHead>Schedule</TableHead>
                <TableHead className="text-right">Spent</TableHead>
                <TableHead className="text-right">Views</TableHead>
                <TableHead className="text-right">Clicks</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {orders.map((order) => (
                <TableRow key={order.orderId} className="h-14">
                  <TableCell className="text-xs font-semibold">
                    {order.title || order.items?.[0]?.name || "Campaign"}
                  </TableCell>
                  <TableCell className="num text-xs text-muted-foreground">
                    {new Date(order.startsAt).toLocaleDateString("en-IN", { day: "2-digit", month: "short" })}
                    {order.endsAt
                      ? ` – ${new Date(order.endsAt).toLocaleDateString("en-IN", { day: "2-digit", month: "short" })}`
                      : ""}
                  </TableCell>
                  <TableCell className="num text-right">
                    {formatINR(order.spentPaisa)} / {formatINR(order.budgetPaisa)}
                  </TableCell>
                  <TableCell className="num text-right">{formatNumber(order.views)}</TableCell>
                  <TableCell className="num text-right">{formatNumber(order.clicks)}</TableCell>
                  <TableCell>
                    <StatusPill status={order.status} />
                  </TableCell>
                  <TableCell className="text-right text-[11px] font-semibold">
                    <div className="flex justify-end gap-2">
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
                      <button
                        type="button"
                        className="inline-flex items-center gap-1 text-info"
                        onClick={() => {
                          setEditing(order);
                          setOpen(true);
                        }}
                      >
                        <Pencil className="h-3 w-3" /> Edit
                      </button>
                      {order.status !== "ENDED" ? (
                        <button type="button" className="text-brand" onClick={() => void setStatus(order, "ENDED")}>
                          End
                        </button>
                      ) : null}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </DataShell>
      </SectionCard>

      <AdDrawer
        open={open}
        sellerId={sellerId}
        editing={editing}
        onClose={() => setOpen(false)}
        onSaved={async () => {
          await read.refresh();
          onChanged();
          setOpen(false);
        }}
      />
    </>
  );
}

/** The same three-step drawer the seller uses: items, schedule, budget. No wallet, no placement. */
function AdDrawer({
  open,
  sellerId,
  editing,
  onClose,
  onSaved,
}: {
  open: boolean;
  sellerId: string;
  editing: AdOrder | null;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const products = useProducts({ sellerId });
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [budget, setBudget] = useState("1000");
  const [busy, setBusy] = useState(false);
  const [seeded, setSeeded] = useState<string | null>(null);

  const seedKey = `${sellerId}:${editing?.orderId ?? "new"}`;
  if (open && seeded !== seedKey) {
    setSeeded(seedKey);
    setPicked(editing ? (editing.items ?? []).map((i) => i.productId) : []);
    setBudget(editing ? String(Math.round(editing.budgetPaisa / 100)) : "1000");
    setQuery("");
  }

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return products
      .filter((p) => p.status === "ACTIVE")
      .filter((p) => (q ? p.name.toLowerCase().includes(q) : true))
      .slice(0, 60);
  }, [products, query]);

  const budgetPaisa = Math.max(0, Math.round(Number(budget) * 100));

  const save = async () => {
    if (picked.length === 0) {
      toast.error("Pick at least one item");
      return;
    }
    const input: AdCampaignInput = { title: editing?.title, budgetPaisa, itemIds: picked };
    setBusy(true);
    try {
      if (editing) await patchAdOrder(editing.orderId, input);
      else await createAdOrderForSeller(sellerId, input);
      toast.success(editing ? "Campaign updated" : "Campaign launched");
      await onSaved();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't save the campaign");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet open={open} onOpenChange={(next) => (next ? undefined : onClose())}>
      <SheetContent side="right" className="w-full overflow-y-auto sm:max-w-md">
        <SheetHeader>
          <SheetTitle>{editing ? "Edit campaign" : "Create ad"}</SheetTitle>
        </SheetHeader>
        <div className="mt-4 space-y-3">
          <div className="flex items-center gap-2 rounded-xl border border-border px-2.5 py-2">
            <Search className="h-4 w-4 text-muted-foreground" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search the seller's items"
              className="w-full bg-transparent text-sm outline-none"
            />
          </div>
          <div className="max-h-64 space-y-1 overflow-y-auto">
            {visible.map((p) => {
              const selected = picked.includes(p.productId);
              return (
                <button
                  key={p.productId}
                  type="button"
                  onClick={() =>
                    setPicked((cur) =>
                      cur.includes(p.productId) ? cur.filter((x) => x !== p.productId) : [...cur, p.productId],
                    )
                  }
                  className={cn(
                    "flex w-full items-center justify-between rounded-xl border px-2.5 py-2 text-left",
                    selected ? "border-brand bg-brand-soft/40" : "border-border",
                  )}
                >
                  <span className="truncate text-[12px] font-semibold">{p.name}</span>
                  <span className="text-[10px] text-muted-foreground">{p.category || "—"}</span>
                </button>
              );
            })}
            {visible.length === 0 ? (
              <p className="py-3 text-center text-[11px] text-muted-foreground">No live items</p>
            ) : null}
          </div>
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-muted-foreground">Campaign budget (₹)</span>
            <input
              type="number"
              value={budget}
              onChange={(e) => setBudget(e.target.value)}
              className="w-full rounded-xl border border-border bg-card px-3 py-2 text-sm"
            />
          </label>
          <p className="text-[11px] text-muted-foreground">Deducted from this seller's sales payouts.</p>
          <Button className="w-full" disabled={busy} onClick={() => void save()}>
            <Megaphone className="mr-1 h-4 w-4" />
            {busy ? "Saving…" : editing ? "Save & relaunch" : "Launch campaign"}
          </Button>
        </div>
      </SheetContent>
    </Sheet>
  );
}

export default SuperAds;
