"use client";
import { useMemo, useState } from "react";
import { PageHeader } from "@/components/patterns/PageHeader";
import { SectionCard } from "@/components/patterns/SectionCard";
import { SuperHubTabs } from "@/components/admin/SuperHubTabs";
import { DataShell } from "@/components/patterns/DataState";
import { formatINR, formatNumber } from "@/lib/format";
import { useDistricts, usePortalLoading, useVelocity } from "@/lib/api/hooks";
import { SECTOR_LABELS } from "@/lib/sector";

const TONES: Record<string, string> = {
  MART: "var(--color-mart, #0E7C5B)",
  FOOD: "var(--color-food, #7A5AF8)",
  PHARMA: "var(--color-pharma, #0E7C9E)",
};

function VelocityPage() {
  const loading = usePortalLoading();
  const districts = useDistricts();
  const [district, setDistrict] = useState("");
  const [zone, setZone] = useState("");
  const rows = useVelocity({ district: district || undefined, zone: zone || undefined });
  const max = useMemo(() => Math.max(1, ...rows.map((r) => r.orders)), [rows]);
  const zones = useMemo(
    () =>
      Array.from(
        new Set(
          (district ? districts.filter((d) => d.districtCode === district) : districts)
            .map((d) => (d as unknown as { zoneCode?: string }).zoneCode ?? "")
            .filter(Boolean),
        ),
      ).sort(),
    [districts, district],
  );

  return (
    <div className="space-y-4">
      <SuperHubTabs hub="insights" />

      <PageHeader title="Orders by app" description="Order volume by app." />
      <div className="flex flex-wrap items-end gap-2 rounded-[10px] border border-border bg-card px-3 py-2.5">
        <label className="flex flex-col gap-1">
          <span className="text-[10px] font-medium uppercase tracking-[0.08em] text-muted-foreground">District</span>
          <select
            aria-label="District"
            value={district}
            onChange={(e) => {
              setDistrict(e.target.value);
              setZone("");
            }}
            className="h-[36px] min-w-[150px] rounded-md border border-border bg-background px-2 text-[13px]"
          >
            <option value="">All districts</option>
            {districts.map((d) => (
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
            className="h-[36px] min-w-[110px] rounded-md border border-border bg-background px-2 text-[13px]"
          >
            <option value="">All zones</option>
            {zones.map((z) => (
              <option key={z} value={z}>
                {z}
              </option>
            ))}
          </select>
        </label>
      </div>

      <DataShell loading={loading}>
        {rows.length === 0 ? (
          <SectionCard title="No orders in this slice">
            <p className="text-[13px] text-muted-foreground">
              Pick another district, or check back once orders land in this zone.
            </p>
          </SectionCard>
        ) : (
          <div className="grid gap-3 md:grid-cols-3">
            {rows.map((v) => (
              <SectionCard
                key={v.vertical}
                title={SECTOR_LABELS[v.vertical as keyof typeof SECTOR_LABELS] ?? v.vertical}
              >
                <p className="num text-[26px] font-medium leading-none">{formatNumber(v.orders)}</p>
                <p className="num mt-1 text-[12px] text-muted-foreground">
                  orders · {formatINR(v.gmvPaisa, { compact: true })} sales
                </p>
                <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-muted">
                  <div
                    className="h-full rounded-full"
                    style={{ width: `${Math.round((v.orders / max) * 100)}%`, background: TONES[v.vertical] }}
                  />
                </div>
                <ul className="mt-3 space-y-1.5">
                  {(v.categories ?? []).map((c) => (
                    <li key={c.name} className="flex items-center justify-between text-[12px]">
                      <span className="truncate pr-2 text-muted-foreground">{c.name}</span>
                      <span className="num">{formatNumber(c.orders)}</span>
                    </li>
                  ))}
                </ul>
              </SectionCard>
            ))}
          </div>
        )}
      </DataShell>
    </div>
  );
}

export default VelocityPage;
