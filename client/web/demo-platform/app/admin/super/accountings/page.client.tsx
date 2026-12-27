"use client";
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowUpRight,
  Banknote,
  Building2,
  CreditCard,
  IndianRupee,
  Landmark,
  LayoutGrid,
  Percent,
  Pill,
  QrCode,
  Receipt,
  ShoppingBasket,
  Smartphone,
  Truck,
  UtensilsCrossed,
  Wallet,
  type LucideIcon,
} from "lucide-react";
import { PageHeader } from "@/components/patterns/PageHeader";
import { SectionCard } from "@/components/patterns/SectionCard";
import { DataShell } from "@/components/patterns/DataState";
import { StatusPill } from "@/components/patterns/Pills";
import { formatINR, formatNumber } from "@/lib/format";
import { cn } from "@/lib/utils";
import {
  useFinancials,
  usePortalLoading,
  useSellers,
  useDistrictAdmins,
  useDistricts,
  useVelocity,
} from "@/lib/api/hooks";
import { districtName } from "@/lib/api/reference";
import { ACCOUNTING_BASIS_EVENT, accountingExportHref } from "@/lib/api";
import { InternalAccountingPanel } from "./internal-panel";
import { humanLabel, PAYMENT_MODE_LABEL } from "@/lib/labels";
import { SECTOR_LABELS } from "@/lib/sector";

const VERTICAL_TONE: Record<string, string> = {
  MART: "var(--color-mart)",
  FOOD: "var(--color-food)",
  PHARMA: "var(--color-pharma)",
};

const VERTICAL_ICON: Record<string, LucideIcon> = {
  MART: ShoppingBasket,
  FOOD: UtensilsCrossed,
  PHARMA: Pill,
};

function Kpi({
  label,
  value,
  note,
  icon: Icon,
  tone = "bg-primary/10 text-primary",
}: {
  label: string;
  value: string;
  note?: string;
  icon: LucideIcon;
  tone?: string;
}) {
  return (
    <div className="rounded-[10px] border border-border bg-card px-3.5 py-3 transition-colors hover:border-primary/30">
      <div className="flex items-start justify-between gap-2">
        <p className="text-[11px] font-medium uppercase tracking-[0.06em] text-muted-foreground">{label}</p>
        <span className={cn("grid size-7 shrink-0 place-items-center rounded-md", tone)}>
          <Icon aria-hidden className="size-3.5" />
        </span>
      </div>
      <p className="num mt-1.5 text-[22px] font-medium leading-none tracking-tight">{value}</p>
      {note ? <p className="num mt-1.5 text-[11px] text-muted-foreground">{note}</p> : null}
    </div>
  );
}

function SplitBar({
  label,
  value,
  total,
  count,
  tone,
  icon: Icon,
}: {
  label: string;
  value: number;
  total: number;
  count: number;
  tone: string;
  icon: LucideIcon;
}) {
  const pct = total > 0 ? Math.round((value / total) * 100) : 0;
  return (
    <div>
      <div className="flex items-baseline justify-between">
        <p className="flex items-center gap-1.5 text-[12px] font-medium">
          <Icon aria-hidden className="size-3.5 text-muted-foreground" />
          {label}
        </p>
        <p className="num text-[12px] text-muted-foreground">
          {formatINR(value, { compact: true })} · {formatNumber(count)} orders
        </p>
      </div>
      <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-muted">
        <div className="h-full rounded-full" style={{ width: `${pct}%`, background: tone }} />
      </div>
      <p className="num mt-1 text-[11px] text-muted-foreground">{pct}% of collections</p>
    </div>
  );
}

