import React, { useCallback, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  ScrollView,
  Share,
  StyleSheet,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useFocusEffect } from '@react-navigation/native';
import { Check, ChevronLeft, Copy, Gift, Users } from 'lucide-react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import AppText from '@/components/AppText';
import { hs, vs, ms } from '@/utils/responsive';
import { GUTTER } from '@/theme/spacing';
import { neutral, parentRamp, semantic, semanticTint } from '@/theme/brandTokens';
import { gateway } from '@/services/api/GatewayClient';
import type { MyReferralsView } from '@/services/api/GatewayClient';
import type { RootStackParamList } from '@/navigation/types';

type Props = NativeStackScreenProps<RootStackParamList, 'Referral'>;

/** Referrals: share the code, watch each friend move from "Signed up" to "50 Coins Earned". */
export function ReferralScreen({ navigation }: Props) {
  const insets = useSafeAreaInsets();
  const [view, setView] = useState<MyReferralsView | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [friendCode, setFriendCode] = useState('');
  const [applying, setApplying] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      setView(await gateway.getMyReferrals());
    } catch {
      setLoadError('Could not load referrals. Pull down to retry.');
    } finally {
      setLoading(false);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const copyCode = () => {
    if (!view) return;
    setCopied(true);
    Share.share({
      message: `Join me on Faazio — use my code ${view.referralCode} and we both earn ${view.rewardCoins} coins after your first delivered order.`,
    }).catch(() => {
      // Share sheet cancellation or failure — nothing to surface.
    });
    setTimeout(() => setCopied(false), 1600);
  };

  const applyCode = () => {
    const code = friendCode.trim().toUpperCase();
    if (!code || applying) return;
    setApplying(true);
    gateway
      .applyReferral(code)
      .then(() => {
        setFriendCode('');
        Alert.alert('Code applied', "You're set — your friend earns 50 coins after your first delivered order.");
        void load();
      })
      .catch(() => {
        Alert.alert('Not applied', 'That code is not valid, or this account already used one.');
      })
      .finally(() => setApplying(false));
  };

  const pending = view?.items.filter((r) => r.status === 'PENDING').length ?? 0;
  const rewarded = view?.items.filter((r) => r.status === 'REWARDED').length ?? 0;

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
      >
        <View style={styles.header}>
          <TouchableOpacity
            onPress={() => navigation.goBack()}
            style={styles.backButton}
            activeOpacity={0.7}
            accessibilityRole="button"
            accessibilityLabel="Go back"
          >
            <ChevronLeft size={ms(26)} color={neutral.ink} strokeWidth={2.2} />
          </TouchableOpacity>
          <AppText style={styles.headerTitle}>Refer & Earn</AppText>
        </View>

        {loading ? (
          <ActivityIndicator style={styles.loader} color={parentRamp.base} />
        ) : loadError ? (
          <AppText style={styles.error}>{loadError}</AppText>
        ) : view ? (
          <>
            {/* Code hero */}
            <View style={styles.hero}>
              <View style={styles.heroArt} pointerEvents="none">
                <Gift size={ms(72)} color={parentRamp.base} strokeWidth={1.6} />
              </View>
              <AppText style={styles.heroLabel}>Your code</AppText>
              <TouchableOpacity
                style={styles.codeRow}
                onPress={copyCode}
                activeOpacity={0.7}
                accessibilityRole="button"
                accessibilityLabel={`Copy referral code ${view.referralCode}`}
              >
                <AppText style={styles.code}>{view.referralCode}</AppText>
                {copied ? (
                  <Check size={ms(18)} color={semantic.success} strokeWidth={2.6} />
                ) : (
                  <Copy size={ms(18)} color={neutral.inkSubtle} strokeWidth={2.2} />
                )}
              </TouchableOpacity>
              <View style={styles.rulePill}>
                <AppText style={styles.ruleText}>
                  Earn {view.rewardCoins} Faazio Coins after your friend's first delivered order
                </AppText>
              </View>
            </View>

            {/* Friends */}
            <View style={friendsKPIs.section}>
              <View style={friendsKPIs.card}>
                <AppText style={friendsKPIs.value}>{view.items.length}</AppText>
                <AppText style={friendsKPIs.label}>Signed up</AppText>
              </View>
              <View style={friendsKPIs.card}>
                <AppText style={friendsKPIs.value}>{rewarded}</AppText>
                <AppText style={friendsKPIs.label}>Coins earned</AppText>
              </View>
              <View style={friendsKPIs.card}>
                <AppText style={friendsKPIs.value}>{pending}</AppText>
                <AppText style={friendsKPIs.label}>Waiting</AppText>
              </View>
            </View>

            {view.items.length === 0 ? (
              <View style={styles.empty}>
                <Users size={ms(28)} color={neutral.inkSubtle} strokeWidth={1.8} />
                <AppText style={styles.emptyText}>No friends referred yet</AppText>
              </View>
            ) : (
              view.items.map((r) => (
                <View key={r.referralId} style={styles.friendRow}>
                  <View style={styles.friendMeta}>
                    <AppText style={styles.friendName} numberOfLines={1}>
                      Friend · {r.refereeUserId.slice(-4).padStart(5, '•')}
                    </AppText>
                    <AppText style={styles.friendDate}>
                      {new Date(r.createdAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}
                    </AppText>
                  </View>
                  <View
                    style={[styles.statusPill, r.status === 'REWARDED' ? styles.statusRewarded : styles.statusPending]}
                  >
                    <AppText
                      style={[
                        styles.statusText,
                        r.status === 'REWARDED' ? styles.statusTextRewarded : styles.statusTextPending,
                      ]}
                    >
                      {r.status === 'REWARDED' ? `${view.rewardCoins} Coins Earned` : 'Signed up'}
                    </AppText>
                  </View>
                </View>
              ))
            )}

            {/* Apply a friend's code */}
            <View style={styles.applyCard}>
              <AppText style={styles.applyTitle}>Have a friend's code?</AppText>
              <View style={styles.applyRow}>
                <TextInput
                  style={styles.applyInput}
                  value={friendCode}
                  onChangeText={setFriendCode}
                  placeholder="Enter code"
                  placeholderTextColor={neutral.inkSubtle}
                  autoCapitalize="characters"
                  autoCorrect={false}
                />
                <TouchableOpacity
                  style={[styles.applyButton, (!friendCode.trim() || applying) && styles.applyButtonOff]}
                  onPress={applyCode}
                  disabled={!friendCode.trim() || applying}
                  accessibilityRole="button"
                >
                  {applying ? (
                    <ActivityIndicator color={parentRamp.onBase} size="small" />
                  ) : (
                    <AppText style={styles.applyButtonText}>Apply</AppText>
                  )}
                </TouchableOpacity>
              </View>
            </View>
          </>
        ) : null}
      </ScrollView>
    </View>
  );
}

