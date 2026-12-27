"use client";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Check, Copy, RefreshCw, ShieldCheck, UserPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { CapabilityMatrix } from "@/components/admin/CapabilityMatrix";
import { GeoScopeSelector, type GeoValue } from "@/components/admin/GeoScopeSelector";
import { cn } from "@/lib/utils";
import {
  createAdmin,
  updateAdmin,
  type DelegatedAdmin,
  type DelegableRole,
  type HierarchyCatalog,
  type HierarchyGeo,
} from "@/lib/api/hierarchy";
import { ApiError } from "@/lib/api/http";

export type ConsoleScope = "super" | "district";

const PASSWORD_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789!@#$%^&*";

function generatePassword(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => PASSWORD_CHARS[b % PASSWORD_CHARS.length]).join("");
}

/** Every role a caller in this scope may create, with a 2–4 word card label. */
const ROLE_CARDS: Record<ConsoleScope, { value: DelegableRole; label: string; short: string }[]> = {
  super: [
    { value: "SUPER_SUB_ADMIN", label: "Super Assistant", short: "Full console" },
    { value: "SUPER_ZONAL_ADMIN", label: "Zonal Admin", short: "District set" },
    { value: "JILLA_ADMIN", label: "Jilla Admin", short: "Jilla cluster" },
    { value: "JILLA_SUB_ADMIN", label: "Jilla Assistant", short: "Jilla helper" },
    { value: "DISTRICT_ADMIN", label: "District Admin", short: "One district" },
    { value: "DISTRICT_SUB_ADMIN", label: "District Assistant", short: "District helper" },
    { value: "ZONAL_ADMIN", label: "Zonal Admin", short: "District + zones" },
    { value: "ZONAL_SUB_ADMIN", label: "Zonal Assistant", short: "Zone helper" },
  ],
  district: [
    { value: "DISTRICT_SUB_ADMIN", label: "District Assistant", short: "District helper" },
    { value: "ZONAL_ADMIN", label: "Zonal Admin", short: "District + zones" },
    { value: "ZONAL_SUB_ADMIN", label: "Zonal Assistant", short: "Zone helper" },
  ],
};

let nextId = 0;
// (kept for future preset ids; no runtime use)
void nextId;

interface FormState {
  displayName: string;
  email: string;
  phone: string;
  role: DelegableRole;
  password: string;
  inviteMode: "invite" | "password";
  capabilities: string[];
  geo: GeoValue;
  martAccess: boolean;
  foodAccess: boolean;
  pharmaAccess: boolean;
  expiresAt: string;
  maxSubAdmins: string;
  maxPayoutAmount: string;
  canManageSubAdmins: boolean;
}

function emptyForm(scope: ConsoleScope, role?: DelegableRole, districtCode?: string): FormState {
  return {
    displayName: "",
    email: "",
    phone: "",
    role: role ?? ROLE_CARDS[scope][0]!.value,
    password: "",
    inviteMode: "invite",
    capabilities: [],
    geo: { districtCode: districtCode ?? "", districts: [], jillas: [], zones: [] },
    martAccess: true,
    foodAccess: true,
    pharmaAccess: true,
    expiresAt: "",
    maxSubAdmins: "",
    maxPayoutAmount: "",
    canManageSubAdmins: false,
  };
}

function expiryISO(local: string): string | undefined {
  if (!local) return undefined;
  const d = new Date(local);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}

function toLocalInput(iso?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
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

function errorText(err: unknown): string {
  if (err instanceof ApiError) return err.message || err.code;
  return err instanceof Error ? err.message : "Something went wrong";
}

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  scope: ConsoleScope;
  catalog: HierarchyCatalog | null;
  geo: HierarchyGeo | null;
  editing: DelegatedAdmin | null;
  presetRole?: DelegableRole | undefined;
  lockedDistrict?: string | undefined;
  onSaved: (admin: DelegatedAdmin, created: boolean) => void;
}

/**
 * The one guided admin drawer: 2 steps (role + scope, then permissions + limits). A district login
 * only offers the roles it may create; the gateway is the authority on every rule regardless.
 */
