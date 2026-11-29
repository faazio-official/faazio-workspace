import React from 'react';
import { StyleSheet, View } from 'react-native';
import { hs, vs, ms } from '@/utils/responsive';
import AppText from '@/components/AppText';

interface BreakdownCardProps {
  /** Amount the user will pay (after any coin redemption). */
  total: number;
  /** Ordered value (GST-inclusive product subtotal), used to derive the included GST. */
  subtotal?: number;
  /** Applied discount in whole rupees; 0 when no coupon/card is applied. */
  discount?: number;
}

/** Statutory default GST rate (inclusive prices), matching the server's fallback slab. */
const INCLUDED_GST_RATE_PCT = 5;

/** Rupees with paise only when the amount is not whole. */
function formatRupees(rupees: number): string {
  const whole = Number.isInteger(rupees);
  return `₹${rupees.toLocaleString('en-IN', {
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: 2,
  })}`;
}

/** The GST already contained inside a GST-inclusive amount. */
function includedGst(amount: number): number {
  if (amount <= 0) return 0;
  return Math.round((amount * INCLUDED_GST_RATE_PCT) / (100 + INCLUDED_GST_RATE_PCT));
}

/**
 * White "to pay" card at the top of the payment step. Shows only the total, the GST
 * included in the order and the applied discount — no fee rows or explanatory copy.
 */
export default function BreakdownCard({ total, subtotal = 0, discount = 0 }: BreakdownCardProps) {
  const gst = includedGst(subtotal);
  return (
    <View style={styles.card}>
      <View style={styles.row}>
        <AppText style={styles.totalLabel}>Total</AppText>
        <AppText style={styles.totalValue}>{formatRupees(total)}</AppText>
      </View>
      <View style={styles.divider} />
      <View style={styles.row}>
        <AppText style={styles.rowLabel}>GST</AppText>
        <AppText style={styles.rowValue}>{gst > 0 ? formatRupees(gst) : '-'}</AppText>
      </View>
      <View style={styles.row}>
        <AppText style={styles.rowLabel}>Discount</AppText>
        <AppText style={[styles.rowValue, discount > 0 && styles.discountValue]}>
          {discount > 0 ? `- ${formatRupees(discount)}` : '-'}
        </AppText>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: '#ffffff',
    borderRadius: ms(12),
    paddingHorizontal: hs(16),
    paddingVertical: vs(4),
    marginBottom: vs(14),
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.06,
    shadowRadius: 6,
    elevation: 2,
  },
  row: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: vs(12),
  },
  divider: {
    height: 1,
    backgroundColor: '#EEF1F4',
  },
  totalLabel: {
    fontSize: ms(14),
    fontWeight: '700',
    color: '#111827',
  },
  totalValue: {
    fontSize: ms(17),
    fontWeight: '800',
    color: '#111827',
  },
  rowLabel: {
    fontSize: ms(13),
    fontWeight: '600',
    color: '#6B7280',
  },
  rowValue: {
    fontSize: ms(13),
    fontWeight: '700',
    color: '#111827',
  },
  discountValue: {
    color: '#12A34B',
  },
});
