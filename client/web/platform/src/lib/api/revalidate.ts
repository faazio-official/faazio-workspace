"use client";
// Keeps the hydrated store current without a manual refresh. A write (any tab, any device in the
// account) re-reads quickly; a return to the tab, a reconnect, or the native shell resuming re-reads
// at most once a minute, because switching tabs is not a change signal.
//
// Live boards that fetch their own page (orders, pricing, inquiries, …) subscribe to the same bus
// through `usePortalDataVersion` — see src/lib/api/hooks.ts.

import { useEffect, useRef } from "react";

import { hydrateFromGateway } from "./sync";
import { notifyPortalResume, usePortalDataVersion } from "./freshness";
import { usePortalStore } from "./store";

/** A write is followed once, after the caller's own optimistic update lands. */
const WRITE_DEBOUNCE_MS = 700;
/** Two write-driven hydrations inside this window collapse into one; the tail is re-run. */
const WRITE_MIN_INTERVAL_MS = 8_000;
/**
 * A tab focus / visibility / reconnect / native resume re-reads only after this long. One pass is
 * 23 parallel GETs, so treating a tab switch as a change signal cost a full sweep every 8 s; a
 * minute still converges a change made on another device inside every board's own poll window, and
 * a landed write refreshes immediately on top of it.
 */
const RESUME_MIN_INTERVAL_MS = 60_000;

export type RevalidateReason = "write" | "resume";

let lastWriteAt = 0;
let lastResumeAt = 0;
let inFlight: Promise<void> | null = null;
let tailQueued = false;
let tailReason: RevalidateReason = "write";

function signedIn(): boolean {
  const state = usePortalStore.getState();
  return state.sessionStatus === "signed-in" && state.session != null;
}

/**
 * Re-reads every hydrated slice from the gateway. Safe to call on every event: it is single-flight,
 * and the cooldown depends on why it was called — a write refreshes at once, a resume at most once
 * a minute.
 */
export function revalidatePortal(reason: RevalidateReason = "write"): Promise<void> {
  if (!signedIn()) return Promise.resolve();
  if (inFlight) {
    tailQueued = true;
    tailReason = reason;
    return inFlight;
  }
  const minInterval = reason === "resume" ? RESUME_MIN_INTERVAL_MS : WRITE_MIN_INTERVAL_MS;
  const lastRunAt = reason === "resume" ? lastResumeAt : lastWriteAt;
  const wait = lastRunAt + minInterval - Date.now();
  if (wait > 0) {
    if (tailQueued) return Promise.resolve();
    tailQueued = true;
    tailReason = reason;
    setTimeout(() => {
      const queued = tailReason;
      tailQueued = false;
      void revalidatePortal(queued);
    }, wait);
    return Promise.resolve();
  }
  if (reason === "resume") lastResumeAt = Date.now();
  else lastWriteAt = Date.now();
  inFlight = hydrateFromGateway()
    .then(() => undefined)
    .catch(() => undefined)
    .finally(() => {
      inFlight = null;
      if (tailQueued) {
        const queued = tailReason;
        tailQueued = false;
        void revalidatePortal(queued);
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
 *
 * The two signals are told apart by which sequence moved: a write refreshes on the 8 s floor, a
 * resume on the 60 s one. A resume therefore cannot ride the write floor, and a write is never
 * delayed by the resume cooldown.
 */
export function PortalAutoRefresh(): null {
  const version = usePortalDataVersion();
  const seen = useRef(version);

  useEffect(() => {
    if (version === "0:0") return;
    const [write, resume] = version.split(":").map(Number);
    const [prevWrite, prevResume] = seen.current.split(":").map(Number);
    seen.current = version;
    const reason: RevalidateReason | null =
      write !== prevWrite ? "write" : resume !== prevResume ? "resume" : null;
    if (reason === null) return;
    const timer = setTimeout(() => void revalidatePortal(reason), WRITE_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [version]);

  useEffect(() => {
    const resume = () => {
      notifyPortalResume();
      // Let the alert manager re-check the permission / token on the same return-to-page signal,
      // including the native seller shell's AppState → active (`window.__faazioResume`).
      window.dispatchEvent(new Event("faazio:resume"));
    };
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
