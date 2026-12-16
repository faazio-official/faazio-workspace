export type AppBrand = 'FOOD' | 'MART' | 'PHARMA';

/**
 * Pool a `taxonomy.categories` row belongs to. `MAIN_APP_HEADER` is the standalone main app header
 * pool: a header-only category (e.g. "Electronics") belongs to no vendor sub-app and drills into its
 * own sub-categories (e.g. "Android", "iPhone"). No product or seller carries this value.
 */
export type CategoryApp = AppBrand | 'MAIN_APP_HEADER';

export interface Product {
  id: string;
  name: string;
  price: number;
  emoji: string;
  image: string;
  desc: string;
  /** Tamil display name (server translation, 0107). Empty/absent → fall back to `name`. */
  nameTa?: string;
  /** Tamil display description (server translation, 0107). Empty/absent → fall back to `desc`. */
  descTa?: string;
  /**
   * The product's name/description in Tamil, Kannada, Hindi and Malayalam, keyed by language
   * (migration 0214). Server-set on the detail read only; the display helpers read it before the
   * legacy `nameTa`/`descTa` columns and fall back to English.
   */
  translations?: Record<string, { name?: string; desc?: string } | string | undefined>;
  rating: number;
  app: AppBrand;
  category: string;
  badge?: string;
  badgeBg?: string;
  shop?: string;
  reviewsCount?: number;
  unit?: string;
  /** Pre-discount / list price, if the item is on offer. Mirrors the backend MRP field. */
  originalPrice?: number;
  /** Structured pack size (0137); `unit` remains the derived display string. */
  packType?: string;
  netQty?: number;
  netUnit?: string;
  /** Ordered extra images for the PDP carousel (primary `image` stays first). */
  gallery?: string[];
  /** Product-level Rx flag (the stock row mirrors it for availability). */
  isPrescription?: boolean;
  /** Sibling SKUs in the same variant group (sizes/shades). Detail read only. */
  variants?: ProductVariant[];
  /**
   * Facetable product attributes, e.g. `{ processor: 'Apple M2', ram: '16GB',
   * brand: 'Apple' }`. Search facets are derived from these attributes across
   * the matched result set — never hand-mapped per keyword.
   */
  attributes?: Record<string, string | number | string[]>;
  /**
   * Ordered dish/product specifications for the detail page: the superadmin facet the seller applied,
   * resolved to its group and label (Patty: Grilled Chicken, Bun: Brioche). Absent on a listing with
   * no facet tags. Display-only — never a price.
   */
  specs?: ProductSpec[];
  /**
   * Id of the `StoreProfile` this product is sold by / picked up from.
   * Drives store-backed self-pickup points at checkout.
   */
  storeId?: string;
  /** True = vegetarian dish, false = non-vegetarian, absent = unclassified. */
  isVeg?: boolean;
  /**
   * Straight-line distance from the shopper's live location, in kilometres.
   * Only present on `GET /products/nearby` (server-computed); absent elsewhere.
   */
  distanceKm?: number;
  /**
   * The item has sibling size/pack SKUs in its variant group; its Add pill reads "Add ⌃".
   * Server-computed (`internal/catalog`); absent on authored copy.
   */
  hasVariants?: boolean;
  /**
   * Server-computed availability for an item with its own IST selling windows (0195). `false` means
   * the item is outside every window right now; `nextAvailableAt` is the label for the next opening
   * ("Today, 4:00 PM"). Absent = the item inherits the shop's open/close window.
   */
  isAvailableNow?: boolean;
  nextAvailableAt?: string;
  /**
   * Inline sponsored card (0208): the server injected this bought item into an organic rail and
   * flagged it. The card renders a small "Ad" pill and mesures itself with `slotId`, billing a click
   * with `impressionToken`. Never set by a seller and never set client-side.
   */
  isSponsored?: boolean;
  slotId?: string;
  impressionToken?: string;
  /**
   * True when this row is a `directory.menus` dish that search merged into the result list, not a
   * catalogue listing: the card opens the dish's restaurant and shows its "Sold out" state.
   */
  isDish?: boolean;
  /** The dish's seller stock toggle (`directory.menus.in_stock`); absent on a catalogue row. */
  inStock?: boolean;
}

