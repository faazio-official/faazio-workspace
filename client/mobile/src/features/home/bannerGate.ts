import type { SduiBanner } from '@data/home/sdui';

/**
 * Seed artwork from the design prototype. The studio strips it on publish, but a device holding an
 * older cached `/sdui/home` document can still see it — those slides never count as a real hero.
 */
const SEED_ART = /images\.unsplash\.com/i;

/** A feed-plane banner is a real hero only when it carries an https, non-seed poster. */
export function isRenderableBanner(banner: SduiBanner): boolean {
  const url = banner.imageUrl?.trim() ?? '';
  return url.startsWith('https://') && !SEED_ART.test(url);
}
