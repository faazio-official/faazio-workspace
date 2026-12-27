"use client";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useSellerMutation } from "@/lib/api/useSellerMutation";
import { PageHeader, Card, EmptyState, Sheet, RadioRow, SectorBadge, FixedActionBar } from "@/components/sellers/kit";
import { formatDateTime, formatINR } from "@/lib/format";
import { acceptOrder, advanceOrder, getSellerOrderContacts, markOrderItemOutOfStock, packOrder, rejectOrder } from "@/lib/api";
import { DirectCallActions } from "@/components/sellers/DirectCallActions";
import type { DirectContactView } from "@/data/types";
import { useOrder, useActiveStore } from "@/lib/api/hooks";
import { orderStatusLabel } from "@/lib/sector";
import type { OrderRecord, OrderStatus } from "@/data/types";

const FLOW: OrderStatus[] = ["NEW", "ACCEPTED", "PACKED", "SHIPPED", "DELIVERED"];
const NEXT_LABEL: Partial<Record<OrderStatus, string>> = {
  ACCEPTED: "Mark packed",
  PACKED: "Handed over",
  SHIPPED: "Mark delivered",
};
const NEXT_STATUS: Partial<Record<OrderStatus, OrderStatus>> = {
  ACCEPTED: "PACKED",
  PACKED: "SHIPPED",
  SHIPPED: "DELIVERED",
};

const REJECT_BY_SECTOR: Record<string, string[]> = {
  FOOD: ["Items out of stock", "Kitchen is full", "Restaurant closing soon", "Customer requested", "Other"],
  DEFAULT: ["Items out of stock", "Shop closed", "Customer requested", "Other"],
};

