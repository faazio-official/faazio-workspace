"use client";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { ClipboardList, Clock, Copy, Receipt, Search } from "lucide-react";
import { OrdersTopBar } from "@/components/sellers/shells";
import { ShopStatusStrip } from "@/components/sellers/ShopStatusStrip";
import { useVisibleViewport } from "@/components/sellers/useVisibleViewport";
import { EmptyState, PillTabs, RadioRow, SectorBadge, Sheet } from "@/components/sellers/kit";
import {
  acceptOrder,
  advanceOrder,
  bumpOrderPrepTime,
  fetchSellerPickupOtp,
  packOrder,
  rejectOrder,
  updateStock,
  type SellerPickupOtp,
} from "@/lib/api";
import { useOrders, useSellerScope } from "@/lib/api/hooks";
import { getSellerRiderETA, type SellerRiderETA } from "@/lib/api/delivery";
import { useSellerMutation } from "@/lib/api/useSellerMutation";
import { formatDateTime, formatINR } from "@/lib/format";
import { orderStatusLabel } from "@/lib/sector";
import { cn } from "@/lib/utils";
import type { OrderRecord, OrderStatus } from "@/data/types";

type TabKey = "NEW" | "PACKED" | "SHIPPED" | "DELIVERED";

/** Default restock ETA (minutes) when a line is flipped back in stock from an order card. */
const RESTOCK_ETA_MINUTES = 120;

const TAB_KEYS: TabKey[] = ["NEW", "PACKED", "SHIPPED", "DELIVERED"];

/**
 * Accept is NEW → ACCEPTED; the seller then packs (ACCEPTED → PACKED), which dispatches a rider.
 * The Packed tab holds both so an accepted-but-not-yet-packed order never vanishes from the board.
 */
const NEXT: Partial<Record<OrderStatus, { to: OrderStatus; label: string }>> = {
  ACCEPTED: { to: "PACKED", label: "Mark packed" },
  PACKED: { to: "SHIPPED", label: "Handed over" },
  SHIPPED: { to: "DELIVERED", label: "Mark delivered" },
};

/** Countdown line under the pickup code; the code is dead once the expiry passes. */
function pickupOtpRemaining(expiresAt: string, now: number): string {
  const ms = new Date(expiresAt).getTime() - now;
  if (!Number.isFinite(ms)) return "Read this code to the rider at pickup.";
  if (ms <= 0) return "This code has expired. Close this sheet and open Pickup OTP from the order card again.";
  const mins = Math.floor(ms / 60000);
  const secs = Math.floor((ms % 60000) / 1000);
  return `Valid for ${mins}:${String(secs).padStart(2, "0")} — share only with the rider at the counter.`;
}

/** Tab → the order statuses it shows. `PACKED` covers the accepted-awaiting-pack step too. */
const TAB_STATUSES: Record<TabKey, OrderStatus[]> = {
  NEW: ["NEW"],
  PACKED: ["ACCEPTED", "PACKED"],
  SHIPPED: ["SHIPPED", "OUT_FOR_DELIVERY"],
  DELIVERED: ["DELIVERED"],
};

/** Reject reasons conditioned on the active shop's sector — no kitchen excuses on a Mart/Pharmacy. */
const REJECT_BY_SECTOR: Record<string, string[]> = {
  FOOD: ["Items out of stock", "Kitchen is full", "Restaurant closing soon", "Customer requested", "Other"],
  DEFAULT: ["Items out of stock", "Shop closed", "Customer requested", "Other"],
};

function slaLeft(iso: string): string {
  const h = (new Date(iso).getTime() - Date.now()) / 3600000;
  return h > 0 ? `${h.toFixed(1)}h left` : "SLA overdue";
}

/**
 * Compact rider ETA pill for an active order card (0257): one ₹0 projection from the rider's
 * Valkey heartbeat, polled every 30 s. A muted pill means no live fix (stale/unassigned) and a
 * skeleton means the first read is still in flight — an ETA is never invented.
 */
