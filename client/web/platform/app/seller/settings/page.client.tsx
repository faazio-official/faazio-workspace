"use client";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  PageHeader,
  Card,
  TextField,
  Toggle,
  UnderlineTabs,
  PrimaryButton,
  SectionTitle,
  RadioRow,
  EmptyState,
  Sheet,
} from "@/components/sellers/kit";
import { ThemeSegmentedControl } from "@/components/layout/ThemeToggle";
import { cn } from "@/lib/utils";
import {
  fetchSellerDevices,
  inviteSubUser,
  maskAccountNumber,
  removeSubUser,
  resendSubUserInvite,
  revokeSellerDevice,
  signIn,
  signOut,
  submitSellerDetailChangeRequest,
  updateNotificationPreferences,
  updateSeller,
  updatePayoutCycle,
  type InviteSubUserInput,
  type PayoutCycle,
  type SellerDevices,
} from "@/lib/api";
import {
  useBankAccount,
  useNotificationPreferences,
  usePayoutCycle,
  usePortalLoading,
  useSeller,
  useSellerDetailChangeRequests,
  useSellerScope,
  useSubUsers,
} from "@/lib/api/hooks";
import { hydrateFromGateway } from "@/lib/api/sync";
import { useSession } from "@/lib/hooks/useSession";
import { changePortalEmail, changePortalPassword, PortalError } from "@/lib/portal/auth";
import type {
  NotificationKind,
  SellerDetailChangeRequest,
  SellerProfilePatch,
  SubUserInvite,
  SubUserRole,
} from "@/data/types";

type Tab = "profile" | "bank" | "notifications" | "appearance" | "users" | "security";

const NOTIFICATIONS: { kind: NotificationKind; label: string; sub: string }[] = [
  { kind: "newOrder", label: "New order alerts", sub: "A new order lands in your queue" },
  { kind: "lowStock", label: "Low stock alerts", sub: "An item is running out" },
  { kind: "slaBreach", label: "SLA breach warnings", sub: "A pickup or delivery is at risk" },
  { kind: "campaigns", label: "Festival campaign news", sub: "Promotions you can join" },
];

const ROLES: { role: SubUserRole; label: string; sub: string }[] = [
  { role: "STAFF", label: "Staff", sub: "Orders and inventory" },
  { role: "VIEWER", label: "Viewer", sub: "Read-only access" },
];

const TABS: { key: Tab; label: string }[] = [
  { key: "profile", label: "Profile" },
  { key: "bank", label: "Bank & shop" },
  { key: "notifications", label: "Notifications" },
  { key: "appearance", label: "Appearance" },
  { key: "users", label: "Sub-users" },
  { key: "security", label: "Security" },
];

// Tabs only the shop owner (not a staff sub-user) may open.
const OWNER_ONLY_TABS: Tab[] = ["profile", "bank", "notifications", "users"];

const STATUS_LABEL: Record<string, string> = {
  PENDING_INVITE: "Invite pending",
  ACTIVE: "Active",
  REVOKED: "Revoked",
};

// 0212: bank / COD / shop changes are requests, not writes. These are the labels the seller reads.
const CHANGE_LABEL: Record<string, string> = {
  BANK_ACCOUNT: "Settlement account",
  COD_SETTINGS: "Cash on delivery",
  SHOP_DETAILS: "Shop details",
};

const CHANGE_STATUS_LABEL: Record<string, string> = {
  PENDING: "Waiting for review",
  APPROVED: "Approved",
  REJECTED: "Rejected",
  CANCELLED: "Cancelled",
};

/** The bank form draft (masked tail only — the full number never leaves the device). */
type BankDraft = {
  bankName: string;
  accountNumber: string;
  ifsc: string;
  beneficiaryName: string;
  upiId: string;
};

/** The shop-detail draft: only the fields the seller changed are sent as the request. */
type ShopDraft = {
  shopName: string;
  shopAddress: string;
  shopPhone: string;
  openTime: string;
  closeTime: string;
  ownerName: string;
  contactEmail: string;
};

/**
 * The seller's own change-request trail, rendered above the forms: a PENDING row says the value
 * they typed is queued (nothing is live yet), and a REJECTED one carries the reviewer's reason so
 * a refused change is never a mystery.
 */
function ChangeRequests({ requests }: { requests: SellerDetailChangeRequest[] }) {
  if (requests.length === 0) return null;
  return (
    <Card>
      <p className="mb-1 text-sm font-bold">Change requests</p>
      <p className="mb-2 text-[10px] text-muted-foreground">
        Nothing here is live until a Faazio admin approves it.
      </p>
      {requests.slice(0, 6).map((req) => (
        <div key={req.requestId} className="border-b border-border py-2.5 last:border-0">
          <div className="flex items-center justify-between gap-2">
            <span className="min-w-0 truncate text-sm font-medium">
              {CHANGE_LABEL[req.requestType] ?? req.requestType}
            </span>
            <span
              className={cn(
                "shrink-0 rounded px-1.5 py-0.5 text-[10px] font-bold uppercase",
                req.status === "PENDING"
                  ? "bg-info-soft text-info"
                  : req.status === "APPROVED"
                    ? "bg-success-soft text-success"
                    : "bg-warning-soft text-warning",
              )}
            >
              {CHANGE_STATUS_LABEL[req.status] ?? req.status}
            </span>
          </div>
          {req.status === "REJECTED" && req.reviewReason ? (
            <p className="mt-1 text-[11px] text-muted-foreground">Reason: {req.reviewReason}</p>
          ) : null}
          <p className="mt-1 text-[11px] text-muted-foreground">
            Filed {new Date(req.createdAt).toLocaleDateString()}
          </p>
        </div>
      ))}
    </Card>
  );
}

