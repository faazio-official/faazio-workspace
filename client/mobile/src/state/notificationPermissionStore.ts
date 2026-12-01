import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';
import {
  openNotificationSettings,
  readNotificationPermission,
  requestNotificationPermission,
  syncPushTokenIfGranted,
  type NotificationPermissionState,
} from '@/services/notificationPermission';

/**
 * Why the customer is being asked — only the copy changes. Sign-in is the first ask; the rest are
 * moments where alerts are the only way they hear from us (an order moving, a prescription ready).
 */
export type NotificationAskMoment = 'sign-in' | 'order' | 'prescription';

/** Storage key holding the last time the in-app ask was shown, so a dismissal is not re-shown on
 * every screen or every launch. */
const LAST_ASKED_KEY = 'faazio.notification-permission.last-asked';
const UNDETERMINED_COOLDOWN_MS = 3 * 24 * 60 * 60 * 1000;
const BLOCKED_COOLDOWN_MS = 14 * 24 * 60 * 60 * 1000;

interface NotificationPermissionSheetState {
  visible: boolean;
  moment: NotificationAskMoment;
  status: NotificationPermissionState;
  busy: boolean;
  /** Raise the native OS prompt when it can still be shown; open the Settings sheet only when the
   * OS reports the permission is permanently blocked. `force` bypasses the ask cooldown. */
  ask: (moment?: NotificationAskMoment, options?: { force?: boolean }) => Promise<void>;
  openSettings: () => Promise<void>;
  dismiss: () => Promise<void>;
  /** Called when the app returns to the foreground: a grant made in OS Settings registers the token
   * and closes the sheet immediately. */
  resync: () => Promise<void>;
}

async function withinCooldown(status: NotificationPermissionState): Promise<boolean> {
  try {
    const raw = await AsyncStorage.getItem(LAST_ASKED_KEY);
    if (!raw) return false;
    const elapsed = Date.now() - Number(raw);
    if (!Number.isFinite(elapsed)) return false;
    const window = status === 'blocked' ? BLOCKED_COOLDOWN_MS : UNDETERMINED_COOLDOWN_MS;
    return elapsed < window;
  } catch {
    return false;
  }
}

async function markAsked(): Promise<void> {
  try {
    await AsyncStorage.setItem(LAST_ASKED_KEY, String(Date.now()));
  } catch {
    // Best-effort: a failed write only means the sheet may show again sooner.
  }
}

export const useNotificationPermissionStore = create<NotificationPermissionSheetState>((set, get) => ({
  visible: false,
  moment: 'sign-in',
  status: 'undetermined',
  busy: false,

  ask: async (moment = 'sign-in', options) => {
    if (get().visible || get().busy) return;
    set({ busy: true });
    const status = await readNotificationPermission();
    if (status === 'granted') {
      set({ busy: false, status });
      void syncPushTokenIfGranted();
      return;
    }
    if (status === 'unavailable') {
      set({ busy: false });
      return;
    }
    if (!options?.force && (await withinCooldown(status))) {
      set({ busy: false, status });
      return;
    }
    await markAsked();
    if (status === 'undetermined') {
      const result = await requestNotificationPermission();
      set({
        busy: false,
        status: result,
        visible: result === 'blocked',
        moment,
      });
      if (result === 'granted') void syncPushTokenIfGranted();
      return;
    }
    set(
      status === 'blocked'
        ? { busy: false, visible: true, moment, status }
        : { busy: false, status },
    );
  },

  openSettings: async () => {
    set({ visible: false });
    await openNotificationSettings();
  },

  dismiss: async () => {
    set({ visible: false });
    await markAsked();
  },

  resync: async () => {
    const status = await readNotificationPermission();
    set({ status });
    if (status === 'granted') {
      set({ visible: false });
      await syncPushTokenIfGranted();
    }
  },
}));

/** Fire-and-forget ask for business moments (order confirmed, prescription submitted). */
export function askForNotificationPermission(
  moment: NotificationAskMoment,
  options?: { force?: boolean },
): void {
  void useNotificationPermissionStore.getState().ask(moment, options);
}
