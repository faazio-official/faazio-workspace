/**
 * @aspirational Simulates a Python + MongoDB SDUI microservice. A document tree
 * that describes the Home feed by *ID only* — every leaf references a row in the
 * catalog / directory / inventory tables rather than embedding product data.
 * Consolidates the structure of home/sections, home/rails, home/filterFeed.
 * The app still renders the legacy fixtures until the Gateway surface is wired.
 * See data/DATA_CONTROL.md.
 */
import type { AppBrand } from '../types';
import { homeSections, type HomeSectionKind } from './sections';
import { catalogIndex } from '../catalog/products';
import { storeDirectory } from '../directory/stores';
import { filterChips } from './filterFeed';
import { adCampaigns } from './campaigns';

/** One editorial hero banner (image + copy) carried by a section. Never money — prices are joined. */
export interface SduiBanner {
  id: string;
  title: string;
  subtitle?: string;
  /** Background hex for the banner card (mirrors `bgHex`). */
  accent?: string;
  imageUrl?: string;
  /** Deep link the poster opens. Banners are image-only, so the route is the only action. */
  route?: string;
  /** Coupon auto-applied to the cart when the shopper taps through the poster. */
  couponCode?: string;
}

/** A Home feed section, resolved by ID only. */
export interface SduiSection {
  id: HomeSectionKind;
  /** Server widget kind (`heroCarousel`, `productRail`, …). Absent on legacy documents, where the
   * screen falls back to dispatching on `id`. */
  kind?: string;
  /** Locked mobile geometry metadata for the kind (columns, image aspect). */
  preset?: Record<string, unknown>;
  /** Taxonomy leaves an `auto` fill expands in the shopper's district. */
  taxonomyCategoryIds?: string[];
  /** Dynamic rails drop out of the feed when their server join is empty (default true). */
  hideWhenEmpty?: boolean;
  title: string;
  subtitle?: string;
  accent: string;
  /** How the compile pass fills the rail: `pinned` (ids exactly), `pinned_auto` (ids first, then
   * the newest approved products of the shopper's district) or `auto` (newest approved only). */
  fillMode?: 'pinned' | 'pinned_auto' | 'auto';
  /** Upper bound for the section's rows; absent means the rail's own default. */
  limit?: number;
  /** Row order the compile pass applies (`newest` | `discount` | `top_rated` | `price_asc`). */
  sort?: string;
  /** District codes the section is restricted to; empty means every district. */
  districtIds?: string[];
  /** Catalog product ids shown in this section's rail. */
  productIds: string[];
  /** Trailing CTA label drawn right of the title ("View all"). Absent means no CTA. */
  seeAllLabel?: string;
  /** Deep link the CTA opens (`faazio://mart`, `faazio://food`, …). Falls back to the section's app. */
  seeAllRoute?: string;
  /** Store ids shown in this section. */
  storeIds?: string[];
  /** Optional per-chip product ids (filter feed). */
  chips?: { id: string; label: string; accent: string; productIds: string[] }[];
  /** Optional editorial hero banners (Mart hero rail). */
  banners?: SduiBanner[];
  /** Optional editorial vendor campaigns (Home "Deals of the day" drill-in). */
  campaigns?: SduiCampaign[];
}

/**
 * One editorial vendor campaign carried by the Home "Deals of the day" section: a
 * real vendor (`storeId`) + that vendor's catalog products, referenced by id only
 * (prices/images are joined at compile time). Served by the gateway's
 * `GET /home/campaigns(/{id})` anon projection; the section just carries the defs.
 */
export interface SduiCampaign {
  id: string;
  storeId: string;
  productIds: string[];
  carousel: 1 | 2;
}

/** Resolve catalog ids for a set of product ids that exist in the index. */
function resolveProductIds(ids: string[]): string[] {
  const index = new Set(catalogIndex.map((e) => e.id));
  return ids.filter((id) => index.has(id));
}

