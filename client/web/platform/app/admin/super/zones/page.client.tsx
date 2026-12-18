"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { AlertTriangle, Layers, MapPin, Plus, RefreshCw } from "lucide-react";
import { PageHeader } from "@/components/patterns/PageHeader";
import { SuperHubTabs } from "@/components/admin/SuperHubTabs";
import { ZoneBaseMap, zoneColor } from "@/components/admin/ZoneBaseMap";
import { config } from "@/lib/config";
import { SectionCard } from "@/components/patterns/SectionCard";
import { DataShell, EmptyState } from "@/components/patterns/DataState";
import { FilterChip } from "@/components/patterns/FilterChip";
import { StatusPill } from "@/components/patterns/Pills";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { formatDateTime, formatINR, formatNumber } from "@/lib/format";
import { useDistricts } from "@/lib/api/hooks";
import { districtName } from "@/lib/api/reference";
import { ApiError } from "@/lib/api/http";
import {
  createZone,
  listUnservedHotspots,
  listZones,
  mergeZones,
  rollbackZone,
  setZoneStatus,
  splitZone,
  updateZoneBoundary,
  updateZoneControls,
  type AdminZone,
  type UnservedHotspot,
} from "@/lib/api/zones";

const INDIA = { minLng: 67.5, maxLng: 97.8, minLat: 6.2, maxLat: 37.5 };
const VIEW_W = 820;
const VIEW_H = 540;

function project(lat: number, lng: number): [number, number] {
  const x = ((lng - INDIA.minLng) / (INDIA.maxLng - INDIA.minLng)) * VIEW_W;
  const y = ((INDIA.maxLat - lat) / (INDIA.maxLat - INDIA.minLat)) * VIEW_H;
  return [x, y];
}

function polygonPath(points: [number, number][] | undefined): string {
  if (!points || points.length < 3) return "";
  return (
    points
      .map(([lat, lng], i) => {
        const [x, y] = project(lat, lng);
        return `${i === 0 ? "M" : "L"}${x.toFixed(1)} ${y.toFixed(1)}`;
      })
      .join(" ") + " Z"
  );
}

const STATUS_TONE: Record<string, string> = {
  DRAFT: "var(--color-muted-foreground)",
  SOFT_LAUNCH: "var(--color-warning, #B4690E)",
  LIVE: "var(--color-success, #0E7C5B)",
  PAUSED: "var(--color-info, #0E7C9E)",
  ARCHIVED: "var(--color-destructive, #B42318)",
};

const ZONE_TYPES = ["ALL", "Food", "Mart", "Pharmacy"] as const;
type ZoneType = (typeof ZONE_TYPES)[number];

function errorText(err: unknown): string {
  if (err instanceof ApiError) {
    const blockers = err.details?.["blockers"];
    if (typeof blockers === "string" && blockers) return blockers;
    return err.message || err.code;
  }
  return err instanceof Error ? err.message : "Something went wrong";
}

