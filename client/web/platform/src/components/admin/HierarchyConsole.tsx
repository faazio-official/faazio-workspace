"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import {
  Globe,
  History,
  KeyRound,
  Loader2,
  LogOut,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Smartphone,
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
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Input } from "@/components/ui/input";
import { AdminCreateDrawer, type ConsoleScope } from "@/components/admin/AdminCreateDrawer";
import { HierarchyVisualTree, type TierNode } from "@/components/admin/HierarchyVisualTree";
import { cn } from "@/lib/utils";
import { useSession } from "@/lib/hooks/useSession";
import { can, ROLE_LABEL, type Capability } from "@/lib/auth/permissions";
import { humanLabel } from "@/lib/labels";
import { formatDateTime, formatRelative } from "@/lib/format";
import { ApiError } from "@/lib/api/http";
import {
  fetchAdminUserDevices,
  revokeAdminUserDevice,
  revokeAllAdminUserDevices,
  type PortalDevice,
} from "@/lib/portal/deviceClient";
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
export function HierarchyConsole({
  scope,
  defaultRole,
}: {
  scope: ConsoleScope;
  /** Preselects one tier chip, so the old district-admins board keeps its own roster view. */
  defaultRole?: string;
}) {
  const [catalog, setCatalog] = useState<HierarchyCatalog | null>(null);
  const [geo, setGeo] = useState<HierarchyGeo | null>(null);
  const [admins, setAdmins] = useState<DelegatedAdmin[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  // 0237: the viewer's capabilities decide whether the devices pill and the remote sign-out sheet
  // render at all — a tier without portalUsers.read never sees a control that would just 403.
  const session = useSession();
  const devicesAllowed = can(session, "portalUsers.read");
  const [devicesFor, setDevicesFor] = useState<DelegatedAdmin | null>(null);

  const [tierFilter, setTierFilter] = useState<string>(
    defaultRole && FILTER_CHIPS.some((c) => c.key === defaultRole) ? defaultRole : "ALL",
  );
  const [query, setQuery] = useState("");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editing, setEditing] = useState<DelegatedAdmin | null>(null);
  const [presetRole, setPresetRole] = useState<DelegableRole | undefined>(undefined);
  const [lockedDistrict, setLockedDistrict] = useState<string | undefined>(undefined);

  const [historyFor, setHistoryFor] = useState<DelegatedAdmin | null>(null);
  const [history, setHistory] = useState<GrantHistoryEntry[] | null>(null);

  // Deep links into this console keep working: ?role= (and the legacy ?tier=) preselects a tier
  // chip, and ?q= / ?email= / ?district= lands the search on that admin. The old district-admins
  // board's ?email=&role=DISTRICT_ADMIN&district= links resolve to the same roster row.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const tier = params.get("role") ?? params.get("tier");
    if (tier && FILTER_CHIPS.some((c) => c.key === tier)) setTierFilter(tier);
    const needle = params.get("q") ?? params.get("email") ?? params.get("district");
    if (needle) setQuery(needle);
  }, []);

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
    if (defaultRole && FILTER_CHIPS.some((c) => c.key === defaultRole)) setTierFilter(defaultRole);
  }, [defaultRole]);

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
                          <div className="mt-0.5">
                            <AdminDevicePill admin={admin} enabled={devicesAllowed} />
                          </div>
                        </td>
                        <td className="px-3 py-2.5">
                          <Badge variant="outline" className="font-normal">
                            {humanLabel(ROLE_LABEL, admin.role)}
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
                            {devicesAllowed && (
                              <Button
                                size="icon"
                                variant="ghost"
                                className="size-8"
                                aria-label={`Devices for ${admin.displayName}`}
                                onClick={() => setDevicesFor(admin)}
                              >
                                <Smartphone className="size-3.5" />
                              </Button>
                            )}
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

      <AdminDevicesSheet
        admin={devicesFor}
        canManage={can(session, "portalUsers.manage")}
        onOpenChange={(next) => {
          if (!next) setDevicesFor(null);
        }}
      />
    </div>
  );
}

/** One admin row's live device count, loaded once the roster renders. */
function AdminDevicePill({ admin, enabled }: { admin: DelegatedAdmin; enabled: boolean }) {
  const [count, setCount] = useState<number | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    fetchAdminUserDevices(admin.userId)
      .then((res) => {
        if (alive) setCount(res.total);
      })
      .catch(() => {
        // 403 without portalUsers.manage on a super admin, or a transient gateway blip: show a dash.
        if (alive) setCount(-1);
      });
    return () => {
      alive = false;
    };
  }, [admin.userId, enabled]);

  if (!enabled) return null;
  if (count === null) {
    return <span className="num text-[10px] text-muted-foreground/50">devices…</span>;
  }
  if (count <= 0) {
    return (
      <span className="num rounded-full border border-border bg-muted/40 px-1.5 py-0.5 text-[10px] text-muted-foreground">
        Offline
      </span>
    );
  }
  return (
    <span className="num rounded-full border border-primary/30 bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">
      {count} device{count === 1 ? "" : "s"}
    </span>
  );
}

function deviceSource(kind: string): { label: string; icon: typeof Globe } {
  if (kind === "ANDROID_SHELL") return { label: "Android App", icon: Smartphone };
  if (kind === "IOS_SHELL") return { label: "iOS App", icon: Smartphone };
  return { label: "Web Browser", icon: Globe };
}

