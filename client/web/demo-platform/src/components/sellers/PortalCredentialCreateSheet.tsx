"use client";
// The one creator behind the Portal credentials board. A seller login is minted by the provisioner
// (`POST /sellers/{id}/provision-login`) so it always carries a sealed display copy of the password,
// and a district admin login by `POST /admin/portal-users`; both end in the same credential-ready
// dialog, which is the only place the password exists in the clear.
import { useEffect, useMemo, useState } from "react";
import { Copy, MessageCircle } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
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
import { Combobox } from "@/components/patterns/Combobox";
import { ComponentHelp } from "@/components/patterns/ComponentHelp";
import { sellerLoginMessage } from "@/components/patterns/SellerCredentialCard";
import { ApiError } from "@/lib/api/http";
import {
  createPortalCredential,
  districtAdminConflictMessage,
  provisionSellerLogin,
  setSellerStatus,
} from "@/lib/api";
import { useDistricts } from "@/lib/api/hooks";
import type { Role, SellerCredentialGap, SellerLoginCredential } from "@/data/types";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD = 12;
const PASSWORD_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789!@#$%^&*";

/**
 * True when a refusal is another seller's live login — the one collision a super admin can override.
 * The gateway names it on the skipped credential and again on the 409 (`conflictingRole`), and names
 * nobody for an admin or staff login, so those never offer the override.
 */
function overridable(credential: SellerLoginCredential | null | undefined): boolean {
  return Boolean(credential?.existingUserId);
}

function generatePassword(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => PASSWORD_CHARS[b % PASSWORD_CHARS.length]).join("");
}

/** The credential a create / reset / provision just minted, shown once so it can be handed over. */
export interface ReadyCredential {
  email: string;
  /** Absent when an existing login was reused — nothing was re-issued to copy. */
  password?: string | undefined;
  role: Role;
  shopName?: string | undefined;
  /** The seller's contact phone — the WhatsApp hand-over destination. */
  phone?: string | undefined;
  /** True when the holder must rotate this password at first sign-in. */
  mustChange: boolean;
}

function waNumber(phone: string | undefined): string {
  const digits = (phone ?? "").replace(/\D/g, "");
  return digits.length >= 10 ? digits : "";
}