/** One resolved specification row on a product/dish detail page: its group and its label. */
export interface ProductSpec {
  group: string;
  label: string;
  /** Tamil label (0141); empty/absent → fall back to `label`. */
  nameTa?: string;
}

/** One IST selling window on a product or dish (migration 0195). */
export interface AvailabilitySlot {
  start: string;
  end: string;
}

/** One sibling SKU in a variant group (catalog.products.variant_group_id, 0137). */
export interface ProductVariant {
  id: string;
  label: string;
  price: number;
  originalPrice?: number;
  unit?: string;
  available: boolean;
  order: number;
  /**
   * This pack's own IST selling window (0195), evaluated by the gateway on the read. `false` means the
   * pack is outside its window even if a sibling is open; `nextAvailableAt` names the next opening.
   */
  isAvailableNow?: boolean;
  nextAvailableAt?: string;
}

export interface MartProduct extends Product {
  app: 'MART';
  reviews: number;
  /** Vendor this row is sold by. Required — drives campaigns, vendor drill-in, pickup. */
  storeId: string;
}

export interface PharmaProduct extends Product {
  app: 'PHARMA';
}

export interface FoodProduct extends Product {
  app: 'FOOD';
  categories: string[];
}

export interface StoreProfile {
  id: string;
  name: string;
  /** Tamil display copy (server translation, 0108). Empty → fall back to `name`/`desc`. */
  nameTa?: string;
  descTa?: string;
  app: AppBrand;
  categories: string[];
  rating: number;
  reviewsCount?: number;
  deliveryTime: string;
  distance: string;
  coverImage: string;
  emoji: string;
  desc: string;
  offerTag?: string;
  isVeg?: boolean;
  /** Pickup address. Present → the store itself is a valid self-pickup point. */
  address?: string;
  /** Pickup contact phone for the store. */
  phone?: string;
  /** Pickup hours for the store. */
  hours?: string;
  /**
   * Public shop licence numbers (shown on the store profile). FOOD shops carry FSSAI; PHARMA shops
   * carry their drug-selling licence. Absent when the vendor has not supplied one.
   */
  fssaiNumber?: string;
  drugLicenseNumber?: string;
  /**
   * Active hours (0155), `HH:MM` in IST — the window the shop accepts orders in. Cards of a closed
   * shop render greyscale; absent/equal clocks mean "always open" (see `utils/storeHours`).
   */
  openTime?: string;
  closeTime?: string;
  /**
   * The seller's manual pause (0199) and the server's resolved orderable flag. Both travel on every
   * store read, so a card greys a paused shop immediately instead of waiting for its hours to close
   * (see `utils/storeHours`).
   */
  manualClosed?: boolean;
  isOpen?: boolean;
  latitude?: number;
  longitude?: number;
  /** Straight-line distance from the shopper's live location (nearby reads). */
  distanceKm?: number;
}

/** Mart "Deals of the Day" product (owner: features/ecommerce). */
export interface MartDeal {
  id: string;
  brand: string;
  name: string;
  /** Tamil display name (server translation). Empty → fall back to `name`. */
  nameTa?: string;
  size: string;
  price: number;
  originalPrice: number;
  discountTag: string;
  imageUrl: string;
  emoji: string;
  /** User rating shown on the minimal deal card; hidden when absent. */
  rating?: number;
  /** Optional green claim line under the price (e.g. "Lowest price in 30 days"). */
  priceNote?: string;
  /** Vendor/store this deal is sold by; present on server rows, absent on authored copy. */
  storeId?: string;
  /** The item has sibling size/pack SKUs; its Add pill reads "Add ⌃". */
  hasVariants?: boolean;
  /** Inline sponsored card (0208): the server's "Ad" flag, its slot and its impression token. */
  isSponsored?: boolean;
  slotId?: string;
  impressionToken?: string;
}

export interface NearbyOffer extends Product {
  distance: string;
}

export interface CartItem {
  id: string;
  name: string;
  price: number;
  quantity: number;
  emoji: string;
  imageUrl?: string;
  originalPrice?: number;
  qtyDesc?: string;
  category?: CartCategory;
}