export function AdminCreateDrawer({
  open,
  onOpenChange,
  scope,
  catalog,
  geo,
  editing,
  presetRole,
  lockedDistrict,
  onSaved,
}: Props) {
  const [step, setStep] = useState<0 | 1>(0);
  const [form, setForm] = useState<FormState>(() => emptyForm(scope, presetRole, lockedDistrict));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<DelegatedAdmin | null>(null);

  // Re-seed whenever the drawer opens or the editing subject changes.
  useEffect(() => {
    if (!open) {
      setCreated(null);
      return;
    }
    setStep(0);
    setError(null);
    if (editing) {
      const limits = limitsToForm(editing);
      setForm({
        displayName: editing.displayName,
        email: editing.email,
        phone: editing.phone ?? "",
        role: editing.role as DelegableRole,
        password: "",
        inviteMode: "invite",
        capabilities: editing.capabilities ?? [],
        geo: {
          districtCode: editing.districtCode ?? lockedDistrict ?? "",
          districts: editing.scopeDistricts ?? [],
          jillas: editing.scopeJillas ?? [],
          zones: editing.scopeZones ?? [],
        },
        martAccess: editing.martAccess !== false,
        foodAccess: editing.foodAccess !== false,
        pharmaAccess: editing.pharmaAccess !== false,
        expiresAt: toLocalInput(editing.grantExpiresAt),
        maxSubAdmins: limits.maxSubAdmins,
        maxPayoutAmount: limits.maxPayoutAmount,
        canManageSubAdmins: editing.delegationFlags?.["canManageSubAdmins"] === true,
      });
    } else {
      setForm(emptyForm(scope, presetRole, lockedDistrict));
    }
  }, [open, editing, scope, presetRole, lockedDistrict]);

  const roles = ROLE_CARDS[scope];

  // Capability presets: quick chips over the catalogue.
  const applyPreset = (preset: "default" | "full" | "approvals" | "readonly") => {
    if (!catalog) return;
    const baseline = new Set(catalog.baselines[form.role] ?? []);
    const grantable = catalog.capabilities.filter((c) => c.risk !== "owner-only").map((c) => c.key);
    let next: string[];
    switch (preset) {
      case "full":
        next = grantable;
        break;
      case "approvals":
        next = ["approvals.read", "approvals.decide", "audit.read"].filter((k) => grantable.includes(k));
        break;
      case "readonly":
        next = grantable.filter((k) => k.endsWith(".read"));
        break;
      default:
        next = ["orders.read", "sellers.read", "catalog.read", "reports.read", "analytics.read"].filter(
          (k) => grantable.includes(k) && !baseline.has(k),
        );
    }
    setForm((f) => ({ ...f, capabilities: next }));
  };

  const step1Valid =
    form.displayName.trim().length >= 2 &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email) &&
    (editing ? true : form.password.length >= 12);

  async function save() {
    setSaving(true);
    setError(null);
    const limits = limitsFrom(form);
    const expiresAt = expiryISO(form.expiresAt);
    try {
      if (editing) {
        const updated = await updateAdmin(editing.userId, {
          capabilities: form.capabilities,
          districts: form.geo.districts,
          jillas: form.geo.jillas,
          zones: form.geo.zones,
          limits: limits ?? {},
          expiresAt: expiresAt ?? null,
          phone: form.phone,
          martAccess: form.martAccess,
          foodAccess: form.foodAccess,
          pharmaAccess: form.pharmaAccess,
          delegation: { canManageSubAdmins: form.canManageSubAdmins },
        });
        onSaved(updated, false);
        toast.success("Changes saved");
        onOpenChange(false);
      } else {
        const result = await createAdmin({
          email: form.email.trim(),
          displayName: form.displayName.trim(),
          role: form.role,
          phone: form.phone.trim() || undefined,
          password: form.password,
          inviteMode: form.inviteMode,
          capabilities: form.capabilities,
          districtCode: form.geo.districtCode || undefined,
          districts: form.geo.districts,
          jillas: form.geo.jillas,
          zones: form.geo.zones,
          martAccess: form.martAccess,
          foodAccess: form.foodAccess,
          pharmaAccess: form.pharmaAccess,
          ...(limits ? { limits } : {}),
          ...(expiresAt ? { expiresAt } : {}),
        });
        setCreated(result);
        onSaved(result, true);
        toast.success("Admin created");
      }
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="flex w-full flex-col gap-0 overflow-y-auto sm:max-w-lg">
        <SheetHeader>
          <SheetTitle>{editing ? `Edit ${editing.displayName}` : "New admin"}</SheetTitle>
          <SheetDescription>
            {editing ? "Step 2 of 2 · permissions and limits" : created ? "Share the credential" : `Step ${step + 1} of 2`}
          </SheetDescription>
        </SheetHeader>

        {created ? (
          <div className="space-y-4 px-4 pb-6">
            <div className="flex items-start gap-2 rounded-lg border border-success/40 bg-success/10 px-3 py-2.5 text-[13px] text-success">
              <Check className="mt-0.5 size-4 shrink-0" />
              <span>
                {created.displayName} is now a {created.role.replace(/_/g, " ").toLowerCase()}.
              </span>
            </div>
            {form.inviteMode === "password" ? (
              <div className="space-y-2 rounded-lg border border-border bg-muted/30 px-3 py-3">
                <p className="text-[12px] font-medium">Temporary password</p>
                <div className="num break-all rounded-md border border-border bg-background px-2 py-1.5 text-[13px]">
                  {form.password}
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  className="gap-1.5"
                  onClick={() => {
                    void navigator.clipboard?.writeText(form.password);
                    toast.success("Password copied");
                  }}
                >
                  <Copy className="size-3.5" /> Copy
                </Button>
              </div>
            ) : null}
            <div className="flex justify-end">
              <Button size="sm" onClick={() => onOpenChange(false)}>
                Done
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-1 flex-col gap-4 px-4 pb-4">
            {step === 0 ? (
              <div className="space-y-4">
                <div className="space-y-2">
                  <Label>Role</Label>
                  <div className="grid grid-cols-2 gap-2">
                    {roles.map((r) => (
                      <button
                        key={r.value}
                        type="button"
                        onClick={() => setForm((f) => ({ ...f, role: r.value }))}
                        className={cn(
                          "flex flex-col items-start gap-0.5 rounded-lg border px-3 py-2 text-left transition-colors",
                          form.role === r.value
                            ? "border-primary bg-primary/5"
                            : "border-border hover:bg-accent/40",
                        )}
                      >
                        <span className="text-[13px] font-medium">{r.label}</span>
                        <span className="text-[11px] text-muted-foreground">{r.short}</span>
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="adm-name">Full name</Label>
                    <Input
                      id="adm-name"
                      value={form.displayName}
                      onChange={(e) => setForm({ ...form, displayName: e.target.value })}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="adm-email">Email</Label>
                    <Input
                      id="adm-email"
                      type="email"
                      value={form.email}
                      onChange={(e) => setForm({ ...form, email: e.target.value })}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="adm-phone">Phone</Label>
                    <Input
                      id="adm-phone"
                      className="num"
                      value={form.phone}
                      onChange={(e) => setForm({ ...form, phone: e.target.value })}
                    />
                  </div>
                </div>

                <GeoScopeSelector
                  geo={geo}
                  role={form.role}
                  value={form.geo}
                  onChange={(geoValue) => setForm({ ...form, geo: geoValue })}
                />

                {!editing && (
                  <div className="space-y-2 rounded-lg border border-border bg-muted/20 px-3 py-3">
                    <Label>Login setup</Label>
                    <div className="grid grid-cols-2 gap-1 rounded-md bg-muted p-1">
                      {(["invite", "password"] as const).map((mode) => (
                        <button
                          key={mode}
                          type="button"
                          onClick={() => setForm({ ...form, inviteMode: mode })}
                          className={cn(
                            "rounded px-2 py-1 text-[12px] font-medium transition-colors",
                            form.inviteMode === mode
                              ? "bg-background text-foreground shadow-sm"
                              : "text-muted-foreground",
                          )}
                        >
                          {mode === "invite" ? "Invite Link" : "Temp Password"}
                        </button>
                      ))}
                    </div>
                    {form.inviteMode === "password" ? (
                      <div className="flex items-end gap-2">
                        <Input
                          className="num flex-1"
                          value={form.password}
                          onChange={(e) => setForm({ ...form, password: e.target.value })}
                          aria-label="Temporary password"
                        />
                        <Button
                          type="button"
                          variant="outline"
                          size="icon"
                          aria-label="Regenerate password"
                          onClick={() => setForm({ ...form, password: generatePassword() })}
                        >
                          <RefreshCw className="size-4" />
                        </Button>
                      </div>
                    ) : null}
                    <p className="text-[11px] text-muted-foreground">Minimum 12 characters.</p>
                  </div>
                )}
              </div>
            ) : (
              <div className="space-y-4">
                <div className="flex flex-wrap gap-1.5">
                  {(
                    [
                      { id: "default", label: "Recommended Default" },
                      { id: "full", label: "Full Operations" },
                      { id: "approvals", label: "Approvals Only" },
                      { id: "readonly", label: "Read-Only" },
                    ] as const
                  ).map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => applyPreset(p.id)}
                      className="rounded-full border border-border px-2.5 py-1 text-[11.5px] font-medium hover:bg-accent"
                    >
                      {p.label}
                    </button>
                  ))}
                </div>

                {catalog ? (
                  <CapabilityMatrix
                    catalog={catalog}
                    role={form.role}
                    value={form.capabilities}
                    original={editing?.capabilities}
                    onChange={(next) => setForm({ ...form, capabilities: next })}
                  />
                ) : (
                  <p className="text-[12px] text-muted-foreground">Loading permissions…</p>
                )}

                <div className="space-y-3 rounded-lg border border-border px-3 py-3">
                  <div>
                    <p className="flex items-center gap-1.5 text-[12px] font-medium">
                      <ShieldCheck className="size-3.5 text-muted-foreground" /> Safety limits
                    </p>
                    <p className="mt-0.5 text-[11px] text-muted-foreground">
                      What this admin can do without asking another admin.
                    </p>
                  </div>
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <Label htmlFor="adm-subadmins" className="text-[12.5px]">
                        Can invite team members
                      </Label>
                      <p className="mt-0.5 text-[11px] text-muted-foreground">
                        Lets this admin create helper accounts under them.
                      </p>
                    </div>
                    <Switch
                      id="adm-subadmins"
                      checked={form.canManageSubAdmins}
                      onCheckedChange={(on) => setForm({ ...form, canManageSubAdmins: on })}
                      aria-label="Can invite team members"
                    />
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <Label htmlFor="adm-quota" className="text-[12.5px]">
                        Max team members
                      </Label>
                      <Input
                        id="adm-quota"
                        type="number"
                        min={0}
                        value={form.maxSubAdmins}
                        onChange={(e) => setForm({ ...form, maxSubAdmins: e.target.value })}
                      />
                      <p className="text-[11px] text-muted-foreground">
                        Most helper accounts they can add (e.g., 3).
                      </p>
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="adm-cap" className="text-[12.5px]">
                        Single payout limit (₹)
                      </Label>
                      <Input
                        id="adm-cap"
                        type="number"
                        min={0}
                        value={form.maxPayoutAmount}
                        onChange={(e) => setForm({ ...form, maxPayoutAmount: e.target.value })}
                      />
                      <p className="text-[11px] text-muted-foreground">
                        Highest payout they can approve alone (e.g., ₹50,000).
                      </p>
                    </div>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="adm-expiry" className="text-[12.5px]">
                      Access ends on
                    </Label>
                    <Input
                      id="adm-expiry"
                      type="datetime-local"
                      value={form.expiresAt}
                      onChange={(e) => setForm({ ...form, expiresAt: e.target.value })}
                    />
                    <p className="text-[11px] text-muted-foreground">
                      Auto-pauses their login after this date (leave blank for permanent).
                    </p>
                  </div>
                </div>
              </div>
            )}

            {error ? (
              <p role="alert" className="rounded-md bg-destructive/10 px-2.5 py-2 text-[12.5px] text-destructive">
                {error}
              </p>
            ) : null}

            <SheetFooter className="mt-auto border-t border-border px-0 pt-3">
              {step === 0 ? (
                <>
                  <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={saving}>
                    Cancel
                  </Button>
                  <Button onClick={() => setStep(1)} disabled={!step1Valid}>
                    Next: Permissions →
                  </Button>
                </>
              ) : (
                <>
                  <Button variant="ghost" onClick={() => setStep(0)} disabled={saving}>
                    ← Back
                  </Button>
                  <Button onClick={() => void save()} disabled={saving}>
                    <UserPlus className="mr-1.5 size-3.5" />
                    {editing ? "Save Changes" : "Create Admin"}
                  </Button>
                </>
              )}
            </SheetFooter>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
