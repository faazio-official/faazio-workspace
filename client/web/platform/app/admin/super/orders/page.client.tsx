"use client";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { PageHeader } from "@/components/patterns/PageHeader";
import { SectionCard } from "@/components/patterns/SectionCard";
import { SuperHubTabs } from "@/components/admin/SuperHubTabs";
import { KpiStrip } from "@/components/patterns/KpiCard";
import { DataShell, EmptyState } from "@/components/patterns/DataState";
import { FilterChip } from "@/components/patterns/FilterChip";
import { SectorPill, StatusPill } from "@/components/patterns/Pills";
import { ComponentHelp } from "@/components/patterns/ComponentHelp";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { PAYMENT_MODE_LABEL } from "@/lib/labels";
import { formatDateTime, formatINR, formatNumber } from "@/lib/format";
import { useAdminOrders, useStates } from "@/lib/api/hooks";
import { hierarchyGeo, type HierarchyGeo } from "@/lib/api/hierarchy";
import type { OrderStatus } from "@/data/types";

const STATUSES: (OrderStatus | "ALL")[] = [
  "ALL",
  "NEW",
  "PACKED",
  "SHIPPED",
  "DELIVERED",
  "CANCELLED",
  "RETURNED",
];

/** Same calendar day in the operator's browser timezone. */
function isToday(iso?: string): boolean {
  if (!iso) return false;
  const d = new Date(iso);
  const now = new Date();
  return (
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  );
}

