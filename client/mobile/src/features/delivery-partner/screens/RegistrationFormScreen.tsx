import React, { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { Minus, Plus } from 'lucide-react-native';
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
  type DeliveryVehicleType,
} from '@/services/api/GatewayClient';
import { useAuthStore } from '@/state/authStore';
import { useDeliveryPartnerStore } from '@/state/deliveryPartnerStore';
import { hs, ms, vs } from '@/utils/responsive';
import type { DeliveryPartnerStackParamList } from '../navigation';
import { DELIVERY_VEHICLES as VEHICLES, capacityCapFor } from '../vehicles';
import { LiveZoneCard, type ResolvedZone } from '../components/LiveZoneCard';
import type { ReverseGeocodeResult } from '@/services/location';

type Props = NativeStackScreenProps<DeliveryPartnerStackParamList, 'Register'>;

const BASE_DOCS: { id: DeliveryDocType; label: string }[] = [
  { id: 'AADHAAR', label: 'Aadhaar' },
  { id: 'PAN', label: 'PAN' },
  { id: 'SELFIE', label: 'Live selfie' },
];

const MOTOR_DOCS: { id: DeliveryDocType; label: string }[] = [
  { id: 'DL_FRONT', label: 'Driving licence (front)' },
  { id: 'DL_BACK', label: 'Driving licence (back)' },
  { id: 'RC_FRONT', label: 'RC (front)' },
  { id: 'RC_BACK', label: 'RC (back)' },
  { id: 'INSURANCE_FRONT', label: 'Insurance (front)' },
  { id: 'INSURANCE_BACK', label: 'Insurance (back)' },
];

type CapturedDoc = { key: string; assetId?: string };

