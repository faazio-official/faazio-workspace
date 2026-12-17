import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft, Share2, ShieldCheck, Upload } from 'lucide-react-native';
import { launchImageLibrary } from 'react-native-image-picker';
import AppText from '@/components/AppText';
import { gateway } from '@/services/api/GatewayClient';
import { useDeliveryPartnerStore } from '@/state/deliveryPartnerStore';
import type { DeliveryPartnerStackParamList } from '@/features/delivery-partner/navigation';
import { COCKPIT, CT_RADIUS, CT_SHADOW, CT_TYPE } from '../theme/tokens';
import { initials } from '../stage';
import { ms, vs } from '@/utils/responsive';

type Props = NativeStackScreenProps<DeliveryPartnerStackParamList, 'PaymentQr'>;

/**
 * Collect-at-door QR. The image URL comes from the gateway (`GET /app-config/delivery-upi-qr`), so
 * swapping the payout UPI handle is a server change with no app release. The rider's name and id
 * ride alongside it so a customer can confirm who they are paying.
 */
export function PaymentQrScreen({ navigation }: Props) {
  const insets = useSafeAreaInsets();
  const rider = useDeliveryPartnerStore((s) => s.rider);
  const setRider = useDeliveryPartnerStore((s) => s.setRider);
  const [qrUrl, setQrUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);

  // Rider's own QR wins once set; the hub QR is the fallback shown before the first upload.
  const ownQr = rider?.upiQrUrl ?? null;
  const shownQr = ownQr ?? qrUrl;

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const config = await gateway.getDeliveryUpipQr();
      setQrUrl(config.qrUrl);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load your payment QR.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const onUploadQr = useCallback(() => {
    if (uploading || !rider) return;
    void launchImageLibrary({ mediaType: 'photo', selectionLimit: 1 }).then(async (res) => {
      const asset = res.assets?.[0];
      if (res.didCancel || !asset?.uri) return;
      setUploading(true);
      setError(null);
      try {
        const uploaded = await gateway.uploadShopPhoto(asset.uri);
        await gateway.confirmMedia(uploaded.assetId, 'QR', rider.riderId);
        const url = await gateway.resolvePublicMediaUrl(uploaded.assetId);
        if (!url) throw new Error('Could not resolve the uploaded QR image.');
        const updated = await gateway.updateDeliveryUPIQR(url, uploaded.assetId);
        setRider(updated);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not upload your QR image.');
      } finally {
        setUploading(false);
      }
    });
  }, [rider, setRider, uploading]);

  return (
    <View style={[styles.root, { paddingTop: insets.top + vs(8) }]}>
      <View style={styles.header}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Go back"
          style={styles.iconButton}
          onPress={() => navigation.goBack()}
        >
          <ArrowLeft size={ms(20)} color={COCKPIT.ink} />
        </Pressable>
        <AppText style={styles.headerTitle}>Payment QR</AppText>
        <View style={styles.iconButtonGhost} />
      </View>

      <ScrollView contentContainerStyle={[styles.body, { paddingBottom: insets.bottom + vs(28) }]}>
        <View style={styles.card}>
          <View style={styles.avatar}>
            <AppText style={styles.avatarText}>{initials(rider?.fullName ?? 'Rider')}</AppText>
          </View>
          <AppText style={styles.name}>{rider?.fullName ?? 'Delivery partner'}</AppText>
          {rider?.phone ? <AppText style={styles.phone}>{rider.phone}</AppText> : null}

          <View style={styles.qrFrame}>
            {loading && !ownQr ? (
              <ActivityIndicator color={COCKPIT.brand} />
            ) : shownQr ? (
              <Image source={{ uri: shownQr }} style={styles.qr} resizeMode="contain" />
            ) : (
              <View style={styles.qrFallback}>
                <AppText style={styles.fallbackText}>QR unavailable</AppText>
                <Pressable style={styles.retry} onPress={() => void load()}>
                  <AppText style={styles.retryText}>Retry</AppText>
                </Pressable>
              </View>
            )}
          </View>

          <View style={styles.note}>
            <ShieldCheck size={ms(16)} color={COCKPIT.success} />
            <AppText style={styles.noteText}>
              {ownQr
                ? 'Scan with any UPI app. The amount is entered by the customer.'
                : 'Hub collection QR. Upload your own UPI QR to collect directly.'}
            </AppText>
          </View>

          {shownQr ? (
            <Pressable
              accessibilityRole="button"
              style={styles.share}
              onPress={() => void Linking.openURL(shownQr).catch(() => undefined)}
            >
              <Share2 size={ms(17)} color={COCKPIT.onBrand} />
              <AppText style={styles.shareText}>Open QR image</AppText>
            </Pressable>
          ) : null}

          <Pressable
            accessibilityRole="button"
            style={styles.upload}
            disabled={uploading}
            onPress={onUploadQr}
          >
            {uploading ? (
              <ActivityIndicator color={COCKPIT.brand} />
            ) : (
              <>
                <Upload size={ms(16)} color={COCKPIT.brand} />
                <AppText style={styles.uploadText}>
                  {ownQr ? 'Replace my QR' : 'Upload my QR'}
                </AppText>
              </>
            )}
          </Pressable>

          {error ? <AppText style={styles.error}>{error}</AppText> : null}
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: COCKPIT.canvas },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: ms(16),
    paddingBottom: vs(10),
  },
  headerTitle: { ...CT_TYPE.title, color: COCKPIT.ink },
  iconButton: {
    width: ms(44),
    height: ms(44),
    borderRadius: CT_RADIUS.pill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: COCKPIT.card,
    borderWidth: 1,
    borderColor: COCKPIT.border,
  },
  iconButtonGhost: { width: ms(44), height: ms(44) },
  body: { padding: ms(16) },
  card: {
    alignItems: 'center',
    gap: vs(10),
    padding: ms(20),
    borderRadius: CT_RADIUS.lg,
    backgroundColor: COCKPIT.card,
    borderWidth: 1,
    borderColor: COCKPIT.border,
    ...CT_SHADOW.card,
  },
  avatar: {
    width: ms(56),
    height: ms(56),
    borderRadius: CT_RADIUS.pill,
    backgroundColor: COCKPIT.brandSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: { ...CT_TYPE.title, color: COCKPIT.brand },
  name: { ...CT_TYPE.title, color: COCKPIT.ink },
  phone: { ...CT_TYPE.body, color: COCKPIT.inkMuted },
  qrFrame: {
    width: ms(232),
    height: ms(232),
    borderRadius: CT_RADIUS.md,
    borderWidth: 1,
    borderColor: COCKPIT.border,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#FFFFFF',
    marginVertical: vs(6),
  },
  qr: { width: '88%', height: '88%' },
  qrFallback: { alignItems: 'center', gap: vs(8) },
  fallbackText: { ...CT_TYPE.body, color: COCKPIT.inkMuted },
  retry: {
    paddingHorizontal: ms(14),
    paddingVertical: vs(8),
    borderRadius: CT_RADIUS.sm,
    backgroundColor: COCKPIT.brandSoft,
  },
  retryText: { ...CT_TYPE.label, color: COCKPIT.brand },
  note: { flexDirection: 'row', alignItems: 'center', gap: ms(8), paddingHorizontal: ms(4) },
  noteText: { ...CT_TYPE.caption, color: COCKPIT.inkMuted, flex: 1 },
  share: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: ms(8),
    height: vs(48),
    alignSelf: 'stretch',
    borderRadius: CT_RADIUS.sm,
    backgroundColor: COCKPIT.brand,
    marginTop: vs(4),
  },
  shareText: { ...CT_TYPE.strong, color: COCKPIT.onBrand },
  upload: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: ms(8),
    height: vs(44),
    alignSelf: 'stretch',
    borderRadius: CT_RADIUS.sm,
    borderWidth: 1,
    borderColor: COCKPIT.border,
    backgroundColor: COCKPIT.brandSoft,
  },
  uploadText: { ...CT_TYPE.label, color: COCKPIT.brand },
  error: { ...CT_TYPE.caption, color: COCKPIT.danger, textAlign: 'center' },
});