function RiderETAPill({ orderId }: { orderId: string }) {
  const [eta, setEta] = useState<SellerRiderETA | null>(null);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let alive = true;
    const load = () => {
      getSellerRiderETA(orderId)
        .then((next) => {
          if (!alive) return;
          setEta(next);
          setLoading(false);
        })
        .catch(() => {
          if (alive) setLoading(false);
        });
    };
    load();
    const id = window.setInterval(load, 30_000);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, [orderId]);
  if (loading) {
    return <span className="h-5 w-20 animate-pulse rounded-full bg-muted" aria-label="Loading rider ETA" />;
  }
  if (!eta) {
    return (
      <span className="rounded-full border border-border px-2 py-0.5 text-[10px] font-semibold text-muted-foreground">
        Rider ETA —
      </span>
    );
  }
  if (eta.label) {
    return (
      <span className="rounded-full bg-foreground px-2 py-0.5 text-[10px] font-semibold tabular-nums text-background">
        {eta.label}
      </span>
    );
  }
  if (eta.status !== "EN_ROUTE" || eta.etaMinutes === undefined) {
    return (
      <span className="rounded-full border border-border px-2 py-0.5 text-[10px] font-semibold text-muted-foreground">
        Rider ETA —
      </span>
    );
  }
  return (
    <span className="rounded-full bg-foreground px-2 py-0.5 text-[10px] font-semibold tabular-nums text-background">
      Rider {eta.etaMinutes} min away
    </span>
  );
}

