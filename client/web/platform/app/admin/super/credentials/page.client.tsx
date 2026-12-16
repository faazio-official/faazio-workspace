"use client";
// Every portal login on one board: the logins that exist and the sellers that have none yet, in the
// same table, under the same search. A seller still in review, or an approved seller whose
// provisioning was skipped, is a row here — never a second section or a hidden case (0209).
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { ChevronDown, Copy, Eye, KeyRound, Plus, RotateCcw, Trash2 } from "lucide-react";
import { PageHeader } from "@/components/patterns/PageHeader";
import { SectionCard } from "@/components/patterns/SectionCard";
import { DataShell, EmptyState } from "@/components/patterns/DataState";
import { FilterChip } from "@/components/patterns/FilterChip";
import { StatusPill } from "@/components/patterns/Pills";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { formatDateTime } from "@/lib/format";
import { ApiError } from "@/lib/api/http";
import { useDistricts, useStates } from "@/lib/api/hooks";
import {
  deletePortalCredential,
  listDeletedPortalCredentials,
  listSellerCredentials,
  resetPortalCredentialPassword,
  restorePortalCredential,
  revealPortalCredentialPassword,
  setPortalCredentialActive,
  setSellerStatus,
} from "@/lib/api";
import { SellerLoginProvisionSheet } from "@/components/sellers/SellerLoginProvisionSheet";
import {
  CredentialReadyDialog,
  PortalCredentialCreateSheet,
  type ReadyCredential,
} from "@/components/sellers/PortalCredentialCreateSheet";
import type {
  PortalCredential,
  Role,
  SellerCredentialGap,
  SellerLoginCredential,
} from "@/data/types";
import { remoteConfigured } from "@/lib/config";

const MIN_PASSWORD = 12;
const PASSWORD_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789!@#$%^&*";

/** The three boards: seller logins (+ sellers without one), admin logins, and the trash. */
const TABS = [
  { value: "SELLERS", label: "Sellers" },
  { value: "ADMINS", label: "Admins" },
  { value: "TRASH", label: "Trash" },
] as const;
type Tab = (typeof TABS)[number]["value"];

function generatePassword(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => PASSWORD_CHARS[b % PASSWORD_CHARS.length]).join("");
}

function roleLabel(role: Role): string {
  switch (role) {
    case "SELLER":
      return "Seller";
    case "DISTRICT_ADMIN":
      return "District admin";
    case "DISTRICT_SUB_ADMIN":
      return "District assistant";
    case "JILLA_ADMIN":
      return "Jilla admin";
    case "JILLA_SUB_ADMIN":
      return "Jilla assistant";
    case "ZONAL_ADMIN":
      return "Zonal admin";
    case "ZONAL_SUB_ADMIN":
      return "Zonal assistant";
    case "SUPER_ZONAL_ADMIN":
      return "Super zonal admin";
    case "SUPER_SUB_ADMIN":
      return "Super assistant";
    default:
      return "Super admin";
  }
}

function credentialScope(c: PortalCredential): string {
  if (c.role === "SELLER") return c.sellerId ?? "—";
  if (c.role === "DISTRICT_ADMIN" || c.role === "DISTRICT_SUB_ADMIN") {
    return c.districtCode ?? "—";
  }
  return "Global";
}

/** One table row: an issued login, or a seller that still has no login (0209). */
type Row =
  | { kind: "login"; key: string; credential: PortalCredential }
  | { kind: "gap"; key: string; gap: SellerCredentialGap };

