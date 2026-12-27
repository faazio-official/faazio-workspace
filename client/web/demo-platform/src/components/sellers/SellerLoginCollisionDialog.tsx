"use client";
// The login-email collision an approval meets, and its three explicit fixes (0209).
//
// A second application whose contact email already owns another seller's portal login can never mint a
// sign-in of its own. Approving it anyway leaves an ACTIVE seller with a SKIPPED login — the stranded
// row the credentials board has to clean up by hand. The gateway now refuses that approval with
// `login_email_conflict`, naming the account that holds the address, so this dialog shows the account
// and the three ways out: merge the shop into it (recommended — the merchant keeps the ONE sign-in
// they already have), activate on a different address, or transfer that login here after a
// confirmation. Nothing is changed until one of them is chosen.
import { useEffect, useState } from "react";
import { AlertTriangle, ArrowRightLeft, KeyRound } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ApiError } from "@/lib/api/http";
import { mergeSellerInto, provisionSellerLogin, setSellerStatus } from "@/lib/api";
import type { LoginEmailCollision } from "@/lib/api";
import type { SellerLoginCredential, SellerRecord } from "@/data/types";

/**
 * How the retry lands: an approval (the row is still in review, so it activates first) or a recovery
 * (the row is already ACTIVE with a SKIPPED login, so it mints the credential on its own).
 */
export type LoginCollisionMode = "approve" | "recover";

