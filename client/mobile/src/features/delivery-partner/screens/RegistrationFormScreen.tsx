import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Image, Pressable, StyleSheet, View } from 'react-native';
import { Camera, Check, Minus, Plus } from 'lucide-react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import AppText from '@/components/AppText';
import {
  DPPage,
  DPPageHeader,
  DPButton,
  DPField,
  DPSectionCard,
  DPFilterChip,
  DPStatusPill,
} from '@/components/shared/dp';
import { DELIVERY, DP_TYPE } from '@/theme/deliveryTokens';
import DocumentCapture from '@/components/shared/DocumentCapture';
import {
  GatewayHttpError,
  gateway,
  type DeliveryApplicationInput,
  type DeliveryDocType,
  type DeliveryPartnerDetail,
  type DeliveryVehicleType,
} from '@/services/api/GatewayClient';
import { useAuthStore } from '@/state/authStore';
import { useDeliveryPartnerStore } from '@/state/deliveryPartnerStore';
import { hs, ms, vs } from '@/utils/responsive';
import type { DeliveryPartnerStackParamList } from '../navigation';
import { DELIVERY_VEHICLES as VEHICLES, capacityCapFor } from '../vehicles';
import { LiveZoneCard, type LiveLocation, type ResolvedZone } from '../components/LiveZoneCard';

type Props = NativeStackScreenProps<DeliveryPartnerStackParamList, 'Register'>;

/** One capture tile: the document slot and the short word printed on it. */
interface DocTile {
  id: DeliveryDocType;
  side: string;
}

/** One row of the document grid: the card and its front / back captures. */
interface DocGroup {
  label: string;
  /** Motorized vehicles only (a bicycle application has no licence, RC or insurance to show). */
  motorized: boolean;
  tiles: DocTile[];
}

/** The capture grid in the order an admin reviews it: identity first, vehicle last. */
const DOC_GROUPS: DocGroup[] = [
  {
    label: 'Aadhaar',
    motorized: false,
    tiles: [
      { id: 'AADHAAR', side: 'Front' },
      { id: 'AADHAAR_BACK', side: 'Back' },
    ],
  },
  {
    label: 'PAN',
    motorized: false,
    tiles: [
      { id: 'PAN', side: 'Front' },
      { id: 'PAN_BACK', side: 'Back' },
    ],
  },
  {
    label: 'Driving licence',
    motorized: true,
    tiles: [
      { id: 'DL_FRONT', side: 'Front' },
      { id: 'DL_BACK', side: 'Back' },
    ],
  },
  {
    label: 'RC',
    motorized: true,
    tiles: [
      { id: 'RC_FRONT', side: 'Front' },
      { id: 'RC_BACK', side: 'Back' },
    ],
  },
  {
    label: 'Insurance',
    motorized: true,
    tiles: [
      { id: 'INSURANCE_FRONT', side: 'Front' },
      { id: 'INSURANCE_BACK', side: 'Back' },
    ],
  },
];

const SELFIE_TILE: DocTile = { id: 'SELFIE', side: 'Selfie' };

/** One captured document: the private key the gateway stores plus what the tile shows. */
interface CapturedDoc {
  key: string;
  assetId?: string;
  /** Local capture or short-lived preview URL for the tile thumbnail. */
  thumb?: string;
  /** What the server last said about this slot (a returned application prefills it). */
  status: 'PENDING' | 'VERIFIED' | 'REJECTED' | 'REUPLOAD_REQUESTED';
  /** The admin's note on a slot it sent back. */
  note?: string;
  /** True once this session captured it, so a flagged tile is only cleared by a fresh photo. */
  retaken?: boolean;
}

/** The address before the first GPS fix fills it. */
const NO_LOCATION: LiveLocation = { address: '', city: '', pincode: '' };

