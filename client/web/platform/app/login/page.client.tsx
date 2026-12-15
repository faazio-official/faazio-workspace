"use client";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Eye, EyeOff, Lock, Mail, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { signIn, signOut, signOutAll } from "@/lib/api";
import { hydrateFromGateway } from "@/lib/api/sync";
import { fetchPortalStatus, logPortalError, portalErrorMessage, type PortalStatus } from "@/lib/portal/auth";
import {
  activeAccount,
  findSavedAccountByEmail,
  MAX_ACCOUNTS,
  readAccounts,
  switchAccount,
  type SavedAccount,
} from "@/lib/portal/accountSlots";
import { homeFor, ROLE_LABEL } from "@/lib/auth/permissions";
import { isBlockedInNativeSellerApp } from "@/lib/appContext";
import { config } from "@/lib/config";
import { useHydrated } from "@/lib/hooks/useHydrated";
import { useSession, useSessionStatus } from "@/lib/hooks/useSession";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { OfflineState } from "@/components/patterns/OfflineState";
import { FaazioWordmark } from "@/components/brand/FaazioWordmark";

type DiagnosticCode = "not_configured" | "gateway_unreachable" | "portal_auth_unavailable";
interface Diagnostic {
  code: DiagnosticCode;
  message: string;
}

function diagnosticCopy(status: PortalStatus): Diagnostic | null {
  if (!status.portalEnabled) {
    return {
      code: "not_configured",
      message: "This portal build has no gateway URL — rebuild/redeploy with NEXT_PUBLIC_GATEWAY_URL.",
    };
  }
  if (!status.gatewayReachable) {
    return {
      code: "gateway_unreachable",
      message: `The gateway (${status.gatewayBaseHost || "unknown host"}) is unreachable. Check your connection and try again.`,
    };
  }
  if (status.gatewayAuth === "portal_auth_unavailable") {
    return {
      code: "portal_auth_unavailable",
      message: "Gateway auth is not configured — set PORTAL_JWT_SECRET on Render, then retry.",
    };
  }
  return null;
}

const NEXT_KEY = "faazio.next";

/** How long the "Restoring your session..." skeleton may hold before the form paints instead.
 *  `restorePortalSession()` can take ~10 s (two `/me` attempts with 5 s upstream timeouts), and a
 *  returning seller must never sit on a skeleton with no form and no error. */
const RESTORE_SKELETON_CAP_MS = 3000;

/** How long the post-sign-in redirect hold may look like it is "about to navigate" before the form
 *  returns with the live session's banner and a way out (`Continue to dashboard` / sign out). */
const REDIRECT_SKELETON_CAP_MS = RESTORE_SKELETON_CAP_MS;

/** Cap on the post-sign-in prefetch: a slow gateway sweep must never hold the redirect skeleton. */
const HYDRATE_TIMEOUT_MS = 5000;

/** The seller app is seller-only. A rejected role sees the same copy as a bad password so the app
 *  never reveals that the credentials were valid-but-admin. */
const INVALID_CREDENTIALS = "Invalid email or password.";

/** Only allow an internal absolute path (guards /login?next= against open redirects).
 *  A target that resolves back to /login is rejected too: signing in would otherwise navigate the
 *  just-authenticated user straight back to the form (cookies set, toast shown, still "logged out"
 *  until a manual reload), which is the classic `/login?next=/login` trap. */
