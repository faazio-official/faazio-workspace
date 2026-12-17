"use client";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Globe, Loader2, LogOut, Smartphone } from "lucide-react";
import { PageHeader } from "@/components/patterns/PageHeader";
import { SectionCard } from "@/components/patterns/SectionCard";
import { DataShell, EmptyState } from "@/components/patterns/DataState";
import { FilterChip } from "@/components/patterns/FilterChip";
import { KpiStrip } from "@/components/patterns/KpiCard";
import { StatusPill } from "@/components/patterns/Pills";
import { SellerTwoStepApplication } from "@/components/patterns/SellerTwoStepApplication";
import { GmvTrend, OrdersTrend } from "@/components/patterns/Charts";
import { SellerPayoutBoard } from "@/components/payouts/SellerPayoutBoard";
import { SellerDeletionCard } from "@/components/sellers/SellerDeletionCard";
import { SellerSourceBadge } from "@/components/sellers/SellerSourceBadge";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Switch } from "@/components/ui/switch";
import { formatDate, formatDateTime, formatINR, formatNumber, formatPercent, formatRelative } from "@/lib/format";
import { cn } from "@/lib/utils";
import {
  fetchSellerDetail,
  updateStoreCustomerVisibility,
  updateVendorPlatformFee,
  revokeSellerDevice,
  type SellerDevices,
  type SellerLedger,
  type SellerLedgerStore,
} from "@/lib/api";
import { useLiveJson } from "@/lib/api/live";
import { ApiError } from "@/lib/api/http";
import type { SellerDetail, SellerStatus } from "@/data/types";

/** Daily · weekly · monthly order windows, all rolling IST days the gateway counts. */
const WINDOWS = [
  { days: 1, label: "Today" },
  { days: 7, label: "7 days" },
  { days: 30, label: "30 days" },
] as const;

const PRICE_BANDS = [
  { id: "ALL", label: "All prices", test: (_: number) => true },
  { id: "UNDER_200", label: "Under ₹200", test: (p: number) => p < 20000 },
  { id: "MID", label: "₹200 – ₹999", test: (p: number) => p >= 20000 && p < 100000 },
  { id: "PREMIUM", label: "₹1,000+", test: (p: number) => p >= 100000 },
] as const;

type SortKey = "views" | "orders" | "gmv";

/** The application ladder a seller walks, in order — the three dots the header stepper shows. */
const STATUS_STEPS: { status: SellerStatus; label: string }[] = [
  { status: "INQUIRY", label: "Inquiry" },
  { status: "PENDING_REVIEW", label: "Review" },
  { status: "ACTIVE", label: "Active" },
];

/** One crisp line per status; the full rules live in the seller-status doc, not in the header. */
const STATUS_LINE: Record<SellerStatus, string> = {
  ACTIVE: "Approved and trading.",
  PENDING_REVIEW: "Waiting for approval.",
  INQUIRY: "Web enquiry — no application yet.",
  REJECTED: "Rejected — re-applies from the app.",
  SUSPENDED: "Suspended — no shop taking orders.",
  PENDING_DELETION: "Queued for deletion — hidden, cannot sell.",
};

function statusCopy(status: SellerStatus | null): string {
  return status ? STATUS_LINE[status] : "Platform split and settlement.";
}

/** Dot stepper: where this account sits on Inquiry → Review → Active. */
function StatusStepper({ status }: { status: SellerStatus | null }) {
  const step = status ? STATUS_STEPS.findIndex((s) => s.status === status) : -1;
  return (
    <span className="flex items-center gap-1.5">
      {STATUS_STEPS.map((item, index) => {
        const done = step >= 0 && index <= step;
        return (
          <span key={item.status} className="flex items-center gap-1.5">
            <span
              className={cn(
                "flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px]",
                done
                  ? "border-primary/40 bg-primary/10 text-primary"
                  : "border-border text-muted-foreground",
              )}
            >
              <span
                aria-hidden
                className={cn("size-1.5 rounded-full", done ? "bg-primary" : "bg-muted-foreground/40")}
              />
              {item.label}
            </span>
            {index < STATUS_STEPS.length - 1 ? (
              <span aria-hidden className="h-px w-3 bg-border" />
            ) : null}
          </span>
        );
      })}
    </span>
  );
}

