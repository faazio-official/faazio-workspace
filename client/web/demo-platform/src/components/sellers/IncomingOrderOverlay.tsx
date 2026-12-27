"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { acceptOrder, rejectOrder } from "@/lib/api";
import { usePortalStore } from "@/lib/api/store";
import { stopSellerOrderAlarm } from "@/lib/notifications/newOrderAlarm";

const PREP_OPTIONS = [10, 15, 20, 30] as const;

function remainingLabel(expiresAt: string | undefined, now: number): string {
  if (!expiresAt) return "No server deadline";
  const left = Date.parse(expiresAt) - now;
  if (!Number.isFinite(left) || left <= 0) return "Expired";
  const total = Math.ceil(left / 1000);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")} left`;
}

export function IncomingOrderOverlay() {
  const orders = usePortalStore((s) => s.orders);
  const pending = useMemo(
    () =>
      orders
        .filter((o) => o.status === "NEW")
        .sort((a, b) => Date.parse(a.placedAt) - Date.parse(b.placedAt)),
    [orders],
  );
  const [index, setIndex] = useState(0);
  const [prep, setPrep] = useState(15);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const dialogRef = useRef<HTMLDivElement | null>(null);

  const safeIndex = Math.min(index, Math.max(pending.length - 1, 0));
  const order = pending[safeIndex];

  useEffect(() => {
    setIndex(0);
  }, [pending.length]);

  useEffect(() => {
    if (!order) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [order]);

  useEffect(() => {
    if (!order) return;
    if (order.acceptExpiresAt && Date.parse(order.acceptExpiresAt) <= now) {
      stopSellerOrderAlarm(order.orderId);
    }
  }, [order, now]);

  useEffect(() => {
    if (!order) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const focusable = () =>
      Array.from(
        dialogRef.current?.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ) ?? [],
      );
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (event.key !== "Tab") return;
      const nodes = focusable();
      if (nodes.length === 0) return;
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      if (!first || !last) return;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey, true);
    focusable()[0]?.focus();
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener("keydown", onKey, true);
    };
  }, [order]);

  if (!order) return null;

  const resolve = async (kind: "accept" | "reject") => {
    if (busy) return;
    setBusy(true);
    try {
      if (kind === "accept") await acceptOrder(order.orderId, prep);
      else await rejectOrder(order.orderId, "Rejected by seller");
      stopSellerOrderAlarm(order.orderId);
      setIndex(0);
    } catch (err) {
      toast.error(kind === "accept" ? "Could not accept the order" : "Could not reject the order", {
        description: err instanceof Error ? err.message : "Please retry.",
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[100] flex h-[100dvh] w-[100vw] items-center justify-center overflow-y-auto bg-background/95 p-3 backdrop-blur-sm"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="incoming-order-title"
      onKeyDown={(event) => {
        if (event.key === "Escape") event.preventDefault();
      }}
    >
      <div
        ref={dialogRef}
        className="w-full max-w-lg rounded-2xl border border-destructive/50 bg-card p-4 shadow-2xl"
      >
        <div className="flex items-center justify-between gap-3">
          <div>
            <p className="text-[11px] font-bold uppercase tracking-wide text-destructive">
              Action required · {safeIndex + 1} of {pending.length}
            </p>
            <h2 id="incoming-order-title" className="mt-1 text-xl font-extrabold tracking-tight">
              New order {order.orderNumber || order.orderId}
            </h2>
          </div>
          <span className="rounded-full bg-destructive/10 px-3 py-1 text-sm font-bold tabular-nums text-destructive">
            {remainingLabel(order.acceptExpiresAt, now)}
          </span>
        </div>

        <div className="mt-4 rounded-xl bg-muted/50 p-3 text-sm">
          <div className="flex justify-between gap-3">
            <span className="text-muted-foreground">Customer</span>
            <span className="font-semibold">{order.customerName || "Customer"}</span>
          </div>
          <div className="mt-2 flex justify-between gap-3">
            <span className="text-muted-foreground">Items</span>
            <span className="font-semibold">{order.itemsCount}</span>
          </div>
          <div className="mt-2 flex justify-between gap-3">
            <span className="text-muted-foreground">Total bill</span>
            <span className="font-bold tabular-nums">
              ₹{(order.amountPaisa / 100).toFixed(2)}
            </span>
          </div>
          {order.priceBreakdown ? (
            <div className="mt-1 space-y-0.5 text-xs text-muted-foreground">
              <div className="flex justify-between gap-3">
                <span>Items (incl. tax)</span>
                <span className="tabular-nums">₹{(order.priceBreakdown.itemsPaisa / 100).toFixed(2)}</span>
              </div>
              {order.priceBreakdown.platformFeePaisa + order.priceBreakdown.platformGstPaisa > 0 ? (
                <div className="flex justify-between gap-3">
                  <span>Platform fee</span>
                  <span className="tabular-nums">
                    ₹{((order.priceBreakdown.platformFeePaisa + order.priceBreakdown.platformGstPaisa) / 100).toFixed(2)}
                  </span>
                </div>
              ) : null}
              {order.priceBreakdown.deliveryFeePaisa > 0 ? (
                <div className="flex justify-between gap-3">
                  <span>Delivery fee</span>
                  <span className="tabular-nums">₹{(order.priceBreakdown.deliveryFeePaisa / 100).toFixed(2)}</span>
                </div>
              ) : null}
            </div>
          ) : null}
          <div className="mt-3 space-y-1 border-t border-border pt-2">
            {order.lineItems?.map((line, lineIndex) => (
              <div key={line.lineId ?? lineIndex} className="flex justify-between gap-3">
                <span>
                  {line.name}
                  {line.variant ? ` · ${line.variant}` : ""} × {line.qty}
                </span>
                <span className="tabular-nums">₹{(line.unitPrice * line.qty).toFixed(2)}</span>
              </div>
            ))}
          </div>
        </div>

        {pending.length > 1 ? (
          <div className="mt-3 flex flex-wrap gap-2" aria-label="Pending order queue">
            {pending.map((queued, queueIndex) => (
              <button
                key={queued.orderId}
                type="button"
                onClick={() => setIndex(queueIndex)}
                className={`rounded-full border px-3 py-2 text-xs font-semibold ${
                  queueIndex === safeIndex
                    ? "border-destructive bg-destructive text-destructive-foreground"
                    : "border-border bg-background"
                }`}
              >
                {queueIndex + 1} of {pending.length}
              </button>
            ))}
          </div>
        ) : null}

        <div className="mt-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Prep time</p>
          <div className="mt-2 grid grid-cols-4 gap-2">
            {PREP_OPTIONS.map((minutes) => (
              <button
                key={minutes}
                type="button"
                onClick={() => setPrep(minutes)}
                className={`min-h-11 rounded-lg border px-2 text-sm font-bold ${
                  prep === minutes ? "border-primary bg-primary text-primary-foreground" : "border-border"
                }`}
              >
                {minutes}m
              </button>
            ))}
          </div>
        </div>

        <div className="mt-4 grid grid-cols-2 gap-3">
          <button
            type="button"
            disabled={busy}
            onClick={() => void resolve("reject")}
            className="min-h-12 rounded-xl border border-destructive px-4 text-sm font-bold text-destructive disabled:opacity-50"
          >
            Reject
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void resolve("accept")}
            className="min-h-12 rounded-xl bg-primary px-4 text-sm font-bold text-primary-foreground disabled:opacity-50"
          >
            {busy ? "Working..." : `Accept · ${prep}m`}
          </button>
        </div>
        <p className="mt-3 text-center text-[11px] text-muted-foreground">
          This order must be accepted or rejected before the console can be used.
        </p>
      </div>
    </div>
  );
}