/** Store ids for a given app that exist in the directory. */
function resolveStoreIds(app: AppBrand): string[] {
  const storeApps: Record<string, 'MART' | 'FOOD'> = { FOOD: 'FOOD', MART: 'MART' };
  return storeDirectory.filter((s) => s.app === (storeApps[app] ?? 'MART')).map((s) => s.id);
}

/**
 * Editorial poster fallbacks — the single owner of the "this photo failed / this row has no photo"
 * artwork every surface falls back to. These used to be per-component Unsplash literals inside
 * `MartImage`, `PharmaImage`, `food/constants/assets` and `pharmaService`; keeping them here means one
 * poster per surface, edited in one place, and no component invents its own stock photo.
 *
 * They are display-only art (never money, never a product row), so they follow the same rule as a
 * `banners` leaf: an image URL and nothing else. They ship with the bundle (`@static`) because they
 * are the client's last resort when a *server* image 404s.
 */
export const sduiPosterFallbacks = {
  /** Mart card photo when the catalog row's image is missing or fails to load. */
  mart: 'https://images.unsplash.com/photo-1542838132-92c53300491e?fm=jpg&fit=crop&q=80&w=500&h=500',
  /** Food dish photo (`RemoteImage variant="dish"`). */
  foodDish: 'https://images.unsplash.com/photo-1563379091339-03b21ab4a4f8?fm=jpg&fit=crop&q=80&w=500&h=500',
  /** Food restaurant / venue cover (`RemoteImage variant="restaurant"`). */
  foodRestaurant: 'https://images.unsplash.com/photo-1517248135467-4c7edcad34c4?fm=jpg&fit=crop&q=80&w=800&h=600',
  /** Pharma medicine / health card photo. */
  pharma: 'https://images.unsplash.com/photo-1584308666744-24d5c474f2ae?fm=jpg&fit=crop&q=80&w=500&h=500',
} as const;

/**
 * Curated restaurant catalogue — demo restaurant ids (`tr-*`), seeded as FOOD `directory.stores`
 * rows since `0206` dropped `directory.dining_venues`. Retained in the Food SDUI doc as the demo
 * restaurant catalogue; the mobile Food home no longer renders a Top Rated rail from it (the
 * `FOOD_HERO` ad banner occupies that slot), so it is not resolved by `restaurantFeedService`
 * today. Home's "Most Rated Restaurants" is a *store* rail, so it uses `mostRatedDining`
 * (resolved store ids) instead — the two use one id space but stay separate sections so a demo
 * pin never leaks into Home.
 */
const MOST_RATED_RESTAURANT_VENUE_IDS = ['tr-1', 'tr-2', 'tr-3', 'tr-4', 'tr-5', 'tr-6'];

const FILTER_FEED: SduiSection['chips'] = filterChips.map((chip) => ({
  id: chip.id,
  label: chip.label,
  accent: chip.accent,
  productIds: resolveProductIds(chipProductIds(chip.id)),
}));

function chipProductIds(chipId: string): string[] {
  switch (chipId) {
    case 'trendy': return ['men-1', 'hbd-1', 'rvm-2'];
    case 'fashion': return ['men-1', 'men-3', 'wom-2', 'kid-3'];
    case 'homeAppliances': return ['hbd-2', 'rvm-4'];
    case 'fastFood': return ['lm-1', 'bf-1', 'bf-2'];
    case 'snacks': return ['rvg-4'];
    case 'hotMeals': return ['m-seafood-ramen', 'm-chicken-rice', 'm-mushroom-soup', 'm-crispy-dumplings'];
    case 'skincare': return ['hs-1', 'hs-4'];
    case 'freshVeggies': return ['nb-3', 'rvg-1'];
    case 'coughSyrup': return ['ph-c1', 'ph-c2', 'ph-c3'];
    default: return [];
  }
}

/**
 * Curated "Today's Special" dish order, used by the Food rail (`foodSpecials`). Raw `sp-*` ids so
 * the seed generator fails loudly on a typo (all exist in `catalogIndex`); prices are joined at
 * compile time by the gateway.
 */
