"use client";
// Portal freshness bus. Two things move server data without the page knowing: a write from this tab
// (or another device in the same account) and time passing while the tab was hidden. Both bump a
// sequence here; the store revalidation runner and every live board subscribe to it, so no page
// ships a "refresh to see changes" UI.

import { useSyncExternalStore } from "react";

let writeSeq = 0;
let resumeSeq = 0;
let snapshot = "0:0";
const listeners = new Set<() => void>();

function publish(): void {
  snapshot = `${writeSeq}:${resumeSeq}`;
  for (const listener of listeners) listener();
}

/** A gateway write (POST/PUT/PATCH/DELETE) landed: server-side rows moved. */
export function notifyPortalWrite(): void {
  writeSeq += 1;
  publish();
}

/** The tab came back into view, regained focus, reconnected, or the native shell resumed. */
export const PORTAL_RESUME_EVENT = "faazio:portal-resume";

export function notifyPortalResume(): void {
  resumeSeq += 1;
  publish();
  if (typeof window !== "undefined") window.dispatchEvent(new Event(PORTAL_RESUME_EVENT));
}

export function subscribePortalData(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function portalDataVersion(): string {
  return snapshot;
}

/**
 * Re-render (and re-fetch) a live read whenever a write lands or the tab resumes. Returns a stable
 * string so it can sit directly in an effect dependency array.
 */
export function usePortalDataVersion(): string {
  return useSyncExternalStore(subscribePortalData, portalDataVersion, () => "0:0");
}
