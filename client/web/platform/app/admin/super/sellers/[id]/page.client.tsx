"use client";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { useLiveJson } from "@/lib/api/live";
import { PageHeader } from "@/components/patterns/PageHeader";
import { SectionCard } from "@/components/patterns/SectionCard";
import { DataShell, EmptyState } from "@/components/patterns/DataState";
import { FilterChip } from "@/components/patterns/FilterChip";
import { KpiStrip } from "@/components/patterns/KpiCard";
import { SellerPayoutBoard } from "@/components/payouts/SellerPayoutBoard";
import { SellerDeletionCard } from "@/components/sellers/SellerDeletionCard";
import { SellerSourceBadge } from "@/components/sellers/SellerSourceBadge";
import { ShopCategoryReview } from "@/components/patterns/ShopCategoryReview";
import { GmvTrend, OrdersTrend } from "@/components/patterns/Charts";
import { Button } from "@/components/ui/button";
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
import { formatDateTime, formatINR, formatNumber, formatPercent } from "@/lib/format";
import { Switch } from "@/components/ui/switch";
import { ImagePreviewDialog, type PreviewItem } from "@/components/patterns/ImagePreviewDialog";
import { SellerDocumentsOnFile } from "@/components/patterns/SellerDocumentsOnFile";
import { SellerShopList } from "@/components/patterns/SellerShopList";
import type { KycDocument, SellerDetail } from "@/data/types";
import {
  fetchPrivateDocumentUrl,
  fetchSellerDetail,
  requestSellerDocument,
  updateStoreCustomerVisibility,
  updateSellerStoreApplication,
  updateVendorPlatformFee,
  verifySellerDocument,
  type SellerDevices,
  type SellerLedger,
  type SellerLedgerStore,
} from "@/lib/api";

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

