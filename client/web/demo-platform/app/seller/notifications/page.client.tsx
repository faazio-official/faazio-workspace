"use client";
// Seller notifications — live inbox over `GET /notifications` (notifications.outbox). Rows deep-link
// into the seller surface they describe; read state persists through the gateway. No local fixtures.
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Bell,
  CheckCheck,
  CheckCircle2,
  ChevronRight,
  FileText,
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
import { EmptyState } from "@/components/sellers/kit";
import { SellerPageFrame } from "@/components/sellers/frame";
import { SetupReminderCard } from "@/components/sellers/ShopStatusStrip";
import { useNotifications, useSellerMe } from "@/lib/api/hooks";
import { listMyDocumentRequests, type PortalNotification } from "@/lib/api";
import type { SellerDocumentRequest } from "@/data/types";
import { cn } from "@/lib/utils";

/** Human label per KYC document type, shown on a document-request row. */
const DOC_LABELS: Record<string, string> = {
  GSTIN: "GSTIN certificate",
  PAN: "PAN card",
  BANK_PROOF: "bank proof",
  SHOP_LICENSE: "shop licence",
  PASSBOOK: "bank passbook",
  FSSAI: "FSSAI licence",
  SHOP_PHOTO: "shop photos",
  DRUG_LICENSE: "drug licence",
};

const KIND_ROUTE: Record<string, string> = {
  PRODUCT_APPROVED: "/seller/products",
  PRODUCT_REJECTED: "/seller/products",
  PRODUCT_CHANGES_REQUESTED: "/seller/products",
  PRODUCT_SUBMITTED: "/seller/products",
  ADDON_APPROVED: "/seller/menus",
  ADDON_CHANGES_REQUESTED: "/seller/menus",
  ADDON_REJECTED: "/seller/menus",
  // A Food dish decision (0240) lands on the dish board, where the status pill and the admin's
  // note are shown on the row itself.
  DISH_APPROVED: "/seller/menus",
  DISH_CHANGES_REQUESTED: "/seller/menus",
  DISH_REJECTED: "/seller/menus",
  DISH_DELISTED: "/seller/menus",
  SELLER_ORDER_NEW: "/seller/orders",
  SELLER_SLA_BREACH: "/seller/orders",
  SELLER_APPROVED: "/seller/orders",
  SELLER_REJECTED: "/seller/stores",
  SELLER_SUSPENDED: "/seller/stores",
  RX_READY: "/seller/prescriptions",
  // The super-admin "Request document" ask opens Set up your shop, which carries the upload
  // panel for every pending request.
  SELLER_DOC_REQUEST: "/seller/setup",
};