export function SellerLoginCollisionDialog({
  seller,
  collision,
  mode,
  open,
  onOpenChange,
  onResolved,
  onMerged,
  onCredential,
}: {
  seller: SellerRecord | null;
  collision: LoginEmailCollision | null;
  mode: LoginCollisionMode;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called after a fix landed, so the caller re-reads the seller roster. */
  onResolved?: (() => void) | undefined;
  /**
   * Called after the merge landed: the source seller is retired, so a detail page navigates
   * back to the list instead of re-reading the retired seller.
   */
  onMerged?: (() => void) | undefined;
  /** Called with the credential a retry minted, so the caller can show it once. */
  onCredential?: ((credential: SellerLoginCredential) => void) | undefined;
}) {
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState<"merge" | "email" | "transfer" | null>(null);
  // The transfer is destructive for the account that loses the login, so it stays behind a second,
  // explicit confirmation inside this dialog instead of firing on the first click.
  const [confirmTransfer, setConfirmTransfer] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setEmail("");
    setBusy(null);
    setConfirmTransfer(false);
    setError(null);
  }, [open, seller?.sellerId, collision?.existingSellerId]);

  const target = collision?.existingBusinessName || "the existing account";
  const shops = collision?.existingStoreCount ?? 0;

  async function merge() {
    if (!seller || !collision?.existingSellerId) return;
    setBusy("merge");
    setError(null);
    try {
      const merged = await mergeSellerInto(seller.sellerId, collision.existingSellerId);
      toast.success(
        `${merged.storeIds.length} shop${merged.storeIds.length === 1 ? "" : "s"} moved to ${target}`,
        {
          description: `${target} now runs ${merged.targetStoreCount} shop${
            merged.targetStoreCount === 1 ? "" : "s"
          } under one login — the merchant signs in there.`,
        },
      );
      if (onMerged) onMerged();
      else onResolved?.();
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not merge the shop.");
    } finally {
      setBusy(null);
    }
  }

  async function retryWithEmail() {
    if (!seller) return;
    const alternate = email.trim();
    if (!alternate) return;
    setBusy("email");
    setError(null);
    try {
      const credential =
        mode === "approve"
          ? await setSellerStatus(
              seller.sellerId,
              "ACTIVE",
              "Super admin override: activated on an alternate login email",
              alternate,
            )
          : (await provisionSellerLogin(seller.sellerId, alternate)).credential ?? null;
      if (credential?.email) onCredential?.(credential);
      toast.success("Seller activated with an alternate login email");
      onResolved?.();
      onOpenChange(false);
    } catch (err) {
      // The same refusal for the new address (it is taken too) is re-read, never swallowed.
      setError(
        err instanceof ApiError ? err.message : "Could not activate on that login email.",
      );
    } finally {
      setBusy(null);
    }
  }

  async function transfer() {
    if (!seller) return;
    setBusy("transfer");
    setError(null);
    try {
      const credential =
        mode === "approve"
          ? await setSellerStatus(
              seller.sellerId,
              "ACTIVE",
              "Super admin override: transferred the existing login",
              "",
              { forceOverride: true },
            )
          : (await provisionSellerLogin(seller.sellerId, "", true)).credential ?? null;
      if (credential?.email) onCredential?.(credential);
      toast.success("Login transferred — share the temporary password once.");
      onResolved?.();
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not transfer the login.");
    } finally {
      setBusy(null);
      setConfirmTransfer(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <AlertTriangle aria-hidden className="size-4 text-warning" />
            Login email already in use
          </DialogTitle>
          <DialogDescription>
            {collision?.existingEmail || seller?.contactEmail || "This address"} already belongs to a
            portal login. {seller?.shopName ?? "This seller"} cannot be approved with it as it stands:
            the account would be live with nothing to sign in with.
          </DialogDescription>
        </DialogHeader>

        <div className="rounded-md border border-warning/40 bg-warning/10 p-3 text-[12px]">
          <p className="font-semibold text-foreground">{target}</p>
          <p className="mt-0.5 text-muted-foreground">
            {shops} shop{shops === 1 ? "" : "s"} today · signs in with{" "}
            <span className="num">{collision?.existingEmail || "that address"}</span>
          </p>
          <p className="mt-1 text-muted-foreground">
            One login can run several Mart, Food or Pharma shops, so the shop below does not need its
            own credential.
          </p>
        </div>

        {error ? (
          <p role="alert" className="text-[12px] font-medium text-destructive">
            {error}
          </p>
        ) : null}

        <div className="space-y-3">
          <div className="rounded-md border border-border p-3">
            <p className="text-[13px] font-semibold">Merge the shop into {target}</p>
            <p className="mt-1 text-[12px] text-muted-foreground">
              Recommended. The shop moves under the login that already exists, where the merchant finds
              it in the Store Switcher, and this application is retired. No password changes hands.
            </p>
            <Button
              size="sm"
              className="mt-2 gap-1.5"
              disabled={busy != null || !collision?.existingSellerId}
              onClick={() => void merge()}
            >
              <ArrowRightLeft aria-hidden className="size-3.5" />
              {busy === "merge" ? "Merging…" : "Merge store into existing account"}
            </Button>
          </div>

          <div className="rounded-md border border-border p-3">
            <Label htmlFor="collision-login-email" className="text-[13px] font-semibold">
              Use a different login email
            </Label>
            <p className="mt-1 text-[12px] text-muted-foreground">
              Activates this seller on an address that has no login yet. The seller&apos;s contact
              email on the account is not changed.
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <Input
                id="collision-login-email"
                type="email"
                className="num h-9 w-64"
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  setError(null);
                }}
                placeholder="partner@example.com"
              />
              <Button
                size="sm"
                variant="outline"
                disabled={busy != null || !email.trim()}
                onClick={() => void retryWithEmail()}
              >
                {busy === "email" ? "Activating…" : "Activate with this email"}
              </Button>
            </div>
          </div>

          <div className="rounded-md border border-destructive/40 bg-destructive/5 p-3">
            <p className="flex items-center gap-1.5 text-[13px] font-semibold">
              <KeyRound aria-hidden className="size-3.5" />
              Transfer that login to this seller
            </p>
            <p className="mt-1 text-[12px] text-muted-foreground">
              The credential is repointed here and its password is reset. {target} loses its sign-in and
              needs a new one — only when that older account is abandoned.
            </p>
            {confirmTransfer ? (
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  variant="destructive"
                  disabled={busy != null}
                  onClick={() => void transfer()}
                >
                  {busy === "transfer" ? "Transferring…" : "Yes, transfer the login"}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy != null}
                  onClick={() => setConfirmTransfer(false)}
                >
                  Cancel
                </Button>
              </div>
            ) : (
              <Button
                size="sm"
                variant="outline"
                className="mt-2 border-destructive/50 text-destructive hover:bg-destructive/10"
                disabled={busy != null || !collision?.existingSellerId}
                onClick={() => setConfirmTransfer(true)}
              >
                Transfer login to this seller
              </Button>
            )}
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy != null}>
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
