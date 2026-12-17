"use client";
// Super Admin notifications — the actionable review inbox (`GET /notifications`, keyed to this admin)
// plus the system outbox log (`GET /admin/notifications`) on a second tab. Product events deep-link
// straight into the review modal on the catalog board, so a click lands on the exact request.
import Link from "next/link";
import { useMemo, useState } from "react";
import { Bell, Inbox, ListChecks } from "lucide-react";
import { AdminNotificationsConsole } from "@/components/admin/AdminNotificationsConsole";
import { EmptyState } from "@/components/sellers/kit";
import { PageHeader } from "@/components/patterns/PageHeader";
import { FilterChip } from "@/components/patterns/FilterChip";
import { useNotifications } from "@/lib/api/hooks";
import type { PortalNotification } from "@/lib/api";
import { cn } from "@/lib/utils";

const PRODUCT_KINDS = new Set([
  "PRODUCT_SUBMITTED",
  "PRODUCT_RESUBMITTED",
  "PRODUCT_APPROVED",
  "PRODUCT_REJECTED",
  "PRODUCT_CHANGES_REQUESTED",
  // A Food dish is a `directory.menus` row, not a catalog product (0240): its submission lands in
  // the Food dish queue instead of the products board.
  "DISH_SUBMITTED",
]);

const KIND_LABEL: Record<string, string> = {
  PRODUCT_SUBMITTED: "New submission",
  PRODUCT_RESUBMITTED: "Resubmitted",
  PRODUCT_APPROVED: "Approved",
  PRODUCT_REJECTED: "Rejected",
  PRODUCT_CHANGES_REQUESTED: "Changes requested",
  DISH_SUBMITTED: "New dish",
};

/** Deep link from the row payload, else the review queue the kind belongs to. */
function reviewHref(n: PortalNotification): string | null {
  const link = n.data?.["deepLink"];
  if (typeof link === "string" && link.startsWith("/")) return link;
  const productId = n.data?.["productId"];
  if (typeof productId === "string" && productId) {
    return `/admin/super/products?productId=${encodeURIComponent(productId)}`;
  }
  const dishId = n.data?.["dishId"];
  if (typeof dishId === "string" && dishId) {
    return `/admin/super/menus?dishId=${encodeURIComponent(dishId)}`;
  }
  if (n.kind === "DISH_SUBMITTED") return "/admin/super/menus";
  return PRODUCT_KINDS.has(n.kind) ? "/admin/super/products" : null;
}

function stamp(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleString();
}

type Tab = "INBOX" | "OUTBOX";

function SuperNotifications() {
  const [tab, setTab] = useState<Tab>("INBOX");
  const { items, loading, markRead, markAllRead } = useNotifications();
  const unread = items.filter((n) => !n.readAt).length;
  const productItems = useMemo(() => items.filter((n) => PRODUCT_KINDS.has(n.kind)), [items]);

  return (
    <div className="space-y-4">
      <PageHeader
        title="Notifications"
        description="Product submissions waiting on you, plus the delivery log for every notification the gateway sent."
        actions={
          tab === "INBOX" ? (
            <button
              onClick={markAllRead}
              disabled={unread === 0}
              className="text-xs font-semibold text-info disabled:text-muted-foreground"
            >
              Mark all read
            </button>
          ) : undefined
        }
      />

      <div className="flex flex-wrap items-center gap-1.5">
        <FilterChip
          label={`Inbox${unread ? ` · ${unread}` : ""}`}
          active={tab === "INBOX"}
          onClick={() => setTab("INBOX")}
        />
        <FilterChip label="System outbox" active={tab === "OUTBOX"} onClick={() => setTab("OUTBOX")} />
      </div>

      {tab === "OUTBOX" ? (
        <AdminNotificationsConsole />
      ) : loading && items.length === 0 ? (
        <div className="space-y-3">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-20 animate-pulse rounded-xl bg-muted" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <EmptyState
          icon={<Bell className="h-12 w-12" strokeWidth={1.2} />}
          text="No notifications yet — new seller submissions land here"
        />
      ) : (
        <ul className="overflow-hidden rounded-xl border border-border bg-card">
          {items.map((n) => {
            const href = reviewHref(n);
            const unreadRow = !n.readAt;
            const isProduct = PRODUCT_KINDS.has(n.kind);
            const inner = (
              <>
                <span
                  className={cn(
                    "mt-1.5 size-2 shrink-0 rounded-full",
                    unreadRow ? "bg-info" : "bg-transparent",
                  )}
                />
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-2">
                    <b className="text-sm">{n.title}</b>
                    {isProduct ? (
                      <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] font-semibold text-muted-foreground">
                        {KIND_LABEL[n.kind] ?? "Product"}
                      </span>
                    ) : null}
                  </span>
                  {n.body ? (
                    <span className="mt-0.5 block text-xs text-muted-foreground">{n.body}</span>
                  ) : null}
                  <time className="mt-1 block text-[10px] text-muted-foreground">
                    {stamp(n.createdAt)}
                  </time>
                </span>
                {href ? (
                  <span className="shrink-0 self-center text-xs font-semibold text-info">
                    {isProduct ? "Review" : "Open"}
                  </span>
                ) : null}
              </>
            );
            const rowClass = cn(
              "flex gap-3 border-b border-border px-4 py-3 last:border-0",
              unreadRow && "bg-info-soft",
              href && "hover:bg-muted",
            );
            return (
              <li key={n.id}>
                {href ? (
                  <Link href={href} onClick={() => markRead(n.id)} className={rowClass}>
                    {inner}
                  </Link>
                ) : (
                  <button type="button" onClick={() => markRead(n.id)} className={cn(rowClass, "w-full text-left")}>
                    {inner}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {tab === "INBOX" && productItems.length > 0 ? (
        <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
          <ListChecks className="size-3.5" /> Clicking a product notification opens its review form with
          every pack option preloaded.
        </p>
      ) : null}
      {tab === "INBOX" ? (
        <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
          <Inbox className="size-3.5" /> Delivery history lives under System outbox.
        </p>
      ) : null}
    </div>
  );
}

export default SuperNotifications;
