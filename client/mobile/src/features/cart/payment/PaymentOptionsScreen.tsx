import React, { useEffect, useState } from 'react';
import { StyleSheet, ScrollView, View, TouchableOpacity } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft, Banknote, Smartphone } from 'lucide-react-native';
import { hs, vs, ms } from '@/utils/responsive';
import { SPACE } from '@/theme/spacing';
import { useTabBarClearance } from '@/hooks/useTabBarClearance';
import AppText from '@/components/AppText';
import { useCartStore } from '@/state/cartStore';
import { useRewardsStore } from '@/state/rewardsStore';
import DeliveryInfoCard from './components/DeliveryInfoCard';
import PaymentSectionCard from './components/PaymentSectionCard';
import PaymentRow from './components/PaymentRow';
import CoinsRedeemRow from './components/CoinsRedeemRow';
import BreakdownCard from './components/BreakdownCard';
import UpiAppRow from './components/UpiAppRow';
import BottomPayBar from './components/BottomPayBar';
import { computeTotals, type DeliveryFeeBreakdown } from '../utils';
import { BRAND } from './constants';
import { COD_METHOD, type PaymentMethod } from './paymentData';
import { detectUpiApps, type UpiApp } from '@/services/upi';
import type { FulfillmentMode, PickupPoint } from '@data/types';
import type { AppBrand } from '@data/types';
import { useAuthStore } from '@/state/authStore';
import { COIN_REDEEM_MIN } from '@data/rewards/rewards';
import { canRedeemCoins, coinsForRedemption } from '@/features/rewards/rewardsLogic';

/** What the shopper picked at payment: a detected UPI app or Cash on Delivery. */
export interface PlaceOrderPayload {
  method: PaymentMethod;
  /** Detected UPI app id (drives the iOS intent rewrite on launch). */
  upiAppId?: string;
  upiLabel?: string;
  coinsRedeemed?: number;
}

export interface PaymentOptionsScreenProps {
  /** Items in the cart. Defaults to the shared cart store. */
  itemCount?: number;
  /** Final total (after coins). Defaults to the computed cart total. */
  total?: number;
  /** Ordered value (GST-inclusive product subtotal) for the breakdown card. */
  subtotal?: number;
  /** Applied discount in whole rupees for the breakdown card (0 when none). */
  discount?: number;
  /** Customer-visible delivery fee for the breakdown card (0 for pickup). */
  deliveryFee?: number;
  /** Server quote breakdown (distance + active surges) for the bill rows. */
  deliveryBreakdown?: DeliveryFeeBreakdown;
  /** True when no server quote could be fetched: the fee shown is a default estimate. */
  deliveryFeeEstimated?: boolean;
  /** Selected delivery address. Defaults to the primary saved address. */
  deliveryAddress?: { label: string; address: string };
  /** Origin store name for the delivery timeline. */
  originLabel?: string;
  /** Fulfillment mode for this checkout (delivery vs self-pickup). */
  fulfillment?: FulfillmentMode;
  /** Chosen pickup point — shown when fulfillment is PICKUP. */
  pickup?: PickupPoint;
  /** Contact phone for pickup (defaults to the signed-in user profile phone). */
  contactPhone?: string;
  /** True while the order is being placed; disables the pay button and shows a spinner. */
  processing?: boolean;
  /** Vertical this checkout belongs to: coins are offered only on the redeemable app (food). */
  app?: AppBrand;
  /** Inline checkout error from the order request. */
  error?: string | null;
  /**
   * True when a shop in this cart has paused or unlisted (0199/0201) while the shopper was here.
   * The pay bar is disabled and the reason is shown inline, so nobody pays for an order the gateway
   * would refuse with `store_closed`.
   */
  storeClosed?: boolean;
  onBack?: () => void;
  /** Delivery tip in whole rupees the shopper picked; hidden for pickup. */
  tip?: number;
  /** Fired when the shopper taps a tip chip. */
  onTipChange?: (rupees: number) => void;
  /** Fired with the chosen method + coins being redeemed when the shopper pays. */
  onPlaceOrder?: (payload: PlaceOrderPayload) => void;
}

type SelectedMethod = { kind: 'upi'; id: string } | { kind: 'cod' } | null;

/**
 * "Payment Options" screen: total/GST/discount card at the top, detected UPI apps and
 * Cash on Delivery as methods, and a fixed floating "Pay ₹X" bar once a method is chosen.
 * Cards / net-banking / wallet are intentionally not offered (UPI + COD only).
 */
