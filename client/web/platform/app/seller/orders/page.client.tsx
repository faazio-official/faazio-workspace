"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { ClipboardList, Clock, Copy, Receipt } from "lucide-react";
import { OrdersHeaderIcons, OrdersTopBar } from "@/components/sellers/shells";
import { EmptyState, PillTabs, RadioRow, SectorBadge, Sheet } from "@/components/sellers/kit";
import {
  acceptOrder,
  advanceOrder,
  fetchSellerPickupOtp,
  packOrder,
  rejectOrder,
  type SellerPickupOtp,
} from "@/lib/api";
import { useOrders, useSellerScope } from "@/lib/api/hooks";
import { useSellerMutation } from "@/lib/api/useSellerMutation";
import { formatDateTime, formatINR } from "@/lib/format";
import { orderStatusLabel } from "@/lib/sector";
import type { OrderRecord, OrderStatus } from "@/data/types";

type TabKey = "NEW" | "PACKED" | "SHIPPED" | "DELIVERED" | "RETURNS";

const TAB_KEYS: TabKey[] = ["NEW", "PACKED", "SHIPPED", "DELIVERED", "RETURNS"];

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
  if (ms <= 0) return "This code has expired. Tap the pickup icon again for a fresh one.";
  const mins = Math.floor(ms / 60000);
  const secs = Math.floor((ms % 60000) / 1000);
  return `Valid for ${mins}:${String(secs).padStart(2, "0")} — share only with the rider at the counter.`;
}

