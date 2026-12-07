"use client";
// Seller notifications — live inbox over `GET /notifications` (notifications.outbox). Rows deep-link
// into the seller surface they describe; read state persists through the gateway. No local fixtures.
import Link from "next/link";
import { useEffect } from "react";
import {
  AlertTriangle,
  Bell,
  CheckCheck,
  CheckCircle2,
  ChevronRight,
  Layers,
  MessageSquareWarning,
  PackageCheck,
  Pill,
  ShoppingBag,
  Store,
  Timer,
  XCircle,
  type LucideIcon,
} from "lucide-react";
import { PageHeader, EmptyState } from "@/components/sellers/kit";
import { useNotifications } from "@/lib/api/hooks";
import { cn } from "@/lib/utils";

const KIND_ROUTE: Record<string, string> = {
  PRODUCT_APPROVED: "/seller/products",
  PRODUCT_REJECTED: "/seller/products",
  PRODUCT_CHANGES_REQUESTED: "/seller/products",
  PRODUCT_SUBMITTED: "/seller/products",
  ADDON_APPROVED: "/seller/inventory?tab=addons",
  ADDON_CHANGES_REQUESTED: "/seller/inventory?tab=addons",
  ADDON_REJECTED: "/seller/inventory?tab=addons",
  SELLER_ORDER_NEW: "/seller/orders",
  SELLER_SLA_BREACH: "/seller/orders",
  SELLER_APPROVED: "/seller/orders",
  SELLER_REJECTED: "/seller/outlet-info",
  SELLER_SUSPENDED: "/seller/outlet-info",
  RX_READY: "/seller/prescriptions",
};

const KIND_ICON: Record<string, { icon: LucideIcon; tint: string }> = {
  PRODUCT_CHANGES_REQUESTED: { icon: MessageSquareWarning, tint: "bg-warning-soft text-warning" },
  PRODUCT_REJECTED: { icon: XCircle, tint: "bg-warning-soft text-warning" },
  PRODUCT_APPROVED: { icon: CheckCircle2, tint: "bg-success-soft text-success" },
  PRODUCT_SUBMITTED: { icon: PackageCheck, tint: "bg-info-soft text-info" },
  ADDON_CHANGES_REQUESTED: { icon: Layers, tint: "bg-warning-soft text-warning" },
  ADDON_REJECTED: { icon: Layers, tint: "bg-warning-soft text-warning" },
  ADDON_APPROVED: { icon: Layers, tint: "bg-success-soft text-success" },
  SELLER_ORDER_NEW: { icon: ShoppingBag, tint: "bg-brand-soft text-brand" },
  SELLER_SLA_BREACH: { icon: Timer, tint: "bg-warning-soft text-warning" },
  SELLER_LOW_STOCK: { icon: AlertTriangle, tint: "bg-warning-soft text-warning" },
  SELLER_APPROVED: { icon: Store, tint: "bg-success-soft text-success" },
  SELLER_REJECTED: { icon: Store, tint: "bg-warning-soft text-warning" },
  SELLER_SUSPENDED: { icon: Store, tint: "bg-warning-soft text-warning" },
  RX_READY: { icon: Pill, tint: "bg-info-soft text-info" },
};

const PRODUCT_KINDS = new Set([
  "PRODUCT_APPROVED",
  "PRODUCT_REJECTED",
  "PRODUCT_CHANGES_REQUESTED",
  "PRODUCT_SUBMITTED",
]);

/**
 * Internal deep link from the row payload, else a kind-based seller route. A product review outcome
 * opens that listing's edit form so a change request lands on the form the seller has to fix — rows
 * written before `deepLink` shipped still resolve through `productId`.
 */
function routeFor(kind: string, data?: Record<string, unknown>): string | null {
  const link = data?.["deepLink"];
  if (typeof link === "string" && link.startsWith("/")) return link;
  const productId = data?.["productId"];
  if (PRODUCT_KINDS.has(kind) && typeof productId === "string" && productId.trim()) {
    return `/seller/products/${encodeURIComponent(productId.trim())}/edit`;
  }
  return KIND_ROUTE[kind] ?? null;
}

