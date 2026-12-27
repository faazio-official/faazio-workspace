"use client";
// Shared permission state for the portal alert controls (banner, bell status dot, header toggle).
// One store + one listener set for the whole console, so two controls never register the device
// twice or disagree about the 3-state permission.
import { create } from "zustand";
import { usePortalStore } from "@/lib/api/store";
import {
  alertBannerDismissed,
  alertTransport,
  dismissAlertBanner,
  readAlertPermission,
  registerAlertDevice,
  requestAlertPermission,
  resetAlertRegistration,
  watchAlertPermission,
  type AlertPermission,
  type AlertTransport,
} from "./alertManager";

interface AlertPermissionStore {
  /** null until the first passive read lands (and forever on the server render). */
  status: AlertPermission | null;
  transport: AlertTransport;
  busy: boolean;
  dismissed: boolean;
  /** Re-read the permission and, when granted + signed in, keep the device token registered. */
  refresh: (options?: { force?: boolean }) => Promise<AlertPermission>;
  /** Ask from a click handler (browser prompt or native shell prompt/settings). */
  enable: () => Promise<AlertPermission>;
  /** User pressed "Check Again" after changing browser/site settings. */
  checkAgain: () => Promise<AlertPermission>;
  dismissBanner: () => void;
  /** Start the shared listeners + periodic token refresh; returns a cleanup. */
  start: () => () => void;
}

const TOKEN_REFRESH_MS = 6 * 60 * 60 * 1000;

let startedCount = 0;
let stopListeners: (() => void) | null = null;
let refreshTimer: ReturnType<typeof setInterval> | null = null;
let lastAutoRefreshAt = 0;

function signedIn(): boolean {
  return usePortalStore.getState().session != null;
}

export const useAlertPermissionStore = create<AlertPermissionStore>((set, get) => ({
  status: null,
  transport: "unsupported",
  busy: false,
  dismissed: true,

  refresh: async (options) => {
    const transport = alertTransport();
    const status = await readAlertPermission();
    set({ status, transport, dismissed: alertBannerDismissed() });
    if (status === "granted" && signedIn()) {
      await registerAlertDevice(options?.force === true);
    } else if (!signedIn()) {
      // A signed-out browser keeps no device registration; the next login registers it fresh.
      resetAlertRegistration();
    }
    return status;
  },

  enable: async () => {
    if (get().busy) return get().status ?? "default";
    set({ busy: true });
    try {
      const transport = alertTransport();
      const status = await requestAlertPermission();
      const dismissed = status === "granted" ? alertBannerDismissed() : false;
      set({ status, transport, dismissed });
      if (status === "granted" && signedIn()) {
        await registerAlertDevice(true);
      }
      return status;
    } finally {
      set({ busy: false });
    }
  },

  checkAgain: async () => {
    if (get().busy) return get().status ?? "default";
    set({ busy: true });
    try {
      const transport = alertTransport();
      const status = await readAlertPermission();
      set({ status, transport, dismissed: alertBannerDismissed() });
      if (status === "granted" && signedIn()) {
        // The user just returned from browser/app settings: force the token registration so an
        // already-known token is re-announced for this session instead of waiting for the cooldown.
        await registerAlertDevice(true);
      }
      return status;
    } finally {
      set({ busy: false });
    }
  },

  dismissBanner: () => {
    dismissAlertBanner();
    set({ dismissed: true });
  },

  start: () => {
    startedCount += 1;
    if (!stopListeners) {
      stopListeners = watchAlertPermission(() => {
        void get().refresh();
      });
    }
    if (!refreshTimer) {
      refreshTimer = setInterval(() => {
        const status = get().status;
        if (status !== "granted" || !signedIn()) return;
        // A tab that stayed open for hours still rotates/re-registers its token, bounded to one
        // attempt every 6 hours.
        if (Date.now() - lastAutoRefreshAt < TOKEN_REFRESH_MS) return;
        lastAutoRefreshAt = Date.now();
        void get().refresh({ force: true });
      }, TOKEN_REFRESH_MS);
    }
    // A shell mount/login is the real registration boundary: force one pass so a token left from
    // a prior account (or an earlier denied state) is not skipped by the cooldown.
    void get().refresh({ force: true });
    return () => {
      startedCount = Math.max(0, startedCount - 1);
      if (startedCount > 0) return;
      stopListeners?.();
      stopListeners = null;
      if (refreshTimer) clearInterval(refreshTimer);
      refreshTimer = null;
    };
  },
}));
