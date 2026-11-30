import type { SduiWidget } from '@/services/api/sduiLayout';
import { selectHeroWidget } from '../heroResolver';

const NOW = Date.parse('2026-11-30T00:00:00Z');

function hero(overrides: Partial<SduiWidget> & Pick<SduiWidget, 'widget_id' | 'priority'>): SduiWidget {
  return {
    type: 'HERO_PROMO_BANNER',
    slot: 'hero_banner',
    ...overrides,
  };
}

describe('selectHeroWidget', () => {
  it('returns null when no hero exists', () => {
    expect(selectHeroWidget([], NOW)).toBeNull();
  });

  it('picks the lowest priority among live heroes regardless of array order', () => {
    const poster = hero({
      widget_id: 'hero_food',
      priority: 1,
      media: { kind: 'image', url: 'https://cdn/poster.webp', aspect_ratio: '7:2' },
    });
    const legacy = hero({
      widget_id: 'hero_rush_091',
      priority: 2,
      copy: { headline: 'Flat 40% OFF' },
      schedule: {
        starts_at_utc: '2026-11-01T00:00:00Z',
        expires_at_utc: '2026-12-31T18:29:00Z',
        on_expire_action: 'LOCK_OVERLAY',
      },
    });
    // Array order puts the legacy hero first; priority must still win.
    expect(selectHeroWidget([legacy, poster], NOW)?.widget_id).toBe('hero_food');
  });

  it('never lets a not-yet-open hero block a live one', () => {
    const scheduled = hero({
      widget_id: 'hero_future',
      priority: 1,
      copy: { headline: 'Soon' },
      schedule: {
        starts_at_utc: '2026-12-15T00:00:00Z',
        expires_at_utc: '2026-12-31T00:00:00Z',
        on_expire_action: 'LOCK_OVERLAY',
      },
    });
    const live = hero({
      widget_id: 'hero_food',
      priority: 2,
      media: { kind: 'image', url: 'https://cdn/poster.webp', aspect_ratio: '7:2' },
    });
    expect(selectHeroWidget([scheduled, live], NOW)?.widget_id).toBe('hero_food');
  });
});