/** The manual verification trail behind the KYC decisions (newest first, as the gateway orders it). */
function VerificationLogCard({ detail }: { detail: SellerDetail }) {
  const log = detail.verificationLog ?? [];
  return (
    <SectionCard
      title="Verification log"
      description="Every manual document decision recorded on this account, newest first — who verified what, and when."
      bodyClassName="p-0"
    >
      <DataShell
        loading={false}
        isEmpty={log.length === 0}
        empty={
          <EmptyState
            title="No verification yet"
            description="A decision appears here the moment an admin verifies a PAN, GSTIN, bank proof, passbook or licence."
          />
        }
      >
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Document</TableHead>
              <TableHead>Verified by</TableHead>
              <TableHead>Verified at</TableHead>
              <TableHead>Notes</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {log.map((entry) => (
              <TableRow key={entry.logId}>
                <TableCell className="text-[13px] font-medium">
                  {entry.docType.replace(/_/g, " ")}
                </TableCell>
                <TableCell className="num text-[13px]">{entry.verifiedBy || "—"}</TableCell>
                <TableCell className="num whitespace-nowrap text-[12px] text-muted-foreground">
                  {entry.verifiedAt ? formatDateTime(entry.verifiedAt) : "—"}
                </TableCell>
                <TableCell className="max-w-[280px] text-[12px] text-muted-foreground">
                  {entry.notes || "—"}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </DataShell>
    </SectionCard>
  );
}

export default function SellerLedgerPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const [days, setDays] = useState<number>(30);

  // The application itself is the page's primary content: it is read once on mount, immediately,
  // and it decides which layout renders. Neither the ledger nor the device list may hold it back —
  // a brand-new PENDING_REVIEW / INQUIRY seller has no orders at all, so those two reads do not
  // even start until the account is ACTIVE (a null path starts no poll and can never error).
  const [detail, setDetail] = useState<SellerDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(true);
  const [detailError, setDetailError] = useState<string | null>(null);
  // A seller the gateway no longer serves (404): purged or never existed. Terminal — no poll
  // may start against a dead seller id, or the ledger and devices would retry forever.
  const [detailMissing, setDetailMissing] = useState(false);

  const loadDetail = useCallback(async () => {
    if (!id) {
      setDetailLoading(false);
      setDetailError("No seller id in this route.");
      return;
    }
    setDetailLoading(true);
    setDetailError(null);
    try {
      const next = await fetchSellerDetail(id);
      if (next) {
        setDetail(next);
        setDetailMissing(false);
      } else {
        setDetailMissing(true);
        setDetailError("No seller record came back for this id.");
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        // The seller was purged (or never existed): stop polling this id and show the
        // unavailable state instead of a stale detail with a 404 retry storm behind it.
        setDetail(null);
        setDetailMissing(true);
      }
      setDetailError(
        err instanceof Error && err.message ? err.message : "The seller could not be loaded.",
      );
    } finally {
      setDetailLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void loadDetail();
  }, [loadDetail]);

  const status = detail?.status ?? null;
  const trading = status === "ACTIVE";
  const closing = status === "PENDING_DELETION";

  // Live poll: the ledger re-reads on its own cadence, on focus and after any write, so there is
  // no refresh button and no skeleton flash between ticks (ETag 304s keep the same data object).
  // A 404 on the seller itself is terminal: no ledger poll starts against a purged seller id.
  const {
    data: ledger,
    error: ledgerError,
    loading: ledgerBusy,
    refresh,
  } = useLiveJson<SellerLedger>(
    trading && id && !detailMissing
      ? `/admin/sellers/${encodeURIComponent(id)}/ledger?days=${days}`
      : null,
  );
  // Live poll: sign-ins appear and drop off on their own (the seller signs in from their phone
  // while this page is open), so this shares the ledger's polling cadence and ETag behaviour.
  const {
    data: sessions,
    error: sessionsError,
    loading: sessionsLoading,
  } = useLiveJson<SellerDevices>(
    trading && id && !detailMissing
      ? `/admin/sellers/${encodeURIComponent(id)}/devices`
      : null,
  );

  // One-tap remote sign-out per device row (0237): the family is revoked on the gateway, the live
  // poll re-reads on its own cadence, and the row drops off within a tick.
  const [revoking, setRevoking] = useState<string | null>(null);
  const revokeDevice = useCallback(
    async (sessionId: string) => {
      if (!id) return;
      setRevoking(sessionId);
      try {
        await revokeSellerDevice(id, sessionId);
        toast.success("Device signed out");
      } catch (err) {
        toast.error(
          err instanceof Error ? err.message : "Could not sign that device out",
        );
      } finally {
        setRevoking(null);
      }
    },
    [id],
  );

  const [category, setCategory] = useState("ALL");
  const [band, setBand] = useState<string>("ALL");
  const [sort, setSort] = useState<SortKey>("views");

  const [feeStore, setFeeStore] = useState<{ storeId: string; shopName: string } | null>(null);
  const [feeInput, setFeeInput] = useState("");
  const [savingFee, setSavingFee] = useState(false);
  const [visibilityBusy, setVisibilityBusy] = useState<string | null>(null);

  // One re-read after any write: the detail decides the layout and the ledger carries the figures,
  // so both are refreshed together instead of leaving the page half-updated after an approval. The
  // ledger's refresh is a no-op while its path is null, which is what makes this safe pre-approval.
  const refreshAll = useCallback(async () => {
    await loadDetail();
    await refresh();
  }, [loadDetail, refresh]);

  // A removed or merged seller has no detail left to re-read: go back to the roster instead of
  // calling refreshAll on a deleted/retired seller_id (which only answers 404).
  const backToList = useCallback(() => {
    router.replace("/admin/super/sellers");
  }, [router]);

  const saveFee = useCallback(async () => {
    if (!feeStore || !id) return;
    const pct = Number(feeInput);
    if (!Number.isFinite(pct) || pct < 0 || pct > 100) {
      toast.error("Platform fee must be between 0 and 100");
      return;
    }
    setSavingFee(true);
    try {
      await updateVendorPlatformFee(id, feeStore.storeId, pct);
      toast.success(`Platform fee set to ${pct}% for ${feeStore.shopName}`);
      setFeeStore(null);
      await refreshAll();
    } catch (err) {
      toast.error("Could not update the platform fee", {
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSavingFee(false);
    }
  }, [feeInput, feeStore, id, refreshAll]);

  const setCustomerVisibility = useCallback(
    async (store: SellerLedgerStore, visible: boolean) => {
      setVisibilityBusy(store.storeId);
      try {
        // One switch governs the whole customer-facing identity: the seller name and the
        // registered address move together so a shopper never sees a half-hidden shop.
        await updateStoreCustomerVisibility(store.storeId, visible, visible);
        toast.success(
          visible
            ? `${store.shopName} is visible in the customer app`
            : `${store.shopName} now shows as “Faazio store” with no address`,
        );
        await refresh();
      } catch (err) {
        toast.error("Could not update customer visibility", {
          description: err instanceof Error ? err.message : undefined,
        });
      } finally {
        setVisibilityBusy(null);
      }
    },
    [refresh],
  );

  const openFee = useCallback((storeId: string, shopName: string, pct: number) => {
    setFeeStore({ storeId, shopName });
    setFeeInput(String(pct));
  }, []);

  const products = useMemo(() => {
    if (!ledger) return [];
    const priceBand = PRICE_BANDS.find((b) => b.id === band) ?? PRICE_BANDS[0];
    const rows = (ledger.products ?? []).filter(
      (p) => (category === "ALL" || p.category === category) && priceBand.test(p.pricePaisa),
    );
    return [...rows].sort((a, b) => {
      if (sort === "orders") return b.orders - a.orders;
      if (sort === "gmv") return b.gmvPaisa - a.gmvPaisa;
      return b.views - a.views;
    });
  }, [band, category, ledger, sort]);

  const categories = useMemo(() => {
    const set = new Set<string>();
    for (const p of ledger?.products ?? []) if (p.category) set.add(p.category);
    return [...set].sort();
  }, [ledger]);

  const title = detail?.vendors?.[0]?.name || detail?.ownerName || ledger?.sellerName || "Seller";
  const cycle = ledger?.payoutCycle;
  const totals = ledger?.totals;
  const avgOrders = totals && totals.uniqueDays > 0 ? totals.orders / totals.uniqueDays : 0;
  const conversion = totals && totals.views > 0 ? (totals.orders / totals.views) * 100 : 0;

  const backLink = (
    <Link
      href="/admin/super/sellers"
      className="focus-ringed rounded-md border border-border bg-card px-3 py-1.5 text-[13px] text-muted-foreground hover:text-foreground"
    >
      All sellers
    </Link>
  );

  if (!detail) {
    return (
      <div className="space-y-5">
        <PageHeader
          title={detailLoading ? "Seller" : "Seller not found"}
          description={
            detailLoading
              ? "Loading the seller's application."
              : "This seller could not be read — the id may belong to a purged account."
          }
          actions={backLink}
        />
        <SectionCard>
          {detailLoading ? (
            <p className="text-[13px] text-muted-foreground">
              Loading the seller&apos;s application…
            </p>
          ) : (
            <EmptyState
              title="Seller unavailable"
              description={detailError ?? "The seller could not be loaded."}
              action={
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <Button size="sm" variant="outline" onClick={() => void loadDetail()}>
                    Retry
                  </Button>
                  {backLink}
                </div>
              }
            />
          )}
        </SectionCard>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <PageHeader
        title={title}
        description={statusCopy(status)}
        actions={
          <>
            <StatusPill status={detail.status} />
            <StatusStepper status={detail.status} />
            <SellerSourceBadge source={detail.source} />
            {detail.approvedAt ? (
              <span className="num rounded-full border border-border bg-muted px-2.5 py-0.5 text-[12px] text-muted-foreground">
                Approved {formatDate(detail.approvedAt)}
              </span>
            ) : null}
            {backLink}
          </>
        }
      />

      {closing ? (
        <>
          <SellerTwoStepApplication detail={detail} onChanged={refreshAll} onMerged={backToList} readOnly />
          <SellerDeletionCard
            sellerId={detail.sellerId}
            onChanged={() => void refreshAll()}
            onDeleted={backToList}
          />
        </>
      ) : (
        <>
          <SellerTwoStepApplication detail={detail} onChanged={refreshAll} onMerged={backToList} />

          {trading ? (
            <>
              <div className="flex flex-wrap items-center gap-2">
                {WINDOWS.map((w) => (
                  <FilterChip
                    key={w.days}
                    label={w.label}
                    active={days === w.days}
                    onClick={() => setDays(w.days)}
                  />
                ))}
                {cycle ? (
                  <span className="num ml-auto text-[12px] text-muted-foreground">
                    Payout cycle · {cycle === "WEEKLY" ? "Weekly" : "Monthly"}
                  </span>
                ) : null}
              </div>

              {totals ? (
                <KpiStrip
                  items={[
                    { label: "Orders", value: formatNumber(totals.orders) },
                    { label: "Total item sales", value: formatINR(totals.gmvPaisa) },
                    { label: "Platform fee", value: formatINR(totals.feePaisa) },
                    { label: "Seller net", value: formatINR(totals.netPaisa) },
                    { label: "Avg orders / day", value: avgOrders.toFixed(1) },
                    { label: "Views → orders", value: formatPercent(conversion) },
                  ]}
                />
              ) : null}

              <SectionCard
                title="Sales and visits"
                description="Orders and total item sales per IST day in the selected window. Visits count one view per signed-in customer per product per day."
              >
                <DataShell loading={ledgerBusy} error={ledgerError}>
                  {ledger && (ledger.series ?? []).length > 0 ? (
                    <div className="grid gap-4 lg:grid-cols-2">
                      <div>
                        <p className="mb-2 text-[12px] text-muted-foreground">Total item sales</p>
                        <GmvTrend data={ledger.series ?? []} height={200} />
                      </div>
                      <div>
                        <p className="mb-2 text-[12px] text-muted-foreground">Orders</p>
                        <OrdersTrend data={ledger.series ?? []} height={200} />
                      </div>
                    </div>
                  ) : (
                    <EmptyState
                      title="No sales in this window"
                      description="Widen the window to see the seller's daily orders and total item sales."
                    />
                  )}
                </DataShell>
              </SectionCard>

              <SectionCard
                title="Customer visibility"
                description="Show this seller's name and registered address in the Mart, Food and Pharma customer app. Switched off, shoppers see “Faazio store” with no address."
                bodyClassName="p-0"
              >
                <DataShell
                  loading={ledgerBusy}
                  error={ledgerError}
                  isEmpty={(ledger?.stores?.length ?? 0) === 0}
                  empty={
                    <EmptyState
                      title="No stores on this seller"
                      description="A store appears here once the seller's shop is approved."
                    />
                  }
                >
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Store</TableHead>
                        <TableHead>Customer sees</TableHead>
                        <TableHead className="text-right">Show name &amp; address</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {(ledger?.stores ?? []).map((store) => {
                        // Either flag off means the shopper never gets the seller identity.
                        const visible =
                          store.showSellerName !== false && store.showAddress !== false;
                        return (
                          <TableRow key={store.storeId}>
                            <TableCell className="text-[13px]">{store.shopName}</TableCell>
                            <TableCell className="text-[12px] text-muted-foreground">
                              {visible ? (
                                <span>
                                  {store.shopName}
                                  <span className="block text-[11px]">
                                    Registered address shown
                                  </span>
                                </span>
                              ) : (
                                <span>
                                  Faazio store
                                  <span className="block text-[11px]">Address hidden</span>
                                </span>
                              )}
                            </TableCell>
                            <TableCell className="text-right">
                              <Switch
                                checked={visible}
                                disabled={visibilityBusy === store.storeId}
                                aria-label={`Show ${store.shopName} name and address to customers`}
                                onCheckedChange={(checked) =>
                                  void setCustomerVisibility(store, checked)
                                }
                              />
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </DataShell>
              </SectionCard>

              <SectionCard
                title="Store platform fee"
                description="Each store carries its own commission percentage. The gateway re-checks the platform floor when you save."
                bodyClassName="p-0"
              >
                <DataShell
                  loading={ledgerBusy}
                  error={ledgerError}
                  isEmpty={(ledger?.stores?.length ?? 0) === 0}
                  empty={
                    <EmptyState
                      title="No stores on this seller"
                      description="A store appears here once the seller's shop is approved."
                    />
                  }
                >
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Store</TableHead>
                        <TableHead className="text-right">Platform fee</TableHead>
                        <TableHead className="text-right">Change</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {(ledger?.stores ?? []).map((store) => (
                        <TableRow key={store.storeId}>
                          <TableCell className="text-[13px]">{store.shopName}</TableCell>
                          <TableCell className="num text-right">
                            {formatPercent(store.platformFeePct)}
                          </TableCell>
                          <TableCell className="text-right">
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() =>
                                openFee(store.storeId, store.shopName, store.platformFeePct)
                              }
                            >
                              Edit fee
                            </Button>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </DataShell>
              </SectionCard>

              <SectionCard
                title="Product performance"
                description="Every live product with its visits, orders and the fee those orders earn the platform in this window."
                bodyClassName="p-0"
                actions={
                  <span className="num text-[12px] text-muted-foreground">
                    {products.length} of {ledger?.products?.length ?? 0}
                  </span>
                }
              >
                <div className="flex flex-wrap items-end gap-2 border-b border-border px-4 py-3">
                  <div className="space-y-1">
                    <Label htmlFor="ledger-category" className="text-[11px] text-muted-foreground">
                      Category
                    </Label>
                    <select
                      id="ledger-category"
                      className="h-9 rounded-md border border-border bg-background px-3 text-[13px]"
                      value={category}
                      onChange={(e) => setCategory(e.target.value)}
                    >
                      <option value="ALL">All categories</option>
                      {categories.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="ledger-band" className="text-[11px] text-muted-foreground">
                      Price
                    </Label>
                    <select
                      id="ledger-band"
                      className="h-9 rounded-md border border-border bg-background px-3 text-[13px]"
                      value={band}
                      onChange={(e) => setBand(e.target.value)}
                    >
                      {PRICE_BANDS.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="ledger-sort" className="text-[11px] text-muted-foreground">
                      Sort
                    </Label>
                    <select
                      id="ledger-sort"
                      className="h-9 rounded-md border border-border bg-background px-3 text-[13px]"
                      value={sort}
                      onChange={(e) => setSort(e.target.value as SortKey)}
                    >
                      <option value="views">Most viewed</option>
                      <option value="orders">Most ordered</option>
                      <option value="gmv">Highest sales</option>
                    </select>
                  </div>
                </div>

                <DataShell
                  loading={ledgerBusy}
                  error={ledgerError}
                  isEmpty={products.length === 0}
                  empty={
                    <EmptyState
                      title="No products match these filters"
                      description="Clear the category or price filter, or widen the window."
                    />
                  }
                >
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Product</TableHead>
                        <TableHead>Category</TableHead>
                        <TableHead className="text-right">Price</TableHead>
                        <TableHead className="text-right">Views</TableHead>
                        <TableHead className="text-right">Orders</TableHead>
                        <TableHead className="text-right">Views → orders</TableHead>
                        <TableHead className="text-right">Sales</TableHead>
                        <TableHead className="text-right">Platform fee</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {products.map((p) => (
                        <TableRow key={p.productId}>
                          <TableCell className="max-w-[240px] truncate text-[13px]">
                            {p.name}
                          </TableCell>
                          <TableCell className="text-[12px] text-muted-foreground">
                            {p.category || "—"}
                          </TableCell>
                          <TableCell className="num text-right">
                            {formatINR(p.pricePaisa)}
                          </TableCell>
                          <TableCell className="num text-right">{formatNumber(p.views)}</TableCell>
                          <TableCell className="num text-right">{formatNumber(p.orders)}</TableCell>
                          <TableCell className="num text-right">
                            {p.views > 0 ? formatPercent((p.orders / p.views) * 100) : "—"}
                          </TableCell>
                          <TableCell className="num text-right">{formatINR(p.gmvPaisa)}</TableCell>
                          <TableCell className="num text-right">{formatINR(p.feePaisa)}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </DataShell>
              </SectionCard>

              <SellerPayoutBoard scope="SUPER" sellerId={detail.sellerId} embedded />

              <SectionCard
                title="Signed-in devices"
                description="Every seller login that is still signed in — the Android/iOS app and every browser alike. Signing out, or a session running past its expiry, drops the device off this list."
                actions={
                  <span
                    className="num rounded-full border border-border bg-muted px-2.5 py-0.5 text-[12px] text-muted-foreground"
                    aria-live="polite"
                  >
                    {sessions
                      ? `${formatNumber(sessions.total)} active device${sessions.total === 1 ? "" : "s"}`
                      : "—"}
                  </span>
                }
                bodyClassName="p-0"
              >
                <DataShell
                  loading={sessionsLoading}
                  error={sessionsError}
                  isEmpty={(sessions?.devices?.length ?? 0) === 0}
                  empty={
                    <EmptyState
                      title="No devices signed in"
                      description="The seller is signed out everywhere, or every session has expired. They reappear here on their next sign-in."
                    />
                  }
                >
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Device</TableHead>
                        <TableHead>Signed in as</TableHead>
                        <TableHead>IP</TableHead>
                        <TableHead>Last active</TableHead>
                        <TableHead>Signed in</TableHead>
                        <TableHead className="text-right">Session</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {(sessions?.devices ?? []).map((device) => (
                        <TableRow key={device.sessionId}>
                          <TableCell>
                            <div className="flex items-center gap-2">
                              {device.clientKind === "ANDROID_SHELL" ||
                              device.clientKind === "IOS_SHELL" ? (
                                <Smartphone className="size-3.5 shrink-0 text-muted-foreground" />
                              ) : (
                                <Globe className="size-3.5 shrink-0 text-muted-foreground" />
                              )}
                              <Badge variant="outline" className="font-normal">
                                {device.clientKind === "ANDROID_SHELL"
                                  ? "Android App"
                                  : device.clientKind === "IOS_SHELL"
                                    ? "iOS App"
                                    : "Web Browser"}
                              </Badge>
                            </div>
                            <div className="mt-1 max-w-[240px] truncate text-[12px] text-muted-foreground">
                              {[device.deviceModel, device.osInfo].filter(Boolean).join(" · ") ||
                                device.device}
                            </div>
                          </TableCell>
                          <TableCell className="max-w-[220px]">
                            <span className="block truncate text-[13px]">{device.email}</span>
                            <span className="block text-[11px] text-muted-foreground">
                              {[device.name, device.subRole?.replace(/_/g, " ").toLowerCase()]
                                .filter(Boolean)
                                .join(" · ") || device.role}
                            </span>
                          </TableCell>
                          <TableCell className="num whitespace-nowrap text-[12px] text-muted-foreground">
                            {device.ipMasked || "—"}
                          </TableCell>
                          <TableCell className="num whitespace-nowrap text-[12px]">
                            {formatRelative(device.lastSeenAt)}
                            {device.isCurrentSession ? (
                              <span className="ml-1.5 rounded bg-primary/10 px-1 py-0.5 text-[10px] font-medium text-primary">
                                This session
                              </span>
                            ) : null}
                          </TableCell>
                          <TableCell className="num whitespace-nowrap text-[12px] text-muted-foreground">
                            {formatDateTime(device.signedInAt)}
                          </TableCell>
                          <TableCell className="text-right">
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-7 px-2 text-[12px] text-destructive hover:bg-destructive/5 hover:text-destructive"
                              disabled={revoking === device.sessionId}
                              onClick={() => void revokeDevice(device.sessionId)}
                            >
                              {revoking === device.sessionId ? (
                                <Loader2 className="mr-1 size-3 animate-spin" />
                              ) : (
                                <LogOut className="mr-1 size-3" />
                              )}
                              Sign out
                            </Button>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </DataShell>
              </SectionCard>

              <SellerDeletionCard
                sellerId={detail.sellerId}
                onChanged={() => void refreshAll()}
                onDeleted={backToList}
              />
            </>
          ) : (
            <VerificationLogCard detail={detail} />
          )}
        </>
      )}

      <Dialog open={feeStore !== null} onOpenChange={(open) => (open ? null : setFeeStore(null))}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Platform fee · {feeStore?.shopName}</DialogTitle>
            <DialogDescription>
              Percentage of each delivered order line the platform keeps. The seller keeps the rest,
              less TCS and TDS.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="platform-fee">Platform fee (%)</Label>
            <Input
              id="platform-fee"
              inputMode="decimal"
              value={feeInput}
              onChange={(e) => setFeeInput(e.target.value)}
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setFeeStore(null)} disabled={savingFee}>
              Cancel
            </Button>
            <Button onClick={() => void saveFee()} disabled={savingFee}>
              {savingFee ? "Saving…" : "Save fee"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