export type CartCategory = 'MART' | 'FOOD' | 'PHARMA';

export interface Review {
  id: string;
  user: string;
  avatar?: string;
  rating: number;
  comment: string;
  date: string;
}

export interface Address {
  id: string;
  label: string;
  address: string;
  isDefault?: boolean;
}

/**
 * How an order is fulfilled at checkout. Defaults to delivery; pickup waives the
 * delivery fee and routes to a pickup point instead of a delivery address.
 * Contract the future Go Chi backend will mirror.
 */
export type FulfillmentMode = 'DELIVERY' | 'PICKUP';

/** A self-pickup location an order can be collected from (owner: features/cart). */
export interface PickupPoint {
  id: string;
  name: string;
  address: string;
  phone: string;
  hours: string;
  isActive?: boolean;
}

/** Address tag pill shown on the "Saved Addresses" screen (owner: features/profile). */
export type AddressTag = 'HOME' | 'WORK' | 'OTHER';

/** A saved delivery address card (owner: features/profile / Saved Addresses). */
export interface SavedAddress {
  id: string;
  tag: AddressTag;
  isDefault?: boolean;
  name: string;
  phone: string;
  address: string;
  /**
   * Exact delivery point, paired. Absent on a row saved before coordinates were stored or on one
   * that was never pinned — callers must fall back to forward-geocoding `address`, never invent a
   * point. A stored point is what proximity auto-select and delivery pricing use.
   */
  latitude?: number;
  longitude?: number;
}

export interface Coupon {
  code: string;
  discountPercent: number;
  label: string;
  minOrder?: number;
  isFreeDelivery?: boolean;
}

export interface ExploreItem {
  id: string;
  name: string;
  price: number;
  rating: string;
  emoji: string;
  img: string;
  shop: string;
}

export interface ExploreStack {
  id: string;
  title: string;
  subtitle: string;
  type: AppBrand;
  accent: string;
  items: ExploreItem[];
}

export interface SpecItem {
  label: string;
  value: string;
}

/** Account order history entry (owner: features/profile). */
export interface PastOrder {
  id: string;
  item: string;
  store: string;
  price: number;
  date: string;
  status: string;
  app: AppBrand;
  /**
   * Vendor this order was placed with, resolved at placement (vendor identity
   * snapshot). Drives the derived rating-eligibility gate — never a stored flag.
   */
  storeId?: string;
}

/** Delivery status of an order shown on the My Orders screen. */
export type OrderStatus = 'Delivered' | 'Shipped' | 'Processing' | 'Cancelled';

/** Snapshot of where a self-pickup order is collected from (owner: features/profile). */
export interface PickupAddress {
  name: string;
  address: string;
  hours?: string;
}

/** One tappable status filter on the My Orders screen (owner: features/profile). */
export type MyOrdersStatusFilter =
  | 'All Orders'
  | 'Processing'
  | 'Shipped'
  | 'Delivered'
  | 'Cancelled';

/** Rich order card fixture for the My Orders screen (owner: features/profile). */
export interface MyOrder {
  id: string;
  orderNumber: string;
  orderDateTime: string;
  productName: string;
  variant: string;
  qty: number;
  price: number;
  status: OrderStatus;
  statusDate: string;
  emoji: string;
  /** Sub-app the order belongs to (drives the My Orders sub-app rail). */
  app: AppBrand;
  /** Fulfillment mode. Absent = delivery (back-compat with existing fixtures). */
  fulfillment?: FulfillmentMode;
  /**
   * Where the order is collected from. Present only when `fulfillment` is
   * PICKUP — a snapshot taken at placement time so the detail screen stays a
   * dumb renderer (mirrors a real backend).
   */
  pickup?: PickupAddress;
  /**
   * Id of the real `Product` this order maps to (searched via `getProductById`).
   * Absent = the order has no drill-in to a product detail page.
   */
  productId?: string;
  /**
   * Vendor this order was placed with, resolved once at placement and snapshotted
   * (so old orders keep resolving to the same vendor). Drives the derived
   * rating-eligibility gate — never a stored flag.
   */
  storeId?: string;
}