export function RegistrationFormScreen({ navigation }: Props) {
  const user = useAuthStore((s) => s.user);
  const storedPhone = useDeliveryPartnerStore((s) => s.phone);
  const setRider = useDeliveryPartnerStore((s) => s.setRider);
  const phone = storedPhone || (user?.phone ? user.phone.replace('+91', '') : '');

  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  /** The DB zone the live GPS fix resolved to (state + zone codes), never typed text. */
  const [zone, setZone] = useState<ResolvedZone | null>(null);
  const [address, setAddress] = useState('');
  const [city, setCity] = useState('');
  const [pincode, setPincode] = useState('');
  /** True once the on-device OS geocoder filled the field, so it shows read-only. */
  const [cityFromGps, setCityFromGps] = useState(false);
  const [pincodeFromGps, setPincodeFromGps] = useState(false);
  const [emergencyContact, setEmergencyContact] = useState('');
  const [vehicleType, setVehicleType] = useState<DeliveryVehicleType>('TWO_WHEELER');
  const [capacity, setCapacity] = useState(3);
  // 0241: a motorized rider must supply the driving licence and RC numbers. Only their SHA-256
  // hash and masked tail are stored server-side — the raw numbers never reach the database.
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

  const requiredDocs = useMemo(
    () => (vehicleType === 'BICYCLE' ? BASE_DOCS : [...BASE_DOCS, ...MOTOR_DOCS]),
    [vehicleType],
  );
  const capacityCap = capacityCapFor(vehicleType);
  const missingDocs = requiredDocs.filter((d) => !docs[d.id]).length;

  const chooseVehicle = useCallback((id: DeliveryVehicleType, cap: number) => {
    setVehicleType(id);
    setCapacity(cap);
  }, []);

  /**
   * The OS reverse geocoder filled City / Pincode from the same fix (₹0, on device). A field the
   * OS could not fill stays editable so the rider completes it.
   */
  const onPlace = useCallback((place: ReverseGeocodeResult | null) => {
    const placeCity = (place?.city || place?.adminDistrict || '').trim();
    const placePincode = (place?.postalCode ?? '').trim();
    if (placeCity) {
      setCity(placeCity);
      setCityFromGps(true);
    } else {
      setCityFromGps(false);
    }
    if (/^\d{6}$/.test(placePincode)) {
      setPincode(placePincode);
      setPincodeFromGps(true);
    } else {
      setPincodeFromGps(false);
    }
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
        setDocs((prev) => ({ ...prev, [target.id]: { key: uploaded.key, assetId: uploaded.assetId } }));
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
    if (address.trim().length < 5) return 'Enter your delivery address.';
    if (city.trim() === '') return 'Enter your city.';
    if (!/^\d{6}$/.test(pincode.trim())) return 'Enter a 6-digit pincode.';
    if (!/^[6-9]\d{9}$/.test(emergencyContact.trim())) {
      return 'Enter a valid 10-digit emergency contact.';
    }
    if (vehicleType !== 'BICYCLE') {
      if (dlNumber.replace(/\s/g, '').length < 8) return 'Enter your driving licence number.';
      if (rcNumber.replace(/\s/g, '').length < 6) return 'Enter your vehicle RC number.';
    }
    if (missingDocs > 0) return 'Capture every required document.';
    if (accountName.trim() === '') return 'Enter the bank account holder name.';
    if (accountNumber.replace(/\D/g, '').length < 9) return 'Enter a valid bank account number.';
    if (!/^[A-Za-z]{4}0[A-Za-z0-9]{6}$/.test(ifsc.trim())) return 'Enter a valid IFSC code.';
    return null;
  }, [
    accountName, accountNumber, address, city, dlNumber, email, emergencyContact, fullName, ifsc,
    missingDocs, pincode, rcNumber, vehicleType, zone,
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
      address: address.trim(),
      city: city.trim(),
      pincode: pincode.trim(),
      emergencyContact: emergencyContact.trim(),
      vehicleType,
      maxCapacity: capacity,
      dlNumber: vehicleType === 'BICYCLE' ? undefined : dlNumber.trim().toUpperCase(),
      rcNumber: vehicleType === 'BICYCLE' ? undefined : rcNumber.trim().toUpperCase(),
      phone: phone || undefined,
      documents: requiredDocs.flatMap((d) => {
        const captured = docs[d.id];
        return captured ? [{ docType: d.id, fileKey: captured.key, assetId: captured.assetId }] : [];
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
    accountName, accountNumber, address, capacity, city, docs, email, emergencyContact, fullName,
    ifsc, navigation, phone, requiredDocs, setRider, validate, vehicleType, zone,
  ]);

  return (
    <DPPage>
      <DPPageHeader
        title="Your application"
        description="Step 2 of 2. Documents are captured live (gallery uploads are blocked) and stored in a private bucket."
      />

      <DPSectionCard title="Personal details" style={styles.section}>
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
        <LiveZoneCard value={zone} onResolved={setZone} onPlace={onPlace} />
        <DPField label="Address" value={address} onChangeText={setAddress} placeholder="House / street / area" />
        <View style={styles.row}>
          <View style={styles.rowItem}>
            <DPField
              label="City"
              value={city}
              onChangeText={setCity}
              editable={!cityFromGps}
              hint={cityFromGps ? 'Filled from your GPS fix' : undefined}
            />
          </View>
          <View style={styles.rowItem}>
            <DPField
              label="Pincode"
              value={pincode}
              onChangeText={(v) => setPincode(v.replace(/\D/g, '').slice(0, 6))}
              keyboardType="number-pad"
              editable={!pincodeFromGps}
              hint={pincodeFromGps ? 'Filled from your GPS fix' : undefined}
            />
          </View>
        </View>
        <DPField
          label="Emergency contact"
          value={emergencyContact}
          onChangeText={(v) => setEmergencyContact(v.replace(/[^\d]/g, '').slice(0, 10))}
          keyboardType="phone-pad"
          placeholder="10-digit number"
        />
      </DPSectionCard>

      <DPSectionCard title="Vehicle & capacity" style={styles.section}>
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
        {vehicleType !== 'BICYCLE' ? (
          <>
            <DPField
              label="Driving licence number"
              value={dlNumber}
              onChangeText={(v) => setDlNumber(v.replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 20))}
              autoCapitalize="characters"
              placeholder="TN0120240001"
              hint="Only a one-way hash and the last 4 characters are stored."
            />
            <DPField
              label="Vehicle RC number"
              value={rcNumber}
              onChangeText={(v) => setRcNumber(v.replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 20))}
              autoCapitalize="characters"
              placeholder="TN0120240002"
              hint="One rider per RC — a duplicate is rejected."
            />
          </>
        ) : null}
        <AppText style={styles.capacityLabel}>
          Max orders at once (capped by vehicle): {capacity} of {capacityCap}
        </AppText>
        <View style={styles.stepper}>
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
      </DPSectionCard>

      <DPSectionCard title="KYC documents" style={styles.section}>
        {requiredDocs.map((d) => {
          const captured = docs[d.id];
          const busy = uploading === d.id;
          return (
            <View key={d.id} style={styles.docRow}>
              <View style={styles.flex}>
                <AppText style={styles.docLabel}>{d.label}</AppText>
                <View style={styles.docStatus}>
                  {busy ? (
                    <DPStatusPill status="PENDING" label="Uploading…" />
                  ) : captured ? (
                    // Captured is not reviewed: the pill must not claim VERIFIED before an admin
                    // approves the KYC packet.
                    <DPStatusPill status="PENDING" label="Uploaded · awaiting review" />
                  ) : (
                    <DPStatusPill status="PENDING" label="Required" />
                  )}
                </View>
              </View>
              {busy ? (
                <ActivityIndicator color={DELIVERY.brand} />
              ) : (
                <DPButton
                  label={captured ? 'Retake' : 'Capture'}
                  size="sm"
                  variant="outline"
                  fullWidth={false}
                  onPress={() => setCaptureFor(d)}
                  accessibilityLabel={`${captured ? 'Retake' : 'Capture'} ${d.label}`}
                />
              )}
            </View>
          );
        })}
      </DPSectionCard>

      <DPSectionCard title="Payout account (pending review)" style={styles.section}>
        <DPField label="Account holder name" value={accountName} onChangeText={setAccountName} />
        <DPField
          label="Account number"
          value={accountNumber}
          onChangeText={(v) => setAccountNumber(v.replace(/\D/g, '').slice(0, 18))}
          keyboardType="number-pad"
        />
        <DPField
          label="IFSC"
          value={ifsc}
          onChangeText={(v) => setIfsc(v.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 11))}
          autoCapitalize="characters"
          placeholder="HDFC0001234"
          hint="Only the last 4 digits are stored. Payouts start once an admin approves your account."
        />
      </DPSectionCard>

      {error ? <AppText style={styles.error}>{error}</AppText> : null}
      <DPButton
        label={missingDocs > 0 ? `Capture ${missingDocs} more document${missingDocs > 1 ? 's' : ''}` : 'Submit for review'}
        onPress={() => void onSubmit()}
        disabled={missingDocs > 0}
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
  row: { flexDirection: 'row', gap: hs(10) },
  rowItem: { flex: 1 },
  flex: { flex: 1 },
  chips: { flexDirection: 'row', gap: hs(8), flexWrap: 'wrap' },
  capacityLabel: { ...DP_TYPE.caption, color: DELIVERY.inkMuted, marginTop: vs(12) },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: hs(12), marginTop: vs(8) },
  stepValue: { ...DP_TYPE.title, color: DELIVERY.ink, minWidth: hs(28), textAlign: 'center' },
  docRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(10),
    paddingVertical: vs(10),
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: DELIVERY.border,
  },
  docLabel: { ...DP_TYPE.label, color: DELIVERY.ink, fontWeight: '600' },
  docStatus: { marginTop: vs(4) },
  error: { ...DP_TYPE.caption, color: DELIVERY.danger, marginBottom: vs(10) },
});