/** Credential ready — copy the email and password, or hand them over on WhatsApp. */
export function CredentialReadyDialog({
  credential,
  onClose,
}: {
  credential: ReadyCredential | null;
  onClose: () => void;
}) {
  const [revealed, setRevealed] = useState(false);

  useEffect(() => {
    if (credential) setRevealed(false);
  }, [credential]);

  if (!credential) return null;
  const { email, password } = credential;
  const message = sellerLoginMessage({
    shopName: credential.shopName,
    email,
    password: password ?? undefined,
  });

  const copy = async (text: string, ok: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(ok);
    } catch {
      toast.error("Could not copy — select the text manually");
    }
  };

  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Credential ready</DialogTitle>
          <DialogDescription>
            {credential.shopName ?? email} · share it once — the password is never shown again in
            plain text.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3 py-1">
          <div className="rounded-lg border border-border bg-muted/40 px-3 py-2">
            <p className="text-[11px] uppercase tracking-wide text-muted-foreground">Email</p>
            <p className="num select-all text-[13px]">{email || "—"}</p>
            {password ? (
              <>
                <p className="mt-2 text-[11px] uppercase tracking-wide text-muted-foreground">
                  {credential.mustChange ? "Temporary password" : "Password"}
                </p>
                <div className="flex items-center gap-2">
                  <p className="num min-w-0 flex-1 break-all select-all text-[13px]">
                    {revealed ? password : "•".repeat(12)}
                  </p>
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-pressed={revealed}
                    onClick={() => setRevealed((v) => !v)}
                  >
                    {revealed ? "Hide" : "Show"}
                  </Button>
                </div>
              </>
            ) : (
              <p className="mt-2 text-[12px] text-muted-foreground">
                An existing login was reused — its password was not changed.
              </p>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              className="gap-1.5"
              onClick={() =>
                void copy(password ? `${email}\n${password}` : email, "Login copied")
              }
            >
              <Copy className="size-3.5" /> Copy login
            </Button>
            <Button
              size="sm"
              variant="outline"
              className="gap-1.5"
              onClick={() => void copy(email, "Email copied")}
            >
              <Copy className="size-3.5" /> Copy email
            </Button>
            <Button
              size="sm"
              className="gap-1.5"
              onClick={() => {
                const number = waNumber(credential.phone);
                if (!number) {
                  void copy(message, "No phone on file — the message was copied");
                  return;
                }
                window.open(
                  `https://wa.me/${number}?text=${encodeURIComponent(message)}`,
                  "_blank",
                  "noopener,noreferrer",
                );
              }}
            >
              <MessageCircle className="size-3.5" /> Share on WhatsApp
            </Button>
          </div>
          <p className="text-[11px] text-muted-foreground">
            {credential.mustChange
              ? "The holder must set their own password at first sign-in."
              : "This password is active now."}{" "}
            You can view or reset it again from its row.
          </p>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Done
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Create a portal credential. A seller is picked from the board's own un-provisioned list (a seller
 * that already has a login is not offered, so a second credential can never be minted), and an admin
 * login names a district — there is no state-wide admin.
 */
export function PortalCredentialCreateSheet({
  open,
  onOpenChange,
  gaps,
  preselectSellerId,
  preselectAdmin,
  onReady,
  onBoardChanged,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  gaps: SellerCredentialGap[];
  preselectSellerId?: string | undefined;
  preselectAdmin?: { email: string; districtCode: string } | undefined;
  onReady: (credential: ReadyCredential) => void;
  onBoardChanged: () => void;
}) {
  const districts = useDistricts();
  const [role, setRole] = useState<Role>("SELLER");
  const [sellerId, setSellerId] = useState("");
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [districtCode, setDistrictCode] = useState("");
  const [password, setPassword] = useState("");
  const [forceChange, setForceChange] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Set only when the refusal is another seller's login, so the warning box can offer the one-click
  // override that reassigns and resets it. Editing the email drops it again: it no longer applies.
  const [override, setOverride] = useState(false);

  // Opening the sheet for a row (or a district-admins deep link) starts from that row, never from the
  // last credential: a stale seller or address would mint the wrong login.
  useEffect(() => {
    if (!open) return;
    setSellerId(preselectSellerId ?? "");
    setName("");
    setEmail(preselectAdmin?.email ?? "");
    setDistrictCode(preselectAdmin?.districtCode ?? "");
    setPassword(generatePassword());
    setForceChange(true);
    setError(null);
    setOverride(false);
    if (preselectAdmin) setRole("DISTRICT_ADMIN");
    else setRole("SELLER");
  }, [open, preselectSellerId, preselectAdmin]);

  // Picking a seller fills in who they are and where their login goes; both stay editable because
  // the contact address can already belong to another portal login.
  const picked = useMemo(() => gaps.find((g) => g.sellerId === sellerId), [gaps, sellerId]);
  useEffect(() => {
    if (!picked) return;
    setName(picked.ownerName);
    setEmail(picked.contactEmail ?? "");
  }, [picked]);

  const sellerOptions = useMemo(
    () =>
      gaps.map((g) => ({
        value: g.sellerId,
        label: g.shopName || g.ownerName,
        description: [g.contactEmail, g.districtCode ?? g.stateCode].filter(Boolean).join(" · "),
      })),
    [gaps],
  );
  const districtOptions = useMemo(
    () =>
      districts.map((d) => ({
        value: d.districtCode,
        label: d.name,
        description: `${d.districtCode} · ${d.stateCode}`,
      })),
    [districts],
  );

  const valid =
    EMAIL_RE.test(email.trim()) &&
    name.trim().length >= 2 &&
    (role === "SELLER"
      ? Boolean(sellerId) && Boolean(picked)
      : Boolean(districtCode) && password.length >= MIN_PASSWORD);

  async function submit() {
    setBusy(true);
    setError(null);
    setOverride(false);
    try {
      if (role === "SELLER") {
        const gap = picked;
        if (!gap) return;
        const loginEmail = email.trim();
        // The contact address may already belong to another portal login — the one refusal an admin
        // can fix. An edited email rides along with the approval so the mint lands on it in one step.
        const alternate =
          loginEmail.toLowerCase() !== (gap.contactEmail ?? "").trim().toLowerCase()
            ? loginEmail
            : "";
        // An application still in review has no approved account to sign in to, so it is approved
        // first and the credential that approval minted is the one handed over.
        if (gap.credentialState === "AWAITING_APPROVAL") {
          const credential = await setSellerStatus(
            gap.sellerId,
            "ACTIVE",
            "Super admin override: approved to issue a login",
            alternate || undefined,
          );
          onBoardChanged();
          if (credential && !credential.skipped && credential.email) {
            onReady({
              email: credential.email,
              password: credential.temporaryPassword ?? undefined,
              role: "SELLER",
              shopName: gap.shopName ?? gap.ownerName,
              phone: gap.contactPhone,
              mustChange: true,
            });
            onOpenChange(false);
            return;
          }
          // The approval's own provisioning came back without a usable credential. Mint on the typed
          // address right away, so the Super Admin never has to reopen a second sheet to retry.
          if (alternate || credential?.skipped) {
            const { credential: minted } = await provisionSellerLogin(gap.sellerId, loginEmail);
            onBoardChanged();
            if (minted?.email) {
              onReady({
                email: minted.email,
                password: minted.temporaryPassword ?? undefined,
                role: "SELLER",
                shopName: gap.shopName ?? gap.ownerName,
                phone: gap.contactPhone,
                mustChange: minted.created,
              });
              onOpenChange(false);
              return;
            }
            setOverride(overridable(minted ?? credential));
            setError(
              minted?.reason ??
                credential?.reason ??
                "Seller approved, but no login was created. Try another login email.",
            );
            return;
          }
          setOverride(overridable(credential));
          setError(credential?.reason ?? "Seller approved, but no login was created.");
          return;
        }
        const { credential } = await provisionSellerLogin(gap.sellerId, loginEmail);
        onBoardChanged();
        if (credential?.email) {
          onReady({
            email: credential.email,
            password: credential.temporaryPassword ?? undefined,
            role: "SELLER",
            shopName: gap.shopName ?? gap.ownerName,
            phone: gap.contactPhone,
            mustChange: credential.created,
          });
          onOpenChange(false);
          return;
        }
        setOverride(overridable(credential));
        setError(gap.loginBlockReason ?? "No login was created. Try another login email.");
        return;
      }

      const created = await createPortalCredential({
        email: email.trim(),
        name: name.trim(),
        role: "DISTRICT_ADMIN",
        districtCode,
        password,
        forceChange,
      });
      onBoardChanged();
      onReady({
        email: created.email,
        password,
        role: created.role,
        mustChange: created.mustChange,
      });
      onOpenChange(false);
    } catch (err) {
      if (err instanceof ApiError && err.code === "login_skipped") {
        // A refusal is not a bug: the reason is the fix (an address that already has a login), and
        // another seller's login is additionally one click away from being reassigned here.
        setError(err.message);
        setOverride(err.conflictingRole === "SELLER");
        onBoardChanged();
        return;
      }
      const conflict = districtAdminConflictMessage(err);
      setError(
        err instanceof ApiError
          ? conflict.message
          : err instanceof Error
            ? err.message
            : "Could not create the credential.",
      );
    } finally {
      setBusy(false);
    }
  }

  // The override the refusal offers: reassign that login to this seller and reset its password, then
  // hand the fresh credential over in the ready dialog. The email stays editable for a new address.
  async function overrideAndReset() {
    const gap = picked;
    if (!gap) return;
    setBusy(true);
    setError(null);
    try {
      const { credential } = await provisionSellerLogin(gap.sellerId, email.trim(), true);
      onBoardChanged();
      if (credential?.email) {
        setOverride(false);
        onReady({
          email: credential.email,
          password: credential.temporaryPassword ?? undefined,
          role: "SELLER",
          shopName: gap.shopName ?? gap.ownerName,
          phone: gap.contactPhone,
          mustChange: true,
        });
        onOpenChange(false);
        return;
      }
      setOverride(overridable(credential));
      setError(credential?.reason ?? "No login was reassigned. Try another login email.");
    } catch (err) {
      onBoardChanged();
      if (err instanceof ApiError && err.code === "login_skipped") {
        setError(err.message);
        setOverride(err.conflictingRole === "SELLER");
        return;
      }
      setError(err instanceof Error ? err.message : "Could not reassign the login. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="w-full sm:max-w-md">
        <SheetHeader>
          <SheetTitle>Create credential</SheetTitle>
          <SheetDescription>
            A seller login is minted from their approved account; a district-admin login is issued
            here with a temporary password.
          </SheetDescription>
        </SheetHeader>
        <div className="space-y-4 px-4 pb-6">
          <div className="space-y-1.5">
            <div className="flex items-center gap-1.5">
              <Label>Role</Label>
              <ComponentHelp id="role-select" label="About the credential role" />
            </div>
            <div className="flex gap-2">
              {(["SELLER", "DISTRICT_ADMIN"] as const).map((value) => (
                <Button
                  key={value}
                  type="button"
                  size="sm"
                  variant={role === value ? "default" : "outline"}
                  onClick={() => setRole(value)}
                >
                  {value === "SELLER" ? "Seller" : "District admin"}
                </Button>
              ))}
            </div>
          </div>

          {role === "SELLER" ? (
            <div className="space-y-1.5">
              <Label>Seller with no login</Label>
              <Combobox
                value={sellerId}
                onChange={setSellerId}
                options={sellerOptions}
                placeholder="Pick a seller"
                searchPlaceholder="Search shop, owner or phone…"
                emptyText="Every seller on this board already has a login."
                className="w-full"
              />
              {picked?.credentialState === "AWAITING_APPROVAL" ? (
                <p className="text-[11px] text-muted-foreground">
                  Still awaiting approval — creating the login approves the seller first.
                </p>
              ) : picked?.loginBlockReason ? (
                <p className="text-[11px] text-muted-foreground">
                  Last attempt was skipped: {picked.loginBlockReason}. An alternate login email fixes
                  an address that already belongs to another portal login.
                </p>
              ) : null}
            </div>
          ) : (
            <div className="space-y-1.5">
              <Label>District</Label>
              <Combobox
                value={districtCode}
                onChange={setDistrictCode}
                options={districtOptions}
                placeholder="Pick a district"
                searchPlaceholder="Search district or code…"
                emptyText="No district matches."
                className="w-full"
              />
            </div>
          )}

          {role === "DISTRICT_ADMIN" ? (
            <div className="space-y-1.5">
              <Label htmlFor="cred-name">Name</Label>
              <Input
                id="cred-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Operations lead"
              />
            </div>
          ) : null}

          <div className="space-y-1.5">
            <Label htmlFor="cred-email">
              {role === "SELLER" ? "Login email" : "Email"}
            </Label>
            <Input
              id="cred-email"
              type="email"
              value={email}
              onChange={(e) => {
                // A new address is a new mint, so the refusal (and its override) no longer applies.
                setEmail(e.target.value);
                setError(null);
                setOverride(false);
              }}
              placeholder="partner@example.com"
            />
            <p className="text-[11px] text-muted-foreground">
              {role === "SELLER"
                ? "Must be unique across portal logins. Edit email or override an existing seller login."
                : "This is the address the admin signs in with."}
            </p>
          </div>

          {role === "DISTRICT_ADMIN" ? (
            <>
              <div className="space-y-1.5">
                <Label htmlFor="cred-password">Temporary password</Label>
                <div className="flex gap-2">
                  <Input
                    id="cred-password"
                    className="num"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                  />
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setPassword(generatePassword())}
                  >
                    Regenerate
                  </Button>
                </div>
                <p className="text-[11px] text-muted-foreground">
                  At least {MIN_PASSWORD} characters. It is stored encrypted, so View shows it again.
                </p>
              </div>
              <div className="flex items-start gap-2">
                <label className="flex items-start gap-2.5 text-[13px]">
                  <Checkbox
                    className="mt-0.5"
                    checked={forceChange}
                    onCheckedChange={(checked) => setForceChange(checked === true)}
                  />
                  <span>
                    Require a password change on first sign-in
                    <span className="block text-[11px] text-muted-foreground">
                      Uncheck to activate this password immediately.
                    </span>
                  </span>
                </label>
                <ComponentHelp
                  id="force-change"
                  label="About forcing a password change"
                  className="mt-0.5"
                />
              </div>
            </>
          ) : null}

          {error ? (
            <div className="space-y-2 rounded-md border border-border bg-muted/50 p-3">
              <p className="text-[12px] text-muted-foreground">{error}</p>
              {override ? (
                <>
                  <p className="text-[11px] text-muted-foreground">
                    That login belongs to another seller. Overriding reassigns it to this seller and
                    resets its password — the other seller loses it and needs a new login.
                  </p>
                  <Button size="sm" disabled={busy} onClick={() => void overrideAndReset()}>
                    {busy ? "Overriding…" : "Override & Reset Login for This Seller"}
                  </Button>
                </>
              ) : null}
            </div>
          ) : null}

          <div className="flex items-center justify-end gap-2">
            <Button variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button disabled={!valid || busy} onClick={() => void submit()}>
              {busy
                ? "Creating…"
                : picked?.credentialState === "AWAITING_APPROVAL" && role === "SELLER"
                  ? "Approve & create login"
                  : "Create credential"}
            </Button>
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}
