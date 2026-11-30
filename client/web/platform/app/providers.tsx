"use client";

import { useEffect, useState, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { TooltipProvider } from "@/components/ui/tooltip";
import { Toaster } from "@/components/ui/sonner";
import { ThemeProvider } from "@/lib/hooks/useTheme";
import { MotionProvider } from "@/components/motion/MotionProvider";
import { SeedModeBanner } from "@/components/patterns/SeedModeBanner";
import { OfflineGuard } from "@/components/layout/OfflineGuard";
import { restoreSession } from "@/lib/api";
import { hydrateFromGateway } from "@/lib/api/sync";
import { PortalAutoRefresh, revalidatePortal } from "@/lib/api/revalidate";
import { notifyAuthResolved } from "@/lib/appContext";
import { armVisibilityRefresh } from "@/lib/portal/auth";
import { useDeploymentWatch } from "@/lib/portal/appVersion";
import { usePortalStore } from "@/lib/api/store";

// Transient gateway failures (cold start / Cloudflare blip) never log the user out: the refresh
// cookie is still valid, so keep retrying with backoff before ever showing the login gate.
const TRANSIENT_BACKOFF_MS = [1000, 3000, 8000];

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
        const result = await restoreSession();
        if (cancelled) return;
        if (result.status === "signed-in") {
          await hydrateFromGateway();
          // A signed-in seller's `/login` redirects to `/seller/*` right away; the native shell
          // keeps its layer-2 splash until that route paints (dropping it here would expose the
          // portal's loading skeleton for a frame). No auth-resolved signal is needed.
          return;
        }
        if (result.status === "signed-out") {
          notifyAuthResolved();
          return;
        }
        if (attempt >= TRANSIENT_BACKOFF_MS.length) {
          // The gateway is still unreachable — surface the sign-in gate rather than retry forever.
          usePortalStore.getState().set(() => ({
            session: null,
            sessionStatus: "signed-out",
          }));
          notifyAuthResolved();
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, TRANSIENT_BACKOFF_MS[attempt]));
      }
    })();
    const detachVisibility = armVisibilityRefresh(() => {
      // Returning to the tab restores a still-valid session silently (the keep-alive re-arms)
      void restoreSession().then((result) => {
        if (result.status === "signed-in" && !cancelled) void revalidatePortal();
      });
    });
    return () => {
      cancelled = true;
      detachVisibility();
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