const KIND_ICON: Record<string, { icon: LucideIcon; tint: string }> = {
  PRODUCT_CHANGES_REQUESTED: { icon: MessageSquareWarning, tint: "bg-warning-soft text-warning" },
  PRODUCT_REJECTED: { icon: XCircle, tint: "bg-warning-soft text-warning" },
  PRODUCT_APPROVED: { icon: CheckCircle2, tint: "bg-success-soft text-success" },
  PRODUCT_SUBMITTED: { icon: PackageCheck, tint: "bg-info-soft text-info" },
  ADDON_CHANGES_REQUESTED: { icon: Layers, tint: "bg-warning-soft text-warning" },
  ADDON_REJECTED: { icon: Layers, tint: "bg-warning-soft text-warning" },
  ADDON_APPROVED: { icon: Layers, tint: "bg-success-soft text-success" },
  DISH_CHANGES_REQUESTED: { icon: MessageSquareWarning, tint: "bg-warning-soft text-warning" },
  DISH_REJECTED: { icon: XCircle, tint: "bg-warning-soft text-warning" },
  DISH_DELISTED: { icon: XCircle, tint: "bg-warning-soft text-warning" },
  DISH_APPROVED: { icon: CheckCircle2, tint: "bg-success-soft text-success" },
  SELLER_ORDER_NEW: { icon: ShoppingBag, tint: "bg-brand-soft text-brand" },
  SELLER_SLA_BREACH: { icon: Timer, tint: "bg-warning-soft text-warning" },
  SELLER_LOW_STOCK: { icon: AlertTriangle, tint: "bg-warning-soft text-warning" },
  SELLER_APPROVED: { icon: Store, tint: "bg-success-soft text-success" },
  SELLER_REJECTED: { icon: Store, tint: "bg-warning-soft text-warning" },
  SELLER_SUSPENDED: { icon: Store, tint: "bg-warning-soft text-warning" },
  SELLER_DOC_REQUEST: { icon: FileText, tint: "bg-info-soft text-info" },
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

/** The requested document label carried by a SELLER_DOC_REQUEST row payload, or "" otherwise. */
function requestedDocLabel(kind: string, data?: Record<string, unknown>): string {
  if (kind !== "SELLER_DOC_REQUEST") return "";
  const docType = typeof data?.["docType"] === "string" ? data["docType"] : "";
  if (!docType) return "";
  return DOC_LABELS[docType] ?? docType.replace(/_/g, " ");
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
  // What is still missing from the shop setup is only listed here (no link): the setup page
  // and the Orders tab no longer ask, and the notice disappears once setup completes.
  const { me } = useSellerMe();
  const [pendingDocs, setPendingDocs] = useState<SellerDocumentRequest[]>([]);
  // Read state for the rows derived from a still-open request (they have no outbox id to mark).
  const [readDocs, setReadDocs] = useState<Set<string>>(new Set());

  // Pending document requests are also read straight from the seller's open asks, so a request
  // queued before the portal login existed (or one whose alert was already read) still appears on
  // this page with a tap straight into the upload panel. A request the inbox already carries is not
  // duplicated.
  const loadPendingDocs = useCallback(() => {
    void listMyDocumentRequests().then(setPendingDocs);
  }, []);

  useEffect(() => {
    loadPendingDocs();
  }, [loadPendingDocs]);

  // Coming back to the tab re-reads the inbox, so a review decision that landed while the seller
  // was away is already on the page instead of waiting for a manual refresh.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") {
        reload();
        loadPendingDocs();
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [reload, loadPendingDocs]);

  const rows = useMemo<PortalNotification[]>(() => {
    const carried = new Set(
      items
        .filter((n) => n.kind === "SELLER_DOC_REQUEST")
        .map((n) => (typeof n.data?.["requestId"] === "string" ? n.data["requestId"] : "")),
    );
    const docRows: PortalNotification[] = pendingDocs
      .filter((request) => request.status === "PENDING" && !carried.has(request.requestId))
      .map((request) => {
        const data: Record<string, unknown> = {
          docType: request.docType,
          requestId: request.requestId,
        };
        if (request.storeId) data["storeId"] = request.storeId;
        return {
          id: `doc-request-${request.requestId}`,
          kind: "SELLER_DOC_REQUEST",
          title: "Faazio has requested a document",
          body: `Please upload your ${DOC_LABELS[request.docType] ?? "document"} in Set up your shop.`,
          data,
          status: "PENDING",
          createdAt: request.requestedAt,
          ...(readDocs.has(request.requestId) ? { readAt: request.requestedAt } : {}),
        };
      });
    return [...docRows, ...items].sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""));
  }, [items, pendingDocs, readDocs]);

  const markRowRead = useCallback(
    (n: PortalNotification) => {
      if (n.id.startsWith("doc-request-")) {
        const requestId = typeof n.data?.["requestId"] === "string" ? n.data["requestId"] : "";
        if (requestId) {
          setReadDocs((current) => {
            const next = new Set(current);
            next.add(requestId);
            return next;
          });
        }
        return;
      }
      markRead(n.id);
    },
    [markRead],
  );

  const markEveryRead = useCallback(() => {
    markAllRead();
    setReadDocs((current) => {
      const next = new Set(current);
      for (const request of pendingDocs) next.add(request.requestId);
      return next;
    });
  }, [markAllRead, pendingDocs]);

  const unread = rows.filter((n) => !n.readAt).length;

  return (
    <SellerPageFrame
      title="Notifications"
      sub={unread > 0 ? `${unread} unread` : "All caught up"}
      back
      right={
        <button
          type="button"
          onClick={markEveryRead}
          disabled={unread === 0}
          className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-2.5 py-1.5 text-xs font-semibold text-foreground transition hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-card"
        >
          <CheckCheck className="size-3.5" aria-hidden />
          Mark all read
        </button>
      }
    >
      <SetupReminderCard readiness={me?.readiness} />
      {loading && rows.length === 0 ? (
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
      ) : rows.length === 0 ? (
        <EmptyState
          icon={<Bell className="h-12 w-12" strokeWidth={1.2} />}
          text="You're all caught up — no new notifications"
        />
      ) : (
        <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
          {rows.map((n) => {
            const href = routeFor(n.kind, n.data);
            const unreadRow = !n.readAt;
            const meta = KIND_ICON[n.kind] ?? { icon: Bell, tint: "bg-muted text-muted-foreground" };
            const Icon = meta.icon;
            const docLabel = requestedDocLabel(n.kind, n.data);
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
                  {docLabel ? (
                    <span className="mt-1 block text-xs font-semibold text-foreground">
                      Requested: {docLabel}
                    </span>
                  ) : null}
                  {n.body ? (
                    <span
                      className={cn(
                        "block text-xs leading-relaxed text-muted-foreground",
                        docLabel ? "mt-0.5" : "mt-1",
                      )}
                    >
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
                  <Link href={href} onClick={() => markRowRead(n)} className={rowClass}>
                    {inner}
                  </Link>
                ) : (
                  <button type="button" onClick={() => markRowRead(n)} className={rowClass}>
                    {inner}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </SellerPageFrame>
  );
}

export default Notifications;
