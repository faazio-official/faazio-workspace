import { create } from 'zustand';
import {
  clearSession,
  loadSession,
  saveSession,
  StoredSession,
  updateSessionTokens,
} from '@/services/secureSession';
import {
  deleteFirebaseUser,
  sendOtp,
  signOutRemote,
  toE164,
  verifyOtp,
} from '@/services/firebaseAuth';
import { clearRecentPhones } from '@/lib/recentPhones';
import { useBootCache } from '@/state/bootCacheStore';

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  phone?: string;
  /** Partner role claim (SELLER | DISTRICT_ADMIN | SUPER_ADMIN), decoded from the ID token. */
  role?: string;
  /** Partner district scope claim (3-letter code, e.g. TCH). */
  districtCode?: string;
  /** Legacy parent state scope claim (2-letter code) — district admins also carry it. */
  stateCode?: string;
  /** Seller claim for SELLER logins. */
  sellerId?: string;
}

export function isDistrictAdmin(user: AuthUser | null): boolean {
  return user?.role === 'DISTRICT_ADMIN';
}

export function isSuperAdmin(user: AuthUser | null): boolean {
  return user?.role === 'SUPER_ADMIN';
}

export function isPartnerAdmin(user: AuthUser | null): boolean {
  return isDistrictAdmin(user) || isSuperAdmin(user);
}

export interface LoginPayload {
  user: AuthUser;
  accessToken?: string | null;
  /** Portal refresh token (seller/admin web-credential login); absent for Firebase sessions. */
  refreshToken?: string | null;
}

/**
 * Customer + delivery app session. The seller product does NOT use this store: its WebView shell
 * loads the web partner portal, which owns the seller session in HttpOnly cookies. Never add a
 * seller login path here (that would reintroduce a second, divergent session authority).
 */
export interface AuthState {
  isAuthenticated: boolean;
  user: AuthUser | null;
  accessToken: string | null;
  hydrated: boolean;
  login: (payload: LoginPayload) => Promise<void>;
  /** Persist a refreshed Firebase ID token (Keychain stays the single owner). */
  updateTokens: (accessToken: string) => Promise<void>;
  /** Drop in-memory auth after GatewayClient already cleared the Keychain (dead session). */
  expireSession: () => void;
  logout: () => Promise<void>;
  hydrate: () => Promise<boolean>;
  /**
   * Re-authenticate the current Firebase user by phone OTP (send step). Firebase requires recent
   * login for user.delete(), so irreversible account deletion gates on this first.
   */
  sendReauthOtp: (phone: string) => Promise<void>;
  /**
   * Complete the re-auth (verify step) and persist the fresh ID token so the subsequent
   * gateway.deleteAccount() call carries a recently-authenticated bearer.
   */
  verifyReauthOtp: (phone: string, code: string) => Promise<void>;
  /** Delete the Firebase Auth identity (the phone account at Firebase), distinct from sign-out. */
  deleteFirebaseIdentity: () => Promise<void>;
}

export const useAuthStore = create<AuthState>()((set, get) => ({
  isAuthenticated: false,
  user: null,
  accessToken: null,
  hydrated: false,
  login: async (payload) => {
    const session: StoredSession = {
      accessToken: payload.accessToken ?? null,
      refreshToken: payload.refreshToken ?? null,
      user: payload.user,
    };
    await saveSession(session);
    set({
      isAuthenticated: true,
      user: payload.user,
      accessToken: session.accessToken,
    });
  },
  updateTokens: async (accessToken) => {
    const session = await updateSessionTokens(accessToken);
    if (session) set({ accessToken: session.accessToken });
  },
  expireSession: () => {
    // Drop the splash-warmed feed/rail so the next session never paints this account's rows.
    useBootCache.getState().clear();
    set({ isAuthenticated: false, user: null, accessToken: null });
  },
  logout: async () => {
    // Best-effort native Firebase sign-out before dropping the local session (never blocks).
    await signOutRemote();
    await clearSession();
    // A signed-out device must not suggest the previous user's number to the next one.
    await clearRecentPhones().catch(() => {});
    useBootCache.getState().clear();
    set({
      isAuthenticated: false,
      user: null,
      accessToken: null,
    });
  },
  hydrate: async () => {
    try {
      const session = await loadSession();
      if (session) {
        set({
          isAuthenticated: true,
          user: session.user,
          accessToken: session.accessToken,
        });
        return true;
      }
      return false;
    } finally {
      set({ hydrated: true });
    }
  },
  sendReauthOtp: async (phone) => {
    await sendOtp(phone);
  },
  verifyReauthOtp: async (phone, code) => {
    const session = await verifyOtp(phone, code);
    const storedPhone = get().user?.phone;
    const verifiedPhone = session.user.phoneNumber;
    if (storedPhone && verifiedPhone && toE164(storedPhone) !== verifiedPhone) {
      throw new Error('The verified phone does not match the signed-in account.');
    }
    if (session.accessToken) {
      await updateSessionTokens(session.accessToken);
      set({ accessToken: session.accessToken });
    }
  },
  deleteFirebaseIdentity: async () => {
    await deleteFirebaseUser();
  },
}));
