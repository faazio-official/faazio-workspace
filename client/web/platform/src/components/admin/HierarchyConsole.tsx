"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import {
  History,
  KeyRound,
  Loader2,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { AdminCreateDrawer, type ConsoleScope } from "@/components/admin/AdminCreateDrawer";
import { HierarchyVisualTree, type TierNode } from "@/components/admin/HierarchyVisualTree";
import { cn } from "@/lib/utils";
import { ApiError } from "@/lib/api/http";
import {
  adminHistory,
  deleteAdmin,
  hierarchyCatalog,
  hierarchyGeo,
  listAdmins,
  updateAdmin,
  type DelegatedAdmin,
  type DelegableRole,
  type GrantHistoryEntry,
  type HierarchyCatalog,
  type HierarchyGeo,
} from "@/lib/api/hierarchy";

/** Short labels for every admin tier, used by the roster pills and the filter chips. */
const ROLE_LABEL: Record<string, string> = {
  SUPER_SUB_ADMIN: "Super Assistant",
  SUPER_ZONAL_ADMIN: "Super Zonal",
  JILLA_ADMIN: "Jilla Admin",
  JILLA_SUB_ADMIN: "Jilla Assistant",
  DISTRICT_ADMIN: "District Admin",
  DISTRICT_SUB_ADMIN: "District Assistant",
  ZONAL_ADMIN: "Zonal Admin",
  ZONAL_SUB_ADMIN: "Zonal Assistant",
};

const ALL = "__all__";

const FILTER_CHIPS: { key: string; label: string }[] = [
  { key: "ALL", label: "All" },
  { key: "SUPER_SUB_ADMIN", label: "Super Assistants" },
  { key: "JILLA_ADMIN", label: "Jilla" },
  { key: "JILLA_SUB_ADMIN", label: "Jilla Assistants" },
  { key: "DISTRICT_ADMIN", label: "District" },
  { key: "DISTRICT_SUB_ADMIN", label: "District Assistants" },
  { key: "ZONAL_ADMIN", label: "Zonal" },
  { key: "PAUSED", label: "Paused" },
];

function errorText(err: unknown): string {
  if (err instanceof ApiError) return err.message || err.code;
  return err instanceof Error ? err.message : "Something went wrong";
}

function statusOf(admin: DelegatedAdmin): { label: string; tone: "ok" | "warn" | "muted" } {
  if (!admin.active) return { label: "Paused", tone: "muted" };
  if (admin.grantExpired) return { label: "Expired", tone: "warn" };
  return { label: "Active", tone: "ok" };
}

function scopeBadges(admin: DelegatedAdmin): string[] {
  const out: string[] = [];
  if (admin.districtCode) out.push(admin.districtCode);
  if (admin.scopeJillas?.length) out.push(`Jilla ×${admin.scopeJillas.length}`);
  if (admin.scopeDistricts?.length) out.push(`Districts ×${admin.scopeDistricts.length}`);
  if (admin.scopeZones?.length) out.push(`Zones ×${admin.scopeZones.length}`);
  if (out.length === 0) out.push("Global");
  return out;
}

/**
 * The unified Team & Access console behind /admin/super/hierarchy and /admin/district/team.
 * One roster for every admin tier; the visual tree filters it and opens the guided drawer
 * pre-set to a role or a missing region.
 */