/** Status filter definition (labels only — counts are derived at runtime). */
export interface MyOrdersStatusFilterItem {
  name: MyOrdersStatusFilter;
}

/** Signed-in user profile (owner: features/profile / My Account). */
export interface UserProfile {
  name: string;
  email: string;
  phone: string;
}

/** Smart Saver membership summary (owner: features/profile / My Account). */
export interface SaverMembership {
  title: string;
  savedLabel: string;
  savedAmount: number;
}

/** One My Orders status column (owner: features/profile / My Account). */
export interface OrderStatusCount {
  key: string;
  label: string;
  count: number;
}

/** One tappable row in the Account navigation list (owner: features/profile). */
export interface AccountNavRow {
  key: string;
  icon: string;
  title: string;
  subtitle: string;
}

/** Grouped navigation rows for the My Account screen. */
export interface AccountNavGroup {
  key: string;
  /** Section label rendered above the group's card (e.g. "Profile settings"). */
  title?: string;
  rows: AccountNavRow[];
}

/** One info row in the "Your Details" screen (owner: features/profile). */
export interface UserDetailRow {
  icon: string;
  title: string;
  subtitle: string;
}

/** Source-of-truth payload for the "Your Details" screen. */
export interface UserDetailsData {
  accountId: string;
  personalInfo: UserDetailRow[];
  preferences: UserDetailRow[];
  securityTitle: string;
  securitySubtitle: string;
}

/**
 * One facet option applied to a menu dish, resolved by the gateway to its group and label so a card
 * can badge the dish without reading the taxonomy (`GET /stores/{id}/menu`).
 */
export interface DishAttribute {
  optionId: string;
  groupName: string;
  label: string;
  /** Tamil label (0141); empty/absent = fall back to `label`. */
  nameTa?: string;
}

/** One choice inside a dish variant or modifier group (0233). `priceDelta` is in paisa. */
export interface DishOption {
  id: string;
  label: string;
  labelTa?: string;
  priceDelta: number;
  isVeg?: boolean;
  isDefault?: boolean;
}

/** A dish variant group (Half / Full) or modifier group (extras) with min/max select bounds. */
export interface DishOptionGroup {
  id: string;
  name: string;
  minSelect: number;
  maxSelect: number;
  required?: boolean;
  options: DishOption[];
}

/** Food "today's special" dish (owner: features/food). */
export interface SpecialDish {
  id: string;
  dishName: string;
  restaurant: string;
  /**
   * The restaurant/vendor id (`directory.stores` or `directory.dining_venues`) the dish belongs to.
   * Set on server-backed dishes so the customer PDP can load "Recommended" dishes from the same menu.
   */
  restaurantId?: string;
  /** Tamil display copy (server translation, 0108). Empty → fall back to the English field. */
  dishNameTa?: string;
  descriptionTa?: string;
  restaurantTa?: string;
  price: number;
  /** List price (MRP) in whole rupees; a discount exists only when `mrp > price`. Never synthesized. */
  mrp?: number;
  image: string;
  isVeg: boolean;
  description: string;
  cuisine?: string;
  rating?: number;
  deliveryTime?: string;
  /**
   * Server-computed IST selling window for the dish (0195). `false` means the dish is outside every
   * window right now and `nextAvailableAt` names the next opening ("Today, 4:00 PM"). Absent = the
   * dish inherits its venue's open/close window.
   */
  availabilitySlots?: AvailabilitySlot[];
  isAvailableNow?: boolean;
  nextAvailableAt?: string;
  /** Inline sponsored dish (0208): the server's "Ad" flag, its slot and its impression token. */
  isSponsored?: boolean;
  slotId?: string;
  impressionToken?: string;
  /**
   * Menu taxonomy placement (0124), carried by `GET /stores/{id}/menu`. The restaurant screens group
   * the menu by `sectionName` → `subCategoryName` in the server's own section order; `cuisine` is only
   * the legacy fallback for a dish filed before the taxonomy existed.
   */
  sectionId?: string;
  sectionName?: string;
  subCategoryId?: string;
  subCategoryName?: string;
  /** Dietary classification the seller picked (VEG / NON_VEG / EGG); `isVeg` stays the veg mark. */
  dietaryType?: 'VEG' | 'NON_VEG' | 'EGG';
  /** Superadmin facet options applied to the dish (Patty: Chicken, Bun: Brioche, …). */
  attributeOptionIds?: string[];
  /** The same selection resolved to group + label, for the dish card and detail badges. */
  attributes?: DishAttribute[];
  /** Seller-owned storefront section (0233); wins over the taxonomy heading when present. */
  storeSectionId?: string;
  storeSectionName?: string;
  /** Portion groups (Half / Full) and paid add-on groups defined by the seller. */
  variantGroups?: DishOptionGroup[];
  modifierGroups?: DishOptionGroup[];
  /**
   * The seller's In stock / Out of stock toggle. `false` means the dish stays on the menu but shows
   * a "Sold out" badge and cannot be added — checkout refuses it too.
   */
  inStock?: boolean;
  /**
   * True when this card came from a `directory.menus` dish (a Food search hit) rather than a
   * catalogue row: the search shell opens the restaurant instead of a product page for it.
   */
  isDish?: boolean;
}