function OrderCard({
  o,
  busy,
  onReject,
  onAdvance,
  onBump,
  onShowOtp,
}: {
  o: OrderRecord;
  busy: boolean;
  onReject: () => void;
  onAdvance: (prepMinutes?: number) => void;
  onBump: () => void;
  onShowOtp: () => void;
}) {
  const next = NEXT[o.status];
  const [prep, setPrep] = useState(15);
  const [oos, setOos] = useState<Record<string, boolean>>({});
  return (
    <div className="overflow-hidden rounded-2xl border border-border bg-card">
      <Link href={`/seller/orders/${encodeURIComponent(o.orderId)}`} className="block p-4">
        <span className="shrink-0">
          <SectorBadge sector={o.sector} />
        </span>
        <div className="mt-2 flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="truncate text-base font-bold">#{o.orderId}</p>
            <p className="truncate text-[11px] text-muted-foreground">{o.customerName}</p>
          </div>
          <span className="shrink-0 text-[11px] text-muted-foreground">{formatDateTime(o.placedAt)}</span>
        </div>
        <div className="mt-3 space-y-2 border-t border-dashed border-border pt-3 text-xs">
          <div className="flex justify-between">
            <span className="flex items-center gap-2">
              <ClipboardList className="h-3.5 w-3.5" />
              Details
            </span>
            <span>{o.itemsCount} items</span>
          </div>
          <div className="flex justify-between">
            <span className="flex items-center gap-2">
              <Receipt className="h-3.5 w-3.5" />
              Total bill
            </span>
            <span className="font-semibold">{formatINR(o.amountPaisa)}</span>
          </div>
          {o.priceBreakdown ? (
            <div className="space-y-0.5 pl-5 text-[11px] text-muted-foreground">
              <div className="flex justify-between">
                <span>Items (incl. tax)</span>
                <span>{formatINR(o.priceBreakdown.itemsPaisa)}</span>
              </div>
              {o.priceBreakdown.platformFeePaisa + o.priceBreakdown.platformGstPaisa > 0 ? (
                <div className="flex justify-between">
                  <span>Platform fee</span>
                  <span>{formatINR(o.priceBreakdown.platformFeePaisa + o.priceBreakdown.platformGstPaisa)}</span>
                </div>
              ) : null}
              {o.priceBreakdown.deliveryFeePaisa > 0 ? (
                <div className="flex justify-between">
                  <span>Delivery fee</span>
                  <span>{formatINR(o.priceBreakdown.deliveryFeePaisa)}</span>
                </div>
              ) : null}
            </div>
          ) : null}
          {o.tipPaisa ? (
            <div className="flex justify-between">
              <span className="flex items-center gap-2">
                <Receipt className="h-3.5 w-3.5" />
                Customer tip
              </span>
              <span className="font-semibold">{formatINR(o.tipPaisa)}</span>
            </div>
          ) : null}
          {o.splitCount && o.splitCount > 1 ? (
            <div className="flex justify-between text-muted-foreground">
              <span>Split pickups</span>
              <span className="num">{o.splitCount}</span>
            </div>
          ) : null}
          {o.status === "ACCEPTED" || o.status === "PACKED" || o.status === "SHIPPED" ? (
            <div className="flex justify-between">
              <span className="flex items-center gap-2">
                <Clock className="h-3.5 w-3.5" />
                Rider
              </span>
              <RiderETAPill orderId={o.orderId} />
            </div>
          ) : null}
        </div>
      </Link>
      {o.lineItems && o.lineItems.length > 0 ? (
        <div className="px-4 pb-3">
          <div className="space-y-1.5 border-t border-dashed border-border pt-2 text-xs">
            {o.lineItems.map((line, i) => {
              const id = line.productId;
              const out = id ? (oos[id] ?? false) : false;
              return (
                <div key={id ?? `${i}`} className="flex items-center justify-between gap-2">
                  <span className={cn("min-w-0 truncate", out && "text-muted-foreground line-through")}>
                    <span className="tabular-nums">{line.qty}×</span> {line.name}
                    {line.variant ? ` · ${line.variant}` : ""}
                  </span>
                  {id ? (
                    <button
                      type="button"
                      onClick={async (e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        const nextInStock = out;
                        setOos((m) => ({ ...m, [id]: !nextInStock }));
                        const ok = await updateStock(id, nextInStock, RESTOCK_ETA_MINUTES);
                        if (!ok) {
                          setOos((m) => ({ ...m, [id]: nextInStock }));
                          return;
                        }
                        toast.success(
                          nextInStock
                            ? `${line.name} is back in stock`
                            : `${line.name} marked out of stock`,
                        );
                      }}
                      className={cn(
                        "inline-flex min-h-11 shrink-0 items-center rounded-md border px-2 py-0.5 text-[10px] font-semibold sm:min-h-0",
                        out ? "border-border bg-card text-foreground" : "border-border bg-muted text-muted-foreground",
                      )}
                    >
                      {out ? "Back in stock" : "Mark out"}
                    </button>
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>
      ) : null}
      {o.status === "NEW" || next ? (
        <div className="flex items-center gap-2 border-t border-border bg-muted/50 px-4 py-2.5">
          <span className="flex flex-1 items-center gap-1 text-[11px] text-muted-foreground">
            <Clock className="h-3 w-3" />
            {o.status === "NEW" ? slaLeft(o.slaDueAt) : `SLA ${slaLeft(o.slaDueAt)}`}
          </span>
          {o.status === "NEW" ? (
            <div className="flex flex-col items-end gap-1.5">
              <div className="flex items-center gap-1" role="group" aria-label="Cooking time">
                {[10, 15, 20].map((minutes) => (
                  <button
                    key={minutes}
                    type="button"
                    onClick={() => setPrep(minutes)}
                    aria-pressed={prep === minutes}
                    className={cn(
                      "inline-flex min-h-11 items-center rounded-md border px-2 py-1 text-[11px] font-semibold sm:min-h-0",
                      prep === minutes
                        ? "border-foreground bg-foreground text-background"
                        : "border-border bg-card",
                    )}
                  >
                    {minutes}m
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={onReject}
                  disabled={busy}
                  className="inline-flex min-h-11 items-center rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-semibold disabled:opacity-40 sm:min-h-0"
                >
                  Reject
                </button>
                <button
                  onClick={() => onAdvance(prep)}
                  disabled={busy}
                  className="inline-flex min-h-11 items-center rounded-lg bg-foreground px-3 py-1.5 text-xs font-semibold text-background disabled:opacity-40 sm:min-h-0"
                >
                  {busy ? "Saving…" : `Accept · ${prep}m`}
                </button>
              </div>
            </div>
          ) : next ? (
            <div className="flex items-center gap-2">
              {o.status === "ACCEPTED" ? (
                <button
                  onClick={onBump}
                  disabled={busy}
                  className="inline-flex min-h-11 items-center rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-semibold disabled:opacity-40 sm:min-h-0"
                >
                  +5 min
                </button>
              ) : null}
              {o.status === "PACKED" ? (
                <button
                  onClick={onShowOtp}
                  className="inline-flex min-h-11 items-center rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-semibold sm:min-h-0"
                >
                  Pickup OTP
                </button>
              ) : null}
              <button
                onClick={() => onAdvance()}
                disabled={busy}
                className="inline-flex min-h-11 items-center rounded-lg bg-foreground px-3 py-1.5 text-xs font-semibold text-background disabled:opacity-40 sm:min-h-0"
              >
                {busy ? "Saving…" : o.status === "ACCEPTED" ? "Ready · Mark packed" : next.label}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function SellerOrders() {
  const { sellerId, storeId, activeStore } = useSellerScope();
  const sector = activeStore?.sector;
  const orders = useOrders({ sellerId, storeId });
  const [tab, setTab] = useState<TabKey>("NEW");
  const [otpFor, setOtpFor] = useState<OrderRecord | null>(null);
  const [pickupOtp, setPickupOtp] = useState<SellerPickupOtp | null>(null);
  const [otpLoading, setOtpLoading] = useState(false);
  const [otpError, setOtpError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [q, setQ] = useState("");
  const [searching, setSearching] = useState(false);
  const [rejecting, setRejecting] = useState<OrderRecord | null>(null);
  const rejectReasons = REJECT_BY_SECTOR[sector ?? "DEFAULT"] ?? REJECT_BY_SECTOR["DEFAULT"]!;
  const [reason, setReason] = useState<string>(rejectReasons[0]!);

  const otpRequest = useRef(0);
  const openPickupOtp = async (order: OrderRecord) => {
    const request = ++otpRequest.current;
    setOtpFor(order);
    setPickupOtp(null);
    setOtpError(null);
    setOtpLoading(true);
    try {
      const next = await fetchSellerPickupOtp(order.orderId);
      // A slower response for an earlier card must never replace the OTP of the card opened last.
      if (request !== otpRequest.current) return;
      setPickupOtp(next);
    } catch (err) {
      if (request !== otpRequest.current) return;
      setOtpError(err instanceof Error ? err.message : "Could not load the pickup OTP.");
    } finally {
      if (request === otpRequest.current) setOtpLoading(false);
    }
  };

  // Live countdown on the visible code; the interval only runs while the sheet is open.
  useEffect(() => {
    if (otpFor === null) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [otpFor]);

  const closePickupOtp = () => {
    otpRequest.current += 1;
    setOtpFor(null);
    setPickupOtp(null);
    setOtpError(null);
  };

  // Every status write is awaited: the toast (and the card's new status) only appear once the
  // gateway has committed the row, so a failed write rolls the optimistic card back and says so.
  const advance = useSellerMutation(
    (order: OrderRecord, prepMinutes?: number) => {
      if (order.status === "NEW") return acceptOrder(order.orderId, prepMinutes);
      if (order.status === "ACCEPTED") return packOrder(order.orderId);
      const target = NEXT[order.status];
      if (!target) return Promise.resolve();
      return advanceOrder(order.orderId, target.to);
    },
    { success: "Order updated", errorTitle: "Could not update the order" },
  );
  const bumpPrep = useSellerMutation(
    (order: OrderRecord) => bumpOrderPrepTime(order.orderId, 5),
    {
      success: "Dispatch pushed back 5 minutes",
      errorTitle: "Could not bump the cooking time",
    },
  );
  const reject = useSellerMutation(
    (order: OrderRecord, why: string) => rejectOrder(order.orderId, why),
    {
      success: "Order rejected — the customer is refunded",
      errorTitle: "Could not reject the order",
      onSuccess: () => setRejecting(null),
    },
  );

  // The active shop can change under this page (StoreSwitcher in the header); reset the selected
  // reject reason when the sector's reason list changes so a food excuse never leaks to a Mart order.
  useEffect(() => {
    setReason((current) => (rejectReasons.includes(current) ? current : rejectReasons[0]!));
  }, [rejectReasons]);

  const sorted = [...orders].sort((a, b) => b.placedAt.localeCompare(a.placedAt));
  // One search field for the whole board: it narrows the open tab and the closed strip together, by
  // order id or customer name.
  const ql = q.trim().toLowerCase();
  const matchesQuery = (o: OrderRecord) =>
    !ql || o.orderId.toLowerCase().includes(ql) || o.customerName.toLowerCase().includes(ql);
  const list = sorted.filter((o) => TAB_STATUSES[tab].includes(o.status) && matchesQuery(o));
  // The closed strip holds cancellations only.
  const closed = sorted.filter((o) => o.status === "CANCELLED" && matchesQuery(o));
  const tabs = TAB_KEYS.map((key) => {
    const label = orderStatusLabel(key, sector);
    const count = orders.filter((o) => TAB_STATUSES[key].includes(o.status)).length;
    return count > 0 ? { key, label, count } : { key, label };
  });
  // On a phone the keyboard covers the bottom of the page, so a focused field near it would be typed
  // blind. While the field has focus and the visible box is shorter than the window, pin the field just
  // above the keyboard instead of leaving it in the flow.
  const viewport = useVisibleViewport(searching);
  const lifted = searching && viewport?.covered === true;
  const liftStyle =
    lifted && viewport && typeof window !== "undefined"
      ? { bottom: Math.max(8, window.innerHeight - (viewport.top + viewport.height) + 8) }
      : undefined;

  return (
    <>
      <OrdersTopBar />
      <div className="space-y-3 px-4 pt-3">
        <ShopStatusStrip />
        <div
          className={cn(
            "flex min-h-11 items-center gap-2 rounded-xl border border-border bg-card px-3 py-2 sm:min-h-0",
            lifted && "fixed inset-x-4 z-40",
          )}
          style={liftStyle}
        >
          <Search className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
          <input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onFocus={() => setSearching(true)}
            onBlur={() => setSearching(false)}
            placeholder="Search by order ID or customer name"
            aria-label="Search orders"
            className="min-h-[44px] w-full bg-transparent text-[16px] outline-none md:min-h-0 md:text-sm"
          />
        </div>
        <PillTabs tabs={tabs} value={tab} onChange={setTab} />
        {list.length === 0 ? (
          <EmptyState
            text={
              ql
                ? "No orders match that search"
                : `No ${tabs.find((t) => t.key === tab)?.label.toLowerCase()} orders right now`
            }
          />
        ) : (
          <div className="grid gap-3 md:grid-cols-2">
            {list.map((o) => (
              <OrderCard
                key={o.orderId}
                o={o}
                busy={advance.pending}
                onReject={() => setRejecting(o)}
                onAdvance={(prepMinutes) => void advance.run(o, prepMinutes)}
                onBump={() => void bumpPrep.run(o)}
                onShowOtp={() => void openPickupOtp(o)}
              />
            ))}
          </div>
        )}

        {closed.length > 0 && (
          <section className="pt-2">
            <h2 className="px-1 pb-2 text-sm font-bold">Cancelled</h2>
            <div className="space-y-3">
              {closed.map((o) => (
                <Link
                  key={o.orderId}
                  href={`/seller/orders/${encodeURIComponent(o.orderId)}`}
                  className="flex items-center justify-between rounded-2xl border border-border bg-card px-4 py-3 text-sm"
                >
                  <span className="min-w-0">
                    <span className="block break-words font-semibold">#{o.orderId}</span>
                    <span className="block text-[11px] text-muted-foreground">{o.customerName}</span>
                  </span>
                  <span className="flex min-w-0 items-center gap-3">
                    <span className="whitespace-normal text-right text-[11px] text-muted-foreground">
                      Cancelled · {formatINR(o.amountPaisa)}
                    </span>
                    <span className="shrink-0 rounded bg-warning-soft px-1.5 py-0.5 text-[10px] font-bold uppercase text-warning">
                      {o.status}
                    </span>
                  </span>
                </Link>
              ))}
            </div>
          </section>
        )}
      </div>

      <Sheet open={otpFor !== null} onClose={closePickupOtp} title="Pickup OTP">
        <div className="pb-4">
          <p className="mb-3 text-center text-xs text-muted-foreground">
            {otpFor ? `Order #${otpFor.orderId}` : ""} — read this 4-digit code to the delivery partner
            at pickup.
          </p>
          {otpLoading ? (
            <div className="mx-auto my-4 flex justify-center gap-2">
              {[0, 1, 2, 3].map((i) => (
                <span key={i} className="h-20 w-16 animate-pulse rounded-2xl bg-muted" />
              ))}
            </div>
          ) : pickupOtp ? (
            <>
              <div
                className="mx-auto flex justify-center gap-2"
                aria-label={`Pickup OTP ${pickupOtp.otp.split("").join(" ")}`}
              >
                {pickupOtp.otp.split("").map((digit, i) => (
                  <span
                    key={i}
                    className="flex h-20 w-16 items-center justify-center rounded-2xl border border-border bg-card text-4xl font-semibold tabular-nums text-foreground"
                  >
                    {digit}
                  </span>
                ))}
              </div>
              <div className="mt-4 flex items-center justify-center gap-3">
                <button
                  onClick={() => {
                    void navigator.clipboard
                      .writeText(pickupOtp.otp)
                      .then(() => toast.success("Pickup OTP copied"))
                      .catch(() => toast.error("Could not copy the pickup OTP"));
                  }}
                  className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-semibold sm:min-h-0"
                >
                  <Copy className="h-3.5 w-3.5" />
                  Copy code
                </button>
              </div>
              <p className="mt-3 text-center text-[11px] text-muted-foreground">
                {pickupOtpRemaining(pickupOtp.expiresAt, now)}
              </p>
            </>
          ) : (
            <div className="mx-auto my-4 flex w-full items-center justify-center rounded-2xl border-2 border-dashed border-border px-4 py-8 text-center text-xs text-muted-foreground">
              {otpError ?? "This order has no active pickup yet."}
            </div>
          )}
        </div>
      </Sheet>

      <Sheet
        open={rejecting !== null}
        onClose={() => setRejecting(null)}
        title="Reason for rejection"
        footer={
          <div className="flex gap-2">
            <button
              onClick={() => setRejecting(null)}
              className="flex-1 rounded-xl border border-border bg-card px-4 py-3 text-sm font-semibold"
            >
              Back
            </button>
            <button
              className="inline-flex min-h-11 flex-1 items-center justify-center rounded-xl bg-foreground px-4 py-3 text-sm font-semibold text-background disabled:opacity-40"
              disabled={reject.pending}
              onClick={() => {
                if (!rejecting) return;
                void reject.run(rejecting, reason);
              }}
            >
              {reject.pending ? "Rejecting…" : "Reject order"}
            </button>
          </div>
        }
      >
        {rejectReasons.map((r) => (
          <RadioRow key={r} label={r} checked={reason === r} onClick={() => setReason(r)} />
        ))}
      </Sheet>
    </>
  );
}

export default SellerOrders;