jest.mock('@react-native-community/geolocation', () => ({
  __esModule: true,
  default: {
    setRNConfiguration: jest.fn(),
    getCurrentPosition: jest.fn(),
  },
}));

import Geolocation from '@react-native-community/geolocation';
import { getCurrentPosition } from '@/services/location';

type Success = (position: { coords: { latitude: number; longitude: number } }) => void;

describe('location.getCurrentPosition — one-shot native request', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('shares one native request across overlapping callers', async () => {
    const pending: Success[] = [];
    (Geolocation.getCurrentPosition as jest.Mock).mockImplementation(
      (success: Success) => pending.push(success),
    );

    const first = getCurrentPosition({ highAccuracy: true });
    const second = getCurrentPosition({ highAccuracy: false });

    expect(Geolocation.getCurrentPosition).toHaveBeenCalledTimes(1);

    pending[0]({ coords: { latitude: 10.9254, longitude: 79.838 } });

    await expect(first).resolves.toEqual({ latitude: 10.9254, longitude: 79.838 });
    await expect(second).resolves.toEqual({ latitude: 10.9254, longitude: 79.838 });
    expect(Geolocation.getCurrentPosition).toHaveBeenCalledTimes(1);
  });
});
