import React, { useCallback, useMemo, useState } from 'react';
import {
  StyleSheet,
  View,
  ScrollView,
  TouchableOpacity,
  RefreshControl,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useFocusEffect } from '@react-navigation/native';
import {
  ChevronLeft,
  Coins,
  Ticket,
  TrendingUp,
  Clock,
  Gift,
  Check,
} from 'lucide-react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import AppText from '@/components/AppText';
import { hs, vs, ms } from '@/utils/responsive';
import { SPACE } from '@/theme/spacing';
import { semantic } from '@/theme/brandTokens';
import { useRewardsStore } from '@/state/rewardsStore';
import {
  effectiveStreakDays,
  resolveEarnRates,
  resolveMilestones,
} from '@/features/rewards/rewardsLogic';
import { withRefreshToing } from '@/services/refreshToing';
import { STREAK_TARGET_DAYS, DISCOUNT_CARD_PERCENT, COIN_REDEEM_RATE } from '@data/rewards/rewards';
import type { RootStackParamList } from '@/navigation/types';
import type { RewardLedgerEntry } from '@/state/rewardsStore';
import { parentRamp } from '@/theme/brandTokens';

type Props = NativeStackScreenProps<RootStackParamList, 'FaazioRewards'>;

const LEDGER_META: Record<
  RewardLedgerEntry['type'],
  { label: string; color: string; sign: (e: RewardLedgerEntry) => string }
> = {
  EARN: { label: 'Coins earned', color: semantic.success, sign: () => '+' },
  REDEEM: { label: 'Offer applied · food order', color: semantic.warning, sign: () => '−' },
  EXPIRE: { label: 'Card expired', color: '#94A3B8', sign: () => '' },
  STREAK: { label: '7-day streak reward', color: '#7C3AED', sign: () => '+' },
};

function formatLedgerDate(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
}

