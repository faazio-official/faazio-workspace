"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import {
  History,
  Loader2,
  Pause,
  Pencil,
  Play,
  Plus,
  ShieldCheck,
  Trash2,
  Users,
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
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import { CapabilityMatrix } from "@/components/admin/CapabilityMatrix";
import { ScopePicker } from "@/components/admin/ScopePicker";
import { useDistricts } from "@/lib/api/hooks";
import { ApiError } from "@/lib/api/http";
import {
  adminHistory,
  createAdmin,
  deleteAdmin,
  hierarchyCatalog,
  listAdmins,
  updateAdmin,
  type DelegatedAdmin,
  type DelegableRole,
  type GrantHistoryEntry,
  type HierarchyCatalog,
} from "@/lib/api/hierarchy";

type Scope = "super" | "district";

const ROLES: Record<Scope, { value: DelegableRole; label: string; hint: string }[]> = {
  super: [
    {
      value: "SUPER_SUB_ADMIN",
      label: "Super sub-admin",
      hint: "Works across every district, limited to the permissions you tick.",
    },
    {
      value: "SUPER_ZONAL_ADMIN",
      label: "Zonal admin",
      hint: "Same console, narrowed to the districts you pick.",
    },
  ],
  district: [
    {
      value: "DISTRICT_SUB_ADMIN",
      label: "District sub-admin",
      hint: "Works inside your districts only, limited to the permissions you tick.",
    },
  ],
};

const ROLE_LABEL: Record<string, string> = {
  SUPER_SUB_ADMIN: "Super sub-admin",
  SUPER_ZONAL_ADMIN: "Zonal admin",
  DISTRICT_SUB_ADMIN: "District sub-admin",
};

function roleFilter(scope: Scope) {
  return new Set<string>(ROLES[scope].map((r) => r.value));
}

function errorText(err: unknown): string {
  if (err instanceof ApiError) return err.message || err.code;
  return err instanceof Error ? err.message : "Something went wrong";
}

interface FormState {
  email: string;
  displayName: string;
  role: DelegableRole;
  password: string;
  capabilities: string[];
  districts: string[];
  expiresAt: string;
  maxSubAdmins: string;
  maxPayoutAmount: string;
}

function emptyForm(scope: Scope): FormState {
  return {
    email: "",
    displayName: "",
    role: ROLES[scope][0]?.value ?? "DISTRICT_SUB_ADMIN",
    password: "",
    capabilities: [],
    districts: [],
    expiresAt: "",
    maxSubAdmins: "",
    maxPayoutAmount: "",
  };
}

function limitsFrom(form: FormState): Record<string, number> | undefined {
  const limits: Record<string, number> = {};
  const sub = Number(form.maxSubAdmins);
  if (form.maxSubAdmins.trim() !== "" && Number.isFinite(sub) && sub > 0) limits["maxSubAdmins"] = Math.floor(sub);
  const payout = Number(form.maxPayoutAmount);
  if (form.maxPayoutAmount.trim() !== "" && Number.isFinite(payout) && payout > 0) {
    limits["maxPayoutAmount"] = Math.round(payout * 100);
  }
  return Object.keys(limits).length > 0 ? limits : undefined;
}

function limitsToForm(admin: DelegatedAdmin): { maxSubAdmins: string; maxPayoutAmount: string } {
  const limits = (admin.grantLimits ?? {}) as Record<string, unknown>;
  const sub = Number(limits["maxSubAdmins"]);
  const payout = Number(limits["maxPayoutAmount"]);
  return {
    maxSubAdmins: Number.isFinite(sub) && sub > 0 ? String(sub) : "",
    maxPayoutAmount: Number.isFinite(payout) && payout > 0 ? String(payout / 100) : "",
  };
}