/** Tab → the order statuses it shows. `PACKED` covers the accepted-awaiting-pack step too. */
const TAB_STATUSES: Record<TabKey, OrderStatus[]> = {
  NEW: ["NEW"],
  PACKED: ["ACCEPTED", "PACKED"],
  SHIPPED: ["SHIPPED"],
  DELIVERED: ["DELIVERED"],
  RETURNS: ["RETURNED"],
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

function OrderCard({
  o,
  busy,
  onReject,
  onAdvance,
  onShowOtp,
}: {
  o: OrderRecord;
  busy: boolean;
  onReject: () => void;
  onAdvance: () => void;
  onShowOtp: () => void;
}) {
  const next = NEXT[o.status];
  return (
    <div className="overflow-hidden rounded-2xl border border-border bg-card shadow-sm">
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
        </div>
      </Link>
      {o.status === "NEW" || next ? (
        <div className="flex items-center gap-2 border-t border-border bg-muted/50 px-4 py-2.5">
          <span className="flex flex-1 items-center gap-1 text-[11px] text-muted-foreground">
            <Clock className="h-3 w-3" />
            {o.status === "NEW" ? slaLeft(o.slaDueAt) : `SLA ${slaLeft(o.slaDueAt)}`}
          </span>
          {o.status === "NEW" ? (
            <div className="flex items-center gap-2">
              <button
                onClick={onReject}
                disabled={busy}
                className="rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-semibold disabled:opacity-40"
              >
                Reject
              </button>
              <button
                onClick={onAdvance}
                disabled={busy}
                className="rounded-lg bg-foreground px-3 py-1.5 text-xs font-semibold text-background disabled:opacity-40"
              >
                {busy ? "Saving…" : "Accept"}
              </button>
            </div>
          ) : next ? (
            <div className="flex items-center gap-2">
              {o.status === "PACKED" ? (
                <button
                  onClick={onShowOtp}
                  className="rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-semibold"
                >
                  Pickup OTP
                </button>
              ) : null}
              <button
                onClick={onAdvance}
                disabled={busy}
                className="rounded-lg bg-foreground px-3 py-1.5 text-xs font-semibold text-background disabled:opacity-40"
              >
                {busy ? "Saving…" : next.label}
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
  const online = activeStore ? activeStore.manualClosed !== true : true;
  const orders = useOrders({ sellerId, storeId });
  const [tab, setTab] = useState<TabKey>("NEW");
  const [search, setSearch] = useState(false);
  const [otpFor, setOtpFor] = useState<OrderRecord | null>(null);
  const [pickupOtp, setPickupOtp] = useState<SellerPickupOtp | null>(null);
  const [otpLoading, setOtpLoading] = useState(false);
  const [otpError, setOtpError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [q, setQ] = useState("");
  const [rejecting, setRejecting] = useState<OrderRecord | null>(null);
  const rejectReasons = REJECT_BY_SECTOR[sector ?? "DEFAULT"] ?? REJECT_BY_SECTOR["DEFAULT"]!;
  const [reason, setReason] = useState<string>(rejectReasons[0]!);

  const openPickupOtp = async (order: OrderRecord) => {
    setOtpFor(order);
    setPickupOtp(null);
    setOtpError(null);
    setOtpLoading(true);
    try {
      setPickupOtp(await fetchSellerPickupOtp(order.orderId));
    } catch (err) {
      setOtpError(err instanceof Error ? err.message : "Could not load the pickup OTP.");
    } finally {
      setOtpLoading(false);
    }
  };

  // Live countdown on the visible code; the interval only runs while the sheet is open.
  useEffect(() => {
    if (otpFor === null) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [otpFor]);

  const closePickupOtp = () => {
    setOtpFor(null);
    setPickupOtp(null);
    setOtpError(null);
  };

  // Every status write is awaited: the toast (and the card's new status) only appear once the
  // gateway has committed the row, so a failed write rolls the optimistic card back and says so.
  const advance = useSellerMutation(
    (order: OrderRecord) => {
      if (order.status === "NEW") return acceptOrder(order.orderId);
      if (order.status === "ACCEPTED") return packOrder(order.orderId);
      const target = NEXT[order.status];
      if (!target) return Promise.resolve();
      return advanceOrder(order.orderId, target.to);
    },
    { success: "Order updated", errorTitle: "Could not update the order" },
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
  const list = sorted.filter((o) => TAB_STATUSES[tab].includes(o.status));
  // Returned orders get their own tab, so the closed strip is cancellations only.
  const closed = sorted.filter((o) => o.status === "CANCELLED");
  const tabs = TAB_KEYS.map((key) => {
    const label = key === "RETURNS" ? "Returns & RTO" : orderStatusLabel(key, sector);
    const count = orders.filter((o) => TAB_STATUSES[key].includes(o.status)).length;
    return count > 0 ? { key, label, count } : { key, label };
  });
  const ql = q.toLowerCase();
  const found = sorted.filter(
    (o) => ql && (o.orderId.toLowerCase().includes(ql) || o.customerName.toLowerCase().includes(ql)),
  );

  return (
    <>
      <OrdersTopBar
        extra={
          <OrdersHeaderIcons
            onSearch={() => setSearch(true)}
            onScan={() => {
              const packed = sorted.find((o) => o.status === "PACKED");
              if (packed) void openPickupOtp(packed);
              else toast.info("No packed orders ready for pickup");
            }}
          />
        }
      />
      <div className="space-y-3 px-4 pt-3">
        {!online && (
          <Link
            href="/seller/restaurant-status"
            className="block rounded-xl bg-brand-soft px-4 py-2.5 text-xs font-semibold text-brand"
          >
            You are offline and not receiving new orders. Tap to go online →
          </Link>
        )}
        <PillTabs tabs={tabs} value={tab} onChange={setTab} />
        {tab === "DELIVERED" && (
          <Link
            href="/seller/order-history"
            className="block rounded-xl bg-info-soft px-4 py-2.5 text-xs text-info"
          >
            Want to see orders older than today? <b>View order history</b>
          </Link>
        )}
        {list.length === 0 ? (
          <EmptyState
            text={`No ${tabs.find((t) => t.key === tab)?.label.toLowerCase()} orders right now`}
          />
        ) : (
          <div className="grid gap-3 md:grid-cols-2">
            {list.map((o) => (
              <OrderCard
                key={o.orderId}
                o={o}
                busy={advance.pending}
                onReject={() => setRejecting(o)}
                onAdvance={() => void advance.run(o)}
                onShowOtp={() => void openPickupOtp(o)}
              />
            ))}
          </div>
        )}

        {closed.length > 0 && (
          <section className="pt-2">
            <h2 className="px-1 pb-2 text-sm font-bold">Cancelled & returns</h2>
            <div className="space-y-3">
              {closed.map((o) => (
                <Link
                  key={o.orderId}
                  href={`/seller/orders/${encodeURIComponent(o.orderId)}`}
                  className="flex items-center justify-between rounded-2xl border border-border bg-card px-4 py-3 text-sm shadow-sm"
                >
                  <span className="min-w-0">
                    <span className="block truncate font-semibold">#{o.orderId}</span>
                    <span className="block text-[11px] text-muted-foreground">{o.customerName}</span>
                  </span>
                  <span className="flex min-w-0 items-center gap-3">
                    <span className="truncate text-[11px] text-muted-foreground">
                      {o.status === "CANCELLED" ? "Cancelled" : "Returned"} · {formatINR(o.amountPaisa)}
                    </span>
                    <span
                      className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-bold uppercase ${
                        o.status === "CANCELLED"
                          ? "bg-warning-soft text-warning"
                          : "bg-brand-soft text-brand"
                      }`}
                    >
                      {o.status}
                    </span>
                  </span>
                </Link>
              ))}
            </div>
          </section>
        )}
      </div>

      <Sheet
        open={search}
        onClose={() => {
          setSearch(false);
          setQ("");
        }}
        title="Search orders"
      >
        <input
          autoFocus
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search by order ID or customer name"
          className="w-full rounded-xl border border-border px-3 py-2.5 text-sm outline-none focus:border-info"
        />
        <div className="mt-3 space-y-2 pb-4">
          {found.map((o) => (
            <Link
              key={o.orderId}
              href={`/seller/orders/${encodeURIComponent(o.orderId)}`}
              className="flex justify-between rounded-xl border border-border p-3 text-sm"
            >
              <span className="min-w-0 truncate">
                #{o.orderId} • {o.customerName}
              </span>
              <span className="shrink-0 pl-2 text-xs text-muted-foreground">
                {orderStatusLabel(o.status, sector)}
              </span>
            </Link>
          ))}
          {q && !found.length && (
            <p className="py-6 text-center text-xs text-muted-foreground">No matching orders</p>
          )}
        </div>
      </Sheet>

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
                  className="flex items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-semibold"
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
              className="flex-1 rounded-xl bg-foreground px-4 py-3 text-sm font-semibold text-background disabled:opacity-40"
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