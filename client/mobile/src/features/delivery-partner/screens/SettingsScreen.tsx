import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Linking, Platform, RefreshControl, ScrollView, StyleSheet, Switch, View } from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import AppText from '@/components/AppText';
import { APP_VERSION } from '@/lib/config';
import { gateway } from '@/services/api/GatewayClient';
import { useDeliveryPartnerStore } from '@/state/deliveryPartnerStore';
import { confirmDeliveryLogout } from '../deliveryLogout';
import { useDeliverySettingsStore } from '@/state/deliverySettingsStore';
import { hs, vs } from '@/utils/responsive';
import type { DeliveryPartnerStackParamList } from '../navigation';
import { DeliveryHeader } from '../components/DeliveryHeader';
import { RiderLanguagePicker } from '../components/RiderLanguagePicker';
import { useCockpitColors, useCockpitTheme } from '@/delivery/theme/themeStore';
import { CockpitButton, Hairline, PRIMITIVE_LAYOUT, SectionLabel, Tappable } from '@/delivery/theme/primitives';
import { CT_GRID, CT_KEYLINE, CT_TYPE, type CockpitPalette } from '@/delivery/theme/tokens';

type Props = NativeStackScreenProps<DeliveryPartnerStackParamList, 'Settings'>;

function Row({
  label,
  value,
  onPress,
}: {
  label: string;
  value?: string;
  onPress?: () => void;
}) {
  const C = useCockpitColors();
  const styles = useMemo(() => makeStyles(C), [C]);
  const body = (
    <View style={styles.rowInner}>
      <AppText style={[styles.rowLabel, { color: C.ink }]}>{label}</AppText>
      {value ? (
        <AppText style={[styles.rowValue, { color: C.inkMuted }]} numberOfLines={1}>
          {value}
        </AppText>
      ) : null}
    </View>
  );
  if (onPress) {
    return (
      <Tappable onPress={onPress} accessibilityLabel={label}>
        {body}
      </Tappable>
    );
  }
  return <View style={styles.rowStatic}>{body}</View>;
}

function ToggleRow({
  label,
  description,
  value,
  onValueChange,
}: {
  label: string;
  description: string;
  value: boolean;
  onValueChange: (next: boolean) => void;
}) {
  const C = useCockpitColors();
  const styles = useMemo(() => makeStyles(C), [C]);
  return (
    <View style={styles.toggleRow}>
      <View style={styles.toggleText}>
        <AppText style={[styles.rowLabel, { color: C.ink }]}>{label}</AppText>
        <AppText style={[styles.toggleDesc, { color: C.inkMuted }]}>{description}</AppText>
      </View>
      <Switch
        value={value}
        onValueChange={onValueChange}
        accessibilityLabel={label}
        trackColor={{ false: C.hairline, true: C.brand }}
        thumbColor={C.card}
      />
    </View>
  );
}