function OrderDetail() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const order = useOrder(id);
  const { stores, setActiveStoreId } = useActiveStore();
  const [rejecting, setRejecting] = useState(false);
  const [contacts, setContacts] = useState<{
    customerContact?: DirectContactView | undefined;
    riderContact?: DirectContactView | undefined;
  }>({});
  const orderId = order?.orderId;
  useEffect(() => {
    if (!orderId) return;
    let cancelled = false;
    void getSellerOrderContacts(orderId)
      .then((c) => {
        if (!cancelled) setContacts(c);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [orderId]);
  const sector = order?.sector;
  const rejectReasons = REJECT_BY_SECTOR[sector ?? "DEFAULT"] ?? REJECT_BY_SECTOR["DEFAULT"]!;
  const [reason, setReason] = useState<string>(rejectReasons[0]!);

  // The order may arrive after first render (order loads async); keep the selected reason valid for
  // the order's sector so a food excuse never leaks to a Mart/Pharmacy order.
  useEffect(() => {
    setReason((current) => (rejectReasons.includes(current) ? current : rejectReasons[0]!));
  }, [rejectReasons]);

  // A push deep link (seller app) may land on an order belonging to a non-active vendor. Resolve the
  // order's store and switch the console scope so the shell header and lists match the shop.
  useEffect(() => {
    if (!order?.storeId) return;
    if (stores.some((s) => s.storeId === order.storeId)) {
      setActiveStoreId(order.storeId);
    }
  }, [order?.storeId, stores, setActiveStoreId]);

  // Same single-flight discipline as the order list: the toast and the new status appear only once
  // the gateway has committed the write, so a double tap cannot send two transitions.
  const advance = useSellerMutation(
    (current: OrderRecord) => {
      if (current.status === "NEW") return acceptOrder(current.orderId);
      if (current.status === "ACCEPTED") return packOrder(current.orderId);
      const target = NEXT_STATUS[current.status];
      if (!target) return Promise.resolve(undefined);
      return advanceOrder(current.orderId, target);
    },
    { success: "Order updated", errorTitle: "Could not update the order" },
  );
  const markOos = useSellerMutation(
    (current: OrderRecord, lineId: string) => markOrderItemOutOfStock(current.orderId, lineId),
    { success: "Item marked out of stock", errorTitle: "Could not update the item" },
  );
  const reject = useSellerMutation(
    (current: OrderRecord, why: string) => rejectOrder(current.orderId, why),
    {
      success: "Order rejected — the customer is refunded",
      errorTitle: "Could not reject the order",
      onSuccess: () => setRejecting(false),
    },
  );

  if (!order) {
    return (
      <>
        <PageHeader title="Order" />
        <div className="px-4 pt-4">
          <EmptyState text="This order is no longer available" />
          <button
            type="button"
            onClick={() => router.push("/seller/orders")}
            className="block w-full text-center text-sm font-semibold text-info"
          >
            Back to orders
          </button>
        </div>
      </>
    );
  }

  const currentIndex = FLOW.indexOf(order.status);
  const next = NEXT_STATUS[order.status];
  const hoursLeft = (new Date(order.slaDueAt).getTime() - Date.now()) / 3600000;

  return (
    <>
      <PageHeader
        title={`Order #${order.orderId}`}
        {...(FLOW.includes(order.status) ? {} : { sub: order.status })}
      />
      <div className="space-y-3 p-4 pb-36">
        <Card>
          <p className="text-xs text-muted-foreground">
            ID: {order.orderId} • {formatDateTime(order.placedAt)}
          </p>
          <div className="mt-3 flex items-center justify-between">
            <div className="min-w-0">
              <p className="truncate font-bold">{order.customerName}</p>
              <p className="text-xs text-muted-foreground">
                {order.districtName ? `${order.districtName}, ${order.stateCode}` : order.sector}
              </p>
            </div>
            <span className="shrink-0">
              <SectorBadge sector={order.sector} />
            </span>
          </div>
          {(contacts.customerContact || contacts.riderContact) && (
            <div className="mt-3 space-y-2 border-t pt-3">
              <p className="text-xs font-semibold text-muted-foreground">Direct contact</p>
              <DirectCallActions contact={contacts.customerContact} peerLabel="Customer" />
              <DirectCallActions contact={contacts.riderContact} peerLabel="Rider" />
            </div>
          )}
        </Card>

        <Card>
          <p className="mb-2 text-sm font-bold">Summary</p>
          <dl className="space-y-1 text-sm">
            <Row label="Order value" value={formatINR(order.amountPaisa)} bold />
            <Row label="Items" value={`${order.itemsCount}`} />
            <Row label="Placed" value={formatDateTime(order.placedAt)} />
            <Row label="SLA due" value={formatDateTime(order.slaDueAt)} />
            <Row
              label="SLA countdown"
              value={hoursLeft > 0 ? `${hoursLeft.toFixed(1)} h left` : `${Math.abs(hoursLeft).toFixed(1)} h overdue`}
            />
            <Row label="Delivery address" value="Masked until dispatch · revealed on handover" />
            <Row label="Store" value={order.storeId || "—"} />
          </dl>
        </Card>

        <Card>
          <p className="mb-3 text-sm font-bold">Items to pack</p>
          {order.lineItems && order.lineItems.length > 0 ? (
            <ul className="space-y-1.5 text-sm">
              {order.lineItems.map((line, i) => (
                <li key={`${line.name}-${line.variant ?? ""}-${i}`} className="flex items-center gap-2">
                  <span className={`min-w-0 flex-1 truncate ${line.isOos ? "text-muted-foreground line-through" : ""}`}>
                    {line.name}
                    {line.variant ? ` · ${line.variant}` : ""}
                  </span>
                  <span className="num shrink-0 text-xs text-muted-foreground">× {line.qty}</span>
                  <span className="num shrink-0 text-xs">{formatINR(line.unitPrice * 100)}</span>
                  {(order.status === "NEW" || order.status === "ACCEPTED") && line.lineId && !line.isOos && (
                    <button
                      type="button"
                      onClick={() => void markOos.run(order, line.lineId!)}
                      disabled={markOos.pending}
                      className="shrink-0 rounded-md border border-border px-2 py-1 text-[11px] font-semibold disabled:opacity-40"
                    >
                      Out of stock
                    </button>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-muted-foreground">
              Line items appear once the order is fetched from the server.
            </p>
          )}
        </Card>

        <Card>
          <p className="mb-3 text-sm font-bold">Timeline</p>
          <ol className="space-y-3">
            {FLOW.map((stage, index) => (
              <li key={stage} className="flex items-center gap-2 text-sm">
                <span
                  className={
                    index <= currentIndex ? "size-2 rounded-full bg-success" : "size-2 rounded-full bg-border"
                  }
                />
                <span className={index <= currentIndex ? "font-medium" : "text-muted-foreground"}>
                  {orderStatusLabel(stage, sector)}
                </span>
                {index === currentIndex && (
                  <span className="ml-auto rounded bg-info-soft px-1.5 py-0.5 text-[10px] font-bold uppercase text-info">
                    Current
                  </span>
                )}
              </li>
            ))}
          </ol>
        </Card>
      </div>

      {order.status === "NEW" || next ? (
        <FixedActionBar>
          {order.status === "NEW" && (
            <button
              onClick={() => setRejecting(true)}
              className="flex-1 rounded-xl border border-border bg-card px-4 py-3 text-sm font-semibold"
            >
              Reject
            </button>
          )}
          <button
            onClick={() => void advance.run(order)}
            disabled={advance.pending}
            className="flex-1 rounded-xl bg-foreground px-4 py-3 text-sm font-semibold text-background disabled:opacity-40"
          >
            {order.status === "NEW" ? "Accept order" : advance.pending ? "Saving…" : NEXT_LABEL[order.status]}
          </button>
        </FixedActionBar>
      ) : null}

      <Sheet
        open={rejecting}
        onClose={() => setRejecting(false)}
        title="Reason for rejection"
        footer={
          <div className="flex gap-2">
            <button
              onClick={() => setRejecting(false)}
              className="flex-1 rounded-xl border border-border bg-card px-4 py-3 text-sm font-semibold"
            >
              Back
            </button>
            <button
              onClick={() => void reject.run(order, reason)}
              disabled={reject.pending}
              className="flex-1 rounded-xl bg-foreground px-4 py-3 text-sm font-semibold text-background disabled:opacity-40"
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

function Row({ label, value, bold }: { label: string; value: string; bold?: boolean }) {
  return (
    <div className="flex justify-between gap-3 py-1">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className={bold ? "font-bold" : "text-right"}>{value}</dd>
    </div>
  );
}

export default OrderDetail;