/** Signed-in devices: one row per session, with remote sign-out. Rendered in the profile tab. */
function DevicesCard({ sellerId }: { sellerId: string }) {
  const [data, setData] = useState<SellerDevices | null>(null);
  const [error, setError] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await fetchSellerDevices(sellerId));
      setError(false);
    } catch {
      setError(true);
    }
  }, [sellerId]);

  useEffect(() => {
    void load();
  }, [load]);

  const signOut = async (sessionId: string) => {
    setBusyId(sessionId);
    try {
      await revokeSellerDevice(sellerId, sessionId);
      await load();
    } catch {
      toast.error("Could not sign that device out. Try again.");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <Card>
      <p className="mb-2 text-sm font-bold">Signed-in devices</p>
      {error ? (
        <p className="text-[11px] text-muted-foreground">Could not load devices.</p>
      ) : !data ? (
        <p className="text-[11px] text-muted-foreground">Loading…</p>
      ) : (
        <>
          <p className="mb-2 text-[10px] text-muted-foreground">
            {data.total} active {data.total === 1 ? "device" : "devices"}. Sign out any device you
            do not recognise.
          </p>
          {data.devices.map((d) => (
            <div
              key={d.sessionId}
              className="flex items-center justify-between gap-2 border-b border-border py-2.5 last:border-0"
            >
              <div className="min-w-0">
                <p className="truncate text-sm font-medium">{d.device}</p>
                <p className="text-[10px] text-muted-foreground">
                  Last seen {new Date(d.lastSeenAt).toLocaleString()}
                </p>
              </div>
              <button
                type="button"
                onClick={() => void signOut(d.sessionId)}
                disabled={busyId === d.sessionId}
                className="shrink-0 rounded border border-border px-2.5 py-1 text-[11px] font-semibold text-foreground hover:bg-muted disabled:opacity-50"
              >
                {busyId === d.sessionId ? "…" : "Sign out"}
              </button>
            </div>
          ))}
        </>
      )}
    </Card>
  );
}

/** Surface the specific server validation code instead of the generic fallback. */
function passwordErrorMessage(err: unknown): string {
  if (err instanceof PortalError) {
    if (err.code === "weak_password") {
      return "Use a stronger, different password: at least 12 characters, not a common value.";
    }
    if (err.code === "invalid_current_password") {
      return "Your current password is incorrect.";
    }
    return err.message;
  }
  return err instanceof Error ? err.message : "Could not change the password.";
}

function emailErrorMessage(err: unknown): string {
  if (err instanceof PortalError) {
    if (err.code === "email_taken") return "That email already has a login.";
    if (err.code === "invalid_current_password") return "Your current password is incorrect.";
    if (err.code === "email_unchanged") return "That is already your email.";
    if (err.code === "bad_request") return "Enter a valid email address.";
    return err.message;
  }
  return err instanceof Error ? err.message : "Could not change the email.";
}

/**
 * One settings section. Below `md` every section renders stacked full-width (no tab strip to
 * scroll); at `md`+ only the selected tab's section shows. Pure CSS — no viewport JS, no hydration
 * flash, so the server-rendered markup is already correct.
 */
function SectionView({ active, children }: { active: boolean; children: ReactNode }) {
  return (
    <div
      className={cn(
        "max-md:space-y-6 md:space-y-3",
        active ? "md:block" : "max-md:block md:hidden",
      )}
    >
      {children}
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-3 border-b border-border py-3 text-sm last:border-0">
      <span className="text-muted-foreground">{label}</span>
      <span className="truncate font-medium">{value || "—"}</span>
    </div>
  );
}