function CredentialsPage() {
  const districts = useDistricts();
  const states = useStates();
  const [creds, setCreds] = useState<PortalCredential[]>([]);
  const [gaps, setGaps] = useState<SellerCredentialGap[]>([]);
  const [trashed, setTrashed] = useState<PortalCredential[]>([]);
  // Server-side search answers: `null` while the board is still the full read.
  const [remoteRows, setRemoteRows] = useState<PortalCredential[] | null>(null);
  const [remoteGaps, setRemoteGaps] = useState<SellerCredentialGap[] | null>(null);
  const [remoteTrash, setRemoteTrash] = useState<PortalCredential[] | null>(null);
  const [searchTick, setSearchTick] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [tab, setTab] = useState<Tab>("SELLERS");
  const [query, setQuery] = useState("");
  const [stateFilter, setStateFilter] = useState("ALL");
  const [districtFilter, setDistrictFilter] = useState("ALL");
  const [filtersOpen, setFiltersOpen] = useState(false);

  const [createOpen, setCreateOpen] = useState(false);
  const [createForSeller, setCreateForSeller] = useState<string | undefined>(undefined);
  const [createForAdmin, setCreateForAdmin] = useState<
    { email: string; districtCode: string } | undefined
  >(undefined);
  const [ready, setReady] = useState<ReadyCredential | null>(null);

  const [resetting, setResetting] = useState<PortalCredential | null>(null);
  const [newPassword, setNewPassword] = useState("");
  const [resetForceChange, setResetForceChange] = useState(true);
  const [deleting, setDeleting] = useState<PortalCredential | null>(null);
  const [deleteReason, setDeleteReason] = useState("");
  const [viewing, setViewing] = useState<PortalCredential | null>(null);
  const [viewPassword, setViewPassword] = useState<string | null>(null);
  const [viewError, setViewError] = useState<string | null>(null);
  const [viewLoading, setViewLoading] = useState(false);
  const [viewRevealed, setViewRevealed] = useState(false);
  const [busy, setBusy] = useState(false);
  // The alternate-email retry for a seller whose contact address already has a portal login.
  const [provisioning, setProvisioning] = useState<{
    sellerId: string;
    shopName?: string | undefined;
    contactEmail?: string | undefined;
    phone?: string | undefined;
    loginBlockReason?: string | undefined;
  } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [live, trash] = await Promise.all([
        listSellerCredentials(),
        listDeletedPortalCredentials(),
      ]);
      setCreds(live.users);
      setGaps(live.sellers);
      setTrashed(trash);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load credentials.");
    } finally {
      setLoading(false);
    }
  }, []);

  /** A write landed: a live search must re-read, so the board matches the database again. */
  const refreshSearch = useCallback(() => {
    if (query.trim()) setSearchTick((n) => n + 1);
  }, [query]);

  const firstSearchRun = useRef(true);

  useEffect(() => {
    void load();
  }, [load]);

  // The gateway owns the search: only it can join the seller account and its shops, which is what
  // makes a shop name, owner name or phone number searchable. Typing is debounced, the local
  // predicate keeps the board responsive, and a failed search leaves the board on screen untouched.
  useEffect(() => {
    const q = query.trim();
    const firstRun = firstSearchRun.current;
    firstSearchRun.current = false;
    if (!remoteConfigured()) {
      setRemoteRows(null);
      setRemoteGaps(null);
      setRemoteTrash(null);
      return;
    }
    if (firstRun && !q) return;
    let cancelled = false;
    const timer = window.setTimeout(
      () => {
        const request =
          tab === "TRASH"
            ? listDeletedPortalCredentials(q).then((next) => {
                if (cancelled) return;
                setRemoteTrash(next);
              })
            : listSellerCredentials(q).then((next) => {
                if (cancelled) return;
                setRemoteRows(next.users);
                setRemoteGaps(next.sellers);
              });
        void request.catch(() => {
          /* keep the board that is already on screen */
        });
      },
      q ? 220 : 0,
    );
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query, tab, searchTick]);

  const boardLive = remoteRows ?? creds;
  const boardGaps = remoteGaps ?? gaps;
  const boardTrash = remoteTrash ?? trashed;

  // Deep link from the district-admins "Issue login" action: pre-fill that admin's email + district.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const email = params.get("email");
    const role = params.get("role");
    const district = params.get("district");
    if (!email || role !== "DISTRICT_ADMIN") return;
    setCreateForAdmin({ email, districtCode: district ?? "" });
    setTab("ADMINS");
    setCreateOpen(true);
    window.history.replaceState(null, "", window.location.pathname);
  }, []);

  // Scope joins: a seller login carries a sellerId (state/district live on the seller account); a
  // district-admin login carries a districtCode whose parent state comes from the district master.
  const districtState = useMemo(
    () => new Map(districts.map((d) => [d.districtCode, d.stateCode] as const)),
    [districts],
  );
  const gapState = useMemo(
    () => new Map(boardGaps.map((g) => [g.sellerId, g.stateCode] as const)),
    [boardGaps],
  );
  const gapDistrict = useMemo(
    () => new Map(boardGaps.map((g) => [g.sellerId, g.districtCode] as const)),
    [boardGaps],
  );
  const stateOf = useCallback(
    (c: PortalCredential): string | undefined => {
      if (c.stateCode) return c.stateCode;
      if (c.districtCode) return districtState.get(c.districtCode) ?? undefined;
      return c.sellerId ? gapState.get(c.sellerId) ?? undefined : undefined;
    },
    [districtState, gapState],
  );
  const districtOf = useCallback(
    (c: PortalCredential): string | undefined =>
      c.districtCode ?? (c.sellerId ? gapDistrict.get(c.sellerId) ?? undefined : undefined),
    [gapDistrict],
  );

  // Four-field search: shop, owner, phone (digits only, so +91 and spaces do not matter), email.
  const matches = useCallback(
    (text: (string | undefined)[], phone: string | undefined, q: string, digits: string) =>
      text.some((v) => (v ?? "").toLowerCase().includes(q)) ||
      (digits.length > 0 && (phone ?? "").replace(/\D/g, "").includes(digits)),
    [],
  );

  const rows = useMemo<Row[]>(() => {
    const q = query.trim().toLowerCase();
    const digits = q.replace(/\D/g, "");
    if (tab === "TRASH") {
      return boardTrash
        .filter(
          (c) =>
            stateFilter === "ALL" ||
            stateOf(c) === stateFilter ||
            (districtFilter !== "ALL" && districtOf(c) === districtFilter),
        )
        .filter((c) =>
          q
            ? matches(
                [c.name, c.email, c.shopName, c.ownerName, roleLabel(c.role)],
                c.contactPhone,
                q,
                digits,
              )
            : true,
        )
        .map((c) => ({ kind: "login" as const, key: c.id, credential: c }));
    }

    const logins = boardLive
      .filter((c) => (tab === "SELLERS" ? c.role === "SELLER" : c.role !== "SELLER"))
      .filter(
        (c) =>
          stateFilter === "ALL" ||
          stateOf(c) === stateFilter ||
          (districtFilter !== "ALL" && districtOf(c) === districtFilter),
      )
      .filter((c) =>
        q
          ? matches(
              [
                c.name,
                c.email,
                c.shopName,
                c.storeNames,
                c.ownerName,
                roleLabel(c.role),
                credentialScope(c),
              ],
              c.contactPhone,
              q,
              digits,
            )
          : true,
      )
      .map((c) => ({ kind: "login" as const, key: c.id, credential: c }));

    if (tab !== "SELLERS") return logins;

    const missing = boardGaps
      .filter(
        (g) =>
          stateFilter === "ALL" ||
          g.stateCode === stateFilter ||
          (districtFilter !== "ALL" && g.districtCode === districtFilter),
      )
      .filter((g) =>
        q ? matches([g.shopName, g.ownerName, g.contactEmail], g.contactPhone, q, digits) : true,
      )
      .map((g) => ({ kind: "gap" as const, key: `gap:${g.sellerId}`, gap: g }));

    // A seller who needs a login is the work on this board, so it sorts above the issued logins; an
    // approved seller with a skipped provisioning comes before one still awaiting approval.
    const rank = (row: Row) => {
      if (row.kind !== "gap") return 3;
      return row.gap.credentialState === "PROVISION_SKIPPED" ? 0 : 1;
    };
    return [...missing, ...logins].sort((a, b) => rank(a) - rank(b));
  }, [
    boardGaps,
    boardLive,
    boardTrash,
    districtFilter,
    districtOf,
    matches,
    query,
    stateFilter,
    stateOf,
    tab,
  ]);

  const counts = useMemo(() => {
    const sellerLogins = creds.filter((c) => c.role === "SELLER").length;
    return {
      SELLERS: sellerLogins + gaps.length,
      ADMINS: creds.length - sellerLogins,
      TRASH: trashed.length,
    };
  }, [creds, gaps, trashed]);

  const filtersActive = stateFilter !== "ALL" || districtFilter !== "ALL";

  function openCreate(forSellerId?: string) {
    setCreateForSeller(forSellerId);
    setCreateForAdmin(undefined);
    setCreateOpen(true);
  }

  async function toggleActive(c: PortalCredential) {
    try {
      await setPortalCredentialActive(c.id, !c.active);
      setCreds((prev) => prev.map((x) => (x.id === c.id ? { ...x, active: !c.active } : x)));
      refreshSearch();
      toast.success(c.active ? "Credential deactivated" : "Credential reactivated");
    } catch (err) {
      toast.error("Could not update the credential", {
        description: err instanceof Error ? err.message : undefined,
      });
    }
  }

  /** Reset a password and hand the new one over at once: it is the only copy in the clear. */
  async function submitReset() {
    if (!resetting) return;
    setBusy(true);
    try {
      const { mustChange } = await resetPortalCredentialPassword(resetting.id, newPassword, {
        forceChange: resetForceChange,
      });
      const target = resetting;
      setCreds((prev) => prev.map((x) => (x.id === target.id ? { ...x, mustChange } : x)));
      refreshSearch();
      setResetting(null);
      setNewPassword("");
      setReady({
        email: target.email,
        password: newPassword,
        role: target.role,
        shopName: target.shopName,
        phone: target.contactPhone,
        mustChange,
      });
    } catch (err) {
      toast.error("Could not reset the password", {
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setBusy(false);
    }
  }

  /** Show the credential's current password; the gateway seals a copy on every set and reset. */
  async function openView(c: PortalCredential) {
    setViewing(c);
    setViewPassword(null);
    setViewError(null);
    setViewLoading(true);
    setViewRevealed(false);
    try {
      setViewPassword(await revealPortalCredentialPassword(c.id));
    } catch (err) {
      setViewError(
        err instanceof ApiError && err.code === "password_unavailable"
          ? "This password predates the encrypted archive, so it cannot be shown. Reset it to issue one you can view."
          : err instanceof Error
            ? err.message
            : "Could not read the password.",
      );
    } finally {
      setViewLoading(false);
    }
  }

  async function copyViewPassword() {
    if (!viewPassword) return;
    try {
      await navigator.clipboard.writeText(viewPassword);
      toast.success("Password copied");
    } catch {
      toast.error("Could not copy — select the password and copy it manually.");
    }
  }

  async function submitDelete() {
    if (!deleting) return;
    setBusy(true);
    try {
      const { purgeAt } = await deletePortalCredential(deleting.id, deleteReason.trim());
      setCreds((prev) => prev.filter((x) => x.id !== deleting.id));
      refreshSearch();
      setTrashed((prev) => [
        {
          ...deleting,
          active: false,
          deletedAt: new Date().toISOString(),
          ...(purgeAt ? { purgeAt } : {}),
          ...(deleteReason.trim() ? { deleteReason: deleteReason.trim() } : {}),
        },
        ...prev,
      ]);
      setDeleting(null);
      setDeleteReason("");
      toast.success("Credential deleted", {
        description: purgeAt
          ? `Restorable until ${formatDateTime(purgeAt)}, then removed permanently.`
          : "Restorable for 7 days, then removed permanently.",
      });
    } catch (err) {
      toast.error("Could not delete the credential", {
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setBusy(false);
    }
  }

  async function submitRestore(c: PortalCredential) {
    try {
      await restorePortalCredential(c.id);
      setTrashed((prev) => prev.filter((x) => x.id !== c.id));
      const { deletedAt: _deletedAt, purgeAt: _purgeAt, deleteReason: _deleteReason, ...live } = c;
      setCreds((prev) => [{ ...live, active: false }, ...prev]);
      refreshSearch();
      toast.success("Credential restored", {
        description: "It is deactivated — reactivate it when the holder should sign in again.",
      });
    } catch (err) {
      if (err instanceof ApiError && err.code === "trash_expired") {
        setTrashed((prev) => prev.filter((x) => x.id !== c.id));
      }
      toast.error("Could not restore the credential", {
        description: err instanceof Error ? err.message : undefined,
      });
    }
  }

  function showIssued(gap: SellerCredentialGap, credential: SellerLoginCredential) {
    setReady({
      email: credential.email ?? gap.contactEmail ?? "",
      password: credential.temporaryPassword ?? undefined,
      role: "SELLER",
      shopName: gap.shopName ?? gap.ownerName,
      phone: gap.contactPhone,
      mustChange: credential.created,
    });
    toast.success("Seller approved — share the login once.");
  }

  /**
   * Approve an applicant and issue their login in one step (0209). The approval's own provisioning
   * can still be refused — the contact email already belongs to another portal login, say — so a
   * refusal opens the retry sheet with that exact reason and an editable email.
   */
  async function approveAndProvision(gap: SellerCredentialGap) {
    setBusy(true);
    try {
      const credential = await setSellerStatus(
        gap.sellerId,
        "ACTIVE",
        "Super admin override: approved to issue a login",
      );
      await load();
      refreshSearch();
      if (credential && !credential.skipped && credential.email) {
        showIssued(gap, credential);
        return;
      }
      setProvisioning({
        sellerId: gap.sellerId,
        shopName: gap.shopName,
        contactEmail: gap.contactEmail,
        phone: gap.contactPhone,
        loginBlockReason: credential?.reason ?? gap.loginBlockReason,
      });
      toast.warning("Seller approved, but no login was created", {
        description: credential?.reason ?? "Issue one with an alternate login email.",
      });
    } catch (err) {
      toast.error("Could not approve the seller", {
        description:
          err instanceof ApiError ? err.message : err instanceof Error ? err.message : undefined,
      });
    } finally {
      setBusy(false);
    }
  }

  function rowScope(row: Row): string {
    return row.kind === "login"
      ? credentialScope(row.credential)
      : row.gap.districtCode ?? row.gap.stateCode ?? "—";
  }

  return (
    <div className="space-y-4">
      <PageHeader
        title="Portal credentials"
        actions={
          <div className="flex items-center gap-2">
            <span className="num text-[12px] text-muted-foreground">
              {counts.SELLERS + counts.ADMINS}
            </span>
            <Button size="sm" className="gap-2" onClick={() => openCreate()}>
              <Plus className="size-4" /> Create credential
            </Button>
          </div>
        }
      />

      <SectionCard bodyClassName="p-0">
        <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2.5">
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search shop, owner, phone, or email…"
            className="h-8 min-w-0 flex-1 text-[12px] sm:max-w-xs"
            aria-label="Search shop, owner, phone or email"
          />
          <div className="flex items-center gap-1.5">
            {TABS.map((option) => (
              <FilterChip
                key={option.value}
                label={`${option.label}${counts[option.value] ? ` · ${counts[option.value]}` : ""}`}
                active={tab === option.value}
                onClick={() => setTab(option.value)}
              />
            ))}
          </div>
          <Popover open={filtersOpen} onOpenChange={setFiltersOpen}>
            <PopoverTrigger asChild>
              <Button
                size="sm"
                variant="outline"
                className="ml-auto h-8 gap-1.5"
                aria-expanded={filtersOpen}
              >
                Filter
                {filtersActive ? (
                  <span aria-hidden className="size-1.5 rounded-full bg-primary" />
                ) : null}
                <ChevronDown className="size-3.5 opacity-60" />
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-64 space-y-3">
              <div className="space-y-1.5">
                <Label className="text-[12px]">State</Label>
                <Select value={stateFilter} onValueChange={setStateFilter}>
                  <SelectTrigger className="h-8 text-[12px]">
                    <SelectValue placeholder="All states" />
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
              </div>
              <div className="space-y-1.5">
                <Label className="text-[12px]">District</Label>
                <Select value={districtFilter} onValueChange={setDistrictFilter}>
                  <SelectTrigger className="h-8 text-[12px]">
                    <SelectValue placeholder="All districts" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="ALL">All districts</SelectItem>
                    {districts
                      .filter((d) => stateFilter === "ALL" || d.stateCode === stateFilter)
                      .map((d) => (
                        <SelectItem key={d.districtCode} value={d.districtCode}>
                          {d.districtCode} · {d.name}
                        </SelectItem>
                      ))}
                  </SelectContent>
                </Select>
              </div>
              <Button
                size="sm"
                variant="outline"
                className="w-full"
                disabled={!filtersActive}
                onClick={() => {
                  setStateFilter("ALL");
                  setDistrictFilter("ALL");
                }}
              >
                Clear filters
              </Button>
            </PopoverContent>
          </Popover>
        </div>

        <DataShell
          loading={loading}
          error={error ?? undefined}
          isEmpty={rows.length === 0}
          empty={
            filtersActive || query.trim() ? (
              <EmptyState
                title="No matching credentials"
                description="Try a different search, state or district, or clear the filters."
              />
            ) : tab === "TRASH" ? (
              <EmptyState
                title="Nothing deleted"
                description="A deleted login sits here for 7 days so a mistake can be undone."
              />
            ) : tab === "SELLERS" ? (
              <EmptyState
                title="Every seller has a login"
                description="Approving a seller application mints their login — it appears here."
              />
            ) : (
              <EmptyState
                title="No admin logins"
                description="Create a district-admin login to give that district console access."
              />
            )
          }
        >
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Shop / Name</TableHead>
                <TableHead>Login email</TableHead>
                <TableHead>Role &amp; scope</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => {
                const login = row.kind === "login" ? row.credential : null;
                const gap = row.kind === "gap" ? row.gap : null;
                const sellerId = login?.sellerId ?? gap?.sellerId;
                const subtitle = login
                  ? [login.ownerName, login.contactPhone].filter(Boolean).join(" · ")
                  : [gap?.ownerName, gap?.contactPhone].filter(Boolean).join(" · ");
                const source = login?.source ?? gap?.source;
                return (
                  <TableRow key={row.key} className="h-12">
                    <TableCell className="text-[13px] font-medium">
                      <div className="flex items-center gap-2">
                        {sellerId ? (
                          <Link
                            href={`/admin/super/sellers/${sellerId}`}
                            className="max-w-[180px] truncate text-primary hover:underline"
                          >
                            {login?.shopName || gap?.shopName || gap?.ownerName || "—"}
                          </Link>
                        ) : (
                          <span className="block max-w-[180px] truncate">{login?.name ?? "—"}</span>
                        )}
                        {source ? (
                          <span className="rounded border border-border px-1 text-[10px] text-muted-foreground">
                            {source === "web" ? "Web" : "App"}
                          </span>
                        ) : null}
                      </div>
                      {subtitle ? (
                        <span className="num block max-w-[200px] truncate text-[11px] font-normal text-muted-foreground">
                          {subtitle}
                        </span>
                      ) : null}
                    </TableCell>
                    <TableCell className="num max-w-[200px] truncate text-[12px]">
                      {login?.email ?? gap?.contactEmail ?? "No contact email"}
                    </TableCell>
                    <TableCell className="text-[12px]">
                      <span className="block">{roleLabel(login?.role ?? "SELLER")}</span>
                      <span className="num block text-[11px] text-muted-foreground">
                        {rowScope(row)}
                      </span>
                    </TableCell>
                    <TableCell className="space-y-1">
                      {login ? (
                        <>
                          <StatusPill status={login.active ? "ACTIVE" : "DEACTIVATED"} />
                          {login.mustChange ? <StatusPill status="TEMP_PASSWORD" /> : null}
                          {login.inviteStatus === "pending" ? (
                            <span className="num block text-[11px] text-muted-foreground">
                              invite pending
                            </span>
                          ) : null}
                          {tab === "TRASH" ? (
                            <span className="num block text-[11px] text-muted-foreground">
                              {login.purgeAt ? `purge ${formatDateTime(login.purgeAt)}` : "purge 7 days"}
                            </span>
                          ) : null}
                        </>
                      ) : (
                        <>
                          <StatusPill
                            status={
                              gap?.credentialState === "AWAITING_APPROVAL"
                                ? "AWAITING_APPROVAL"
                                : "NO_LOGIN_YET"
                            }
                          />
                          {gap?.loginBlockReason ? (
                            <span
                              className="block max-w-[220px] truncate text-[11px] text-muted-foreground"
                              title={gap.loginBlockReason}
                            >
                              {gap.loginBlockReason}
                            </span>
                          ) : null}
                        </>
                      )}
                    </TableCell>
                    <TableCell className="text-right">
                      {login ? (
                        tab === "TRASH" ? (
                          <Button
                            size="sm"
                            variant="outline"
                            className="gap-1.5"
                            onClick={() => void submitRestore(login)}
                          >
                            <RotateCcw className="size-3.5" /> Restore
                          </Button>
                        ) : (
                          <div className="flex items-center justify-end gap-1.5">
                            <Button
                              size="sm"
                              variant="outline"
                              className="gap-1.5"
                              onClick={() => void openView(login)}
                            >
                              <Eye className="size-3.5" /> View
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              className="gap-1.5"
                              onClick={() => {
                                setResetting(login);
                                setNewPassword(generatePassword());
                                setResetForceChange(login.role !== "SUPER_ADMIN");
                              }}
                            >
                              <KeyRound className="size-3.5" /> Reset
                            </Button>
                            <DropdownMenu>
                              <DropdownMenuTrigger asChild>
                                <Button size="sm" variant="outline" aria-label="More actions">
                                  •••
                                </Button>
                              </DropdownMenuTrigger>
                              <DropdownMenuContent align="end">
                                <DropdownMenuItem onClick={() => void toggleActive(login)}>
                                  {login.active ? "Deactivate" : "Activate"}
                                </DropdownMenuItem>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem
                                  className="text-destructive"
                                  onClick={() => {
                                    setDeleting(login);
                                    setDeleteReason("");
                                  }}
                                >
                                  <Trash2 className="size-3.5" /> Delete
                                </DropdownMenuItem>
                              </DropdownMenuContent>
                            </DropdownMenu>
                          </div>
                        )
                      ) : gap ? (
                        gap.credentialState === "AWAITING_APPROVAL" ? (
                          <Button
                            size="sm"
                            disabled={busy}
                            onClick={() => void approveAndProvision(gap)}
                          >
                            {busy ? "Approving…" : "Approve & create login"}
                          </Button>
                        ) : (
                          <Button
                            size="sm"
                            variant="outline"
                            className="gap-1.5"
                            onClick={() => openCreate(gap.sellerId)}
                          >
                            <KeyRound className="size-3.5" /> Create login
                          </Button>
                        )
                      ) : null}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </DataShell>
      </SectionCard>

      <PortalCredentialCreateSheet
        open={createOpen}
        onOpenChange={(next) => {
          setCreateOpen(next);
          if (!next) {
            setCreateForSeller(undefined);
            setCreateForAdmin(undefined);
          }
        }}
        gaps={boardGaps}
        preselectSellerId={createForSeller}
        preselectAdmin={createForAdmin}
        onReady={setReady}
        onBoardChanged={() => {
          void load();
          refreshSearch();
        }}
      />

      <CredentialReadyDialog credential={ready} onClose={() => setReady(null)} />

      <AlertDialog open={Boolean(resetting)} onOpenChange={(next) => !next && setResetting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Reset password for {resetting?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              Their current password and every active session stop working immediately.
              {resetting?.role === "SUPER_ADMIN"
                ? " The new password is active right away — a super admin is never asked to change it."
                : resetForceChange
                  ? " They must change the temporary password on next sign-in."
                  : " The new password is active right away — no forced change."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="space-y-1.5 py-2">
            <Label htmlFor="reset-password">
              {resetting?.role === "SUPER_ADMIN" ? "New password" : "Temporary password"}
            </Label>
            <div className="flex gap-2">
              <Input
                id="reset-password"
                className="num"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setNewPassword(generatePassword())}
              >
                Regenerate
              </Button>
            </div>
          </div>
          {resetting?.role === "SUPER_ADMIN" ? null : (
            <label className="flex items-start gap-2.5 pb-2 text-[13px]">
              <input
                type="checkbox"
                className="mt-1 size-3.5 accent-primary"
                checked={resetForceChange}
                onChange={(e) => setResetForceChange(e.target.checked)}
              />
              <span>
                Require a password change on first sign-in
                <span className="block text-[11px] text-muted-foreground">
                  Uncheck to activate this password immediately.
                </span>
              </span>
            </label>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={newPassword.length < MIN_PASSWORD || busy}
              onClick={() => void submitReset()}
            >
              {busy ? "Resetting…" : "Reset password"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={Boolean(deleting)} onOpenChange={(next) => !next && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {deleting?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              Their login stops working immediately and every session is revoked. The credential moves
              to Trash and can be restored for 7 days — after that it is removed for good.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="space-y-1.5 py-2">
            <Label htmlFor="delete-reason">Reason (optional)</Label>
            <Input
              id="delete-reason"
              value={deleteReason}
              onChange={(e) => setDeleteReason(e.target.value)}
              placeholder="e.g. duplicate login created by mistake"
            />
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction disabled={busy} onClick={() => void submitDelete()}>
              {busy ? "Deleting…" : "Delete credential"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {viewing ? (
        <ViewPasswordDialog
          credential={viewing}
          loading={viewLoading}
          error={viewError}
          password={viewPassword}
          revealed={viewRevealed}
          onToggleReveal={() => setViewRevealed((v) => !v)}
          onCopy={() => void copyViewPassword()}
          onClose={() => setViewing(null)}
          onReset={() => {
            const target = viewing;
            setViewing(null);
            if (!target) return;
            setResetting(target);
            setNewPassword(generatePassword());
            setResetForceChange(target.role !== "SUPER_ADMIN");
          }}
        />
      ) : null}

      <SellerLoginProvisionSheet
        seller={provisioning}
        open={Boolean(provisioning)}
        onOpenChange={(next) => !next && setProvisioning(null)}
        onProvisioned={() => {
          void load();
          refreshSearch();
        }}
      />
    </div>
  );
}

/** The reveal dialog: the stored password stays masked until Show, and copies on request. */
function ViewPasswordDialog({
  credential,
  loading,
  error,
  password,
  revealed,
  onToggleReveal,
  onCopy,
  onClose,
  onReset,
}: {
  credential: PortalCredential;
  loading: boolean;
  error: string | null;
  password: string | null;
  revealed: boolean;
  onToggleReveal: () => void;
  onCopy: () => void;
  onClose: () => void;
  onReset: () => void;
}) {
  return (
    <AlertDialog open onOpenChange={(next) => !next && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Password for {credential.name}</AlertDialogTitle>
          <AlertDialogDescription>
            {credential.email} · {roleLabel(credential.role)}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <div className="space-y-3 py-1">
          {loading ? (
            <div className="space-y-2" aria-busy="true" aria-live="polite">
              <span className="sr-only">Reading the password…</span>
              <Skeleton className="h-11 w-full" />
              <Skeleton className="h-3 w-2/3" />
            </div>
          ) : error ? (
            <div className="space-y-3">
              <p className="rounded-md border border-border bg-muted/50 p-3 text-[13px] text-muted-foreground">
                {error}
              </p>
              <Button variant="outline" className="gap-1.5" onClick={onReset}>
                <KeyRound className="size-4" /> Reset to issue a viewable password
              </Button>
            </div>
          ) : (
            <>
              <div className="flex items-center gap-2 rounded-md border border-border bg-muted/40 p-2">
                <span className="num min-w-0 flex-1 break-all px-1 text-[13px] leading-6">
                  {revealed ? password : "•".repeat(12)}
                </span>
                <Button variant="ghost" size="sm" aria-pressed={revealed} onClick={onToggleReveal}>
                  {revealed ? "Hide" : "Show"}
                </Button>
                <Button variant="ghost" size="sm" className="gap-1.5" onClick={onCopy}>
                  <Copy className="size-4" /> Copy
                </Button>
              </div>
              <p className="text-[11px] text-muted-foreground">
                Stored encrypted. Every password set, changed or reset in the portal is archived for
                this view.
              </p>
            </>
          )}
        </div>
        <AlertDialogFooter>
          <AlertDialogCancel>Close</AlertDialogCancel>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export default CredentialsPage;
