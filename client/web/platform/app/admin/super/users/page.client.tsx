"use client";
import { useEffect, useMemo, useState } from "react";
import { PageHeader } from "@/components/patterns/PageHeader";
import { SuperHubTabs } from "@/components/admin/SuperHubTabs";
import { SectionCard } from "@/components/patterns/SectionCard";
import { ComponentHelp } from "@/components/patterns/ComponentHelp";
import { DataShell, EmptyState } from "@/components/patterns/DataState";
import { Combobox } from "@/components/patterns/Combobox";
import { StatusPill } from "@/components/patterns/Pills";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Pagination,
  PaginationContent,
  PaginationItem,
  PaginationLink,
  PaginationNext,
  PaginationPrevious,
} from "@/components/ui/pagination";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatINR, formatDate, formatNumber } from "@/lib/format";
import { humanLabel, PAYMENT_MODE_LABEL } from "@/lib/labels";
import { useCustomers, useDistricts, useStates, useUser360 } from "@/lib/api/hooks";
import { districtName, districtsForState } from "@/lib/api/reference";

const PAGE_SIZE = 50;
const ALL = "ALL";

function PlatformUsers() {
  const [search, setSearch] = useState("");
  const [q, setQ] = useState("");
  const [stateCode, setStateCode] = useState(ALL);
  const [districtCode, setDistrictCode] = useState(ALL);
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);

  // Debounced server-side search — matches name, phone, customer id or pincode across every district.
  useEffect(() => {
    const t = window.setTimeout(() => setQ(search.trim()), 300);
    return () => window.clearTimeout(t);
  }, [search]);

  // Any narrowing restarts at the first page, and a new state clears the district selection.
  useEffect(() => {
    setPage(0);
  }, [q, stateCode, districtCode]);
  useEffect(() => {
    setDistrictCode(ALL);
  }, [stateCode]);

  const states = useStates();
  const districts = useDistricts();

  const { data: customers, total, totalOrders, totalSpendPaisa, loading, error } = useCustomers({
    ...(q ? { query: q } : {}),
    ...(stateCode !== ALL ? { stateCode } : {}),
    ...(districtCode !== ALL ? { districtCode } : {}),
    limit: PAGE_SIZE,
    offset: page * PAGE_SIZE,
  });

  const districtOptions = useMemo(() => {
    const scoped =
      stateCode === ALL ? districts : districtsForState(districts, stateCode);
    return [
      { value: ALL, label: "All districts" },
      ...scoped.map((d) => ({
        value: d.districtCode,
        label: d.name,
        description: d.districtCode,
      })),
    ];
  }, [districts, stateCode]);

  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const pageWindow = useMemo(() => {
    const start = Math.max(0, Math.min(page - 2, pageCount - 5));
    return Array.from({ length: Math.min(5, pageCount) }, (_, i) => start + i);
  }, [page, pageCount]);

  const from = total === 0 ? 0 : page * PAGE_SIZE + 1;
  const to = page * PAGE_SIZE + customers.length;

  return (
    <div className="space-y-4">
      <SuperHubTabs hub="customers" />

      <PageHeader title="Customers" description="Read-only customer directory." />

      <SectionCard bodyClassName="p-0">
        <div className="flex flex-wrap items-center gap-2 border-b border-border p-3">
          <div className="flex items-center gap-1.5">
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search name, phone, customer id or pincode"
              className="h-[36px] w-72"
            />
            <ComponentHelp id="user-search" label="About searching users" />
          </div>
          <div className="flex items-center gap-1.5">
            <Select value={stateCode} onValueChange={setStateCode}>
              <SelectTrigger className="h-[36px] w-36">
                <SelectValue placeholder="State" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>All states</SelectItem>
                {states.map((s) => (
                  <SelectItem key={s.stateCode} value={s.stateCode}>
                    {s.stateCode} · {s.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <ComponentHelp id="user-state-filter" label="About the state filter" />
          </div>
          <div className="flex items-center gap-1.5">
            <Combobox
              value={districtCode}
              onChange={setDistrictCode}
              options={districtOptions}
              placeholder="District"
              searchPlaceholder="Search districts…"
              emptyText="No district in this state."
            />
            <ComponentHelp id="user-district-filter" label="About the district filter" />
          </div>
          <span className="num ml-auto text-sm text-muted-foreground">
            {formatNumber(total)} users · {formatNumber(totalOrders)} orders ·{" "}
            {formatINR(totalSpendPaisa)}
          </span>
        </div>
        <DataShell
          loading={loading}
          error={error}
          isEmpty={customers.length === 0}
          empty={
            <EmptyState
              title="No users found"
              description={
                q || stateCode !== ALL || districtCode !== ALL
                  ? "No customer matches those filters."
                  : "Customers appear here as soon as they sign in to the app."
              }
            />
          }
        >
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Customer</TableHead>
                <TableHead>Phone</TableHead>
                <TableHead>
                  <span className="inline-flex items-center gap-1.5">
                    User id
                    <ComponentHelp id="user-customer-id" label="About the customer id" />
                  </span>
                </TableHead>
                <TableHead>Pincode</TableHead>
                <TableHead>District</TableHead>
                <TableHead>State</TableHead>
                <TableHead className="text-right">
                  <span className="inline-flex items-center gap-1.5">
                    Orders
                    <ComponentHelp id="user-orders" label="About the order count" />
                  </span>
                </TableHead>
                <TableHead className="text-right">
                  <span className="inline-flex items-center gap-1.5">
                    Spend
                    <ComponentHelp id="user-spend" label="About the spend total" />
                  </span>
                </TableHead>
                <TableHead>Last order</TableHead>
                <TableHead>Joined</TableHead>
                <TableHead className="text-right">360</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {customers.map((c) => (
                <TableRow key={c.userId} className="h-12">
                  <TableCell className="font-medium">{c.name}</TableCell>
                  <TableCell className="num">{c.phone || "—"}</TableCell>
                  <TableCell className="num text-muted-foreground">
                    {c.customerCode ?? (
                      <span className="inline-flex items-center gap-1.5" title={c.userId}>
                        {c.userId}
                        <span className="text-[10px] uppercase tracking-wide text-muted-foreground/70">
                          pending
                        </span>
                      </span>
                    )}
                  </TableCell>
                  <TableCell className="num text-muted-foreground">{c.pincode || "—"}</TableCell>
                  <TableCell className="text-muted-foreground">
                    {districtName(districts, c.districtCode ?? "") || "—"}
                  </TableCell>
                  <TableCell className="num text-muted-foreground">{c.stateCode || "—"}</TableCell>
                  <TableCell className="num text-right">{c.ordersCount}</TableCell>
                  <TableCell className="num text-right font-medium">{formatINR(c.spendPaisa)}</TableCell>
                  <TableCell className="text-muted-foreground">
                    {c.lastOrderAt ? formatDate(c.lastOrderAt) : "—"}
                  </TableCell>
                  <TableCell className="text-muted-foreground">{formatDate(c.createdAt)}</TableCell>
                  <TableCell className="text-right">
                    <Button size="sm" variant="outline" onClick={() => setSelected(c.userId)}>
                      Open
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </DataShell>
        {total > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border p-3">
            <span className="num text-sm text-muted-foreground">
              Showing {from}–{to} of {formatNumber(total)}
            </span>
            <Pagination className="mx-0 w-auto">
              <PaginationContent>
                <PaginationItem>
                  <PaginationPrevious
                    href="#"
                    aria-disabled={page === 0}
                    className={page === 0 ? "pointer-events-none opacity-50" : undefined}
                    onClick={(e) => {
                      e.preventDefault();
                      if (page > 0) setPage((p) => Math.max(0, p - 1));
                    }}
                  />
                </PaginationItem>
                {pageWindow.map((index) => (
                  <PaginationItem key={index}>
                    <PaginationLink
                      href="#"
                      isActive={index === page}
                      onClick={(e) => {
                        e.preventDefault();
                        setPage(index);
                      }}
                    >
                      {index + 1}
                    </PaginationLink>
                  </PaginationItem>
                ))}
                <PaginationItem>
                  <PaginationNext
                    href="#"
                    aria-disabled={page >= pageCount - 1}
                    className={
                      page >= pageCount - 1 ? "pointer-events-none opacity-50" : undefined
                    }
                    onClick={(e) => {
                      e.preventDefault();
                      setPage((p) => Math.min(pageCount - 1, p + 1));
                    }}
                  />
                </PaginationItem>
              </PaginationContent>
            </Pagination>
          </div>
        )}
      </SectionCard>

      <Sheet open={selected !== null} onOpenChange={(next) => !next && setSelected(null)}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-xl">
          <SheetHeader>
            <SheetTitle>User 360</SheetTitle>
            <SheetDescription>Loyalty, payments, where they order and orders.</SheetDescription>
          </SheetHeader>
          <div className="px-4 pb-6">
            {selected ? <User360Panel userId={selected} /> : null}
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-border px-3 py-2">
      <p className="text-[10px] font-medium uppercase tracking-[0.06em] text-muted-foreground">{label}</p>
      <p className="num mt-1 text-[18px] font-medium leading-none">{value}</p>
    </div>
  );
}

function Bar({ label, value, total }: { label: string; value: number; total: number }) {
  const pct = total > 0 ? Math.round((value / total) * 100) : 0;
  return (
    <div>
      <div className="flex justify-between text-[11.5px]">
        <span>{label}</span>
        <span className="num text-muted-foreground">{formatINR(value, { compact: true })}</span>
      </div>
      <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-muted">
        <div className="h-full rounded-full bg-primary" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

function KeywordList({ title, items }: { title: string; items: { query: string; count: number }[] }) {
  return (
    <div>
      <p className="text-[11px] font-medium uppercase tracking-[0.06em] text-muted-foreground">{title}</p>
      {items.length === 0 ? (
        <p className="mt-1 text-[12px] text-muted-foreground">—</p>
      ) : (
        <ul className="mt-1 space-y-1">
          {items.map((k) => (
            <li key={k.query} className="flex justify-between text-[12px]">
              <span className="truncate pr-2">{k.query}</span>
              <span className="num text-muted-foreground">{k.count}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function User360Panel({ userId }: { userId: string }) {
  const { data, loading, error } = useUser360(userId);
  if (loading && !data) {
    return <p className="py-8 text-center text-[13px] text-muted-foreground">Loading…</p>;
  }
  if (error && !data) {
    return <p className="py-8 text-center text-[13px] text-destructive">{error}</p>;
  }
  if (!data) {
    return <p className="py-8 text-center text-[13px] text-muted-foreground">No customer data.</p>;
  }
  const s = data.summary;
  const l = data.loyalty;
  const totalPay = data.payments.upiPaisa + data.payments.codCashPaisa + data.payments.codUpiPaisa;
  const progress = l.streakTarget > 0 ? Math.min(100, Math.round((l.streak / l.streakTarget) * 100)) : 0;
  return (
    <div className="space-y-4">
      <div>
        <p className="text-[14px] font-semibold">{s.name || s.userId}</p>
        <p className="num text-[12px] text-muted-foreground">
          {s.phone || "—"} · joined {formatDate(s.joinedAt)}
        </p>
      </div>
      <div className="grid grid-cols-3 gap-2">
        <Metric label="Total orders" value={formatNumber(s.totalOrders)} />
        <Metric label="Paid" value={formatNumber(s.paidOrders)} />
        <Metric label="Cancelled" value={formatNumber(s.cancelledOrders)} />
        <Metric label="Total paid" value={formatINR(s.totalPaidPaisa, { compact: true })} />
        <Metric label="Faazio Coins" value={formatNumber(l.coins)} />
        <Metric label="Other orders" value={formatNumber(data.verticals.other)} />
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-2 rounded-lg border border-border p-3">
          <p className="text-[12px] font-medium">Payment split</p>
          <Bar label={humanLabel(PAYMENT_MODE_LABEL, "UPI")} value={data.payments.upiPaisa} total={totalPay} />
          <Bar label={humanLabel(PAYMENT_MODE_LABEL, "COD_CASH")} value={data.payments.codCashPaisa} total={totalPay} />
          <Bar label={humanLabel(PAYMENT_MODE_LABEL, "COD_UPI")} value={data.payments.codUpiPaisa} total={totalPay} />
        </div>
        <div className="space-y-2 rounded-lg border border-border p-3">
          <p className="text-[12px] font-medium">Where they order</p>
          <div className="grid grid-cols-3 gap-2 text-center">
            <div>
              <p className="num text-[18px] font-medium">{formatNumber(data.verticals.mart)}</p>
              <p className="text-[11px] text-muted-foreground">Mart</p>
            </div>
            <div>
              <p className="num text-[18px] font-medium">{formatNumber(data.verticals.food)}</p>
              <p className="text-[11px] text-muted-foreground">Food</p>
            </div>
            <div>
              <p className="num text-[18px] font-medium">{formatNumber(data.verticals.pharma)}</p>
              <p className="text-[11px] text-muted-foreground">Pharma</p>
            </div>
          </div>
        </div>
      </div>

      <div className="space-y-2 rounded-lg border border-border p-3">
        <div className="flex items-center justify-between text-[12px]">
          <p className="font-medium">7-day streak</p>
          <span className="num text-muted-foreground">
            {l.streak} / {l.streakTarget}
          </span>
        </div>
        <div className="flex gap-1">
          {Array.from({ length: l.streakTarget || 7 }, (_, i) => (
            <span
              key={i}
              className="h-1.5 flex-1 rounded-full"
              style={{ background: i < l.streak ? "var(--color-primary, #0E7C5B)" : "var(--color-muted, #E5E7EB)" }}
            />
          ))}
        </div>
        <div className="flex flex-wrap gap-2 text-[11px] text-muted-foreground">
          <span>6th-day achieved: {formatNumber(l.streak6AchievedCount)}</span>
          <span>7th-day achieved: {formatNumber(l.streak7AchievedCount)}</span>
          <span>6th-day discount used: {formatNumber(l.streak6DiscountUsedCount)}</span>
          <span>7th-day discount used: {formatNumber(l.streak7DiscountUsedCount)}</span>
          <span className="num">Progress {progress}%</span>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-3 rounded-lg border border-border p-3">
        <KeywordList title="Mart searches" items={data.keywords.mart} />
        <KeywordList title="Food searches" items={data.keywords.food} />
        <KeywordList title="Pharma searches" items={data.keywords.pharma} />
      </div>

      <div className="rounded-lg border border-border p-3">
        <p className="text-[12px] font-medium">Used discount offers</p>
        <p className="mt-1 text-[12px] text-muted-foreground">
          {data.usedCoupons.length === 0 ? "None yet" : data.usedCoupons.join(", ")}
        </p>
      </div>

      <div className="overflow-hidden rounded-lg border border-border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Order</TableHead>
              <TableHead>Placed</TableHead>
              <TableHead>Payment</TableHead>
              <TableHead className="text-right">Total</TableHead>
              <TableHead className="text-right">Tip</TableHead>
              <TableHead>Status</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.orders.length === 0 ? (
              <TableRow>
                <TableCell colSpan={6} className="text-center text-[12px] text-muted-foreground">
                  No orders yet.
                </TableCell>
              </TableRow>
            ) : (
              data.orders.map((o) => (
                <TableRow key={o.orderId}>
                  <TableCell className="num text-[12px]">{o.orderId}</TableCell>
                  <TableCell className="num text-[12px]">{formatDate(o.placedAt)}</TableCell>
                  <TableCell className="text-[12px]">
                    {humanLabel(PAYMENT_MODE_LABEL, o.paymentMode)}
                  </TableCell>
                  <TableCell className="num text-right text-[12px]">{formatINR(o.totalChargedPaisa)}</TableCell>
                  <TableCell className="num text-right text-[12px]">{formatINR(o.tipPaisa)}</TableCell>
                  <TableCell className="text-[12px]">
                    <StatusPill status={o.status} />
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}

export default PlatformUsers;