/** Short, human time stamp: "Just now", "12m ago", "3h ago", "Yesterday", then a date. */
function stamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const mins = Math.round((Date.now() - date.getTime()) / 60_000);
  if (mins < 1) return "Just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  if (hours < 48) return "Yesterday";
  return date.toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

function Notifications() {
  const { items, loading, markRead, markAllRead, reload } = useNotifications();
  const unread = items.filter((n) => !n.readAt).length;

  // Coming back to the tab re-reads the inbox, so a review decision that landed while the seller
  // was away is already on the page instead of waiting for a manual refresh.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") reload();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [reload]);

  return (
    <div className="space-y-3 px-4 pt-3 pb-6">
      <PageHeader
        title="Notifications"
        sub={unread > 0 ? `${unread} unread` : "All caught up"}
        right={
          <button
            type="button"
            onClick={markAllRead}
            disabled={unread === 0}
            className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-2.5 py-1.5 text-xs font-semibold text-foreground transition hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-card"
          >
            <CheckCheck className="size-3.5" aria-hidden />
            Mark all read
          </button>
        }
      />

      {loading && items.length === 0 ? (
        <div className="overflow-hidden rounded-xl border border-border bg-card" aria-busy="true">
          {[0, 1, 2, 3].map((i) => (
            <div
              key={i}
              className="flex items-center gap-3 border-b border-border px-3 py-3.5 last:border-b-0"
            >
              <div className="size-9 shrink-0 animate-pulse rounded-full bg-muted" />
              <div className="flex-1 space-y-2">
                <div className="h-3 w-1/2 animate-pulse rounded bg-muted" />
                <div className="h-3 w-3/4 animate-pulse rounded bg-muted" />
              </div>
            </div>
          ))}
        </div>
      ) : items.length === 0 ? (
        <EmptyState
          icon={<Bell className="h-12 w-12" strokeWidth={1.2} />}
          text="You're all caught up — no new notifications"
        />
      ) : (
        <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
          {items.map((n) => {
            const href = routeFor(n.kind, n.data);
            const unreadRow = !n.readAt;
            const meta = KIND_ICON[n.kind] ?? { icon: Bell, tint: "bg-muted text-muted-foreground" };
            const Icon = meta.icon;
            const inner = (
              <>
                <span
                  className={cn(
                    "mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-full",
                    meta.tint,
                  )}
                  aria-hidden
                >
                  <Icon className="size-4" strokeWidth={2} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-start gap-2">
                    <span
                      className={cn(
                        "min-w-0 flex-1 text-sm text-foreground",
                        unreadRow ? "font-semibold" : "font-medium",
                      )}
                    >
                      {n.title}
                      {unreadRow ? <span className="sr-only"> (unread)</span> : null}
                    </span>
                    <time
                      dateTime={n.createdAt || undefined}
                      className="mt-0.5 shrink-0 text-[11px] font-medium whitespace-nowrap text-muted-foreground"
                    >
                      {n.createdAt ? stamp(n.createdAt) : ""}
                    </time>
                  </span>
                  {n.body ? (
                    <span className="mt-1 line-clamp-2 block text-xs leading-relaxed text-muted-foreground">
                      {n.body}
                    </span>
                  ) : null}
                </span>
                {href ? (
                  <ChevronRight
                    className="mt-1.5 size-4 shrink-0 text-muted-foreground/70"
                    aria-hidden
                  />
                ) : (
                  <span
                    className={cn(
                      "mt-2 size-2 shrink-0 rounded-full",
                      unreadRow ? "bg-info" : "bg-transparent",
                    )}
                    aria-hidden
                  />
                )}
              </>
            );
            const rowClass = cn(
              "flex w-full items-start gap-3 px-3 py-3.5 text-left transition",
              unreadRow && "bg-info-soft",
              href && "hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            );
            return (
              <li key={n.id}>
                {href ? (
                  <Link href={href} onClick={() => markRead(n.id)} className={rowClass}>
                    {inner}
                  </Link>
                ) : (
                  <button type="button" onClick={() => markRead(n.id)} className={rowClass}>
                    {inner}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

export default Notifications;
