jest.mock('@/services/firebaseAuth', () => ({
  deleteFirebaseUser: jest.fn(),
  sendOtp: jest.fn(),
  signOutRemote: jest.fn(() => Promise.resolve()),
  toE164: jest.fn((value: string) => value),
  verifyOtp: jest.fn(),
}));

jest.mock('@/services/secureSession', () => ({
  clearSession: jest.fn(() => Promise.resolve()),
  loadSession: jest.fn(),
  saveSession: jest.fn(),
  updateSessionTokens: jest.fn(),
}));

jest.mock('@/lib/recentPhones', () => ({
  clearRecentPhones: jest.fn(() => Promise.resolve()),
}));

import { clearRecentPhones } from '@/lib/recentPhones';
import { signOutRemote } from '@/services/firebaseAuth';
import { clearSession } from '@/services/secureSession';
import { useAuthStore } from '../authStore';

describe('authStore.logout', () => {
  it('clears the device session, user and recent phones', async () => {
    useAuthStore.setState({
      isAuthenticated: true,
      accessToken: 'token',
      user: { id: 'u1', name: 'Customer', email: '' },
    });

    await useAuthStore.getState().logout();

    expect(signOutRemote).toHaveBeenCalledTimes(1);
    expect(clearSession).toHaveBeenCalledTimes(1);
    expect(clearRecentPhones).toHaveBeenCalledTimes(1);
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
    expect(useAuthStore.getState().accessToken).toBeNull();
    expect(useAuthStore.getState().user).toBeNull();
  });
});