export default function PaymentOptionsScreen({
  itemCount: itemCountProp,
  total: totalProp,
  subtotal: subtotalProp,
  discount: discountProp,
  deliveryAddress,
  originLabel = 'Faazio Mart',
  fulfillment = 'DELIVERY',
  pickup,
  contactPhone,
  processing = false,
  app,
  error = null,
  storeClosed = false,
  onBack,
  tip = 0,
  onTipChange,
  onPlaceOrder,
}: PaymentOptionsScreenProps) {
  const insets = useSafeAreaInsets();
  // In tab mode the floating hub dock overlays the pay bar; reserve its height.
  const tabBarClearance = useTabBarClearance();
  // The pickup contact is the signed-in shopper's verified phone, never a @data fixture. A caller
  // may pass an explicit override (saved address phone); otherwise fall back to the auth session.
  const accountPhone = useAuthStore((s) => s.user?.phone);
  const resolvedContactPhone = contactPhone || accountPhone || '';
  const cartItems = useCartStore((s) => s.cart);
  const totals = computeTotals(cartItems, 0, fulfillment);
  const coinBalance = useRewardsStore((s) => s.coinBalance);
  const itemCount = itemCountProp ?? cartItems.reduce((acc, curr) => acc + curr.quantity, 0);
  const total = totalProp ?? totals.finalTotal;
  const subtotal = subtotalProp ?? totals.subtotal;
  const discount = discountProp ?? totals.discountAmount;
  const address = deliveryAddress ?? { label: '', address: '' };

  const [installedUpiApps, setInstalledUpiApps] = useState<UpiApp[]>([]);
  const [selected, setSelected] = useState<SelectedMethod>(null);
  const [redeemRupees, setRedeemRupees] = useState(0);

  useEffect(() => {
    let cancelled = false;
    void detectUpiApps().then((apps) => {
      if (!cancelled) setInstalledUpiApps(apps.filter((a) => a.installed));
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const earnRates = useRewardsStore((s) => s.earnRates);
  // Coins are earned on every vertical but spent on food purchases only; other checkouts hide the
  // row entirely (the gateway rejects a redemption anywhere else).
  const showCoins = coinBalance >= COIN_REDEEM_MIN && canRedeemCoins(app, earnRates);
  const redeemableRupees = showCoins ? redeemRupees : 0;
  const payableTotal = Math.max(0, total - redeemableRupees);

  useEffect(() => {
    if (!showCoins) setRedeemRupees(0);
  }, [showCoins]);

  const handlePay = () => {
    // A paused shop must never take money: the bar is already disabled, and this is the second
    // guard for a tap that raced the status flip.
    if (!selected || !onPlaceOrder || processing || storeClosed) return;
    const coins = redeemableRupees > 0 ? coinsForRedemption(redeemableRupees) : 0;
    if (selected.kind === 'cod') {
      onPlaceOrder({ method: 'COD', coinsRedeemed: coins });
      return;
    }
    const upi = installedUpiApps.find((a) => a.id === selected.id);
    onPlaceOrder({
      method: 'UPI',
      upiAppId: selected.id,
      upiLabel: upi?.label ?? 'UPI',
      coinsRedeemed: coins,
    });
  };

  return (
    <View style={styles.root}>
      <View style={[styles.topBar, { paddingTop: insets.top + vs(8) }]}>
        <TouchableOpacity onPress={onBack ?? (() => {})} style={styles.backBtn} activeOpacity={0.7} hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}>
          <ArrowLeft size={ms(20)} color={BRAND.ink} strokeWidth={2.4} />
        </TouchableOpacity>
        <AppText style={styles.topTitle}>Payment Options</AppText>
        <View style={{ width: ms(38) }} />
      </View>

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[
          styles.scrollContent,
          selected && [styles.scrollContentWithPayBar, { paddingBottom: vs(90) + tabBarClearance }],
        ]}
        showsVerticalScrollIndicator={false}
      >
        <BreakdownCard total={payableTotal} subtotal={subtotal} discount={discount} />

        {fulfillment === 'DELIVERY' && onTipChange ? (
          <View style={styles.tipCard}>
            <AppText style={styles.tipTitle}>Tip your delivery partner</AppText>
            <View style={styles.tipRow}>
              {[0, 10, 20, 30].map((amount) => (
                <TouchableOpacity
                  key={amount}
                  accessibilityRole="button"
                  accessibilityState={{ selected: tip === amount }}
                  onPress={() => onTipChange(amount)}
                  style={[styles.tipChip, tip === amount && styles.tipChipActive]}
                >
                  <AppText style={[styles.tipChipText, tip === amount && styles.tipChipTextActive]}>
                    {amount === 0 ? 'No tip' : `₹${amount}`}
                  </AppText>
                </TouchableOpacity>
              ))}
            </View>
            <AppText style={styles.tipHint}>Goes 100% to the rider.</AppText>
          </View>
        ) : null}

        <DeliveryInfoCard
          origin={originLabel}
          originAddress={address.address}
          destination={fulfillment === 'PICKUP' ? (pickup?.name ?? address.label) : address.label}
          destinationAddress={fulfillment === 'PICKUP' ? (pickup?.address ?? address.address) : address.address}
          fulfillment={fulfillment}
          pickup={pickup}
          contactPhone={resolvedContactPhone}
        />

        {showCoins && (
          <CoinsRedeemRow
            coinBalance={coinBalance}
            onToggle={(_checked, rupees) => setRedeemRupees(rupees)}
          />
        )}

        <PaymentSectionCard title="UPI">
          {installedUpiApps.length === 0 ? (
            <PaymentRow
              icon={Smartphone}
              iconBg="#EEF2FF"
              title="No UPI apps detected on this device"
              subtitle="Install GPay, PhonePe or BHIM to pay by UPI"
              last
            />
          ) : (
            installedUpiApps.map((app, i) => (
              <UpiAppRow
                key={app.id}
                app={app}
                selected={selected?.kind === 'upi' && selected.id === app.id}
                onPress={() => setSelected({ kind: 'upi', id: app.id })}
                last={i === installedUpiApps.length - 1}
              />
            ))
          )}
        </PaymentSectionCard>

        <PaymentSectionCard title="Cash / UPI on Delivery">
          <PaymentRow
            icon={Banknote}
            iconBg="#EAF7EE"
            title={COD_METHOD.label}
            subtitle={COD_METHOD.subtitle}
            selected={selected?.kind === 'cod'}
            trailing={selected?.kind === 'cod' ? 'check' : 'radio'}
            onPress={() => setSelected({ kind: 'cod' })}
            last
          />
        </PaymentSectionCard>

        {storeClosed ? (
          <AppText style={styles.errorText} accessibilityRole="alert">
            This store just paused orders. Your cart is saved for when they reopen.
          </AppText>
        ) : error ? (
          <AppText style={styles.errorText}>{error}</AppText>
        ) : null}
      </ScrollView>

      {selected ? (
        <BottomPayBar
          total={payableTotal}
          onPay={handlePay}
          loading={processing}
          disabled={storeClosed === true}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  tipCard: {
    marginHorizontal: hs(16),
    marginTop: vs(12),
    padding: hs(14),
    borderRadius: ms(14),
    borderWidth: 1,
    borderColor: BRAND.border,
    backgroundColor: '#FFFFFF',
  },
  tipTitle: {
    fontSize: ms(13),
    fontWeight: '600',
    color: BRAND.ink,
  },
  tipRow: {
    flexDirection: 'row',
    gap: hs(8),
    marginTop: vs(10),
  },
  tipChip: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: vs(8),
    borderRadius: ms(10),
    borderWidth: 1,
    borderColor: BRAND.border,
  },
  tipChipActive: {
    borderColor: BRAND.green,
    backgroundColor: 'rgba(18,163,75,0.10)',
  },
  tipChipText: {
    fontSize: ms(12),
    fontWeight: '600',
    color: BRAND.section,
  },
  tipChipTextActive: {
    color: BRAND.green,
  },
  tipHint: {
    marginTop: vs(6),
    fontSize: ms(11),
    color: BRAND.section,
  },
  root: {
    flex: 1,
    backgroundColor: BRAND.screenBg,
  },
  topBar: {
    backgroundColor: '#ffffff',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: hs(16),
    paddingBottom: vs(12),
    borderBottomWidth: 1,
    borderBottomColor: '#E2E8F0',
  },
  backBtn: {
    width: 44,
    height: 44,
    borderRadius: 12,
    backgroundColor: '#F3F4F6',
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: hs(14),
  },
  topTitle: {
    flex: 1,
    fontSize: ms(16),
    fontWeight: '600',
    color: BRAND.ink,
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    paddingHorizontal: hs(16),
    paddingTop: vs(12),
    paddingBottom: SPACE.LIST_BOTTOM,
  },
  scrollContentWithPayBar: {
    paddingBottom: vs(90),
  },
  errorText: {
    fontSize: ms(13),
    fontWeight: '500',
    color: '#B91C1C',
    textAlign: 'center',
    paddingHorizontal: hs(24),
    marginTop: vs(10),
  },
});