export function RegistrationFormScreen({ navigation }: Props) {
  const user = useAuthStore((s) => s.user);
  const storedPhone = useDeliveryPartnerStore((s) => s.phone);
  const setRider = useDeliveryPartnerStore((s) => s.setRider);
  const phone = storedPhone || (user?.phone ? user.phone.replace('+91', '') : '');

  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  /** The DB zone the live GPS fix resolved to (state + zone codes), never typed text. */
  const [zone, setZone] = useState<ResolvedZone | null>(null);
  const [location, setLocation] = useState<LiveLocation>(NO_LOCATION);
  const [emergencyContact, setEmergencyContact] = useState('');
  const [vehicleType, setVehicleType] = useState<DeliveryVehicleType>('TWO_WHEELER');
  const [capacity, setCapacity] = useState(3);
  const [dlNumber, setDlNumber] = useState('');
  const [rcNumber, setRcNumber] = useState('');
  const [accountName, setAccountName] = useState('');
  const [accountNumber, setAccountNumber] = useState('');
  const [ifsc, setIfsc] = useState('');
  const [docs, setDocs] = useState<Partial<Record<DeliveryDocType, CapturedDoc>>>({});
  const [captureFor, setCaptureFor] = useState<{ id: DeliveryDocType; label: string } | null>(null);
  const [uploading, setUploading] = useState<DeliveryDocType | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  /** The previous submission, when an admin sent the application back for changes. */
  const [previous, setPrevious] = useState<DeliveryPartnerDetail | null>(null);
  const [loading, setLoading] = useState(false);

  // Reopen a returned application prefilled: only what the admin flagged has to change.
  useEffect(() => {
    let active = true;
    setLoading(true);
    void gateway
      .getDeliveryPartnerMe()
      .then(async (me) => {
        if (!active) return;
        if (me.status !== 'CHANGES_REQUESTED' && me.status !== 'REJECTED') return;
        setPrevious(me as DeliveryPartnerDetail);
        setFullName(me.fullName ?? '');
        setEmail(me.email ?? '');
        setEmergencyContact(
          (me.emergencyContact ?? '').replace(/^\+?91/, '').replace(/\D/g, '').slice(0, 10),
        );
        setVehicleType(me.vehicleType);
        setCapacity(me.maxCapacity || capacityCapFor(me.vehicleType));
        if (me.hubZone && me.stateCode) {
          setZone({
            stateCode: me.stateCode,
            stateName: me.stateCode,
            districtCode: me.districtCode ?? '',
            zoneCode: me.hubZone,
            zoneName: me.hubZone,
            city: me.city ?? '',
          });
        }
        setLocation({
          address: me.address ?? '',
          city: me.city ?? '',
          pincode: me.pincode ?? '',
        });
        const bank = me.bankAccount;
        if (bank) {
          setAccountName(bank.accountName ?? '');
          setIfsc(bank.ifsc ?? '');
        }
        const seeded: Partial<Record<DeliveryDocType, CapturedDoc>> = {};
        for (const doc of me.documents ?? []) {
          seeded[doc.docType] = {
            key: doc.fileKey,
            assetId: doc.assetId,
            status: doc.status,
            ...(doc.rejectionReason ? { note: doc.rejectionReason } : {}),
          };
        }
        setDocs(seeded);
        // Thumbnails for what is already on file: a short-lived presigned GET, best-effort. A
        // private asset is never public, and a failure simply leaves the tile without a preview.
        for (const doc of me.documents ?? []) {
          if (!doc.assetId) continue;
          try {
            const signed = await gateway.getPrivateMediaUrl(doc.assetId);
            if (!active || !signed?.url) continue;
            setDocs((prev) => {
              const current = prev[doc.docType];
              if (!current) return prev;
              return { ...prev, [doc.docType]: { ...current, thumb: signed.url } };
            });
          } catch {
            // No preview for this slot; its pill and note still say what it is.
          }
        }
      })
      .catch(() => undefined)
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const groups = useMemo(
    () => DOC_GROUPS.filter((group) => !group.motorized || vehicleType !== 'BICYCLE'),
    [vehicleType],
  );
  const requiredDocs = useMemo<DeliveryDocType[]>(
    () => [...groups.flatMap((group) => group.tiles.map((t) => t.id)), SELFIE_TILE.id],
    [groups],
  );
  const capacityCap = capacityCapFor(vehicleType);

  /** A slot still to capture, or a flagged slot the rider has not re-captured yet. */
  const awaiting = useMemo(
    () =>
      requiredDocs.filter((id) => {
        const captured = docs[id];
        if (!captured) return true;
        return captured.status === 'REUPLOAD_REQUESTED' && !captured.retaken;
      }),
    [docs, requiredDocs],
  );

  const chooseVehicle = useCallback((id: DeliveryVehicleType, cap: number) => {
    setVehicleType(id);
    setCapacity(cap);
  }, []);

  const onLocation = useCallback((next: LiveLocation) => {
    setLocation(next);
  }, []);

  const onCaptured = useCallback(
    async (uri: string) => {
      if (!captureFor) return;
      const target = captureFor;
      setCaptureFor(null);
      setError(null);
      setUploading(target.id);
      try {
        const uploaded = await gateway.uploadSellerDocument(uri, `delivery-${phone || 'pending'}`);
        setDocs((prev) => ({
          ...prev,
          [target.id]: {
            key: uploaded.key,
            assetId: uploaded.assetId,
            thumb: uri,
            status: 'PENDING',
            retaken: true,
          },
        }));
      } catch {
        setError(`Could not upload ${target.label}. Check your connection and try again.`);
      } finally {
        setUploading(null);
      }
    },
    [captureFor, phone],
  );

  const validate = useCallback((): string | null => {
    if (fullName.trim().length < 3) return 'Enter your full name as on your ID.';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email.trim())) return 'Enter a valid email address.';
    if (!zone) return 'Wait for your GPS fix, or pick your zone from the list.';
    if (location.address.trim().length < 5) return 'Tap refresh to fetch your address.';
    if (location.city.trim() === '') return 'Tap refresh to fetch your city.';
    if (!/^\d{6}$/.test(location.pincode.trim())) return 'Tap refresh to fetch your pincode.';
    if (!/^[6-9]\d{9}$/.test(emergencyContact.trim())) {
      return 'Enter a valid 10-digit emergency contact.';
    }
    if (vehicleType !== 'BICYCLE') {
      if (dlNumber.replace(/\s/g, '').length < 8) return 'Enter your driving licence number.';
      if (rcNumber.replace(/\s/g, '').length < 6) return 'Enter your vehicle RC number.';
    }
    if (awaiting.length > 0) return 'Capture every required document.';
    if (accountName.trim() === '') return 'Enter the bank account holder name.';
    if (accountNumber.replace(/\D/g, '').length < 9) return 'Enter a valid bank account number.';
    if (!/^[A-Za-z]{4}0[A-Za-z0-9]{6}$/.test(ifsc.trim())) return 'Enter a valid IFSC code.';
    return null;
  }, [
    accountName, accountNumber, awaiting.length, dlNumber, email, emergencyContact, fullName, ifsc,
    location, rcNumber, vehicleType, zone,
  ]);

  const onSubmit = useCallback(async () => {
    const problem = validate();
    if (problem) {
      setError(problem);
      return;
    }
    if (!zone) {
      setError('Wait for your GPS fix, or pick your zone from the list.');
      return;
    }
    setError(null);
    setSubmitting(true);
    const payload: DeliveryApplicationInput = {
      fullName: fullName.trim(),
      email: email.trim().toLowerCase(),
      stateCode: zone.stateCode,
      hubZone: zone.zoneCode,
      ...(zone.districtCode ? { districtCode: zone.districtCode } : {}),
      address: location.address.trim(),
      city: location.city.trim(),
      pincode: location.pincode.trim(),
      emergencyContact: emergencyContact.trim(),
      vehicleType,
      maxCapacity: capacity,
      dlNumber: vehicleType === 'BICYCLE' ? undefined : dlNumber.trim().toUpperCase(),
      rcNumber: vehicleType === 'BICYCLE' ? undefined : rcNumber.trim().toUpperCase(),
      phone: phone || undefined,
      documents: requiredDocs.flatMap((id) => {
        const captured = docs[id];
        return captured
          ? [{ docType: id, fileKey: captured.key, assetId: captured.assetId }]
          : [];
      }),
      bank: {
        accountName: accountName.trim(),
        accountNumber: accountNumber.replace(/\D/g, ''),
        ifsc: ifsc.trim().toUpperCase(),
      },
    };
    try {
      const rider = await gateway.registerDeliveryPartner(payload);
      setRider(rider);
      navigation.replace('SubmissionSuccess');
    } catch (err) {
      setError(
        err instanceof GatewayHttpError && err.status === 409
          ? 'This phone already has an active application. Contact support if this is unexpected.'
          : 'Application could not be submitted. Check your details and connection.',
      );
    } finally {
      setSubmitting(false);
    }
  }, [
    accountName, accountNumber, capacity, docs, emergencyContact, fullName, ifsc, location,
    navigation, phone, requiredDocs, setRider, validate, vehicleType, zone,
  ]);

  const returning = previous !== null;
  const dlOnFile = previous?.dlNumberMasked;
  const rcOnFile = previous?.rcNumberMasked;
  const bankOnFile = previous?.bankAccount?.accountNumberMasked;
  const primaryLabel =
    awaiting.length > 0
      ? `Capture ${awaiting.length} more`
      : returning
        ? 'Resubmit for review'
        : 'Submit for review';

  const renderTile = (t: DocTile, label: string) => {
    const captured = docs[t.id];
    const busy = uploading === t.id;
    const flagged = captured?.status === 'REUPLOAD_REQUESTED' && !captured.retaken;
    const verified = captured?.status === 'VERIFIED' && !captured.retaken;
    return (
      <View key={t.id} style={styles.tileWrap}>
        <Pressable
          onPress={() => (busy ? undefined : setCaptureFor({ id: t.id, label }))}
          disabled={busy}
          style={[styles.tile, flagged && styles.tileFlagged, verified && styles.tileVerified]}
          accessibilityRole="button"
          accessibilityLabel={`${captured ? 'Retake' : 'Capture'} ${label}`}
        >
          {captured?.thumb ? (
            <Image source={{ uri: captured.thumb }} style={styles.thumb} resizeMode="cover" />
          ) : (
            <View style={styles.thumbEmpty}>
              {busy ? (
                <ActivityIndicator color={DELIVERY.brand} />
              ) : (
                <Camera size={ms(20)} color={DELIVERY.inkSubtle} strokeWidth={2} />
              )}
            </View>
          )}
          <View style={styles.tileFooter}>
            <AppText style={styles.tileSide}>{t.side}</AppText>
            {captured ? (
              <View
                style={[
                  styles.check,
                  flagged && styles.checkFlagged,
                  verified && styles.checkVerified,
                ]}
              >
                {flagged ? (
                  <AppText style={styles.checkMark}>!</AppText>
                ) : (
                  <Check size={ms(12)} color={DELIVERY.onBrand} strokeWidth={3} />
                )}
              </View>
            ) : null}
          </View>
        </Pressable>
        {flagged && captured?.note ? (
          <AppText style={styles.note} numberOfLines={3}>
            {captured.note}
          </AppText>
        ) : null}
      </View>
    );
  };

  return (
    <DPPage>
      <DPPageHeader title="Your application" />

      {loading ? (
        <View style={styles.loading}>
          <ActivityIndicator color={DELIVERY.brand} />
        </View>
      ) : null}

      {returning ? (
        <View style={styles.returned}>
          <DPStatusPill status="CHANGES_REQUESTED" label="Changes needed" />
          {previous?.rejectionReason ? (
            <AppText style={styles.returnedNote}>{previous.rejectionReason}</AppText>
          ) : null}
        </View>
      ) : null}

      <DPSectionCard title="Personal & location" style={styles.section}>
        <DPField label="Full name" value={fullName} onChangeText={setFullName} placeholder="As on Aadhaar" />
        <DPField
          label="Email"
          value={email}
          onChangeText={setEmail}
          keyboardType="email-address"
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="email"
          placeholder="you@example.com"
        />
        <DPField
          label="Emergency contact"
          value={emergencyContact}
          onChangeText={(v) => setEmergencyContact(v.replace(/[^\d]/g, '').slice(0, 10))}
          keyboardType="phone-pad"
          placeholder="10-digit number"
        />
        <LiveZoneCard
          value={zone}
          onResolved={setZone}
          showLocation
          initialLocation={location}
          onLocation={onLocation}
        />
      </DPSectionCard>

      <DPSectionCard title="Vehicle" style={styles.section}>
        <View style={styles.chips}>
          {VEHICLES.map((v) => (
            <DPFilterChip
              key={v.id}
              label={v.label}
              active={vehicleType === v.id}
              onPress={() => chooseVehicle(v.id, v.cap)}
            />
          ))}
        </View>
        <View style={styles.stepper}>
          <AppText style={styles.capacityLabel}>Orders at once</AppText>
          <DPButton
            label="Decrease capacity"
            iconOnly
            icon={<Minus size={ms(16)} color={DELIVERY.brand} strokeWidth={2} />}
            size="sm"
            variant="outline"
            fullWidth={false}
            onPress={() => setCapacity((c) => Math.max(1, c - 1))}
            accessibilityLabel="Decrease capacity"
          />
          <AppText style={styles.stepValue}>{capacity}</AppText>
          <DPButton
            label="Increase capacity"
            iconOnly
            icon={<Plus size={ms(16)} color={DELIVERY.brand} strokeWidth={2} />}
            size="sm"
            variant="outline"
            fullWidth={false}
            onPress={() => setCapacity((c) => Math.min(capacityCap, c + 1))}
            accessibilityLabel="Increase capacity"
          />
        </View>
        {vehicleType !== 'BICYCLE' ? (
          <>
            <DPField
              label="Driving licence number"
              value={dlNumber}
              onChangeText={(v) => setDlNumber(v.replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 20))}
              autoCapitalize="characters"
              placeholder={dlOnFile || 'TN0120240001'}
              hint={dlOnFile ? `On file: ${dlOnFile}` : undefined}
            />
            <DPField
              label="Vehicle RC number"
              value={rcNumber}
              onChangeText={(v) => setRcNumber(v.replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 20))}
              autoCapitalize="characters"
              placeholder={rcOnFile || 'TN0120240002'}
              hint={rcOnFile ? `On file: ${rcOnFile}` : undefined}
            />
          </>
        ) : null}
      </DPSectionCard>

      <DPSectionCard title="Documents" style={styles.section}>
        {groups.map((group) => (
          <View key={group.label} style={styles.group}>
            <AppText style={styles.groupLabel}>{group.label}</AppText>
            <View style={styles.grid}>
              {group.tiles.map((t) => renderTile(t, `${group.label} ${t.side.toLowerCase()}`))}
            </View>
          </View>
        ))}
        <View style={styles.group}>
          <AppText style={styles.groupLabel}>{SELFIE_TILE.side}</AppText>
          <View style={styles.gridSingle}>{renderTile(SELFIE_TILE, 'Live selfie')}</View>
        </View>
      </DPSectionCard>

      <DPSectionCard title="Bank account" style={styles.section}>
        <DPField label="Account holder name" value={accountName} onChangeText={setAccountName} />
        <DPField
          label="Account number"
          value={accountNumber}
          onChangeText={(v) => setAccountNumber(v.replace(/\D/g, '').slice(0, 18))}
          keyboardType="number-pad"
          placeholder={bankOnFile || undefined}
          hint={bankOnFile ? `On file: ${bankOnFile}` : undefined}
        />
        <DPField
          label="IFSC"
          value={ifsc}
          onChangeText={(v) => setIfsc(v.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 11))}
          autoCapitalize="characters"
          placeholder="HDFC0001234"
        />
      </DPSectionCard>

      {error ? <AppText style={styles.error}>{error}</AppText> : null}
      <DPButton
        label={primaryLabel}
        onPress={() => void onSubmit()}
        disabled={awaiting.length > 0}
        loading={submitting}
      />

      <DocumentCapture
        visible={captureFor !== null}
        title={captureFor?.label ?? 'Capture'}
        onClose={() => setCaptureFor(null)}
        onCaptured={onCaptured}
      />
    </DPPage>
  );
}

