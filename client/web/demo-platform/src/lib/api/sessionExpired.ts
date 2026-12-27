"use client";

import { useSyncExternalStore } from "react";

/** One flag shared by the polling layer (401 from a live read) and the seller console banner. */
let expired = false;
const listeners = new Set<() => void>();

function emit(): void {
  listeners.forEach((listener) => listener());
}

export function markSessionExpired(): void {
  if (expired) return;
  expired = true;
  emit();
}

export function clearSessionExpired(): void {
  if (!expired) return;
  expired = false;
  emit();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const snapshot = () => expired;
const serverSnapshot = () => false;

export function useSessionExpired(): boolean {
  return useSyncExternalStore(subscribe, snapshot, serverSnapshot);
}
