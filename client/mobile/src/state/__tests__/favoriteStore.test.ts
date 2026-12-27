jest.mock('@/services/api/GatewayClient', () => ({
  gateway: {
    remoteEnabled: true,
    getFavourites: jest.fn(),
    addFavourite: jest.fn(),
    removeFavourite: jest.fn(),
  },
}));
jest.mock('@/services/firebaseAuth', () => ({
  deleteFirebaseUser: jest.fn(),
  sendOtp: jest.fn(),
  signOutRemote: jest.fn(() => Promise.resolve()),
  toE164: jest.fn((value: string) => value),
  verifyOtp: jest.fn(),
  signInWithGoogleIdToken: jest.fn(),
  signInWithAppleIdToken: jest.fn(),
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

import { gateway } from '@/services/api/GatewayClient';
import { useAuthStore } from '@/state/authStore';
import { useFavoriteStore } from '../favoriteStore';

const mockedGateway = gateway as unknown as {
  remoteEnabled: boolean;
  getFavourites: jest.Mock;
  addFavourite: jest.Mock;
  removeFavourite: jest.Mock;
};

const setAuthenticated = (isAuthenticated: boolean) =>
  useAuthStore.setState({ isAuthenticated });

describe('favoriteStore', () => {
  beforeEach(() => {
    useFavoriteStore.getState().reset();
    setAuthenticated(true);
    mockedGateway.remoteEnabled = true;
    jest.clearAllMocks();
  });

  it('hydrates as an empty device-local cache when remote sync is disabled or signed out', async () => {
    mockedGateway.remoteEnabled = false;
    await useFavoriteStore.getState().hydrate();
    expect(useFavoriteStore.getState().hydrated).toBe(true);
    expect(mockedGateway.getFavourites).not.toHaveBeenCalled();

    useFavoriteStore.getState().reset();
    setAuthenticated(false);
    await useFavoriteStore.getState().hydrate();
    expect(useFavoriteStore.getState().hydrated).toBe(true);
    expect(mockedGateway.getFavourites).not.toHaveBeenCalled();
  });

  it('hydrates favourites from the server and records a sync error on failure', async () => {
    mockedGateway.getFavourites.mockResolvedValueOnce(['p1', 'p2']);
    await useFavoriteStore.getState().hydrate();
    expect(useFavoriteStore.getState().favorites).toEqual(['p1', 'p2']);
    expect(useFavoriteStore.getState().hydrated).toBe(true);
    expect(useFavoriteStore.getState().syncError).toBeNull();

    useFavoriteStore.getState().reset();
    mockedGateway.getFavourites.mockRejectedValueOnce(new Error('offline'));
    await useFavoriteStore.getState().hydrate();
    expect(useFavoriteStore.getState().hydrated).toBe(true);
    expect(useFavoriteStore.getState().syncError).toBe('Could not load your favourites.');
  });

  it('ignores toggles from a signed-out user', async () => {
    setAuthenticated(false);
    await useFavoriteStore.getState().toggleFavorite('p1');
    expect(useFavoriteStore.getState().favorites).toEqual([]);
    expect(mockedGateway.addFavourite).not.toHaveBeenCalled();
  });

  it('adds and removes optimistically against the server', async () => {
    mockedGateway.addFavourite.mockResolvedValueOnce(['p1']);
    await useFavoriteStore.getState().toggleFavorite('p1');
    expect(useFavoriteStore.getState().favorites).toEqual(['p1']);
    expect(mockedGateway.addFavourite).toHaveBeenCalledWith('p1');

    mockedGateway.removeFavourite.mockResolvedValueOnce([]);
    await useFavoriteStore.getState().toggleFavorite('p1');
    expect(useFavoriteStore.getState().favorites).toEqual([]);
    expect(mockedGateway.removeFavourite).toHaveBeenCalledWith('p1');
    expect(useFavoriteStore.getState().syncing).toBe(false);
  });

  it('stays device-local without calling the server when remote sync is disabled', async () => {
    mockedGateway.remoteEnabled = false;
    await useFavoriteStore.getState().toggleFavorite('p1');
    expect(useFavoriteStore.getState().favorites).toEqual(['p1']);
    expect(mockedGateway.addFavourite).not.toHaveBeenCalled();
  });

  it('rolls back the optimistic change when the server write fails', async () => {
    useFavoriteStore.setState({ favorites: ['p1'] });
    mockedGateway.removeFavourite.mockRejectedValueOnce(new Error('offline'));
    await useFavoriteStore.getState().toggleFavorite('p1');
    expect(useFavoriteStore.getState().favorites).toEqual(['p1']);
    expect(useFavoriteStore.getState().syncError).toBe(
      'Could not sync your favourites. Please try again.',
    );
    expect(useFavoriteStore.getState().syncing).toBe(false);
  });

  it('reset clears all favourite state', () => {
    useFavoriteStore.setState({
      favorites: ['p1'],
      hydrated: true,
      syncing: true,
      syncError: 'err',
    });
    useFavoriteStore.getState().reset();
    expect(useFavoriteStore.getState()).toMatchObject({
      favorites: [],
      hydrated: false,
      syncing: false,
      syncError: null,
    });
  });
});
