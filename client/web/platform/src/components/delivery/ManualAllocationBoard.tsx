"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle } from "lucide-react";
import { toast } from "sonner";
import { PageHeader } from "@/components/patterns/PageHeader";
import { SectionCard } from "@/components/patterns/SectionCard";
import { DataShell, EmptyState } from "@/components/patterns/DataState";
import { StatusPill } from "@/components/patterns/Pills";
import { ComponentHelp } from "@/components/patterns/ComponentHelp";
import { KpiStrip } from "@/components/patterns/KpiCard";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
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
import { formatDateTime, formatINR } from "@/lib/format";
import { remoteConfigured } from "@/lib/config";
import { ApiError } from "@/lib/api/http";
import { districtName } from "@/lib/api/reference";
import { useDistricts } from "@/lib/api/hooks";
import { fetchPayoutAccounts, type PayoutAccountRow } from "@/lib/api";
import { useSession } from "@/lib/hooks/useSession";
import {
  allocateDeliveryOrder,
  getAdminDeliveryOrder,
  getAdminDeliveryOrderDropPhoto,
  listAdminDeliveryOrders,
  listAdminOrderRiders,
  type AdminDeliveryOrder,
  type DeliveryPayoutMode,
  type DeliveryRiderCandidate,
} from "@/lib/api/delivery";

type Scope = "SUPER" | "DISTRICT";
type StatusFilter = "ALL" | "UNASSIGNED" | "ASSIGNED" | "REJECTED";

const STATUSES: StatusFilter[] = ["ALL", "UNASSIGNED", "ASSIGNED", "REJECTED"];

/** A zone takes allocations without an override only when the platform has opened it. */
function zoneIsLive(status: string | undefined) {
  return status === "LIVE" || status === "SOFT_LAUNCH";
}