function toLocalInput(iso?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function expiryISO(local: string): string | undefined {
  if (!local) return undefined;
  const d = new Date(local);
  if (Number.isNaN(d.getTime())) return undefined;
  return d.toISOString();
}

function statusOf(admin: DelegatedAdmin): { label: string; tone: "ok" | "warn" | "muted" } {
  if (!admin.active) return { label: "Paused", tone: "muted" };
  if (admin.grantExpired) return { label: "Expired", tone: "warn" };
  return { label: "Active", tone: "ok" };
}

/**
 * The hierarchy screen behind /admin/super/hierarchy and /admin/district/team. One component, two
 * scopes: the district admin sees only their own district sub-admins, and the gateway imposes the
 * role, quota and owner-only rules regardless of what this form offers.
 */
export function HierarchyConsole({ scope }: { scope: Scope }) {
  const districts = useDistricts();
  const [catalog, setCatalog] = useState<HierarchyCatalog | null>(null);
  const [admins, setAdmins] = useState<DelegatedAdmin[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);

  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<DelegatedAdmin | null>(null);
  const [form, setForm] = useState<FormState>(() => emptyForm(scope));
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [restrictScope, setRestrictScope] = useState(false);

  const [historyFor, setHistoryFor] = useState<DelegatedAdmin | null>(null);
  const [history, setHistory] = useState<GrantHistoryEntry[] | null>(null);

  const allowed = useMemo(() => roleFilter(scope), [scope]);
  const rows = useMemo(
    () =>
      admins
        .filter((a) => allowed.has(a.role))
        .sort((a, b) => a.displayName.localeCompare(b.displayName)),
    [admins, allowed],
  );

  const load = useCallback(async () => {
    setError(null);
    try {
      const [cat, list] = await Promise.all([hierarchyCatalog(), listAdmins()]);
      setCatalog(cat);
      setAdmins(list);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const openCreate = () => {
    setEditing(null);
    setForm(emptyForm(scope));
    setRestrictScope(false);
    setFormError(null);
    setOpen(true);
  };

  const openEdit = (admin: DelegatedAdmin) => {
    const limits = limitsToForm(admin);
    setEditing(admin);
    setForm({
      email: admin.email,
      displayName: admin.displayName,
      role: admin.role as DelegableRole,
      password: "",
      capabilities: admin.capabilities ?? [],
      districts: admin.scopeDistricts ?? [],
      expiresAt: toLocalInput(admin.grantExpiresAt),
      maxSubAdmins: limits.maxSubAdmins,
      maxPayoutAmount: limits.maxPayoutAmount,
    });
    setRestrictScope((admin.scopeDistricts ?? []).length > 0);
    setFormError(null);
    setOpen(true);
  };

  const save = async () => {
    if (!form.email.trim() && !editing) return setFormError("An email is required.");
    if (!form.displayName.trim() && !editing) return setFormError("A name is required.");
    if (!editing && form.password.length < 8) {
      return setFormError("Set a temporary password of at least 8 characters.");
    }
    if (!editing && scope === "district" && form.districts.length !== 1) {
      return setFormError("Pick exactly one district for a district sub-admin.");
    }
    setSaving(true);
    setFormError(null);
    const districtsOut = scope === "district" ? form.districts : restrictScope ? form.districts : [];
    try {
      if (editing) {
        const updated = await updateAdmin(editing.userId, {
          capabilities: form.capabilities,
          districts: districtsOut,
          limits: limitsFrom(form) ?? {},
          expiresAt: expiryISO(form.expiresAt) ?? null,
        });
        setAdmins((prev) => prev.map((a) => (a.userId === updated.userId ? updated : a)));
        toast.success("Permissions updated");
      } else {
        const limits = limitsFrom(form);
        const expiresAt = expiryISO(form.expiresAt);
        const created = await createAdmin({
          email: form.email.trim(),
          displayName: form.displayName.trim(),
          role: form.role,
          password: form.password,
          capabilities: form.capabilities,
          districts: districtsOut,
          ...(form.role === "DISTRICT_SUB_ADMIN" && districtsOut[0] ? { districtCode: districtsOut[0] } : {}),
          ...(limits ? { limits } : {}),
          ...(expiresAt ? { expiresAt } : {}),
        });
        setAdmins((prev) => [...prev, created]);
        toast.success("Sub-admin created");
      }
      setOpen(false);
    } catch (err) {
      setFormError(errorText(err));
    } finally {
      setSaving(false);
    }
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
      setRemovingId(null);
      toast.success("Sub-admin removed");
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

  const roleHint = ROLES[scope].find((r) => r.value === form.role)?.hint ?? "";
  const title = scope === "super" ? "Delegated admins" : "Your team";
  const subtitle =
    scope === "super"
      ? "Grant a narrow slice of the console without handing over the owner account."
      : "Sub-admins work inside your districts with only the permissions you tick.";

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-[15px] font-semibold">
            <Users className="size-4 text-muted-foreground" />
            {title}
          </h2>
          <p className="mt-1 max-w-xl text-[13px] text-muted-foreground">{subtitle}</p>
        </div>
        <Button size="sm" onClick={openCreate} disabled={!catalog}>
          <Plus className="mr-1.5 size-3.5" />
          New sub-admin
        </Button>
      </div>

      {loading && (
        <div className="flex items-center gap-2 py-10 text-[13px] text-muted-foreground">
          <Loader2 className="size-4 animate-spin" />
          Loading the team…
        </div>
      )}

      {error && !loading && (
        <div className="rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-[13px]">
          <p className="font-medium text-destructive">Could not load the team</p>
          <p className="mt-0.5 text-muted-foreground">{error}</p>
          <Button size="sm" variant="outline" className="mt-2" onClick={() => void load()}>
            Try again
          </Button>
        </div>
      )}

      {!loading && !error && rows.length === 0 && (
        <div className="rounded-lg border border-dashed border-border px-4 py-10 text-center">
          <ShieldCheck className="mx-auto size-6 text-muted-foreground" />
          <p className="mt-2 text-[13.5px] font-medium">No sub-admins yet</p>
          <p className="mt-1 text-[12.5px] text-muted-foreground">
            {scope === "super"
              ? "Add one when someone needs part of the console without the owner account."
              : "Add a district sub-admin to share the day-to-day work."}
          </p>
        </div>
      )}

      {rows.length > 0 && (
        <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border">
          {rows.map((admin) => {
            const status = statusOf(admin);
            const caps = admin.effectiveCapabilities ?? admin.capabilities ?? [];
            return (
              <li key={admin.userId} className="flex flex-wrap items-start gap-3 bg-card px-3.5 py-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="truncate text-[13.5px] font-medium">{admin.displayName}</span>
                    <Badge variant="outline" className="font-normal">
                      {ROLE_LABEL[admin.role] ?? admin.role}
                    </Badge>
                    <Badge
                      variant={status.tone === "ok" ? "default" : status.tone === "warn" ? "destructive" : "secondary"}
                      className="font-normal"
                    >
                      {status.label}
                    </Badge>
                  </div>
                  <p className="mt-0.5 truncate text-[12px] text-muted-foreground">{admin.email}</p>
                  <p className="mt-1 text-[11.5px] text-muted-foreground">
                    {caps.length === 0 ? "No permissions yet" : `${caps.length} permissions`}
                    {admin.scopeDistricts && admin.scopeDistricts.length > 0
                      ? ` · ${admin.scopeDistricts.length} district${admin.scopeDistricts.length === 1 ? "" : "s"}`
                      : ""}
                    {admin.grantExpiresAt ? ` · until ${new Date(admin.grantExpiresAt).toLocaleDateString()}` : ""}
                  </p>
                </div>
                <div className="flex items-center gap-1">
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
                  {removingId === admin.userId ? (
                    <span className="flex items-center gap-1">
                      <Button
                        size="sm"
                        variant="destructive"
                        className="h-8"
                        disabled={busyId === admin.userId}
                        onClick={() => void remove(admin)}
                      >
                        Remove
                      </Button>
                      <Button size="sm" variant="ghost" className="h-8" onClick={() => setRemovingId(null)}>
                        Cancel
                      </Button>
                    </span>
                  ) : (
                    <Button
                      size="icon"
                      variant="ghost"
                      className="size-8 text-muted-foreground hover:text-destructive"
                      aria-label={`Remove ${admin.displayName}`}
                      onClick={() => setRemovingId(admin.userId)}
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent className="flex w-full flex-col gap-0 overflow-y-auto sm:max-w-lg">
          <SheetHeader>
            <SheetTitle>{editing ? `Edit ${editing.displayName}` : "New sub-admin"}</SheetTitle>
            <SheetDescription>
              {editing
                ? "Changes apply on their next request — no sign-out needed."
                : "They sign in with this email and temporary password, then set their own."}
            </SheetDescription>
          </SheetHeader>

          <div className="flex-1 space-y-4 px-4 pb-4">
            {!editing && (
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="sub-name">Name</Label>
                  <Input
                    id="sub-name"
                    value={form.displayName}
                    onChange={(e) => setForm({ ...form, displayName: e.target.value })}
                    placeholder="Asha Rao"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="sub-email">Email</Label>
                  <Input
                    id="sub-email"
                    type="email"
                    value={form.email}
                    onChange={(e) => setForm({ ...form, email: e.target.value })}
                    placeholder="asha@example.com"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label>Role</Label>
                  <Select
                    value={form.role}
                    onValueChange={(v) => setForm({ ...form, role: v as DelegableRole })}
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {ROLES[scope].map((r) => (
                        <SelectItem key={r.value} value={r.value}>
                          {r.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="sub-password">Temporary password</Label>
                  <Input
                    id="sub-password"
                    type="text"
                    autoComplete="new-password"
                    value={form.password}
                    onChange={(e) => setForm({ ...form, password: e.target.value })}
                    placeholder="At least 8 characters"
                  />
                </div>
              </div>
            )}

            {roleHint && !editing && <p className="text-[12px] text-muted-foreground">{roleHint}</p>}

            <div className="space-y-1.5">
              <Label>Districts</Label>
              {scope === "super" && (
                <div className="flex items-center justify-between rounded-md border border-border px-2.5 py-2">
                  <span className="text-[12.5px]">Limit to specific districts</span>
                  <Switch
                    checked={restrictScope}
                    onCheckedChange={(on) => {
                      setRestrictScope(on);
                      if (!on) setForm({ ...form, districts: [] });
                    }}
                    aria-label="Limit to specific districts"
                  />
                </div>
              )}
              {(scope === "district" || restrictScope) && (
                <ScopePicker
                  districts={districts}
                  value={form.districts}
                  onChange={(next) => setForm({ ...form, districts: next })}
                  emptyLabel={
                    scope === "district"
                      ? "Pick the district this sub-admin works in."
                      : "No districts picked — every district is in scope."
                  }
                />
              )}
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="sub-expiry">Access ends</Label>
                <Input
                  id="sub-expiry"
                  type="datetime-local"
                  value={form.expiresAt}
                  onChange={(e) => setForm({ ...form, expiresAt: e.target.value })}
                />
                <p className="text-[11px] text-muted-foreground">Leave empty for no end date.</p>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="sub-quota">Max sub-admins they may add</Label>
                <Input
                  id="sub-quota"
                  type="number"
                  min={0}
                  value={form.maxSubAdmins}
                  onChange={(e) => setForm({ ...form, maxSubAdmins: e.target.value })}
                  placeholder="Default"
                />
                <Label htmlFor="sub-payout" className="pt-1">
                  Payout limit per approval (₹)
                </Label>
                <Input
                  id="sub-payout"
                  type="number"
                  min={0}
                  value={form.maxPayoutAmount}
                  onChange={(e) => setForm({ ...form, maxPayoutAmount: e.target.value })}
                  placeholder="No cap"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label>Permissions</Label>
              {catalog ? (
                <CapabilityMatrix
                  catalog={catalog}
                  role={form.role}
                  value={form.capabilities}
                  onChange={(next) => setForm({ ...form, capabilities: next })}
                />
              ) : (
                <p className="text-[12px] text-muted-foreground">Loading permissions…</p>
              )}
            </div>

            {formError && (
              <p role="alert" className="rounded-md bg-destructive/10 px-2.5 py-2 text-[12.5px] text-destructive">
                {formError}
              </p>
            )}
          </div>

          <SheetFooter className="border-t border-border px-4 py-3">
            <Button variant="ghost" onClick={() => setOpen(false)} disabled={saving}>
              Cancel
            </Button>
            <Button onClick={() => void save()} disabled={saving}>
              {saving && <Loader2 className="mr-1.5 size-3.5 animate-spin" />}
              {editing ? "Save changes" : "Create sub-admin"}
            </Button>
          </SheetFooter>
        </SheetContent>
      </Sheet>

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
            <DialogDescription>
              Every grant change for {historyFor?.displayName}, newest first.
            </DialogDescription>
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