function deviceLine(device: PortalDevice): string {
  return (
    [device.deviceModel, device.osInfo].filter(Boolean).join(" · ") || device.device
  );
}

/**
 * The Team & Access devices sheet: one admin login's active sessions (any tier), with per-device
 * remote sign-out and the sign-out-everywhere incident response. Minimal rows, badges, no prose.
 */
function AdminDevicesSheet({
  admin,
  canManage,
  onOpenChange,
}: {
  admin: DelegatedAdmin | null;
  canManage: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [devices, setDevices] = useState<PortalDevice[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [revokingAll, setRevokingAll] = useState(false);

  const load = useCallback(async (userId: string) => {
    setDevices(null);
    try {
      setDevices((await fetchAdminUserDevices(userId)).devices);
    } catch (err) {
      toast.error(errorText(err));
      setDevices([]);
    }
  }, []);

  useEffect(() => {
    if (admin) void load(admin.userId);
  }, [admin, load]);

  const revoke = useCallback(
    async (sessionId: string) => {
      if (!admin) return;
      setBusy(sessionId);
      try {
        await revokeAdminUserDevice(admin.userId, sessionId);
        toast.success("Device signed out");
        await load(admin.userId);
      } catch (err) {
        toast.error(errorText(err));
      } finally {
        setBusy(null);
      }
    },
    [admin, load],
  );

  const revokeEverything = useCallback(async () => {
    if (!admin) return;
    setRevokingAll(true);
    try {
      await revokeAllAdminUserDevices(admin.userId);
      toast.success("All devices signed out");
      onOpenChange(false);
    } catch (err) {
      toast.error(errorText(err));
    } finally {
      setRevokingAll(false);
    }
  }, [admin, onOpenChange]);

  return (
    <Sheet open={admin !== null} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="flex w-full flex-col gap-0 sm:max-w-lg">
        <SheetHeader className="border-b pb-4">
          <SheetTitle className="flex items-center gap-2 text-[15px]">
            <Smartphone className="size-4 text-muted-foreground" />
            Logged-in devices
          </SheetTitle>
          <SheetDescription className="flex flex-wrap items-center gap-1.5">
            <span className="truncate">{admin?.displayName}</span>
            <span className="text-[11px] text-muted-foreground">
              {admin ? humanLabel(ROLE_LABEL, admin.role) : ""}
            </span>
          </SheetDescription>
          {canManage && admin ? (
            <Button
              size="sm"
              variant="outline"
              className="mt-2 w-fit text-destructive hover:bg-destructive/5 hover:text-destructive"
              disabled={revokingAll}
              onClick={() => void revokeEverything()}
            >
              {revokingAll ? (
                <Loader2 className="mr-1.5 size-3.5 animate-spin" />
              ) : (
                <LogOut className="mr-1.5 size-3.5" />
              )}
              Sign out all devices
            </Button>
          ) : null}
        </SheetHeader>

        <div className="min-h-0 flex-1 overflow-y-auto px-2 py-3">
          {devices === null ? (
            <div className="flex items-center gap-2 py-10 text-[13px] text-muted-foreground">
              <Loader2 className="size-4 animate-spin" /> Loading devices…
            </div>
          ) : devices.length === 0 ? (
            <div className="px-3 py-10 text-center">
              <ShieldCheck className="mx-auto size-6 text-muted-foreground" />
              <p className="mt-2 text-[13.5px] font-medium">No devices signed in</p>
              <p className="mt-1 text-[12.5px] text-muted-foreground">
                Every session has been signed out or has expired.
              </p>
            </div>
          ) : (
            <ul className="space-y-2">
              {devices.map((device) => {
                const source = deviceSource(device.clientKind);
                const SourceIcon = source.icon;
                return (
                  <li
                    key={device.sessionId}
                    className="rounded-lg border border-border bg-card px-3 py-2.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <SourceIcon className="size-3.5 shrink-0 text-muted-foreground" />
                        <Badge variant="outline" className="font-normal">
                          {source.label}
                        </Badge>
                        {device.isCurrentSession ? (
                          <Badge className="font-normal">This session</Badge>
                        ) : null}
                      </div>
                      {canManage ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-7 px-2 text-[12px] text-destructive hover:bg-destructive/5 hover:text-destructive"
                          disabled={busy === device.sessionId}
                          onClick={() => void revoke(device.sessionId)}
                        >
                          {busy === device.sessionId ? (
                            <Loader2 className="mr-1 size-3 animate-spin" />
                          ) : (
                            <LogOut className="mr-1 size-3" />
                          )}
                          Sign out
                        </Button>
                      ) : null}
                    </div>
                    <div className="mt-1.5 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[12px]">
                      <span className="text-muted-foreground">Device</span>
                      <span className="truncate">{deviceLine(device)}</span>
                      <span className="text-muted-foreground">IP</span>
                      <span className="num">{device.ipMasked || "—"}</span>
                      <span className="text-muted-foreground">Last active</span>
                      <span className="num">{formatRelative(device.lastSeenAt)}</span>
                      <span className="text-muted-foreground">Signed in</span>
                      <span className="num">{formatDateTime(device.signedInAt)}</span>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
