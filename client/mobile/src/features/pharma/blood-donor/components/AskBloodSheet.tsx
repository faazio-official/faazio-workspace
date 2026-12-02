import React, { memo, useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, TouchableOpacity, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Droplet, Clock, X } from 'lucide-react-native';
import AppText from '@/components/AppText';
import AppTextInput from '@/components/AppTextInput';
import Checkbox from '@/components/shared/Checkbox';
import SlideUpSheet from '@/components/shared/SlideUpSheet';
import { BLOOD_GROUPS, ASK_BLOOD_COPY, type BloodGroup } from '@data/index';
import type { DistrictInfo } from '@data/districts';
import { gateway } from '@/services/api/GatewayClient';
import { useBloodDonorStore, type BloodRequestExpiryDays } from '@/state/bloodDonorStore';
import { useAuthStore } from '@/state/authStore';
import { formatAsYouType, isValidPhone, nationalDigits } from '@/lib/phone';
import { hs, vs, ms } from '@/utils/responsive';
import { semantic } from '@/theme/brandTokens';
import {
  BLOOD_RED,
  BLOOD_RED_SOFT,
  BLOOD_RED_DARK,
  BLOOD_TEXT,
  BLOOD_TEXT_MUTED,
  BLOOD_BORDER,
  BLOOD_RADII,
} from '../tokens';
import { OptionChipGrid } from './OptionChipGrid';
import { SelectField, type SelectOption } from './SelectField';

interface AskBloodSheetProps {
  visible: boolean;
  onClose: () => void;
  /** Called after a successful public-board post so the dashboard can reload the feed. */
  onPosted?: () => void;
}

/** Two-stage: the form, then the honest outcome of the write (posted, queued, or failed). */
type AskStage = 'form' | 'posted';

/**
 * Mirrors the server's check so the button disables before a round-trip: a 10-digit Indian mobile,
 * optionally prefixed with +91/0 and spaces. The server canonicalises whatever passes.
 */
function isValidIndianMobile(raw: string): boolean {
  const digits = raw.replace(/\D/g, '');
  const local = digits.length === 12 && digits.startsWith('91') ? digits.slice(2) : digits;
  return local.length === 10 && local[0] >= '6' && local[0] <= '9';
}

function districtOption(d: DistrictInfo): SelectOption<string> {
  return { value: d.districtCode, label: `${d.name} · ${d.stateCode}` };
}

/** Shelf-life choices the picker offers; the server accepts exactly these and deletes at expiry. */
const EXPIRY_OPTIONS: readonly SelectOption<`${BloodRequestExpiryDays}`>[] = [
  { value: '1', label: '1 day' },
  { value: '2', label: '2 days' },
  { value: '5', label: '5 days' },
  { value: '7', label: '7 days' },
];

/** Most requests are urgent, so the form opens on the shortest shelf life and never lingers. */
const DEFAULT_EXPIRY_DAYS: BloodRequestExpiryDays = 2;

/**
 * Ask for Blood — one public request form, no donor list to browse.
 *
 * The requester posts the patient's name, the district, and a contact number. The gateway fans
 * `BLOOD_REQUEST_NEW` out to every customer in that district, and donors come to the board, open the
 * request and call. That is why there is no "pick a donor" step here: the requester never chooses who
 * responds.
 */