function SuperDashboard() {
  const loading = usePortalLoading();
  const [state, setState] = useState("");
  const [district, setDistrict] = useState("");
  const [zone, setZone] = useState("");
  const districts = useDistricts();
  const sellers = useSellers();
  const admins = useDistrictAdmins();
  const [refreshTick, setRefreshTick] = useState(0);
  useEffect(() => {
    const onBasis = () => setRefreshTick((n) => n + 1);
    window.addEventListener(ACCOUNTING_BASIS_EVENT, onBasis);
    return () => window.removeEventListener(ACCOUNTING_BASIS_EVENT, onBasis);
  }, []);
  const geo = {
    state: state || undefined,
    district: district || undefined,
    zone: zone || undefined,
  };
  const { data: money, failed } = useFinancials(geo, undefined, refreshTick);
  const basis = money?.basis ?? "FILING";
  const isInternal = basis === "INTERNAL";
  const velocity = useVelocity({
    state: state || undefined,
    district: district || undefined,
    zone: zone || undefined,
  });

  const states = useMemo(
    () => Array.from(new Set(districts.map((d) => d.stateCode))).sort(),
    [districts],
  );
  const districtsForState = state ? districts.filter((d) => d.stateCode === state) : districts;
  const zones = useMemo(
    () =>
      Array.from(
        new Set(
          districtsForState
            .map((d) => (d as unknown as { zoneCode?: string }).zoneCode ?? "")
            .filter(Boolean),
        ),
      ).sort(),
    [districtsForState],
  );

  const uncovered = districts.filter(
    (d) => admins.filter((a) => a.districtCode === d.districtCode && a.active).length === 0,
  );
  const scopedDistricts = state ? districtsForState : districts;
  const collectionTotal =
    (money?.onlinePaisa ?? 0) + (money?.codCashPaisa ?? 0) + (money?.codUpiPaisa ?? 0);

  return (
    <div className="space-y-4">
      <PageHeader
        title="Accountings"
        description="Filtered by State, District and Zone. Paid online, cash and COD via UPI are separate collections."
      />

      <div className="flex flex-wrap items-end gap-2 rounded-[10px] border border-border bg-card px-3 py-2.5">
        <label className="flex flex-col gap-1">
          <span className="text-[10px] font-medium uppercase tracking-[0.08em] text-muted-foreground">State</span>
          <select
            aria-label="State"
            value={state}
            onChange={(e) => {
              setState(e.target.value);
              setDistrict("");
              setZone("");
            }}
            className="h-8 min-w-[110px] rounded-md border border-border bg-background px-2 text-[13px]"
          >
            <option value="">All states</option>
            {states.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-[10px] font-medium uppercase tracking-[0.08em] text-muted-foreground">District</span>
          <select
            aria-label="District"
            value={district}
            onChange={(e) => setDistrict(e.target.value)}
            className="h-8 min-w-[150px] rounded-md border border-border bg-background px-2 text-[13px]"
          >
            <option value="">All districts</option>
            {districtsForState.map((d) => (
              <option key={d.districtCode} value={d.districtCode}>
                {d.districtCode} · {d.name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-[10px] font-medium uppercase tracking-[0.08em] text-muted-foreground">Zone</span>
          <select
            aria-label="Zone"
            value={zone}
            onChange={(e) => setZone(e.target.value)}
            className="h-8 min-w-[110px] rounded-md border border-border bg-background px-2 text-[13px]"
          >
            <option value="">All zones</option>
            {zones.map((z) => (
              <option key={z} value={z}>
                {z}
              </option>
            ))}
          </select>
        </label>
        <p className="num ml-auto text-[11px] text-muted-foreground">
          {formatNumber(money?.orders ?? 0)} orders in scope
        </p>
      </div>

      {failed ? (
        <div className="flex items-center gap-2 rounded-[10px] border border-warning/40 bg-warning/10 px-3 py-2 text-[13px]">
          <AlertTriangle className="size-4 text-warning" />
          Sales data couldn&apos;t load. Try again.
        </div>
      ) : null}

      <DataShell loading={loading}>
        <div className="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-3">
          <Kpi
            label="Total sales"
            value={formatINR(money?.totalSalesPaisa ?? 0, { compact: true })}
            note={`${formatNumber(money?.orders ?? 0)} paid orders`}
            icon={IndianRupee}
          />
          <Kpi
            label="Platform revenue"
            value={formatINR(money?.platformRevenuePaisa ?? 0, { compact: true })}
            note="Commission + GST on fee"
            icon={Landmark}
            tone="bg-success/10 text-success"
          />
          <Kpi
            label="Seller payout"
            value={formatINR(money?.sellerPayoutPaisa ?? 0, { compact: true })}
            note="Net of tax and fee"
            icon={Wallet}
            tone="bg-info/10 text-info"
          />
          <Kpi
            label="GST"
            value={formatINR(money?.gstPaisa ?? 0, { compact: true })}
            note="Product + platform"
            icon={Receipt}
            tone="bg-muted text-muted-foreground"
          />
          <Kpi
            label="Rider surge"
            value={formatINR(money?.rainSurgePaisa ?? 0, { compact: true })}
            note="Rain surge paid"
            icon={Truck}
            tone="bg-warning/10 text-warning"
          />
          <Kpi
            label="Discounts"
            value={formatINR(money?.discountPaisa ?? 0, { compact: true })}
            note="Coupons applied"
            icon={Percent}
            tone="bg-food/10 text-food"
          />
        </div>
      </DataShell>

      <div className="grid gap-4 lg:grid-cols-5">
        <SectionCard
          title="Payments"
          description="Paid online, cash and COD via UPI tracked apart"
          icon={CreditCard}
          className="lg:col-span-2"
        >
          <div className="space-y-3">
            <SplitBar
              label={humanLabel(PAYMENT_MODE_LABEL, "UPI")}
              value={money?.onlinePaisa ?? 0}
              total={collectionTotal}
              count={money?.onlineOrders ?? 0}
              tone="var(--color-primary, #0E7C5B)"
              icon={Smartphone}
            />
            <SplitBar
              label={humanLabel(PAYMENT_MODE_LABEL, "COD_CASH")}
              value={money?.codCashPaisa ?? 0}
              total={collectionTotal}
              count={money?.codCashOrders ?? 0}
              tone="var(--color-warning, #B4690E)"
              icon={Banknote}
            />
            <SplitBar
              label={humanLabel(PAYMENT_MODE_LABEL, "COD_UPI")}
              value={money?.codUpiPaisa ?? 0}
              total={collectionTotal}
              count={money?.codUpiOrders ?? 0}
              tone="var(--color-food, #7A5AF8)"
              icon={QrCode}
            />
            <p className="num border-t border-border pt-2 text-[11px] text-muted-foreground">
              Rider tips in scope: {formatINR(money?.tipPaisa ?? 0, { compact: true })}
            </p>
          </div>
        </SectionCard>

        <SectionCard
          title="Orders by app"
          description="What is moving, Mart / Food / Pharmacy"
          icon={LayoutGrid}
          className="lg:col-span-3"
          actions={
            <Link href="/admin/super/velocity" className="inline-flex min-h-[44px] items-center gap-1 text-[12px] font-medium text-primary sm:min-h-0">
              Full view <ArrowUpRight className="size-3.5" />
            </Link>
          }
        >
          {velocity.length === 0 ? (
            <p className="text-[13px] text-muted-foreground">No orders in this slice yet.</p>
          ) : (
            <div className="grid gap-3 sm:grid-cols-3">
              {velocity.map((v) => {
                const tone = VERTICAL_TONE[v.vertical] ?? "var(--color-muted-foreground)";
                const Icon = VERTICAL_ICON[v.vertical] ?? LayoutGrid;
                return (
                  <div key={v.vertical} className="rounded-lg border border-border px-3 py-2.5">
                    <div className="flex items-center justify-between">
                      <p className="flex items-center gap-1.5 text-[12px] font-medium">
                        <span
                          className="grid size-6 shrink-0 place-items-center rounded-md"
                          style={{
                            color: tone,
                            background: `color-mix(in oklab, ${tone} 12%, transparent)`,
                          }}
                        >
                          <Icon aria-hidden className="size-3.5" />
                        </span>
                        {SECTOR_LABELS[v.vertical as keyof typeof SECTOR_LABELS] ?? v.vertical}
                      </p>
                      <span className="size-2 rounded-full" style={{ background: tone }} />
                    </div>
                    <p className="num mt-1 text-[18px] font-medium leading-none">{formatNumber(v.orders)}</p>
                    <p className="num text-[11px] text-muted-foreground">{formatINR(v.gmvPaisa, { compact: true })} sales</p>
                    <ul className="mt-2 space-y-1">
                      {(v.categories ?? []).slice(0, 3).map((c) => (
                        <li key={c.name} className="flex justify-between text-[11px] text-muted-foreground">
                          <span className="truncate pr-2">{c.name}</span>
                          <span className="num">{formatNumber(c.orders)}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                );
              })}
            </div>
          )}
        </SectionCard>
      </div>

      <SectionCard
        title="District matrix"
        description="Sellers and admin coverage per district"
        icon={Building2}
        actions={<StatusPill status={uncovered.length === 0 ? "HEALTHY" : "AT_RISK"} />}
      >
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {scopedDistricts.slice(0, 12).map((info) => {
            const districtSellers = sellers.filter((s) => s.districtCode === info.districtCode);
            const roster = admins.filter((a) => a.districtCode === info.districtCode && a.active);
            return (
              <Link
                key={info.districtCode}
                href={`/admin/super/districts/${info.districtCode}`}
                className="rounded-[10px] border border-border p-3 transition-colors hover:border-primary/40"
              >
                <div className="flex items-center justify-between">
                  <p className="text-[13px] font-medium">
                    <span className="num">{info.districtCode}</span> · {districtName(districts, info.districtCode)}
                  </p>
                  <StatusPill status={roster.length === 0 ? "AT_RISK" : "HEALTHY"} />
                </div>
                <p className="num mt-2 text-[18px] font-medium leading-none">{formatNumber(districtSellers.length)}</p>
                <p className="num mt-1 text-[11px] text-muted-foreground">
                  sellers · {roster.length} admin{roster.length === 1 ? "" : "s"} · {info.stateCode}
                </p>
              </Link>
            );
          })}
        </div>
        <div className="mt-3 flex items-center justify-between text-[12px]">
          <div className="flex items-center gap-4">
            <Link href="/admin/super/district-admins" className="inline-flex min-h-[44px] items-center font-medium text-primary sm:min-h-0">
              Team access
            </Link>
            <Link href="/admin/super/velocity" className="inline-flex min-h-[44px] items-center font-medium text-primary sm:min-h-0">
              Orders by app
            </Link>
            <a href={accountingExportHref("csv", geo)} className="inline-flex min-h-[44px] items-center font-medium text-primary sm:min-h-0">
              Export CSV
            </a>
            <a href={accountingExportHref("gstr", geo)} className="inline-flex min-h-[44px] items-center font-medium text-primary sm:min-h-0">
              Export GSTR
            </a>
          </div>
        </div>
      </SectionCard>
      {isInternal ? (
        <InternalAccountingPanel
          consistency={money?.consistency}
          log={money?.adjustmentLog ?? []}
          refreshTick={refreshTick}
          onChanged={() => setRefreshTick((n) => n + 1)}
        />
      ) : null}
    </div>
  );
}

export default function Page() {
  return <SuperDashboard />;
}
