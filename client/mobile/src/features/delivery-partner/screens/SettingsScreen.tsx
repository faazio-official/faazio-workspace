import React, { useCallback, useEffect, useState } from 'react';
import { Linking, Platform, RefreshControl, StyleSheet } from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import {
  DPPage,
  DPPageHeader,
  DPBackLink,
  DPSectionCard,
  DPToggle,
  DPListRow,
  DPKeyValueRow,
  DPButton,
} from '@/components/shared/dp';
import { APP_VERSION } from '@/lib/config';
import { gateway } from '@/services/api/GatewayClient';
import { useAuthStore } from '@/state/authStore';
import { useDeliveryPartnerStore } from '@/state/deliveryPartnerStore';
import { useDeliverySettingsStore } from '@/state/deliverySettingsStore';
import { vs } from '@/utils/responsive';
import type { DeliveryPartnerStackParamList } from '../navigation';
import { DeliveryHeader } from '../components/DeliveryHeader';
import { RiderLanguagePicker } from '../components/RiderLanguagePicker';
import { shutdownCalling } from '../calling/callController';

type Props = NativeStackScreenProps<DeliveryPartnerStackParamList, 'Settings'>;

export function SettingsScreen({ navigation }: Props) {
  const rider = useDeliveryPartnerStore((s) => s.rider);
  const setRider = useDeliveryPartnerStore((s) => s.setRider);
  const reset = useDeliveryPartnerStore((s) => s.reset);
  const logout = useAuthStore((s) => s.logout);
  const vibrateOnOffer = useDeliverySettingsStore((s) => s.vibrateOnOffer);
  const soundOnOffer = useDeliverySettingsStore((s) => s.soundOnOffer);
  const hydrateSettings = useDeliverySettingsStore((s) => s.hydrate);
  const setVibrateOnOffer = useDeliverySettingsStore((s) => s.setVibrateOnOffer);
  const setSoundOnOffer = useDeliverySettingsStore((s) => s.setSoundOnOffer);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    void hydrateSettings();
  }, [hydrateSettings]);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      setRider(await gateway.getDeliveryPartnerMe());
    } catch {
      // Non-fatal; the previously loaded profile stays on screen.
    } finally {
      setLoading(false);
    }
  }, [setRider]);

  const openSystemSettings = useCallback(() => {
    void Linking.openSettings().catch(() => undefined);
  }, []);

  const onLogout = useCallback(async () => {
    await shutdownCalling();
    await logout();
    reset();
    navigation.replace('PhoneEntry');
  }, [logout, navigation, reset]);

  return (
    <DPPage
      header={<DeliveryHeader />}
      refreshControl={<RefreshControl refreshing={loading} onRefresh={() => void refresh()} />}
    >
      <DPBackLink onPress={() => navigation.goBack()} />
      <DPPageHeader title="Preferences" />

      <RiderLanguagePicker />

      <DPSectionCard style={styles.card} title="Account">
        <DPKeyValueRow label="Name" value={rider?.fullName || '—'} />
        <DPKeyValueRow label="Phone" value={rider?.phone || '—'} />
        <DPKeyValueRow label="Vehicle" value={rider ? rider.vehicleType.replace(/_/g, ' ').toLowerCase() : '—'} />
        <DPKeyValueRow label="Bank account" value="Reviewed by Faazio admin" />
      </DPSectionCard>

      <DPSectionCard style={styles.card} title="Notifications">
        <DPToggle
          label="Vibrate on new offer"
          description="Haptic alert when a delivery offer arrives while the app is open."
          value={vibrateOnOffer}
          onValueChange={(next) => void setVibrateOnOffer(next)}
        />
        <DPToggle
          label="Sound on new offer"
          description="Play the offer chime when a delivery offer arrives while the app is open."
          value={soundOnOffer}
          onValueChange={(next) => void setSoundOnOffer(next)}
        />
        <DPListRow
          title="System notification settings"
          subtitle="Open Android settings to manage push permission"
          onPress={openSystemSettings}
        />
      </DPSectionCard>

      <DPSectionCard style={styles.card} title="About">
        <DPKeyValueRow label="App" value="Faazio Delivery Partner" />
        <DPKeyValueRow label="Version" value={APP_VERSION} />
        <DPKeyValueRow label="Platform" value={Platform.OS} />
      </DPSectionCard>

      <DPButton label="Sign out" variant="outline" onPress={() => void onLogout()} style={styles.signOut} />
    </DPPage>
  );
}

const styles = StyleSheet.create({
  card: { marginBottom: vs(12) },
  signOut: { marginTop: vs(8) },
});