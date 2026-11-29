import React from 'react';
import { StyleSheet, ScrollView, View, TouchableOpacity } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft, Bike, Store } from 'lucide-react-native';
import { hs, vs, ms } from '@/utils/responsive';
import { useTabBarClearance } from '@/hooks/useTabBarClearance';
import { neutral, parentRamp, semantic } from '@/theme/brandTokens';
import { DISPLAY_FONT_FAMILY } from '@/theme/fonts';
import AppText from '@/components/AppText';
import type { FulfillmentMode } from '@data/types';

export interface FulfillmentChoiceScreenProps {
  deliveryAddress: { label: string; address: string };
  pickupPoint?: { name: string; address: string };
  /** Null until the customer picks — nothing is pre-selected on purpose. */
  fulfillment: FulfillmentMode | null;
  onSelect: (mode: FulfillmentMode) => void;
  onBack: () => void;
  onContinue: () => void;
}

interface OptionRowProps {
  title: string;
  meta: string;
  active: boolean;
  disabled?: boolean;
  icon: React.ReactNode;
  onPress: () => void;
}

function OptionRow({ title, meta, active, disabled = false, icon, onPress }: OptionRowProps) {
  return (
    <TouchableOpacity
      style={[styles.option, active && styles.optionActive, disabled && styles.optionDisabled]}
      onPress={onPress}
      disabled={disabled}
      activeOpacity={0.85}
      accessibilityRole="radio"
      accessibilityLabel={title}
      accessibilityState={{ selected: active, disabled }}
    >
      <View style={styles.optionIcon}>{icon}</View>
      <View style={styles.optionCopy}>
        <AppText style={styles.optionTitle}>{title}</AppText>
        <AppText style={styles.optionMeta} numberOfLines={2}>
          {meta}
        </AppText>
      </View>
    </TouchableOpacity>
  );
}

/**
 * The step between the bag and the payment options: how the order arrives, chosen once, with a
 * Continue button. The payment page never shows both modes side by side again, so the fee, the
 * address block and the total agree with the mode picked here.
 *
 * Quiet counter: the screen asks one question and nothing else. Money stays on the payment step,
 * so the only filled control is Continue — the same green as the bag's.
 */
export default function FulfillmentChoiceScreen({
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

  const deliverySubtitle =
    [deliveryAddress.label, deliveryAddress.address].filter(Boolean).join(' · ') ||
    'Choose a delivery address';
  const pickupSubtitle = pickupPoint
    ? [pickupPoint.name, pickupPoint.address].filter(Boolean).join(' · ')
    : 'No pickup point for these items';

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
        </View>

        <View style={styles.options} accessibilityRole="radiogroup">
          <OptionRow
            title="Delivery"
            meta={deliverySubtitle}
            active={fulfillment === 'DELIVERY'}
            icon={<Bike size={ms(18)} color={neutral.inkMuted} strokeWidth={2} />}
            onPress={() => onSelect('DELIVERY')}
          />
          <OptionRow
            title="Self pickup"
            meta={pickupSubtitle}
            active={fulfillment === 'PICKUP'}
            disabled={pickupUnavailable}
            icon={<Store size={ms(18)} color={neutral.inkMuted} strokeWidth={2} />}
            onPress={() => onSelect('PICKUP')}
          />
        </View>
      </ScrollView>

      <View style={[styles.footer, { paddingBottom: insets.bottom + vs(10) }]}>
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
    color: neutral.ink,
  },

  options: { gap: vs(10) },
  option: {
    flexDirection: 'row',
    alignItems: 'center',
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
  },
  optionDisabled: { opacity: 0.5 },
  optionIcon: { width: ms(28) },
  optionCopy: { flex: 1, paddingRight: hs(8) },
  optionTitle: { fontSize: ms(15), fontWeight: '600', color: neutral.ink },
  optionMeta: {
    marginTop: vs(3),
    fontSize: ms(12),
    lineHeight: ms(17),
    color: neutral.inkSubtle,
  },

  footer: {
    paddingHorizontal: hs(20),
    paddingTop: vs(12),
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: neutral.border,
    backgroundColor: neutral.card,
  },
  cta: {
    height: Math.max(48, vs(48)),
    borderRadius: ms(12),
    backgroundColor: semantic.success,
    alignItems: 'center',
    justifyContent: 'center',
  },
  ctaDisabled: { backgroundColor: neutral.surfaceAlt },
  ctaLabel: { fontSize: ms(16), fontWeight: '600', color: neutral.card },
  ctaLabelDisabled: { color: neutral.inkMuted },
});
