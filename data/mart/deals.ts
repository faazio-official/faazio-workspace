/**
 * @static Editorial Mart presentation helpers (no fixture rows). Live deal rows come from the
 * server (`/sdui/home` + `/sdui/mart` via the catalog feeder); `dealToProduct` only shapes an
 * already-server-resolved row. See data/DATA_CONTROL.md.
 */
import type { MartDeal, Product } from '../types';

export const dealToProduct = (deal: MartDeal): Product => ({
  id: deal.id,
  app: 'MART',
  category: 'Groceries',
  name: deal.name,
  price: deal.price,
  emoji: deal.emoji,
  rating: deal.rating ?? 4.5,
  desc: `${deal.brand} · ${deal.size}`,
  badge: deal.discountTag,
  badgeBg: '#F25C3D',
  image: deal.imageUrl,
  originalPrice: deal.originalPrice,
  unit: deal.size,
  shop: deal.brand,
  attributes: { brand: deal.brand, packSize: deal.size },
});
