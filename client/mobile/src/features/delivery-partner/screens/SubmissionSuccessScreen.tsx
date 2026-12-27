import React, { useCallback, useEffect, useState } from 'react';
import { RefreshControl, StyleSheet, TouchableOpacity, View } from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import AppText from '@/components/AppText';
import { DPPage, DPButton, DPSectionCard, DPStatusPill, DPEmptyState } from '@/components/shared/dp';
import { DELIVERY, DP_TYPE } from '@/theme/deliveryTokens';
import { type CockpitPalette } from '@/delivery/theme/tokens';
import { useDpStyles } from '@/delivery/theme/useDpStyles';
import { gateway, type DeliveryPartnerRider } from '@/services/api/GatewayClient';
import { useAuthStore } from '@/state/authStore';
import { useDeliveryPartnerStore } from '@/state/deliveryPartnerStore';
import { hs, vs } from '@/utils/responsive';
import type { DeliveryPartnerStackParamList } from '../navigation';
import { enterCockpitAfterAuth } from '@/delivery/face/faceGate';

type Props = NativeStackScreenProps<DeliveryPartnerStackParamList, 'SubmissionSuccess'>;

/** The chip word for each status: one line, no codes. */
const CHIP: Record<string, { label: string; tone: string }> = {
  APPLIED: { label: 'Under review', tone: 'PENDING_REVIEW' },
  PENDING_REVIEW: { label: 'Under review', tone: 'PENDING_REVIEW' },
  CHANGES_REQUESTED: { label: 'Changes needed', tone: 'CHANGES_REQUESTED' },
  VERIFIED: { label: 'Verified', tone: 'VERIFIED' },
  ACTIVE: { label: 'Active', tone: 'ACTIVE' },
  SUSPENDED: { label: 'Suspended', tone: 'SUSPENDED' },
  BLACKLISTED: { label: 'Blocked', tone: 'BLACKLISTED' },
  REJECTED: { label: 'Not approved', tone: 'REJECTED' },
};

const COPY: Record<string, string> = {
  APPLIED: "We'll review your documents and contact you soon.",
  PENDING_REVIEW: "We'll review your documents and contact you soon.",
  CHANGES_REQUESTED: 'Update the flagged items and resubmit.',
  VERIFIED: 'Your documents are approved. An admin activates your account next.',
  ACTIVE: 'You can go online now.',
  SUSPENDED: 'Your account is suspended. Contact support for a review.',
  BLACKLISTED: 'Your account is blocked. Contact support.',
  REJECTED: 'Update your details and resubmit.',
};

/** The slots an admin flagged, with their note. */
function flaggedDocs(rider: DeliveryPartnerRider) {
  return (rider.documents ?? []).filter(
    (doc) => doc.status === 'REUPLOAD_REQUESTED' || doc.status === 'REJECTED',
  );
}