const styles = StyleSheet.create({
  section: { marginBottom: vs(14) },
  loading: { alignItems: 'center', paddingVertical: vs(12) },
  returned: { marginBottom: vs(14), gap: vs(6) },
  returnedNote: { ...DP_TYPE.caption, color: DELIVERY.inkMuted },
  chips: { flexDirection: 'row', gap: hs(8), flexWrap: 'wrap' },
  capacityLabel: { ...DP_TYPE.label, color: DELIVERY.ink, flex: 1 },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: hs(10), marginTop: vs(12) },
  stepValue: { ...DP_TYPE.title, color: DELIVERY.ink, minWidth: hs(24), textAlign: 'center' },
  group: { marginBottom: vs(14) },
  groupLabel: { ...DP_TYPE.caption, color: DELIVERY.inkMuted, marginBottom: vs(8) },
  grid: { flexDirection: 'row', gap: hs(10) },
  gridSingle: { flexDirection: 'row' },
  tileWrap: { flex: 1 },
  tile: {
    borderWidth: 1,
    borderColor: DELIVERY.border,
    borderRadius: DELIVERY.radius.md,
    backgroundColor: DELIVERY.surfaceAlt,
    overflow: 'hidden',
  },
  tileFlagged: { borderColor: DELIVERY.warning, backgroundColor: DELIVERY.warningTint },
  tileVerified: { borderColor: DELIVERY.success, backgroundColor: DELIVERY.successTint },
  thumb: { width: '100%', height: vs(84), backgroundColor: DELIVERY.card },
  thumbEmpty: {
    height: vs(84),
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: DELIVERY.card,
  },
  tileFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: hs(10),
    paddingVertical: vs(8),
  },
  tileSide: { ...DP_TYPE.label, color: DELIVERY.ink, fontWeight: '600' },
  check: {
    width: ms(18),
    height: ms(18),
    borderRadius: ms(9),
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: DELIVERY.brand,
  },
  checkFlagged: { backgroundColor: DELIVERY.warning },
  checkVerified: { backgroundColor: DELIVERY.success },
  checkMark: { ...DP_TYPE.micro, color: DELIVERY.onBrand, fontWeight: '600' },
  note: { ...DP_TYPE.caption, color: DELIVERY.warning, marginTop: vs(6) },
  error: { ...DP_TYPE.caption, color: DELIVERY.danger, marginBottom: vs(10) },
});