/** Top-of-week dish rail entry (owner: features/food). */
export interface TopOfWeekDish {
  id: string;
  name: string;
  price: number;
  emoji: string;
  image: string;
  desc: string;
  rating: string | number;
  reviewsCount?: number;
  time?: string;
  /** True = vegetarian, false = non-vegetarian, absent = unclassified. */
  isVeg?: boolean;
}

/** Pharma department filter (owner: features/pharma). */
export interface PharmaCategory {
  id: string;
  name: string;
  count: string;
  icon: string;
}

/** Home explore sector tile (owner: features/home). */
export interface PortalSector {
  emoji: string;
  name: string;
  tagline: string;
  imageUrl: string;
  themeColor: string;
  app: AppBrand;
}

/** Home top ad banner slide (owner: features/home). */
export interface AdSlide {
  title: string;
  tagline: string;
  badge: string;
  imageUrl: string;
  targetApp: AppBrand;
}

/** Home sponsored ad card (owner: features/home). */
export interface SponsoredAd {
  title: string;
  tagline: string;
  brand: string;
  discount: string;
  imageUrl: string;
  targetApp: AppBrand;
}

/** Home "recently viewed history" rail item (owner: features/home). */
export interface RecentlyViewedItem {
  id: string;
  name: string;
  price: number;
  emoji: string;
  imageUrl: string;
  activityTag: string;
}

/** Home "today's offers" deal card (owner: features/home). */
export interface TodaysOffer {
  dishName: string;
  originalPrice: number;
  promoPrice: number;
  restaurant: string;
  discountBadge: string;
  emoji: string;
  image: string;
}

/** Home mixed-catalog recommendation card (owner: features/home). */
export interface MixedRecommendation {
  id: string;
  name: string;
  price: number;
  sector: string;
  rating: number;
  imageUrl: string;
}

/** Home popular dining card (owner: features/home). */
export interface PopularDiningItem {
  name: string;
  cuisine: string;
  price: number;
  rating: string;
  trending: boolean;
  image: string;
}

/** Home "Mart finds" card (owner: features/home). */
export interface FaMartFind {
  name: string;
  price: number;
  rating: string;
  tag: string;
  image: string;
}

/** Home restaurant specials card (owner: features/home). */
export interface RestaurantSpecial {
  name: string;
  cuisine: string;
  price: number;
  icon: string;
  image: string;
}

/**
 * Home ad-campaign card (owner: features/home). Promotes a real Mart vendor
 * (resolved by `storeId` against the mart store directory) and a row of that
 * store's catalog products referenced **by id only** (SDUI rule — resolved via
 * `getProductById`, never duplicated). See `data/home/campaigns.ts`.
 */
export interface AdCampaign {
  id: string;
  /** Id of the `martStores` vendor this campaign promotes, resolved via `getStoreById`. */
  storeId: string;
  /** >= 2 catalog product ids from the campaign store, resolved via `getProductById`. */
  productIds: string[];
  /** Which of the two stacked home carousels this campaign renders in (1 | 2). */
  carousel: 1 | 2;
}