export function SubmissionSuccessScreen({ navigation }: Props) {
  const styles = useDpStyles(makeStyles);
  const rider = useDeliveryPartnerStore((s) => s.rider);
  const setRider = useDeliveryPartnerStore((s) => s.setRider);
  const reset = useDeliveryPartnerStore((s) => s.reset);
  const logout = useAuthStore((s) => s.logout);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const next = await gateway.getDeliveryPartnerMe();
      setRider(next);
      // A newly ACTIVE rider enrolls/verifies at the gate before the cockpit opens.
      if (next.status === 'ACTIVE') await enterCockpitAfterAuth(navigation);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not refresh your application.');
    } finally {
      setLoading(false);
    }
  }, [navigation, setRider]);

  useEffect(() => {
    if (!rider) void refresh();
  }, [rider, refresh]);

  const onLogout = useCallback(async () => {
    await logout();
    reset();
    navigation.replace('PhoneEntry');
  }, [logout, navigation, reset]);

  const chip = rider ? CHIP[rider.status] : null;
  const flagged = rider ? flaggedDocs(rider) : [];
  const returned = rider?.status === 'CHANGES_REQUESTED' || rider?.status === 'REJECTED';

  return (
    <DPPage
      contentStyle={styles.body}
      refreshControl={<RefreshControl refreshing={loading} onRefresh={() => void refresh()} />}
    >
      <View style={styles.header}>
        <AppText style={styles.title}>Application received</AppText>
      </View>

      {error ? <AppText style={styles.error}>{error}</AppText> : null}

      {rider ? (
        <DPSectionCard style={styles.card}>
          <View style={styles.row}>
            <View style={styles.flex}>
              <AppText style={styles.name}>{rider.fullName || 'Applicant'}</AppText>
              <AppText style={styles.meta}>
                {rider.city} · {rider.stateCode}
              </AppText>
            </View>
            {chip ? <DPStatusPill status={chip.tone} label={chip.label} /> : null}
          </View>
          <AppText style={styles.copy}>{COPY[rider.status] ?? 'Status updated.'}</AppText>
          {rider.rejectionReason ? (
            <AppText style={styles.reason}>{rider.rejectionReason}</AppText>
          ) : null}
          {flagged.length > 0 ? (
            <View style={styles.flagged}>
              {flagged.map((doc) => (
                <View key={doc.docId} style={styles.flaggedRow}>
                  <AppText style={styles.flaggedLabel}>
                    {doc.docType.replace(/_/g, ' ').toLowerCase()}
                  </AppText>
                  {doc.rejectionReason ? (
                    <AppText style={styles.flaggedNote}>{doc.rejectionReason}</AppText>
                  ) : null}
                </View>
              ))}
            </View>
          ) : null}
        </DPSectionCard>
      ) : !loading ? (
        <DPEmptyState
          compact
          tone="neutral"
          title="No application yet"
          description="Start an application to join the Faazio rider network."
        />
      ) : null}

      {rider?.status === 'ACTIVE' ? (
        <DPButton label="Open home" onPress={() => void enterCockpitAfterAuth(navigation)} />
      ) : returned ? (
        <DPButton label="Fix & resubmit" onPress={() => navigation.replace('Register')} />
      ) : rider ? (
        <DPButton
          label="Refresh status"
          variant="outline"
          onPress={() => void refresh()}
          loading={loading}
        />
      ) : (
        <DPButton label="Start application" onPress={() => navigation.replace('Register')} />
      )}

      <TouchableOpacity
        onPress={() => void onLogout()}
        style={styles.linkWrap}
        accessibilityRole="button"
      >
        <AppText style={styles.link}>Sign out</AppText>
      </TouchableOpacity>
    </DPPage>
  );
}

const makeStyles = (C: CockpitPalette) =>
  StyleSheet.create({
    body: { paddingTop: vs(8) },
    header: { alignItems: 'flex-start', marginBottom: vs(16) },
    title: { ...DP_TYPE.title, color: C.ink },
    card: { marginBottom: vs(14) },
    row: { flexDirection: 'row', alignItems: 'flex-start', gap: hs(10) },
    flex: { flex: 1 },
    name: { ...DP_TYPE.title, color: C.ink },
    meta: { ...DP_TYPE.caption, color: C.inkMuted, marginTop: vs(3) },
    copy: { ...DP_TYPE.body, color: C.ink, marginTop: vs(12) },
    reason: { ...DP_TYPE.caption, color: C.warning, marginTop: vs(8) },
    flagged: { marginTop: vs(12), gap: vs(8) },
    flaggedRow: {
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: C.hairline,
      paddingTop: vs(8),
    },
    flaggedLabel: { ...DP_TYPE.label, color: C.ink, fontWeight: '600', textTransform: 'capitalize' },
    flaggedNote: { ...DP_TYPE.caption, color: C.warning, marginTop: vs(3) },
    error: { ...DP_TYPE.caption, color: C.danger, marginBottom: vs(10) },
    linkWrap: {
      minHeight: DELIVERY.touch.min,
      alignItems: 'center',
      justifyContent: 'center',
      marginTop: vs(12),
    },
    link: { ...DP_TYPE.label, color: C.inkMuted, fontWeight: '500' },
  });