function SellerSettings() {
  const { sellerId, activeStore } = useSellerScope();
  const seller = useSeller(sellerId);
  const loading = usePortalLoading();
  const session = useSession();
  const router = useRouter();

  const { account: bank, loading: bankLoading } = useBankAccount(sellerId);
  const changeRequests = useSellerDetailChangeRequests(sellerId);
  const subUsers = useSubUsers(sellerId);
  const preferences = useNotificationPreferences();
  const payoutCycle = usePayoutCycle(Boolean(sellerId));
  const [tab, setTab] = useState<Tab>("profile");
  const subRole = session?.subRole;
  const isSubUser = Boolean(subRole);
  const isViewer = subRole === "VIEWER";
  const visibleTabs = isSubUser ? TABS.filter((t) => !OWNER_ONLY_TABS.includes(t.key)) : TABS;
  const activeTab: Tab = visibleTabs.some((t) => t.key === tab)
    ? tab
    : (visibleTabs[0]?.key ?? "security");
  const [inviteResult, setInviteResult] = useState<SubUserInvite | null>(null);

  const [profileDraft, setProfileDraft] = useState<SellerProfilePatch | null>(null);
  const [bankDraft, setBankDraft] = useState<BankDraft | null>(null);
  const [shopDraft, setShopDraft] = useState<ShopDraft | null>(null);
  const [invite, setInvite] = useState<InviteSubUserInput>({ name: "", email: "", role: "STAFF" });
  const [profileBusy, setProfileBusy] = useState(false);
  const [bankBusy, setBankBusy] = useState(false);
  const [changeBusy, setChangeBusy] = useState(false);
  const [inviteBusy, setInviteBusy] = useState(false);

  const storeId = activeStore?.storeId ?? "";
  const canRequest = Boolean(storeId) && Boolean(sellerId) && !isViewer;

  // Security — email edit runs in a sheet (re-auth popup); password edit is an inline form.
  const [emailOpen, setEmailOpen] = useState(false);
  const [newEmail, setNewEmail] = useState("");
  const [emailPassword, setEmailPassword] = useState("");
  const [emailBusy, setEmailBusy] = useState(false);
  const [emailError, setEmailError] = useState<string | null>(null);

  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [passwordBusy, setPasswordBusy] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);

  const startProfileEdit = () => {
    if (!seller) return;
    setProfileDraft({
      ownerName: seller.ownerName,
      gstin: seller.gstin,
      pan: seller.pan,
      contactPhone: seller.contactPhone,
      businessAddress: seller.businessAddress,
    });
  };

  const saveProfile = async () => {
    if (!profileDraft || !sellerId || !seller || profileBusy) return;
    // Send only what changed so a phone-only edit can never clear the stored GSTIN/PAN/address and
    // so the server only re-queues for review when a KYC field actually changed.
    const patch: SellerProfilePatch = {};
    const changed = (draft: string | undefined, current: string) => (draft ?? "") !== current;
    if (changed(profileDraft.ownerName, seller.ownerName)) {
      patch.ownerName = profileDraft.ownerName ?? "";
    }
    if (changed(profileDraft.gstin, seller.gstin)) patch.gstin = profileDraft.gstin ?? "";
    if (changed(profileDraft.pan, seller.pan)) patch.pan = profileDraft.pan ?? "";
    if (changed(profileDraft.businessAddress, seller.businessAddress)) {
      patch.businessAddress = profileDraft.businessAddress ?? "";
    }
    if (changed(profileDraft.contactPhone, seller.contactPhone)) {
      patch.contactPhone = profileDraft.contactPhone ?? "";
    }
    if (Object.keys(patch).length === 0) {
      setProfileDraft(null);
      return;
    }
    const kycChanged =
      patch.gstin !== undefined || patch.pan !== undefined || patch.businessAddress !== undefined;
    setProfileBusy(true);
    try {
      await updateSeller(sellerId, patch);
      toast.success("Profile update submitted", {
        description: kycChanged
          ? "KYC-bearing changes re-enter admin verification."
          : "Your profile has been updated.",
      });
      setProfileDraft(null);
    } catch (err) {
      toast.error("Profile update failed", {
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setProfileBusy(false);
    }
  };

  const [cycleBusy, setCycleBusy] = useState(false);
  const savePayoutCycle = async (cycle: PayoutCycle) => {
    if (cycleBusy || payoutCycle.cycle === cycle) return;
    setCycleBusy(true);
    try {
      await updatePayoutCycle(cycle);
      payoutCycle.reload();
      toast.success(cycle === "WEEKLY" ? "Payout cycle set to weekly" : "Payout cycle set to monthly");
    } catch (err) {
      toast.error("Could not update the payout cycle", {
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setCycleBusy(false);
    }
  };

  const startBankEdit = () => {
    setBankDraft({
      bankName: bank?.bankName ?? "",
      accountNumber: bank?.accountNumberMasked ?? "",
      ifsc: bank?.ifsc ?? "",
      beneficiaryName: bank?.beneficiaryName ?? "",
      upiId: bank?.upiId ?? "",
    });
  };

  /** Every bank / COD / shop change is a request (0212): the live value moves only on approval. */
  const filed = () => {
    changeRequests.reload();
    toast.success("Change request submitted for Super Admin approval.");
  };

  const saveBank = async () => {
    if (!bankDraft || !sellerId || bankBusy) return;
    if (!bankDraft.beneficiaryName.trim()) {
      toast.error("Enter the beneficiary name");
      return;
    }
    if (!bankDraft.accountNumber.trim()) {
      toast.error("Enter the account number");
      return;
    }
    if (bankDraft.ifsc.trim().length !== 11) {
      toast.error("Enter an 11-character IFSC");
      return;
    }
    setBankBusy(true);
    try {
      await submitSellerDetailChangeRequest(sellerId, {
        requestType: "BANK_ACCOUNT",
        bankName: bankDraft.bankName.trim(),
        accountNumberMasked: maskAccountNumber(bankDraft.accountNumber),
        ifsc: bankDraft.ifsc.trim(),
        beneficiaryName: bankDraft.beneficiaryName.trim(),
        upiId: bankDraft.upiId.trim(),
      });
      setBankDraft(null);
      filed();
    } catch (err) {
      toast.error("Could not file the change request", {
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setBankBusy(false);
    }
  };

  /** The COD switch is a request too: the shop keeps taking cash until an admin approves. */
  const requestCod = async (acceptsCod: boolean) => {
    if (!canRequest) return;
    setChangeBusy(true);
    try {
      await submitSellerDetailChangeRequest(sellerId, {
        requestType: "COD_SETTINGS",
        storeId,
        acceptsCod,
      });
      filed();
    } catch (err) {
      toast.error("Could not file the change request", {
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setChangeBusy(false);
    }
  };

  const startShopEdit = () => {
    setShopDraft({
      shopName: activeStore?.name ?? "",
      shopAddress: activeStore?.address ?? "",
      shopPhone: activeStore?.phone ?? "",
      openTime: activeStore?.openTime ?? "",
      closeTime: activeStore?.closeTime ?? "",
      ownerName: seller?.ownerName ?? "",
      contactEmail: seller?.contactEmail ?? "",
    });
  };

  const saveShop = async () => {
    if (!shopDraft || !storeId || !sellerId || changeBusy) return;
    // Only what changed travels: an untouched field never clears the stored value on approval.
    const patch: ShopDraft = { ...shopDraft };
    const changed = (draft: string, current: string) => draft.trim() !== current.trim();
    const body: {
      requestType: "SHOP_DETAILS";
      storeId: string;
      shopName?: string;
      shopAddress?: string;
      shopPhone?: string;
      openTime?: string;
      closeTime?: string;
      ownerName?: string;
      contactEmail?: string;
    } = { requestType: "SHOP_DETAILS", storeId };
    if (changed(patch.shopName, activeStore?.name ?? "")) body.shopName = patch.shopName.trim();
    if (changed(patch.shopAddress, activeStore?.address ?? "")) {
      body.shopAddress = patch.shopAddress.trim();
    }
    if (changed(patch.shopPhone, activeStore?.phone ?? "")) body.shopPhone = patch.shopPhone.trim();
    if (changed(patch.openTime, activeStore?.openTime ?? "")) body.openTime = patch.openTime.trim();
    if (changed(patch.closeTime, activeStore?.closeTime ?? "")) body.closeTime = patch.closeTime.trim();
    if (changed(patch.ownerName, seller?.ownerName ?? "")) body.ownerName = patch.ownerName.trim();
    if (changed(patch.contactEmail, seller?.contactEmail ?? "")) {
      body.contactEmail = patch.contactEmail.trim();
    }
    if (Object.keys(body).length === 2) {
      setShopDraft(null);
      return;
    }
    setChangeBusy(true);
    try {
      await submitSellerDetailChangeRequest(sellerId, body);
      setShopDraft(null);
      filed();
    } catch (err) {
      toast.error("Could not file the change request", {
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setChangeBusy(false);
    }
  };

  const sendInvite = async () => {
    if (!sellerId || inviteBusy) return;
    if (!invite.name.trim() || !invite.email.trim()) {
      toast.error("Enter a name and email");
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(invite.email.trim())) {
      toast.error("Enter a valid email");
      return;
    }
    setInviteBusy(true);
    try {
      const created = await inviteSubUser(sellerId, invite);
      setInviteResult(created);
      toast.success("Invite ready", {
        description: "Copy the accept link and share it with your team member.",
      });
      setInvite({ name: "", email: "", role: "STAFF" });
    } catch (err) {
      toast.error("Invite failed", {
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setInviteBusy(false);
    }
  };

  const resendInvite = async (subUserId: string) => {
    try {
      const rotated = await resendSubUserInvite(sellerId ?? "", subUserId);
      setInviteResult(rotated);
      toast.success("New accept link ready", { description: "The previous link no longer works." });
    } catch (err) {
      toast.error("Could not resend the invite", {
        description: err instanceof Error ? err.message : undefined,
      });
    }
  };

  const copyAcceptLink = async (token: string) => {
    if (typeof window === "undefined") return;
    const link = `${window.location.origin}/accept-invite?token=${encodeURIComponent(token)}`;
    try {
      await navigator.clipboard.writeText(link);
      toast.success("Accept link copied");
    } catch {
      toast.error("Could not copy — select the link and copy it manually.");
    }
  };

  const openEmailSheet = () => {
    setNewEmail(session?.email ?? "");
    setEmailPassword("");
    setEmailError(null);
    setEmailOpen(true);
  };

  const saveEmail = async () => {
    setEmailError(null);
    const email = newEmail.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setEmailError("Enter a valid email address.");
      return;
    }
    if (!emailPassword) {
      setEmailError("Enter your current password to confirm.");
      return;
    }
    setEmailBusy(true);
    try {
      await changePortalEmail(emailPassword, email);
    } catch (err) {
      setEmailError(emailErrorMessage(err));
      setEmailBusy(false);
      return;
    }
    // The gateway revoked every session (the sign-in identity changed) — mint a fresh one with the
    // new email + the password just entered, then resync the hydrated slices, so the operator stays
    // signed in on this device without a zombie session.
    try {
      await signIn(email, emailPassword);
      await hydrateFromGateway();
      setEmailOpen(false);
      setNewEmail("");
      setEmailPassword("");
      toast.success("Email updated", { description: `You now sign in with ${email}.` });
    } catch {
      await signOut();
      toast.success("Email updated — sign in again with the new email.");
      router.push("/login");
    } finally {
      setEmailBusy(false);
    }
  };

  const savePassword = async () => {
    setPasswordError(null);
    if (!currentPassword || !newPassword || !confirmPassword) {
      setPasswordError("Fill in all three password fields.");
      return;
    }
    if (newPassword.length < 12) {
      setPasswordError("Use at least 12 characters.");
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordError("The new passwords do not match.");
      return;
    }
    if (newPassword === currentPassword) {
      setPasswordError("Choose a different password.");
      return;
    }
    if (!session?.email) {
      setPasswordError("Your session email is unavailable — sign in again.");
      return;
    }
    setPasswordBusy(true);
    // changePortalPassword revokes every refresh session and denylists the current access token, so
    // re-authenticate in place with the new password (do NOT signOut — that would drop this device's
    // push token for a voluntary rotation).
    try {
      await changePortalPassword(currentPassword, newPassword);
    } catch (err) {
      setPasswordError(passwordErrorMessage(err));
      setPasswordBusy(false);
      return;
    }
    try {
      await signIn(session.email, newPassword);
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      toast.success("Password changed", {
        description: "You are signed in with your new password.",
      });
    } catch {
      await signOut();
      toast.success("Password changed — sign in again with the new password.");
      router.push("/login");
    } finally {
      setPasswordBusy(false);
    }
  };

  return (
    <>
      <PageHeader title="Settings" sub="Account" />
      {/* Narrow viewports stack every section full-width; md+ keeps the underline tabs. */}
      <div className="hidden px-4 pt-3 md:block">
        <UnderlineTabs tabs={visibleTabs} value={activeTab} onChange={setTab} />
      </div>

      <div className="px-4 pt-3 pb-8 max-md:space-y-6 md:space-y-3">
        {isSubUser ? (
          <Card>
            <p className="text-sm font-bold">{isViewer ? "Viewer access" : "Staff access"}</p>
            <p className="mt-1 text-[11px] text-muted-foreground">
              {isViewer
                ? "You can view the console but cannot make changes. The shop owner manages the team, bank account and business profile."
                : "You can run the console. The shop owner manages the team, bank account, business profile and account settings."}
            </p>
          </Card>
        ) : null}
        {visibleTabs.some((t) => t.key === "profile") ? (
          <SectionView active={activeTab === "profile"}>
            <Card>
              <p className="mb-2 text-sm font-bold">Business profile</p>
              <p className="mb-2 text-[10px] text-muted-foreground">
                Profile changes that affect KYC need admin re-verification.
              </p>
              {loading && !seller ? (
                <div className="space-y-2">
                  {[0, 1, 2, 3].map((i) => (
                    <div key={i} className="h-9 animate-pulse rounded-xl bg-muted" />
                  ))}
                </div>
              ) : profileDraft ? (
                <>
                  <TextField
                    label="Owner name"
                    value={profileDraft.ownerName ?? ""}
                    onChange={(v) => setProfileDraft({ ...profileDraft, ownerName: v })}
                  />
                  <TextField
                    label="GSTIN"
                    value={profileDraft.gstin ?? ""}
                    onChange={(v) => setProfileDraft({ ...profileDraft, gstin: v.toUpperCase() })}
                  />
                  <TextField
                    label="PAN"
                    value={profileDraft.pan ?? ""}
                    onChange={(v) => setProfileDraft({ ...profileDraft, pan: v.toUpperCase() })}
                  />
                  <TextField
                    label="Contact phone"
                    value={profileDraft.contactPhone ?? ""}
                    onChange={(v) => setProfileDraft({ ...profileDraft, contactPhone: v })}
                    type="tel"
                  />
                  <TextField
                    label="Registered address"
                    value={profileDraft.businessAddress ?? ""}
                    onChange={(v) => setProfileDraft({ ...profileDraft, businessAddress: v })}
                  />
                  <div className="mt-3 flex gap-2">
                    <PrimaryButton
                      variant="outline"
                      className="flex-1"
                      onClick={() => setProfileDraft(null)}
                      disabled={profileBusy}
                    >
                      Cancel
                    </PrimaryButton>
                    <PrimaryButton
                      className="flex-1"
                      onClick={() => void saveProfile()}
                      disabled={profileBusy}
                    >
                      {profileBusy ? "Saving..." : "Save changes"}
                    </PrimaryButton>
                  </div>
                </>
              ) : (
                <>
                  <Row label="Owner name" value={seller?.ownerName ?? ""} />
                  <Row label="GSTIN" value={seller?.gstin ?? ""} />
                  <Row label="PAN" value={seller?.pan ?? ""} />
                  <Row label="Contact phone" value={seller?.contactPhone ?? ""} />
                  <Row label="Registered address" value={seller?.businessAddress ?? ""} />
                  <PrimaryButton
                    className="mt-4 w-full"
                    onClick={startProfileEdit}
                    disabled={!seller}
                  >
                    Edit profile
                  </PrimaryButton>
                </>
              )}
            </Card>
            <DevicesCard sellerId={sellerId} />
          </SectionView>
        ) : null}

        {visibleTabs.some((t) => t.key === "bank") ? (
          <SectionView active={activeTab === "bank"}>
            <ChangeRequests requests={changeRequests.requests} />

            <Card>
              <p className="mb-2 text-sm font-bold">Currently applied bank account</p>
              <p className="mb-2 text-[10px] text-muted-foreground">
                Payouts land in this account. Only the masked tail is stored, and a change applies
                only after a Faazio admin approves it.
              </p>
              {bankDraft ? (
                <>
                  <TextField
                    label="Beneficiary name"
                    value={bankDraft.beneficiaryName}
                    onChange={(v) => setBankDraft({ ...bankDraft, beneficiaryName: v })}
                    placeholder="Name on the account"
                  />
                  <TextField
                    label="Account number"
                    value={bankDraft.accountNumber}
                    onChange={(v) => setBankDraft({ ...bankDraft, accountNumber: v })}
                    placeholder="Account number"
                  />
                  <TextField
                    label="IFSC"
                    value={bankDraft.ifsc}
                    onChange={(v) => setBankDraft({ ...bankDraft, ifsc: v.toUpperCase() })}
                    placeholder="HDFC0001234"
                  />
                  <TextField
                    label="Bank name (optional)"
                    value={bankDraft.bankName}
                    onChange={(v) => setBankDraft({ ...bankDraft, bankName: v })}
                  />
                  <TextField
                    label="UPI ID (optional)"
                    value={bankDraft.upiId}
                    onChange={(v) => setBankDraft({ ...bankDraft, upiId: v })}
                    placeholder="shop@okhdfcbank"
                  />
                  <div className="mt-3 flex gap-2">
                    <PrimaryButton
                      variant="outline"
                      className="flex-1"
                      onClick={() => setBankDraft(null)}
                      disabled={bankBusy}
                    >
                      Cancel
                    </PrimaryButton>
                    <PrimaryButton
                      className="flex-1"
                      onClick={() => void saveBank()}
                      disabled={bankBusy}
                    >
                      {bankBusy ? "Sending..." : "Send request"}
                    </PrimaryButton>
                  </div>
                </>
              ) : bankLoading ? (
                <div className="space-y-2">
                  {[0, 1, 2].map((i) => (
                    <div key={i} className="h-9 animate-pulse rounded-xl bg-muted" />
                  ))}
                </div>
              ) : bank ? (
                <>
                  <Row label="Beneficiary" value={bank.beneficiaryName} />
                  <Row label="Account number" value={bank.accountNumberMasked} />
                  <Row label="IFSC" value={bank.ifsc} />
                  {bank.bankName ? <Row label="Bank" value={bank.bankName} /> : null}
                  {bank.upiId ? <Row label="UPI ID" value={bank.upiId} /> : null}
                  <PrimaryButton className="mt-4 w-full" onClick={startBankEdit}>
                    Request a change
                  </PrimaryButton>
                </>
              ) : (
                <>
                  <EmptyState text="No settlement account yet — add one to receive payouts." />
                  <PrimaryButton className="w-full" onClick={startBankEdit}>
                    Add settlement account
                  </PrimaryButton>
                </>
              )}
            </Card>

            <Card>
              <p className="mb-2 text-sm font-bold">Cash on delivery</p>
              <p className="mb-2 text-[10px] text-muted-foreground">
                Let customers pay the rider in cash at the door. The switch sends a request; the shop
                keeps its current setting until a Faazio admin approves it.
              </p>
              <div className="flex items-center justify-between gap-3 py-1">
                <span className="text-sm">Accept cash on delivery</span>
                <Toggle
                  label="Accept cash on delivery"
                  checked={activeStore?.acceptsCod !== false}
                  disabled={!canRequest || changeBusy}
                  onChange={(v) => void requestCod(v)}
                />
              </div>
              {!storeId ? (
                <p className="mt-2 text-[11px] text-muted-foreground">
                  Pick a shop in the header to change its cash-on-delivery setting.
                </p>
              ) : null}
            </Card>

            <Card>
              <p className="mb-2 text-sm font-bold">Shop details</p>
              <p className="mb-2 text-[10px] text-muted-foreground">
                Name, address, phone and hours of the shop in the header. A change applies only after
                a Faazio admin approves it.
              </p>
              {shopDraft ? (
                <>
                  <TextField
                    label="Shop name"
                    value={shopDraft.shopName}
                    onChange={(v) => setShopDraft({ ...shopDraft, shopName: v })}
                  />
                  <TextField
                    label="Address"
                    value={shopDraft.shopAddress}
                    onChange={(v) => setShopDraft({ ...shopDraft, shopAddress: v })}
                  />
                  <TextField
                    label="Shop phone"
                    type="tel"
                    value={shopDraft.shopPhone}
                    onChange={(v) => setShopDraft({ ...shopDraft, shopPhone: v })}
                  />
                  <TextField
                    label="Opens (HH:MM)"
                    value={shopDraft.openTime}
                    onChange={(v) => setShopDraft({ ...shopDraft, openTime: v })}
                    placeholder="09:00"
                  />
                  <TextField
                    label="Closes (HH:MM)"
                    value={shopDraft.closeTime}
                    onChange={(v) => setShopDraft({ ...shopDraft, closeTime: v })}
                    placeholder="21:00"
                  />
                  <TextField
                    label="Owner name"
                    value={shopDraft.ownerName}
                    onChange={(v) => setShopDraft({ ...shopDraft, ownerName: v })}
                  />
                  <TextField
                    label="Contact email"
                    type="email"
                    value={shopDraft.contactEmail}
                    onChange={(v) => setShopDraft({ ...shopDraft, contactEmail: v })}
                    placeholder="shop@example.com"
                  />
                  <div className="mt-3 flex gap-2">
                    <PrimaryButton
                      variant="outline"
                      className="flex-1"
                      onClick={() => setShopDraft(null)}
                      disabled={changeBusy}
                    >
                      Cancel
                    </PrimaryButton>
                    <PrimaryButton
                      className="flex-1"
                      onClick={() => void saveShop()}
                      disabled={changeBusy}
                    >
                      {changeBusy ? "Sending..." : "Send request"}
                    </PrimaryButton>
                  </div>
                </>
              ) : (
                <>
                  <Row label="Shop" value={activeStore?.name ?? ""} />
                  <Row label="Address" value={activeStore?.address ?? ""} />
                  <Row label="Shop phone" value={activeStore?.phone ?? ""} />
                  <Row
                    label="Hours"
                    value={
                      activeStore ? `${activeStore.openTime} – ${activeStore.closeTime}` : ""
                    }
                  />
                  <Row label="Owner" value={seller?.ownerName ?? ""} />
                  <Row label="Contact email" value={seller?.contactEmail ?? ""} />
                  <PrimaryButton
                    className="mt-4 w-full"
                    onClick={startShopEdit}
                    disabled={!storeId || !seller}
                  >
                    Request a change
                  </PrimaryButton>
                </>
              )}
            </Card>

            <Card>
              <p className="mb-2 text-sm font-bold">Payout cycle</p>
              <p className="mb-3 text-[10px] text-muted-foreground">
                How often the platform settles your earnings. The super admin sees this cadence on
                your seller ledger and pays out manually to it.
              </p>
              {payoutCycle.loading ? (
                <div className="h-9 animate-pulse rounded-xl bg-muted" />
              ) : (
                <div
                  role="group"
                  aria-label="Payout cycle"
                  className="flex rounded-xl border border-border p-1"
                >
                  {(["WEEKLY", "MONTHLY"] as const).map((cycle) => {
                    const active = (payoutCycle.cycle ?? "MONTHLY") === cycle;
                    return (
                      <button
                        key={cycle}
                        type="button"
                        aria-pressed={active}
                        disabled={cycleBusy || isViewer}
                        onClick={() => void savePayoutCycle(cycle)}
                        className={
                          active
                            ? "flex-1 rounded-lg bg-primary px-3 py-2 text-[12px] font-semibold text-primary-foreground"
                            : "flex-1 rounded-lg px-3 py-2 text-[12px] font-medium text-muted-foreground hover:text-foreground"
                        }
                      >
                        {cycle === "WEEKLY" ? "Weekly" : "Monthly"}
                      </button>
                    );
                  })}
                </div>
              )}
              <p className="mt-2 text-[10px] text-muted-foreground">
                Amounts and settlement status are shown to the platform; talk to your account
                manager to change the payout amount.
              </p>
            </Card>
          </SectionView>
        ) : null}

        {visibleTabs.some((t) => t.key === "notifications") ? (
          <SectionView active={activeTab === "notifications"}>
            <Card>
              <p className="mb-2 text-sm font-bold">Notifications</p>
              <p className="mb-1 text-[10px] text-muted-foreground">
                Choose which alerts you want to receive.
              </p>
              {NOTIFICATIONS.map(({ kind, label, sub }) => (
                <div
                  key={kind}
                  className="flex items-center justify-between gap-3 border-b border-border py-3 last:border-0"
                >
                  <span>
                    <span className="block text-sm">{label}</span>
                    <span className="block text-[11px] text-muted-foreground">{sub}</span>
                  </span>
                  <Toggle
                    label={label}
                    checked={preferences[kind]}
                    onChange={(v) =>
                      updateNotificationPreferences({ [kind]: v } as Partial<typeof preferences>)
                    }
                  />
                </div>
              ))}
            </Card>
          </SectionView>
        ) : null}

        {visibleTabs.some((t) => t.key === "appearance") ? (
          <SectionView active={activeTab === "appearance"}>
            <Card>
              <p className="text-sm font-bold">Appearance</p>
              <p className="mb-3 text-[10px] text-muted-foreground">
                Applies to this browser, on every console you sign in to.
              </p>
              <div className="flex items-center justify-between">
                <span className="text-sm">
                  Theme
                  <br />
                  <span className="text-[10px] text-muted-foreground">
                    Auto follows your device&apos;s light or dark setting.
                  </span>
                </span>
                <ThemeSegmentedControl />
              </div>
            </Card>
          </SectionView>
        ) : null}

        {visibleTabs.some((t) => t.key === "users") ? (
          <SectionView active={activeTab === "users"}>
            <>
              <Card>
                <p className="mb-2 text-sm font-bold">Invite a sub-user</p>
                <p className="mb-2 text-[10px] text-muted-foreground">
                  Staff can run the console; viewers are read-only. You share a one-time accept link
                  and they choose their own password.
                </p>
                <TextField
                  label="Name"
                  value={invite.name}
                  onChange={(v) => setInvite({ ...invite, name: v })}
                  placeholder="Staff name"
                />
                <TextField
                  label="Email"
                  value={invite.email}
                  onChange={(v) => setInvite({ ...invite, email: v })}
                  placeholder="staff@example.com"
                  type="email"
                />
                <SectionTitle>Role</SectionTitle>
                <div className="rounded-xl border border-border">
                  {ROLES.map(({ role, label, sub }) => (
                    <RadioRow
                      key={role}
                      label={label}
                      sub={sub}
                      checked={invite.role === role}
                      onClick={() => setInvite({ ...invite, role })}
                    />
                  ))}
                </div>
                <PrimaryButton
                  className="mt-4 w-full"
                  onClick={() => void sendInvite()}
                  disabled={inviteBusy || !invite.name.trim() || !invite.email.trim()}
                >
                  {inviteBusy ? "Sending..." : "Create invite link"}
                </PrimaryButton>
              </Card>

              {inviteResult ? (
                <Card>
                  <p className="mb-1 text-sm font-bold">Share this accept link</p>
                  <p className="mb-2 text-[10px] text-muted-foreground">
                    Send it to {inviteResult.email}. It works once and expires{" "}
                    {inviteResult.inviteExpiresAt
                      ? new Date(inviteResult.inviteExpiresAt).toLocaleString()
                      : "in 7 days"}
                    .
                  </p>
                  <div className="break-all rounded-lg border border-border bg-muted/40 px-3 py-2 text-[11px]">
                    {typeof window !== "undefined"
                      ? `${window.location.origin}/accept-invite?token=${encodeURIComponent(inviteResult.inviteToken)}`
                      : "Generating link..."}
                  </div>
                  <PrimaryButton
                    className="mt-3 w-full"
                    onClick={() => void copyAcceptLink(inviteResult.inviteToken)}
                  >
                    Copy link
                  </PrimaryButton>
                </Card>
              ) : null}

              <Card>
                <p className="mb-2 text-sm font-bold">Sub-users</p>
                {subUsers.length === 0 ? (
                  <p className="py-3 text-sm text-muted-foreground">
                    No sub-users yet — invite your first team member above.
                  </p>
                ) : (
                  subUsers.map((user) => (
                    <div
                      key={user.subUserId}
                      className="flex items-center justify-between gap-3 border-b border-border py-3 last:border-0"
                    >
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-medium">{user.name}</span>
                        <span className="block truncate text-[11px] text-muted-foreground">
                          {user.email} · {user.role === "STAFF" ? "Staff" : "Viewer"} ·{" "}
                          {STATUS_LABEL[user.status] ?? user.status}
                          {user.status === "PENDING_INVITE" && user.inviteExpiresAt
                            ? ` · link expires ${new Date(user.inviteExpiresAt).toLocaleDateString()}`
                            : ""}
                          {user.status === "ACTIVE" && user.lastLoginAt
                            ? ` · last login ${new Date(user.lastLoginAt).toLocaleDateString()}`
                            : ""}
                        </span>
                      </span>
                      <div className="flex shrink-0 items-center gap-2">
                        {user.status === "PENDING_INVITE" ? (
                          <button
                            onClick={() => void resendInvite(user.subUserId)}
                            className="rounded-lg border border-border px-3 py-1.5 text-xs font-semibold text-foreground hover:bg-muted"
                          >
                            New link
                          </button>
                        ) : null}
                        <button
                          onClick={() => {
                            void (async () => {
                              try {
                                await removeSubUser(user.subUserId);
                                toast.success("Sub-user revoked");
                              } catch (err) {
                                toast.error("Revoke failed", {
                                  description: err instanceof Error ? err.message : undefined,
                                });
                              }
                            })();
                          }}
                          className="rounded-lg border border-border px-3 py-1.5 text-xs font-semibold text-foreground hover:bg-muted"
                        >
                          Revoke
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </Card>
            </>
          </SectionView>
        ) : null}

        {visibleTabs.some((t) => t.key === "security") ? (
          <SectionView active={activeTab === "security"}>
            <>
              <Card>
                <p className="mb-2 text-sm font-bold">Sign-in email</p>
                <p className="mb-2 text-[10px] text-muted-foreground">
                  This is the email you use to sign in. Changing it signs you out of your other
                  devices.
                </p>
                <Row label="Email" value={session?.email ?? ""} />
                {isSubUser ? (
                  <p className="mt-3 text-[11px] text-muted-foreground">
                    Your sign-in email is managed by the shop owner.
                  </p>
                ) : (
                  <PrimaryButton
                    className="mt-4 w-full"
                    onClick={openEmailSheet}
                    disabled={!session?.email}
                  >
                    Change email
                  </PrimaryButton>
                )}
              </Card>

              <Card>
                <p className="mb-2 text-sm font-bold">Change password</p>
                <p className="mb-2 text-[10px] text-muted-foreground">
                  Enter your current password, then choose a new one. You stay signed in here.
                </p>
                <TextField
                  label="Current password"
                  type="password"
                  value={currentPassword}
                  onChange={setCurrentPassword}
                />
                <TextField
                  label="New password"
                  type="password"
                  value={newPassword}
                  onChange={setNewPassword}
                />
                <TextField
                  label="Confirm new password"
                  type="password"
                  value={confirmPassword}
                  onChange={setConfirmPassword}
                />
                <p className="text-[11px] text-muted-foreground">
                  At least 12 characters. Choose a strong, different password.
                </p>
                {passwordError ? (
                  <p className="mt-2 text-[12px] text-destructive">{passwordError}</p>
                ) : null}
                <PrimaryButton
                  className="mt-4 w-full"
                  onClick={() => void savePassword()}
                  disabled={passwordBusy}
                >
                  {passwordBusy ? "Changing..." : "Update password"}
                </PrimaryButton>
              </Card>
            </>
          </SectionView>
        ) : null}
      </div>

      <Sheet
        open={emailOpen}
        onClose={() => {
          if (!emailBusy) setEmailOpen(false);
        }}
        title="Change email"
        footer={
          <PrimaryButton
            className="w-full"
            onClick={() => void saveEmail()}
            disabled={
              emailBusy || newEmail.trim().toLowerCase() === (session?.email ?? "").toLowerCase()
            }
          >
            {emailBusy ? "Saving..." : "Save email"}
          </PrimaryButton>
        }
      >
        <p className="mb-2 text-[11px] text-muted-foreground">
          For your security, confirm your current password before changing the email you sign in
          with.
        </p>
        <TextField
          label="New email"
          type="email"
          value={newEmail}
          onChange={setNewEmail}
          placeholder="you@example.com"
        />
        <TextField
          label="Current password"
          type="password"
          value={emailPassword}
          onChange={setEmailPassword}
        />
        {emailError ? <p className="mt-2 text-[12px] text-destructive">{emailError}</p> : null}
      </Sheet>
    </>
  );
}

export default SellerSettings;