const AskBloodSheet = memo(function AskBloodSheet({ visible, onClose, onPosted }: AskBloodSheetProps) {
  const insets = useSafeAreaInsets();
  const postBloodRequest = useBloodDonorStore((s) => s.postBloodRequest);
  const loginPhone = useAuthStore((s) => s.user?.phone);

  const [stage, setStage] = useState<AskStage>('form');
  const [bloodGroup, setBloodGroup] = useState<BloodGroup | null>(null);
  const [districtCode, setDistrictCode] = useState<string | null>(null);
  const [patientName, setPatientName] = useState('');
  const [contact, setContact] = useState('');
  const [sameAsLogin, setSameAsLogin] = useState(false);
  const [expiresInDays, setExpiresInDays] = useState<BloodRequestExpiryDays>(DEFAULT_EXPIRY_DAYS);
  const [districts, setDistricts] = useState<DistrictInfo[]>([]);
  const [districtsState, setDistrictsState] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [posting, setPosting] = useState(false);
  const [outcome, setOutcome] = useState<'synced' | 'queued' | 'failed' | 'signed-out'>('synced');

  const loginDigits = loginPhone ? nationalDigits(loginPhone, 'IN') : '';

  const loadDistricts = useCallback(async () => {
    setDistrictsState((s) => (s === 'ready' ? s : 'loading'));
    try {
      const list = await gateway.fetchDistricts();
      setDistricts(list);
      setDistrictsState('ready');
    } catch {
      setDistrictsState('error');
    }
  }, []);

  useEffect(() => {
    if (!visible) return;
    // Reset a stale outcome but keep a half-filled form: the sheet is dismissed by accident often.
    setStage('form');
    if (districtsState === 'idle' || districtsState === 'error') void loadDistricts();
  }, [visible, districtsState, loadDistricts]);

  // The checkbox owns the field while it is on, so the two can never disagree.
  useEffect(() => {
    if (sameAsLogin && loginDigits) setContact(loginDigits);
  }, [sameAsLogin, loginDigits]);

  const districtOptions = districts.map(districtOption);
  const selectedDistrict = districts.find((d) => d.districtCode === districtCode) ?? null;
  const canPost =
    bloodGroup !== null &&
    districtCode !== null &&
    patientName.trim().length >= 2 &&
    isValidIndianMobile(contact);

  const handlePost = async () => {
    if (!canPost || !bloodGroup || !districtCode || !selectedDistrict || posting) return;
    setPosting(true);
    const result = await postBloodRequest({
      districtCode,
      city: selectedDistrict.name,
      bloodGroup,
      patientName: patientName.trim(),
      contactPerson: patientName.trim(),
      contact: contact.replace(/\D/g, ''),
      expiresInDays,
    });
    setPosting(false);
    setOutcome(
      result.status === 'synced'
        ? 'synced'
        : result.status === 'queued'
          ? 'queued'
          : result.status === 'signed-out'
            ? 'signed-out'
            : 'failed',
    );
    setStage('posted');
    if (result.ok) onPosted?.();
  };

  const handleClose = () => {
    if (posting) return;
    onClose();
  };

  const resetForm = () => {
    setStage('form');
    setBloodGroup(null);
    setDistrictCode(null);
    setPatientName('');
    setContact('');
    setSameAsLogin(false);
    setExpiresInDays(DEFAULT_EXPIRY_DAYS);
  };

  const postedCopy =
    outcome === 'synced'
      ? {
          title: 'Request posted',
          body: `Everyone in ${selectedDistrict?.name ?? 'your district'} can see it on the blood board. They'll call you on +91 ${contact}.`,
          ok: true,
        }
      : outcome === 'queued'
        ? {
            title: 'Saved — will post shortly',
            body: 'No connection right now. The request posts automatically, and the district is alerted then.',
            ok: true,
          }
        : outcome === 'signed-out'
          ? {
              title: 'Sign in to post',
              body: 'A request needs an account so the district alert can reach you and donors can call back.',
              ok: false,
            }
          : {
              title: "Couldn't post the request",
              body: 'Check the district and your connection, then try again. There is a daily limit per account.',
              ok: false,
            };

  return (
    <SlideUpSheet visible={visible} onRequestClose={handleClose}>
      <View style={[styles.sheet, { paddingBottom: Math.max(insets.bottom, vs(16)) }]}>
        <View style={styles.header}>
          <View style={styles.headerAction} />
          <AppText style={styles.title}>{ASK_BLOOD_COPY.sheetTitle}</AppText>
          <TouchableOpacity
            onPress={handleClose}
            style={styles.headerAction}
            activeOpacity={0.7}
            accessibilityRole="button"
            accessibilityLabel="Close"
          >
            <X size={ms(20)} color={BLOOD_TEXT_MUTED} strokeWidth={2.2} />
          </TouchableOpacity>
        </View>

        {stage === 'form' ? (
          <>
            <AppText style={styles.subtitle}>{ASK_BLOOD_COPY.requestSubtitle}</AppText>
            <ScrollView
              style={styles.scroll}
              contentContainerStyle={styles.content}
              showsVerticalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
            >
              <View style={styles.block}>
                <AppText style={styles.label}>
                  Blood Group <AppText style={styles.req}>*</AppText>
                </AppText>
                <OptionChipGrid<BloodGroup>
                  options={BLOOD_GROUPS}
                  selected={bloodGroup}
                  onSelect={setBloodGroup}
                />
              </View>

              <View style={styles.block}>
                <SelectField<string>
                  label="District"
                  placeholder={districtsState === 'loading' ? 'Loading districts…' : 'Select district'}
                  options={districtOptions}
                  value={districtCode}
                  onChange={setDistrictCode}
                  required
                  searchable
                  searchPlaceholder="Search your district"
                />
                {districtsState === 'error' ? (
                  <TouchableOpacity onPress={() => void loadDistricts()} activeOpacity={0.7}>
                    <AppText style={styles.errorText}>
                      District list didn’t load. Tap to retry.
                    </AppText>
                  </TouchableOpacity>
                ) : (
                  <AppText style={styles.helper}>
                    Everyone in this district gets the alert, so pick where the patient is.
                  </AppText>
                )}
              </View>

              <View style={styles.block}>
                <SelectField<`${BloodRequestExpiryDays}`>
                  label="Request Stays Live For"
                  placeholder="Select days"
                  options={EXPIRY_OPTIONS}
                  value={`${expiresInDays}`}
                  onChange={(value) => setExpiresInDays(Number(value) as BloodRequestExpiryDays)}
                  required
                  leadingIcon={<Clock size={ms(17)} color={BLOOD_TEXT_MUTED} strokeWidth={2.2} />}
                />
                <AppText style={styles.helper}>
                  After {expiresInDays} {expiresInDays === 1 ? 'day' : 'days'} the request is removed
                  from the board and deleted, along with its contact number.
                </AppText>
              </View>

              <View style={styles.block}>
                <AppText style={styles.label}>
                  Patient Name <AppText style={styles.req}>*</AppText>
                </AppText>
                <View style={styles.field}>
                  <AppTextInput
                    style={styles.input}
                    value={patientName}
                    onChangeText={setPatientName}
                    placeholder="Who needs the blood"
                    placeholderTextColor={BLOOD_TEXT_MUTED}
                    autoCapitalize="words"
                    returnKeyType="next"
                    maxLength={80}
                  />
                </View>
              </View>

              <View style={styles.block}>
                <AppText style={styles.label}>
                  Contact Number <AppText style={styles.req}>*</AppText>
                </AppText>
                <View style={[styles.field, styles.phoneField, sameAsLogin && styles.fieldMuted]}>
                  <AppText style={styles.prefix}>+91</AppText>
                  <View style={styles.prefixRule} />
                  <AppTextInput
                    style={styles.input}
                    value={formatAsYouType(contact)}
                    onChangeText={(text) => setContact(text.replace(/\D/g, '').slice(0, 10))}
                    placeholder="10-digit mobile number"
                    placeholderTextColor={BLOOD_TEXT_MUTED}
                    keyboardType="phone-pad"
                    returnKeyType="done"
                    maxLength={12}
                    editable={!sameAsLogin}
                    accessibilityLabel="Contact number, country code plus 91"
                  />
                </View>
                <TouchableOpacity
                  style={styles.checkRow}
                  activeOpacity={0.8}
                  disabled={!loginDigits}
                  onPress={() => {
                    if (!loginDigits) return;
                    setSameAsLogin((v) => {
                      if (v) setContact('');
                      return !v;
                    });
                  }}
                  accessibilityRole="button"
                  accessibilityState={{ disabled: !loginDigits }}
                >
                  <Checkbox
                    checked={sameAsLogin}
                    onToggle={() => {
                      if (!loginDigits) return;
                      setSameAsLogin((v) => {
                        if (v) setContact('');
                        return !v;
                      });
                    }}
                    disabled={!loginDigits}
                    size={20}
                  />
                  <AppText style={[styles.checkLabel, !loginDigits && styles.checkLabelDisabled]}>
                    Same as my login number
                    {loginDigits ? ` (+91 ${formatAsYouType(loginDigits)})` : ''}
                  </AppText>
                </TouchableOpacity>
                <AppText style={styles.helper}>
                  Shown only to people who open your request on the board. Never posted publicly.
                </AppText>
              </View>
            </ScrollView>

            <View style={styles.footer}>
              <TouchableOpacity
                style={[styles.postBtn, !canPost && styles.disabledBtn]}
                onPress={handlePost}
                disabled={!canPost || posting}
                activeOpacity={0.85}
                accessibilityRole="button"
                accessibilityState={{ disabled: !canPost || posting, busy: posting }}
              >
                {posting ? (
                  <ActivityIndicator color="#ffffff" size="small" />
                ) : (
                  <>
                    <Droplet size={ms(16)} color="#ffffff" fill="#ffffff" strokeWidth={2.2} />
                    <AppText style={styles.postText}>{ASK_BLOOD_COPY.postLabel}</AppText>
                  </>
                )}
              </TouchableOpacity>
            </View>
          </>
        ) : (
          <View style={styles.postedState}>
            <View style={[styles.postedIcon, postedCopy.ok && styles.postedIconOk]}>
              <Droplet
                size={ms(30)}
                color={postedCopy.ok ? semantic.success : BLOOD_RED}
                fill={postedCopy.ok ? semantic.success : BLOOD_RED}
                strokeWidth={2.2}
              />
            </View>
            <AppText style={styles.postedTitle}>{postedCopy.title}</AppText>
            <AppText style={styles.postedBody}>{postedCopy.body}</AppText>
            <TouchableOpacity
              style={styles.doneBtn}
              onPress={() => {
                if (postedCopy.ok) resetForm();
                handleClose();
              }}
              activeOpacity={0.85}
              accessibilityRole="button"
            >
              <AppText style={styles.doneText}>Done</AppText>
            </TouchableOpacity>
            {!postedCopy.ok ? (
              <TouchableOpacity onPress={() => setStage('form')} activeOpacity={0.7}>
                <AppText style={styles.retryLink}>Edit and try again</AppText>
              </TouchableOpacity>
            ) : null}
          </View>
        )}
      </View>
    </SlideUpSheet>
  );
});

