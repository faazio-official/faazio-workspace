"use client";
// One-click retry of a seller's portal login (0209). The approval auto-provisions the login, and it is
// deliberately best-effort: a missing/invalid contact email, or one that already belongs to another
// portal login, only skips the provisioning — the seller is still approved. Without this sheet that
// seller is ACTIVE with nothing to sign in with, so it re-runs the provisioner (optionally with an
// alternate login email) and hands the one-time credential over in the same place.
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { SellerCredentialCard } from "@/components/patterns/SellerCredentialCard";
import { ApiError } from "@/lib/api/http";
import { provisionSellerLogin } from "@/lib/api";
import type { SellerLoginCredential } from "@/data/types";

/** The account facts the sheet needs — a credential row, a seller row, or an un-provisioned gap row. */
export interface SellerLoginProvisionTarget {
  sellerId: string;
  shopName?: string | undefined;
  contactEmail?: string | undefined;
  phone?: string | undefined;
  /** The exact verdict the last provisioning attempt recorded (0209), e.g. "Email already in use". */
  loginBlockReason?: string | undefined;
}

export function SellerLoginProvisionSheet({
  seller,
  open,
  onOpenChange,
  onProvisioned,
}: {
  seller: SellerLoginProvisionTarget | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called after a verdict landed (provisioned or refused), so the caller re-reads its board. */
  onProvisioned?: (() => void) | undefined;
}) {
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [issued, setIssued] = useState<SellerLoginCredential | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Set only when the refusal is another seller's login, so the warning can offer the override that
  // reassigns and resets it. A different address drops it again: it no longer applies.
  const [override, setOverride] = useState(false);

  // A sheet reopened for another seller starts from that seller's own address, never the last one.
  useEffect(() => {
    if (!open) return;
    setEmail(seller?.contactEmail ?? "");
    setIssued(null);
    setError(null);
    setOverride(false);
  }, [open, seller?.sellerId, seller?.contactEmail]);

  async function submit() {
    if (!seller) return;
    setBusy(true);
    setError(null);
    setOverride(false);
    try {
      const { credential } = await provisionSellerLogin(seller.sellerId, email);
      if (credential?.email) {
        setIssued(credential);
        toast.success(
          credential.temporaryPassword
            ? "Login provisioned — share the temporary password once."
            : "Login provisioned — an existing login was reused.",
        );
        onProvisioned?.();
        return;
      }
      // The provisioner answered without a credential: the verdict is recorded, so the board re-reads.
      setOverride(Boolean(credential?.existingUserId));
      setError(seller.loginBlockReason || "No login was created. Try an alternate login email.");
      onProvisioned?.();
    } catch (err) {
      if (err instanceof ApiError && err.code === "login_skipped") {
        // A refusal is not a bug: the reason is the fix (an email that already has a login), and
        // another seller's login is additionally one click away from being reassigned here.
        setError(err.message);
        setOverride(err.conflictingRole === "SELLER");
        onProvisioned?.();
      } else {
        toast.error("Could not provision the login", {
          description: err instanceof Error ? err.message : undefined,
        });
      }
    } finally {
      setBusy(false);
    }
  }

  // The override the refusal offers: reassign that login to this seller and reset its password, so
  // the fresh credential is handed over in the same card as a normal provisioning.
  async function overrideLogin() {
    if (!seller) return;
    setBusy(true);
    setError(null);
    try {
      const { credential } = await provisionSellerLogin(seller.sellerId, email.trim(), true);
      onProvisioned?.();
      if (credential?.email) {
        setOverride(false);
        setIssued(credential);
        toast.success("Login reassigned — share the temporary password once.");
        return;
      }
      setOverride(Boolean(credential?.existingUserId));
      setError(credential?.reason || "No login was reassigned. Try an alternate login email.");
    } catch (err) {
      if (err instanceof ApiError && err.code === "login_skipped") {
        setError(err.message);
        setOverride(err.conflictingRole === "SELLER");
      } else {
        toast.error("Could not reassign the login", {
          description: err instanceof Error ? err.message : undefined,
        });
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="w-full sm:max-w-md">
        <SheetHeader>
          <SheetTitle>Provision a login for {seller?.shopName ?? "this seller"}</SheetTitle>
          <SheetDescription>
            Re-runs the approval provisioner. The credential is shown once — the password is never stored
            in the clear.
          </SheetDescription>
        </SheetHeader>
        <div className="space-y-4 px-4 pb-6">
          {issued ? (
            <SellerCredentialCard
              credential={issued}
              shopName={seller?.shopName}
              phone={seller?.phone}
            />
          ) : (
            <>
              {seller?.loginBlockReason ? (
                <p className="rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-[12px]">
                  Last attempt was skipped: {seller.loginBlockReason}. An alternate login email fixes an
                  address that already belongs to another portal login.
                </p>
              ) : null}
              <div className="space-y-1.5">
                <Label htmlFor="provision-email">Login email</Label>
                <Input
                  id="provision-email"
                  type="email"
                  className="num"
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
                  Defaults to contact email. Edit to assign a different login email.
                </p>
              </div>
              {error ? (
                <div className="space-y-2 rounded-md border border-border bg-muted/50 p-3">
                  <p className="text-[12px] text-muted-foreground">{error}</p>
                  {override ? (
                    <>
                      <p className="text-[11px] text-muted-foreground">
                        That login belongs to another seller. Overriding reassigns it to this seller
                        and resets its password — the other seller loses it and needs a new login.
                      </p>
                      <Button size="sm" disabled={busy} onClick={() => void overrideLogin()}>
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
                <Button disabled={busy} onClick={() => void submit()}>
                  {busy ? "Provisioning…" : "Provision login"}
                </Button>
              </div>
            </>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
