import React from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { DirectCallButton } from '@/components/shared/DirectCallButton';
import type { ContactView } from '@/services/api/GatewayClient';
import { useCockpitColors } from '@/delivery/theme/themeStore';
import { vs } from '@/utils/responsive';

interface Props {
  /** Drop customer's phone; the gateway projects it only on an accepted, active DROP stop. */
  customerPhone?: string;
  customerContact?: ContactView;
  peerLabel?: string;
  style?: StyleProp<ViewStyle>;
}

/** Direct tap-to-call to a stop's contact using the assigned rider's active-leg number. */
export function CallCustomerButton({
  customerPhone,
  customerContact,
  peerLabel = 'Customer',
  style,
}: Props) {
  const C = useCockpitColors();
  if (!customerContact && !customerPhone) return null;

  return (
    <View style={[styles.wrap, style]}>
      <DirectCallButton
        contact={customerContact}
        phone={customerPhone}
        peerLabel={peerLabel}
        accentColor={C.brand}
        onAccentColor={C.onBrand}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: vs(4) },
});
