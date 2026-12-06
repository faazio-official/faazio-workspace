import type { SduiBanner } from '@data/home/sdui';
import { isRenderableBanner } from '../bannerGate';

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
