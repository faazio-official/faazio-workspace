"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { RotateCcw, Upload } from "lucide-react";
import { PageHeader } from "@/components/patterns/PageHeader";
import { SuperHubTabs } from "@/components/admin/SuperHubTabs";
import { SectionCard } from "@/components/patterns/SectionCard";
import { DataShell, EmptyState } from "@/components/patterns/DataState";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatDateTime } from "@/lib/format";
import {
  fetchSduiLiveLayout,
  listSduiDistricts,
  listSduiPointers,
  listSduiVersions,
  rollbackSduiLayout,
  type SduiDistrict,
  type SduiLayoutVersion,
  type SduiPointer,
} from "@/lib/api/sduiLayouts";
import type { SduiLayoutPayload } from "@/lib/sdui/layoutSchema";

const VERTICALS = ["home", "mart", "food", "pharma"] as const;

/**
 * Layout history for one screen scope: which version is live, what the district overrides point at,
 * and a one-click rollback. Authoring a hero banner lives on the App layout page; this is the audit trail.
 */
export default function SduiLayoutsPage() {
  const [vertical, setVertical] = useState<(typeof VERTICALS)[number]>("food");
  const [districtId, setDistrictId] = useState("");
  const [versions, setVersions] = useState<SduiLayoutVersion[]>([]);
  const [pointers, setPointers] = useState<SduiPointer[]>([]);
  const [districts, setDistricts] = useState<SduiDistrict[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);
  const [busyVersion, setBusyVersion] = useState<string | null>(null);
  const [liveWidgets, setLiveWidgets] = useState<number | null>(null);

  const scope = useMemo(() => ({ vertical, screen: "home" as const, districtId }), [vertical, districtId]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    Promise.all([listSduiVersions(scope), listSduiPointers(scope), listSduiDistricts()])
      .then(([v, p, d]) => {
        if (cancelled) return;
        setVersions(v);
        setPointers(p);
        setDistricts(d);
      })
      .catch((err: unknown) => {
        if (!cancelled) setLoadError(err instanceof Error ? err.message : "Could not load layouts");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [scope, reloadTick]);

  useEffect(() => {
    let cancelled = false;
    // A surface that was never published (Pharma before its first publish) answers 404
    // `sdui_layout_missing`: that is "nothing live yet", not a failed read.
    fetchSduiLiveLayout(scope, { allowMissing: true })
      .then((live) => {
        if (!cancelled) setLiveWidgets((live.widgets ?? []).length);
      })
      .catch(() => {
        if (!cancelled) setLiveWidgets(null);
      });
    return () => {
      cancelled = true;
    };
  }, [scope, reloadTick]);

  const panIndiaPointer = pointers.find((p) => p.districtId === "") ?? null;
  const scopedPointer = pointers.find((p) => p.districtId === districtId) ?? null;
  const activePointer = scopedPointer ?? panIndiaPointer;
  const districtLabel =
    districtId === "" ? "All India" : (districts.find((d) => d.code === districtId)?.name ?? districtId);

  const rollback = useCallback(
    async (versionId: string, versionNum: number) => {
      setBusyVersion(versionId);
      try {
        await rollbackSduiLayout({ vertical, screen: "home", districtId, versionId });
        toast.success(`Rolled back to v${versionNum}`, {
          description: "The cached screen layout was flushed; the next request serves this version.",
        });
        setReloadTick((n) => n + 1);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "Rollback failed");
      } finally {
        setBusyVersion(null);
      }
    },
    [vertical, districtId],
  );

  return (
    <div className="space-y-4">
      <SuperHubTabs hub="app-look" />

      <PageHeader title="Past Versions" description="Published versions and rollback." />

      <div className="flex flex-wrap items-center gap-2">
        {VERTICALS.map((v) => (
          <button
            key={v}
            type="button"
            onClick={() => setVertical(v)}
            aria-pressed={v === vertical}
            className={
              v === vertical
                ? "inline-flex h-[36px] items-center rounded-full bg-foreground px-3 text-[12px] font-medium text-background"
                : "inline-flex h-[36px] items-center rounded-full border border-border bg-card px-3 text-[12px] font-medium text-muted-foreground hover:border-primary/40"
            }
          >
            {v[0]?.toUpperCase()}
            {v.slice(1)}
          </button>
        ))}
        <Input
          value={districtId}
          onChange={(e) => setDistrictId(e.target.value.trim().toUpperCase())}
          placeholder="District code (blank = All India)"
          className="ml-auto w-56"
          aria-label="District code"
        />
      </div>

      <SectionCard title="Live now" description={`${districtLabel} · ${vertical} home`}>
        <DataShell loading={loading} error={loadError} isEmpty={!activePointer} skeletonRows={2} empty={
          <EmptyState title="Nothing published" description="Publish a banner to create the first layout version." />
        }>
          {activePointer ? (
            <div className="grid gap-2 text-[13px] sm:grid-cols-2 lg:grid-cols-4">
              <Fact label="Version" value={`v${activePointer.versionNum}`} />
              <Fact label="Source" value={scopedPointer ? "District override" : "All India"} />
              <Fact label="Widgets" value={liveWidgets === null ? "—" : String(liveWidgets)} />
              <Fact label="Updated" value={formatDateTime(activePointer.updatedAt)} />
            </div>
          ) : null}
        </DataShell>
      </SectionCard>

      <SectionCard title="Versions" bodyClassName="p-0">
        <DataShell loading={loading} error={loadError} isEmpty={versions.length === 0} empty={          <EmptyState title="No versions yet" description="Publish a banner to create the first layout version." />}>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Version</TableHead>
                <TableHead>Note</TableHead>
                <TableHead>Published</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Action</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {versions.map((row) => (
                <TableRow key={row.id} className="h-12">
                  <TableCell className="num font-medium">v{row.versionNum}</TableCell>
                  <TableCell className="max-w-[280px] whitespace-normal break-words text-muted-foreground">
                    {row.note || "—"}
                  </TableCell>
                  <TableCell className="num text-xs text-muted-foreground">
                    {formatDateTime(row.publishedAt)}
                  </TableCell>
                  <TableCell className="text-xs">
                    {row.isLive ? (
                      <span className="font-medium text-success">Live</span>
                    ) : (
                      <span className="text-muted-foreground">Archived</span>
                    )}
                  </TableCell>
                  <TableCell className="text-right">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={row.isLive || busyVersion === row.id}
                      onClick={() => void rollback(row.id, row.versionNum)}
                    >
                      <RotateCcw className="size-3.5" /> Restore
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </DataShell>
      </SectionCard>

      <SectionCard title="District pointers">
        <p className="mb-3 text-[12px] text-muted-foreground">
          A district without an override answers from the All India version.
        </p>
        {pointers.length === 0 ? (
          <EmptyState title="No pointers" description="Only the All India row is written today." />
        ) : (
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {pointers.map((p) => (
              <div key={`${p.districtId || "ALL"}`} className="rounded-lg border border-border p-3 text-[12px]">
                <p className="font-medium">{p.districtId || "All India"}</p>
                <p className="text-muted-foreground">v{p.versionNum}</p>
              </div>
            ))}
          </div>
        )}
      </SectionCard>
    </div>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-border p-3">
      <p className="text-[11px] text-muted-foreground">{label}</p>
      <p className="mt-1 text-[13px] font-medium">{value}</p>
    </div>
  );
}