export function SettingsScreen({ navigation }: Props) {
  const C = useCockpitColors();
  const insets = useSafeAreaInsets();
  const styles = useMemo(() => makeStyles(C), [C]);
  const rider = useDeliveryPartnerStore((s) => s.rider);
  const setRider = useDeliveryPartnerStore((s) => s.setRider);
  const vibrateOnOffer = useDeliverySettingsStore((s) => s.vibrateOnOffer);
  const soundOnOffer = useDeliverySettingsStore((s) => s.soundOnOffer);
  const hydrateSettings = useDeliverySettingsStore((s) => s.hydrate);
  const setVibrateOnOffer = useDeliverySettingsStore((s) => s.setVibrateOnOffer);
  const setSoundOnOffer = useDeliverySettingsStore((s) => s.setSoundOnOffer);
  const darkTheme = useCockpitTheme((s) => s.dark);
  const setDarkTheme = useCockpitTheme((s) => s.setDark);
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

  const onLogout = useCallback(() => {
    confirmDeliveryLogout();
  }, []);

  return (
    <View style={[styles.page, { backgroundColor: C.canvas, paddingTop: insets.top }]}>
      <DeliveryHeader />
      <ScrollView
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={loading} onRefresh={() => void refresh()} />}
      >
        <Tappable onPress={() => navigation.goBack()} accessibilityLabel="Back" style={styles.back}>
          <AppText style={[styles.backLabel, { color: C.inkMuted }]}>← Back</AppText>
        </Tappable>
        <AppText style={[styles.title, { color: C.ink }]}>App settings</AppText>

        <View style={styles.section}>
          <SectionLabel>Appearance</SectionLabel>
          <ToggleRow
            label="Dark theme"
            description="Use the dark palette across every delivery screen and the map."
            value={darkTheme}
            onValueChange={(next) => setDarkTheme(next)}
          />
        </View>

        <View style={styles.section}>
          <SectionLabel>App language</SectionLabel>
          <RiderLanguagePicker />
        </View>

        <View style={styles.section}>
          <SectionLabel>Account</SectionLabel>
          <Row label="Name" value={rider?.fullName || '—'} />
          <Hairline inset={CT_KEYLINE} />
          <Row label="Phone" value={rider?.phone || '—'} />
          <Hairline inset={CT_KEYLINE} />
          <Row
            label="Vehicle"
            value={rider ? rider.vehicleType.replace(/_/g, ' ').toLowerCase() : '—'}
          />
          <Hairline inset={CT_KEYLINE} />
          <Row label="Bank account" value="Reviewed by Faazio admin" />
        </View>

        <View style={styles.section}>
          <SectionLabel>Notifications</SectionLabel>
          <ToggleRow
            label="Vibrate on new offer"
            description="Haptic alert when a delivery offer arrives while the app is open."
            value={vibrateOnOffer}
            onValueChange={(next) => void setVibrateOnOffer(next)}
          />
          <Hairline inset={CT_KEYLINE} />
          <ToggleRow
            label="Sound on new offer"
            description="Play the offer chime when a delivery offer arrives while the app is open."
            value={soundOnOffer}
            onValueChange={(next) => void setSoundOnOffer(next)}
          />
          <Hairline inset={CT_KEYLINE} />
          <Row
            label="System notification settings"
            value="Open Android settings"
            onPress={openSystemSettings}
          />
        </View>

        <View style={styles.section}>
          <SectionLabel>About</SectionLabel>
          <Row label="App" value="Faazio Delivery Partner" />
          <Hairline inset={CT_KEYLINE} />
          <Row label="Version" value={APP_VERSION} />
          <Hairline inset={CT_KEYLINE} />
          <Row label="Platform" value={Platform.OS} />
        </View>

        <CockpitButton
          label="Sign out"
          variant="soft"
          onPress={() => void onLogout()}
          style={styles.signOut}
        />
      </ScrollView>
    </View>
  );
}

const makeStyles = (C: CockpitPalette) =>
  StyleSheet.create({
    page: { flex: 1 },
    content: {
      paddingHorizontal: PRIMITIVE_LAYOUT.keyline,
      paddingBottom: CT_GRID[32],
    },
    back: { alignSelf: 'flex-start', paddingRight: hs(12) },
    backLabel: { ...CT_TYPE.caption },
    title: { ...CT_TYPE.title, marginBottom: CT_GRID[24] },
    section: { marginBottom: CT_GRID[24] },
    rowStatic: { minHeight: PRIMITIVE_LAYOUT.touch, justifyContent: 'center' },
    rowInner: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: CT_GRID[12],
      minHeight: PRIMITIVE_LAYOUT.touch,
    },
    rowLabel: { ...CT_TYPE.body },
    rowValue: { ...CT_TYPE.caption, flexShrink: 1, textAlign: 'right' },
    toggleRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: CT_GRID[12],
      minHeight: PRIMITIVE_LAYOUT.touch,
      paddingVertical: vs(8),
    },
    toggleText: { flex: 1, gap: CT_GRID[4] },
    toggleDesc: { ...CT_TYPE.caption },
    signOut: { marginTop: CT_GRID[8], borderColor: C.hairline, backgroundColor: C.dangerSoft },
  });
