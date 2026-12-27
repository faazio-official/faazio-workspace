"use client";

import { useEffect, useState, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { TooltipProvider } from "@/components/ui/tooltip";
import { Toaster } from "@/components/ui/sonner";
import { ThemeProvider } from "@/lib/hooks/useTheme";
import { MotionProvider } from "@/components/motion/MotionProvider";
import { SeedModeBanner } from "@/components/patterns/SeedModeBanner";
import { OfflineGuard } from "@/components/layout/OfflineGuard";
import { restoreSession, refreshSessionAfterRotation, type SessionRestore } from "@/lib/api";
import { usePortalStore } from "@/lib/api/store";
import { onPortalSessionRefreshed } from "@/lib/portal/sessionEvents";
import { hydrateFromGateway } from "@/lib/api/sync";
import { PortalAutoRefresh, revalidatePortal } from "@/lib/api/revalidate";
import { notifyAuthResolved } from "@/lib/appContext";
import { armVisibilityRefresh } from "@/lib/portal/auth";
import { useDeploymentWatch } from "@/lib/portal/appVersion";
import { remoteConfigured } from "@/lib/config";

// Transient gateway failures (cold start / Cloudflare blip) never log the user out: the refresh
// cookie is still valid, so keep retrying — 1 s, 3 s, 8 s, then every 30 s — for as long as the
// gateway is unreachable. Only a terminal `signed-out` (the gateway cleared the cookie) ends the
// loop; an outage must never become a login wall.
const TRANSIENT_BACKOFF_MS = [1000, 3000, 8000];
const TRANSIENT_RETRY_CAP_MS = 30_000;
// A signed-in boot whose hydration found nothing (the gateway was still coming back) retries the
// same sweep on this cadence until at least one slice lands, so boards fill in on their own.
const HYDRATE_RETRY_MS = 30_000;

function retryDelay(attempt: number, capMs: number): number {
  return TRANSIENT_BACKOFF_MS[attempt] ?? capMs;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function Providers({ children }: { children: ReactNode }) {
  const [queryClient] = useState(() => new QueryClient());
  // Long-lived sessions (the seller app's WebView never closes) move onto a new deployment and
  // re-read their data without anyone tapping refresh.
  useDeploymentWatch();

  // Restore a persisted session from the HttpOnly refresh cookie, then hydrate the store from the
  // gateway. On success the proactive keep-alive timer is armed (restoreSession) so the session
  // never has to wait for a 401. Both are no-ops in local seed mode (env unset).
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      for (let attempt = 0; ; attempt += 1) {
        // An unexpected throw inside `restoreSession()` (a torn-down SWR cache, a garbled saved card)
        // must never kill this loop outright and leave `sessionStatus` stuck at "unknown" — report
        // the same transient verdict a gateway blip gets, so the login form paints and the loop
        // keeps retrying instead of dying silently.
        let result: SessionRestore;
        try {
          result = await restoreSession();
        } catch (err) {
          console.error("[portal-boot] restore failed", err);
          usePortalStore
            .getState()
            .set((s) => ({ session: s.session, sessionStatus: "reconnecting" }));
          result = { status: "reconnecting", user: null };
        }
        if (cancelled) return;
        if (result.status === "signed-in") {
          // A signed-in boot must end with data on the boards: keep re-hydrating until the gateway
          // answers (a blip during restore must not leave empty boards until a write/resume event).
          for (let hydrateAttempt = 0; ; hydrateAttempt += 1) {
            if (await hydrateFromGateway()) return;
            if (cancelled || !remoteConfigured()) return;
            await sleep(retryDelay(hydrateAttempt, HYDRATE_RETRY_MS));
            if (cancelled) return;
          }
        }
        if (result.status === "signed-out") {
          notifyAuthResolved();
          return;
        }
        // Transient: the refresh cookie is still valid (`sessionStatus: "reconnecting"`). Keep
        // retrying with capped backoff — never force a sign-out the gateway did not ask for.
        await sleep(retryDelay(attempt, TRANSIENT_RETRY_CAP_MS));
        if (cancelled) return;
      }
    })();
    const detachVisibility = armVisibilityRefresh(() => {
      // Returning to the tab restores a still-valid session silently (the keep-alive re-arms)
      void restoreSession().then((result) => {
        if (result.status === "signed-in" && !cancelled) void revalidatePortal();
      });
    });
    // The proxy rotated the access token (a grant edit answered 401 token_stale, or an expiry):
    // re-read the live session so a revoked capability drops its menu item the same moment the
    // API starts refusing it — no manual logout.
    const detachRefreshed = onPortalSessionRefreshed(() => {
      if (!cancelled) void refreshSessionAfterRotation();
    });
    return () => {
      cancelled = true;
      detachVisibility();
      detachRefreshed();
    };
  }, []);

  return (
    <MotionProvider>
      <ThemeProvider>
        <QueryClientProvider client={queryClient}>
          <TooltipProvider delayDuration={120}>
            <OfflineGuard>{children}</OfflineGuard>
          <PortalAutoRefresh />
          </TooltipProvider>
          <SeedModeBanner />
          {/* On phones the sticky seller headers sit at the top with a safe-area
              inset; push toasts below them so they never cover the header or the
              notch. Desktop keeps the compact 16px edge offset. */}
          <Toaster position="top-right" mobileOffset={{ top: "calc(env(safe-area-inset-top) + 4rem)" }} />
        </QueryClientProvider>
      </ThemeProvider>
    </MotionProvider>
  );
}