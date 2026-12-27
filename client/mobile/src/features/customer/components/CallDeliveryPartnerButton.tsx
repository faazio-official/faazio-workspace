import React from 'react';
import { StyleSheet, View } from 'react-native';
import { DirectCallButton } from '@/components/shared/DirectCallButton';
import type { ContactView } from '@/services/api/GatewayClient';
import { useThemeMode } from '@/hooks/useThemeMode';
import { vs } from '@/utils/responsive';

interface Props {
  /** Assigned rider's phone; the gateway projects it only while the order is out for delivery. */
  riderPhone?: string;
  riderContact?: ContactView;
  riderName?: string;
}

/** Direct tap-to-call to the assigned delivery rider (no masked/VOIP session). */
export function CallDeliveryPartnerButton({ riderPhone, riderContact, riderName }: Props) {
  const { palette } = useThemeMode();
  if (!riderContact && !riderPhone) return null;

  return (
    <View style={styles.wrap}>
      <DirectCallButton
        contact={riderContact}
        phone={riderPhone}
        peerLabel="delivery partner"
        name={riderName}
        accentColor={palette.accent}
        onAccentColor={palette.onAccent}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: vs(6) },
});