const TODAYS_SPECIAL_PRODUCT_IDS = [
  'sp-1', 'sp-2', 'sp-3', 'sp-4', 'sp-5', 'sp-6', 'sp-7', 'sp-8',
  'sp-9', 'sp-10', 'sp-11', 'sp-12', 'sp-13', 'sp-14', 'sp-15', 'sp-16',
];

export const homeSdui: SduiSection[] = [
  // Mart-only sections live in the same Home doc so the Mart feed has one merchandising owner
  // (super-admin SDUI editor) and the mock/remote shapes match exactly. `HomeView` skips unknown
  // ids (`default → null`); `martService.fetchMartFeed` is the only reader. The `md-*`/`gr-*` ids
  // are raw here (not `resolveProductIds`) so the seed generator can fail loudly on a typo.
  {
    id: 'martHero',
    title: 'Mart Highlights',
    accent: '#F25C3D',
    productIds: [],
    banners: [
      { id: 'hb-1', title: 'Big Savings Everyday', subtitle: 'UP TO 50% OFF', accent: '#FFF8D6', imageUrl: 'https://images.unsplash.com/photo-1542838132-92c53300491e?fm=jpg&fit=crop&q=80&w=400&h=400' },
      { id: 'hb-2', title: 'Fresh Groceries Doorstep', subtitle: 'FREE DELIVERY', accent: '#E8F5E9', imageUrl: 'https://images.unsplash.com/photo-1579113800032-c38bd1625818?fm=jpg&fit=crop&q=80&w=400&h=400' },
      { id: 'hb-3', title: 'Electronics Mega Sale', subtitle: 'FLAT 40% OFF', accent: '#FFF3E0', imageUrl: 'https://images.unsplash.com/photo-1498050108023-c5249f4df085?fm=jpg&fit=crop&q=80&w=400&h=400' },
    ],
  },
  // Home top hero: the paid `HOME_HERO` placement renders first; these editorial `banners` are the
  // DB-driven house fallback shown when no LIVE paid fill exists (same contract as `martHero`/
  // `foodHero`). Without them the top of Home collapsed to a blank band.
  {
    id: 'adBanner',
    title: 'Offers',
    accent: '#111827',
    productIds: [],
    banners: [
      { id: 'hbh-1', title: 'One App, Everything You Need', subtitle: 'MART · FOOD · PHARMA', accent: '#E0E7FF', imageUrl: 'https://images.unsplash.com/photo-1607083206869-4c7672e72a8a?fm=jpg&fit=crop&q=80&w=800&h=450' },
      { id: 'hbh-2', title: 'Fresh Groceries Delivered', subtitle: 'FREE DELIVERY ON ₹499+', accent: '#E8F5E9', imageUrl: 'https://images.unsplash.com/photo-1542838132-92c53300491e?fm=jpg&fit=crop&q=80&w=800&h=450' },
      { id: 'hbh-3', title: 'Order Food in Minutes', subtitle: 'LOCAL FAVOURITES', accent: '#FFF3E0', imageUrl: 'https://images.unsplash.com/photo-1504674900247-0877df9cc836?fm=jpg&fit=crop&q=80&w=800&h=450' },
    ],
  },
  // Home "Hot Brand Deals" — the section itself is a portal-owned container for the vendor
  // campaigns the app renders in the two Home carousels; its own productIds are unused by
  // `BrandCampaignsSection` (kept for shape parity).
  {
    id: 'hotBrandDeals',
    title: 'Hot Brand Deals',
    accent: '#1627E9',
    // The section is a portal-owned container for the vendor campaigns the app renders in the two
    // Home carousels; its own productIds are unused by `BrandCampaignsSection` (kept for shape parity).
    productIds: resolveProductIds(['hbd-1', 'hbd-2', 'hbd-3', 'hbd-4', 'hbd-5']),
    campaigns: adCampaigns.map((c) => ({
      id: c.id,
      storeId: c.storeId,
      productIds: c.productIds,
      carousel: c.carousel,
    })),
  },
  { id: 'dealsOfDay', title: 'Daily Essentials', accent: '#F25C3D', productIds: resolveProductIds(['md-1', 'md-2', 'md-3', 'md-4', 'md-5', 'md-6']) },
  // Mart "Deals of the Day" and "Daily Essentials" rails — portal-editable id lists (were split:
  // Deals lived in code, Essentials in SDUI). Money is joined at compile time by the gateway.
  { id: 'martDeals', title: 'Deals of the Day', accent: '#F25C3D', productIds: ['md-1', 'md-2', 'md-3', 'md-4', 'md-5', 'md-6'] },
  { id: 'martEssentials', title: 'Daily Essentials', accent: '#0F766E', productIds: ['gr-p3', 'gr-p4', 'gr-p5', 'gr-p6', 'gr-p7'] },
  // Food-only section, same pattern as the Mart rails: lives in the Home doc so Food has one
  // merchandising owner (super-admin SDUI editor) and the mock/remote shapes match. Only
  // `restaurantFeedService.fetchRestaurantFeed` reads it (via `GET /sdui/food`); `HomeView` skips
  // the unknown id. Banners are editorial (never money) and render as the organic fallback when the
  // paid `FOOD_HERO` placement has no LIVE fill. Raw ids so the seed generator can fail loudly.
  {
    id: 'foodHero',
    title: 'Food Highlights',
    accent: '#1E5D44',
    productIds: [],
    banners: [
      { id: 'fb-1', title: 'Restaurant Deals Near You', subtitle: 'UP TO 40% OFF', accent: '#E8F5E9', imageUrl: 'https://images.unsplash.com/photo-1504674900247-0877df9cc836?fm=jpg&fit=crop&q=80&w=800&h=450' },
      { id: 'fb-2', title: 'Biryani Festival', subtitle: 'FLAT ₹150 OFF', accent: '#FFF3E0', imageUrl: 'https://images.unsplash.com/photo-1563379091339-03b21ab4a4f8?fm=jpg&fit=crop&q=80&w=800&h=450' },
      { id: 'fb-3', title: 'Late Night Cravings', subtitle: 'FREE DELIVERY', accent: '#EDE9FE', imageUrl: 'https://images.unsplash.com/photo-1555396273-367ea4eb4db5?fm=jpg&fit=crop&q=80&w=800&h=450' },
    ],
  },
  // Food-only dish rail: the super-admin SDUI editor owns "Today's Special Near You" order
  // (ID-only, money joined). Served on `GET /sdui/food` and read by
  // `restaurantFeedService.fetchRestaurantFeed`; `HomeView` skips the id (`default → null`).
  // Raw `sp-*` ids so the seed generator fails loudly on a typo (all exist in `catalogIndex`).
  {
    id: 'foodSpecials',
    title: "Today's Special",
    accent: '#1E5D44',
    productIds: TODAYS_SPECIAL_PRODUCT_IDS,
  },
  // Pharma-only sections. Same pattern as Mart/Food: they live in the Home doc so Pharma has one
  // merchandising owner (super-admin SDUI editor) and the mock/remote shapes match. Served on the
  // dedicated `GET /sdui/pharma`; `HomeView` skips the unknown ids. Rx-gated categories
  // (hypertension/asthma/fever) are deliberately excluded from these public rails. Raw `ph-*` ids
  // so the seed generator fails loudly on a typo (all exist in `catalogIndex`).
  {
    id: 'pharmaHero',
    title: 'Pharma Highlights',
    accent: '#0E7490',
    productIds: [],
    banners: [
      { id: 'phb-1', title: 'Health Essentials', subtitle: 'UP TO 30% OFF', accent: '#E0F2FE', imageUrl: 'https://images.unsplash.com/photo-1584017911766-d451b3d0e843?fm=jpg&fit=crop&q=80&w=800&h=450' },
      { id: 'phb-2', title: 'Free Delivery', subtitle: 'ON ORDERS ABOVE ₹499', accent: '#E8F5E9', imageUrl: 'https://images.unsplash.com/photo-1607619056574-7b8d304f2c38?fm=jpg&fit=crop&q=80&w=800&h=450' },
      { id: 'phb-3', title: 'Upload Prescription', subtitle: 'FASTEST FULFILMENT', accent: '#F3E8FF', imageUrl: 'https://images.unsplash.com/photo-1584308666744-24d5c474f2ae?fm=jpg&fit=crop&q=80&w=800&h=450' },
    ],
  },
  // Popular Medicines rail — portal-editable order of OTC products (money joined at compile time).
  { id: 'pharmaPopular', title: 'Popular Medicines', accent: '#0E7490', productIds: ['ph-t1', 'ph-c1', 'ph-s1', 'ph-otc3', 'ph-om1'] },
  // Health Essentials rail — portal-editable order of OTC/device products (Rx excluded).
  { id: 'pharmaEssentials', title: 'Health Essentials', accent: '#0E7490', productIds: ['ph-cal3', 'ph-dig4', 'ph-per2', 'ph-per3', 'ph-ayur2'] },
  // Paid placement: the doc owns the slot order, the ad-server (`GET /ads/live`) owns the fill.
  // No productIds are baked in — the app resolves LIVE ads at render time (they expire).
  { id: 'sponsoredRail', title: 'Sponsored picks', accent: '#B45309', productIds: [] },
  // Home "Most Rated Restaurants": a *store* rail joined by the gateway against `directory.stores`.
  { id: 'mostRatedDining', title: 'Most Rated Restaurants', accent: '#1E5D44', productIds: [], storeIds: resolveStoreIds('FOOD') },
  // Food restaurant catalogue: the demo `tr-*` curation. Served only on `GET /sdui/food`;
  // `HomeView` skips the id. Retained as the demo catalogue (the mobile Food home no longer
  // renders a Top Rated rail); splitting it off `mostRatedDining` keeps demo pins out of Home.
  { id: 'mostRatedVenues', title: 'Top Rated Restaurants', accent: '#1E5D44', productIds: [], storeIds: MOST_RATED_RESTAURANT_VENUE_IDS },
  { id: 'recentlyViewedMart', title: 'Recently Viewed — Mart', accent: '#1627E9', productIds: resolveProductIds(['rvm-1', 'rvm-2', 'rvm-3', 'rvm-4']) },
  { id: 'recentlyViewedFood', title: 'Recently Viewed — Food', accent: '#1E5D44', productIds: resolveProductIds(['rvf-1', 'rvf-2', 'rvf-3']) },
  { id: 'recentlyViewedPharma', title: 'Recently Viewed — Pharma', accent: '#065F46', productIds: resolveProductIds(['rvp-1', 'rvp-2', 'rvp-3']) },
  { id: 'nearbyOffers', title: 'Nearby Offers', accent: '#111827', productIds: [] },
  { id: 'mens', title: 'Men', accent: '#1627E9', productIds: resolveProductIds(['men-1', 'men-2', 'men-3', 'men-4', 'men-5', 'men-6']) },
  { id: 'womens', title: 'Women', accent: '#1627E9', productIds: resolveProductIds(['wom-1', 'wom-2', 'wom-3', 'wom-4', 'wom-5', 'wom-6']) },
  { id: 'childrens', title: 'Kids', accent: '#1627E9', productIds: resolveProductIds(['kid-1', 'kid-2', 'kid-3', 'kid-4', 'kid-5']) },
  { id: 'hairSkinCare', title: 'Hair & Skin Care', accent: '#0F766E', productIds: resolveProductIds(['hs-1', 'hs-2', 'hs-3', 'hs-4', 'hs-5']) },
  { id: 'filterFeed', title: 'Filter Feed', accent: '#8B5CF6', productIds: [], chips: FILTER_FEED },
];

/** The canonical ordered section registry mirrors the legacy `homeSections`. */
export const sduiSectionOrder: HomeSectionKind[] = homeSections.map((s) => s.id);

export function getSduiSection(id: HomeSectionKind): SduiSection | undefined {
  return homeSdui.find((s) => s.id === id);
}
