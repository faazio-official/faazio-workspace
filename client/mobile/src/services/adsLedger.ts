/**
 * Anonymous ad measurement ledger. A device gets a stable id and a per-IST-day set of viewed slots
 * so a re-render never re-POSTs an impression while the shopper is signed out. The server owns the
 * authoritative dedupe; this only trims redundant local traffic and lets a later sign-in claim the
 * day's keys onto the account (`/ads/events/claim`). Never PII.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

const DEVICE_KEY = 'faazio.ads.deviceId';
const CLAIM_PREFIX = 'faazio.ads.claimed';

let cachedDeviceId: string | null = null;

/** Today's date in Asia/Kolkata as `YYYY-MM-DD` (matches the server ledger's IST day). */
export function istDay(now: Date = new Date()): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(now);
  } catch {
    const shifted = new Date(now.getTime() + 5.5 * 60 * 60 * 1000);
    return shifted.toISOString().slice(0, 10);
  }
}

function randomId(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`.replace(
    /[^a-zA-Z0-9]/g,
    '',
  );
}

/** Stable anonymous device id (`d…`, 8–96 safe chars). Generated once and persisted. */
export async function deviceId(): Promise<string> {
  if (cachedDeviceId) return cachedDeviceId;
  try {
    const stored = await AsyncStorage.getItem(DEVICE_KEY);
    if (stored && stored.length >= 8 && stored.length <= 96) {
      cachedDeviceId = stored;
      return stored;
    }
  } catch {
    // fall through to mint a fresh id
  }
  const id = `d${randomId()}`;
  cachedDeviceId = id;
  try {
    await AsyncStorage.setItem(DEVICE_KEY, id);
  } catch {
    // best-effort: an unpersisted id still works for this session
  }
  return id;
}

function viewsKey(day: string): string {
  return `faazio.ads.views.${day}`;
}

/** True when this device already recorded a view for the slot on the given IST day. */
export async function alreadyViewed(slotId: string, day: string = istDay()): Promise<boolean> {
  try {
    const raw = await AsyncStorage.getItem(viewsKey(day));
    if (!raw) return false;
    const list = JSON.parse(raw) as unknown;
    return Array.isArray(list) && list.includes(slotId);
  } catch {
    return false;
  }
}

/** Persist a locally-viewed slot for the IST day (best-effort, capped so storage can't grow). */
export async function markViewed(slotId: string, day: string = istDay()): Promise<void> {
  try {
    const raw = await AsyncStorage.getItem(viewsKey(day));
    const list = raw ? (JSON.parse(raw) as unknown) : [];
    const set = new Set<string>(Array.isArray(list) ? (list as string[]) : []);
    set.add(slotId);
    await AsyncStorage.setItem(viewsKey(day), JSON.stringify([...set].slice(-200)));
  } catch {
    // ignore
  }
}

/** True when this device's day has already been claimed onto the signed-in user. */
export async function claimDone(userId: string, day: string = istDay()): Promise<boolean> {
  try {
    return (await AsyncStorage.getItem(`${CLAIM_PREFIX}.${userId}.${day}`)) === '1';
  } catch {
    return false;
  }
}

export async function markClaimDone(userId: string, day: string = istDay()): Promise<void> {
  try {
    await AsyncStorage.setItem(`${CLAIM_PREFIX}.${userId}.${day}`, '1');
  } catch {
    // ignore
  }
}