export default AskBloodSheet;

const styles = StyleSheet.create({
  sheet: { width: '100%' },
  header: { width: '100%', flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  headerAction: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  title: { fontSize: ms(18), fontWeight: '900', color: BLOOD_TEXT },
  subtitle: { width: '100%', marginTop: vs(5), color: BLOOD_TEXT_MUTED, fontSize: ms(12), lineHeight: vs(17) },
  scroll: { width: '100%' },
  content: { paddingTop: vs(16), paddingBottom: vs(16), gap: vs(18) },
  block: { gap: vs(8) },
  label: { fontSize: ms(12), fontWeight: '900', color: BLOOD_TEXT },
  req: { color: BLOOD_RED },
  field: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: BLOOD_BORDER,
    borderRadius: BLOOD_RADII.chip,
    backgroundColor: '#ffffff',
  },
  phoneField: { paddingLeft: hs(14) },
  fieldMuted: { backgroundColor: '#F8FAFC' },
  prefix: { color: BLOOD_TEXT, fontSize: ms(13), fontWeight: '800' },
  prefixRule: { width: 1, height: ms(20), backgroundColor: BLOOD_BORDER, marginHorizontal: hs(10) },
  input: { flex: 1, minHeight: ms(48), paddingRight: hs(14), color: BLOOD_TEXT, fontSize: ms(13) },
  helper: { color: BLOOD_TEXT_MUTED, fontSize: ms(11), lineHeight: vs(15) },
  errorText: { color: BLOOD_RED, fontSize: ms(11.5), fontWeight: '700', lineHeight: vs(16) },
  checkRow: { flexDirection: 'row', alignItems: 'center', gap: hs(10), paddingVertical: vs(2) },
  checkLabel: { flex: 1, color: BLOOD_TEXT, fontSize: ms(12), fontWeight: '700' },
  checkLabelDisabled: { color: BLOOD_TEXT_MUTED, fontWeight: '600' },
  footer: { width: '100%', paddingTop: vs(12) },
  postBtn: {
    minHeight: ms(48),
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: hs(8),
    borderRadius: BLOOD_RADII.pill,
    backgroundColor: BLOOD_RED,
  },
  disabledBtn: { backgroundColor: '#CBD5E1' },
  postText: { color: '#ffffff', fontSize: ms(14), fontWeight: '900' },
  postedState: { width: '100%', alignItems: 'center', gap: vs(12), paddingVertical: vs(28), paddingHorizontal: hs(12) },
  postedIcon: { width: ms(64), height: ms(64), borderRadius: ms(32), alignItems: 'center', justifyContent: 'center', backgroundColor: BLOOD_RED_SOFT },
  postedIconOk: { backgroundColor: '#ECFDF5' },
  postedTitle: { color: BLOOD_TEXT, fontSize: ms(16), fontWeight: '900', textAlign: 'center' },
  postedBody: { color: BLOOD_TEXT_MUTED, fontSize: ms(12), lineHeight: vs(17), textAlign: 'center' },
  doneBtn: {
    minHeight: ms(44),
    paddingHorizontal: hs(36),
    marginTop: vs(8),
    borderRadius: BLOOD_RADII.pill,
    backgroundColor: BLOOD_RED,
    alignItems: 'center',
    justifyContent: 'center',
  },
  doneText: { color: '#ffffff', fontSize: ms(13.5), fontWeight: '900' },
  retryLink: { color: BLOOD_RED_DARK, fontSize: ms(12), fontWeight: '800' },
});