export function HierarchyConsole({ scope }: { scope: ConsoleScope }) {
  const [catalog, setCatalog] = useState<HierarchyCatalog | null>(null);
  const [geo, setGeo] = useState<HierarchyGeo | null>(null);
  const [admins, setAdmins] = useState<DelegatedAdmin[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [tierFilter, setTierFilter] = useState<string>("ALL");
  const [query, setQuery] = useState("");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editing, setEditing] = useState<DelegatedAdmin | null>(null);
  const [presetRole, setPresetRole] = useState<DelegableRole | undefined>(undefined);
  const [lockedDistrict, setLockedDistrict] = useState<string | undefined>(undefined);

  const [historyFor, setHistoryFor] = useState<DelegatedAdmin | null>(null);
  const [history, setHistory] = useState<GrantHistoryEntry[] | null>(null);
  const role = typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("tier") : null;

  const load = useCallback(async () => {
    setError(null);
    try {
      const [cat, list, geoRes] = await Promise.all([hierarchyCatalog(), listAdmins(), hierarchyGeo()]);
      setCatalog(cat);
      setAdmins(list);
      setGeo(geoRes);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Deep link from the old district-admins route: ?tier=DISTRICT_ADMIN preselects that chip.
  useEffect(() => {
    if (role && FILTER_CHIPS.some((c) => c.key === role)) setTierFilter(role);
  }, [role]);

  const visibleRows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return admins
      .filter((a) => (scope === "district" ? ["DISTRICT_SUB_ADMIN", "ZONAL_ADMIN", "ZONAL_SUB_ADMIN"].includes(a.role) : true))
      .filter((a) => {
        if (tierFilter === "PAUSED") return !a.active;
        if (tierFilter !== "ALL") return a.role === tierFilter;
        return true;
      })
      .filter((a) => {
        if (!q) return true;
        return (
          a.displayName.toLowerCase().includes(q) ||
          a.email.toLowerCase().includes(q) ||
          (a.phone ?? "").includes(q) ||
          (a.districtCode ?? "").toLowerCase().includes(q) ||
          (a.scopeJillas ?? []).join(" ").toLowerCase().includes(q)
        );
      })
      .sort((a, b) => a.displayName.localeCompare(b.displayName));
  }, [admins, scope, tierFilter, query]);

  const countByRole = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const a of admins) counts[a.role] = (counts[a.role] ?? 0) + 1;
    return counts;
  }, [admins]);

  const tiers: TierNode[] = useMemo(() => {
    if (scope === "district") {
      return [
        { key: "DISTRICT_SUB_ADMIN", label: "District Assistant", role: "DISTRICT_SUB_ADMIN", count: countByRole["DISTRICT_SUB_ADMIN"] ?? 0 },
        { key: "ZONAL_ADMIN", label: "Zonal Admin", role: "ZONAL_ADMIN", count: countByRole["ZONAL_ADMIN"] ?? 0 },
        { key: "ZONAL_SUB_ADMIN", label: "Zonal Assistant", role: "ZONAL_SUB_ADMIN", count: countByRole["ZONAL_SUB_ADMIN"] ?? 0 },
      ];
    }
    return [
      { key: "SUPER_SUB_ADMIN", label: "Super Assistant", role: "SUPER_SUB_ADMIN", count: countByRole["SUPER_SUB_ADMIN"] ?? 0 },
      { key: "JILLA_ADMIN", label: "Jilla Admin", role: "JILLA_ADMIN", count: countByRole["JILLA_ADMIN"] ?? 0 },
      { key: "DISTRICT_ADMIN", label: "District Admin", role: "DISTRICT_ADMIN", count: countByRole["DISTRICT_ADMIN"] ?? 0 },
      { key: "DISTRICT_SUB_ADMIN", label: "District Assistant", role: "DISTRICT_SUB_ADMIN", count: countByRole["DISTRICT_SUB_ADMIN"] ?? 0 },
      { key: "ZONAL_ADMIN", label: "Zonal Admin", role: "ZONAL_ADMIN", count: countByRole["ZONAL_ADMIN"] ?? 0 },
    ];
  }, [scope, countByRole]);

  const uncovered = useMemo(() => {
    if (scope !== "super") return [];
    const covered = new Set(
      admins.filter((a) => a.active && a.role === "DISTRICT_ADMIN" && a.districtCode).map((a) => a.districtCode),
    );
    return (geo?.districts ?? [])
      .filter((d) => !covered.has(d.districtCode))
      .map((d) => ({ code: d.districtCode, name: d.districtName, kind: "district" as const }));
  }, [scope, admins, geo]);

  const openCreate = (preset?: DelegableRole, district?: string) => {
    setEditing(null);
    setPresetRole(preset);
    setLockedDistrict(district);
    setDrawerOpen(true);
  };

  const openEdit = (admin: DelegatedAdmin) => {
    setEditing(admin);
    setPresetRole(undefined);
    setLockedDistrict(undefined);
    setDrawerOpen(true);
  };

  const toggleActive = async (admin: DelegatedAdmin) => {
    setBusyId(admin.userId);
    try {
      const updated = await updateAdmin(admin.userId, { active: !admin.active });
      setAdmins((prev) => prev.map((a) => (a.userId === updated.userId ? updated : a)));
      toast.success(updated.active ? "Access resumed" : "Access paused");
    } catch (err) {
      toast.error(errorText(err));
    } finally {
      setBusyId(null);
    }
  };

  const remove = async (admin: DelegatedAdmin) => {
    setBusyId(admin.userId);
    try {
      await deleteAdmin(admin.userId);
      setAdmins((prev) => prev.filter((a) => a.userId !== admin.userId));
      toast.success("Admin removed");
    } catch (err) {
      toast.error(errorText(err));
    } finally {
      setBusyId(null);
    }
  };

  const showHistory = async (admin: DelegatedAdmin) => {
    setHistoryFor(admin);
    setHistory(null);
    try {
      setHistory(await adminHistory(admin.userId));
    } catch (err) {
      toast.error(errorText(err));
      setHistory([]);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-[15px] font-semibold">
            <ShieldCheck className="size-4 text-muted-foreground" />
            {scope === "super" ? "All admin tiers" : "Your team"}
          </h2>
        </div>
        <Button size="sm" onClick={() => openCreate()} disabled={!catalog}>
          <Plus className="mr-1.5 size-3.5" />
          New admin
        </Button>
      </div>

      {loading && (
        <div className="flex items-center gap-2 py-10 text-[13px] text-muted-foreground">
          <Loader2 className="size-4 animate-spin" />
          Loading the hierarchy…
        </div>
      )}

      {error && !loading && (
        <div className="rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-[13px]">
          <p className="font-medium text-destructive">Could not load the hierarchy</p>
          <p className="mt-0.5 text-muted-foreground">{error}</p>
          <Button size="sm" variant="outline" className="mt-2" onClick={() => void load()}>
            Try again
          </Button>
        </div>
      )}

      {!loading && !error && (
        <>
          <HierarchyVisualTree
            scope={scope}
            tiers={tiers}
            activeKey={tierFilter === "ALL" ? null : tierFilter}
            onSelect={(key) => setTierFilter(key ?? "ALL")}
            onAdd={(r) => openCreate(r as DelegableRole)}
            uncovered={uncovered}
            onAssign={(code) => openCreate("DISTRICT_ADMIN", code)}
          />

          <div className="flex flex-wrap items-center gap-1.5">
            {FILTER_CHIPS.map((chip) => (
              <button
                key={chip.key}
                type="button"
                onClick={() => setTierFilter(chip.key)}
                className={cn(
                  "rounded-full border px-2.5 py-1 text-[11.5px] font-medium transition-colors",
                  tierFilter === chip.key
                    ? "border-primary bg-primary/10 text-primary"
                    : "border-border text-muted-foreground hover:bg-accent",
                )}
              >
                {chip.label}
              </button>
            ))}
            <div className="relative ml-auto">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search name, email, phone…"
                className="h-8 w-64 pl-8 text-[12px]"
                aria-label="Search admins"
              />
            </div>
          </div>

          {visibleRows.length === 0 ? (
            <div className="rounded-lg border border-dashed border-border px-4 py-10 text-center">
              <ShieldCheck className="mx-auto size-6 text-muted-foreground" />
              <p className="mt-2 text-[13.5px] font-medium">No admins here</p>
              <p className="mt-1 text-[12.5px] text-muted-foreground">
                {tierFilter === "ALL" && !query ? "Add the first admin with New admin." : "Try a different tier or search."}
              </p>
            </div>
          ) : (
            <div className="overflow-hidden rounded-lg border border-border">
              <table className="w-full text-left">
                <thead className="bg-muted/40 text-[11px] uppercase tracking-wide text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2 font-medium">Admin</th>
                    <th className="px-3 py-2 font-medium">Tier</th>
                    <th className="px-3 py-2 font-medium">Scope</th>
                    <th className="px-3 py-2 font-medium">Status</th>
                    <th className="px-3 py-2 text-right font-medium">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {visibleRows.map((admin) => {
                    const status = statusOf(admin);
                    return (
                      <tr key={admin.userId} className="bg-card text-[12.5px]">
                        <td className="px-3 py-2.5">
                          <div className="font-medium">{admin.displayName}</div>
                          <div className="text-[11.5px] text-muted-foreground">{admin.email}</div>
                        </td>
                        <td className="px-3 py-2.5">
                          <Badge variant="outline" className="font-normal">
                            {ROLE_LABEL[admin.role] ?? admin.role}
                          </Badge>
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="flex flex-wrap gap-1">
                            {scopeBadges(admin).map((b) => (
                              <span
                                key={b}
                                className="num rounded border border-border bg-muted/40 px-1.5 py-0.5 text-[10px] font-medium"
                              >
                                {b}
                              </span>
                            ))}
                          </div>
                          <div className="mt-1 flex flex-wrap gap-1 text-[10px]">
                            {[
                              { on: admin.martAccess !== false, label: "Mart" },
                              { on: admin.foodAccess !== false, label: "Food" },
                              { on: admin.pharmaAccess !== false, label: "Pharma" },
                            ].map(({ on, label }) => (
                              <span
                                key={label}
                                className={on ? "text-muted-foreground" : "text-muted-foreground/40 line-through"}
                              >
                                {label}
                              </span>
                            ))}
                          </div>
                        </td>
                        <td className="px-3 py-2.5">
                          <Badge
                            variant={status.tone === "ok" ? "default" : status.tone === "warn" ? "destructive" : "secondary"}
                            className="font-normal"
                          >
                            {status.label}
                          </Badge>
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="flex flex-wrap justify-end gap-1">
                            <Button
                              size="icon"
                              variant="ghost"
                              className="size-8"
                              aria-label={`History for ${admin.displayName}`}
                              onClick={() => void showHistory(admin)}
                            >
                              <History className="size-3.5" />
                            </Button>
                            <Button
                              size="icon"
                              variant="ghost"
                              className="size-8"
                              aria-label={`Edit ${admin.displayName}`}
                              onClick={() => openEdit(admin)}
                            >
                              <Pencil className="size-3.5" />
                            </Button>
                            <Link
                              href={`/admin/super/credentials?email=${encodeURIComponent(admin.email)}`}
                              aria-label={`Reveal or reset password for ${admin.displayName}`}
                            >
                              <Button size="icon" variant="ghost" className="size-8">
                                <KeyRound className="size-3.5" />
                              </Button>
                            </Link>
                            <Button
                              size="icon"
                              variant="ghost"
                              className="size-8"
                              aria-label={admin.active ? `Pause ${admin.displayName}` : `Resume ${admin.displayName}`}
                              disabled={busyId === admin.userId}
                              onClick={() => void toggleActive(admin)}
                            >
                              {busyId === admin.userId ? (
                                <Loader2 className="size-3.5 animate-spin" />
                              ) : admin.active ? (
                                <Pause className="size-3.5" />
                              ) : (
                                <Play className="size-3.5" />
                              )}
                            </Button>
                            <Button
                              size="icon"
                              variant="ghost"
                              className="size-8 text-muted-foreground hover:text-destructive"
                              aria-label={`Remove ${admin.displayName}`}
                              disabled={busyId === admin.userId}
                              onClick={() => void remove(admin)}
                            >
                              <Trash2 className="size-3.5" />
                            </Button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          <div className="flex items-center justify-between text-[11.5px] text-muted-foreground">
            <span>
              {visibleRows.length} of {admins.length} admins
            </span>
            <Button size="sm" variant="ghost" onClick={() => void load()}>
              <RefreshCw className="mr-1.5 size-3.5" /> Refresh
            </Button>
          </div>
        </>
      )}

      <AdminCreateDrawer
        open={drawerOpen}
        onOpenChange={(next) => {
          setDrawerOpen(next);
          if (!next) {
            setEditing(null);
            setPresetRole(undefined);
            setLockedDistrict(undefined);
          }
        }}
        scope={scope}
        catalog={catalog}
        geo={geo}
        editing={editing}
        presetRole={presetRole}
        lockedDistrict={lockedDistrict}
        onSaved={(admin, created) => {
          setAdmins((prev) => {
            const exists = prev.some((a) => a.userId === admin.userId);
            return exists ? prev.map((a) => (a.userId === admin.userId ? admin : a)) : [...prev, admin];
          });
          void created;
        }}
      />

      <Dialog
        open={historyFor !== null}
        onOpenChange={(next) => {
          if (!next) {
            setHistoryFor(null);
            setHistory(null);
          }
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Permission history</DialogTitle>
            <DialogDescription>Every grant change for {historyFor?.displayName}, newest first.</DialogDescription>
          </DialogHeader>
          {history === null ? (
            <div className="flex items-center gap-2 py-6 text-[13px] text-muted-foreground">
              <Loader2 className="size-4 animate-spin" /> Loading…
            </div>
          ) : history.length === 0 ? (
            <p className="py-6 text-center text-[13px] text-muted-foreground">No changes recorded yet.</p>
          ) : (
            <ol className="max-h-[50vh] space-y-2 overflow-y-auto">
              {history.map((entry, i) => (
                <li key={`${entry.createdAt}-${i}`} className="rounded-md border border-border px-2.5 py-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[12.5px] font-medium capitalize">{entry.changeKind}</span>
                    <time className="text-[11px] text-muted-foreground">
                      {new Date(entry.createdAt).toLocaleString()}
                    </time>
                  </div>
                  <p className="mt-0.5 text-[11.5px] text-muted-foreground">
                    by {entry.actorRole} · {entry.actorUserId}
                  </p>
                </li>
              ))}
            </ol>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