export function FaazioRewardsScreen({ navigation }: Props) {
  const insets = useSafeAreaInsets();
  const coinBalance = useRewardsStore((s) => s.coinBalance);
  const streakCount = useRewardsStore((s) => s.streakCount);
  const lastOrderDay = useRewardsStore((s) => s.lastOrderDay);
  const discountCard = useRewardsStore((s) => s.discountCard);
  const ledger = useRewardsStore((s) => s.ledger);
  const syncError = useRewardsStore((s) => s.syncError);
  const earnRates = useRewardsStore((s) => s.earnRates);
  const rates = resolveEarnRates(earnRates);
  const serverMilestones = useRewardsStore((s) => s.milestones);
  const milestones = useMemo(() => resolveMilestones(serverMilestones), [serverMilestones]);
  const streakTarget = milestones[milestones.length - 1]?.day ?? STREAK_TARGET_DAYS;
  const streakDays = effectiveStreakDays(streakCount, lastOrderDay, undefined, streakTarget);
  const reconcile = useRewardsStore((s) => s.reconcile);
  const [refreshing, setRefreshing] = useState(false);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await reconcile();
    } finally {
      setRefreshing(false);
    }
  }, [reconcile]);

  // Coins are server-authoritative; refresh whenever the screen gains focus.
  useFocusEffect(
    useCallback(() => {
      void reconcile().catch(() => {});
    }, [reconcile]),
  );

  const handleBack = () => navigation.goBack();

  const cardActive = !!discountCard;
  const cardDaysLeft = useMemo(() => {
    if (!discountCard) return 0;
    const diff = new Date(discountCard.expiresAt).getTime() - Date.now();
    return Math.max(0, Math.ceil(diff / 86_400_000));
  }, [discountCard]);

  return (
    <View style={styles.container}>
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[styles.scrollContent, { paddingTop: insets.top }]}
        showsVerticalScrollIndicator={false}
        bounces={false}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={withRefreshToing(() => void refresh())} tintColor={parentRamp.base} />
        }
      >
        {/* Header */}
        <View style={styles.header}>
          <TouchableOpacity
            onPress={handleBack}
            style={styles.backButton}
            activeOpacity={0.7}
            accessibilityRole="button"
            accessibilityLabel="Go back"
          >
            <ChevronLeft size={ms(26)} color="#0f172a" strokeWidth={2.2} />
          </TouchableOpacity>
          <AppText style={styles.headerTitle}>FaazioCoins</AppText>
          <View style={{ width: ms(40) }} />
        </View>

        {/* Coin balance card */}
        <View style={styles.balanceCard}>
          <View style={styles.balanceTop}>
            <View style={styles.balanceIcon}>
              <Coins size={ms(22)} color="#B45309" strokeWidth={2.2} />
            </View>
          </View>
          <AppText style={styles.balanceLabel}>FaazioCoins</AppText>
          <AppText style={styles.balanceValue}>{coinBalance.toLocaleString('en-IN')}</AppText>
          <AppText style={styles.balanceHint}>
            1 coin = ₹{(1 / COIN_REDEEM_RATE).toFixed(2)} · Redeem in whole rupees
          </AppText>
        </View>

        {syncError ? <AppText style={styles.syncError}>{syncError}</AppText> : null}

        {/* Earn rates — superadmin-editable, served by the gateway (never hardcoded here). */}
        <View style={styles.card}>
          <AppText style={styles.cardTitle}>How you earn</AppText>
          <AppText style={styles.earnLine}>
            Mart · ₹{rates.mart} = 1 coin
          </AppText>
          <AppText style={styles.earnLine}>
            Food · ₹{rates.food} = 1 coin
          </AppText>
          <AppText style={styles.earnLine}>
            Pharma · ₹{rates.pharma} = 1 coin
          </AppText>
          <AppText style={styles.earnNote}>
            Coins are earned on every order and can be spent on Food orders only.
          </AppText>
        </View>

        {/* Streak strip */}
        <View style={styles.card}>
          <AppText style={styles.cardTitle}>Order streak</AppText>
          <View style={styles.streakRow}>
            {Array.from({ length: streakTarget }).map((_, i) => {
              const filled = i < streakDays;
              return (
                <View key={i} style={[styles.streakDot, filled && styles.streakDotFilled]}>
                  {filled && <Check size={ms(12)} color="#FFFFFF" strokeWidth={2} />}
                </View>
              );
            })}
          </View>
          <AppText style={styles.streakCaption}>
            {streakDays > 0
              ? `${streakDays} of ${streakTarget} days — order today to keep your streak.`
              : `Order ${milestones[0].day} days in a row for ${milestones[0].percent}% off, ${streakTarget} for ${milestones[milestones.length - 1]?.percent ?? DISCOUNT_CARD_PERCENT}% off.`}
          </AppText>
          <AppText style={styles.streakNote}>Miss a day and it resets.</AppText>
        </View>

        {/* Active discount card / empty state */}
        <View style={styles.card}>
          <AppText style={styles.cardTitle}>Your rewards</AppText>
          {cardActive && discountCard ? (
            <View style={styles.discountCardBox}>
              <View style={styles.discountIcon}>
                <Ticket size={ms(20)} color="#7C3AED" strokeWidth={2.2} />
              </View>
              <View style={styles.discountBody}>
                <AppText style={styles.discountTitle}>Faazio Streak — {discountCard.percent}% OFF</AppText>
                <AppText style={styles.discountSub}>
                  Valid for {cardDaysLeft} more {cardDaysLeft === 1 ? 'day' : 'days'}
                </AppText>
              </View>
            </View>
          ) : (
            <View style={styles.emptyReward}>
              <Gift size={ms(20)} color="#94A3B8" strokeWidth={2} />
              <AppText style={styles.emptyRewardText}>
                Complete a {streakTarget}-day streak to unlock your discount card.
              </AppText>
            </View>
          )}
        </View>

        {/* Ledger */}
        <View style={styles.card}>
          <AppText style={styles.cardTitle}>Coins & applied offers</AppText>
          {ledger.length === 0 ? (
            <View style={styles.emptyLedger}>
              <Clock size={ms(18)} color="#CBD5E1" strokeWidth={2} />
              <AppText style={styles.emptyLedgerText}>No activity yet — place an order to earn coins.</AppText>
            </View>
          ) : (
            ledger.map((entry) => {
              const meta = LEDGER_META[entry.type];
              const Icon = entry.type === 'STREAK' ? Ticket : entry.type === 'REDEEM' ? Coins : TrendingUp;
              return (
                <View key={entry.id} style={styles.ledgerRow}>
                  <View style={styles.ledgerIcon}>
                    <Icon size={ms(15)} color={meta.color} strokeWidth={2.2} />
                  </View>
                  <View style={styles.ledgerText}>
                    <AppText style={styles.ledgerTitle}>{meta.label}</AppText>
                    <AppText style={styles.ledgerDate}>{formatLedgerDate(entry.at)}</AppText>
                  </View>
                  <AppText style={[styles.ledgerValue, { color: meta.color }]}>
                    {meta.sign(entry)}
                    {Math.abs(entry.coins)}
                  </AppText>
                </View>
              );
            })
          )}
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#FFFFFF',
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    paddingHorizontal: hs(16),
    paddingBottom: SPACE.LIST_BOTTOM,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: SPACE.ITEM,
  },
  backButton: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitle: {
    fontSize: ms(18),
    fontWeight: '900',
    color: '#0f172a',
  },
  balanceCard: {
    backgroundColor: '#7C3AED',
    borderRadius: ms(20),
    padding: hs(18),
    marginBottom: vs(14),
  },
  balanceTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  balanceIcon: {
    width: 44,
    height: 44,
    borderRadius: ms(12),
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  balanceLabel: {
    fontSize: ms(13),
    fontWeight: '700',
    color: '#EDE9FE',
    marginTop: SPACE.SECTION,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  balanceValue: {
    fontSize: ms(34),
    fontWeight: '900',
    color: '#FFFFFF',
    marginTop: vs(2),
  },
  balanceHint: {
    fontSize: ms(11),
    color: '#DDD6FE',
    marginTop: vs(4),
  },
  earnLine: {
    fontSize: ms(13),
    fontWeight: '600',
    color: '#0f172a',
    marginBottom: vs(6),
  },
  earnNote: {
    fontSize: ms(12),
    color: '#475569',
    marginTop: vs(6),
  },
  syncError: {
    fontSize: ms(12),
    color: '#B91C1C',
    textAlign: 'center',
    marginTop: vs(10),
    marginHorizontal: hs(16),
  },
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: ms(18),
    borderWidth: 1,
    borderColor: '#E2E8F0',
    padding: hs(16),
    marginBottom: SPACE.ITEM,
  },
  cardTitle: {
    fontSize: ms(13),
    fontWeight: '900',
    color: '#0f172a',
    textTransform: 'uppercase',
    letterSpacing: 0.4,
    marginBottom: SPACE.BLOCK,
  },
  streakRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  streakDot: {
    width: 44,
    height: 44,
    borderRadius: ms(17),
    borderWidth: 2,
    borderColor: '#E2E8F0',
    backgroundColor: '#F8FAFC',
    alignItems: 'center',
    justifyContent: 'center',
  },
  streakDotFilled: {
    borderColor: '#7C3AED',
    backgroundColor: '#7C3AED',
  },
  streakDotCheck: {
    fontSize: ms(14),
    fontWeight: '900',
    color: '#FFFFFF',
  },
  streakCaption: {
    fontSize: ms(11.5),
    color: '#475569',
    fontWeight: '600',
    marginTop: SPACE.BLOCK,
  },
  streakNote: {
    fontSize: ms(11),
    color: '#94A3B8',
    marginTop: vs(2),
  },
  discountCardBox: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F5F3FF',
    borderRadius: ms(14),
    padding: hs(12),
  },
  discountIcon: {
    width: 44,
    height: 44,
    borderRadius: ms(12),
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  discountBody: {
    marginLeft: hs(12),
    flex: 1,
  },
  discountTitle: {
    fontSize: ms(13),
    fontWeight: '900',
    color: '#5B21B6',
  },
  discountSub: {
    fontSize: ms(11),
    color: '#7C3AED',
    marginTop: vs(2),
  },
  emptyReward: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F8FAFC',
    borderRadius: ms(14),
    padding: hs(12),
  },
  emptyRewardText: {
    fontSize: ms(11.5),
    color: '#64748B',
    marginLeft: hs(10),
    flex: 1,
  },
  emptyLedger: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: vs(6),
  },
  emptyLedgerText: {
    fontSize: ms(11.5),
    color: '#94A3B8',
    marginLeft: hs(8),
    flex: 1,
  },
  ledgerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: vs(9),
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#EEF1F5',
  },
  ledgerIcon: {
    width: 44,
    height: 44,
    borderRadius: ms(10),
    backgroundColor: '#F8FAFC',
    alignItems: 'center',
    justifyContent: 'center',
  },
  ledgerText: {
    flex: 1,
    marginLeft: hs(10),
  },
  ledgerTitle: {
    fontSize: ms(12),
    fontWeight: '800',
    color: '#0f172a',
  },
  ledgerDate: {
    fontSize: ms(11),
    color: '#94A3B8',
    marginTop: vs(1),
  },
  ledgerValue: {
    fontSize: ms(13),
    fontWeight: '900',
  },
});
