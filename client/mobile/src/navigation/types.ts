import type { NavigatorScreenParams } from '@react-navigation/native';
import type { SubAppId } from '@/state/uiStore';
import type { DietFilter } from '@/state/foodFilterStore';
import type { FoodRestaurant, SpecialDish } from '@/features/food/types';
import type { MyOrdersStatusFilter, CategoryApp } from '@data/types';

export type MainTabParamList = {
  Home: undefined;
  Favourites: undefined;
  You: undefined;
  Cart: undefined;
};

export type RootStackParamList = {
  Onboarding: undefined;
  /**
   * Phone sign-in. `resume: true` means the screen was pushed over a browsing screen
   * (guest checkout / account gate): after a successful sign-in it closes back to the
   * origin (and runs the pending gated action) instead of starting the first-run
   * language + location chain.
   */
  Login: { resume?: boolean } | undefined;
  LanguageSelection: undefined;
  Location: undefined;
  /**
   * Standalone "Pin your delivery point" map page, pushed from the Home header location chip.
   * Kept off the Home tab tree so the pin picker renders as its own screen (with a native
   * back gesture/header) instead of an in-place overlay over the feed.
   */
  PinLocation: undefined;
  MainTabs: NavigatorScreenParams<MainTabParamList> | undefined;
  SubApp: { subAppId: SubAppId; initialVendorStoreId?: string };
  /**
   * Category drill-in page (opened from the Home/Mart header rail). Renders one
   * main category's subgroups as a plain-text rail, each listing its vendors.
   */
  CategoryDrillIn: {
    /** Tapped rail chip id, resolved from the server taxonomy (`GET /categories`). */
    tabId: string;
    /** Header title — the tapped rail name (never "All Categories"). */
    title: string;
    /** Sub-app whose product pool backs this page. */
    app: 'FA_MART' | 'PHARMA';
    /**
     * The taxonomy pool the sub-category walk reads. Omitted → the same pool as `app`'s brand.
     * A `MAIN_APP_HEADER` chip (e.g. "Electronics") walks its own tree while still searching the
     * Mart product pool.
     */
    treeApp?: CategoryApp;
  };
  /** Vendor details page — removed; a store's one profile is the Mart sub-app drill-in. */
  FoodApp: NavigatorScreenParams<FoodStackParamList> | undefined;
  ProductDetail: { product: any };
  /** First-class cross-sub-app search. Food keeps its own nested Search. */
  Search: { subApp: 'HOME' | SubAppId; initialQuery?: string; initialMode?: string };
  /**
   * Central "Your Cart" checkout page, pushed from any app (back returns).
   * Passing `restaurantId` scopes the page to that restaurant's lines (isolated
   * cart). Every caller passes a params object explicitly — `{}` for the common
   * cart, `{ restaurantId, restaurantName }` from a restaurant page — so a stale
   * scope never leaks between entries. (The object stays `| undefined`; a
   * required-param object trips React Navigation's composite navigate typing.)
   */
  Cart:
    | {
        restaurantId?: string;
        restaurantName?: string;
        couponCode?: string;
        /**
         * Pills open the page in their own scope: `app` = one vertical (Mart / Food /
         * Pharma home pill), `storeId` = one vendor inside it (the vendor page pill).
         * No scope = the common cart, every line.
         */
        app?: 'MART' | 'FOOD' | 'PHARMA';
        storeId?: string;
      }
    | undefined;
  /** "You" — account page, pushed from any app (back returns). */
  You: undefined;
  /**
   * UPI return leg (`faazio://payment/callback`). Verifies the order's payment status against the
   * server and shows the authoritative result; `status` is only a hint, never trusted.
   */
  PaymentCallback: { orderId?: string; status?: 'PAID' | 'FAILED' | 'PENDING' } | undefined;
  /** "My Profile" — personal info, preferences, security (pushed from Account). */
  UserDetails: undefined;
  /** Language setting — English / Tamil, device-local (pushed from Account). */
  Language: undefined;
  /** "Saved Addresses" — manage, select, add delivery locations (pushed from Account). */
  SavedAddresses: undefined;
  /** Permanently delete the account (pushed from Account → Privacy and security). */
  DeleteAccount: undefined;
  /** Erase selected data categories while keeping the account (pushed from Account). */
  RequestDataDeletion: undefined;
  /** "My Orders" — status tabs, sort/filter, and order cards (pushed from Account). */
  MyOrders: { initialTab?: MyOrdersStatusFilter; highlightOrderId?: string } | undefined;
  /** Durable notification inbox (notifications.outbox) opened from the My Orders bell. */
  Notifications: undefined;
  /** Full-screen masked call surface (VOIP or PSTN fallback) for the customer ↔ rider call. */
  ActiveCall: undefined;
  /** Search-results-style Favourites page (pushed from Account). */
  Favourites: undefined;
  /**
   * Per-order detail page resolved by id. `entry` distinguishes the My Orders surface (invoice
   * allowed) from the post-payment confirmation deep link (no invoice on confirmation).
   */
  OrderDetails: { orderId: string; entry?: 'orders' | 'confirmation' };
  /**
   * Vendor rating form — reachable from every vendor surface (My Orders, Order
   * Details, Mart vendor, Pharma shop, Food restaurant). Verified buyers only;
   * the gate is re-checked inside the screen.
   */
  RateVendor: { vendorId: string; vendorName?: string };
  /** Product review form — delivered buyers only; gate re-checked inside the screen. */
  RateProduct: { productId: string; productName?: string };
  /** Post-delivery order feedback form — delivered orders only; gate re-checked inside. */
  OrderFeedback: { orderId: string; orderNumber?: string };
  /** Blood Donor registration wizard + registered dashboard (pushed from Pharma). */
  BloodDonor: undefined;
  /** Targeted donor profile opened from Ask Blood matching results. */
  BloodDonorDetails: {
    donorId: string;
    requestCity: string;
    bloodGroup: import('@data/index').BloodGroup;
    /**
     * Provenance of the search that opened this route. `live`/`empty-authoritative` restricts
     * resolution to server rows (unknown id = honest missing), so a fixture donor is never shown as
     * if consented live; `offline-fallback` also allows the fixture directory.
     */
    source?: import('@/services/api/GatewayClient').ReadSource;
  };
  /**
   * Blood request detail (pushed from the donor dashboard). `source` carries the provenance of the
   * board the tap came from so a cold deep link waits for the live board and never renders a fixture
   * row as if it were server-authoritative.
   */
  BloodRequestDescription: {
    requestId: string;
    source?: import('@/services/api/GatewayClient').ReadSource;
  };
  /** Pharma store profile with products and prescription entry point. */
  /** Medical shop page for one vendor; `initialQuery` preselects its sub-category search. */
  MedicalShopDetails: { storeId: string; initialQuery?: string };
  /** FaazioRewards — coins, order streak, and the streak discount card. */
  FaazioRewards: undefined;
  /** Referral — the caller's code, referred friends and their "signed up / 50 coins" status. */
  Referral: undefined;
  /** Seller onboarding wizard: business, payout, private-bucket KYC and OTP signature. */
  SellWithUs: undefined;
  /** Admin platform-fee review queue (DISTRICT_ADMIN scoped / SUPER_ADMIN all). Role-gated in-screen. */
  FeeChangeRequests: undefined;
  /** Admin application queue (DISTRICT_ADMIN scoped / SUPER_ADMIN all). Role-gated in-screen. */
  SellerRequests: undefined;
  /** One seller application review with KYC verification + activation. Role-gated in-screen. */
  SellerRequestDetail: { sellerId: string };
  /**
   * Deals landing page — one page, five entry modes:
   * - `campaign`: a brand campaign's products (from the Home "Deals of the day" carousel).
   * - `discounts`: a vendor's discounted products (from the Mart vendor profile "View All").
   * - `martDeals` / `martEssentials`: a rail's full row list (from the rail "View All"), supplied as
   *   `productIds` resolved through the catalog — and, for a Food rail, `dishIds` resolved from the
   *   Food SDUI section (`sectionId`) and drawn as the vertical menu rows.
   * - `storeList`: a store rail's venues as a vertical list (its own "View All"), supplied as
   *   `storeIds`.
   */
  DealsLanding: {
    mode: 'campaign' | 'discounts' | 'martDeals' | 'martEssentials' | 'storeList';
    campaignId?: string;
    storeId?: string;
    /** Explicit catalog id list for the `martDeals` / `martEssentials` modes. */
    productIds?: string[];
    /** Explicit `directory.menus` dish id list for a Food rail's full list. */
    dishIds?: string[];
    /** Explicit store id list for the `storeList` mode (a store rail's full venue list). */
    storeIds?: string[];
    /** The SDUI section the list came from (Food dish list resolution). */
    sectionId?: string;
    /** The vertical the rail belongs to; `FOOD` draws the vertical dish rows. */
    vertical?: 'MART' | 'FOOD' | 'PHARMA';
    /** Optional display title for a product-list mode (defaults to the rail label). */
    title?: string;
  };
  /** Full-bleed prescription capture flow (camera can't live in the sub-app wrapper). */
  PrescriptionFlow: { presetVendorId?: string } | undefined;
};

export type FoodStackParamList = {
  FoodCategoryDrillIn: { categoryId: string; title: string; };
  FoodHome: undefined;
  Search: { initialQuery?: string; initialMode?: string } | undefined;
  /** Full restaurant profile drill-in (hero, menu, floating cart footer). `focusDish` (Home food
   *  item tap) scrolls the menu to that dish once it renders. */
  RestaurantProfile: {
    restaurant: FoodRestaurant;
    focusDish?: { id: string; name: string };
  };
  /** "View All" — every discounted dish for a restaurant, search-result-style list. */
  RestaurantOffers: { restaurant: FoodRestaurant; offers: SpecialDish[] };
  /** Full restaurant menu page — every dish + its own search bar. */
  RestaurantMenu: { restaurant: FoodRestaurant; dietFilter: DietFilter };
};