const friendsKPIs = StyleSheet.create({
  section: { flexDirection: 'row', gap: hs(8), marginBottom: vs(14) },
  card: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: vs(12),
    borderRadius: 12,
    backgroundColor: neutral.card,
  },
  value: { fontSize: ms(20), fontWeight: '600', color: neutral.ink },
  label: { fontSize: ms(11), color: neutral.inkMuted, marginTop: vs(2) },
});

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: neutral.surface },
  scroll: { flex: 1 },
  scrollContent: { paddingHorizontal: GUTTER, gap: vs(14) },
  header: { flexDirection: 'row', alignItems: 'center', gap: hs(10), marginBottom: vs(4) },
  backButton: { padding: hs(4) },
  headerTitle: { fontSize: ms(22), fontWeight: '600', color: neutral.ink },
  loader: { marginTop: vs(48) },
  error: { fontSize: ms(13), color: semantic.danger, textAlign: 'center', marginTop: vs(40) },
  hero: {
    alignItems: 'center',
    backgroundColor: neutral.card,
    borderRadius: 16,
    padding: vs(22),
    paddingTop: vs(30),
  },
  heroArt: { position: 'absolute', top: vs(14), right: hs(18), opacity: 0.16 },
  heroLabel: { fontSize: ms(13), color: neutral.inkMuted },
  codeRow: { flexDirection: 'row', alignItems: 'center', gap: hs(8), marginTop: vs(6) },
  code: { fontSize: ms(30), fontWeight: '600', letterSpacing: 2, color: parentRamp.base },
  rulePill: {
    marginTop: vs(14),
    backgroundColor: semanticTint.success,
    borderRadius: 999,
    paddingHorizontal: hs(14),
    paddingVertical: vs(7),
  },
  ruleText: { fontSize: ms(12), color: semantic.success, fontWeight: '600', textAlign: 'center' },
  empty: { alignItems: 'center', gap: vs(8), paddingVertical: vs(22) },
  emptyText: { fontSize: ms(13), color: neutral.inkMuted },
  friendRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: neutral.card,
    borderRadius: 12,
    paddingHorizontal: hs(14),
    paddingVertical: vs(12),
  },
  friendMeta: { flex: 1, marginRight: hs(8) },
  friendName: { fontSize: ms(14), fontWeight: '600', color: neutral.ink },
  friendDate: { fontSize: ms(11), color: neutral.inkMuted, marginTop: vs(2) },
  statusPill: { borderRadius: 999, paddingHorizontal: hs(10), paddingVertical: vs(5) },
  statusPending: { backgroundColor: semanticTint.warning },
  statusRewarded: { backgroundColor: semanticTint.success },
  statusText: { fontSize: ms(11), fontWeight: '600' },
  statusTextPending: { color: semantic.warning },
  statusTextRewarded: { color: semantic.success },
  applyCard: { backgroundColor: neutral.card, borderRadius: 16, padding: hs(16) },
  applyTitle: { fontSize: ms(15), fontWeight: '600', color: neutral.ink, marginBottom: vs(10) },
  applyRow: { flexDirection: 'row', gap: hs(8) },
  applyInput: {
    flex: 1,
    height: ms(44),
    borderRadius: 10,
    borderWidth: 1,
    borderColor: neutral.border,
    paddingHorizontal: hs(12),
    color: neutral.ink,
    fontSize: ms(14),
    letterSpacing: 1,
  },
  applyButton: {
    paddingHorizontal: hs(18),
    borderRadius: 10,
    backgroundColor: parentRamp.base,
    alignItems: 'center',
    justifyContent: 'center',
  },
  applyButtonOff: { opacity: 0.5 },
  applyButtonText: { color: parentRamp.onBase, fontWeight: '600', fontSize: ms(14) },
});