export default function SellerLedgerPage() {
  const { id } = useParams<{ id: string }>();
  const [days, setDays] = useState<number>(30);
  // Live poll: the ledger re-reads on its own cadence, on focus and after any write, so there is
  // no refresh button and no skeleton flash between ticks (ETag 304s keep the same data object).
  const { data: ledger, error, loading, refresh } = useLiveJson<SellerLedger>(
    id ? `/admin/sellers/${encodeURIComponent(id)}/ledger?days=${days}` : null,
  );
  // Live poll: sign-ins appear and drop off on their own (the seller signs in from their phone
  // while this page is open), so this shares the ledger's polling cadence and ETag behaviour.
  const {
    data: sessions,
    error: sessionsError,
    loading: sessionsLoading,
  } = useLiveJson<SellerDevices>(id ? `/admin/sellers/${encodeURIComponent(id)}/devices` : null);

  const [category, setCategory] = useState("ALL");
  const [band, setBand] = useState<string>("ALL");
  const [sort, setSort] = useState<SortKey>("views");

  const [feeStore, setFeeStore] = useState<{ storeId: string; shopName: string } | null>(null);
  const [feeInput, setFeeInput] = useState("");
  const [savingFee, setSavingFee] = useState(false);
  const [visibilityBusy, setVisibilityBusy] = useState<string | null>(null);

  // The document half of the review (shop photos, licences, KYC files) is the same surface the district
  // console renders: read it from the seller detail endpoint and write through the same gateway actions,
  // so a Super Admin can inspect and chase a licence without bouncing to another console.
  const [detail, setDetail] = useState<SellerDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(true);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [docsBusy, setDocsBusy] = useState(false);
  const [preview, setPreview] = useState<{ items: PreviewItem[]; index: number } | null>(null);

  // 0207: a read that fails here has to say so. It used to be swallowed, which left the card on
  // "Loading the seller's documents…" forever — the reason a missing FSSAI number never showed.
  const loadDetail = useCallback(async () => {
    setDetailLoading(true);
    setDetailError(null);
    try {
      const next = await fetchSellerDetail(id);
      if (next) {
        setDetail(next);
      } else {
        setDetailError("No seller record came back for this seller.");
      }
    } catch (err) {
      setDetailError(
        err instanceof Error && err.message
          ? err.message
          : "The seller's documents could not be loaded.",
      );
    } finally {
      setDetailLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void loadDetail();
  }, [loadDetail]);

  const requestDoc = useCallback(
    async (docType: KycDocument["docType"], storeId?: string) => {
      setDocsBusy(true);
      try {
        const next = await requestSellerDocument(id, docType, "", storeId);
        if (next) setDetail(next);
        // A landing-page application has no app account yet (0197), so there is no push to send: say
        // plainly that the request is queued and will appear when the seller signs in with their phone,
        // rather than implying the merchant has already been reached.
        const unclaimed = next?.documentRequestDelivery === "queued_unclaimed";
        toast.success(`Asked the seller to re-upload the ${docType.replace(/_/g, " ").toLowerCase()}`, {
          description: unclaimed
            ? `No app account is linked yet — this request appears in Sell with us as soon as the seller signs in with ${next?.documentRequestPhone || "their phone"}.`
            : undefined,
        });
      } catch (err) {
        toast.error("Could not send the document request", {
          description: err instanceof Error ? err.message : undefined,
        });
      } finally {
        setDocsBusy(false);
      }
    },
    [id],
  );

  const verifyDoc = useCallback(
    async (doc: KycDocument) => {
      setDocsBusy(true);
      try {
        const next = await verifySellerDocument(id, doc.docType);
        if (next) setDetail(next);
        toast.success(`${doc.docType.replace(/_/g, " ")} verified`);
      } catch {
        toast.error("Could not verify this document");
      } finally {
        setDocsBusy(false);
      }
    },
    [id],
  );

  const openDoc = useCallback(async (doc: KycDocument) => {
    if (!doc.assetId) {
      toast.error("This document has no downloadable file");
      return;
    }
    try {
      const url = await fetchPrivateDocumentUrl(doc.assetId);
      if (!url) {
        toast.error("This document has no downloadable file");
        return;
      }
      setPreview({ items: [{ url, label: doc.docType.replace(/_/g, " ") }], index: 0 });
    } catch {
      toast.error("Could not open this document");
    }
  }, []);

  const saveShopFee = useCallback(
    async (storeId: string, pct: number) => {
      try {
        await updateVendorPlatformFee(id, storeId, pct);
        toast.success(`Platform fee set to ${pct}%`);
        refresh();
        void loadDetail();
      } catch (err) {
        toast.error("Could not update the platform fee", {
          description: err instanceof Error ? err.message : undefined,
        });
      }
    },
    [id, loadDetail, refresh],
  );

  // 0207: an admin corrects a shop's FSSAI licence like any other field. The gateway pairs the
  // number with its certificate and refuses a write that would leave a live Food shop invalid, so the
  // error is passed back to the card that raised it.
  const saveShopLicence = useCallback(
    async (storeId: string, licence: { number: string; fileKey: string; assetId: string }) => {
      await updateSellerStoreApplication(id, storeId, {
        fssaiNumber: licence.number,
        fssaiFileKey: licence.fileKey,
        fssaiAssetId: licence.assetId,
      });
      refresh();
      void loadDetail();
    },
    [id, loadDetail, refresh],
  );

  const products = useMemo(() => {
    if (!ledger) return [];
    const priceBand = PRICE_BANDS.find((b) => b.id === band) ?? PRICE_BANDS[0];
    const rows = ledger.products.filter(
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

  const openFee = useCallback((storeId: string, shopName: string, pct: number) => {
    setFeeStore({ storeId, shopName });
    setFeeInput(String(pct));
  }, []);

  const saveFee = useCallback(async () => {
    if (!feeStore) return;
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
      // The fee panel and the totals both come from the ledger: revalidate instead of waiting
      // for the next poll tick.
      await refresh();
    } catch (err) {
      toast.error("Could not update the platform fee", {
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSavingFee(false);
    }
  }, [feeInput, feeStore, id, refresh]);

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

  const title = ledger?.sellerName ?? (loading ? "Seller ledger" : "Seller not found");  const shop = ledger?.shopName ?? "";
  const cycle = ledger?.payoutCycle;

  if (!loading && !ledger && error) {
    return (
      <EmptyState
        title="Seller ledger unavailable"
        description={error}
        action={
          <Link href="/admin/super/sellers" className="text-[13px] font-medium text-primary">
            Back to sellers
          </Link>
        }
      />
    );
  }

  const totals = ledger?.totals;
  const avgOrders = totals && totals.uniqueDays > 0 ? totals.orders / totals.uniqueDays : 0;
  const conversion = totals && totals.views > 0 ? (totals.orders / totals.views) * 100 : 0;

  return (
    <div className="space-y-5">
      <PageHeader
        title={title}
        description={
          shop
            ? `${shop} · Platform split and settlement for this seller. Updates live — payouts stay on the cycle the seller set in their portal settings.`
            : "Platform split and settlement for this seller. Updates live."
        }
        actions={
          <>
            <SellerSourceBadge source={detail?.source} />
            <Link
              href="/admin/super/sellers"
              className="focus-ringed rounded-md border border-border bg-card px-3 py-1.5 text-[13px] text-muted-foreground hover:text-foreground"
            >
              All sellers
            </Link>
          </>
        }
      />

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

      <ShopCategoryReview
        sellerId={id}
        stores={ledger?.stores ?? []}
        loading={loading}
        error={error}
        onSaved={refresh}
      />

      <SectionCard
        title="Shop photos and licences"
        description="Every shop with its gallery and its one licence — FSSAI for food, the registration certificate for Mart, the drug licence for pharmacy. Preview a file, verify it, or ask the seller to re-upload it; the request lands in their seller app and the new file replaces the one shown here."
      >
        {detail ? (
          <div className="space-y-4">
            <SellerShopList
              vendors={detail.vendors ?? []}
              requests={detail.documentRequests ?? []}
              busy={docsBusy}
              isInquiry={detail.status === "INQUIRY"}
              onRequestDoc={requestDoc}
              onSaveFee={saveShopFee}
              onSaveLicence={saveShopLicence}
            />
            <div className="border-t border-border pt-4">
              <SellerDocumentsOnFile
                seller={detail}
                docs={detail.kycDocuments ?? []}
                isInquiry={detail.status === "INQUIRY"}
                revealed
                busy={docsBusy}
                pendingDocRequests={
                  new Set(
                    (detail.documentRequests ?? [])
                      .filter((r) => r.status === "PENDING")
                      .map((r) => r.docType),
                  )
                }
                missingDocTypes={[]}
                onVerify={(doc) => void verifyDoc(doc)}
                onOpen={(doc) => void openDoc(doc)}
                onRequest={(docType) => void requestDoc(docType)}
              />
            </div>
          </div>
        ) : detailLoading ? (
          <p className="text-[13px] text-muted-foreground">Loading the seller's documents…</p>
        ) : (
          <div className="space-y-2">
            <p className="text-[13px] text-destructive">
              {detailError ?? "The seller's documents could not be loaded."}
            </p>
            <Button size="sm" variant="outline" onClick={() => void loadDetail()}>
              Retry
            </Button>
          </div>
        )}
      </SectionCard>

      <ImagePreviewDialog
        open={preview !== null}
        onOpenChange={(open) => {
          if (!open) setPreview(null);
        }}
        items={preview?.items ?? []}
        index={preview?.index ?? 0}
        title="Document preview"
      />

      <SectionCard
        title="Signed-in devices"
        description="Every seller login that is still signed in — the web portal and the seller app alike. Signing out, or a session running past its expiry, drops the device off this list."
        actions={
          <span
            className="num rounded-full border border-border bg-muted px-2.5 py-0.5 text-[12px] text-muted-foreground"
            aria-live="polite"
          >
            {sessions ? `${formatNumber(sessions.total)} signed in` : "—"}
          </span>
        }
        bodyClassName="p-0"
      >
        <DataShell
          loading={sessionsLoading}
          error={sessionsError}
          isEmpty={(sessions?.devices.length ?? 0) === 0}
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
                <TableHead>Signed in</TableHead>
                <TableHead>Last active</TableHead>
                <TableHead>Session expires</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(sessions?.devices ?? []).map((device) => (
                <TableRow key={device.sessionId}>
                  <TableCell className="whitespace-nowrap text-[13px]">{device.device}</TableCell>
                  <TableCell className="max-w-[260px]">
                    <span className="block truncate text-[13px]">{device.email}</span>
                    <span className="block text-[11px] text-muted-foreground">
                      {[device.name, device.subRole?.replace(/_/g, " ").toLowerCase()]
                        .filter(Boolean)
                        .join(" · ") || device.role}
                    </span>
                  </TableCell>
                  <TableCell className="num whitespace-nowrap text-[12px] text-muted-foreground">
                    {formatDateTime(device.signedInAt)}
                  </TableCell>
                  <TableCell className="num whitespace-nowrap text-[12px] text-muted-foreground">
                    {formatDateTime(device.lastSeenAt)}
                  </TableCell>
                  <TableCell className="num whitespace-nowrap text-[12px] text-muted-foreground">
                    {formatDateTime(device.expiresAt)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </DataShell>
      </SectionCard>

      <SectionCard
        title="Sales and visits"
        description="Orders and total item sales per IST day in the selected window. Visits count one view per signed-in customer per product per day."
      >
        <DataShell loading={loading} error={error}>
          {ledger && ledger.series.length > 0 ? (
            <div className="grid gap-4 lg:grid-cols-2">
              <div>
                <p className="mb-2 text-[12px] text-muted-foreground">Total item sales</p>
                <GmvTrend data={ledger.series} height={200} />
              </div>
              <div>
                <p className="mb-2 text-[12px] text-muted-foreground">Orders</p>
                <OrdersTrend data={ledger.series} height={200} />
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
          loading={loading}
          error={error}
          isEmpty={(ledger?.stores.length ?? 0) === 0}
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
                const visible = store.showSellerName !== false && store.showAddress !== false;
                return (
                  <TableRow key={store.storeId}>
                    <TableCell className="text-[13px]">{store.shopName}</TableCell>
                    <TableCell className="text-[12px] text-muted-foreground">
                      {visible ? (
                        <span>
                          {store.shopName}
                          <span className="block text-[11px]">Registered address shown</span>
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
                        onCheckedChange={(checked) => void setCustomerVisibility(store, checked)}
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
          loading={loading}
          error={error}
          isEmpty={(ledger?.stores.length ?? 0) === 0}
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
                  <TableCell className="num text-right">{formatPercent(store.platformFeePct)}</TableCell>
                  <TableCell className="text-right">
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => openFee(store.storeId, store.shopName, store.platformFeePct)}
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
            {products.length} of {ledger?.products.length ?? 0}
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
          loading={loading}
          error={error}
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
                  <TableCell className="max-w-[240px] truncate text-[13px]">{p.name}</TableCell>
                  <TableCell className="text-[12px] text-muted-foreground">{p.category || "—"}</TableCell>
                  <TableCell className="num text-right">{formatINR(p.pricePaisa)}</TableCell>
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

      <SellerPayoutBoard scope="SUPER" sellerId={id} embedded />

      <SellerDeletionCard sellerId={id} onChanged={refresh} />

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