function safeNext(raw: string | null): string {
  if (!raw) return "";
  if (!raw.startsWith("/") || raw.startsWith("//")) return "";
  const path = raw.split(/[?#]/)[0] ?? "";
  if (path === "/login" || path.startsWith("/login/")) return "";
  return raw;
}

/** The deep link a seller/admin attempted before being bounced to /login (query param, else a
 *  stashed hint from a forced password-rotation round-trip). Never a token — only a path. */
function initialNext(): string {
  if (typeof window === "undefined") return "";
  return safeNext(new URLSearchParams(window.location.search).get("next")) ||
    safeNext(window.sessionStorage.getItem(NEXT_KEY));
}

/** Post-sign-in prefetch, bounded: the login already succeeded (the HttpOnly cookies are set and the
 *  session is in the store), so a stalled hydration sweep must never hold the redirect hostage. */
function hydrateWithTimeout(): Promise<void> {
  return Promise.race([
    hydrateFromGateway().then(() => undefined),
    new Promise<void>((resolve) => setTimeout(resolve, HYDRATE_TIMEOUT_MS)),
  ]);
}

function LoginPage() {
  const router = useRouter();
  const params = useSearchParams();
  const hydrated = useHydrated();
  const session = useSession();
  const sessionStatus = useSessionStatus();
  // `?mode=add` is the account switcher's "add another account": it must not bounce an already
  // signed-in seller away, and it keeps the current shop on screen behind a Back link.
  const addMode = params.get("mode") === "add";
  // `?session_reset=1` is set by the bounce-loop breaker in `http.ts` once it cleared every stale
  // HttpOnly slot cookie server-side: drop the deep link that looped and stay signed out.
  const sessionReset = params.get("session_reset") === "1";
  const slotParam = Number.parseInt(params.get("slot") ?? "", 10);
  const targetSlot =
    Number.isInteger(slotParam) && slotParam >= 0 && slotParam < MAX_ACCOUNTS ? slotParam : null;
  const emailParam = params.get("email")?.trim() ?? "";
  const [backShop, setBackShop] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [remember, setRemember] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [diagnostic, setDiagnostic] = useState<Diagnostic | null>(null);
  const [statusBusy, setStatusBusy] = useState(false);
  const [switching, setSwitching] = useState(false);
  /**
   * The saved card already holding the email being typed. Adding a second card for it would be a
   * duplicate session (one seller signed in twice), so the form offers the switch instead.
   */
  const [duplicate, setDuplicate] = useState<SavedAccount | null>(null);
  /** `mode=add&slot=n` re-authenticates that card, so a dead one there is not a duplicate. */
  const [reauthenticating, setReauthenticating] = useState(false);
  const submittedRef = useRef(false);

  // Read the active account's shop name and the prefilled email after mount: both come from
  // localStorage / the URL, which must never disagree with the server-rendered form.
  useEffect(() => {
    setBackShop(activeAccount()?.shopName ?? "");
  }, []);
  useEffect(() => {
    if (emailParam) setEmail(emailParam);
  }, [emailParam]);
  useEffect(() => {
    setReauthenticating(
      targetSlot !== null && readAccounts().find((a) => a.slot === targetSlot)?.expired === true,
    );
  }, [targetSlot]);

  // Check as the seller types, so the duplicate is visible before the password is even entered.
  useEffect(() => {
    if (!addMode || reauthenticating || !email.trim()) {
      setDuplicate(null);
      return;
    }
    setDuplicate(findSavedAccountByEmail(email));
  }, [addMode, reauthenticating, email]);

  const checkStatus = useCallback(async () => {
    setStatusBusy(true);
    try {
      const status = await fetchPortalStatus();
      setDiagnostic(status ? diagnosticCopy(status) : null);
    } finally {
      setStatusBusy(false);
    }
  }, []);

  useEffect(() => {
    void checkStatus();
  }, [checkStatus]);

  // Returning users (e.g. the seller app re-opening on /login with a live cookie) skip the form.
  // In `?mode=add` a live session is expected: the form is the point, never a redirect.
  useEffect(() => {
    if (sessionReset || addMode || !hydrated || submittedRef.current || !session) return;
    // A stale non-seller cookie inside the seller app (e.g. from before this guard shipped): clear
    // it and stay on the seller sign-in rather than bouncing to a blocked admin route.
    if (isBlockedInNativeSellerApp(session.role)) {
      submittedRef.current = true;
      void signOut().finally(() => {
        submittedRef.current = false;
        setError(INVALID_CREDENTIALS);
      });
      return;
    }
    const target =
      session.mustChange && session.role !== "SUPER_ADMIN"
        ? "/security"
        : initialNext() || homeFor(session.role);
    router.replace(target);
  }, [sessionReset, addMode, hydrated, session, router]);

  async function submit(nextEmail: string, nextPassword: string) {
    // A second card for an account already signed in is the duplicate this form refuses to create:
    // the switch above is the only way forward (or type another email).
    const onFile = addMode && !reauthenticating ? findSavedAccountByEmail(nextEmail) : null;
    if (onFile) {
      setDuplicate(onFile);
      return;
    }
    submittedRef.current = true;
    setBusy(true);
    setError(null);
    try {
      const result = await signIn(
        nextEmail,
        nextPassword,
        remember,
        addMode ? { addAccount: true, slot: targetSlot ?? undefined } : {},
      );
      const user = result.user;
      // The seller app never accepts an admin session: sign straight back out (clears the HttpOnly
      // cookies) and show the generic bad-credentials copy — no role disclosure. The web portal is
      // unaffected (isBlockedInNativeSellerApp is false without `window.__faazio`).
      if (isBlockedInNativeSellerApp(user.role)) {
        await signOut();
        submittedRef.current = false;
        setError(INVALID_CREDENTIALS);
        return;
      }
      if (result.alreadyLoggedIn) {
        // The login route found this seller already signed in and replaced that slot's tokens: say
        // so and land on the console, never on a second card or a second slot.
        if (typeof window !== "undefined") {
          window.sessionStorage.removeItem(NEXT_KEY);
        }
        await hydrateWithTimeout();
        toast.success("Already logged in to this account — switched to your active session.");
        // A full navigation, not a route push: every cache and store slice in memory belongs to the
        // account that was showing, so only a fresh boot guarantees none of it survives the switch.
        window.location.assign("/seller");
        return;
      }
      const next = initialNext();
      if (user.mustChange && user.role !== "SUPER_ADMIN") {
        // Temporary password: rotate at /security first, then finish the deep link on re-sign-in.
        if (typeof window !== "undefined") {
          window.sessionStorage.setItem(NEXT_KEY, next || homeFor(user.role));
        }
        toast.success("Signed in — change your temporary password to continue.");
        router.push("/security");
        return;
      }
      if (typeof window !== "undefined") {
        window.sessionStorage.removeItem(NEXT_KEY);
      }
      await hydrateWithTimeout();
      toast.success(`Signed in as ${ROLE_LABEL[user.role]}`);
      // `assign`, not `replace`: the console boots from scratch as the account that just signed in, so
      // no slice of the previous one (its shops, its chosen store) can be left in memory — that stale
      // scope is what showed an added account the previous seller's store.
      // `replace` semantics are kept: Back cannot land the freshly-signed-in user on the form again,
      // and an added account always lands on its own console, never on the previous account's deep link.
      window.location.assign(addMode ? "/seller" : next || homeFor(user.role));
    } catch (err) {
      submittedRef.current = false;
      // The form gets the friendly copy; the full verdict (code, status, message and the gateway
      // `requestId`) goes to the console, so a reported ref matches the gateway's own log line.
      logPortalError("portal-login", err);
      setError(portalErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  // A returning user lands on /login while `restoreSession()` is still talking to the gateway. Until
  // it resolves ("unknown") — and while the redirect effect above is navigating away — hold a branded
  // loading state instead of painting the form, so a signed-in user never sees a login flash. A
  // genuine "signed-out" (or "reconnecting", which the RemoteStatus banner/offline state covers)
  // shows the form so a truly logged-out user is never stuck behind a skeleton. BOTH holds are
  // capped: a slow or dead gateway paints the form (with the diagnostic banner) after a few seconds,
  // and the redirect effect still bounces a signed-in user to their console the moment restore lands.
  //
  // Every hook runs before the `gateway_unreachable` early return below: registering `useState` /
  // `useEffect` only on the non-offline render panics React ("Rendered fewer hooks than expected")
  // exactly when the offline fallback is the thing the user needs.
  const restorePending = !hydrated || (session === null && sessionStatus === "unknown");
  const [restoreTimedOut, setRestoreTimedOut] = useState(false);
  useEffect(() => {
    if (!restorePending) {
      setRestoreTimedOut(false);
      return;
    }
    const timer = setTimeout(() => setRestoreTimedOut(true), RESTORE_SKELETON_CAP_MS);
    return () => clearTimeout(timer);
  }, [restorePending]);
  const restoringSession = restorePending && !restoreTimedOut;

  // A live session must never see the form — except in `?mode=add`, where the form is the point.
  // `submit()` sets the session and the redirect effect then navigates away; if that navigation is
  // ever a no-op (e.g. a bounce loop that keeps re-401ing the deep link) the user would sit on a
  // skeleton they already submitted — signed in, still "logged out" on screen — until a manual
  // reload. The hold is capped like the restore hold, and after the cap the form returns with a
  // banner naming the live session plus "Continue to dashboard" / "Sign out all accounts".
  const redirectPending = session !== null && !addMode && !sessionReset;
  const [redirectTimedOut, setRedirectTimedOut] = useState(false);
  useEffect(() => {
    if (!redirectPending) {
      setRedirectTimedOut(false);
      return;
    }
    const timer = setTimeout(() => setRedirectTimedOut(true), REDIRECT_SKELETON_CAP_MS);
    return () => clearTimeout(timer);
  }, [redirectPending]);

  // `?session_reset=1` comes from the bounce-loop breaker in `http.ts`: it already cleared the stale
  // HttpOnly slot cookies server-side, so drop the deep link that looped and make sure no restored
  // session survives the reset.
  const [resettingSession, setResettingSession] = useState(false);
  useEffect(() => {
    if (!sessionReset) return;
    if (typeof window !== "undefined") window.sessionStorage.removeItem(NEXT_KEY);
    if (session === null) return;
    setResettingSession(true);
    void signOutAll()
      .catch(() => undefined)
      .finally(() => setResettingSession(false));
  }, [sessionReset, session]);

  /** Server-side "sign out every account", reachable from the skeleton: clears the HttpOnly slot
   *  cookies JavaScript cannot touch, then lands on a clean form. */
  function resetSession(): void {
    void signOutAll()
      .catch(() => undefined)
      .finally(() => {
        window.location.assign("/login");
      });
  }

  /** The deep link a signed-in user should land on (mirrors the redirect effect's target). */
  function continueToDashboard(): void {
    if (!session) return;
    const target =
      session.mustChange && session.role !== "SUPER_ADMIN"
        ? "/security"
        : initialNext() || homeFor(session.role);
    window.location.assign(target);
  }

  if (diagnostic?.code === "gateway_unreachable") {
    return (
      <OfflineState
        title="No internet connection"
        message={diagnostic.message}
        busy={statusBusy}
        onRetry={() => void checkStatus()}
      />
    );
  }

  // A failure after `signIn()` (the session is in the store, the redirect never landed) also drops
  // the skeleton: the error belongs on the form, next to a banner naming the live session.
  const redirecting = redirectPending && !redirectTimedOut && !error;
  if (restoringSession || redirecting) {
    return (
      <div className="relative flex min-h-screen items-center justify-center overflow-hidden bg-background px-4 py-10">
        <div className="relative w-full max-w-[420px]">
          <div role="status" aria-live="polite">
            <div className="space-y-4 rounded-[28px] border border-border/60 bg-card p-6 shadow-lift sm:p-7">
              <FaazioWordmark className="h-[22px] w-auto text-primary" />
              <span className="sr-only">Restoring your session...</span>
              <div className="space-y-1.5" aria-hidden="true">
                <Skeleton className="h-3 w-24" />
                <Skeleton className="h-10 w-full" />
              </div>
              <div className="space-y-1.5" aria-hidden="true">
                <Skeleton className="h-3 w-20" />
                <Skeleton className="h-10 w-full" />
              </div>
              <Skeleton className="h-10 w-full" aria-hidden="true" />
            </div>
          </div>
          <button
            type="button"
            onClick={resetSession}
            className="mt-4 block w-full text-center text-[12px] font-medium text-muted-foreground underline-offset-2 transition-colors hover:text-foreground hover:underline"
          >
            Taking too long? Sign out and reset session
          </button>
        </div>
      </div>
    );
  }

  // The form is showing while a session exists: only reachable once the redirect hold timed out or
  // `signIn()` failed after storing the session, so the banner says who is signed in and offers out.
  const stalledSession = session !== null && !addMode && !sessionReset;

  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden bg-background px-4 py-10">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -right-32 -top-40 size-[420px] rounded-full border-[36px] border-primary/[0.06] sm:-right-24 sm:-top-32"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -bottom-48 -left-40 size-[480px] rounded-full border-[48px] border-primary/[0.05] sm:-bottom-40 sm:-left-32"
      />

      <div className="relative w-full max-w-[420px]">
        <form
          className="space-y-4 rounded-[28px] border border-border/60 bg-card p-6 shadow-lift sm:p-7"
          onSubmit={(event) => {
            event.preventDefault();
            void submit(email, password);
          }}
        >
          <div>
            {addMode ? (
              <Link
                href="/seller"
                className="mb-4 inline-flex items-center gap-1 text-[12px] font-semibold text-muted-foreground transition-colors hover:text-foreground"
              >
                <ArrowLeft aria-hidden className="size-3.5" />
                Back to {backShop || "your shop"}
              </Link>
            ) : null}
            <FaazioWordmark className="h-[22px] w-auto text-primary" />
            <h1 className="mt-4 text-[26px] font-semibold leading-tight tracking-tight text-foreground">
              {addMode ? "Add seller account" : "Welcome back"}
            </h1>
            {addMode ? null : (
              <p className="mt-1 text-[14px] text-muted-foreground">Sign in to continue to Faazio</p>
            )}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="email">Work email</Label>
            <div className="relative">
              <Mail className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                id="email"
                type="email"
                autoComplete="username"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@faazio.com"
                className="h-10 border-input/60 bg-background pl-9"
              />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="password">Password</Label>
            <div className="relative">
              <Lock className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                id="password"
                type={passwordVisible ? "text" : "password"}
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Your password"
                className="h-10 border-input/60 bg-background pl-9 pr-10"
              />
              <button
                type="button"
                onClick={() => setPasswordVisible((value) => !value)}
                aria-label={passwordVisible ? "Hide password" : "Show password"}
                className="absolute right-2 top-1/2 grid size-7 -translate-y-1/2 place-items-center rounded-md text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                {passwordVisible ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
              </button>
            </div>
          </div>
          <div className="flex items-center gap-2.5">
            <Checkbox
              id="remember"
              checked={remember}
              onCheckedChange={(value) => setRemember(value !== false && value !== "indeterminate")}
            />
            <Label htmlFor="remember" className="cursor-pointer text-[13px] font-normal text-muted-foreground">
              Stay signed in on this device
            </Label>
          </div>
          {duplicate ? (
            <div
              role="status"
              className="space-y-2 rounded-xl border border-warning/40 bg-warning/10 px-3 py-2.5"
            >
              <p className="text-[12px] font-semibold text-warning">
                You are already logged in to this account.
              </p>
              <Button
                type="button"
                className="w-full"
                disabled={switching}
                onClick={() => {
                  setSwitching(true);
                  // `switchAccount` verifies that slot and lands on /seller; a dead refresh token
                  // sends the seller back here to re-enter its password instead.
                  void switchAccount(duplicate.slot).finally(() => setSwitching(false));
                }}
              >
                {switching ? "Switching..." : `Switch to ${duplicate.shopName || duplicate.email}`}
              </Button>
            </div>
          ) : null}
          {diagnostic ? (
            <p className="rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-[12px] text-warning">
              {diagnostic.message}
            </p>
          ) : null}
          {sessionReset ? (
            <p
              role="status"
              className="rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-[12px] text-warning"
            >
              Your previous session expired — please sign in again.
            </p>
          ) : null}
          {stalledSession ? (
            <div
              role="status"
              className="space-y-2 rounded-xl border border-border/60 bg-secondary/40 px-3 py-2.5"
            >
              <p className="text-[12px] text-muted-foreground">
                You are already signed in as{" "}
                <span className="font-semibold text-foreground">{session?.email}</span>.
              </p>
              <div className="flex gap-2">
                <Button type="button" className="flex-1" onClick={continueToDashboard}>
                  Continue to dashboard
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  className="flex-1"
                  onClick={() => void signOutAll().catch(() => undefined)}
                >
                  Sign out all accounts
                </Button>
              </div>
            </div>
          ) : null}
          {error ? <p className="text-[12px] text-destructive">{error}</p> : null}
          {duplicate ? null : (
            <Button type="submit" className="w-full" disabled={busy || resettingSession}>
              {busy ? "Signing in..." : "Sign in"}
              {busy ? null : <ArrowRight className="size-4" />}
            </Button>
          )}
          <p className="text-center text-[12px] leading-relaxed text-muted-foreground">
            By continuing, you agree to our{" "}
            <a
              href={config.termsUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="text-primary underline underline-offset-2"
            >
              Terms &amp; Conditions
            </a>{" "}
            and{" "}
            <a
              href={config.privacyUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="text-primary underline underline-offset-2"
            >
              Privacy Policy
            </a>
          </p>
        </form>

        <p className="mt-6 flex items-start justify-center gap-2 px-2 text-left text-[12px] leading-relaxed text-muted-foreground">
          <ShieldCheck className="mt-0.5 size-4 shrink-0" />
          <span>
            Access is issued by a Faazio superadmin. Ask them to reset your password if you are
            locked out.
          </span>
        </p>
      </div>
    </div>
  );
}

export default function LoginPageWrapper() {
  return (
    <Suspense fallback={null}>
      <LoginPage />
    </Suspense>
  );
}
