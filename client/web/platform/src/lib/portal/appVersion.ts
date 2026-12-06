"use client";
// New-deployment detection. The bundle inlines the build id it was compiled with; /api/version
// answers with the id of the deployment that is live now. A mismatch means this tab is running old
// JS, so it moves onto the fresh bundle instead of serving stale screens until someone reloads.
//
// Reload policy: automatic when the tab is hidden or nobody is typing; a one-tap offer when a form
// field is focused, so a half-filled product form is never thrown away.

import { useEffect } from "react";
import { toast } from "sonner";

import { PORTAL_RESUME_EVENT } from "@/lib/api/freshness";

/** Inlined at build time (next.config.ts) — empty in a checkout with no build stamp. */
const OWN_BUILD = process.env["NEXT_PUBLIC_PORTAL_BUILD"] ?? "";
const POLL_MS = 60_000;
const RELOAD_GRACE_MS = 1_500;
const RELOADED_KEY = "faazio:portal:reloaded-for";

function formFocused(): boolean {
  const el = document.activeElement as HTMLElement | null;
  if (!el) return false;
  if (el.isContentEditable) return true;
  return el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT";
}

async function deployedBuild(): Promise<string> {
  try {
    const res = await fetch("/api/version", { cache: "no-store" });
    if (!res.ok) return "";
    const body = (await res.json()) as { buildId?: string };
    return body.buildId ?? "";
  } catch {
    // `TypeError: Failed to fetch` / `net::ERR_NETWORK_CHANGED` is a lost connection, not a new
    // deployment: answer "unknown" and let the next tick (or the `online` event) try again.
    return "";
  }
}

/** True while the browser itself says it has no network; polling then can only fail. */
function networkDown(): boolean {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

/** Mounted once in Providers. No-ops when the build carries no id (local dev without a stamp). */
export function useDeploymentWatch(): void {
  useEffect(() => {
    if (!OWN_BUILD) return;
    let stopped = false;
    let offered = "";
    let timer: ReturnType<typeof setTimeout> | null = null;

    const reload = (deployed: string) => {
      // One automatic reload per deployment id: a mismatch that never resolves (a proxy rewriting
      // the route, a stale edge) must not turn into a reload loop.
      try {
        if (sessionStorage.getItem(RELOADED_KEY) === deployed) return;
        sessionStorage.setItem(RELOADED_KEY, deployed);
      } catch {
        // storage blocked in private mode — reload anyway, the guard is best-effort
      }
      window.location.reload();
    };

    const check = async () => {
      if (stopped) return;
      // No network: skip the tick instead of firing a request that can only fail.
      if (networkDown()) return;
      const deployed = await deployedBuild().catch(() => "");
      if (stopped || !deployed || deployed === OWN_BUILD) return;

      if (document.visibilityState === "hidden") {
        reload(deployed);
        return;
      }
      if (formFocused()) {
        if (offered === deployed) return;
        offered = deployed;
        toast("A new version is available", {
          description: "You are on an older build of the portal. Reload when you are done here.",
          duration: Infinity,
          action: { label: "Reload", onClick: () => reload(deployed) },
        });
        return;
      }
      if (timer) return;
      timer = setTimeout(() => {
        if (!stopped) reload(deployed);
      }, RELOAD_GRACE_MS);
    };

    const poll = setInterval(() => void check(), POLL_MS);
    // `visibilitychange` is gated on the document actually being visible; the native shell's
    // explicit resume signal (AppState → active in SellerWebViewScreen) is authoritative on its own,
    // because a React Native WebView often never flips `visibilityState` back.
    const onVisible = () => {
      if (document.visibilityState === "visible") void check();
    };
    document.addEventListener("visibilitychange", onVisible);
    const onResume = () => void check();
    window.addEventListener(PORTAL_RESUME_EVENT, onResume);
    // Back online: run the check at once rather than waiting out the poll interval.
    const onOnline = () => void check();
    window.addEventListener("online", onOnline);
    void check();

    return () => {
      stopped = true;
      clearInterval(poll);
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener(PORTAL_RESUME_EVENT, onResume);
      window.removeEventListener("online", onOnline);
    };
  }, []);
}