export default function ZonesPage() {
  const districts = useDistricts();
  const [stateFilter, setStateFilter] = useState("ALL");
  const [districtFilter, setDistrictFilter] = useState("ALL");
  const [appFilter, setAppFilter] = useState<ZoneType>("ALL");
  const [query, setQuery] = useState("");
  const [zones, setZones] = useState<AdminZone[]>([]);
  const [hotspots, setHotspots] = useState<UnservedHotspot[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Default "colors": every zone keeps its own deterministic boundary colour. Status and Demand
  // are a switch away for the operator, and the legend + inspector always carry the status.
  const [overlay, setOverlay] = useState<"colors" | "status" | "demand" | "cash">("colors");
  const [tab, setTab] = useState("overview");
  const [boundaryDraft, setBoundaryDraft] = useState("");
  const [paintOn, setPaintOn] = useState(false);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [zoom, setZoom] = useState(10);
  const [draftAreaKm2, setDraftAreaKm2] = useState<number | null>(null);
  const [splitCells, setSplitCells] = useState<string[]>([]);
  const [splitName, setSplitName] = useState("");
  const [mergeTarget, setMergeTarget] = useState("");
  const [rollbackVersion, setRollbackVersion] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [newDistrict, setNewDistrict] = useState("");
  const [newClone, setNewClone] = useState("");

  const stateCodes = useMemo(
    () => Array.from(new Set(districts.map((d) => d.stateCode))).sort(),
    [districts],
  );
  const districtsForState = useMemo(
    () =>
      stateFilter === "ALL" ? districts : districts.filter((d) => d.stateCode === stateFilter),
    [districts, stateFilter],
  );

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await listZones({
        zoom: 10,
        ...(districtFilter !== "ALL" ? { districtCode: districtFilter } : {}),
        ...(stateFilter !== "ALL" ? { stateCode: stateFilter } : {}),
      });
      setZones(res.zones ?? []);
      const spots = await listUnservedHotspots().catch(() => []);
      setHotspots(spots);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setLoading(false);
    }
  }, [districtFilter, stateFilter]);

  useEffect(() => {
    void load();
  }, [load]);

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return zones.filter((zone) => {
      if (appFilter === "Food" && !zone.verticalFoodLive) return false;
      if (appFilter === "Mart" && !zone.verticalMartLive) return false;
      if (appFilter === "Pharmacy" && !zone.verticalPharmaLive) return false;
      if (!needle) return true;
      return (
        zone.zoneName.toLowerCase().includes(needle) ||
        zone.zoneCode.toLowerCase().includes(needle) ||
        zone.districtName.toLowerCase().includes(needle) ||
        zone.districtCode.toLowerCase().includes(needle)
      );
    });
  }, [appFilter, query, zones]);

  const selected = useMemo(
    () => visible.find((z) => z.zoneId === selectedId || z.zoneCode === selectedId) ?? null,
    [selectedId, visible],
  );

  useEffect(() => {
    if (!selected) {
      setBoundaryDraft("");
      return;
    }
    setBoundaryDraft((selected.h3Cells ?? []).join("\n"));
    setSplitCells([]);
    setMergeTarget("");
    setRollbackVersion(String(Math.max(1, selected.boundaryVersion - 1)));
  }, [selected]);

  // The draft boundary is one list, whether it was typed, pasted or painted on the map: the
  // textarea, the painted hexes on the map and the cell count all read this same draft.
  const draftCells = useMemo(
    () =>
      Array.from(
        new Set(
          boundaryDraft
            .split(/[\s,]+/)
            .map((c) => c.trim())
            .filter(Boolean),
        ),
      ),
    [boundaryDraft],
  );

  const liveZoom = Math.round(zoom);
  // Painting is on for the Map Area tab once the map shows resolution-7 hexes (z10+) or the
  // operator flips the Paint on map toggle.
  const paintActive = tab === "area" && (paintOn || liveZoom >= 10);

  useEffect(() => {
    let cancelled = false;
    if (draftCells.length === 0) {
      setDraftAreaKm2(0);
    } else {
      void import("h3-js")
        .then((h3) => {
          if (cancelled) return;
          let km2 = 0;
          for (const cell of draftCells) {
            if (h3.isValidCell(cell)) km2 += h3.cellArea(cell, "km2");
          }
          setDraftAreaKm2(km2);
        })
        .catch(() => {
          if (!cancelled) setDraftAreaKm2(null);
        });
    }
    return () => {
      cancelled = true;
    };
  }, [draftCells]);

  const togglePaintCell = useCallback((cell: string) => {
    setBoundaryDraft((prev) => {
      const current = Array.from(
        new Set(
          prev
            .split(/[\s,]+/)
            .map((c) => c.trim())
            .filter(Boolean),
        ),
      );
      const next = current.includes(cell)
        ? current.filter((c) => c !== cell)
        : [...current, cell];
      return next.join("\n");
    });
  }, []);

  const totals = useMemo(
    () => ({
      live: zones.filter((z) => z.status === "LIVE").length,
      draft: zones.filter((z) => z.status === "DRAFT").length,
      riders: zones.reduce((sum, z) => sum + z.freeRiders, 0),
      orders: zones.reduce((sum, z) => sum + z.liveOrders, 0),
    }),
    [zones],
  );

  const leaderboard = useMemo(
    () => [...zones].sort((a, b) => b.liveOrders - a.liveOrders).slice(0, 5),
    [zones],
  );

  const run = useCallback(
    async (action: () => Promise<unknown>, ok: string) => {
      setBusy(true);
      try {
        await action();
        toast.success(ok);
        await load();
      } catch (err) {
        toast.error(errorText(err));
      } finally {
        setBusy(false);
      }
    },
    [load],
  );

  return (
    <div className="space-y-4">
      <SuperHubTabs hub="setup" />
      <PageHeader
        title="Zones"
        description="District → many Zones. Paint H3 cells, split or merge zones and watch live demand."
        actions={
          <Button size="sm" onClick={() => setCreateOpen((v) => !v)}>
            <Plus className="mr-1.5 size-3.5" /> New Zone
          </Button>
        }
      />

      <div className="flex flex-wrap items-center gap-2 rounded-[10px] border border-border bg-card px-3 py-2.5">
        <select
          aria-label="State"
          value={stateFilter}
          onChange={(e) => {
            setStateFilter(e.target.value);
            setDistrictFilter("ALL");
          }}
          className="h-[36px] rounded-md border border-border bg-background px-2 text-[13px]"
        >
          <option value="ALL">All states</option>
          {stateCodes.map((code) => (
            <option key={code} value={code}>
              {code}
            </option>
          ))}
        </select>
        <select
          aria-label="District"
          value={districtFilter}
          onChange={(e) => setDistrictFilter(e.target.value)}
          className="h-[36px] min-w-[160px] rounded-md border border-border bg-background px-2 text-[13px]"
        >
          <option value="ALL">All districts</option>
          {districtsForState.map((d) => (
            <option key={d.districtCode} value={d.districtCode}>
              {d.districtCode} · {d.name}
            </option>
          ))}
        </select>
        {ZONE_TYPES.map((type) => (
          <FilterChip
            key={type}
            label={type}
            active={appFilter === type}
            onClick={() => setAppFilter(type)}
          />
        ))}
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="District · Zone · Pincode · Area code"
          className="ml-auto h-[36px] w-64"
        />
        <Button size="icon" variant="ghost" aria-label="Refresh" onClick={() => void load()}>
          <RefreshCw className={loading ? "size-4 animate-spin" : "size-4"} />
        </Button>
      </div>

      {createOpen ? (
        <SectionCard title="New Zone" description="Copy settings from an existing zone or start clean.">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="space-y-1">
              <Label htmlFor="new-zone-name">Zone name</Label>
              <Input
                id="new-zone-name"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="North Madurai"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="new-zone-district">District</Label>
              <select
                id="new-zone-district"
                value={newDistrict}
                onChange={(e) => setNewDistrict(e.target.value)}
                className="h-9 w-full rounded-md border border-border bg-background px-2 text-[13px]"
              >
                <option value="">Choose a district</option>
                {districts.map((d) => (
                  <option key={d.districtCode} value={d.districtCode}>
                    {d.districtCode} · {d.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="new-zone-clone">Copy from</Label>
              <select
                id="new-zone-clone"
                value={newClone}
                onChange={(e) => setNewClone(e.target.value)}
                className="h-9 w-full rounded-md border border-border bg-background px-2 text-[13px]"
              >
                <option value="">No template</option>
                {zones.map((z) => (
                  <option key={z.zoneId} value={z.zoneId}>
                    {z.zoneName}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex items-end">
              <Button
                disabled={busy || newName.trim().length < 2 || !newDistrict}
                onClick={() => {
                  const district = districts.find((d) => d.districtCode === newDistrict);
                  if (!district) return;
                  void run(
                    () =>
                      createZone({
                        zoneName: newName.trim(),
                        districtCode: district.districtCode,
                        stateCode: district.stateCode,
                        ...(newClone ? { cloneFromZoneId: newClone } : {}),
                      }),
                    "Zone created",
                  ).then(() => {
                    setNewName("");
                    setNewDistrict("");
                    setNewClone("");
                    setCreateOpen(false);
                  });
                }}
              >
                Create Zone
              </Button>
            </div>
          </div>
        </SectionCard>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(320px,1fr)]">
        <SectionCard
          title="Map"
          description={`${visible.length} zones · z${liveZoom} · ${
            liveZoom < 9 ? "overview" : liveZoom <= 10 ? "zone borders" : "paint hexes"
          } · drag to pan`}
          bodyClassName="p-0"
        >
          <DataShell loading={loading} error={error} isEmpty={visible.length === 0} empty={
            <EmptyState
              title="No zones match"
              description="Clear the filters, or add a zone for this district."
            />
          }>
            <div className="relative overflow-hidden bg-[#080d1a]">
              {config.indiaPmtilesUrl ? (
                <ZoneBaseMap
                  pmtilesUrl={config.indiaPmtilesUrl}
                  boundaryGeojsonUrl={config.indiaBoundaryGeojsonUrl}
                  zones={visible}
                  hotspots={hotspots}
                  selectedZoneId={selected?.zoneId ?? selectedId}
                  overlay={overlay}
                  onSelect={setSelectedId}
                  onZoomChange={setZoom}
                  paintMode={paintActive}
                  paintResolution={selected?.resolution ?? 7}
                  draftCells={draftCells}
                  onToggleCell={togglePaintCell}
                />
              ) : (
                <>
                  <svg viewBox={`0 0 ${VIEW_W} ${VIEW_H}`} className="h-[520px] w-full">
                <defs>
                  <pattern id="zoneGrid" width="40" height="40" patternUnits="userSpaceOnUse">
                    <path d="M 40 0 L 0 0 0 40" fill="none" stroke="#1e293b" strokeWidth="1" />
                  </pattern>
                </defs>
                <rect width={VIEW_W} height={VIEW_H} fill="url(#zoneGrid)" />
                {visible.map((zone) => {
                  const path = polygonPath(zone.polygon);
                  if (!path) return null;
                  const active = selected?.zoneId === zone.zoneId;
                  const tone =
                    overlay === "colors"
                      ? zoneColor(zone.zoneId, zone.zoneCode)
                      : (STATUS_TONE[zone.status] ?? "var(--color-muted-foreground)");
                  return (
                    <path
                      key={zone.zoneId}
                      d={path}
                      fill={overlay === "demand" && zone.liveOrders > 0 ? "#0e7c5b" : tone}
                      fillOpacity={active ? 0.34 : 0.22}
                      stroke={active ? "#22d3ee" : tone}
                      strokeWidth={active ? 3 : 2}
                      className="cursor-pointer transition-all"
                      onClick={() => setSelectedId(zone.zoneId)}
                    >
                      <title>{`${zone.zoneName} · ${zone.freeRiders} free riders · ${zone.liveOrders} live orders`}</title>
                    </path>
                  );
                })}
                {hotspots.map((spot) => {
                  const [x, y] = project(spot.latitude, spot.longitude);
                  return (
                    <circle key={spot.h3Cell} cx={x} cy={y} r={4} fill="#f59e0b" opacity={0.85}>
                      <title>{`Missed demand · ${spot.hitCount} hits`}</title>
                    </circle>
                  );
                })}
                  </svg>
                  <div className="absolute right-3 top-3 max-w-[240px] rounded-lg border border-slate-700 bg-slate-900/85 px-2.5 py-1.5 text-[11px] text-slate-400">
                    Base map off — set NEXT_PUBLIC_INDIA_PMTILES_URL to load the India .pmtiles layer.
                  </div>
                </>
              )}
              <div className="absolute left-3 top-3 flex items-center gap-1 rounded-full border border-slate-700 bg-slate-900/85 p-1 text-[11px] text-slate-300">
                {(["colors", "status", "demand", "cash"] as const).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => setOverlay(mode)}
                    className={
                      overlay === mode
                        ? "rounded-full bg-slate-100 px-2 py-0.5 font-medium text-slate-900"
                        : "rounded-full px-2 py-0.5"
                    }
                  >
                    {mode === "colors"
                      ? "Zone Colors"
                      : mode === "status"
                        ? "Status"
                        : mode === "demand"
                          ? "Demand"
                          : "Cash Risk"}
                  </button>
                ))}
              </div>
              <div className="absolute bottom-3 left-3 flex gap-3 rounded-lg border border-slate-700 bg-slate-900/85 px-3 py-1.5 text-[11px] text-slate-300">
                <span><span className="mr-1 inline-block size-2 rounded-full bg-emerald-400" />Live</span>
                <span><span className="mr-1 inline-block size-2 rounded-full bg-amber-400" />Soft launch</span>
                <span><span className="mr-1 inline-block size-2 rounded-full bg-slate-400" />Draft</span>
                <span><span className="mr-1 inline-block size-2 rounded-full bg-amber-300" />Missed demand</span>
              </div>
            </div>
          </DataShell>
        </SectionCard>

        <div className="space-y-4">
          {selected ? (
            <SectionCard
              title={selected.zoneName}
              description={`${selected.stateCode} · ${selected.districtName} · v${selected.boundaryVersion}`}
              actions={<StatusPill status={selected.status} />}
              bodyClassName="p-0"
            >
              <Tabs value={tab} onValueChange={setTab} className="p-3">
                <TabsList className="grid h-auto w-full grid-cols-5 gap-1">
                  <TabsTrigger value="overview" className="px-2 text-[12px]">Overview</TabsTrigger>
                  <TabsTrigger value="riders" className="px-2 text-[12px]">Riders &amp; Cash</TabsTrigger>
                  <TabsTrigger value="fees" className="px-2 text-[12px]">Fees &amp; Surge</TabsTrigger>
                  <TabsTrigger value="area" className="px-2 text-[12px]">Map Area</TabsTrigger>
                  <TabsTrigger value="health" className="px-2 text-[12px]">Health &amp; History</TabsTrigger>
                </TabsList>

                <TabsContent value="overview" className="mt-3 space-y-3">
                  <div className="grid grid-cols-2 gap-2">
                    <Stat label="Live orders" value={formatNumber(selected.liveOrders)} />
                    <Stat label="Free riders" value={formatNumber(selected.freeRiders)} />
                    <Stat label="Cells" value={formatNumber(selected.h3CellCount)} />
                    <Stat label="Area" value={selected.areaSqKm ? `${selected.areaSqKm.toFixed(1)} km²` : "—"} />
                  </div>
                  <div className="space-y-2 rounded-lg border border-border p-3">
                    <p className="text-[12px] font-medium">Apps</p>
                    <SwitchRow
                      label="Food"
                      checked={selected.verticalFoodLive}
                      onCheckedChange={(v) =>
                        void run(
                          () => updateZoneControls(selected.zoneId, { verticalFoodLive: v }),
                          `${selected.zoneName} Food switch saved`,
                        )
                      }
                    />
                    <SwitchRow
                      label="Mart"
                      checked={selected.verticalMartLive}
                      onCheckedChange={(v) =>
                        void run(
                          () => updateZoneControls(selected.zoneId, { verticalMartLive: v }),
                          `${selected.zoneName} Mart switch saved`,
                        )
                      }
                    />
                    <SwitchRow
                      label="Pharmacy"
                      checked={selected.verticalPharmaLive}
                      onCheckedChange={(v) =>
                        void run(
                          () => updateZoneControls(selected.zoneId, { verticalPharmaLive: v }),
                          `${selected.zoneName} Pharmacy switch saved`,
                        )
                      }
                    />
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {selected.status === "LIVE" ? (
                      <span className="inline-flex items-center rounded-md border border-border px-2.5 py-1.5 text-[12px] text-muted-foreground">
                        Live since v{selected.boundaryVersion}
                      </span>
                    ) : (
                      <Button
                        size="sm"
                        disabled={busy || selected.h3CellCount === 0}
                        onClick={() =>
                          void run(
                            () => setZoneStatus(selected.zoneId, { status: "LIVE" }),
                            "Zone went live",
                          )
                        }
                      >
                        Go Live
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() =>
                        void run(
                          () => setZoneStatus(selected.zoneId, { status: "PAUSED" }),
                          "Zone paused",
                        )
                      }
                    >
                      Pause
                    </Button>
                    <Button
                      size="sm"
                      variant="destructive"
                      disabled={busy}
                      onClick={() =>
                        void run(
                          () => setZoneStatus(selected.zoneId, { status: "ARCHIVED" }),
                          "Zone archived",
                        )
                      }
                    >
                      Archive
                    </Button>
                  </div>
                  {selected.status !== "LIVE" && selected.h3CellCount === 0 ? (
                    <p className="text-[11px] text-muted-foreground">
                      Paint at least 1 cell first — a zone with no H3 cell cannot go live.
                    </p>
                  ) : null}
                </TabsContent>

                <TabsContent value="riders" className="mt-3 space-y-3">
                  <div className="grid grid-cols-2 gap-2">
                    <Stat label="Free riders" value={formatNumber(selected.freeRiders)} />
                    <Stat label="Live orders" value={formatNumber(selected.liveOrders)} />
                  </div>
                  <div className="space-y-2 rounded-lg border border-border p-3">
                    <p className="text-[12px] font-medium">Zone Cash Head</p>
                    <Input
                      defaultValue={selected.zoneCashHeadName ?? ""}
                      placeholder="Name"
                      onBlur={(e) =>
                        void run(
                          () =>
                            updateZoneControls(selected.zoneId, {
                              zoneCashHeadName: e.target.value.trim(),
                            }),
                          "Cash Head saved",
                        )
                      }
                    />
                    <Input
                      defaultValue={selected.zoneCashHeadPhone ?? ""}
                      placeholder="Phone"
                      onBlur={(e) =>
                        void run(
                          () =>
                            updateZoneControls(selected.zoneId, {
                              zoneCashHeadPhone: e.target.value.trim(),
                            }),
                          "Cash Head phone saved",
                        )
                      }
                    />
                    <Input
                      defaultValue={selected.zoneCashHeadUpi ?? ""}
                      placeholder="UPI ID"
                      onBlur={(e) =>
                        void run(
                          () =>
                            updateZoneControls(selected.zoneId, {
                              zoneCashHeadUpi: e.target.value.trim(),
                            }),
                          "Cash Head UPI saved",
                        )
                      }
                    />
                  </div>
                </TabsContent>

                <TabsContent value="fees" className="mt-3 space-y-3">
                  <p className="text-[12px] text-muted-foreground">
                    {selected.pricingOverride
                      ? "Uses this Zone's own fee and surge rules."
                      : "Uses District defaults."}
                  </p>
                  <div className="flex items-center justify-between rounded-lg border border-border px-3 py-2">
                    <span className="text-[12px]">Nearby spillover</span>
                    <Switch
                      checked={selected.spilloverEnabled}
                      onCheckedChange={(v) =>
                        void run(
                          () => updateZoneControls(selected.zoneId, { spilloverEnabled: v }),
                          "Spillover saved",
                        )
                      }
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="spillover-wait">Spillover wait (seconds)</Label>
                    <Input
                      id="spillover-wait"
                      type="number"
                      defaultValue={selected.spilloverWaitSeconds}
                      onBlur={(e) =>
                        void run(
                          () =>
                            updateZoneControls(selected.zoneId, {
                              spilloverWaitSeconds: Number(e.target.value),
                            }),
                          "Spillover wait saved",
                        )
                      }
                    />
                  </div>
                  <div className="rounded-lg border border-border p-3 text-[12px]">
                    Manual surge:{" "}
                    <span className="num font-medium">
                      {formatINR(selected.manualSurgeAmountPaisa, { compact: true })}
                    </span>
                    {selected.manualSurgeExpiresAt
                      ? ` until ${formatDateTime(selected.manualSurgeExpiresAt)}`
                      : " (off)"}
                  </div>
                </TabsContent>

                <TabsContent value="area" className="mt-3 space-y-3">
                  <p className="text-[12px] text-muted-foreground">
                    Grid size: Standard ~5 km² · Dense ~0.7 km² (H3 Res {selected.resolution}). Zoom
                    the map to z10+ and click hexes to add or remove cells, or paste cell IDs.
                  </p>
                  <div className="flex items-center justify-between rounded-lg border border-border px-3 py-2">
                    <span className="text-[12px]">Paint on map</span>
                    <Switch
                      checked={paintOn}
                      onCheckedChange={setPaintOn}
                      aria-label="Paint on map switch"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <Stat label="Draft cells" value={formatNumber(draftCells.length)} />
                    <Stat
                      label="Draft area"
                      value={draftAreaKm2 === null ? "—" : `${draftAreaKm2.toFixed(1)} km²`}
                    />
                  </div>
                  {paintOn && liveZoom < 10 ? (
                    <p className="text-[11px] text-muted-foreground">
                      Zoom in to z10 to paint — hexes are too coarse at z{liveZoom}.
                    </p>
                  ) : null}
                  <div className="flex items-center justify-between">
                    <span className="text-[12px] font-medium">Paste cell IDs</span>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setPasteOpen((v) => !v)}
                    >
                      {pasteOpen ? "Hide cell IDs" : "Paste cell IDs"}
                    </Button>
                  </div>
                  {pasteOpen ? (
                    <div className="space-y-1">
                      <Label htmlFor="boundary-cells">H3 cells</Label>
                      <Textarea
                        id="boundary-cells"
                        value={boundaryDraft}
                        onChange={(e) => setBoundaryDraft(e.target.value)}
                        rows={5}
                        className="font-mono text-[11px]"
                      />
                    </div>
                  ) : null}
                  <div className="flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      disabled={busy}
                      onClick={() => {
                        void run(
                          () =>
                            updateZoneBoundary(selected.zoneId, {
                              cells: draftCells,
                              expectedVersion: selected.boundaryVersion,
                              reason: "Boundary edit",
                            }),
                          `Saved v${selected.boundaryVersion + 1}`,
                        );
                      }}
                    >
                      Save v{selected.boundaryVersion + 1}
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() =>
                        void run(
                          () =>
                            updateZoneBoundary(selected.zoneId, {
                              cells: draftCells,
                              expectedVersion: selected.boundaryVersion,
                              allowDisconnected: true,
                              reason: "Disconnected boundary accepted",
                            }),
                          "Saved with disconnected islands",
                        )
                      }
                    >
                      Allow disconnected
                    </Button>
                  </div>
                  <div className="space-y-2 rounded-lg border border-border p-3">
                    <p className="text-[12px] font-medium">Split Zone</p>
                    <Input
                      value={splitName}
                      onChange={(e) => setSplitName(e.target.value)}
                      placeholder="New zone name"
                    />
                    <div className="max-h-36 space-y-1 overflow-y-auto">
                      {(selected.h3Cells ?? []).map((cell) => (
                        <label key={cell} className="flex items-center gap-2 text-[11px]">
                          <input
                            type="checkbox"
                            checked={splitCells.includes(cell)}
                            onChange={(e) =>
                              setSplitCells((prev) =>
                                e.target.checked
                                  ? [...prev, cell]
                                  : prev.filter((c) => c !== cell),
                              )
                            }
                          />
                          <span className="font-mono">{cell}</span>
                        </label>
                      ))}
                    </div>
                    <Button
                      size="sm"
                      disabled={busy || !splitName.trim() || splitCells.length === 0}
                      onClick={() =>
                        void run(
                          () =>
                            splitZone(selected.zoneId, {
                              cells: splitCells,
                              zoneName: splitName.trim(),
                            }),
                          "Zone split",
                        ).then(() => setSplitName(""))
                      }
                    >
                      Split selected cells
                    </Button>
                  </div>
                  <div className="space-y-2 rounded-lg border border-border p-3">
                    <p className="text-[12px] font-medium">Merge with neighbor</p>
                    <select
                      value={mergeTarget}
                      onChange={(e) => setMergeTarget(e.target.value)}
                      className="h-9 w-full rounded-md border border-border bg-background px-2 text-[13px]"
                    >
                      <option value="">Choose a zone</option>
                      {zones
                        .filter((z) => z.zoneId !== selected.zoneId)
                        .map((z) => (
                          <option key={z.zoneId} value={z.zoneId}>
                            {z.zoneName}
                          </option>
                        ))}
                    </select>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy || !mergeTarget}
                      onClick={() =>
                        void run(
                          () =>
                            mergeZones({
                              fromZoneId: selected.zoneId,
                              toZoneId: mergeTarget,
                            }),
                          "Zones merged",
                        )
                      }
                    >
                      Merge into neighbor
                    </Button>
                  </div>
                </TabsContent>

                <TabsContent value="health" className="mt-3 space-y-3">
                  <div className="grid grid-cols-2 gap-2">
                    <Stat label="Boundary version" value={`v${selected.boundaryVersion}`} />
                    <Stat label="Resolution" value={`H3 Res ${selected.resolution}`} />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="rollback-version">Restore older version</Label>
                    <div className="flex gap-2">
                      <Input
                        id="rollback-version"
                        type="number"
                        min={1}
                        max={Math.max(1, selected.boundaryVersion - 1)}
                        value={rollbackVersion}
                        onChange={(e) => setRollbackVersion(e.target.value)}
                      />
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy || !rollbackVersion}
                        onClick={() =>
                          void run(
                            () => rollbackZone(selected.zoneId, Number(rollbackVersion)),
                            `Restored v${rollbackVersion}`,
                          )
                        }
                      >
                        Restore
                      </Button>
                    </div>
                  </div>
                  <p className="text-[11px] text-muted-foreground">
                    Updated {formatDateTime(selected.updatedAt)}
                  </p>
                </TabsContent>
              </Tabs>
            </SectionCard>
          ) : (
            <>
              <SectionCard title="Overview" description="All zones in scope">
                <div className="grid grid-cols-2 gap-2">
                  <Stat label="Live Zones" value={formatNumber(totals.live)} />
                  <Stat label="Draft Zones" value={formatNumber(totals.draft)} />
                  <Stat label="Free Riders" value={formatNumber(totals.riders)} />
                  <Stat label="Orders/hr" value={formatNumber(totals.orders)} />
                </div>
              </SectionCard>
              <SectionCard title="Leaderboard" description="Busiest zones first" bodyClassName="p-3">
                {leaderboard.length === 0 ? (
                  <p className="text-[12px] text-muted-foreground">No zones yet.</p>
                ) : (
                  <ul className="space-y-2">
                    {leaderboard.map((zone) => (
                      <li key={zone.zoneId}>
                        <button
                          type="button"
                          onClick={() => setSelectedId(zone.zoneId)}
                          className="flex w-full items-center justify-between gap-2 rounded-lg border border-border px-2.5 py-2 text-left text-[12px] hover:border-primary/40"
                        >
                          <span className="min-w-0 truncate font-medium">{zone.zoneName}</span>
                          <span className="num text-muted-foreground">
                            {formatNumber(zone.liveOrders)} orders
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </SectionCard>
              <SectionCard title="Missed demand" description="Outside every zone polygon" bodyClassName="p-3">
                {hotspots.length === 0 ? (
                  <p className="text-[12px] text-muted-foreground">No missed demand yet.</p>
                ) : (
                  <ul className="space-y-1">
                    {hotspots.slice(0, 8).map((spot) => (
                      <li key={spot.h3Cell} className="flex items-center justify-between text-[11px]">
                        <span className="truncate pr-2 font-mono">{spot.h3Cell}</span>
                        <span className="num text-muted-foreground">{spot.hitCount} hits</span>
                      </li>
                    ))}
                  </ul>
                )}
              </SectionCard>
            </>
          )}
        </div>
      </div>

      <SectionCard title="Zones" description="Click a zone to inspect it" bodyClassName="p-0">
        <DataShell loading={loading} error={error} isEmpty={visible.length === 0} empty={
          <EmptyState title="No zones" description="Create a zone for a district to begin." />
        }>
          <div className="divide-y divide-border">
            {visible.map((zone) => (
              <button
                key={zone.zoneId}
                type="button"
                onClick={() => setSelectedId(zone.zoneId)}
                className="flex w-full flex-wrap items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-muted/40"
              >
                <MapPin className="size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-medium">{zone.zoneName}</span>
                  <span className="num block truncate text-[11px] text-muted-foreground">
                    {zone.zoneCode} · {districtName(districts, zone.districtCode)} · {zone.stateCode}
                  </span>
                </span>
                <span className="num text-[12px] text-muted-foreground">
                  {formatNumber(zone.freeRiders)} free · {formatNumber(zone.liveOrders)} orders
                </span>
                <StatusPill status={zone.status} />
                <span className="num text-[11px] text-muted-foreground">v{zone.boundaryVersion}</span>
              </button>
            ))}
          </div>
        </DataShell>
      </SectionCard>

      {error ? (
        <div className="flex items-center gap-2 rounded-[10px] border border-warning/40 bg-warning/10 px-3 py-2 text-[13px]">
          <AlertTriangle className="size-4 text-warning" />
          {error}
        </div>
      ) : null}
      {busy ? (
        <p className="flex items-center gap-2 text-[12px] text-muted-foreground">
          <Layers className="size-3.5 animate-pulse" /> Saving…
        </p>
      ) : null}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-border px-3 py-2">
      <p className="text-[10px] font-medium uppercase tracking-[0.06em] text-muted-foreground">
        {label}
      </p>
      <p className="num mt-1 text-[17px] font-medium leading-none">{value}</p>
    </div>
  );
}

function SwitchRow({
  label,
  checked,
  onCheckedChange,
}: {
  label: string;
  checked: boolean;
  onCheckedChange: (value: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between">
      <span className="text-[12px]">{label}</span>
      <Switch checked={checked} onCheckedChange={onCheckedChange} aria-label={`${label} switch`} />
    </div>
  );
}
