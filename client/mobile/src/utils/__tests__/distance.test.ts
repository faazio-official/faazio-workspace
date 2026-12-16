import {
  SERVICE_RADIUS_KM,
  liveDistanceKm,
  withinServiceRadius,
} from '../distance';

const HERE = { latitude: 17.44, longitude: 78.38 };

describe('withinServiceRadius', () => {
  it('keeps anything inside the 25 km radius and drops what is beyond', () => {
    expect(SERVICE_RADIUS_KM).toBe(25);
    expect(withinServiceRadius(0)).toBe(true);
    expect(withinServiceRadius(24.9)).toBe(true);
    expect(withinServiceRadius(25)).toBe(true);
    expect(withinServiceRadius(25.1)).toBe(false);
  });

  it('drops a row whose distance is unknown when a fix exists', () => {
    expect(withinServiceRadius(undefined)).toBe(false);
    expect(withinServiceRadius(Number.NaN)).toBe(false);
  });

  it('accepts a per-surface radius', () => {
    expect(withinServiceRadius(12, 10)).toBe(false);
    expect(withinServiceRadius(8, 10)).toBe(true);
  });
});

describe('liveDistanceKm', () => {
  it('measures from the live origin, ignoring a stale carried distance', () => {
    const km = liveDistanceKm(
      { latitude: 17.64, longitude: 78.38, distanceKm: 1 },
      HERE,
    );
    expect(km).toBeCloseTo(22.24, 1);
  });

  it('falls back to the carried distance when the store has no coordinates', () => {
    expect(liveDistanceKm({ distanceKm: 4 }, HERE)).toBe(4);
    expect(liveDistanceKm({}, HERE)).toBeUndefined();
  });

  it('treats a 0,0 projection as unknown instead of a shop 6,000 km away', () => {
    const km = liveDistanceKm({ latitude: 0, longitude: 0 }, HERE);
    expect(km).toBeUndefined();
    expect(withinServiceRadius(km)).toBe(false);
  });
});
