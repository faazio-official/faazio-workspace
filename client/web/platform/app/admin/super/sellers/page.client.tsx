"use client";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { AlertTriangle, KeyRound, RefreshCw } from "lucide-react";
import { PageHeader } from "@/components/patterns/PageHeader";
import { SuperHubTabs } from "@/components/admin/SuperHubTabs";
import { SectionCard } from "@/components/patterns/SectionCard";
import { ComponentHelp } from "@/components/patterns/ComponentHelp";
import { DataShell, EmptyState } from "@/components/patterns/DataState";
import { FilterChip } from "@/components/patterns/FilterChip";
import { KpiStrip } from "@/components/patterns/KpiCard";
import { SectorPill, StatusPill } from "@/components/patterns/Pills";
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
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { SellerCredentialCard } from "@/components/patterns/SellerCredentialCard";
import { SellerDeletionCard } from "@/components/sellers/SellerDeletionCard";
import { SellerSourceBadge } from "@/components/sellers/SellerSourceBadge";
import {
  SellerLoginCollisionDialog,
  type LoginCollisionMode,
} from "@/components/sellers/SellerLoginCollisionDialog";
import {
  SellerLoginProvisionSheet,
  type SellerLoginProvisionTarget,
} from "@/components/sellers/SellerLoginProvisionSheet";
import { Switch } from "@/components/ui/switch";
import { formatDate, formatNumber } from "@/lib/format";
import { ApiError } from "@/lib/api/http";
import {
  cancelSellerDeletion,
  loginEmailCollision,
  provisionSellerLogin,
  setSellerStatus,
  updateStoreCustomerVisibility,
} from "@/lib/api";
import type { LoginEmailCollision } from "@/lib/api";
import { usePortalLoading, useSellersBoard } from "@/lib/api/hooks";
import type { SellerLoginCredential, SellerRecord, SellerStatus } from "@/data/types";


const STATUSES: (SellerStatus | "ALL")[] = [
  "ALL",
  "PENDING_REVIEW",
  "ACTIVE",
  "SUSPENDED",
  "REJECTED",
  "PENDING_DELETION",
];

/** How long the search box settles before the board reads the gateway (0233). */
const SEARCH_DEBOUNCE_MS = 300;

/** The trailing ten digits of a phone number: one owner number may own many accounts (0233). */
function ownerKey(phone: string | undefined): string {
  return (phone ?? "").replace(/\D/g, "").slice(-10);
}

/**
 * Client-side fallback match used only when the server read failed: it narrows the rows already
 * loaded instead of present them as the whole answer. The live search runs on the gateway.
 */
function matchesNeedle(seller: SellerRecord, needle: string, digits: string): boolean {
  if (!needle) return true;
  if (seller.shopName.toLowerCase().includes(needle)) return true;
  if (seller.contactEmail?.toLowerCase().includes(needle)) return true;
  if (seller.contactPhone?.toLowerCase().includes(needle)) return true;
  if (seller.shopPhone?.toLowerCase().includes(needle)) return true;
  if (digits.length >= 3) {
    if ((seller.contactPhone ?? "").replace(/\D/g, "").includes(digits)) return true;
    if ((seller.shopPhone ?? "").replace(/\D/g, "").includes(digits)) return true;
  }
  return seller.districtCode?.toLowerCase() === needle || seller.stateCode.toLowerCase() === needle;
}

