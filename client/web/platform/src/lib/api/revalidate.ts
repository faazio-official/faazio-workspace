"use client";
// Keeps the hydrated store current without a manual refresh. A write (any tab, any device in the
// account), a return to the tab, a reconnect, or the native shell resuming all re-run the one
// hydration pass, throttled so a burst of saves costs one round-trip.
//
// Live boards that fetch their own page (orders, pricing, inquiries, …) subscribe to the same bus
// through `usePortalDataVersion` — see src/lib/api/hooks.ts.

import { useEffect } from "react";

import { hydrateFromGateway } from "./sync";
import { notifyPortalResume, usePortalDataVersion } from "./freshness";
import { usePortalStore } from "./store";

/** A write is followed once, after the caller's own optimistic update lands. */
const WRITE_DEBOUNCE_MS = 700;
/** Two hydrations inside this window collapse into one; the tail is re-run. */
const MIN_INTERVAL_MS = 8_000;

let lastRunAt = 0;
let inFlight: Promise<void> | null = null;
let tailQueued = false;

function signedIn(): boolean {
  const state = usePortalStore.getState();
  return state.sessionStatus === "signed-in" && state.session != null;
}

/** Re-reads every hydrated slice from the gateway. Safe to call on every event: it is single-flight. */
export function revalidatePortal(): Promise<void> {
  if (!signedIn()) return Promise.resolve();
  if (inFlight) {
    tailQueued = true;
    return inFlight;
  }
  const wait = lastRunAt + MIN_INTERVAL_MS - Date.now();
  if (wait > 0) {
    if (tailQueued) return Promise.resolve();
    tailQueued = true;
    setTimeout(() => {
      tailQueued = false;
      void revalidatePortal();
    }, wait);
    return Promise.resolve();
  }
  lastRunAt = Date.now();
  inFlight = hydrateFromGateway()
    .then(() => undefined)
    .catch(() => undefined)
    .finally(() => {
      inFlight = null;
      if (tailQueued) {
        tailQueued = false;
        void revalidatePortal();
      }
    });
  return inFlight;
}

declare global {
  interface Window {
    /** Called by the native seller shell on AppState → active (see SellerWebViewScreen). */
    __faazioResume?: () => void;
  }
}

/**
 * Mounted once in Providers. Owns the write-triggered revalidation and the resume signals, and
 * exposes `window.__faazioResume` for the WebView, whose document often never fires
 * `visibilitychange` when the phone app is backgrounded.
 */
export function PortalAutoRefresh(): null {
  const version = usePortalDataVersion();

  useEffect(() => {
    if (version === "0:0") return;
    const timer = setTimeout(() => void revalidatePortal(), WRITE_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [version]);

  useEffect(() => {
    const resume = () => notifyPortalResume();
    const onVisible = () => {
      if (document.visibilityState === "visible") resume();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", resume);
    window.addEventListener("online", resume);
    window.__faazioResume = resume;
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", resume);
      window.removeEventListener("online", resume);
      if (window.__faazioResume === resume) delete window.__faazioResume;
    };
  }, []);

  return null;
}
