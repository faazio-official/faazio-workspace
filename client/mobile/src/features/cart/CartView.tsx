import React, { useState, useRef, useEffect, useMemo, useCallback } from 'react';
import { neutral } from '@/theme/brandTokens';
import OverlaySurface from '@/components/shared/OverlaySurface';
import { semanticTint } from '@/theme/brandTokens';
import { categorical } from '@/theme/categorical';
import { parentRamp } from '@/theme/brandTokens';
import { SHADOW_COLOR } from '@/theme/tokens';
import { StyleSheet, View, ScrollView, TouchableOpacity, Animated, Image } from 'react-native';
import {
  ArrowLeft,
  ShoppingBag,
  ChevronDown,
  ChevronRight,
  Minus,
  Plus,
  Ticket,
  Tag,
  CheckCircle,
  Check,
  Store,
  Coins,
  Trash2,
  MapPin,
} from 'lucide-react-native';
import { hs, vs, ms } from '@/utils/responsive';
import { SPACE } from '@/theme/spacing';
import { useTabBarClearance } from '@/hooks/useTabBarClearance';
import { useNavBarScrollHandler } from '@/hooks/useAutoHideNavBar';
import { semantic } from '@/theme/brandTokens';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import EnterpriseIcon from '@/components/EnterpriseIcon';
import Checkbox from '@/components/shared/Checkbox';
import type { CartItem, CartCategory } from '@/state/cartStore';
import { getStoreIdsForItems } from '@data/cart/pickup-resolver';
import type { Coupon, FulfillmentMode, PickupPoint, SavedAddress } from '@data/types';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import AppText from '@/components/AppText';
import SlideUpSheet from '@/components/shared/SlideUpSheet';
import PaymentOptionsScreen from '@/features/cart/payment/PaymentOptionsScreen';
import FulfillmentChoiceScreen from './FulfillmentChoiceScreen';
import type { PlaceOrderPayload } from '@/features/cart/payment/PaymentOptionsScreen';
import PaymentStatusScreen from '@/features/cart/payment/PaymentStatusScreen';
import PaymentFailedScreen from '@/features/cart/payment/PaymentFailedScreen';
import { buildUpiIntent, launchUpiPayment } from '@/features/cart/payment/UpiIntent';
import { askForNotificationPermission } from '@/state/notificationPermissionStore';
import { useStoreHoursStore } from '@/state/storeHoursStore';
import { useStoreStatus } from '@/hooks/useStoreStatus';
import { detectUpiApps, type UpiApp } from '@/services/upi';
import BreakdownCard from '@/features/cart/payment/components/BreakdownCard';
import { checkoutErrorMessage, computeTotals, DEFAULT_DELIVERY_FEE_PAISA } from './utils';
import type { CheckoutStep, DeliveryFeeBreakdown } from './utils';
import type { RootStackParamList } from '@/navigation/types';
import { useRewardsStore } from '@/state/rewardsStore';
import { useOrdersStore } from '@/state/ordersStore';
import { useCartStore } from '@/state/cartStore';
import { useChromeStore } from '@/state/chromeStore';
import { gateway, GatewayHttpError } from '@/services/api/GatewayClient';
import type { RazorpayOrderResult } from '@/services/api/GatewayClient';
import { clearUpiOrderPending, markUpiOrderPending } from '@/services/paymentReconciliation';
import { consumeLastClickedSlotId } from '@/services/adsAttribution';
import { coinsEarnedFor, canRedeemCoins, rupeesPerCoinFor, isCardActive } from '@/features/rewards/rewardsLogic';
import { COIN_REDEEM_RATE } from '@data/rewards/rewards';
import type { AppBrand } from '@data/types';
import { useDeviceFix } from '@/hooks/useLiveLocation';
import { useLocationStore } from '@/state/locationStore';
import { haversineKm } from '@/utils/distance';
import { useAuthStore } from '@/state/authStore';
import { runAuthGate } from '@/services/authGate';
import { brandRamp } from '@/theme/brandTokens';

/** Beyond this distance the phone is nowhere near the delivery point — confirm before charging. */
const FAR_AWAY_KM = 1;

const CATEGORY_META: Record<CartCategory, { label: string }> = {
  MART: { label: 'Mart' },
  FOOD: { label: 'Food' },
  PHARMA: { label: 'Pharma' },
};

const CATEGORY_ORDER: CartCategory[] = ['MART', 'FOOD', 'PHARMA'];

const inferCategory = (itemId: string): CartCategory => {
  const id = itemId.toLowerCase();
  if (id.startsWith('ph-') || id.includes('pharma') || id.includes('med')) return 'PHARMA';
  if (id.startsWith('fm-') || id.startsWith('gr-') || id.includes('mart') || id.includes('grocery') || id.startsWith('cat-mt') || id.startsWith('cat-mf') || id.startsWith('cat-gr') || id.startsWith('cat-fb')) return 'MART';
  return 'FOOD';
};

/** Human copy for the server's machine reason code on an invalid coupon. */
const couponErrorMessage = (reason: string): string => {
  switch (reason) {
    case 'not_found':
      return 'That coupon code was not found.';
    case 'inactive':
      return 'This coupon is no longer available.';
    case 'expired':
      return 'This coupon has expired.';
    case 'wrong_sector':
      return 'This coupon is not valid for the items in your cart.';
    case 'wrong_state':
      return 'This coupon is not available in your location.';
    case 'min_order':
      return 'Your order does not meet this coupon\u2019s minimum value.';
    default:
      return 'This coupon cannot be applied.';
  }
};

function ItemThumb({ item, size = 64 }: { item: CartItem; size?: number }) {
  const [errored, setErrored] = useState(false);
  const showImage = !!item.imageUrl && !errored;
  return (
    <View style={[styles.itemThumb, { width: ms(size), height: ms(size), borderRadius: ms(8) }]}>
      {showImage ? (
        <Image
          source={{ uri: item.imageUrl }}
          style={{ width: '100%', height: '100%', borderRadius: ms(8) }}
          resizeMode="cover"
          onError={() => setErrored(true)}
        />
      ) : (
        <EnterpriseIcon emoji={item.emoji} variant="square" size={ms(size * 0.62)} bgColor={neutral.surfaceAlt} />
      )}
    </View>
  );
}

interface CartViewProps {
  contentInset?: number;
  cartItems: CartItem[];
  setCartItems: React.Dispatch<React.SetStateAction<CartItem[]>>;
  updateCartQuantity: (id: string, delta: number) => void;
  setActiveTab: (tab: 'Home' | 'Categories' | 'Explore' | 'Account' | 'Cart') => void;
  onScroll?: (offsetY: number) => void;
  onBack?: () => void;
  onGoToHub?: () => void;
  onTrackOrder?: (orderId: string) => void;
  /** Restaurant-isolated cart mode (from a restaurant page). */
  restaurantName?: string;
  /** Coupon code handed off from an offer banner — auto-applied (validated) once loaded. */
  initialCouponCode?: string;
  /** Scoped-only: clear this restaurant's lines. */
  onClearItems?: () => void;
  /** Scoped-only: remove a single line. */
  onDeleteItem?: (itemId: string) => void;
}