function SuperSellers() {
  const loading = usePortalLoading();
  const [status, setStatus] = useState<SellerStatus | "ALL">("ALL");
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [visibilityBusy, setVisibilityBusy] = useState<string | null>(null);
  // A seller whose removal is being started from the list: the sheet reuses the detail page's
  // preview-backed confirmation.
  const [removing, setRemoving] = useState<SellerRecord | null>(null);
  const [cancelBusy, setCancelBusy] = useState<string | null>(null);
  // The one-time login minted by an activation. It exists only in this response, so it is held here
  // until the admin dismisses the sheet — closing it really does end the chance to share it.
  const [issued, setIssued] = useState<{
    sellerId: string;
    shopName: string;
    phone?: string | undefined;
    credential: SellerLoginCredential;
  } | null>(null);
  // An ACTIVE seller whose login provisioning was skipped (0209) has nothing to sign in with: the row
  // says so and the retry sheet issues one (optionally on an alternate email).
  const [retrying, setRetrying] = useState<SellerLoginProvisionTarget | null>(null);
  // An approval whose login went to an address another seller already owns: one confirmed override
  // repoints that login here, so the collision is fixed from the board instead of through a second
  // refusal round in the sheet.
  const [reassigning, setReassigning] = useState<SellerRecord | null>(null);
  // The login-email collision itself (0209): the gateway refuses the approval and names the account
  // that holds the address, so the admin merges into it, activates on another address, or transfers
  // that login — instead of approving a seller nothing can sign in as.
  const [collision, setCollision] = useState<{
    seller: SellerRecord;
    collision: LoginEmailCollision;
    mode: LoginCollisionMode;
  } | null>(null);
  // 0233: the search runs on the gateway (owner name, shop name, contact email, owner phone, shop
  // phone, district, state) across every seller, and the board reads it in batches. The term settles
  // for a moment so typing does not fire one read per keystroke.
  const [serverQuery, setServerQuery] = useState("");
  useEffect(() => {
    const timer = window.setTimeout(() => setServerQuery(query.trim()), SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [query]);
  // The batches are a live server read: fetched on mount, whenever the search or status changes,
  // when the tab regains focus, and on Refresh — and a failed read says so with a retry instead of
  // presenting stale rows as current.
  const {
    rows: loadedRows,
    loading: boardLoading,
    loadingMore,
    error: boardError,
    total,
    hasMore,
    refresh: refreshSellers,
    loadMore,
  } = useSellersBoard({ q: serverQuery, status });
  const needle = query.trim().toLowerCase();
  // Phone numbers reach the admin in every shape (+91 98765 43210, 098765-43210, bare digits), so a
  // digit-only comparison runs alongside the literal one.
  const needleDigits = needle.replace(/\D/g, "");
  // The server already applied the search for the live rows. Only when that read failed does the
  // board fall back to matching the rows it happens to hold, and the banner says so.
  const rows = boardError
    ? loadedRows.filter((s) => matchesNeedle(s, needle, needleDigits))
    : loadedRows;
  // One owner number may own many accounts (0233): count them across the loaded rows so a shared
  // owner number is visible at a glance on the board.
  const ownerAccountCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const seller of rows) {
      const key = ownerKey(seller.contactPhone);
      if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return counts;
  }, [rows]);

  const activate = async (seller: SellerRecord) => {
    setBusy(seller.sellerId);
    try {
      const credential = await setSellerStatus(
        seller.sellerId,
        "ACTIVE",
        "Super admin override: activated",
      );
      if (credential) {
        setIssued({
          sellerId: seller.sellerId,
          shopName: seller.shopName,
          phone: seller.contactPhone,
          credential,
        });
      } else if (credential === null) {
        toast.success("Seller activated");
      }
    } catch (err) {
      const clash = loginEmailCollision(err);
      if (clash) {
        // The refusal is the fix's starting point, not an error to swallow: the dialog names the
        // account that already signs in with this address.
        setCollision({ seller, collision: clash, mode: "approve" });
        return;
      }
      toast.error("Could not activate the seller", {
        description: err instanceof ApiError ? err.message : err instanceof Error ? err.message : undefined,
      });
    } finally {
      setBusy(null);
    }
  };

  // The recovery for a row already ACTIVE with a skipped login (0209): re-running the activation
  // re-checks the address, so a freed one provisions a login and a colliding one opens the same
  // dialog instead of a second stranded attempt.
  const resolveLogin = async (seller: SellerRecord) => {
    setBusy(seller.sellerId);
    try {
      const credential = await setSellerStatus(
        seller.sellerId,
        "ACTIVE",
        "Super admin override: resolve the skipped login",
      );
      if (credential?.email) {
        setIssued({
          sellerId: seller.sellerId,
          shopName: seller.shopName,
          phone: seller.contactPhone,
          credential,
        });
      } else {
        toast.success("Login resolved");
      }
      refreshSellers();
    } catch (err) {
      const clash = loginEmailCollision(err);
      if (clash) {
        setCollision({ seller, collision: clash, mode: "recover" });
        return;
      }
      toast.error("Could not resolve the login", {
        description: err instanceof ApiError ? err.message : err instanceof Error ? err.message : undefined,
      });
    } finally {
      setBusy(null);
    }
  };

  const suspend = async (seller: SellerRecord) => {
    setBusy(seller.sellerId);
    try {
      await setSellerStatus(seller.sellerId, "SUSPENDED", "Super admin override: suspended");
      toast.success("Seller suspended");
    } catch (err) {
      toast.error("Could not suspend the seller", {
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setBusy(null);
    }
  };

  const setVisibility = async (seller: SellerRecord, visible: boolean) => {
    if (!seller.storeId) return;
    setVisibilityBusy(seller.sellerId);
    try {
      // The seller name and registered address are one customer-facing identity: both follow the
      // same switch so the app never shows a half-hidden shop.
      await updateStoreCustomerVisibility(seller.storeId, visible, visible);
      toast.success(
        visible
          ? `${seller.shopName} is visible in the customer app`
          : `${seller.shopName} now shows as “Faazio store” with no address`,
      );
    } catch (err) {
      toast.error("Could not update customer visibility", {
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setVisibilityBusy(null);
    }
  };

  const cancelRemoval = async (seller: SellerRecord) => {
    setCancelBusy(seller.sellerId);
    try {
      await cancelSellerDeletion(seller.sellerId);
      toast.success(`${seller.shopName} restored — removal cancelled`);
    } catch (err) {
      toast.error("Could not cancel the removal", {
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setCancelBusy(null);
    }
  };

  // The override the board now offers directly: the login this address already holds is repointed at
  // this seller and reset, so the approved shop stops being unreachable (`forceOverride`, 0209).
  const reassignLogin = async (seller: SellerRecord) => {
    setBusy(seller.sellerId);
    try {
      const { credential } = await provisionSellerLogin(
        seller.sellerId,
        seller.contactEmail ?? "",
        true,
      );
      if (credential?.email) {
        setIssued({
          sellerId: seller.sellerId,
          shopName: seller.shopName,
          phone: seller.contactPhone,
          credential,
        });
        toast.success("Login reassigned — share the temporary password once.");
      } else {
        toast.success("Login reassigned");
      }
      refreshSellers();
    } catch (err) {
      toast.error("Could not reassign the login", {
        description:
          err instanceof ApiError ? err.message : err instanceof Error ? err.message : undefined,
      });
    } finally {
      setBusy(null);
      setReassigning(null);
    }
  };

  return (
    <div className="space-y-4">
      <SuperHubTabs hub="sellers" />

      <PageHeader
        title="All Sellers"
        description="Override any district admin decision."
        actions={
          <Button asChild size="sm" variant="outline">
            <Link href="/admin/super/contract-tiers">Contract tiers</Link>
          </Button>
        }
      />

      <KpiStrip
        items={[
          {
            label: "Sellers in view",
            value: boardLoading ? "…" : formatNumber(rows.length),
            info: "Sellers currently loaded on this board (not a lifetime total).",
          },
          {
            label: "Pending review",
            value: boardLoading
              ? "…"
              : formatNumber(rows.filter((s) => s.status === "PENDING_REVIEW").length),
            info: "Applications waiting for a district admin decision.",
          },
          {
            label: "Active",
            value: boardLoading
              ? "…"
              : formatNumber(rows.filter((s) => s.status === "ACTIVE").length),
            info: "Approved sellers allowed to trade.",
          },
          {
            label: "Suspended",
            value: boardLoading
              ? "…"
              : formatNumber(rows.filter((s) => s.status === "SUSPENDED").length),
            info: "Sellers temporarily blocked from trading.",
          },
          {
            label: "Pending deletion",
            value: boardLoading
              ? "…"
              : formatNumber(rows.filter((s) => s.status === "PENDING_DELETION").length),
            info: "Removal scheduled after active orders finish.",
          },
          {
            label: "No portal login",
            value: boardLoading
              ? "…"
              : formatNumber(
                  rows.filter(
                    (s) =>
                      s.status === "ACTIVE" &&
                      (s.loginState === "SKIPPED" || s.loginState === "FAILED"),
                  ).length,
                ),
            info: "Active sellers whose portal login was skipped or failed — resolve from the row.",
          },
        ]}
      />

      <SectionCard bodyClassName="p-0">
        <div className="flex flex-wrap items-center gap-2 border-b border-border p-3">
          <div className="flex items-center gap-1.5">
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search owner or shop phone, name, email, district or state"
              type="search"
              aria-label="Search sellers by owner phone, shop phone, name, email, district or state"
              className="h-[36px] w-80"
            />
            <ComponentHelp id="seller-search" label="About searching sellers" />
          </div>
          {STATUSES.map((option) => (
            <FilterChip
              key={option}
              label={option === "ALL" ? "All" : option.replace("_", " ")}
              active={status === option}
              onClick={() => setStatus(option)}
            />
          ))}
          <ComponentHelp id="status-filter" label="About the status filter" />
          <Button
            variant="outline"
            size="sm"
            className="ml-auto"
            disabled={boardLoading}
            onClick={refreshSellers}
          >
            <RefreshCw aria-hidden className={boardLoading ? "size-3.5 animate-spin" : "size-3.5"} />
            {boardLoading ? "Refreshing…" : "Refresh"}
          </Button>
        </div>
        {boardError ? (
          <div
            role="alert"
            className="flex flex-wrap items-center gap-2 border-b border-destructive/40 bg-destructive/10 px-3 py-2 text-[12px] text-destructive"
          >
            <AlertTriangle aria-hidden className="size-3.5 shrink-0" />
            <span className="min-w-0 flex-1">
              Could not load the seller roster — the rows below may be out of date. {boardError}
            </span>
            <Button variant="outline" size="sm" disabled={boardLoading} onClick={refreshSellers}>
              Try again
            </Button>
          </div>
        ) : null}
        <DataShell
          loading={loading}
          isEmpty={rows.length === 0}
          empty={<EmptyState title="No sellers match" description="Clear the filters to see every seller." />}
        >
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Business</TableHead>
                <TableHead>Owner phone</TableHead>
                <TableHead>Shop phone</TableHead>
                <TableHead>District</TableHead>
                <TableHead>Vendors</TableHead>
                <TableHead>Category</TableHead>
                <TableHead>Applied</TableHead>
                <TableHead className="text-right">Rating</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Customer view</TableHead>
                <TableHead className="text-right">
                  <span className="inline-flex items-center gap-1.5">
                    Override
                    <ComponentHelp id="seller-activate" label="About activating a seller" />
                    <ComponentHelp id="seller-suspend" label="About suspending a seller" />
                  </span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((seller) => (
                <TableRow key={seller.sellerId} className="h-12">
                  <TableCell className="text-[13px] font-medium">
                    <Link
                      href={`/admin/super/sellers/${seller.sellerId}`}
                      className="text-primary hover:underline"
                    >
                      {seller.shopName}
                    </Link>
                    {seller.contactEmail ? (
                      <span className="block text-[11px] font-normal text-muted-foreground">
                        {seller.contactEmail}
                      </span>
                    ) : null}
                    <span className="mt-1 block">
                      <SellerSourceBadge source={seller.source} />
                    </span>
                  </TableCell>
                  {/* 0233: an owner number may own many accounts, each with its own shop phone —
                      the two numbers are separate columns, and a shared owner number is flagged. */}
                  <TableCell className="num text-[13px]">
                    <span className="block">{seller.contactPhone || "—"}</span>
                    {(ownerAccountCounts.get(ownerKey(seller.contactPhone)) ?? 0) > 1 ? (
                      <span className="mt-1 inline-flex items-center rounded-full border border-border bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                        Same owner · {ownerAccountCounts.get(ownerKey(seller.contactPhone))} accounts
                      </span>
                    ) : null}
                  </TableCell>
                  <TableCell className="num text-[13px]">{seller.shopPhone || "—"}</TableCell>
                  <TableCell className="num text-[13px] font-medium">
                    {seller.districtCode ?? seller.stateCode}
                  </TableCell>
                  <TableCell>
                    <span className="flex flex-wrap gap-1">
                      {(seller.vendorApps ?? []).map((app) => (
                        <SectorPill key={app} sector={app} />
                      ))}
                      {!seller.vendorApps?.length ? (
                        <span className="text-[12px] text-muted-foreground">No vendor</span>
                      ) : null}
                    </span>
                  </TableCell>
                  <TableCell className="max-w-[200px]">
                    {seller.vendorCategoryName ? (
                      <span className="block">
                        <span className="block truncate text-[12px] font-medium">
                          {seller.vendorCategoryName}
                        </span>
                        <span className="block truncate text-[11px] text-muted-foreground">
                          {seller.vendorSubCategoryName || "No sub-category"}
                        </span>
                      </span>
                    ) : (
                      <span className="text-[12px] text-muted-foreground">—</span>
                    )}
                  </TableCell>
                  <TableCell className="num text-[12px]">{formatDate(seller.createdAt)}</TableCell>
                  <TableCell className="num text-right">{seller.rating.toFixed(1)}</TableCell>
                  <TableCell>
                    <StatusPill status={seller.status} />
                    {/* The shop's OWN verdict and listing switch (0201/0213). An account can be
                        ACTIVE while the shop it just registered still waits as PENDING_REVIEW —
                        that mismatch is what the seller console read as "Your shop / Not live yet"
                        while this board said ACTIVE, so both states are named here. */}
                    {seller.storeId ? (
                      <span className="mt-1 flex flex-wrap items-center gap-1">
                        <span
                          className={
                            seller.storeApprovalStatus === "ACTIVE"
                              ? "rounded-full border border-success/40 bg-success/10 px-2 py-0.5 text-[11px] font-semibold text-success"
                              : "rounded-full border border-warning/40 bg-warning/10 px-2 py-0.5 text-[11px] font-semibold text-warning"
                          }
                        >
                          Shop {seller.storeApprovalStatus || "unknown"}
                        </span>
                        <span
                          className={
                            seller.storeIsLive
                              ? "rounded-full border border-border px-2 py-0.5 text-[11px] font-semibold text-foreground"
                              : "rounded-full border border-border px-2 py-0.5 text-[11px] font-semibold text-muted-foreground"
                          }
                        >
                          {seller.storeIsLive ? "Online" : "Offline"}
                        </span>
                      </span>
                    ) : null}
                    {seller.status === "PENDING_DELETION" ? (
                      <span className="mt-1 block text-[11px] font-medium text-destructive">
                        Scheduled for deletion ({seller.activeOrderCount ?? 0} active order
                        {(seller.activeOrderCount ?? 0) === 1 ? "" : "s"} left)
                      </span>
                    ) : null}
                    {/* Approved with no login (0209): the activation's provisioning was skipped, so
                        the seller has nothing to sign in with until it is repointed or retried. */}
                    {seller.status === "ACTIVE" &&
                    (seller.loginState === "SKIPPED" || seller.loginState === "FAILED") ? (
                      <span className="mt-1 block">
                        <span className="inline-flex items-center gap-1 rounded-full border border-warning/40 bg-warning/10 px-2 py-0.5 text-[11px] font-semibold text-warning">
                          <AlertTriangle aria-hidden className="size-3 shrink-0" />
                          No portal login
                        </span>
                        {seller.loginBlockReason ? (
                          <span className="mt-1 block text-[11px] font-medium text-warning">
                            {seller.loginBlockReason}
                          </span>
                        ) : null}
                        {/* The one-click recovery (0209): re-checks the address, so a freed one
                            mints the login and a colliding one opens the merge/transfer dialog. */}
                        <Button
                          size="sm"
                          variant="outline"
                          className="mt-1.5 h-[36px] gap-1.5"
                          disabled={busy === seller.sellerId}
                          onClick={() => void resolveLogin(seller)}
                        >
                          <KeyRound aria-hidden className="size-3.5" />
                          {busy === seller.sellerId ? "Resolving…" : "Resolve Login"}
                        </Button>
                      </span>
                    ) : null}
                  </TableCell>
                  <TableCell className="text-right">
                    {seller.status === "ACTIVE" && seller.storeId ? (
                      <Switch
                        checked={seller.showSellerName !== false && seller.showAddress !== false}
                        disabled={visibilityBusy === seller.sellerId}
                        aria-label={`Show ${seller.shopName} name and address to customers`}
                        onCheckedChange={(checked) => void setVisibility(seller, checked)}
                      />
                    ) : (
                      <span className="text-[12px] text-muted-foreground">—</span>
                    )}
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="flex flex-wrap justify-end gap-2">
                      <Link
                        href={`/admin/super/sellers/${seller.sellerId}`}
                        className="focus-ringed inline-flex h-[36px] items-center rounded-md border border-border bg-card px-2.5 text-[12px] font-medium text-foreground hover:border-primary/40"
                      >
                        View
                      </Link>
                      <Button
                        size="sm"
                        disabled={
                          seller.status === "ACTIVE" ||
                          seller.status === "PENDING_DELETION" ||
                          busy === seller.sellerId
                        }
                        onClick={() => void activate(seller)}
                      >
                        {busy === seller.sellerId ? "Activating…" : "Activate"}
                      </Button>
                      {/* Approved with a skipped login (0209): re-runs the provisioner so the seller
                          is not left with nothing to sign in with. */}
                      {seller.status === "ACTIVE" &&
                      (seller.loginState === "SKIPPED" || seller.loginState === "FAILED") ? (
                        <Button
                          size="sm"
                          variant="outline"
                          className="gap-1.5"
                          onClick={() =>
                            setRetrying({
                              sellerId: seller.sellerId,
                              shopName: seller.shopName,
                              contactEmail: seller.contactEmail,
                              phone: seller.contactPhone,
                              loginBlockReason: seller.loginBlockReason,
                            })
                          }
                        >
                          <KeyRound className="size-3.5" /> Retry Login
                        </Button>
                      ) : null}
                      {/* The one-click fix for the same row: the login that already holds the
                          contact email is reassigned here after a confirmation. */}
                      {seller.status === "ACTIVE" &&
                      (seller.loginState === "SKIPPED" || seller.loginState === "FAILED") ? (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={busy === seller.sellerId}
                          onClick={() => setReassigning(seller)}
                        >
                          {busy === seller.sellerId ? "Reassigning…" : "Assign / Reassign Login"}
                        </Button>
                      ) : null}
                      <Button
                        size="sm"
                        variant="destructive"
                        disabled={
                          seller.status === "SUSPENDED" ||
                          seller.status === "PENDING_DELETION" ||
                          busy === seller.sellerId
                        }
                        onClick={() => void suspend(seller)}
                      >
                        Suspend
                      </Button>
                      {seller.status === "PENDING_DELETION" ? (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={cancelBusy === seller.sellerId}
                          onClick={() => void cancelRemoval(seller)}
                        >
                          {cancelBusy === seller.sellerId ? "Restoring…" : "Cancel deletion"}
                        </Button>
                      ) : (
                        <Button
                          size="sm"
                          variant="outline"
                          className="border-destructive/50 text-destructive hover:bg-destructive/10"
                          onClick={() => setRemoving(seller)}
                        >
                          Delete seller
                        </Button>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </DataShell>
        {/* 0233: the batches are the server's answer — the counter names how many of the matching
            sellers are on screen, and "Load more" pulls the next batch from the cursor. */}
        {rows.length > 0 && total > 0 && !boardLoading ? (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-3 py-2 text-[12px] text-muted-foreground">
            <span>
              Showing {rows.length} of {total} seller{total === 1 ? "" : "s"}
              {serverQuery ? ` matching “${serverQuery}”` : ""}
              {boardError ? " — loaded rows only, the live search could not reach the gateway" : ""}
            </span>
            {hasMore ? (
              <Button
                variant="outline"
                size="sm"
                disabled={loadingMore || boardLoading}
                onClick={loadMore}
              >
                {loadingMore
                  ? "Loading…"
                  : `Load more (${Math.max(total - rows.length, 0)} left)`}
              </Button>
            ) : null}
          </div>
        ) : null}
      </SectionCard>

      <Sheet open={Boolean(removing)} onOpenChange={(next) => !next && setRemoving(null)}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-lg">
          <SheetHeader>
            <SheetTitle>Delete {removing?.shopName ?? "seller"}</SheetTitle>
            <SheetDescription>
              Check the live orders and data attached to this seller before confirming.
            </SheetDescription>
          </SheetHeader>
          {removing ? (
            <div className="px-4 pb-6">
              <SellerDeletionCard
                sellerId={removing.sellerId}
                initialOpen
                onChanged={() => setRemoving(null)}
              />
            </div>
          ) : null}
        </SheetContent>
      </Sheet>

      <Sheet open={Boolean(issued)} onOpenChange={(next) => !next && setIssued(null)}>
        <SheetContent className="w-full sm:max-w-md">
          <SheetHeader>
            <SheetTitle>Seller login for {issued?.shopName ?? "seller"}</SheetTitle>
            <SheetDescription>
              Provisioned automatically on approval. Share it once; the temporary password is never
              stored in the clear.
            </SheetDescription>
          </SheetHeader>
          {issued ? (
            <div className="px-4 pb-6">
              <SellerCredentialCard
                credential={issued.credential}
                shopName={issued.shopName}
                phone={issued.phone}
              />
            </div>
          ) : null}
        </SheetContent>
      </Sheet>

      <SellerLoginProvisionSheet
        seller={retrying}
        open={Boolean(retrying)}
        onOpenChange={(next) => !next && setRetrying(null)}
        onProvisioned={refreshSellers}
      />

      <SellerLoginCollisionDialog
        seller={collision?.seller ?? null}
        collision={collision?.collision ?? null}
        mode={collision?.mode ?? "approve"}
        open={Boolean(collision)}
        onOpenChange={(next) => !next && setCollision(null)}
        onResolved={refreshSellers}
        onCredential={(credential) => {
          // The retry minted (or reassigned) the credential: it is shown once, in the same sheet an
          // ordinary activation uses, so the password can actually be handed over.
          if (!collision) return;
          setIssued({
            sellerId: collision.seller.sellerId,
            shopName: collision.seller.shopName,
            phone: collision.seller.contactPhone,
            credential,
          });
        }}
      />

      <AlertDialog
        open={Boolean(reassigning)}
        onOpenChange={(next) => !next && setReassigning(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Reassign the login to {reassigning?.shopName ?? "this seller"}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              The portal login that already holds {reassigning?.contactEmail || "this address"} is moved
              to this seller and its password is reset. The other seller loses that login and needs a new
              one — do this only when that older account is abandoned.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={reassigning ? busy === reassigning.sellerId : false}
              onClick={() => {
                if (reassigning) void reassignLogin(reassigning);
              }}
            >
              {reassigning && busy === reassigning.sellerId
                ? "Reassigning…"
                : "Assign / Reassign Login"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

export default SuperSellers;
