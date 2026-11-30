/**
 * Regression: Firebase's iOS reCAPTCHA fallback can be blocked (iPad presenter, no APNs) and its
 * `signInWithPhoneNumber` promise then never settles. The service must reject on its own so the
 * login screen can release the Send button instead of spinning forever.
 *
 * Only the native Firebase seam is mocked — the timeout/cleanup logic under test is real.
 */

const mockUnsubscribe = jest.fn();
const mockSignOut = jest.fn(() => Promise.resolve());
const mockAuthListeners: ((user: unknown) => void)[] = [];
const mockAuth: { currentUser: unknown; settings: Record<string, unknown> } & {
  onAuthStateChanged: (listener: (user: unknown) => void) => jest.Mock;
} = {
  currentUser: null,
  settings: {},
  onAuthStateChanged: (listener) => {
    mockAuthListeners.push(listener);
    return mockUnsubscribe;
  },
};

jest.mock('@react-native-firebase/app', () => ({
  getApps: () => [{ name: '[DEFAULT]' }],
  getApp: () => ({ options: {} }),
  initializeApp: jest.fn(),
  deleteApp: jest.fn(),
}));

jest.mock('@react-native-firebase/auth', () => ({
  getAuth: () => mockAuth,
  signInWithPhoneNumber: jest.fn(() => new Promise(() => {})),
  signOut: (...args: unknown[]) => mockSignOut(...(args as [])),
}));

import { signInWithPhoneNumber } from '@react-native-firebase/auth';
import { AppState } from 'react-native';
import { toE164 } from '@/lib/phone';
import {
  OtpTimeoutError,
  consumeAutoVerifiedOtp,
  hasAutoVerifiedOtp,
  sendOtp,
} from '../firebaseAuth';

/** The shape native auth exposes for a number Play Services verified from the SMS itself. */
function autoVerifiedUser(phoneNumber: string) {
  return {
    uid: 'auto-uid',
    phoneNumber,
    displayName: null,
    email: null,
    metadata: { lastSignInTime: 'Sun, 30 Nov 2026 04:00:00 GMT' },
    getIdTokenResult: async () => ({
      token: 'auto-token',
      expirationTime: Date.now() + 3_600_000,
    }),
  };
}

describe('sendOtp hard timeout', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('rejects instead of hanging when the native send never settles', async () => {
    const pending = sendOtp('9000000001');
    const assertion = expect(pending).rejects.toBeInstanceOf(OtpTimeoutError);

    await jest.advanceTimersByTimeAsync(20_000);
    await assertion;
  });

  it('pauses the countdown while the app is in the reCAPTCHA browser', async () => {
    const listeners: ((state: string) => void)[] = [];
    jest
      .spyOn(AppState, 'addEventListener')
      .mockImplementation(((_event: string, listener: (state: string) => void) => {
        listeners.push(listener);
        return { remove: jest.fn() };
      }) as unknown as typeof AppState.addEventListener);

    const pending = sendOtp('9000000002');
    let settled = false;
    void pending.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );

    // Nearly at the ceiling while still in the app.
    await jest.advanceTimersByTimeAsync(19_000);
    expect(settled).toBe(false);

    // The user is now solving the reCAPTCHA in the system browser — that time must not count.
    listeners.forEach((listener) => listener('background'));
    await jest.advanceTimersByTimeAsync(120_000);
    expect(settled).toBe(false);

    // Back in the app: only the remaining budget runs, then it rejects as a genuine stall.
    listeners.forEach((listener) => listener('active'));
    await jest.advanceTimersByTimeAsync(2_000);
    await expect(pending).rejects.toBeInstanceOf(OtpTimeoutError);
  });

  it('keeps the session auto-retrieval created while the send timed out', async () => {
    mockAuth.currentUser = null;
    mockAuthListeners.length = 0;
    mockSignOut.mockClear();
    const phone = toE164('9000000003');

    const pending = sendOtp('9000000003');
    await jest.advanceTimersByTimeAsync(0);

    // Play Services read the SMS on its own and signed the user in while the request was in flight.
    const user = autoVerifiedUser(phone);
    mockAuth.currentUser = user;
    mockAuthListeners.forEach((listener) => listener(user));
    await jest.advanceTimersByTimeAsync(0);

    // The SDK request never settles, so the send reaches its own ceiling afterwards.
    await jest.advanceTimersByTimeAsync(20_000);
    await expect(pending).resolves.toBeUndefined();

    // The code screen's mount-time consume finishes the login without a typed code, and the
    // verified user was never signed back out.
    expect(consumeAutoVerifiedOtp('9000000003')?.user.uid).toBe('auto-uid');
    expect(mockSignOut).not.toHaveBeenCalled();
  });

  it('still captures an auto sign-in after the 120 s sweep window', async () => {
    mockAuth.currentUser = null;
    mockAuthListeners.length = 0;
    const phone = toE164('9000000004');
    (signInWithPhoneNumber as jest.Mock).mockResolvedValueOnce({ confirm: jest.fn() });

    const pending = sendOtp('9000000004');
    await jest.advanceTimersByTimeAsync(0);
    await expect(pending).resolves.toBeUndefined();

    // The SMS is slow: the window closes with no session, then native verification lands.
    await jest.advanceTimersByTimeAsync(120_000);
    expect(hasAutoVerifiedOtp('9000000004')).toBe(false);

    mockAuth.currentUser = autoVerifiedUser(phone);
    mockAuthListeners.forEach((listener) => listener(mockAuth.currentUser));
    await jest.advanceTimersByTimeAsync(0);

    expect(hasAutoVerifiedOtp('9000000004')).toBe(true);
    consumeAutoVerifiedOtp('9000000004');
  });
});
