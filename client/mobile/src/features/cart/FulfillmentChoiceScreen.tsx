import React from 'react';
import { StyleSheet, ScrollView, View, TouchableOpacity } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft, Bike, Store } from 'lucide-react-native';
import { hs, vs, ms } from '@/utils/responsive';
import { useTabBarClearance } from '@/hooks/useTabBarClearance';
import { neutral, parentRamp, statement } from '@/theme/brandTokens';
import { DISPLAY_FONT_FAMILY } from '@/theme/fonts';
import AppText from '@/components/AppText';
import type { FulfillmentMode } from '@data/types';

export interface FulfillmentChoiceScreenProps {
  itemCount: number;
  subtotal: number;
  /** Delivery fee for this order's distance, in whole rupees. */
  deliveryFee: number;
  /** True when the fee is a distance estimate, not the live server quote. */
  deliveryFeeEstimated: boolean;
  deliveryAddress: { label: string; address: string };
  pickupPoint?: { name: string; address: string };
  /** Null until the customer picks — nothing is pre-selected on purpose. */
  fulfillment: FulfillmentMode | null;
  onSelect: (mode: FulfillmentMode) => void;
  onBack: () => void;
  onContinue: () => void;
}

const rupees = (value: number) => `₹${value.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

interface OptionRowProps {
  title: string;
  meta: string;
  detail: string;
  amount: string;
  active: boolean;
  disabled?: boolean;
  icon: React.ReactNode;
  onPress: () => void;
}

function OptionRow({
  title,
  meta,
  detail,
  amount,
  active,
  disabled = false,
  icon,
  onPress,
}: OptionRowProps) {
  return (
    <TouchableOpacity
      style={[styles.option, active && styles.optionActive, disabled && styles.optionDisabled]}
      onPress={onPress}
      disabled={disabled}
      activeOpacity={0.85}
      accessibilityRole="radio"
      accessibilityLabel={`${title}, ${amount} for this order`}
      accessibilityState={{ selected: active, disabled }}
    >
      <View style={styles.optionHead}>
        <View style={styles.optionIcon}>{icon}</View>
        <View style={styles.optionCopy}>
          <AppText style={styles.optionTitle}>{title}</AppText>
          <AppText style={styles.optionMeta} numberOfLines={2}>
            {meta}
          </AppText>
        </View>
        <View style={styles.optionAmount}>
          <AppText style={[styles.optionAmountValue, active && styles.optionAmountActive]}>
            {amount}
          </AppText>
          <AppText style={styles.optionAmountNote}>for this order</AppText>
        </View>
      </View>
      {active ? <AppText style={styles.optionDetail}>{detail}</AppText> : null}
    </TouchableOpacity>
  );
}

/**
 * The step between the bag and the payment options: how the order arrives, chosen once, with a
 * Continue button. The payment page never shows both modes side by side again — it prices only the
 * mode picked here, so the fee, the address block and the total all agree.
 *
 * Quiet counter: the screen reads like a bill rather than a form. Costs are stated in plain words
 * on each option before the customer commits, and the chosen mode resolves into an itemised
 * statement on warm paper. Nothing here is urgent — the CTA is the only filled control.
 */
export default function FulfillmentChoiceScreen({
  itemCount,
  subtotal,
  deliveryFee,
  deliveryFeeEstimated,
  deliveryAddress,
  pickupPoint,
  fulfillment,
  onSelect,
  onBack,
  onContinue,
}: FulfillmentChoiceScreenProps) {
  const insets = useSafeAreaInsets();
  const tabBarClearance = useTabBarClearance();
  const pickupUnavailable = !pickupPoint;

  const deliveryTotal = subtotal + deliveryFee;
  const modeTotal = fulfillment === 'PICKUP' ? subtotal : deliveryTotal;
  const deliveryFeeLabel = `${deliveryFeeEstimated ? '~' : ''}${rupees(deliveryFee)}`;
  const deliverySubtitle =
    [deliveryAddress.label, deliveryAddress.address].filter(Boolean).join(' · ') ||
    'Choose a delivery address';
  const pickupSubtitle = pickupPoint
    ? [pickupPoint.name, pickupPoint.address].filter(Boolean).join(' · ')
    : 'No pickup point for these items';

  const body =
    `Delivery adds ${deliveryFeeLabel} for this address` +
    `${deliveryFeeEstimated ? ', estimated until your address is confirmed' : ''}. ` +
    'Self pickup drops that fee and leaves everything else the same.' +
    ' Your total is on the card before you continue, and nothing is charged yet.';

  return (
    <View style={styles.root}>
      <View style={[styles.topBar, { paddingTop: insets.top + vs(8) }]}>
        <TouchableOpacity
          onPress={onBack}
          style={styles.backBtn}
          activeOpacity={0.7}
          accessibilityRole="button"
          accessibilityLabel="Back to bag"
          hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
        >
          <ArrowLeft size={ms(20)} color={neutral.ink} strokeWidth={2.4} />
        </TouchableOpacity>
        <AppText style={styles.topTitle}>Checkout</AppText>
        <View style={styles.topBarSpacer} />
      </View>

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[styles.content, { paddingBottom: vs(24) + tabBarClearance }]}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.intro}>
          <View style={styles.eyebrowRow}>
            <View style={styles.eyebrowRule} />
            <AppText style={styles.eyebrow}>Delivery or pickup</AppText>
          </View>
          <AppText style={styles.headline}>How would you like it?</AppText>
          <AppText style={styles.body}>{body}</AppText>
        </View>

        <View style={styles.options} accessibilityRole="radiogroup">
          <OptionRow
            title="Delivery"
            meta={deliverySubtitle}
            detail={`${rupees(subtotal)} items + ${deliveryFeeLabel} delivery · GST is inside the item prices`}
            amount={rupees(deliveryTotal)}
            active={fulfillment === 'DELIVERY'}
            icon={<Bike size={ms(17)} color={neutral.inkMuted} strokeWidth={2} />}
            onPress={() => onSelect('DELIVERY')}
          />
          <OptionRow
            title="Self pickup"
            meta={pickupSubtitle}
            detail={`${rupees(subtotal)} items · no delivery fee · GST is inside the item prices`}
            amount={rupees(subtotal)}
            active={fulfillment === 'PICKUP'}
            disabled={pickupUnavailable}
            icon={<Store size={ms(17)} color={neutral.inkMuted} strokeWidth={2} />}
            onPress={() => onSelect('PICKUP')}
          />
        </View>

        {fulfillment ? (
          <View style={styles.statement}>
            <AppText style={styles.statementTitle}>
              {fulfillment === 'PICKUP' ? 'Your pickup bill' : 'Your delivery bill'}
            </AppText>
            <View style={styles.statementRows}>
              <View style={styles.statementRow}>
                <AppText style={styles.statementLabel}>
                  {`Items (${itemCount})`}
                </AppText>
                <AppText style={styles.statementValue}>{rupees(subtotal)}</AppText>
              </View>
              <View style={styles.statementRow}>
                <AppText style={styles.statementLabel}>Delivery</AppText>
                <AppText style={styles.statementValue}>
                  {fulfillment === 'PICKUP' ? 'No fee' : deliveryFeeLabel}
                </AppText>
              </View>
              <View style={styles.statementRow}>
                <AppText style={styles.statementLabel}>GST</AppText>
                <AppText style={styles.statementValue}>Included</AppText>
              </View>
            </View>
            <View style={styles.statementTotalRow}>
              <AppText style={styles.statementTotalLabel}>Total</AppText>
              <AppText style={styles.statementTotalValue}>{rupees(modeTotal)}</AppText>
            </View>
            <AppText style={styles.statementWords}>
              {fulfillment === 'PICKUP'
                ? `${rupees(modeTotal)} in total, paid when you collect.`
                : `${rupees(modeTotal)} in total, paid when the order arrives.`}
            </AppText>
          </View>
        ) : (
          <AppText style={styles.prompt}>
            Pick one to see your total. You can change your mind until you pay.
          </AppText>
        )}
      </ScrollView>

      <View style={[styles.footer, { paddingBottom: insets.bottom + vs(10) }]}>
        <View style={styles.footerTotal}>
          {fulfillment ? (
            <>
              <AppText style={styles.footerLabel}>
                {fulfillment === 'PICKUP' ? 'Pickup total' : 'Delivery total'}
              </AppText>
              <AppText style={styles.footerValue}>{rupees(modeTotal)}</AppText>
            </>
          ) : (
            <AppText style={styles.footerHint}>Choose a way to receive it</AppText>
          )}
        </View>
        <TouchableOpacity
          style={[styles.cta, !fulfillment && styles.ctaDisabled]}
          onPress={onContinue}
          disabled={!fulfillment}
          activeOpacity={0.85}
          accessibilityRole="button"
          accessibilityLabel="Continue to payment"
          accessibilityState={{ disabled: !fulfillment }}
        >
          <AppText style={[styles.ctaLabel, !fulfillment && styles.ctaLabelDisabled]}>
            Continue to payment
          </AppText>
        </TouchableOpacity>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: neutral.surface },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: hs(16),
    paddingBottom: vs(8),
    backgroundColor: neutral.surface,
  },
  backBtn: {
    width: ms(36),
    height: ms(36),
    borderRadius: ms(18),
    alignItems: 'center',
    justifyContent: 'center',
    marginLeft: -hs(8),
  },
  topTitle: { flex: 1, textAlign: 'center', fontSize: ms(13), fontWeight: '600', color: neutral.inkMuted },
  topBarSpacer: { width: ms(36) },

  scroll: { flex: 1 },
  content: { paddingHorizontal: hs(20) },

  intro: { paddingTop: vs(10), paddingBottom: vs(20) },
  eyebrowRow: { flexDirection: 'row', alignItems: 'center', marginBottom: vs(12) },
  eyebrowRule: {
    width: hs(20),
    height: StyleSheet.hairlineWidth * 2,
    backgroundColor: parentRamp.base,
    marginRight: hs(8),
  },
  eyebrow: {
    fontSize: ms(10.5),
    fontWeight: '600',
    letterSpacing: 1.4,
    textTransform: 'uppercase',
    color: neutral.inkMuted,
  },
  headline: {
    fontFamily: DISPLAY_FONT_FAMILY,
    fontSize: ms(27),
    lineHeight: ms(33),
    color: statement.ink,
    marginBottom: vs(10),
  },
  body: { fontSize: ms(13.5), lineHeight: ms(21), color: neutral.inkMuted },

  options: { gap: vs(10) },
  option: {
    borderRadius: ms(18),
    borderWidth: 1,
    borderColor: neutral.border,
    backgroundColor: neutral.card,
    paddingHorizontal: hs(14),
    paddingVertical: vs(14),
    borderLeftWidth: 2,
    borderLeftColor: 'transparent',
  },
  optionActive: {
    borderColor: parentRamp.base,
    borderLeftColor: parentRamp.base,
    backgroundColor: neutral.card,
  },
  optionDisabled: { opacity: 0.5 },
  optionHead: { flexDirection: 'row', alignItems: 'flex-start' },
  optionIcon: { width: ms(24), paddingTop: vs(2) },
  optionCopy: { flex: 1, paddingRight: hs(8) },
  optionTitle: { fontSize: ms(15), fontWeight: '600', color: neutral.ink },
  optionMeta: {
    marginTop: vs(3),
    fontSize: ms(12),
    lineHeight: ms(17),
    color: neutral.inkSubtle,
  },
  optionAmount: { alignItems: 'flex-end' },
  optionAmountValue: {
    fontFamily: DISPLAY_FONT_FAMILY,
    fontSize: ms(17),
    color: statement.ink,
  },
  optionAmountActive: { color: parentRamp.base },
  optionAmountNote: { marginTop: vs(2), fontSize: ms(9.5), color: neutral.inkSubtle },
  optionDetail: {
    marginTop: vs(10),
    paddingTop: vs(10),
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: neutral.border,
    fontSize: ms(11.5),
    lineHeight: ms(16),
    color: neutral.inkMuted,
  },

  statement: {
    marginTop: vs(18),
    borderRadius: ms(18),
    backgroundColor: statement.paper,
    paddingHorizontal: hs(16),
    paddingVertical: vs(16),
  },
  statementTitle: {
    fontFamily: DISPLAY_FONT_FAMILY,
    fontSize: ms(15),
    color: statement.ink,
    marginBottom: vs(10),
  },
  statementRows: { gap: vs(7) },
  statementRow: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between' },
  statementLabel: { fontSize: ms(12.5), color: statement.inkMuted },
  statementValue: { fontSize: ms(12.5), color: statement.ink, fontVariant: ['tabular-nums'] },
  statementTotalRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    marginTop: vs(10),
    paddingTop: vs(10),
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: statement.rule,
  },
  statementTotalLabel: { fontSize: ms(13), fontWeight: '600', color: statement.ink },
  statementTotalValue: {
    fontFamily: DISPLAY_FONT_FAMILY,
    fontSize: ms(21),
    color: statement.ink,
    fontVariant: ['tabular-nums'],
  },
  statementWords: {
    marginTop: vs(8),
    fontSize: ms(11.5),
    lineHeight: ms(16),
    color: statement.inkMuted,
  },

  prompt: {
    marginTop: vs(18),
    fontSize: ms(12),
    lineHeight: ms(18),
    color: neutral.inkSubtle,
  },

  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(12),
    paddingHorizontal: hs(20),
    paddingTop: vs(12),
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: neutral.border,
    backgroundColor: neutral.card,
  },
  footerTotal: { flex: 1 },
  footerLabel: { fontSize: ms(10.5), color: neutral.inkSubtle, marginBottom: vs(2) },
  footerValue: {
    fontFamily: DISPLAY_FONT_FAMILY,
    fontSize: ms(19),
    color: statement.ink,
    fontVariant: ['tabular-nums'],
  },
  footerHint: { fontSize: ms(11.5), color: neutral.inkSubtle },
  cta: {
    paddingHorizontal: hs(20),
    height: vs(46),
    borderRadius: ms(16),
    backgroundColor: parentRamp.deep,
    alignItems: 'center',
    justifyContent: 'center',
  },
  ctaDisabled: { backgroundColor: neutral.surfaceAlt },
  ctaLabel: { fontSize: ms(13.5), fontWeight: '600', color: parentRamp.onDeep },
  ctaLabelDisabled: { color: neutral.inkMuted },
});
