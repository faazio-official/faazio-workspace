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
  ArrowDown,
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  Gift,
  Info,
  Pill,
  ShoppingCart,
  UtensilsCrossed,
} from 'lucide-react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import AppText from '@/components/AppText';
import { hs, vs, ms } from '@/utils/responsive';
import { GUTTER, SPACE } from '@/theme/spacing';
import { neutral, parentRamp, semantic, semanticTint } from '@/theme/brandTokens';
import { SHADOW_COLOR } from '@/theme/tokens';
import { useRewardsStore } from '@/state/rewardsStore';
import { resolveEarnRates } from '@/features/rewards/rewardsLogic';
import { withRefreshToing } from '@/services/refreshToing';
import { COIN_REDEEM_RATE } from '@data/rewards/rewards';
import type { RootStackParamList } from '@/navigation/types';
import type { RewardLedgerEntry } from '@/state/rewardsStore';
import { CoinStackArt, EmptyHistoryArt } from '@/features/rewards/RewardsArt';

type Props = NativeStackScreenProps<RootStackParamList, 'FaazioRewards'>;

/** Above this many entries the history list folds and "View All" appears. */
const HISTORY_FOLD = 3;

const LEDGER_META: Record<
  RewardLedgerEntry['type'],
  { label: string; color: string; sign: (e: RewardLedgerEntry) => string }
> = {
  EARN: { label: 'Coins earned', color: semantic.success, sign: () => '+' },
  REDEEM: { label: 'Offer applied · food order', color: semantic.warning, sign: () => '−' },
  EXPIRE: { label: 'Card expired', color: neutral.inkSubtle, sign: () => '' },
  STREAK: { label: '7-day streak reward', color: parentRamp.base, sign: () => '+' },
};

function formatLedgerDate(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
}