export function ManualAllocationBoard({
  scope,
  embedded = false,
  initialDistrictCode = "",
  initialZoneId = "",
}: {
  scope: Scope;
  /** Sits inside the Zones console's Dispatch tab: skip the page-level header and spacing. */
  embedded?: boolean;
  /** Pre-filters the board to the district of the zone the operator clicked on the map. */
  initialDistrictCode?: string;
  /** Pre-filters the board to the zone the operator clicked on the map ("" = all zones). */
  initialZoneId?: string;
}) {
  const session = useSession();
  const districts = useDistricts();
  const [orders, setOrders] = useState<AdminDeliveryOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [district, setDistrict] = useState(
    scope === "DISTRICT" ? (session?.districtCode ?? "") : initialDistrictCode,
  );
  const [zoneId, setZoneId] = useState(initialZoneId);
  const [status, setStatus] = useState<StatusFilter>("ALL");
  const [storeId, setStoreId] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  // A waiting order's age and accept countdown are read from readyAt / expiresAt on this clock,
  // so one ticker re-renders the pills; nothing is fetched for them.
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 15000);
    return () => clearInterval(id);
  }, []);

  // The Zones console owns the district + zone selection, so a clicked zone re-filters this board.
  useEffect(() => {
    if (scope === "SUPER") setDistrict(initialDistrictCode);
  }, [initialDistrictCode, scope]);

  useEffect(() => {
    setZoneId(initialZoneId);
  }, [initialZoneId]);

  const [selected, setSelected] = useState<AdminDeliveryOrder | null>(null);
  const [riders, setRiders] = useState<DeliveryRiderCandidate[]>([]);
  const [ridersLoading, setRidersLoading] = useState(false);
  const [includeOffline, setIncludeOffline] = useState(false);
  const [riderId, setRiderId] = useState("");
  const [payoutMode, setPayoutMode] = useState<DeliveryPayoutMode | "">("");
  const [busy, setBusy] = useState(false);
  const [payoutAccounts, setPayoutAccounts] = useState<PayoutAccountRow[]>([]);

  useEffect(() => {
    let active = true;
    fetchPayoutAccounts("VERIFIED")
      .then((rows) => {
        if (active) setPayoutAccounts(rows);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [selected]);

  const load = useCallback(async () => {
    if (!remoteConfigured()) {
      setOrders([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const items = await listAdminDeliveryOrders({
        district: scope === "SUPER" ? district || undefined : undefined,
        zoneId: zoneId || undefined,
        status: status === "ALL" ? undefined : status,
        storeId: storeId.trim() || undefined,
        from: from || undefined,
        to: to || undefined,
      });
      setOrders(items);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The gateway rejected the request.");
    } finally {
      setLoading(false);
    }
  }, [district, from, scope, status, storeId, to, zoneId]);

  useEffect(() => {
    void load();
  }, [load]);

  const orderKey = useCallback(
    (o: AdminDeliveryOrder) => o.orderId || o.customerOrderId,
    [],
  );

  const loadRiders = useCallback(async (order: AdminDeliveryOrder, offline: boolean) => {
    setRidersLoading(true);
    try {
      setRiders(await listAdminOrderRiders(orderKey(order), offline));
    } catch (err) {
      toast.error("Could not load riders", {
        description: err instanceof Error ? err.message : undefined,
      });
      setRiders([]);
    } finally {
      setRidersLoading(false);
    }
  }, [orderKey]);

  const openOrder = useCallback(
    async (order: AdminDeliveryOrder) => {
      setSelected(order);
      setRiderId("");
      setPayoutMode("");
      setRiders([]);
      setIncludeOffline(false);
      try {
        const detail = await getAdminDeliveryOrder(orderKey(order));
        setSelected(detail);
        await loadRiders(detail, false);
      } catch (err) {
        toast.error("Could not open this order", {
          description: err instanceof Error ? err.message : undefined,
        });
      }
    },
    [loadRiders, orderKey],
  );

  const allocate = useCallback<(allowInactiveZone?: boolean) => Promise<void>>(
    async (allowInactiveZone = false) => {
      if (!selected || !riderId || !payoutMode) return;
      setBusy(true);
      try {
        await allocateDeliveryOrder(orderKey(selected), {
          riderId,
          payoutMode,
          allowInactiveZone,
        });
        toast.success("Rider allocated — 45 second accept window started");
        setSelected(null);
        await load();
      } catch (err) {
        // The gateway refuses a rider parked in a zone the platform has not opened (DRAFT,
        // PAUSED, ARCHIVED). The override is an explicit second press, never silent.
        if (err instanceof ApiError && err.code === "zone_not_live") {
          const zoneStatus = err.details?.["zoneStatus"] ?? "";
          toast.message("This rider's zone is not live", {
            description: `${zoneStatus || "Not LIVE"} — allocate anyway to override.`,
            action: { label: "Allocate anyway", onClick: () => void allocate(true) },
          });
          return;
        }
        toast.error("Allocation failed", {
          description: err instanceof Error ? err.message : undefined,
        });
      } finally {
        setBusy(false);
      }
    },
    [load, orderKey, payoutMode, riderId, selected],
  );

  const totalValue = useMemo(
    () => orders.reduce((sum, o) => sum + o.orderValuePaisa, 0),
    [orders],
  );
  const unassignedCount = orders.filter((o) => o.status === "UNASSIGNED").length;
  const offerPendingCount = orders.filter((o) => o.status === "ASSIGNED").length;
  const rejectedCount = orders.filter((o) => o.status === "REJECTED").length;
  const hasFilters =
    status !== "ALL" ||
    storeId.trim() !== "" ||
    from !== "" ||
    to !== "" ||
    zoneId !== "" ||
    (scope === "SUPER" && district !== "");
  const clearFilters = useCallback(() => {
    setStatus("ALL");
    setStoreId("");
    setFrom("");
    setTo("");
    setZoneId("");
    if (scope === "SUPER") setDistrict("");
  }, [scope]);

  return (
    <div className="space-y-4">
      {embedded ? null : (
        <PageHeader
          title="Manual delivery allocation"
          description="Assign a rider by road distance and choose the payout mode. District admins see only their district; riders are never district-restricted."
        />
      )}

      <KpiStrip
        items={[
          {
            label: "Orders waiting",
            value: loading ? "…" : String(orders.length),
            info: "PACKED orders with no active rider, plus assigned offers not yet accepted.",
          },
          {
            label: "Unassigned",
            value: loading ? "…" : String(unassignedCount),
            info: "Orders with no rider offer out yet — allocate one now.",
          },
          {
            label: "Offer pending",
            value: loading ? "…" : String(offerPendingCount),
            info: "Rider offers waiting for the 45-second accept window.",
          },
          {
            label: "Rejected",
            value: loading ? "…" : String(rejectedCount),
            info: "Rider declined the offer — needs a new rider.",
          },
          {
            label: "Value waiting",
            value: loading ? "…" : formatINR(totalValue),
            info: "Total order value of the waiting orders in the current scope.",
          },
        ]}
      />

      <div className="rounded-lg border border-border bg-card px-3 py-2.5">
        <p className="text-[11px] font-medium uppercase tracking-[0.06em] text-muted-foreground">
          District payout account
        </p>
        {payoutAccounts.length === 0 ? (
          <p className="mt-1 text-[12px] text-muted-foreground">
            No verified district payout account yet.
          </p>
        ) : (
          <div className="mt-1 space-y-1">
            {payoutAccounts
              .filter((a) => !district || a.districtCode === district)
              .slice(0, 4)
              .map((a) => (
                <div key={a.accountId} className="flex flex-wrap items-center gap-2 text-[12px]">
                  <span className="num font-medium">{a.districtCode}</span>
                  <span>{a.beneficiaryName}</span>
                  <span className="num text-muted-foreground">{a.bankName}</span>
                  <span className="num text-muted-foreground">····{a.accountNumber.slice(-4)}</span>
                  <span className="num text-muted-foreground">{a.ifscCode}</span>
                  {a.upiId ? <span className="num text-muted-foreground">{a.upiId}</span> : null}
                </div>
              ))}
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-end gap-2">
        {scope === "SUPER" ? (
          <div className="space-y-1">
            <Label htmlFor="district-filter" className="text-[11px] text-muted-foreground">
              District
            </Label>
            <select
              id="district-filter"
              className="h-[36px] rounded-md border border-border bg-background px-3 text-[13px]"
              value={district}
              onChange={(e) => setDistrict(e.target.value)}
            >
              <option value="">All districts</option>
              {districts.map((d) => (
                <option key={d.districtCode} value={d.districtCode}>
                  {d.name} ({d.districtCode})
                </option>
              ))}
            </select>
          </div>
        ) : null}
        {zoneId ? (
          <div className="space-y-1">
            <Label className="text-[11px] text-muted-foreground">Zone</Label>
            <div>
              <Button
                size="sm"
                variant="outline"
                className="h-[36px]"
                onClick={() => setZoneId("")}
                title="Clear the zone filter and show every zone"
              >
                {zoneId} · All zones
              </Button>
            </div>
          </div>
        ) : null}
        <div className="space-y-1">
          <Label htmlFor="status-filter" className="text-[11px] text-muted-foreground">
            Status
          </Label>
          <select
            id="status-filter"
            className="h-[36px] rounded-md border border-border bg-background px-3 text-[13px]"
            value={status}
            onChange={(e) => setStatus(e.target.value as StatusFilter)}
          >
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {s === "ALL" ? "All pending" : s}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-1">
          <Label htmlFor="store-filter" className="text-[11px] text-muted-foreground">
            Store ID
          </Label>
          <Input
            id="store-filter"
            className="h-[36px] w-40"
            placeholder="store-…"
            value={storeId}
            onChange={(e) => setStoreId(e.target.value)}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="from-filter" className="text-[11px] text-muted-foreground">
            From
          </Label>
          <Input
            id="from-filter"
            type="date"
            className="h-[36px] w-40"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="to-filter" className="text-[11px] text-muted-foreground">
            To
          </Label>
          <Input
            id="to-filter"
            type="date"
            className="h-[36px] w-40"
            value={to}
            onChange={(e) => setTo(e.target.value)}
          />
        </div>
        <Button variant="outline" onClick={() => void load()} disabled={loading}>
          Refresh
        </Button>
        {hasFilters ? (
          <Button variant="ghost" onClick={clearFilters} disabled={loading}>
            Clear filters
          </Button>
        ) : null}
      </div>

      <SectionCard
        title="Orders awaiting allocation"
        description="PACKED orders with no active rider, plus assigned offers that have not been accepted."
        bodyClassName="p-0"
      >
        <DataShell
          loading={loading}
          error={error}
          isEmpty={orders.length === 0}
          empty={
            hasFilters ? (
              <EmptyState
                title="No orders match these filters"
                description="Widen the district, status, store or date range — or clear the filters to see every order awaiting allocation."
                action={
                  <Button variant="outline" onClick={clearFilters}>
                    Clear filters
                  </Button>
                }
              />
            ) : (
              <EmptyState
                title="Nothing waiting"
                description="Every delivery-ready order in this scope already has a rider."
              />
            )
          }
        >
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Order</TableHead>
                <TableHead>District</TableHead>
                <TableHead>Store</TableHead>
                <TableHead>Customer</TableHead>
                <TableHead className="text-right">Distance</TableHead>
                <TableHead className="text-right">Value</TableHead>
                <TableHead>Ready</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Action</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {orders.map((order) => (
                <TableRow key={orderKey(order)} className="h-12">
                  <TableCell className="num text-[12px] font-medium">
                    {order.customerOrderId}
                    {order.orderId ? (
                      <span className="block text-[11px] text-muted-foreground">
                        {order.orderId}
                      </span>
                    ) : null}
                  </TableCell>
                  <TableCell className="text-[12px]">
                    {order.districtCode
                      ? `${order.districtCode} · ${districtName(districts, order.districtCode)}`
                      : "—"}
                  </TableCell>
                  <TableCell className="max-w-[180px] truncate text-[13px]">
                    {order.storeName}
                  </TableCell>
                  <TableCell className="text-[13px]">
                    {order.customerName || "—"}
                    {order.dropAddress ? (
                      <span className="block max-w-[220px] truncate text-[11px] text-muted-foreground">
                        {order.dropAddress}
                      </span>
                    ) : null}
                  </TableCell>
                  <TableCell className="num text-right text-[12px]">
                    {(order.distanceMeters / 1000).toFixed(1)} km
                  </TableCell>
                  <TableCell className="num text-right text-[12px]">
                    {formatINR(order.orderValuePaisa)}
                  </TableCell>
                  <TableCell className="num text-[12px]">
                    {order.readyAt ? formatDateTime(order.readyAt) : "—"}
                  </TableCell>
                  <TableCell>
                    <StatusPill status={order.status} />
                    <span className="mt-0.5 block">
                      <WaitPill readyAt={order.readyAt} expiresAt={order.expiresAt} now={now} />
                    </span>
                  </TableCell>
                  <TableCell className="text-right">
                    <Button size="sm" variant="outline" onClick={() => void openOrder(order)}>
                      Allocate
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </DataShell>
      </SectionCard>

      <Dialog open={selected !== null} onOpenChange={(open) => !open && setSelected(null)}>
        <DialogContent className="max-w-2xl">
          {selected ? (
            <>
              <DialogHeader>
                <DialogTitle>Allocate rider</DialogTitle>
                <DialogDescription>
                  {selected.customerOrderId} · {selected.storeName} ·{" "}
                  {selected.districtCode
                    ? `${selected.districtCode} · ${districtName(districts, selected.districtCode)}`
                    : "No district"}
                </DialogDescription>
              </DialogHeader>

              <div className="grid gap-3 rounded-lg border border-border p-3 text-[12px] sm:grid-cols-2">
                <div>
                  <p className="text-[11px] text-muted-foreground">Pickup</p>
                  <p className="mt-0.5 font-medium">{selected.storeName}</p>
                  <p className="text-muted-foreground">{selected.storeAddress || "—"}</p>
                </div>
                <div>
                  <p className="text-[11px] text-muted-foreground">Drop</p>
                  <p className="mt-0.5 font-medium">{selected.customerName || "Customer"}</p>
                  <p className="text-muted-foreground">{selected.dropAddress || "—"}</p>
                  <p className="num text-muted-foreground">
                    {selected.customerPhone || "Phone unavailable"}
                  </p>
                </div>
                <div>
                  <p className="text-[11px] text-muted-foreground">Estimated distance</p>
                  <p className="num mt-0.5 font-medium">
                    {(selected.distanceMeters / 1000).toFixed(1)} km
                  </p>
                </div>
                <div>
                  <p className="text-[11px] text-muted-foreground">Order value</p>
                  <p className="num mt-0.5 font-medium">{formatINR(selected.orderValuePaisa)}</p>
                </div>
              </div>

              {selected.dropPhotoKey ? <DropPhotoTile orderId={orderKey(selected)} /> : null}

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <p className="inline-flex items-center gap-1.5 text-[13px] font-semibold">
                    Available riders
                    <ComponentHelp
                      helpKey="pattern:allocation-rider-picker"
                      label="About picking a rider"
                    />
                  </p>
                  <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                    <input
                      type="checkbox"
                      checked={includeOffline}
                      onChange={(e) => {
                        const next = e.target.checked;
                        setIncludeOffline(next);
                        if (selected) void loadRiders(selected, next);
                      }}
                    />
                    Show offline riders
                  </label>
                </div>
                <div className="max-h-64 overflow-y-auto rounded-lg border border-border">
                  {ridersLoading ? (
                    <p className="p-4 text-[12px] text-muted-foreground">Loading riders…</p>
                  ) : riders.length === 0 ? (
                    <p className="p-4 text-[12px] text-muted-foreground">
                      No eligible rider is online. Toggle offline riders or ask a rider to go
                      online.
                    </p>
                  ) : (
                    riders.map((rider) => (
                      <label
                        key={rider.riderId}
                        className="flex cursor-pointer items-center gap-3 border-b border-border px-3 py-2 last:border-0 hover:bg-accent/40"
                      >
                        <input
                          type="radio"
                          name="rider"
                          checked={riderId === rider.riderId}
                          onChange={() => setRiderId(rider.riderId)}
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[13px] font-medium">
                            {rider.fullName}{" "}
                            <span className="text-[11px] font-normal text-muted-foreground">
                              {rider.vehicleType.replace(/_/g, " ").toLowerCase()}
                            </span>
                          </span>
                          <span className="num block text-[11px] text-muted-foreground">
                            {rider.phone || "—"} · load {rider.currentLoad}/{rider.maxCapacity} ·
                            rating {rider.rating.toFixed(1)}
                          </span>
                          {/* A rider parked in a zone the platform has not opened needs the
                              override, so the picker says so before the allocation is tried. */}
                          {rider.zoneStatus && !zoneIsLive(rider.zoneStatus) ? (
                            <span className="mt-0.5 inline-flex items-center gap-1 rounded border border-warning/40 bg-warning/10 px-1.5 py-0.5 text-[10px] text-warning">
                              <AlertTriangle className="size-3" />
                              zone {rider.zoneCode || rider.zoneId} · {rider.zoneStatus}
                            </span>
                          ) : null}
                        </span>
                        <span className="num shrink-0 text-right text-[11px]">
                          <span className="block font-semibold">
                            {rider.distanceMeters >= 0
                              ? `${(rider.distanceMeters / 1000).toFixed(1)} km`
                              : "—"}
                          </span>
                          <span className={rider.online ? "text-success" : "text-muted-foreground"}>
                            {rider.online ? "online" : "offline"}
                          </span>
                        </span>
                      </label>
                    ))
                  )}
                </div>
              </div>

              <div className="space-y-2">
                <p className="inline-flex items-center gap-1.5 text-[13px] font-semibold">
                  Payout mode (required)
                  <ComponentHelp
                    helpKey="pattern:allocation-payout-mode"
                    label="About payout mode"
                  />
                </p>
                <div className="grid gap-2 sm:grid-cols-2">
                  {(["AUTOMATED", "MANUAL"] as DeliveryPayoutMode[]).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => setPayoutMode(mode)}
                      className={`rounded-lg border p-3 text-left text-[12px] transition-colors ${
                        payoutMode === mode
                          ? "border-primary bg-primary/5 ring-1 ring-primary"
                          : "border-border hover:bg-accent/40"
                      }`}
                    >
                      <span className="block font-semibold">{mode}</span>
                      <span className="mt-0.5 block text-muted-foreground">
                        {mode === "AUTOMATED"
                          ? "System calculates fare from distance + rate card."
                          : "Admin records the travelled distance and pays the rider manually."}
                      </span>
                    </button>
                  ))}
                </div>
                <p className="num text-[12px] text-muted-foreground">
                  Rate-card preview:{" "}
                  <span className="font-semibold text-foreground">
                    {selected.calculatedFarePaisa != null
                      ? formatINR(selected.calculatedFarePaisa)
                      : "Calculated at allocation"}
                  </span>
                </p>
              </div>

              <div className="flex justify-end gap-2">
                <Button variant="outline" onClick={() => setSelected(null)} disabled={busy}>
                  Cancel
                </Button>
                <Button
                  onClick={() => void allocate()}
                  disabled={busy || !riderId || !payoutMode}
                >
                  {busy ? "Allocating…" : "Allocate rider"}
                </Button>
              </div>
            </>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}

/**
 * A waiting order's age: the 45-second accept window counting down when the offer is out
 * (`expiresAt`), else how long the order has been ready (`readyAt`). Both timestamps already
 * ride on the board payload, so nothing is fetched — and an order with neither renders nothing.
 */
function WaitPill({
  readyAt,
  expiresAt,
  now,
}: {
  readyAt?: string | undefined;
  expiresAt?: string | undefined;
  now: number;
}) {
  if (expiresAt) {
    const left = Math.round((new Date(expiresAt).getTime() - now) / 1000);
    if (Number.isFinite(left)) {
      return (
        <span
          className={
            left <= 0 ? "num text-[11px] text-muted-foreground" : "num text-[11px] text-warning"
          }
        >
          {left <= 0 ? "offer expired" : `accept ${left}s`}
        </span>
      );
    }
  }
  if (readyAt) {
    const mins = Math.floor((now - new Date(readyAt).getTime()) / 60000);
    if (Number.isFinite(mins) && mins >= 0) {
      return <span className="num text-[11px] text-muted-foreground">waiting {mins}m</span>;
    }
  }
  return null;
}



/**
 * Optional contactless drop proof (0258). The photo lives in the private R2 bucket and is read
 * through a short-lived signed URL fetched only when the operator asks for it, so opening the
 * drawer never presigns anything and a job with no photo shows nothing.
 */
function DropPhotoTile({ orderId }: { orderId: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function open() {
    setBusy(true);
    setError(null);
    try {
      setUrl((await getAdminDeliveryOrderDropPhoto(orderId)).url);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load the drop photo");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="rounded-lg border border-border p-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-[11px] text-muted-foreground">Drop photo</p>
        {url ? null : (
          <Button size="sm" variant="outline" onClick={() => void open()} disabled={busy}>
            {busy ? "Loading…" : "View photo"}
          </Button>
        )}
      </div>
      {error ? <p className="mt-1 text-[11px] text-destructive">{error}</p> : null}
      {url ? (
        <img
          src={url}
          alt="Drop proof photo"
          className="mt-2 max-h-56 w-full rounded-md object-contain"
        />
      ) : null}
    </div>
  );
}