export default function CartView({
  contentInset = 0,
  cartItems,
  setCartItems,
  updateCartQuantity,
  setActiveTab,
  onScroll,
  onBack,
  onGoToHub,
  onTrackOrder,
  restaurantName,
  initialCouponCode,
  onClearItems,
  onDeleteItem,
}: CartViewProps) {
  const [step, setStep] = useState<CheckoutStep>('BAG');
  const setBottomNavHidden = useChromeStore((s) => s.setBottomNavHidden);
  // The bag, delivery-or-pickup and payment steps read edge to edge: the floating hub capsule is
  // hidden while they are on screen and comes back the moment the wizard leaves them. It must be
  // scoped to focus (not a mount effect): the Cart tab stays mounted after a tab switch, so an
  // unmount-only cleanup would leak the hidden flag onto Home and every other tab.
  const navHidden = step === 'BAG' || step === 'FULFILLMENT' || step === 'PAYMENT';
  // Order confirmed: the moment a customer most needs alerts (packing, shipping, the OTP). The
  // sheet only opens when the OS still lets us ask and the cooldown has passed.
  useEffect(() => {
    if (step === 'RECEIPT') askForNotificationPermission('order');
  }, [step]);
  useFocusEffect(
    useCallback(() => {
      setBottomNavHidden(navHidden);
      return () => setBottomNavHidden(false);
    }, [navHidden, setBottomNavHidden]),
  );
  const [fulfillment, setFulfillment] = useState<FulfillmentMode | null>(null);
  const [appliedDiscount, setAppliedDiscount] = useState<{
    code: string;
    amount: number;
    /** A FREE-Delivery coupon's value is the live delivery fee, not a frozen amount. */
    freeDelivery?: boolean;
  } | null>(null);
  // The raw code (without the display suffix) the server re-validates + settles at placement.
  const [appliedCouponCode, setAppliedCouponCode] = useState<string | null>(null);
  /** True only while the streak discount card is the selected discount. Sent to the server so it
   *  settles the same discount; mutually exclusive with a coupon code. */
  const [usingStreakCard, setUsingStreakCard] = useState(false);
  const [couponError, setCouponError] = useState<string | null>(null);
  /** Delivery tip in whole rupees; 100% pass-through to the rider, sent at placement. */
  const [tipRupees, setTipRupees] = useState(0);
  const [expandedCategories, setExpandedCategories] = useState<CartCategory[]>(CATEGORY_ORDER);
  const [showCouponSheet, setShowCouponSheet] = useState(false);
  const [deselectedIds, setDeselectedIds] = useState<Set<string>>(new Set());
  // Coupon list is server-owned (GET /coupons). An authoritative empty list is a real empty — the
  // sheet never falls back to the retired fixtures when the gateway answers.
  const [couponList, setCouponList] = useState<Coupon[]>([]);
  // Distinguishes "list still loading" from "loaded and the code is genuinely absent", so a banner
  // hand-off that the server no longer offers surfaces an error instead of waiting forever.
  const [couponsLoaded, setCouponsLoaded] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void gateway
      .getCoupons()
      .then((list) => {
        if (cancelled) return;
        setCouponList(
          list.map((c) => ({
            code: c.code,
            discountPercent: c.valuePercent,
            label: c.title || c.code,
            minOrder: c.minOrder,
            isFreeDelivery: c.freeDelivery,
          })),
        );
        setCouponsLoaded(true);
      })
      .catch(() => {
        if (cancelled) return;
        setCouponList([]);
        setCouponsLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Checkout must reference one of the caller's durable addresses. Fixture ids belong to the demo
  // user, so submitting them makes the server reject the order with `invalid_address`.
  const [savedAddresses, setSavedAddresses] = useState<SavedAddress[]>([]);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  // Refetch on focus so an address added/edited on the SavedAddresses screen is picked up.
  useFocusEffect(
    useCallback(() => {
      // Guests have no saved addresses (`/profile/addresses` is auth-scoped); a guest checkout
      // never reaches the address step because the login gate runs at "Continue".
      if (!isAuthenticated) {
        setSavedAddresses([]);
        return;
      }
      let cancelled = false;
      void gateway
        .getAddresses()
        .then((rows) => {
          if (!cancelled) setSavedAddresses(rows);
        })
        .catch(() => {
          if (!cancelled) setSavedAddresses([]);
        });
      return () => {
        cancelled = true;
      };
    }, [isAuthenticated]),
  );

  const discountCard = useRewardsStore((s) => s.discountCard);
  const earnRates = useRewardsStore((s) => s.earnRates);
  const streakCardActive = discountCard ? isCardActive(discountCard, new Date()) : false;
  const insets = useSafeAreaInsets();
  // In tab mode the floating hub dock overlays this view, so the BAG footer is lifted
  // clear of the capsule. Pushed `Cart` screens have no tab ancestor → 0.
  const tabBarClearance = useTabBarClearance();
  // Compose the hub nav auto-hide with any caller-provided scroll observer.
  const navBarScroll = useNavBarScrollHandler();
  const handleScroll = useCallback(
    (e: Parameters<typeof navBarScroll>[0]) => {
      navBarScroll(e);
      onScroll?.(e.nativeEvent.contentOffset.y);
    },
    [navBarScroll, onScroll],
  );

  // The order's origin is the ACTIVE location (a saved address or a dropped pin included), not a
  // fresh GPS read: a customer ordering to a saved Chennai address from Trichy must be charged and
  // dispatched from Chennai. The device fix is kept separately for the distance guardrail.
  const activeLocation = useLocationStore((s) => s.activeLocation);
  const deviceFix = useDeviceFix();
  const hasLiveFix =
    typeof activeLocation?.latitude === 'number' &&
    typeof activeLocation?.longitude === 'number' &&
    !(activeLocation.latitude === 0 && activeLocation.longitude === 0);
  const savedAddress = savedAddresses.find((a) => a.isDefault === true) ?? savedAddresses[0];
  // A saved address the user deliberately picked elsewhere (not the default) must win: submitting
  // the default's id with the active point would charge for one place and deliver to another.
  const activeSavedAddress =
    activeLocation?.addressId != null
      ? savedAddresses.find((a) => a.id === activeLocation.addressId)
      : undefined;
  const checkoutAddressId =
    activeLocation?.source === 'gps' ? undefined : (activeLocation?.addressId ?? savedAddress?.id);
  const deliveryAddress = activeLocation?.address
    ? {
        label:
          activeLocation.source === 'saved'
            ? activeSavedAddress
              ? activeSavedAddress.tag === 'HOME'
                ? 'Home'
                : activeSavedAddress.tag === 'WORK'
                  ? 'Work'
                  : 'Saved address'
              : 'Saved address'
            : activeLocation.source === 'pinned'
              ? 'Pinned location'
              : 'Current location',
        address: activeLocation.address,
      }
    : savedAddress
      ? {
          label:
            savedAddress.tag === 'HOME' ? 'Home' : savedAddress.tag === 'WORK' ? 'Work' : 'Saved address',
          address: savedAddress.address,
        }
      : { label: 'Delivery address', address: '' };
  const accountPhone = useAuthStore((s) => s.user?.phone);

  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const [paymentProcessing, setPaymentProcessing] = useState(false);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const [paymentError, setPaymentError] = useState<string | null>(null);
  // In-flight UPI attempt (order already placed): drives the status/failed screens and retry.
  const [paymentAttempt, setPaymentAttempt] = useState<{
    orderId: string;
    amountPaisa: number;
    upiAppId: string;
    upiLabel: string;
    coinsRedeemed: number;
  } | null>(null);
  const [retryingPayment, setRetryingPayment] = useState(false);
  // True when the last UPI attempt failed by poll timeout (vs an explicit FAILED webhook).
  const [paymentTimedOut, setPaymentTimedOut] = useState(false);
  // Detected UPI apps, offered on the failure screen to retry with a different app.
  const [installedUpiApps, setInstalledUpiApps] = useState<UpiApp[]>([]);
  useEffect(() => {
    let cancelled = false;
    void detectUpiApps().then((apps) => {
      if (!cancelled) setInstalledUpiApps(apps.filter((a) => a.installed));
    });
    return () => {
      cancelled = true;
    };
  }, []);
  // One key per checkout attempt: a retry after a lost response must not create a second order.
  const idempotencyKeyRef = useRef<string | null>(null);
  /** Server-authoritative delivery-fee quote (road distance); null → honest default-fee fallback. */
  const [deliveryFeeQuote, setDeliveryFeeQuote] = useState<DeliveryFeeBreakdown | null>(null);
  /** True once the quote fetch has concluded WITHOUT a server quote (gateway unreachable / no live
   * fix): the displayed fee is the default constant, so the customer must see an estimate chip. */
  const [deliveryQuoteMissing, setDeliveryQuoteMissing] = useState(false);

  const [placedOrderDetails, setPlacedOrderDetails] = useState<{
    orderId: string;
    items: CartItem[];
    subtotal: number;
    discount: number;
    tax: number;
    total: number;
    deliveryAddress: string;
    payment: string;
    eta: string;
    fulfillment: FulfillmentMode;
    pickup?: PickupPoint;
    pickups?: PickupPoint[];
    location?: { lat: number; lng: number };
    coinsEarned: number;
    coinsRedeemed: number;
  } | null>(null);

  // The receipt status is static, so the "live" pulse was decoration. Keep a
  // steady dot instead of an endless loop (and no Reduce-Motion special case).
  const cartOriginLabel = useMemo(() => {
    const hasRestaurantLine = cartItems.some((item) => Boolean(item.restaurantId));
    const categories = new Set(cartItems.map((item) => item.category).filter(Boolean));
    const category = categories.size === 1 ? [...categories][0] : undefined;
    if (category === 'FOOD' || (hasRestaurantLine && !category)) return 'Faazio Food';
    if (category === 'PHARMA') return 'Faazio Pharma';
    return 'Faazio Mart';
  }, [cartItems]);

  // The vertical this checkout belongs to: coins are earned on every vertical but spent on food
  // only, so the redeem row follows this app (a mixed or unknown cart never enables redemption).
  const checkoutApp: AppBrand = useMemo(() => {
    const categories = new Set(cartItems.map((item) => item.category).filter(Boolean));
    if (categories.size === 1) {
      const only = [...categories][0];
      if (only === 'FOOD' || only === 'PHARMA' || only === 'MART') return only;
    }
    return cartItems.some((item) => Boolean(item.restaurantId)) ? 'FOOD' : 'MART';
  }, [cartItems]);

  // FREE-Delivery coupons discount the *current* delivery fee (base + extra + any active surge), not
  // the fee that happened to be showing when the code was applied; a quote arriving later must
  // still be fully waived.
  const deliveryFeePaisaForDiscount =
    (fulfillment ?? 'DELIVERY') === 'PICKUP'
      ? 0
      : deliveryFeeQuote?.feePaisa ?? DEFAULT_DELIVERY_FEE_PAISA;
  const discountAmount = appliedDiscount
    ? appliedDiscount.freeDelivery
      ? deliveryFeePaisaForDiscount / 100
      : appliedDiscount.amount
    : 0;
  const selectedItems = useMemo(
    () => cartItems.filter((i) => !deselectedIds.has(i.id)),
    [cartItems, deselectedIds],
  );
  const storeIdsForQuote = useMemo(() => getStoreIdsForItems(selectedItems), [selectedItems]);
  // Live pause check: while this cart is open, re-verify every shop it holds on focus, on
  // foreground and every 20s. The read lands in the shared store-hours store, so `pausedStoreIds`
  // flips the moment a seller stops — no screen reload, and no failed payment.
  useStoreStatus(storeIdsForQuote);
  const closedShops = useStoreHoursStore((s) => s.closed);
  const pausedStoreIds = useMemo(
    () => storeIdsForQuote.filter((id) => closedShops[id] === true),
    [storeIdsForQuote, closedShops],
  );
  const { subtotal, deliveryFee, tax, finalTotal } = computeTotals(
    selectedItems,
    discountAmount,
    fulfillment ?? 'DELIVERY',
    deliveryFeeQuote?.feePaisa,
  );
  const estimatedCoins = coinsEarnedFor(finalTotal, rupeesPerCoinFor(checkoutApp, earnRates));
  const originalTotal = selectedItems.reduce(
    (acc, curr) => acc + (curr.originalPrice ?? curr.price) * curr.quantity,
    0,
  );
  const savings = Math.max(0, originalTotal - subtotal);

  const getCatForItem = (item: CartItem): CartCategory => {
    if (item.category) return item.category;
    return inferCategory(item.id);
  };

  const grouped: { cat: CartCategory; meta: typeof CATEGORY_META[CartCategory]; items: CartItem[] }[] = CATEGORY_ORDER
    .map((cat) => ({
      cat,
      meta: CATEGORY_META[cat],
      items: cartItems.filter((item) => getCatForItem(item) === cat),
    }))
    .filter((g) => g.items.length > 0);

  const toggleCategory = (cat: CartCategory) => {
    setExpandedCategories((prev) =>
      prev.includes(cat) ? prev.filter((c) => c !== cat) : [...prev, cat],
    );
  };

  const handleClearItems = () => {
    onClearItems?.();
    setDeselectedIds(new Set());
  };

  const handleDeleteItem = (id: string) => {
    onDeleteItem?.(id);
    setDeselectedIds((prev) => {
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  };

  const applyCouponCode = (code: string) => {
    const normalized = code.toUpperCase().trim();
    // Coupon validation is auth-scoped (`POST /checkout/validate-coupon`). A guest can browse the
    // public coupon list, but applying one opens Login and resumes the apply afterwards. Read the
    // live store (not the render snapshot) so the resumed call sees the new session.
    if (!useAuthStore.getState().isAuthenticated) {
      runAuthGate(() => applyCouponCode(normalized));
      return;
    }
    const coupon = couponList.find((c) => c.code === normalized);
    if (!coupon) {
      setCouponError('That code isn’t available for this cart. Check the code and try again.');
      return;
    }
    setCouponError(null);
    // Server is the discount authority: validate the code against the cart before applying. The
    // figure shown is the server's (fixture-validated offline), never client-computed % math.
    const cats = new Set(selectedItems.map(getCatForItem));
    const app = cats.size === 1 ? [...cats][0] : undefined;
    void gateway
      .validateCoupon({ code: normalized, app, subtotal })
      .then((v) => {
        if (!v.valid) {
          setCouponError(couponErrorMessage(v.reason));
          return;
        }
        if (v.freeDelivery) {
          // Value is resolved from the live quote in `discountAmount`; 0 here is a placeholder.
          setAppliedDiscount({ code: `${normalized} (FREE Delivery)`, amount: 0, freeDelivery: true });
        } else {
          setAppliedDiscount({ code: `${normalized} (${v.valuePercent}% OFF)`, amount: v.discount });
        }
        setAppliedCouponCode(normalized);
        setUsingStreakCard(false);
        setShowCouponSheet(false);
      })
      .catch(() => setCouponError('Could not validate this coupon. Please try again.'));
  };

  const removeCoupon = () => {
    setAppliedDiscount(null);
    setAppliedCouponCode(null);
    setUsingStreakCard(false);
    setCouponError(null);
  };

  // Banner → cart hand-off: the restaurant offer banner passes its coupon code so the displayed
  // promise is honoured (and validated) instead of the shopper re-typing it. Apply once the coupon
  // list contains the code (server list loads async); an invalid/min-order code surfaces the same
  // inline error a manual entry would. Runs once.
  const prefilledCouponRef = useRef(false);
  useEffect(() => {
    if (prefilledCouponRef.current || !initialCouponCode || !couponsLoaded) return;
    // A guest cannot validate a coupon yet; leave the ref unset so the hand-off applies after the
    // resumed sign-in rather than firing a 401 now.
    if (!isAuthenticated) return;
    prefilledCouponRef.current = true;
    // Apply once the list is in: `applyCouponCode` validates against the live list and surfaces the
    // same inline error a manual entry would when the code is no longer offered.
    applyCouponCode(initialCouponCode.toUpperCase().trim());
  }, [initialCouponCode, couponsLoaded, applyCouponCode, isAuthenticated]);

  const applyStreakCard = () => {
    if (!discountCard) return;
    const amt = Math.round(subtotal * (discountCard.percent / 100));
    setAppliedDiscount({ code: `Faazio Streak (${discountCard.percent}% OFF)`, amount: amt });
    setAppliedCouponCode(null);
    setUsingStreakCard(true);
    setShowCouponSheet(false);
  };

  // Self-pickup points are server-derived (`GET /pickup-points`): one per store in the cart plus
  // any neutral hub the server returns. The client resolver is no longer the origin.
  const [pickupPoints, setPickupPoints] = useState<PickupPoint[]>([]);
  const [pickupPointsLoading, setPickupPointsLoading] = useState(false);
  const [pickupPointsError, setPickupPointsError] = useState<string | null>(null);
  const [pickupReloadNonce, setPickupReloadNonce] = useState(0);

  useEffect(() => {
    if (fulfillment !== 'PICKUP') {
      setPickupPoints([]);
      setPickupPointsError(null);
      setPickupPointsLoading(false);
      return;
    }
    if (storeIdsForQuote.length === 0) {
      setPickupPoints([]);
      setPickupPointsLoading(false);
      return;
    }
    let cancelled = false;
    setPickupPointsLoading(true);
    setPickupPointsError(null);
    void gateway
      .getPickupPoints(storeIdsForQuote)
      .then((rows) => {
        if (cancelled) return;
        // The server always includes the neutral hub for a filtered query; keep it only when no
        // store-specific point matched.
        const storePoints = rows.filter((p) => p.id !== 'pickup-neutral');
        const chosen = storePoints.length > 0 ? storePoints : rows;
        setPickupPoints(
          chosen.map((p) => ({ ...p, phone: p.phone ?? '', hours: p.hours ?? '' })),
        );
      })
      .catch(() => {
        if (cancelled) return;
        setPickupPoints([]);
        setPickupPointsError('Could not load pickup locations.');
      })
      .finally(() => {
        if (!cancelled) setPickupPointsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [step, fulfillment, storeIdsForQuote, pickupReloadNonce]);

  // Server-authoritative delivery fee (road distance). Refetched on the FULFILLMENT step; kept once
  // fetched so the PAYMENT step shows the same figure the server will charge. A multi-store cart
  // quotes every pinned store and keeps the furthest one — settlement charges that same worst case.
  // When the gateway is unreachable or no live fix exists, the checkout shows the standard default
  // fee constant and flags it as an estimate (never a distance guess against a bundled directory).
  useEffect(() => {
    if (fulfillment !== 'DELIVERY') {
      setDeliveryFeeQuote(null);
      setDeliveryQuoteMissing(false);
      return;
    }
    if (step !== 'PAYMENT') return;
    if (!hasLiveFix || storeIdsForQuote.length === 0) {
      setDeliveryFeeQuote(null);
      setDeliveryQuoteMissing(true);
      return;
    }
    let cancelled = false;
    const furthest = (quotes: DeliveryFeeBreakdown[]) =>
      quotes.reduce<DeliveryFeeBreakdown | null>(
        (max, q) => (max && max.totalPaisa >= q.totalPaisa ? max : q),
        null,
      );
    void (async () => {
      try {
        const quotes = await Promise.all(
          storeIdsForQuote.map((storeId) =>
            gateway.fetchDeliveryFee(storeId, activeLocation!.latitude, activeLocation!.longitude, 'checkout'),
          ),
        );
        const quote = furthest(quotes);
        if (!cancelled && quote) {
          setDeliveryFeeQuote(quote);
          setDeliveryQuoteMissing(false);
        }
      } catch {
        // Honest fallback: a failed delivery-fee read leaves the quote null (the checkout uses the
        // standard default fee constant) and marks it as an estimate so the customer knows the
        // figure is not server-confirmed.
        if (!cancelled) {
          setDeliveryFeeQuote(null);
          setDeliveryQuoteMissing(true);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [step, fulfillment, hasLiveFix, storeIdsForQuote, activeLocation?.latitude, activeLocation?.longitude]);

  /**
   * Far-from-origin guardrail. Ordering to a saved address in another city is a real flow (send
   * something to family), so it is not blocked — but the customer must confirm they meant it,
   * because the delivery fee, ETA and rider dispatch all follow the chosen address.
   */
  const [distanceConfirm, setDistanceConfirm] = useState<{
    payload?: PlaceOrderPayload;
    km: number;
  } | null>(null);
  const deviceAddress = useLocationStore((s) => s.deviceFix?.address ?? '');

  const handlePlaceOrder = (payload?: PlaceOrderPayload, skipDistanceGuard = false) => {
    if (paymentProcessing) return;
    // Defense in depth: the "Continue" button already gates guests before the payment step.
    if (!isAuthenticated) {
      runAuthGate();
      return;
    }
    setPaymentError(null);
    const { method = 'COD', upiAppId, upiLabel, coinsRedeemed = 0 } = payload ?? {};
    // Coins are spent on food orders only: drop a stale redemption from any other vertical so the
    // request never trips the gateway's redeemable-app check.
    const redeemable = canRedeemCoins(checkoutApp, earnRates);
    if ((fulfillment ?? 'DELIVERY') === 'DELIVERY' && !checkoutAddressId && !deliveryAddress.address.trim()) {
      setPaymentError('Add a delivery address before paying.');
      return;
    }
    if ((fulfillment ?? 'DELIVERY') === 'PICKUP' && pickupPoints.length === 0) {
      setPaymentError(
        pickupPointsLoading
          ? 'Loading pickup locations. Please wait a moment.'
          : 'No pickup location is available for these items.',
      );
      return;
    }
    // Compare the phone's real position with the delivery point. Only when both are known: no fix
    // means we cannot honestly claim the user is far away.
    if (!skipDistanceGuard && (fulfillment ?? 'DELIVERY') === 'DELIVERY' && deviceFix && hasLiveFix) {
      const km = haversineKm(deviceFix, {
        latitude: activeLocation!.latitude,
        longitude: activeLocation!.longitude,
      });
      if (km > FAR_AWAY_KM) {
        setDistanceConfirm({ payload, km });
        return;
      }
    }
    setPaymentProcessing(true);
    void (async () => {
      try {
        const redeemRupees = redeemable ? Math.floor(coinsRedeemed / COIN_REDEEM_RATE) : 0;
        const paidAmount = Math.max(0, finalTotal - redeemRupees);
        const coinsEarned = coinsEarnedFor(paidAmount, rupeesPerCoinFor(checkoutApp, earnRates));
        const isPickup = fulfillment === 'PICKUP';
        const mode = fulfillment ?? 'DELIVERY';
        const pickups = isPickup ? pickupPoints : [];
        const primaryPickup = pickups[0];
        // Only a durable server address id is safe to submit; pickup carries no address.
        // The address id must match the point being submitted: the active saved address when one
        // was chosen, otherwise the default. A GPS/pinned origin with no saved row sends no id.
        const addressId = isPickup ? undefined : checkoutAddressId || undefined;
        const idempotencyKey =
          idempotencyKeyRef.current ??
          (idempotencyKeyRef.current = `cart-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);

        // Server is the money/stock authority: it prices, decrements stock and holds the idempotency
        // lock, returning the durable order id. In mock mode this resolves to a local order of the
        // same shape (the withFallback seam keeps checkout working offline). The coupon is re-validated
        // and settled server-side; the applied discount in the UI is display-only.
        const attributedSlotId = consumeLastClickedSlotId();
        const placed = await gateway.placeOrder({
          items: selectedItems.map((i) => ({
            productId: i.id,
            qty: i.quantity,
            ...(i.addonIds && i.addonIds.length > 0 ? { addonIds: i.addonIds } : {}),
          })),
          ...(addressId ? { addressId } : {}),
          fulfillment: mode,
          paymentMethod: method,
          idempotencyKey,
          ...(appliedCouponCode ? { couponCode: appliedCouponCode } : {}),
          ...(tipRupees > 0 && !isPickup ? { tip: tipRupees } : {}),
          ...(usingStreakCard ? { useDiscountCard: true } : {}),
          ...(attributedSlotId ? { attribution: { slotId: attributedSlotId } } : {}),
          ...(!isPickup && hasLiveFix
            ? { deliveryLocation: { latitude: activeLocation!.latitude, longitude: activeLocation!.longitude } }
            : {}),
          ...(primaryPickup
            ? { pickup: { name: primaryPickup.name, address: primaryPickup.address } }
            : {}),
          ...(pickups.length
            ? {
                pickups: pickups.map((p) => ({
                  name: p.name,
                  address: p.address,
                  hours: p.hours,
                  phone: p.phone,
                })),
              }
            : {}),
          ...(redeemable && coinsRedeemed > 0 ? { coinsRedeemed } : {}),
        });
        const orderId = placed.id;

        // Server order is authoritative: adopt its id/status instead of a local Date.now() placeholder.
        useOrdersStore.getState().recordServerOrder(placed);
        // Coins are earned inside the order transaction server-side — refresh the ledger, never
        // write a local balance the server did not confirm.
        void useRewardsStore.getState().reconcile().catch(() => {});

        // The order already took the stock; drop the purchased lines from the durable server cart.
        // If any delete fails, re-pull the server cart so the device never hides a line the server
        // still holds (the next cart view must be honest, even if that means re-showing a line).
        const removals = await Promise.allSettled(
          selectedItems.map((i) => gateway.removeCartItem(i.id)),
        );
        if (removals.some((r) => r.status === 'rejected')) {
          void useCartStore.getState().hydrate().catch(() => {});
        }
        // Behavior analytics (ID-only, allowlisted) — the outbox is best-effort.
        selectedItems.forEach((i) => void gateway.trackEvent(i.id, 'order').catch(() => {}));

        const details = {
          orderId,
          items: [...selectedItems],
          subtotal,
          discount: discountAmount,
          tax,
          total: paidAmount,
          deliveryAddress: isPickup
            ? primaryPickup?.address ?? 'Pickup point'
            : deliveryAddress.address,
          payment:
            method === 'UPI'
              ? `UPI (${upiLabel ?? 'UPI'})`
              : 'Cash on Delivery',
          eta: isPickup ? '15 Mins' : '12-15 Mins',
          fulfillment: mode,
          pickup: primaryPickup,
          pickups,
          location: hasLiveFix ? { lat: activeLocation!.latitude, lng: activeLocation!.longitude } : undefined,
          coinsEarned,
          coinsRedeemed,
        };
        setPlacedOrderDetails(details);
        setCartItems(cartItems.filter((i) => deselectedIds.has(i.id)));
        setDeselectedIds(new Set());
        idempotencyKeyRef.current = null;

        // COD collects at delivery → straight to the receipt.
        if (method === 'COD') {
          setStep('RECEIPT');
          return;
        }

        // UPI: create the Razorpay order that the intent `tr` param + webhook reconcile on, then
        // hand off to the detected UPI app. The server is authoritative: a freshly created order is
        // PENDING; PAID/FAILED only arrive as real server states (e.g. an idempotent re-request after
        // the webhook already reconciled). There is no client-side mock PAID path.
        let rzp: RazorpayOrderResult;
        try {
          rzp = await gateway.createRazorpayOrder(orderId);
        } catch {
          setPaymentAttempt({
            orderId,
            amountPaisa: paidAmount * 100,
            upiAppId: upiAppId ?? '',
            upiLabel: upiLabel ?? 'UPI',
            coinsRedeemed,
          });
          setStep('PAYMENT_FAILED');
          return;
        }
        if (rzp.status === 'PAID') {
          await clearUpiOrderPending();
          setStep('RECEIPT');
          return;
        }
        if (rzp.status === 'FAILED') {
          setPaymentAttempt({
            orderId,
            amountPaisa: rzp.amountPaisa,
            upiAppId: upiAppId ?? '',
            upiLabel: upiLabel ?? 'UPI',
            coinsRedeemed,
          });
          setStep('PAYMENT_FAILED');
          return;
        }
        const attempt = {
          orderId,
          amountPaisa: rzp.amountPaisa,
          upiAppId: upiAppId ?? '',
          upiLabel: upiLabel ?? 'UPI',
          coinsRedeemed,
        };
        setPaymentAttempt(attempt);
        // Persist the in-flight order so a cold start can reconcile it even without a deep link.
        void markUpiOrderPending(orderId);
        setStep('PAYMENT_STATUS');
        void launchUpiPayment(
          attempt.upiAppId,
          buildUpiIntent({
            orderId,
            amountPaisa: rzp.amountPaisa,
            txnRef: rzp.razorpayOrderId,
          }),
        );
      } catch (err) {
        const message = err instanceof GatewayHttpError
          ? checkoutErrorMessage(err.status, err.code, err.message, err.details?.itemName, undefined, err.details?.apps)
          : 'You appear to be offline. Check your connection and try again.';
        setPaymentError(message);
      } finally {
        setPaymentProcessing(false);
      }
    })();
  };

  // Retry the failed UPI payment: same order, same amount, optionally a different app. A fresh
  // 10-minute detection window starts on the status screen. Never places a second order.
  const handleRetryWithApp = (appId: string, label: string) => {
    const attempt = paymentAttempt;
    if (!attempt) return;
    setRetryingPayment(true);
    void (async () => {
      try {
        const rzp = await gateway.createRazorpayOrder(attempt.orderId);
        if (rzp.status === 'PAID') {
          await clearUpiOrderPending();
          setStep('RECEIPT');
          return;
        }
        if (rzp.status === 'FAILED') {
          setStep('PAYMENT_FAILED');
          return;
        }
        const next = {
          ...attempt,
          upiAppId: appId || attempt.upiAppId,
          upiLabel: label || attempt.upiLabel,
          amountPaisa: rzp.amountPaisa,
        };
        setPaymentAttempt(next);
        void markUpiOrderPending(next.orderId);
        setStep('PAYMENT_STATUS');
        void launchUpiPayment(
          next.upiAppId,
          buildUpiIntent({
            orderId: next.orderId,
            amountPaisa: rzp.amountPaisa,
            txnRef: rzp.razorpayOrderId,
          }),
        );
      } catch {
        setPaymentError('Could not restart the payment. Check your connection and try again.');
      } finally {
        setRetryingPayment(false);
      }
    })();
  };

  const handleRetryPayment = () =>
    handleRetryWithApp(paymentAttempt?.upiAppId ?? '', paymentAttempt?.upiLabel ?? 'UPI');

  // Switch the already-placed order to Cash on Delivery (records a COD payment server-side).
  const handleSwitchToCod = () => {
    const attempt = paymentAttempt;
    if (!attempt) return;
    setRetryingPayment(true);
    void (async () => {
      try {
        await gateway.payForOrder(attempt.orderId, 'COD', attempt.coinsRedeemed);
        await clearUpiOrderPending();
        setPlacedOrderDetails((prev) => (prev ? { ...prev, payment: 'Cash on Delivery' } : prev));
        setStep('RECEIPT');
      } catch {
        setPaymentError('Could not switch to Cash on Delivery. Check your connection and try again.');
      } finally {
        setRetryingPayment(false);
      }
    })();
  };

  if (step === 'PAYMENT_STATUS' && paymentAttempt) {
    return (
      <View style={styles.paymentRoot}>
        <PaymentStatusScreen
          orderId={paymentAttempt.orderId}
          amountPaisa={paymentAttempt.amountPaisa}
          upiLabel={paymentAttempt.upiLabel}
          onPaid={() => {
            void clearUpiOrderPending();
            setStep('RECEIPT');
          }}
          onFailed={(timedOut) => {
            setPaymentTimedOut(timedOut);
            setStep('PAYMENT_FAILED');
          }}
          onCancel={() => {
            // The order is already placed; returning to PAYMENT would place a second
            // order. Send the shopper to the retry screen for the *same* order instead.
            setPaymentTimedOut(true);
            setStep('PAYMENT_FAILED');
          }}
        />
      </View>
    );
  }

  if (step === 'PAYMENT_FAILED' && paymentAttempt) {
    return (
      <View style={styles.paymentRoot}>
        <PaymentFailedScreen
          orderId={paymentAttempt.orderId}
          amountPaisa={paymentAttempt.amountPaisa}
          upiLabel={paymentAttempt.upiLabel}
          timedOut={paymentTimedOut}
          busy={retryingPayment}
          upiApps={installedUpiApps
            .filter((a) => a.id !== paymentAttempt.upiAppId)
            .map((a) => ({ id: a.id, label: a.label }))}
          onRetry={handleRetryPayment}
          onSwitchToCod={handleSwitchToCod}
          onSelectApp={handleRetryWithApp}
          error={paymentError}
        />
      </View>
    );
  }

  if (step === 'BAG') {
    return (
      <View style={styles.bagRoot}>
        <View style={[styles.bagTopBar, { paddingTop: insets.top + vs(12) }]}>
          <TouchableOpacity onPress={onBack} style={styles.bagBackBtn} activeOpacity={0.7} hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}>
            <ArrowLeft size={ms(20)} color={neutral.ink} strokeWidth={2.4} />
          </TouchableOpacity>
          <AppText style={styles.bagTitle} numberOfLines={1}>
            {restaurantName ? `${restaurantName} Cart` : 'Your Cart'}
          </AppText>
          {onClearItems ? (
            <TouchableOpacity
              onPress={handleClearItems}
              style={styles.clearBtn}
              activeOpacity={0.7}
              accessibilityRole="button"
              accessibilityLabel={restaurantName ? `Clear ${restaurantName} cart` : 'Clear cart'}
            >
              <AppText style={styles.clearText}>Clear</AppText>
            </TouchableOpacity>
          ) : (
            <View style={{ width: ms(40) }} />
          )}
        </View>

        <ScrollView
          style={styles.bagScroll}
          contentContainerStyle={styles.bagScrollContent}
          showsVerticalScrollIndicator={false}
          onScroll={handleScroll}
          scrollEventThrottle={16}
        >
          {cartItems.length === 0 ? (
            <View style={styles.bagEmpty}>
              <View style={styles.emptyIconCircle}>
                <ShoppingBag size={ms(22)} color={neutral.inkSubtle} />
              </View>
              <AppText style={styles.emptyTitle}>
                {restaurantName ? `No items from ${restaurantName} yet` : 'Your cart is empty'}
              </AppText>
              <AppText style={styles.emptyDesc}>
                {restaurantName
                  ? 'Add dishes from this restaurant to get started!'
                  : "Browse Food, Mart, Grocery, or Pharma and tap 'Add to Bag' to get started!"}
              </AppText>
              <TouchableOpacity onPress={() => (onGoToHub ? onGoToHub() : setActiveTab('Home'))} style={styles.goToHubBtn} activeOpacity={0.8}>
                <AppText style={styles.goToHubBtnText}>Go to Hub</AppText>
              </TouchableOpacity>
            </View>
          ) : (
            <>
              {/* Savings & Coupon Card */}
              <View style={styles.savingsCard}>
                <View style={styles.savingsStrip}>
                  <Tag size={ms(14)} color={semantic.success} strokeWidth={2.4} />
                  <AppText style={styles.savingsText}>
                    ₹{savings} savings on this order
                  </AppText>
                </View>
                <TouchableOpacity style={styles.couponRow} onPress={() => setShowCouponSheet(true)} activeOpacity={0.7}>
                  <View style={styles.couponRowLeft}>
                    <View style={styles.couponRowTitleRow}>
                      <Ticket size={ms(16)} color={semantic.success} strokeWidth={2.2} style={{ marginRight: hs(6) }} />
                      <AppText style={styles.couponRowTitle}>Apply Coupon</AppText>
                    </View>
                    <AppText style={styles.couponRowSub} numberOfLines={1}>
                      {appliedDiscount ? `Applied: ${appliedDiscount.code}` : 'Save more with coupons available for you'}
                    </AppText>
                  </View>
                  <ChevronRight size={ms(18)} color={semantic.success} strokeWidth={2.4} />
                </TouchableOpacity>
                {appliedDiscount && (
                  <TouchableOpacity style={styles.appliedChipRow} onPress={removeCoupon} activeOpacity={0.8}>
                    <Check size={ms(12)} strokeWidth={3} color={semantic.success} style={{ marginRight: hs(4) }} />
                    <AppText style={styles.appliedDiscountText}>{appliedDiscount.code}</AppText>
                    <AppText style={styles.removeCouponText}>  Remove</AppText>
                  </TouchableOpacity>
                )}
              </View>

              {grouped.map((group) => {
                const expanded = expandedCategories.includes(group.cat);
                const catSelectedCount = group.items.filter((i) => !deselectedIds.has(i.id)).length;
                const allChecked = catSelectedCount === group.items.length;
                const someChecked = catSelectedCount > 0 && catSelectedCount < group.items.length;
                const toggleGroup = () => {
                  setDeselectedIds((prev) => {
                    const next = new Set(prev);
                    if (allChecked) {
                      group.items.forEach((i) => next.add(i.id));
                    } else {
                      group.items.forEach((i) => next.delete(i.id));
                    }
                    return next;
                  });
                };
                return (
                  <View key={group.cat} style={styles.catCard}>
                    <TouchableOpacity style={styles.catHeader} onPress={() => toggleCategory(group.cat)} activeOpacity={0.7}>
                      <View style={styles.catHeaderLeft}>
                        <Checkbox checked={allChecked} indeterminate={someChecked} onToggle={toggleGroup} />
                        <View style={styles.catHeaderText}>
                          <AppText style={styles.catTitle}>{group.meta.label}</AppText>
                          <AppText style={styles.catCount}>{group.items.length} item{group.items.length > 1 ? 's' : ''}</AppText>
                        </View>
                      </View>
                      <ChevronDown
                        size={ms(18)}
                        color={semantic.success}
                        strokeWidth={2.4}
                        style={expanded ? { transform: [{ rotate: '180deg' }] } : undefined}
                      />
                    </TouchableOpacity>

                    {expanded &&
                      group.items.map((item) => {
                        const isDeselected = deselectedIds.has(item.id);
                        return (
                          <View key={item.id} style={[styles.itemRow, isDeselected && styles.itemRowDeselected]}>
                            <Checkbox
                              checked={!isDeselected}
                              onToggle={() =>
                                setDeselectedIds((prev) => {
                                  const next = new Set(prev);
                                  if (next.has(item.id)) next.delete(item.id);
                                  else next.add(item.id);
                                  return next;
                                })
                              }
                            />
                            <ItemThumb item={item} />
                            <View style={styles.itemDetails}>
                              <AppText style={styles.itemName} numberOfLines={2}>{item.name}</AppText>
                              {item.qtyDesc ? <AppText style={styles.itemQtyDesc}>{item.qtyDesc}</AppText> : null}
                              {item.addonSummary ? (
                                <AppText style={styles.itemAddonDesc} numberOfLines={2}>+ {item.addonSummary}</AppText>
                              ) : null}
                              <View style={styles.stepperPill}>
                                <TouchableOpacity onPress={() => updateCartQuantity(item.id, -1)} style={styles.stepperBtn} activeOpacity={0.8} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
                                  <Minus size={ms(12)} color={semantic.success} strokeWidth={2.6} />
                                </TouchableOpacity>
                                <AppText style={styles.stepperValue}>{item.quantity}</AppText>
                                <TouchableOpacity onPress={() => updateCartQuantity(item.id, 1)} style={styles.stepperBtn} activeOpacity={0.8} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
                                  <Plus size={ms(12)} color={semantic.success} strokeWidth={2.6} />
                                </TouchableOpacity>
                              </View>
                            </View>
                            <View style={styles.itemPriceCol}>
                              {item.originalPrice != null && (
                                <AppText style={styles.itemOrigPrice}>₹{item.originalPrice.toLocaleString('en-IN')}</AppText>
                              )}
                              <AppText style={styles.itemPrice}>₹{item.price.toLocaleString('en-IN')}</AppText>
                            </View>
                            {onDeleteItem ? (
                              <TouchableOpacity
                                onPress={() => handleDeleteItem(item.id)}
                                style={styles.deleteItemBtn}
                                activeOpacity={0.7}
                                accessibilityRole="button"
                                accessibilityLabel={`Remove ${item.name}`}
                                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                              >
                                <Trash2 size={ms(16)} color={semantic.danger} strokeWidth={2.2} />
                              </TouchableOpacity>
                            ) : null}
                          </View>
                        );
                      })}
                  </View>
                );
              })}
            </>
          )}
        </ScrollView>

        {cartItems.length > 0 && (
          <View style={[styles.bottomBar, { marginBottom: Math.max(tabBarClearance, insets.bottom) }]}>
            {pausedStoreIds.length > 0 && (
              // The shop paused while this cart was open: say so plainly and keep the cart, so the
              // shopper never reaches a pay screen that can only fail with store_closed.
              <View style={styles.pausedBanner} accessibilityRole="alert">
                <AppText style={styles.pausedBannerText}>
                  This store just paused orders. Your cart is saved for when they reopen.
                </AppText>
              </View>
            )}
            {estimatedCoins > 0 && (
              <View style={styles.coinEstimatePill}>
                <Coins size={ms(12)} color={categorical.amber} strokeWidth={2.2} />
                <AppText style={styles.coinEstimateText}>You'll earn ~{estimatedCoins} coins on this order</AppText>
              </View>
            )}
            <TouchableOpacity
              style={[
                styles.proceedBtn,
                (selectedItems.length === 0 || pausedStoreIds.length > 0) && styles.proceedBtnDisabled,
              ]}
              onPress={() => {
                // Swiggy-style gate: adding to the cart is open to guests, but paying needs an
                // account. The pending action re-opens this step after a successful sign-in.
                if (runAuthGate(() => setStep('FULFILLMENT'))) setStep('FULFILLMENT');
              }}
              activeOpacity={0.88}
              disabled={selectedItems.length === 0 || pausedStoreIds.length > 0}
            >
              <AppText style={styles.proceedText}>
                {pausedStoreIds.length > 0
                  ? 'Store paused — try again shortly'
                  : selectedItems.length === 0
                    ? 'Select items to pay'
                    : 'Continue'}
              </AppText>
            </TouchableOpacity>
          </View>
        )}

        {/* Coupon Picker Sheet */}
        <SlideUpSheet visible={showCouponSheet} onRequestClose={() => setShowCouponSheet(false)}>
          <AppText style={styles.sheetTitle}>Apply Coupon</AppText>
          <AppText style={styles.sheetSubtitle}>Choose a coupon to save more on this order</AppText>
          {couponError ? <AppText style={styles.couponErrorText}>{couponError}</AppText> : null}
          {streakCardActive && discountCard && (
            <TouchableOpacity
              key="streak-card"
              style={styles.couponOption}
              activeOpacity={0.7}
              onPress={applyStreakCard}
            >
              <View style={styles.couponOptionLeft}>
                <Ticket size={ms(18)} color={categorical.violet} strokeWidth={2.2} />
                <View style={styles.couponOptionText}>
                  <AppText style={styles.couponOptionCode}>Faazio Streak — {discountCard.percent}% OFF</AppText>
                  <AppText style={styles.couponOptionDesc}>
                    Valid till {new Date(discountCard.expiresAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}
                  </AppText>
                </View>
              </View>
              {appliedDiscount?.code?.startsWith('Faazio Streak') ? (
                <View style={styles.couponAppliedBadge}>
                  <AppText style={styles.couponAppliedBadgeText}>APPLIED</AppText>
                </View>
              ) : (
                <View style={styles.couponSelectCircle}>
                  <Check size={ms(12)} color={semantic.success} strokeWidth={3} />
                </View>
              )}
            </TouchableOpacity>
          )}
          {couponList.map((coupon) => {
            const active = appliedDiscount?.code?.startsWith(coupon.code);
            return (
              <TouchableOpacity
                key={coupon.code}
                style={styles.couponOption}
                activeOpacity={0.7}
                onPress={() => applyCouponCode(coupon.code)}
              >
                <View style={styles.couponOptionLeft}>
                  <Ticket size={ms(18)} color={semantic.success} strokeWidth={2.2} />
                  <View style={styles.couponOptionText}>
                    <AppText style={styles.couponOptionCode}>{coupon.code}</AppText>
                    <AppText style={styles.couponOptionDesc} numberOfLines={1}>
                      {coupon.isFreeDelivery ? 'FREE Delivery' : `${coupon.discountPercent}% OFF`} · Min order ₹{coupon.minOrder}
                    </AppText>
                  </View>
                </View>
                {active ? (
                  <View style={styles.couponAppliedBadge}>
                    <AppText style={styles.couponAppliedBadgeText}>APPLIED</AppText>
                  </View>
                ) : (
                  <View style={styles.couponSelectCircle}>
                    <Check size={ms(12)} color={semantic.success} strokeWidth={3} />
                  </View>
                )}
              </TouchableOpacity>
            );
          })}
          {appliedDiscount && (
            <TouchableOpacity style={styles.couponRemoveAction} onPress={removeCoupon} activeOpacity={0.7}>
              <AppText style={styles.couponRemoveActionText}>Remove Coupon</AppText>
            </TouchableOpacity>
          )}
        </SlideUpSheet>
      </View>
    );
  }

  if (step === 'FULFILLMENT') {
    const primaryPickup = pickupPoints[0];
    return (
      <FulfillmentChoiceScreen
        deliveryAddress={deliveryAddress}
        pickupPoint={primaryPickup ? { name: primaryPickup.name, address: primaryPickup.address } : undefined}
        fulfillment={fulfillment}
        onSelect={setFulfillment}
        onBack={() => setStep('BAG')}
        onContinue={() => setStep('PAYMENT')}
      />
    );
  }

  if (step === 'PAYMENT') {
    const itemCount = selectedItems.reduce((acc, curr) => acc + curr.quantity, 0);
    const primaryPickup = pickupPoints[0];
    return (
      <>
      <View style={styles.paymentRoot}>
        <PaymentOptionsScreen
          itemCount={itemCount}
          total={finalTotal}
          subtotal={subtotal}
          discount={discountAmount}
          deliveryFee={deliveryFee}
          deliveryBreakdown={fulfillment === 'PICKUP' ? undefined : deliveryFeeQuote ?? undefined}
          deliveryFeeEstimated={fulfillment === 'DELIVERY' && deliveryQuoteMissing}
          deliveryAddress={{
            label: fulfillment === 'PICKUP' ? (primaryPickup?.name ?? 'Pickup point') : deliveryAddress.label,
            address: fulfillment === 'PICKUP' ? (primaryPickup?.address ?? '') : deliveryAddress.address,
          }}
          originLabel={cartOriginLabel}
          app={checkoutApp}
          fulfillment={fulfillment ?? 'DELIVERY'}
          pickup={primaryPickup}
          contactPhone={accountPhone || savedAddress?.phone}
          processing={paymentProcessing}
          error={paymentError}
          storeClosed={pausedStoreIds.length > 0}
          tip={tipRupees}
          onTipChange={setTipRupees}
          onBack={() => setStep('FULFILLMENT')}
          onPlaceOrder={handlePlaceOrder}
        />
      </View>

      {/* Far-from-origin confirmation. Placing an order for another city is legitimate, so this
          confirms rather than blocks — but the fee/ETA follow the chosen address, not the phone. */}
      <OverlaySurface
        visible={distanceConfirm != null}
        onRequestClose={() => setDistanceConfirm(null)}
      >
        <View style={styles.confirmBackdrop}>
          <View style={styles.confirmSheet} accessibilityRole="alert">
            <View style={styles.confirmIconBox}>
              <MapPin size={ms(20)} color={semantic.warning} strokeWidth={2.2} />
            </View>
            <AppText style={styles.confirmTitle}>You're far from this address</AppText>
            <AppText style={styles.confirmBody}>
              You're currently in {deviceAddress || 'a different area'}, but this order is going to{' '}
              {deliveryAddress.address || 'the selected address'}
              {distanceConfirm ? ` (${distanceConfirm.km.toFixed(1)} km away)` : ''}. The delivery fee
              and rider dispatch follow the delivery address. Continue?
            </AppText>
            <View style={styles.confirmActions}>
              <TouchableOpacity
                style={styles.confirmCancel}
                activeOpacity={0.8}
                onPress={() => setDistanceConfirm(null)}
                accessibilityRole="button"
              >
                <AppText style={styles.confirmCancelText}>Change address</AppText>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.confirmPrimary}
                activeOpacity={0.85}
                onPress={() => {
                  const pending = distanceConfirm;
                  setDistanceConfirm(null);
                  handlePlaceOrder(pending?.payload, true);
                }}
                accessibilityRole="button"
              >
                <AppText style={styles.confirmPrimaryText}>Continue</AppText>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </OverlaySurface>
      </>
    );
  }

  // RECEIPT VIEW
  return (
    <ScrollView style={styles.container} contentContainerStyle={[styles.scrollContent, { paddingTop: contentInset, paddingBottom: SPACE.LIST_BOTTOM + tabBarClearance }]} showsVerticalScrollIndicator={false}
      onScroll={handleScroll}
      scrollEventThrottle={16}>
      <View style={styles.cardBox}>
        {/* Receipt Success */}
        <View style={styles.receiptHeader}>
          <View style={styles.receiptCheckCircle}>
            <CheckCircle size={ms(24)} color={semantic.success} strokeWidth={2.5} />
          </View>
          <AppText style={styles.receiptTitle}>Order confirmed</AppText>
          <AppText style={styles.receiptOrderId}>ID: {placedOrderDetails?.orderId}</AppText>
        </View>

        {/* Live Delivery/Pickup status steps */}
        <View style={styles.liveTrackingBox}>
          <View style={styles.liveTrackingHeader}>
            <View style={styles.liveTrackingHeaderLeft}>
              <Store size={ms(12)} color={neutral.inkMuted} style={{ marginRight: hs(4) }} />
              <AppText style={styles.liveTrackingLabel}>Order status</AppText>
            </View>
          </View>

          <View style={styles.liveStepsContainer}>
            <View style={[styles.liveStepRow, { marginBottom: 0 }]}>
              <View style={styles.liveStepDotOuter}>
                <View style={styles.liveStepActiveDotPulse} />
              </View>
              <View style={styles.liveStepTextCol}>
                <AppText style={styles.liveStepTitle}>Order has been placed</AppText>
                {placedOrderDetails?.fulfillment === 'PICKUP' && placedOrderDetails?.pickup ? (
                  <AppText style={styles.liveStepDesc} numberOfLines={2}>
                    Pickup from: {placedOrderDetails.pickup.name}
                    {placedOrderDetails.pickups && placedOrderDetails.pickups.length > 1
                      ? ` +${placedOrderDetails.pickups.length - 1} more`
                      : ''}
                    , {placedOrderDetails.pickup.address}
                  </AppText>
                ) : (
                  <AppText style={styles.liveStepDesc}>Updates will appear in My Orders as it progresses</AppText>
                )}
              </View>
            </View>
          </View>
        </View>

        {/* Purchased list */}
        <View style={styles.purchasedItemsSection}>
          <AppText style={styles.sectionLabel}>Items Purchased</AppText>
          <View style={styles.purchasedItemsList}>
            {placedOrderDetails?.items.map((item) => (
              <View key={item.id} style={styles.purchasedItemRow}>
                <View style={styles.purchasedItemLeft}>
                  <AppText style={styles.purchasedItemName} numberOfLines={1}>
                    {item.name}
                  </AppText>
                  <AppText style={styles.purchasedItemQty}>
                    x {item.quantity}
                    {item.addonSummary ? ` · + ${item.addonSummary}` : ''}
                  </AppText>
                </View>
                <AppText style={styles.purchasedItemPrice}>
                  ₹{((item.price + (item.addonPrice ?? 0)) * item.quantity).toLocaleString('en-IN')}
                </AppText>
              </View>
            ))}
          </View>
        </View>

        {/* FaazioCoins earned / used */}
        {(placedOrderDetails?.coinsEarned ?? 0) > 0 || (placedOrderDetails?.coinsRedeemed ?? 0) > 0 ? (
          <View style={styles.receiptRewardsSection}>
            <AppText style={styles.sectionLabel}>FaazioCoins</AppText>
            {placedOrderDetails && placedOrderDetails.coinsEarned > 0 && (
              <View style={styles.receiptRewardsRow}>
                <AppText style={styles.receiptRewardsLabel}>Coins earned</AppText>
                <AppText style={styles.receiptRewardsEarn}>+{placedOrderDetails.coinsEarned}</AppText>
              </View>
            )}
            {placedOrderDetails && placedOrderDetails.coinsRedeemed > 0 && (
              <View style={styles.receiptRewardsRow}>
                <AppText style={styles.receiptRewardsLabel}>Coins used</AppText>
                <AppText style={styles.receiptRewardsRedeem}>−{placedOrderDetails.coinsRedeemed}</AppText>
              </View>
            )}
          </View>
        ) : null}

        {/* Delivering to / Pickup from location */}
        <View style={styles.deliveryLocationSection}>
          <AppText style={styles.sectionLabel}>
            {placedOrderDetails?.fulfillment === 'PICKUP' ? 'Pickup From' : 'Delivering To'}
          </AppText>
          {placedOrderDetails?.fulfillment === 'PICKUP' && placedOrderDetails?.pickups
            ? placedOrderDetails.pickups.map((p) => (
                <View key={p.id} style={styles.vendorPickupCard}>
                  <AppText style={styles.vendorPickupName}>{p.name}</AppText>
                  <AppText style={styles.vendorPickupText}>{p.address}</AppText>
                  {p.hours ? <AppText style={styles.vendorPickupText}>Open {p.hours}</AppText> : null}
                  {p.phone ? <AppText style={styles.vendorPickupText}>Contact: {p.phone}</AppText> : null}
                </View>
              ))
            : (
                <>
                  <AppText style={styles.deliveryLocationAddress}>{placedOrderDetails?.deliveryAddress}</AppText>
                  {placedOrderDetails?.fulfillment === 'PICKUP' ? (
                    <View style={styles.pickupContactRow}>
                      <AppText style={styles.pickupContactLabel}>Contact phone: </AppText>
                      <AppText style={styles.pickupContactValue}>{accountPhone || savedAddress?.phone || ''}</AppText>
                    </View>
                  ) : null}
                </>
              )}
        </View>

        {/* Payment info info */}
        <View style={styles.receiptPaymentDetails}>
          <AppText style={styles.paymentProtocolLabel}>Payment method:</AppText>
          <AppText style={styles.paymentProtocolValue}>{placedOrderDetails?.payment}</AppText>
        </View>

        {/* Action Controls */}
        <View style={styles.receiptActionBtnRow}>
          {onTrackOrder && placedOrderDetails?.orderId ? (
            <TouchableOpacity
              onPress={() => onTrackOrder(placedOrderDetails!.orderId)}
              style={styles.receiptTrackOrderBtn}
              activeOpacity={0.9}
            >
              <AppText style={styles.receiptTrackOrderBtnText}>Track My Order</AppText>
            </TouchableOpacity>
          ) : null}

          <TouchableOpacity
            onPress={() => {
              setStep('BAG');
              setPlacedOrderDetails(null);
              setPaymentAttempt(null);
            }}
            style={styles.receiptNewOrderBtn}
            activeOpacity={0.8}
          >
            <AppText style={styles.receiptNewOrderBtnText}>New Order</AppText>
          </TouchableOpacity>

          <TouchableOpacity
            onPress={() => {
              if (onGoToHub) onGoToHub();
              else setActiveTab('Home');
              setStep('BAG');
              setPlacedOrderDetails(null);
              setPaymentAttempt(null);
            }}
            style={styles.receiptGoToHubBtn}
            activeOpacity={0.8}
          >
            <AppText style={styles.receiptGoToHubBtnText}>Go to Hub</AppText>
          </TouchableOpacity>
        </View>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: neutral.card,
  },
  paymentRoot: {
    flex: 1,
    backgroundColor: neutral.card,
  },
  scrollContent: {
    paddingHorizontal: hs(16),
    paddingBottom: SPACE.LIST_BOTTOM,
  },
  cardBox: {
    backgroundColor: neutral.card,
    borderRadius: ms(24),
    padding: hs(16),
    borderWidth: 1,
    borderColor: neutral.border,
    marginTop: vs(14),
    shadowColor: SHADOW_COLOR,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.02,
    shadowRadius: 10,
    elevation: 1,
  },
  headerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  headerTitle: {
    fontSize: ms(11.5),
    fontWeight: '600',
    color: neutral.ink,
    textTransform: 'uppercase',
  },
  badgeWrap: {
    backgroundColor: neutral.surfaceAlt,
    paddingVertical: vs(2),
    paddingHorizontal: hs(8),
    borderRadius: ms(12),
  },
  badgeText: {
    fontSize: ms(8.5),
    color: neutral.inkMuted,
    fontWeight: '600',
  },
  emptyContainer: {
    alignItems: 'center',
    paddingVertical: SPACE.LIST_BOTTOM,
  },
  itemsListContainer: {
    width: '100%',
    maxHeight: vs(260),
  },
  groupedAppSection: {
    marginBottom: SPACE.BLOCK,
  },
  appOriginRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: vs(8),
  },
  appOriginBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: ms(6),
    paddingVertical: vs(2),
    paddingHorizontal: hs(6),
  },
  appOriginEmoji: {
    fontSize: ms(8),
    marginRight: hs(4),
  },
  appOriginName: {
    fontSize: ms(8),
    fontWeight: '600',
    textTransform: 'uppercase',
  },
  groupCountText: {
    fontSize: ms(8),
    color: neutral.inkSubtle,
    fontWeight: '600',
  },
  appItemsBox: {
    backgroundColor: 'rgba(248,250,252,0.2)',
    borderWidth: 1,
    borderColor: neutral.border,
    borderRadius: ms(16),
    padding: hs(10),
  },
  cartItemRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: vs(8),
    borderBottomWidth: 0.5,
    borderBottomColor: neutral.border,
  },
  cartItemLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    flex: 1,
    marginRight: hs(10),
  },
  cartItemIconWrap: {
    borderWidth: 1,
    borderColor: neutral.border,
    borderRadius: ms(8),
    shadowColor: SHADOW_COLOR,
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.05,
    shadowRadius: 2,
    elevation: 1,
  },
  cartItemMeta: {
    marginLeft: hs(8),
    flex: 1,
  },
  cartItemName: {
    fontSize: ms(11),
    fontWeight: '600',
    color: neutral.ink,
  },
  cartItemPrice: {
    fontSize: ms(8),
    color: neutral.inkSubtle,
    fontWeight: '600',
    marginTop: vs(2),
  },
  quantityWidget: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: neutral.card,
    borderWidth: 1,
    borderColor: neutral.border,
    padding: vs(2),
    borderRadius: ms(6),
  },
  qtyBtn: {
    width: 18,
    height: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  qtyBtnText: {
    fontSize: ms(10),
    fontWeight: '600',
    color: neutral.inkMuted,
  },
  qtyValue: {
    fontSize: ms(9),
    fontWeight: '600',
    color: neutral.ink,
    marginHorizontal: hs(4),
    minWidth: ms(10),
    textAlign: 'center',
  },
  couponContainer: {
    borderTopWidth: 1,
    borderTopColor: neutral.surfaceAlt,
    paddingTop: vs(12),
    marginBottom: SPACE.BLOCK,
  },
  sectionLabel: {
    fontSize: ms(8.5),
    fontWeight: '600',
    color: neutral.inkSubtle,
    textTransform: 'uppercase',
    marginBottom: vs(6),
  },
  pricingContainer: {
    borderTopWidth: 1,
    borderTopColor: neutral.surfaceAlt,
    paddingTop: vs(12),
    marginBottom: SPACE.BLOCK,
  },
  pricingRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: vs(6),
  },
  tipBox: {
    backgroundColor: neutral.surface,
    borderWidth: 1,
    borderColor: neutral.border,
    padding: hs(8),
    borderRadius: ms(8),
    marginVertical: vs(4),
  },
  tipText: {
    fontSize: ms(7.5),
    color: neutral.inkMuted,
    fontWeight: '500',
    lineHeight: ms(11),
  },
  grandTotalRow: {
    borderTopWidth: 1,
    borderTopColor: neutral.surface,
    paddingTop: vs(8),
    marginTop: vs(4),
  },
  mainActionBtn: {
    width: '100%',
    height: Math.max(44, vs(44)),
    backgroundColor: neutral.ink,
    borderRadius: ms(16),
    alignItems: 'center',
    justifyContent: 'center',
    flexDirection: 'row',
    shadowColor: SHADOW_COLOR,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.1,
    shadowRadius: 4,
    elevation: 2,
  },
  mainActionBtnText: {
    color: neutral.card,
    fontSize: ms(12),
    fontWeight: '600',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  liveAddressIcon: {
    width: ms(32),
    height: ms(32),
    borderRadius: ms(12),
    backgroundColor: semanticTint.danger,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: hs(10),
  },
  liveAddressBody: {
    flex: 1,
  },
  fulfillmentRoot: {
    flex: 1,
    backgroundColor: neutral.card,
  },
  fulfillmentScroll: {
    flex: 1,
  },
  fulfillmentScrollContent: {
    paddingHorizontal: hs(16),
    paddingTop: vs(6),
    paddingBottom: SPACE.LIST_BOTTOM,
  },
  fulfillmentSectionLabel: {
    fontSize: ms(11),
    fontWeight: '600',
    color: neutral.inkSubtle,
    textTransform: 'uppercase',
    marginBottom: vs(8),
  },
  fulfillmentAddressCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: neutral.card,
    borderWidth: 1,
    borderColor: neutral.border,
    borderRadius: ms(16),
    padding: hs(14),
    marginBottom: vs(12),
  },
  changeBtn: {
    paddingHorizontal: hs(10),
    paddingVertical: vs(6),
    borderRadius: ms(8),
    backgroundColor: parentRamp.tint,
  },
  changeText: {
    fontSize: ms(11),
    fontWeight: '600',
    color: categorical.blue,
  },
  fulfillmentPickupWrap: {
    gap: vs(10),
    marginBottom: vs(12),
  },
  fulfillmentPickupCard: {
    backgroundColor: neutral.card,
    borderWidth: 1,
    borderColor: neutral.border,
    borderRadius: ms(16),
    padding: hs(14),
  },
  pickupCardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(8),
    marginBottom: vs(6),
  },
  pickupCardName: {
    flex: 1,
    fontSize: ms(13),
    fontWeight: '600',
    color: categorical.blue,
  },
  fulfillmentPickupText: {
    fontSize: ms(11),
    color: neutral.inkMuted,
    fontWeight: '600',
    lineHeight: ms(17),
    marginTop: vs(1),
  },
  fulfillmentBottomBar: {
    paddingHorizontal: hs(16),
    paddingVertical: vs(10),
    backgroundColor: neutral.card,
    borderTopWidth: 1,
    borderTopColor: neutral.surfaceAlt,
  },
  vendorPickupCard: {
    borderWidth: 1,
    borderColor: neutral.border,
    borderRadius: ms(12),
    padding: hs(12),
    marginTop: vs(8),
  },
  vendorPickupName: {
    fontSize: ms(12),
    fontWeight: '600',
    color: neutral.ink,
    marginBottom: vs(2),
  },
  vendorPickupText: {
    fontSize: ms(10.5),
    color: neutral.inkMuted,
    fontWeight: '600',
    lineHeight: ms(15),
    marginTop: vs(1),
  },
  pickupContactRow: {
    flexDirection: 'row',
    marginTop: vs(6),
  },
  pickupContactLabel: {
    fontSize: ms(10),
    fontWeight: '600',
    color: neutral.inkMuted,
  },
  pickupContactValue: {
    fontSize: ms(10),
    fontWeight: '600',
    color: neutral.ink,
  },
  paymentSelectorGrid: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginTop: vs(12),
    marginBottom: vs(12),
  },
  paymentGridCard: {
    width: '31%',
    borderWidth: 1,
    borderColor: neutral.border,
    borderRadius: ms(16),
    paddingVertical: vs(12),
    alignItems: 'center',
    justifyContent: 'center',
  },
  paymentGridCardActive: {
    borderColor: neutral.ink,
    backgroundColor: neutral.surface,
  },
  paymentGridCardText: {
    fontSize: ms(9),
    fontWeight: '600',
    color: neutral.ink,
    textTransform: 'uppercase',
    marginTop: vs(6),
    letterSpacing: 0.5,
  },
  paymentDetailPanel: {
    backgroundColor: neutral.surface,
    borderWidth: 1,
    borderColor: neutral.border,
    borderRadius: ms(16),
    padding: hs(12),
    marginBottom: vs(12),
  },
  upiInputRow: {
    flexDirection: 'row',
    gap: hs(8),
    marginTop: vs(4),
  },
  upiInput: {
    flex: 1,
    height: Math.max(32, vs(32)),
    backgroundColor: neutral.card,
    borderWidth: 1,
    borderColor: neutral.border,
    borderRadius: ms(8),
    paddingHorizontal: hs(10),
    fontSize: ms(9.5),
    fontWeight: '600',
    color: neutral.ink,
  },
  upiVerifiedLabel: {
    backgroundColor: 'rgba(226,232,240,0.5)',
    paddingHorizontal: hs(8),
    borderRadius: ms(12),
    justifyContent: 'center',
  },
  upiVerifiedText: {
    fontSize: ms(7.5),
    color: neutral.inkMuted,
    fontWeight: '600',
    textTransform: 'uppercase',
  },
  securePanelText: {
    fontSize: ms(7.5),
    color: neutral.inkSubtle,
    fontWeight: '500',
    marginTop: vs(6),
  },
  cardInputGroup: {
    marginBottom: vs(10),
  },
  cardNumberInput: {
    height: Math.max(32, vs(32)),
    backgroundColor: neutral.card,
    borderWidth: 1,
    borderColor: neutral.border,
    borderRadius: ms(8),
    paddingHorizontal: hs(10),
    fontSize: ms(10),
    fontWeight: '600',
    color: neutral.ink,
    marginTop: vs(4),
  },
  cardTwoColRow: {
    flexDirection: 'row',
    gap: hs(10),
  },
  cardColInput: {
    flex: 1,
  },
  cardCenterInput: {
    height: Math.max(32, vs(32)),
    backgroundColor: neutral.card,
    borderWidth: 1,
    borderColor: neutral.border,
    borderRadius: ms(8),
    fontSize: ms(10),
    fontWeight: '600',
    color: neutral.ink,
    textAlign: 'center',
    marginTop: vs(4),
  },
  codBox: {
    backgroundColor: neutral.surface,
    borderWidth: 1,
    borderColor: neutral.border,
    borderRadius: ms(16),
    padding: hs(12),
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: vs(12),
  },
  codBoxEmoji: {
    fontSize: ms(20),
    marginRight: hs(10),
  },
  codBoxTextCol: {
    flex: 1,
  },
  codBoxTitle: {
    fontSize: ms(9),
    fontWeight: '600',
    color: neutral.ink,
  },
  codBoxDesc: {
    fontSize: ms(7.5),
    color: neutral.inkSubtle,
    fontWeight: '500',
    marginTop: vs(2),
    lineHeight: ms(11),
  },
  secureDetailsCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(236,253,245,0.5)',
    borderWidth: 0.5,
    borderColor: semanticTint.success,
    padding: hs(8),
    borderRadius: ms(10),
    marginBottom: vs(12),
  },
  secureDetailsText: {
    fontSize: ms(7.5),
    color: brandRamp.PHARMA.deep,
    fontWeight: '600',
    textTransform: 'uppercase',
  },
  paymentPriceSummary: {
    backgroundColor: neutral.surface,
    borderWidth: 1,
    borderColor: neutral.border,
    borderRadius: ms(16),
    padding: hs(12),
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: vs(12),
  },
  summaryLabel: {
    fontSize: ms(7.5),
    color: neutral.inkSubtle,
    fontWeight: '600',
    textTransform: 'uppercase',
  },
  summaryValue: {
    fontSize: ms(8.5),
    color: neutral.ink,
    fontWeight: '600',
    marginTop: vs(2),
  },
  summaryRight: {
    alignItems: 'flex-end',
    flexShrink: 0,
  },
  summaryPriceValue: {
    fontSize: ms(11),
    fontWeight: '600',
    color: neutral.ink,
    marginTop: vs(2),
  },
  loadingRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  receiptHeader: {
    alignItems: 'center',
    paddingVertical: vs(10),
  },
  receiptCheckCircle: {
    width: ms(48),
    height: ms(48),
    borderRadius: ms(24),
    backgroundColor: semanticTint.success,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: vs(10),
    shadowColor: SHADOW_COLOR,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.08,
    shadowRadius: 6,
    elevation: 2,
  },
  receiptTitle: {
    fontSize: ms(13),
    fontWeight: '600',
    color: neutral.ink,
    textTransform: 'uppercase',
  },
  receiptOrderId: {
    fontSize: ms(8.5),
    color: neutral.inkSubtle,
    fontWeight: '600',
    textTransform: 'uppercase',
    marginTop: vs(4),
  },
  liveTrackingBox: {
    backgroundColor: neutral.surface,
    borderWidth: 1,
    borderColor: neutral.border,
    borderRadius: ms(16),
    padding: hs(12),
    marginBottom: vs(14),
  },
  liveTrackingHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    borderBottomWidth: 0.5,
    borderBottomColor: neutral.border,
    paddingBottom: vs(8),
    marginBottom: vs(10),
  },
  liveTrackingHeaderLeft: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  liveTrackingLabel: {
    fontSize: ms(8),
    fontWeight: '600',
    color: neutral.inkMuted,
    textTransform: 'uppercase',
  },
  etaBadge: {
    backgroundColor: semanticTint.success,
    borderWidth: 0.5,
    borderColor: semanticTint.success,
    borderRadius: ms(6),
    paddingVertical: vs(1),
    paddingHorizontal: hs(6),
  },
  etaBadgeText: {
    fontSize: ms(7.5),
    color: semantic.success,
    fontWeight: '600',
    textTransform: 'uppercase',
  },
  liveStepsContainer: {
    paddingLeft: hs(10),
  },
  liveStepRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    marginBottom: vs(12),
    position: 'relative',
  },
  liveStepConnectorLine: {
    position: 'absolute',
    left: hs(-7),
    top: vs(10),
    width: 1,
    height: vs(18),
    backgroundColor: neutral.border,
  },
  liveStepDotOuter: {
    position: 'absolute',
    left: hs(-10),
    top: vs(2),
    width: ms(14),
    height: ms(14),
    borderRadius: ms(7),
    backgroundColor: semanticTint.success,
    alignItems: 'center',
    justifyContent: 'center',
  },
  liveStepActiveDot: {
    width: ms(10),
    height: ms(10),
    borderRadius: ms(5),
    backgroundColor: semantic.success,
    borderWidth: 2,
    borderColor: neutral.card,
  },
  liveStepActiveDotPulse: {
    width: ms(10),
    height: ms(10),
    borderRadius: ms(5),
    backgroundColor: semantic.success,
    borderWidth: 2,
    borderColor: neutral.card,
  },
  liveStepTextCol: {
    marginLeft: hs(8),
    flex: 1,
  },
  liveStepTitle: {
    fontSize: ms(9),
    fontWeight: '600',
    color: neutral.ink,
  },
  liveStepDesc: {
    fontSize: ms(7.5),
    color: neutral.inkSubtle,
    fontWeight: '600',
    marginTop: vs(2),
  },
  purchasedItemsSection: {
    borderTopWidth: 1,
    borderTopColor: neutral.surfaceAlt,
    paddingTop: vs(10),
  },
  purchasedItemsList: {
    marginTop: vs(6),
    maxHeight: vs(120),
  },
  purchasedItemRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: vs(2),
  },
  purchasedItemLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    flex: 1,
    marginRight: hs(10),
  },
  purchasedItemName: {
    fontSize: ms(9),
    fontWeight: '600',
    color: neutral.inkMuted,
    maxWidth: '75%',
  },
  purchasedItemQty: {
    fontSize: ms(9),
    fontWeight: '600',
    color: neutral.inkSubtle,
  },
  purchasedItemPrice: {
    fontSize: ms(9),
    fontWeight: '600',
    color: neutral.ink,
  },
  receiptRewardsSection: {
    borderTopWidth: 1,
    borderTopColor: neutral.surfaceAlt,
    paddingTop: vs(10),
  },
  receiptRewardsRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: vs(3),
  },
  receiptRewardsLabel: {
    fontSize: ms(9),
    fontWeight: '600',
    color: neutral.inkMuted,
  },
  receiptRewardsEarn: {
    fontSize: ms(9),
    fontWeight: '600',
    color: categorical.violet,
  },
  receiptRewardsRedeem: {
    fontSize: ms(9),
    fontWeight: '600',
    color: semantic.warning,
  },
  deliveryLocationSection: {
    borderTopWidth: 1,
    borderTopColor: neutral.surfaceAlt,
    paddingTop: vs(10),
  },
  deliveryLocationAddress: {
    fontSize: ms(8.5),
    color: neutral.inkMuted,
    fontWeight: '600',
    lineHeight: ms(12),
    marginTop: vs(4),
  },
  receiptPaymentDetails: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    backgroundColor: neutral.surface,
    borderWidth: 1,
    borderColor: neutral.border,
    padding: hs(8),
    borderRadius: ms(10),
    marginTop: vs(10),
  },
  paymentProtocolLabel: {
    fontSize: ms(8),
    fontWeight: '600',
    color: neutral.inkMuted,
    textTransform: 'uppercase',
  },
  paymentProtocolValue: {
    fontSize: ms(8),
    fontWeight: '600',
    color: neutral.ink,
    textTransform: 'uppercase',
  },
  receiptActionBtnRow: {
    flexDirection: 'row',
    gap: hs(10),
    borderTopWidth: 1,
    borderTopColor: neutral.surfaceAlt,
    paddingTop: vs(14),
    marginTop: vs(12),
  },
  receiptTrackOrderBtn: {
    flex: 1,
    height: Math.max(40, vs(40)),
    borderRadius: ms(10),
    backgroundColor: semantic.success,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: SHADOW_COLOR,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.1,
    shadowRadius: 4,
    elevation: 2,
  },
  receiptTrackOrderBtnText: {
    fontSize: ms(9),
    fontWeight: '600',
    color: neutral.card,
    textTransform: 'uppercase',
  },
  receiptNewOrderBtn: {
    flex: 1,
    height: Math.max(40, vs(40)),
    borderRadius: ms(10),
    borderWidth: 1,
    borderColor: neutral.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  receiptNewOrderBtnText: {
    fontSize: ms(9),
    fontWeight: '600',
    color: neutral.inkMuted,
    textTransform: 'uppercase',
  },
  receiptGoToHubBtn: {
    flex: 1,
    height: Math.max(40, vs(40)),
    backgroundColor: neutral.ink,
    borderRadius: ms(10),
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: SHADOW_COLOR,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.1,
    shadowRadius: 4,
    elevation: 2,
  },
  receiptGoToHubBtnText: {
    fontSize: ms(9),
    fontWeight: '600',
    color: neutral.card,
    textTransform: 'uppercase',
  },
  // ---- New "Your Cart" (BAG) UI styles ----
  bagRoot: {
    flex: 1,
    backgroundColor: neutral.card,
  },
  bagTopBar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: hs(16),
    paddingBottom: vs(12),
    backgroundColor: neutral.card,
  },
  bagBackBtn: {
    width: ms(32),
    height: ms(32),
    alignItems: 'center',
    justifyContent: 'center',
  },
  bagTitle: {
    flex: 1,
    fontSize: ms(18),
    fontWeight: '600',
    color: neutral.ink,
    marginLeft: hs(12),
  },
  clearBtn: {
    paddingHorizontal: hs(10),
    paddingVertical: vs(4),
  },
  clearText: {
    fontSize: ms(13),
    fontWeight: '600',
    color: semantic.danger,
  },
  bagScroll: {
    flex: 1,
  },
  bagScrollContent: {
    paddingTop: vs(16),
    paddingBottom: SPACE.SECTION,
  },
  bagEmpty: {
    alignItems: 'center',
    paddingVertical: vs(60),
  },
  emptyIconCircle: {
    width: ms(64),
    height: ms(64),
    borderRadius: ms(32),
    backgroundColor: neutral.surfaceAlt,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: vs(16),
  },
  emptyTitle: {
    fontSize: ms(15),
    fontWeight: '600',
    color: neutral.ink,
  },
  emptyDesc: {
    fontSize: ms(11),
    color: neutral.inkMuted,
    textAlign: 'center',
    lineHeight: vs(16),
    marginTop: vs(8),
    paddingHorizontal: hs(20),
  },
  goToHubBtn: {
    marginTop: vs(20),
    height: Math.max(44, vs(44)),
    borderRadius: ms(12),
    paddingHorizontal: hs(24),
    backgroundColor: semantic.success,
    alignItems: 'center',
    justifyContent: 'center',
  },
  goToHubBtnText: {
    fontSize: ms(13),
    fontWeight: '600',
    color: neutral.card,
  },
  savingsCard: {
    marginHorizontal: hs(16),
    marginBottom: vs(12),
    borderRadius: ms(16),
    overflow: 'hidden',
    backgroundColor: neutral.card,
    borderWidth: 1,
    borderColor: neutral.border,
  },
  savingsStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: semanticTint.success,
    padding: 12,
    gap: hs(8),
  },
  savingsText: {
    fontSize: ms(11.5),
    fontWeight: '600',
    color: semantic.success,
    flex: 1,
  },
  couponRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: hs(16),
  },
  couponRowLeft: {
    flex: 1,
    marginRight: hs(12),
  },
  couponRowTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  couponRowTitle: {
    fontSize: ms(13),
    fontWeight: '600',
    color: neutral.ink,
  },
  couponRowSub: {
    fontSize: ms(10.5),
    color: neutral.inkMuted,
    marginTop: vs(4),
  },
  appliedChipRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: hs(16),
    paddingBottom: vs(12),
  },
  appliedDiscountText: {
    fontSize: ms(10.5),
    fontWeight: '600',
    color: semantic.success,
  },
  removeCouponText: {
    fontSize: ms(10.5),
    fontWeight: '600',
    color: semantic.danger,
  },
  catCard: {
    backgroundColor: neutral.card,
    paddingHorizontal: hs(16),
    paddingTop: vs(16),
    paddingBottom: vs(4),
    marginBottom: vs(12),
  },
  catHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: SPACE.BLOCK,
  },
  catHeaderLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(12),
  },
  catHeaderText: {
    flex: 1,
  },
  catTitle: {
    fontSize: ms(13.5),
    fontWeight: '600',
    color: neutral.ink,
  },
  catCount: {
    fontSize: ms(10.5),
    color: neutral.inkMuted,
    marginTop: vs(2),
  },
  itemRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: hs(10),
    paddingVertical: vs(10),
    borderTopWidth: 1,
    borderTopColor: neutral.border,
  },
  itemRowDeselected: {
    opacity: 0.45,
  },
  itemThumb: {
    backgroundColor: neutral.surfaceAlt,
    overflow: 'hidden',
  },
  itemDetails: {
    flex: 1,
  },
  itemName: {
    fontSize: ms(13),
    fontWeight: '600',
    color: neutral.ink,
  },
  itemQtyDesc: {
    fontSize: ms(11),
    color: neutral.inkMuted,
    marginTop: vs(2),
  },
  itemAddonDesc: {
    fontSize: ms(11),
    color: neutral.inkMuted,
    marginTop: vs(2),
  },
  stepperPill: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: neutral.border,
    borderRadius: ms(8),
    paddingHorizontal: hs(10),
    paddingVertical: vs(4),
    marginTop: vs(8),
    alignSelf: 'flex-start',
  },
  stepperBtn: {
    width: ms(20),
    height: ms(20),
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepperValue: {
    fontSize: ms(12),
    fontWeight: '600',
    color: neutral.ink,
    marginHorizontal: hs(8),
  },
  itemPriceCol: {
    alignItems: 'flex-end',
  },
  itemOrigPrice: {
    fontSize: ms(10.5),
    color: neutral.inkSubtle,
    textDecorationLine: 'line-through',
  },
  itemPrice: {
    fontSize: ms(14),
    fontWeight: '600',
    color: neutral.ink,
    marginTop: vs(2),
  },
  deleteItemBtn: {
    marginLeft: hs(8),
    padding: vs(4),
  },
  bottomBar: {
    backgroundColor: neutral.card,
    borderTopWidth: 1,
    borderTopColor: neutral.border,
    paddingHorizontal: hs(16),
    paddingTop: vs(10),
    paddingBottom: vs(20),
    shadowColor: SHADOW_COLOR,
    shadowOffset: { width: 0, height: -4 },
    shadowOpacity: 0.05,
    shadowRadius: 12,
    elevation: 8,
  },
  coinEstimatePill: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    backgroundColor: semanticTint.warning,
    borderRadius: ms(8),
    paddingHorizontal: hs(10),
    paddingVertical: vs(4),
    marginBottom: vs(8),
    gap: hs(4),
  },
  coinEstimateText: {
    fontSize: ms(10.5),
    fontWeight: '600',
    color: categorical.brown,
  },
  addrLabel: {
    fontSize: ms(12.5),
    fontWeight: '600',
    color: neutral.ink,
  },
  addrSub: {
    fontSize: ms(10.5),
    color: neutral.inkMuted,
    marginTop: vs(2),
  },
  proceedBtn: {
    height: Math.max(48, vs(48)),
    borderRadius: ms(12),
    backgroundColor: semantic.success,
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkoutErrorText: {
    color: semantic.danger,
    fontSize: ms(13),
    fontWeight: '500',
    textAlign: 'center',
    marginBottom: vs(8),
  },
  proceedBtnDisabled: {
    backgroundColor: neutral.inkSubtle,
  },
  pausedBanner: {
    borderRadius: ms(12),
    backgroundColor: neutral.surface,
    borderWidth: 1,
    borderColor: neutral.inkSubtle,
    paddingHorizontal: ms(12),
    paddingVertical: vs(8),
    marginBottom: vs(8),
  },
  pausedBannerText: {
    color: neutral.ink,
    fontSize: ms(12),
    fontWeight: '600',
    textAlign: 'center',
  },
  proceedText: {
    fontSize: ms(16),
    fontWeight: '600',
    color: neutral.card,
  },
  sheetTitle: {
    fontSize: ms(16),
    fontWeight: '600',
    color: neutral.ink,
  },
  sheetSubtitle: {
    fontSize: ms(11),
    color: neutral.inkMuted,
    marginTop: vs(4),
    marginBottom: SPACE.BLOCK,
  },
  couponErrorText: {
    fontSize: ms(11),
    fontWeight: '600',
    color: semantic.danger,
    marginBottom: SPACE.BLOCK,
  },
  couponOption: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: vs(12),
    borderWidth: 1,
    borderColor: neutral.border,
    borderRadius: ms(12),
    paddingHorizontal: hs(12),
    marginBottom: vs(10),
  },
  couponOptionLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    flex: 1,
  },
  couponOptionText: {
    marginLeft: hs(10),
    flex: 1,
  },
  couponOptionCode: {
    fontSize: ms(13),
    fontWeight: '600',
    color: neutral.ink,
  },
  couponOptionDesc: {
    fontSize: ms(10.5),
    color: neutral.inkMuted,
    marginTop: vs(2),
  },
  couponAppliedBadge: {
    backgroundColor: semanticTint.success,
    borderRadius: ms(6),
    paddingHorizontal: hs(8),
    paddingVertical: vs(4),
  },
  couponAppliedBadgeText: {
    fontSize: ms(9),
    fontWeight: '600',
    color: semantic.success,
  },
  couponSelectCircle: {
    width: ms(22),
    height: ms(22),
    borderRadius: ms(11),
    borderWidth: 1.5,
    borderColor: semantic.success,
    alignItems: 'center',
    justifyContent: 'center',
  },
  couponRemoveAction: {
    alignItems: 'center',
    paddingVertical: vs(12),
    marginTop: vs(4),
  },
  couponRemoveActionText: {
    fontSize: ms(12),
    fontWeight: '600',
    color: semantic.danger,
  },

  /* Far-from-origin confirmation */
  confirmBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(17, 24, 39, 0.45)',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: hs(24),
  },
  confirmSheet: {
    width: '100%',
    backgroundColor: neutral.card,
    borderRadius: ms(18),
    paddingHorizontal: hs(20),
    paddingVertical: vs(20),
    alignItems: 'center',
  },
  confirmIconBox: {
    width: ms(44),
    height: ms(44),
    borderRadius: ms(22),
    backgroundColor: semanticTint.warning,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: SPACE.BLOCK,
  },
  confirmTitle: {
    fontSize: ms(15),
    fontWeight: '600',
    color: neutral.ink,
    textAlign: 'center',
    marginBottom: vs(6),
  },
  confirmBody: {
    fontSize: ms(12),
    fontWeight: '500',
    color: neutral.inkMuted,
    lineHeight: vs(18),
    textAlign: 'center',
    marginBottom: SPACE.BLOCK,
  },
  confirmActions: {
    flexDirection: 'row',
    gap: hs(10),
    alignSelf: 'stretch',
  },
  confirmCancel: {
    flex: 1,
    height: ms(44),
    borderRadius: ms(12),
    borderWidth: 1,
    borderColor: neutral.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  confirmCancelText: {
    fontSize: ms(13),
    fontWeight: '600',
    color: neutral.inkMuted,
  },
  confirmPrimary: {
    flex: 1,
    height: ms(44),
    borderRadius: ms(12),
    backgroundColor: semantic.success,
    alignItems: 'center',
    justifyContent: 'center',
  },
  confirmPrimaryText: {
    fontSize: ms(13),
    fontWeight: '600',
    color: neutral.card,
  },
});