export function FaazioRewardsScreen({ navigation }: Props) {
  const insets = useSafeAreaInsets();
  const coinBalance = useRewardsStore((s) => s.coinBalance);
  const ledger = useRewardsStore((s) => s.ledger);
  const syncError = useRewardsStore((s) => s.syncError);
  const earnRates = useRewardsStore((s) => s.earnRates);
  const rates = resolveEarnRates(earnRates);
  const reconcile = useRewardsStore((s) => s.reconcile);
  const [refreshing, setRefreshing] = useState(false);
  const [historyExpanded, setHistoryExpanded] = useState(false);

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

  const { received, used } = useMemo(() => {
    let plus = 0;
    let minus = 0;
    for (const entry of ledger) {
      if (entry.coins > 0) plus += entry.coins;
      else minus += Math.abs(entry.coins);
    }
    return { received: plus, used: minus };
  }, [ledger]);

  const canExpandHistory = ledger.length > HISTORY_FOLD;
  const visibleLedger = canExpandHistory && !historyExpanded ? ledger.slice(0, HISTORY_FOLD) : ledger;

  return (
    <View style={styles.container}>
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[
          styles.scrollContent,
          { paddingTop: insets.top + vs(6), paddingBottom: insets.bottom + vs(28) },
        ]}
        showsVerticalScrollIndicator={false}
        bounces={false}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={withRefreshToing(() => void refresh())}
            tintColor={parentRamp.base}
          />
        }
      >
        <View style={styles.header}>
          <TouchableOpacity
            onPress={handleBack}
            style={styles.backButton}
            activeOpacity={0.7}
            accessibilityRole="button"
            accessibilityLabel="Go back"
          >
            <ChevronLeft size={ms(26)} color={neutral.ink} strokeWidth={2.2} />
          </TouchableOpacity>
          <AppText style={styles.headerTitle}>Coins</AppText>
        </View>

        {/* Balance hero */}
        <View style={styles.hero}>
          <View style={styles.heroArt} pointerEvents="none">
            <CoinStackArt width={hs(150)} height={vs(115)} />
          </View>
          <AppText style={styles.heroLabel}>Your Coins</AppText>
          <View style={styles.heroValueRow}>
            <AppText style={styles.heroValue} numberOfLines={1}>
              {coinBalance.toLocaleString('en-IN')}
            </AppText>
            <View style={styles.heroCoin}>
              <View style={styles.heroCoinInner} />
            </View>
          </View>
          <AppText style={styles.heroFoot}>
            1 coin = ₹{(1 / COIN_REDEEM_RATE).toFixed(2)} · Redeem in whole rupees
          </AppText>
        </View>

        {syncError ? <AppText style={styles.syncError}>{syncError}</AppText> : null}

        {/* Earn rates — superadmin-editable, served by the gateway (never hardcoded here). */}
        <View style={styles.card}>
          <View style={styles.cardHead}>
            <View style={styles.cardBadge}>
              <Gift size={ms(19)} color={neutral.card} strokeWidth={2.1} />
            </View>
            <AppText style={styles.cardTitle}>How You Earn</AppText>
          </View>

          <EarnRow
            icon={<ShoppingCart size={ms(15)} color={parentRamp.base} strokeWidth={2.2} />}
            background={parentRamp.tint}
            label="Mart"
            rate={`₹${rates.mart} = 1 coin`}
          />
          <EarnRow
            icon={<UtensilsCrossed size={ms(15)} color={semantic.success} strokeWidth={2.2} />}
            background={semanticTint.success}
            label="Food"
            rate={`₹${rates.food} = 1 coin`}
          />
          <EarnRow
            icon={<Pill size={ms(15)} color="#0D9488" strokeWidth={2.2} />}
            background="#E6F8F6"
            label="Pharma"
            rate={`₹${rates.pharma} = 1 coin`}
          />

          <View style={styles.divider} />
          <View style={styles.noteRow}>
            <Info size={ms(15)} color={parentRamp.base} strokeWidth={2.2} />
            <AppText style={styles.noteText}>
              Coins are earned on every order and can be spent on Food orders only.
            </AppText>
          </View>

          <TouchableOpacity
            style={styles.referRow}
            onPress={() => navigation.navigate('Referral')}
            activeOpacity={0.7}
            accessibilityRole="button"
            accessibilityLabel="Refer a friend and earn 50 coins"
          >
            <View style={styles.referIcon}>
              <Gift size={ms(16)} color={parentRamp.base} strokeWidth={2.2} />
            </View>
            <View style={styles.referBody}>
              <AppText style={styles.referTitle}>Refer & Earn</AppText>
              <AppText style={styles.referHint}>50 coins after their first delivered order</AppText>
            </View>
            <ChevronRight size={ms(16)} color={neutral.inkSubtle} strokeWidth={2.2} />
          </TouchableOpacity>
        </View>

        {/* History */}
        <View style={styles.card}>
          <View style={styles.cardHeadRow}>
            <AppText style={styles.sectionTitle}>Coins History</AppText>
            {canExpandHistory ? (
              <TouchableOpacity
                onPress={() => setHistoryExpanded((v) => !v)}
                activeOpacity={0.7}
                accessibilityRole="button"
                accessibilityLabel={historyExpanded ? 'Show recent coins history' : 'View all coins history'}
                style={styles.viewAll}
              >
                <AppText style={styles.viewAllText}>
                  {historyExpanded ? 'Show Less' : 'View All'}
                </AppText>
                <ChevronRight
                  size={ms(15)}
                  color={parentRamp.base}
                  strokeWidth={2.4}
                  style={historyExpanded ? styles.viewAllChevronOpen : undefined}
                />
              </TouchableOpacity>
            ) : null}
          </View>

          <View style={styles.tiles}>
            <View style={[styles.tile, { backgroundColor: semanticTint.success }]}>
              <View style={[styles.tileIcon, { backgroundColor: semantic.success }]}>
                <ArrowDown size={ms(15)} color={neutral.card} strokeWidth={2.6} />
              </View>
              <AppText style={styles.tileLabel}>Coins Received</AppText>
              <AppText style={styles.tileValue}>{received.toLocaleString('en-IN')}</AppText>
            </View>
            <View style={[styles.tile, { backgroundColor: semanticTint.danger }]}>
              <View style={[styles.tileIcon, { backgroundColor: semantic.danger }]}>
                <ArrowUp size={ms(15)} color={neutral.card} strokeWidth={2.6} />
              </View>
              <AppText style={styles.tileLabel}>Coins Used</AppText>
              <AppText style={styles.tileValue}>{used.toLocaleString('en-IN')}</AppText>
            </View>
          </View>

          {ledger.length === 0 ? (
            <View style={styles.empty}>
              <EmptyHistoryArt width={hs(150)} height={vs(95)} />
              <AppText style={styles.emptyTitle}>No transactions yet</AppText>
              <AppText style={styles.emptyText}>Start shopping to earn and use coins!</AppText>
            </View>
          ) : (
            <View style={styles.ledger}>
              {visibleLedger.map((entry) => {
                const meta = LEDGER_META[entry.type];
                return (
                  <View key={entry.id} style={styles.ledgerRow}>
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
              })}
            </View>
          )}
        </View>

      </ScrollView>
    </View>
  );
}