function SuperOrders() {
  const [search, setSearch] = useState("");
  const [q, setQ] = useState("");
  const [sellerId, setSellerId] = useState("");
  const [status, setStatus] = useState<OrderStatus | "ALL">("ALL");
  const [stateCode, setStateCode] = useState("ALL");
  const [jillaCode, setJillaCode] = useState("ALL");
  const [districtCode, setDistrictCode] = useState("ALL");
  const [zoneCode, setZoneCode] = useState("ALL");
  const [paymentMode, setPaymentMode] = useState<"ALL" | "UPI" | "COD_CASH" | "COD_UPI">("ALL");
  const [geo, setGeo] = useState<HierarchyGeo | null>(null);

  useEffect(() => {
    let active = true;
    hierarchyGeo()
      .then((res) => {
        if (active) setGeo(res);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  const jillaOptions = useMemo(() => {
    const rows = geo?.districts ?? [];
    return Array.from(
      new Set(
        rows
          .filter((d) => stateCode === "ALL" || d.stateCode === stateCode)
          .map((d) => d.jillaCode ?? "")
          .filter(Boolean),
      ),
    ).sort();
  }, [geo, stateCode]);
  const districtOptions = useMemo(() => {
    const rows = geo?.districts ?? [];
    return rows
      .filter((d) => stateCode === "ALL" || d.stateCode === stateCode)
      .filter((d) => jillaCode === "ALL" || d.jillaCode === jillaCode)
      .sort((a, b) => a.districtName.localeCompare(b.districtName));
  }, [geo, stateCode, jillaCode]);
  const zoneOptions = useMemo(() => {
    const rows = geo?.districts ?? [];
    return Array.from(
      new Set(
        rows
          .filter((d) => districtCode === "ALL" || d.districtCode === districtCode)
          .filter((d) => jillaCode === "ALL" || d.jillaCode === jillaCode)
          .map((d) => d.zoneCode ?? "")
          .filter(Boolean),
      ),
    ).sort();
  }, [geo, districtCode, jillaCode]);

  useEffect(() => {
    const t = window.setTimeout(() => setQ(search.trim()), 300);
    return () => window.clearTimeout(t);
  }, [search]);

  const { data, loading, error } = useAdminOrders({
    ...(q ? { q } : {}),
    ...(sellerId.trim() ? { sellerId: sellerId.trim() } : {}),
    ...(status !== "ALL" ? { status } : {}),
    ...(stateCode !== "ALL" ? { stateCode } : {}),
    ...(jillaCode !== "ALL" ? { jillaCode } : {}),
    ...(districtCode !== "ALL" ? { districtCode } : {}),
    ...(zoneCode !== "ALL" ? { zoneCode } : {}),
    ...(paymentMode !== "ALL" ? { paymentMode } : {}),
  });

  // Full state list (not derived from the filtered rows) so the dropdown stays stable while filtering.
  const states = useStates();
  const open = data.filter((o) => o.status !== "DELIVERED" && o.status !== "CANCELLED");
  const outForDelivery = data.filter((o) => o.status === "SHIPPED");
  const deliveredToday = data.filter((o) => o.status === "DELIVERED" && isToday(o.statusDate));
  const now = Date.now();
  const isOverdue = (o: (typeof data)[number]) =>
    o.status !== "DELIVERED" &&
    o.status !== "CANCELLED" &&
    o.status !== "RETURNED" &&
    !!o.slaDueAt &&
    new Date(o.slaDueAt).getTime() < now;
  const overdue = data.filter(isOverdue);
  const cancelled = data.filter((o) => o.status === "CANCELLED").length;
  const cancelRate = data.length ? Math.round((cancelled / data.length) * 100) : 0;
  const rowsCapped = data.length >= 200;

  const searchParams = useSearchParams();
  const router = useRouter();
  const linkedOrder = searchParams.get("order");

  // `?order=<id>` is the order-alert link older bookmarks and the alert doc still use.
  // Resolve it to that order's detail page (`/admin/super/orders/[id]`); when the row is not on
  // this page, search the id so the link never lands on an unchanged list.
  useEffect(() => {
    if (!linkedOrder) return;
    const match = data.find(
      (o) => o.orderId === linkedOrder || (o.orderNumber ?? "") === linkedOrder,
    );
    if (match) {
      router.replace(`/admin/super/orders/${encodeURIComponent(match.orderId)}`);
      return;
    }
    if (!loading) setSearch(linkedOrder);
  }, [data, linkedOrder, loading, router]);

  return (
    <div className="space-y-4">
      <SuperHubTabs hub="orders" />

      <PageHeader title="All Orders" description="Every order, all districts." />

      <KpiStrip
        items={[
          { label: "Total orders", value: formatNumber(data.length) },
          { label: "Open", value: formatNumber(open.length) },
          { label: "SLA overdue", value: formatNumber(overdue.length) },
          { label: "Out for delivery", value: formatNumber(outForDelivery.length) },
          { label: "Delivered today", value: formatNumber(deliveredToday.length) },
          { label: "Cancellation rate", value: `${cancelRate}%` },
        ]}
      />

      <SectionCard bodyClassName="p-0">
        <div className="flex flex-wrap items-center gap-2 border-b border-border p-3">
          <div className="flex items-center gap-1.5">
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search customer, order, phone..."
              className="h-[36px] w-64"
            />
            <ComponentHelp id="orders-search" label="About searching orders" />
          </div>
          <Input
            value={sellerId}
            onChange={(e) => setSellerId(e.target.value)}
            placeholder="Seller id"
            className="h-[36px] w-40"
          />
          {STATUSES.map((option) => (
            <FilterChip
              key={option}
              label={option}
              active={status === option}
              onClick={() => setStatus(option)}
            />
          ))}
          {(["ALL", "UPI", "COD_CASH", "COD_UPI"] as const).map((mode) => (
            <FilterChip
              key={mode}
              label={mode === "ALL" ? "All payments" : PAYMENT_MODE_LABEL[mode] ?? mode}
              active={paymentMode === mode}
              onClick={() => setPaymentMode(mode)}
            />
          ))}
          <div className="ml-auto flex flex-wrap items-center gap-1.5">
            <Select
              value={stateCode}
              onValueChange={(v) => {
                setStateCode(v);
                setJillaCode("ALL");
                setDistrictCode("ALL");
                setZoneCode("ALL");
              }}
            >
              <SelectTrigger className="h-[36px] w-32">
                <SelectValue placeholder="State" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="ALL">All states</SelectItem>
                {states.map((s) => (
                  <SelectItem key={s.stateCode} value={s.stateCode}>
                    {s.stateCode} · {s.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select
              value={jillaCode}
              onValueChange={(v) => {
                setJillaCode(v);
                setDistrictCode("ALL");
                setZoneCode("ALL");
              }}
            >
              <SelectTrigger className="h-[36px] w-32">
                <SelectValue placeholder="Jilla" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="ALL">All jillas</SelectItem>
                {jillaOptions.map((j) => (
                  <SelectItem key={j} value={j}>
                    {j}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select
              value={districtCode}
              onValueChange={(v) => {
                setDistrictCode(v);
                setZoneCode("ALL");
              }}
            >
              <SelectTrigger className="h-[36px] w-40">
                <SelectValue placeholder="District" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="ALL">All districts</SelectItem>
                {districtOptions.map((d) => (
                  <SelectItem key={d.districtCode} value={d.districtCode}>
                    {d.districtCode} · {d.districtName}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select value={zoneCode} onValueChange={setZoneCode}>
              <SelectTrigger className="h-[36px] w-32">
                <SelectValue placeholder="Zone" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="ALL">All zones</SelectItem>
                {zoneOptions.map((z) => (
                  <SelectItem key={z} value={z}>
                    {z}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <ComponentHelp id="orders-state-filter" label="About the region filter" />
          </div>
        </div>
        <DataShell
          loading={loading}
          error={error}
          isEmpty={data.length === 0}
          empty={<EmptyState title="No orders match" description="Clear the filters." />}
        >
          {rowsCapped && (
            <p className="mb-2 text-[12px] text-muted-foreground">
              Showing the latest 200 orders — narrow with the filters to see older ones.
            </p>
          )}
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Order</TableHead>
                <TableHead>Customer</TableHead>
                <TableHead>Phone</TableHead>
                <TableHead>District</TableHead>
                <TableHead>State</TableHead>
                <TableHead>Seller</TableHead>
                <TableHead>App</TableHead>
                <TableHead className="text-right">Items</TableHead>
                <TableHead className="text-right">Value</TableHead>
                <TableHead>Payment</TableHead>
                <TableHead className="text-right">Tip</TableHead>
                <TableHead className="text-right">Splits</TableHead>
                <TableHead>Placed</TableHead>
                <TableHead title="SLA target">Due by</TableHead>
                <TableHead>Status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.map((order) => (
                <TableRow key={order.orderId} className="h-12">
                  <TableCell className="num text-[13px] font-medium">
                    <Link
                      href={`/admin/super/orders/${encodeURIComponent(order.orderId)}`}
                      className="text-primary hover:underline"
                    >
                      {order.orderNumber || order.orderId}
                    </Link>
                  </TableCell>
                  <TableCell className="text-[13px]">{order.customerName}</TableCell>
                  <TableCell className="num text-[13px]">{order.customerPhone || "—"}</TableCell>
                  <TableCell className="text-[13px]">{order.districtName || "—"}</TableCell>
                  <TableCell className="num text-[13px]">{order.stateCode || "—"}</TableCell>
                  <TableCell className="text-[13px]">{order.sellerName || order.sellerId || "—"}</TableCell>
                  <TableCell>
                    <SectorPill sector={order.sector} />
                  </TableCell>
                  <TableCell className="num text-right">{order.itemsCount}</TableCell>
                  <TableCell className="num text-right">{formatINR(order.amountPaisa)}</TableCell>
                  <TableCell className="text-[12px]">
                    {order.paymentMode ? (PAYMENT_MODE_LABEL[order.paymentMode] ?? "—") : "—"}
                  </TableCell>
                  <TableCell className="num text-right text-[12px]">
                    {order.tipPaisa ? formatINR(order.tipPaisa) : "—"}
                  </TableCell>
                  <TableCell className="num text-right text-[12px]">
                    {order.splitCount && order.splitCount > 1 ? (
                      <span title={(order.splits ?? []).map((s) => `${s.storeName || s.storeId} · ${s.status}`).join("\n")}>
                        {order.splitCount} pickups
                      </span>
                    ) : (
                      "1"
                    )}
                  </TableCell>
                  <TableCell className="num text-[12px]">{formatDateTime(order.placedAt)}</TableCell>
                  <TableCell
                    className={
                      isOverdue(order)
                        ? "num text-[12px] font-medium text-destructive"
                        : "num text-[12px]"
                    }
                    title={isOverdue(order) ? "SLA breached" : undefined}
                  >
                    {formatDateTime(order.slaDueAt)}
                  </TableCell>
                  <TableCell>
                    <StatusPill status={order.status} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </DataShell>
      </SectionCard>
    </div>
  );
}

export default SuperOrders;
