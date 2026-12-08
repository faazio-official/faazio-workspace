import type { SduiBanner } from '@data/home/sdui';
import { isRenderableBanner } from '../bannerGate';
import { adSlideKeys } from '../sections/adSlideKey';

function banner(overrides: Partial<SduiBanner>): SduiBanner {
  return { id: 'b1', title: 'Deal', ...overrides } as SduiBanner;
}

describe('isRenderableBanner', () => {
  it('accepts a real authored https poster', () => {
    expect(isRenderableBanner(banner({ imageUrl: 'https://img.faazio.com/sdui/image/a.webp' }))).toBe(true);
  });

  it('accepts a legacy gateway /assets poster, which the feed rewrites on read', () => {
    expect(
      isRenderableBanner(banner({ imageUrl: 'https://api.faazio.com/assets/sdui/image/a.webp' })),
    ).toBe(true);
  });

  it('never counts prototype seed artwork as the hero', () => {
    expect(
      isRenderableBanner(banner({ imageUrl: 'https://images.unsplash.com/photo-1?w=1200' })),
    ).toBe(false);
  });

  it('rejects a missing or non-https poster so the layout hero shows instead', () => {
    expect(isRenderableBanner(banner({}))).toBe(false);
    expect(isRenderableBanner(banner({ imageUrl: 'http://img.faazio.com/a.webp' }))).toBe(false);
    expect(isRenderableBanner(banner({ imageUrl: '   ' }))).toBe(false);
  });
});

describe('adSlideKeys', () => {
  it('keys an SDUI-authored shelf without slot ids and never repeats a key', () => {
    const keyed = adSlideKeys([
      { id: 'p1' },
      { id: 'p2' },
      { id: 'p1' },
      {},
    ] as never);
    expect(keyed).toEqual(['p1', 'p2', 'p1#2', 'slot-3']);
    expect(new Set(keyed).size).toBe(keyed.length);
    expect(keyed.every((key) => typeof key === 'string' && key.length > 0)).toBe(true);
  });

  it('prefers the ad-plane slot id when the row carries one', () => {
    expect(adSlideKeys([{ id: 'p1', slotId: 'slot-a' }, { id: 'p2', slotId: 'slot-b' }] as never)).toEqual([
      'slot-a',
      'slot-b',
    ]);
  });
});