function EarnRow({
  icon,
  background,
  label,
  rate,
}: {
  icon: React.ReactNode;
  background: string;
  label: string;
  rate: string;
}) {
  return (
    <View style={styles.earnRow}>
      <View style={[styles.earnIcon, { backgroundColor: background }]}>{icon}</View>
      <AppText style={styles.earnLabel}>{label}</AppText>
      <AppText style={styles.earnRate}>- {rate}</AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#F7F8FC',
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    paddingHorizontal: GUTTER,
    gap: SPACE.ITEM,
  },

  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(10),
    paddingVertical: vs(6),
  },
  backButton: {
    width: ms(34),
    height: ms(34),
    justifyContent: 'center',
  },
  headerTitle: {
    fontSize: ms(19),
    fontWeight: '700',
    color: neutral.ink,
  },

  hero: {
    borderRadius: ms(22),
    paddingHorizontal: hs(18),
    paddingTop: vs(16),
    paddingBottom: vs(14),
    minHeight: vs(150),
    overflow: 'hidden',
    backgroundColor: parentRamp.base,
    justifyContent: 'space-between',
  },
  heroArt: {
    position: 'absolute',
    right: hs(4),
    top: vs(6),
  },
  heroLabel: {
    fontSize: ms(15),
    fontWeight: '700',
    color: neutral.card,
  },
  heroValueRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(10),
    marginTop: vs(2),
  },
  heroValue: {
    fontSize: ms(42),
    lineHeight: ms(48),
    fontWeight: '700',
    color: neutral.card,
    includeFontPadding: false,
  },
  heroCoin: {
    width: ms(30),
    height: ms(30),
    borderRadius: ms(15),
    backgroundColor: '#F5B21B',
    borderWidth: 2,
    borderColor: '#FFD87A',
    alignItems: 'center',
    justifyContent: 'center',
  },
  heroCoinInner: {
    width: ms(16),
    height: ms(16),
    borderRadius: ms(8),
    borderWidth: 1.5,
    borderColor: '#D99700',
  },
  heroFoot: {
    fontSize: ms(11.5),
    fontWeight: '600',
    color: 'rgba(255,255,255,0.86)',
  },

  syncError: {
    fontSize: ms(12.5),
    color: semantic.danger,
    paddingHorizontal: hs(2),
  },

  card: {
    backgroundColor: neutral.card,
    borderRadius: ms(20),
    paddingHorizontal: hs(16),
    paddingVertical: vs(16),
    shadowColor: SHADOW_COLOR,
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.06,
    shadowRadius: 10,
    elevation: 2,
  },
  cardHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(10),
    marginBottom: vs(14),
  },
  cardBadge: {
    width: ms(36),
    height: ms(36),
    borderRadius: ms(18),
    backgroundColor: parentRamp.base,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cardHeadRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: vs(12),
  },
  cardTitle: {
    fontSize: ms(18),
    fontWeight: '700',
    color: neutral.ink,
  },
  sectionTitle: {
    fontSize: ms(17),
    fontWeight: '700',
    color: neutral.ink,
  },
  viewAll: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(2),
    paddingVertical: vs(2),
    paddingLeft: hs(8),
  },
  viewAllText: {
    fontSize: ms(13.5),
    fontWeight: '700',
    color: parentRamp.base,
  },
  viewAllChevronOpen: {
    transform: [{ rotate: '90deg' }],
  },

  earnRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(12),
    paddingVertical: vs(7),
  },
  earnIcon: {
    width: ms(30),
    height: ms(30),
    borderRadius: ms(15),
    alignItems: 'center',
    justifyContent: 'center',
  },
  earnLabel: {
    fontSize: ms(15),
    fontWeight: '600',
    color: neutral.ink,
  },
  earnRate: {
    flex: 1,
    fontSize: ms(14.5),
    fontWeight: '400',
    color: neutral.ink,
  },
  divider: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: '#E6E9F2',
    marginTop: vs(12),
  },
  referRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(10),
    marginTop: vs(12),
    padding: hs(12),
    borderRadius: 12,
    backgroundColor: neutral.surface,
  },
  referIcon: {
    width: ms(34),
    height: ms(34),
    borderRadius: ms(10),
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: parentRamp.tint,
  },
  referBody: { flex: 1 },
  referTitle: { fontSize: ms(14), fontWeight: '700', color: neutral.ink },
  referHint: { fontSize: ms(11), color: neutral.inkMuted, marginTop: vs(1) },
  noteRow: {
    flexDirection: 'row',
    gap: hs(9),
    paddingTop: vs(12),
    alignItems: 'flex-start',
  },
  noteText: {
    flex: 1,
    fontSize: ms(12.5),
    lineHeight: ms(18),
    color: neutral.inkMuted,
  },

  tiles: {
    flexDirection: 'row',
    gap: hs(10),
  },
  tile: {
    flex: 1,
    borderRadius: ms(15),
    paddingHorizontal: hs(11),
    paddingVertical: vs(12),
    gap: vs(6),
    overflow: 'hidden',
  },
  tileIcon: {
    width: ms(28),
    height: ms(28),
    borderRadius: ms(14),
    alignItems: 'center',
    justifyContent: 'center',
  },
  tileLabel: {
    fontSize: ms(12.5),
    fontWeight: '500',
    color: neutral.inkMuted,
  },
  tileValue: {
    fontSize: ms(19),
    fontWeight: '700',
    color: neutral.ink,
  },

  empty: {
    marginTop: vs(12),
    borderRadius: ms(18),
    backgroundColor: semanticTint.neutral,
    alignItems: 'center',
    paddingVertical: vs(20),
    paddingHorizontal: hs(16),
  },
  emptyTitle: {
    fontSize: ms(15.5),
    fontWeight: '700',
    color: neutral.ink,
    marginTop: vs(6),
  },
  emptyText: {
    fontSize: ms(12.5),
    color: neutral.inkMuted,
    marginTop: vs(4),
    textAlign: 'center',
  },

  ledger: {
    marginTop: vs(12),
    gap: vs(2),
  },
  ledgerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: hs(12),
    paddingVertical: vs(10),
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: '#EDEFF6',
  },
  ledgerText: {
    flex: 1,
    gap: vs(2),
  },
  ledgerTitle: {
    fontSize: ms(14),
    fontWeight: '500',
    color: neutral.ink,
  },
  ledgerDate: {
    fontSize: ms(11.5),
    color: neutral.inkMuted,
  },
  ledgerValue: {
    fontSize: ms(14),
    fontWeight: '700',
  },
});
