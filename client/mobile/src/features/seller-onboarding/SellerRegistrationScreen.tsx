import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  Linking,
  Platform,
  ScrollView,
  StyleSheet,
  TouchableOpacity,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  BadgeCheck,
  Camera,
  ChevronDown,
  ChevronLeft,
  ExternalLink,
  LocateFixed,
  Store,
  X,
} from 'lucide-react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import AppText from '@/components/AppText';
import Checkbox from '@/components/shared/Checkbox';
import SelectDropdown, { type SelectOption } from '@/components/shared/SelectDropdown';
import { CountryCodePicker } from '@/components/CountryCodePicker';
import { DEFAULT_COUNTRY, isValidPhone, toE164 } from '@/lib/phone';
import { hs, vs, ms } from '@/utils/responsive';
import { SPACE } from '@/theme/spacing';
import type { DistrictInfo } from '@data/districts';
import {
  GatewayHttpError,
  gateway,
  type Category,
  type ContractTier,
  type ExistingApplication,
  type GeoState,
  type SellerApplication,
  type SellerApplicationInput,
  type SellerDocumentRequest,
  type SellerDraftDetails,
  type SellerDraftRecord,
} from '@/services/api/GatewayClient';
import type { TextInput } from 'react-native';
import { deriveAccountGeo } from './sellerGeo';
import { useAuthStore } from '@/state/authStore';
import type { RootStackParamList } from '@/navigation/types';
import DocumentCapture from '@/components/shared/DocumentCapture';
import SellerLocationPicker from './SellerLocationPicker';
import { neutral, parentRamp, semantic, semanticTint } from '@/theme/brandTokens';
import { newVendorDraft, type VendorDraft } from './components/ShopCard';
import {
  buildDraft,
  clearSellerCaches,
  clearSellerDraft,
  hasDraftContent,
  readSellerDraft,
  restoreVendor,
  shopDiet,
  writeSellerDraft,
  type SellerDraft,
  type ShopDiet,
} from './sellerDraft';
import { DocumentRow, PaperField, TextInputField } from './components/FormControls';
import { openTrustedUrl } from '@/lib/externalLinks';
import { WEB_PORTAL_URL } from '@/lib/config';
import { portalEditPath, submissionChecks, submittedSummary } from './sellerSubmission';

type Props = NativeStackScreenProps<RootStackParamList, 'SellWithUs'>;

/** The colliding field(s) the "Is this a different shop?" recovery cleared. */
type RecoverField = 'shop_phone' | 'email' | 'both';

const CATEGORY_OPTIONS: { app: VendorDraft['app']; label: string }[] = [
  { app: 'MART', label: 'Mart' },
  { app: 'FOOD', label: 'Food' },
  { app: 'PHARMA', label: 'Pharma' },
];

/** 0211: the three diets a Food shop declares, in the order the restaurant card shows them. */
const DIET_OPTIONS: { value: ShopDiet; label: string }[] = [
  { value: 'VEG', label: 'Pure Veg' },
  { value: 'NON_VEG', label: 'Non-Veg' },
  { value: 'BOTH', label: 'Veg & Non-Veg' },
];

/** Human label per KYC document type, used in the "Faazio requested a document" card. */
const DOC_REQUEST_LABELS: Record<string, string> = {
  GSTIN: 'GSTIN certificate',
  PAN: 'PAN card',
  BANK_PROOF: 'bank proof',
  SHOP_LICENSE: 'shop licence',
  PASSBOOK: 'bank passbook',
  FSSAI: 'FSSAI licence',
  SHOP_PHOTO: 'shop photos',
};

/**
 * Map a submission failure to actionable copy. The gateway returns `{ code, error }`; branch on the
 * machine code so a duplicate email or an unverified phone reads differently from a transient outage.
 */
function describeSubmitError(err: unknown): string {
  if (err instanceof GatewayHttpError) {
    switch (err.code) {
      case 'email_taken':
        return 'This email is already linked to a seller application. Use a different email, or open the app with the account that applied.';
      case 'phone_taken':
        return 'This shop phone number is already linked to a seller account. Use a different shop number, or sign in to that account with the app.';
      case 'application_already_exists':
        // The shop phone or the contact email already belongs to a live account (0233: the owner
        // number may be reused, the shop phone and email may not): the gateway names the field.
        return (
          err.message ||
          'A seller application already exists for this shop number or email. Change that field and submit again.'
        );
      case 'shop_photo_unavailable':
        // A shop photo the gateway can no longer attach (the upload was swept, or it is no longer
        // one this merchant may claim). The picks are dead references, so submit() empties the
        // photo field: the merchant re-captures them instead of resending the same files.
        return err.message || 'One of your shop photos could not be attached. Capture it again and submit.';
      case 'otp_unverified':
      case 'otp_required':
        return 'Sign in with the owner’s phone number before submitting — the application is signed by your session, not by a code.';
      case 'unknown_district':
        return 'That district isn’t recognised. Re-pin your shop on the map and try again.';
      case 'agreements_required':
        return 'The agreement record did not reach the server. Please submit again.';
      case 'invalid_contract_tier':
        return 'Choose a contract tier before submitting.';
      case 'compliance_failed':
        return err.message || 'Compliance checks failed. Fix the flagged details and resubmit.';
      case 'sellers_unavailable':
      case 'seller_create_failed':
      case 'seller_update_failed':
        return 'The server couldn’t save your application. Please try again in a moment.';
      case 'media_unavailable':
        return 'We couldn’t prepare your shop photo right now. Try again in a moment — the photo itself is fine.';
      case 'document_upload_failed':
        return 'We couldn’t upload your document. Check your connection and try again.';
      case 'photo_too_large':
        return 'One of your photos is too large to upload. Retake it (avoid very large images) and try again.';
      case 'bad_request':
        // The form now gates on a resolved district; this is the last-resort copy if a stale build or
        // a master change still lands the server's bare "district is required".
        return err.message.toLowerCase().includes('district')
          ? 'We could not match a shop pin to a Faazio district. Re-pin the shop inside a covered district and submit again.'
          : err.message || 'Some details are invalid. Please review the form and try again.';
      default:
        return err.message || `Could not submit right now (error ${err.status}). Please try again.`;
    }
  }
  return 'Could not submit right now. Please try again.';
}

interface FormState {
  ownerName: string;
  gstin: string;
  pan: string;
  businessAddress: string;
  contactPhone: string;
  contactEmail: string;
  /** Derived from the first pinned shop (reverse-geocoded region matched to GET /geo/states). */
  stateCode: string;
  districtCode: string;
  bankName: string;
  bankAccountNumber: string;
  bankIfsc: string;
  bankBeneficiary: string;
}

interface PinSelection {
  coordinates: { latitude: number; longitude: number };
  address: string;
}

/**
 * Account state/district come from the pinned shop, resolved through the same coverage master the
 * delivery flow uses (`services/serviceability`): the pinned address, then the nearest active
 * district centroid. `sellers.sellers` requires both codes, so a shop that resolves to no district
 * blocks submission with an explanation instead of a server-side "district is required".
 */

export interface ShopLicence {
  /** Label shown on the sheet and in errors, per category. */
  name: string;
  number: string;
  uri: string | null;
  /** Food and Pharma are licensed trades; a Mart shop's certificate is optional. */
  required: boolean;
  /** Which draft slot holds the licence (Pharma keeps its own columns on the server). */
  slot: 'fssai' | 'drug';
  capture: 'fssai' | 'drug';
}

/** The one field that changes per category: its licence, its label and whether it is required. */
export function licenceFor(vendor: VendorDraft): ShopLicence {
  if (vendor.app === 'PHARMA') {
    return {
      name: 'Pharma drug licence',
      number: vendor.drugLicenseNumber,
      uri: vendor.drugLicenseUri,
      required: true,
      slot: 'drug',
      capture: 'drug',
    };
  }
  if (vendor.app === 'FOOD') {
    return {
      name: 'FSSAI licence',
      number: vendor.fssaiNumber,
      uri: vendor.fssaiUri,
      required: true,
      slot: 'fssai',
      capture: 'fssai',
    };
  }
  return {
    name: 'Shop registration certificate',
    number: vendor.fssaiNumber,
    uri: vendor.fssaiUri,
    required: false,
    slot: 'fssai',
    capture: 'fssai',
  };
}

/**
 * The draft as the superadmin console reads it: every question on both steps, plus whether each
 * attachment was captured. Never the bytes — a draft attachment stays on the merchant's phone.
 */
export function mirrorDraftDetails(input: {
  form: FormState;
  vendor: VendorDraft | undefined;
  passbookUri: string | null;
  tierCode: string | null;
  phoneCountry: string;
}): SellerDraftDetails {
  const { form, vendor, passbookUri, tierCode, phoneCountry } = input;
  const licence = vendor ? licenceFor(vendor) : null;
  // 0211: the leaf set, falling back to the single field so a draft written before the multi-pick
  // still mirrors its one sub-category.
  const leaves =
    vendor && vendor.subCategoryIds.length > 0
      ? vendor.subCategoryIds
      : vendor?.subCategoryId
        ? [vendor.subCategoryId]
        : [];
  // 0229: a FOOD draft mirrors the restaurant types it picked, the same way the leaves are mirrored
  // for Mart/Pharma, so support reads back the names the merchant saw.
  const rootIds =
    vendor && vendor.categoryIds.length > 0
      ? vendor.categoryIds
      : vendor?.categoryId
        ? [vendor.categoryId]
        : [];
  const path: string[] = [];
  if (vendor?.categoryId) {
    const top = vendor.categories.find((c) => c.id === vendor.categoryId);
    if (top) path.push(top.name);
    for (const id of leaves) {
      const sub = vendor.categories.find((c) => c.id === id);
      if (sub) path.push(sub.name);
    }
  }
  const useAccountBank = !vendor || vendor.sameAsAccountBank;
  return {
    ownerName: form.ownerName,
    ownerPhone: form.contactPhone,
    ownerPhoneCountry: phoneCountry,
    contactEmail: form.contactEmail,
    pan: form.pan,
    gstin: form.gstin,
    businessAddress: form.businessAddress,
    shopName: vendor?.shopName ?? '',
    shopPhone: vendor?.shopPhone ?? '',
    shopPhoneSameAsOwner: vendor?.sameAsOwnerPhone ?? true,
    shopAddress: vendor?.pinnedAddress || vendor?.shopAddress || '',
    category: vendor?.app ?? '',
    categoryId: vendor?.categoryId ?? '',
    categoryLabel: CATEGORY_OPTIONS.find((o) => o.app === vendor?.app)?.label ?? '',
    categoryPath: path.join(' › '),
    // 0211: the whole leaf set the merchant picked, with the labels they saw on screen, plus the
    // Food diet — so support reads back the same names, not a bare id.
    subCategoryIds: leaves,
    subCategoryLabels: leaves.map(
      (id) => vendor?.categories.find((c) => c.id === id)?.name ?? '',
    ),
    // 0229: the restaurant types a FOOD shop picked, with the labels it saw on screen. A Mart/Pharma
    // draft keeps the one CategoryLabel above and sends nothing here.
    categoryIds: vendor?.app === 'FOOD' ? rootIds : [],
    categoryLabels:
      vendor?.app === 'FOOD'
        ? rootIds.map((id) => vendor?.categories.find((c) => c.id === id)?.name ?? '')
        : [],
    dietaryMode: vendor?.dietaryMode ?? 'BOTH',
    stateCode: form.stateCode,
    districtCode: form.districtCode,
    pinAddress: vendor?.pinnedAddress ?? '',
    latitude: vendor?.latitude ?? 0,
    longitude: vendor?.longitude ?? 0,
    pinned: typeof vendor?.latitude === 'number' && typeof vendor?.longitude === 'number',
    licenceLabel: licence?.name ?? '',
    licenceNumber: licence?.number ?? '',
    platformFee: vendor?.platformFee ?? '',
    tierCode: tierCode ?? '',
    bankBeneficiary: useAccountBank ? form.bankBeneficiary : vendor.bankBeneficiary,
    bankName: useAccountBank ? form.bankName : vendor.bankName,
    bankAccount: useAccountBank ? form.bankAccountNumber : vendor.bankAccountNumber,
    bankIfsc: useAccountBank ? form.bankIfsc : vendor.bankIfsc,
    photos: {
      shop: (vendor?.shopPhotoUris.length ?? 0) > 0 ? 'captured' : 'missing',
      licence: licence?.uri ? 'captured' : 'missing',
      passbook: passbookUri ? 'captured' : 'missing',
    },
  };
}

/**
 * Rebuild the form from the server mirror (`GET /seller-drafts/me`, 0211). Only the answers the
 * mirror carries come back — the licence/passbook documents never left the phone that captured them,
 * so those slots stay empty and must be re-uploaded before submitting.
 */
function restoreServerDraft(row: SellerDraftRecord): {
  form: FormState;
  vendor: VendorDraft;
  tierCode: string;
} {
  const d = row.details ?? {};
  const app: VendorDraft['app'] = d.category === 'FOOD' || d.category === 'PHARMA' ? d.category : 'MART';
  const leaves =
    d.subCategoryIds && d.subCategoryIds.length > 0
      ? d.subCategoryIds
      : d.subCategoryId
        ? [d.subCategoryId]
        : [];
  const licenceNumber = d.licenceNumber ?? '';
  const vendor: VendorDraft = {
    ...newVendorDraft(app),
    shopName: d.shopName ?? row.shopName ?? '',
    shopPhone: (d.shopPhone ?? '').replace(/\D/g, '').slice(-10),
    sameAsOwnerPhone: d.shopPhoneSameAsOwner === true,
    shopAddress: d.shopAddress ?? '',
    pinnedAddress: d.pinAddress ?? d.shopAddress ?? '',
    categoryId: d.categoryId && d.categoryId !== '' ? d.categoryId : null,
    subCategoryId: leaves[0] ?? null,
    subCategoryIds: leaves,
    // 0229: the restaurant types a stored FOOD draft carried; an older draft keeps an empty set and
    // its one category, which is what the picker then reads.
    categoryIds:
      d.categoryIds && d.categoryIds.length > 0
        ? d.categoryIds
        : d.categoryId && d.categoryId !== ''
          ? [d.categoryId]
          : [],
    dietaryMode: shopDiet(d.dietaryMode),
    latitude: d.pinned && typeof d.latitude === 'number' ? d.latitude : undefined,
    longitude: d.pinned && typeof d.longitude === 'number' ? d.longitude : undefined,
    // The licence number rides on the category's own columns (FSSAI for Mart/Food, drug for Pharma).
    fssaiNumber: app === 'PHARMA' ? '' : licenceNumber,
    drugLicenseNumber: app === 'PHARMA' ? licenceNumber : '',
  };
  return {
    form: {
      ownerName: d.ownerName ?? row.ownerName ?? '',
      gstin: d.gstin ?? '',
      pan: d.pan ?? '',
      businessAddress: d.businessAddress ?? '',
      contactPhone: (d.ownerPhone ?? row.contactPhone ?? '').replace(/\D/g, '').slice(-10),
      contactEmail: d.contactEmail ?? '',
      stateCode: d.stateCode ?? '',
      districtCode: d.districtCode ?? '',
      bankName: d.bankName ?? '',
      bankAccountNumber: d.bankAccount ?? '',
      bankIfsc: d.bankIfsc ?? '',
      bankBeneficiary: d.bankBeneficiary ?? '',
    },
    vendor,
    tierCode: d.tierCode ?? '',
  };
}

/**
 * "Sell with us" — one shop, two steps, in the order of the printed application:
 *   Step 1  Business account: owner, one shop, category, shop photo, shop pin.  →  Next
 *   Step 2  Owner PAN, the category licence, payout bank and passbook.
 *           →  Complete the required steps
 *
 * There is no platform-fee question: the shop is put on the lowest-commission rate card the
 * gateway publishes (`GET /sellers/contract-tiers`). There is also no signature step: no OTP sheet
 * and no tick-box agreements — submitting the application is the applicant's acceptance, and the
 * gateway's required consent flags are sent with it.
 *
 * There are no manual state/district dropdowns: the account state/district are derived from the
 * shop pin (reverse-geocoded region/district matched against `GET /geo/states` and
 * `GET /geo/districts`). GSTIN is optional and unasked; PAN is required.
 */
export function SellerRegistrationScreen({ navigation }: Props) {
  const insets = useSafeAreaInsets();
  const user = useAuthStore((s) => s.user);
  const authPhone = user?.phone ?? '';
  const [phoneCountry, setPhoneCountry] = useState(DEFAULT_COUNTRY);

  const [form, setForm] = useState<FormState>({
    ownerName: user?.name ?? '',
    gstin: '',
    pan: '',
    businessAddress: '',
    contactPhone: authPhone,
    contactEmail: user?.email ?? '',
    stateCode: '',
    districtCode: '',
    bankName: '',
    bankAccountNumber: '',
    bankIfsc: '',
    bankBeneficiary: '',
  });
  const [vendors, setVendors] = useState<VendorDraft[]>(() => [newVendorDraft()]);
  // The category chip starts with nothing selected: the merchant must pick Mart, Food or Pharma
  // explicitly, because the choice decides the licence, the fee floor and the storefront it appears in.
  const [categoryChosen, setCategoryChosen] = useState(false);
  // taxonomy.categories trees per app brand, fetched once per brand (shared by its shops).
  const [categoryTree, setCategoryTree] = useState<Partial<Record<string, Category[]>>>({});
  // True while a brand's tree is in flight, so the picker reads "Loading categories" instead of
  // claiming the taxonomy is empty.
  const [categoryLoading, setCategoryLoading] = useState<Partial<Record<string, boolean>>>({});
  const [passbookUri, setPassbookUri] = useState<string | null>(null);
  const [capture, setCapture] = useState<'passbook' | 'fssai' | 'drug' | 'shop' | null>(null);
  const [captureVendorKey, setCaptureVendorKey] = useState<string | null>(null);
  const [pinTarget, setPinTarget] = useState<string | null>(null);

  const [states, setStates] = useState<GeoState[]>([]);
  const [districts, setDistricts] = useState<DistrictInfo[]>([]);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<SellerApplication | null>(null);
  // 409 conflict from POST /sellers: the shop phone or login email already belongs to an existing
  // shop. Rendered as a structured card with the "Is this a different shop?" recovery instead of a
  // flattened error string.
  const [conflictApp, setConflictApp] = useState<ExistingApplication | null>(null);
  const [recoverField, setRecoverField] = useState<RecoverField | null>(null);
  const shopPhoneRef = useRef<TextInput>(null);
  const emailRef = useRef<TextInput>(null);
  // "Register another category / shop" (0192): an existing ACTIVE or PENDING seller adds a shop for a
  // different Mart root category. The account identity (owner/KYC/bank) is already on file, so the form
  // reopens pre-filled and only the new shop's category, sub-category and details are collected.
  const [addingShop, setAddingShop] = useState(false);
  // Admin-requested document uploads: shown on this screen even while the application is under review.
  const [docRequests, setDocRequests] = useState<SellerDocumentRequest[]>([]);
  const [docRequestCapture, setDocRequestCapture] = useState<SellerDocumentRequest | null>(null);
  const [docRequestBusy, setDocRequestBusy] = useState(false);
  // Cross-session status read: `loadingStatus` holds the form back until GET /sellers/me settles so
  // an existing PENDING/ACTIVE applicant never flashes the onboarding form.
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [submittedApps, setSubmittedApps] = useState<string[]>([]);

  // Contract tier comes from the server catalogue.
  const [tiers, setTiers] = useState<ContractTier[]>([]);
  const [tierCode, setTierCode] = useState<string | null>(null);

  const tierReq = useRef(0);
  const scrollRef = useRef<ScrollView>(null);
  const [step, setStep] = useState<1 | 2>(1);
  const statusCheckedRef = useRef(false);
  // Autosave draft: `draftHydratedRef` blocks the first writes until the stored draft has been read
  // (so the initial empty state never clobbers it); `draftDisabledRef` stops writes once the gate is
  // gone (submitted, or an application already exists on the server).
  const draftHydratedRef = useRef(false);
  const draftDisabledRef = useRef(false);
  // Set when the form was rebuilt from the account's server mirror (no device draft): the licence and
  // passbook files never left the other device, so the merchant is told to capture them again.
  const [serverRestored, setServerRestored] = useState(false);

  const update = (key: keyof FormState) => (value: string) =>
    setForm((prev) => ({ ...prev, [key]: value }));

  // The owner number in E.164 for the selected country. Never truncate to the last 10 digits —
  // that silently mangles non-Indian numbers.
  const phoneE164 = useMemo(
    () => toE164(form.contactPhone, phoneCountry),
    [form.contactPhone, phoneCountry],
  );
  const phoneValid = useMemo(
    () => isValidPhone(form.contactPhone, phoneCountry),
    [form.contactPhone, phoneCountry],
  );

  // Owner number as national digits (the +91 tail). The shop number mirrors it while its tick is on.
  const ownerPhoneDigits = useMemo(
    () => form.contactPhone.replace(/\D/g, '').slice(-10),
    [form.contactPhone],
  );

  const updateVendor = (key: string, patch: Partial<VendorDraft>) =>
    setVendors((prev) => prev.map((v) => (v.key === key ? { ...v, ...patch } : v)));

  /** The shop number is always +91 + national digits, so a paste of `+91 …` or spaces just trims. */
  const updateShopPhone = (key: string, raw: string) =>
    updateVendor(key, { shopPhone: raw.replace(/\D/g, '').slice(0, 10) });

  const clearRecoverField = (field: 'shop_phone' | 'email') => {
    setRecoverField((current) => {
      if (current === null) return current;
      if (current === 'both') return field === 'shop_phone' ? 'email' : 'shop_phone';
      return current === field ? null : current;
    });
  };

  const toggleSameAsOwnerPhone = (shop: VendorDraft) => {
    const same = !shop.sameAsOwnerPhone;
    updateVendor(shop.key, {
      sameAsOwnerPhone: same,
      shopPhone: same ? ownerPhoneDigits : shop.shopPhone,
    });
    if (same) clearRecoverField('shop_phone');
  };

  // Keep the ticked shop number in step with the owner number, including while the owner edits it.
  useEffect(() => {
    setVendors((prev) =>
      prev.some((v) => v.sameAsOwnerPhone && v.shopPhone !== ownerPhoneDigits)
        ? prev.map((v) =>
            v.sameAsOwnerPhone && v.shopPhone !== ownerPhoneDigits
              ? { ...v, shopPhone: ownerPhoneDigits }
              : v,
          )
        : prev,
    );
  }, [ownerPhoneDigits]);

  // "Is this a different shop?" returns to step 1 with the colliding input focused and
  // highlighted, so the merchant changes only that field and keeps everything else on file.
  useEffect(() => {
    if (recoverField === 'shop_phone' || recoverField === 'both') {
      shopPhoneRef.current?.focus();
    } else if (recoverField === 'email') {
      emailRef.current?.focus();
    }
  }, [recoverField, step]);

  // The category pickers read the superadmin-owned taxonomy: one fetch per app brand in use, shared
  // by every shop of that app. A failure leaves the list empty and the pickers disabled with an
  // honest placeholder — categories are never mocked.
  useEffect(() => {
    let cancelled = false;
    for (const app of Array.from(new Set(vendors.map((v) => v.app)))) {
      if (categoryTree[app]) continue;
      setCategoryLoading((prev) => ({ ...prev, [app]: true }));
      gateway
        .fetchCategories(app)
        .then((rows) => {
          if (!cancelled) {
            setCategoryTree((prev) => ({ ...prev, [app]: rows }));
            setCategoryLoading((prev) => ({ ...prev, [app]: false }));
          }
        })
        .catch(() => {
          if (!cancelled) {
            setCategoryTree((prev) => ({ ...prev, [app]: [] }));
            setCategoryLoading((prev) => ({ ...prev, [app]: false }));
          }
        });
    }
    return () => {
      cancelled = true;
    };
  }, [vendors, categoryTree]);

  // Mirror the fetched trees onto their shops (the card reads `vendor.categories`).
  useEffect(() => {
    setVendors((prev) =>
      prev.some((v) => (categoryTree[v.app] ?? []) !== v.categories)
        ? prev.map((v) => ({ ...v, categories: categoryTree[v.app] ?? [] }))
        : prev,
    );
  }, [categoryTree]);

  // A category belongs to one app brand (Mart / Food / Pharma), so switching the app clears both
  // the category and its sub-category, plus the licence, which is issued per category.
  const changeVendorApp = (key: string, app: VendorDraft['app']) => {
    setCategoryChosen(true);
    updateVendor(key, {
      app,
      categoryId: null,
      categoryIds: [],
      subCategoryId: null,
      subCategoryIds: [],
      fssaiNumber: '',
      fssaiUri: null,
      drugLicenseNumber: '',
      drugLicenseUri: null,
    });
  };

  const updateLicence = (key: string, patch: { number?: string; uri?: string | null }) => {
    const vendor = vendors.find((v) => v.key === key);
    if (!vendor) return;
    const licence = licenceFor(vendor);
    updateVendor(
      key,
      licence.slot === 'drug'
        ? {
            drugLicenseNumber: patch.number ?? licence.number,
            drugLicenseUri: patch.uri === undefined ? licence.uri : patch.uri,
          }
        : {
            fssaiNumber: patch.number ?? licence.number,
            fssaiUri: patch.uri === undefined ? licence.uri : patch.uri,
          },
    );
  };

  // Region/district come from the picker's formatted address (reverse geocode joins name, street,
  // revenue district (`adminDistrict`), city, region) with the shop's own coordinates as the
  // fallback. Deriving them from the shops means removing or re-pinning a shop cannot leave them
  // stale — or empty while the form still allows a submit.
  const accountGeo = useMemo(
    () => deriveAccountGeo(vendors, { states, districts }),
    [vendors, states, districts],
  );

  const selectedTier = useMemo(
    () => tiers.find((t) => t.tierCode === tierCode) ?? null,
    [tiers, tierCode],
  );

  const loadTiers = useCallback(() => {
    const req = ++tierReq.current;
    gateway
      .listContractTiers()
      .then((rows) => {
        if (req !== tierReq.current) return;
        setTiers(rows);
        // No rate-card question in the wizard: the shop goes on the lowest-commission card the
        // gateway publishes. The rate stays server-owned and is disclosed in the Terms summary.
        if (rows.length === 0) return;
        const cheapest = rows.reduce((low, t) => (t.commissionPct < low.commissionPct ? t : low));
        setTierCode((current) =>
          current && rows.some((t) => t.tierCode === current) ? current : cheapest.tierCode,
        );
      })
      .catch(() => {
        // Server-only catalogue: never substitute a local rate card. Submit re-fetches it, and
        // validatePayout() then says the rate card could not be loaded instead of submitting blind.
      });
  }, []);

  useEffect(() => {
    const nextState = accountGeo?.stateCode ?? '';
    const nextDistrict = accountGeo?.districtCode ?? '';
    setForm((prev) =>
      prev.stateCode === nextState && prev.districtCode === nextDistrict
        ? prev
        : { ...prev, stateCode: nextState, districtCode: nextDistrict },
    );
  }, [accountGeo]);

  const pinVendor = pinTarget ? vendors.find((v) => v.key === pinTarget) : undefined;
  const pinInitial =
    pinVendor && pinVendor.latitude != null && pinVendor.longitude != null
      ? { latitude: pinVendor.latitude, longitude: pinVendor.longitude }
      : null;

  const handlePin = (key: string, selection: PinSelection) => {
    updateVendor(key, {
      latitude: selection.coordinates.latitude,
      longitude: selection.coordinates.longitude,
      pinnedAddress: selection.address,
    });
    setPinTarget(null);
  };

  useEffect(() => {
    let alive = true;
    gateway
      .getStates()
      .then((rows) => {
        if (alive) setStates(rows);
      })
      .catch(() => {
        // Offline/unauthorized: no state match means submission is blocked with a clear message.
      });
    gateway
      .getDistricts()
      .then((rows) => {
        if (alive) setDistricts(rows);
      })
      .catch(() => {
        // Offline/unauthorized: district remains empty; the server accepts a missing district.
      });
    loadTiers();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Cross-session application status. A fresh app open has no submit response, so ask the server
  // "what is my application?" via GET /sellers/me. 404 means NOT_APPLIED (form); offline/other
  // failures also fall back to the form (submit surfaces its own honest error).
  useEffect(() => {
    if (statusCheckedRef.current) return;
    statusCheckedRef.current = true;
    let alive = true;
    gateway
      .getMySellerApplication()
      .then((app) => {
        if (!alive) return;
        setResult(app);
        const status = (app?.status ?? '').toUpperCase();
        // An application already on the server makes the local draft meaningless — drop it so a
        // later open never restores a stale form underneath the review screen.
        if (status === 'PENDING_REVIEW' || status === 'ACTIVE') {
          draftDisabledRef.current = true;
          void clearSellerDraft(user?.id ?? '');
        }
      })
      .catch((err) => {
        // 404 = no seller row for this account. After an admin purge that is the new truth, so drop
        // the draft and the last-open vendor instead of letting a stale seller shell reopen them.
        if (err instanceof GatewayHttpError && err.status === 404) {
          if (alive) setResult(null);
          void clearSellerCaches(user?.id ?? '');
          return;
        }
        // Offline or a transient failure: keep the onboarding form and its draft.
      })
      .finally(() => {
        if (alive) setLoadingStatus(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  // Admin-requested document uploads. Loaded even for an application already under review, because
  // the applicant fulfils these from this same screen. It re-runs once `result.sellerId` lands: a
  // landing-page submission is claimed during getMySellerApplication (0197), so the first call can
  // legitimately answer before the application exists on this account.
  useEffect(() => {
    let alive = true;
    gateway
      .listMyDocumentRequests()
      .then((rows) => {
        if (alive) setDocRequests(rows);
      })
      .catch(() => {
        // No application / offline: nothing to show, the normal status flow still runs.
      });
    return () => {
      alive = false;
    };
  }, [result?.sellerId]);

  // Upload the file the applicant picked for a pending document request, then mark it fulfilled.
  const fulfillDocumentRequest = async (request: SellerDocumentRequest, uri: string) => {
    if (docRequestBusy) return;
    setDocRequestBusy(true);
    setError(null);
    try {
      const ownerId = result?.sellerId ? `seller-${result.sellerId}` : `seller-${user?.id ?? 'pending'}`;
      const upload = await gateway.uploadSellerDocument(uri, ownerId);
      await gateway.fulfillDocumentRequest(request.requestId, {
        fileKey: upload.key,
        assetId: upload.assetId,
      });
      setDocRequests((prev) => prev.filter((r) => r.requestId !== request.requestId));
      setDocRequestCapture(null);
      // Refresh so the underlying application reflects the new document.
      gateway.getMySellerApplication().then(setResult).catch(() => {});
    } catch (err) {
      setError(describeSubmitError(err));
    } finally {
      setDocRequestBusy(false);
    }
  };

  // Restore a locally autosaved draft on open (per account). This runs regardless of the server
  // status check; if the account already has an in-flight/active application, the status effect
  // below clears the draft and disables further autosaves. Keyed on `user?.id` so a session that
  // hydrates a tick after mount still restores the correct account's draft (never another's).
  useEffect(() => {
    const userKey = user?.id ?? '';
    let alive = true;
    void readSellerDraft(userKey)
      .then((draft) => {
        if (!alive || draftDisabledRef.current) return;
        if (!draft) {
          // No draft on this device: restore the account's server mirror, so a reinstall or a
          // second phone continues the application instead of starting over. Only the answers the
          // mirror carries come back (identity, contact, PAN/GSTIN, bank, licence number, the
          // picked category + leaves and the diet); the files themselves never left the device, so
          // the licence/passbook documents still have to be uploaded again.
          if (!user) return;
          void gateway
            .getSellerDraft()
            .then((row) => {
              if (!alive || !row || draftDisabledRef.current) return;
              const restored = restoreServerDraft(row);
              setForm((prev) => ({ ...prev, ...restored.form }));
              setVendors([restored.vendor]);
              setCategoryChosen(Boolean(restored.vendor.categoryId));
              setTierCode(restored.tierCode);
              setServerRestored(true);
            })
            .catch(() => {
              // Offline or the mirror is unavailable: the form simply starts empty.
            });
          return;
        }
        setForm((prev) => ({ ...prev, ...draft.form }));
        if (draft.phoneCountry) setPhoneCountry(draft.phoneCountry);
        // One shop per application: an older multi-shop draft restores its first shop only.
        const restored = draft.vendors.length > 0 ? [restoreVendor(draft.vendors[0])] : [newVendorDraft()];
        setVendors(restored);
        // A restored draft already carries the merchant's category choice; a fresh one has none.
        if (draft.vendors.length > 0) setCategoryChosen(true);
        setPassbookUri(draft.passbookUri);
        setTierCode(draft.tierCode);
      })
      .finally(() => {
        if (alive) draftHydratedRef.current = true;
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);

  // Autosave the draft on every change (debounced). No separate Save button: the form is always
  // persisted, and an emptied form removes its draft. Never writes while submitting or once the
  // gate is gone.
  const latestDraftRef = useRef<{
    userKey: string;
    draft: SellerDraft;
    mirror: { ownerName: string; contactPhone: string; shopName: string; step: number; details: SellerDraftDetails };
  } | null>(null);
  useEffect(() => {
    if (!draftHydratedRef.current || draftDisabledRef.current || submitting) return;
    const userKey = user?.id ?? '';
    const draft = buildDraft({
      form,
      vendors,
      passbookUri,
      tierCode,
      phoneCountry,
    });
    const mirror = {
      ownerName: form.ownerName,
      contactPhone: form.contactPhone,
      shopName: vendors[0]?.shopName ?? '',
      step,
      details: mirrorDraftDetails({ form, vendor: vendors[0], passbookUri, tierCode, phoneCountry }),
    };
    latestDraftRef.current = { userKey, draft, mirror };
    const timer = setTimeout(() => {
      if (draftDisabledRef.current) return;
      const filled = hasDraftContent(draft);
      if (filled) void writeSellerDraft(userKey, draft);
      else void clearSellerDraft(userKey);
      // Mirror the whole form to the gateway so the superadmin console shows the application as the
      // merchant typed it, in the same layout, updated within the debounce of their last keystroke.
      // Anonymous visitors have no row to attach it to; attachment bytes never leave the device.
      if (!user) return;
      if (filled) {
        void gateway.saveSellerDraft(mirror).catch(() => {});
      } else {
        void gateway.clearSellerDraft().catch(() => {});
      }
    }, 600);
    return () => clearTimeout(timer);
  }, [
    form,
    vendors,
    passbookUri,
    tierCode,
    phoneCountry,
    submitting,
    step,
    user,
    user?.id,
  ]);

  // Flush the newest draft when the screen unmounts, so backing out inside the debounce window (or
  // right after a capture) never loses the last edit.
  useEffect(() => {
    return () => {
      const latest = latestDraftRef.current;
      if (!latest || draftDisabledRef.current) return;
      if (hasDraftContent(latest.draft)) {
        void writeSellerDraft(latest.userKey, latest.draft);
        // Back-press before the debounce fires still reaches the console.
        if (latest.userKey) void gateway.saveSellerDraft(latest.mirror).catch(() => {});
      }
    };
  }, []);

  const shop = vendors[0];

  // The category + sub-category pickers read the same server-owned tree the admin console writes.
  // `category` lists only root rows; `subCategory` lists the picked root's active direct children —
  // the 0192 store binding requires a root plus one of its children, not a deeper descendant.
  const categoryOptions = useMemo<SelectOption<string>[]>(
    () =>
      (categoryTree[shop.app] ?? [])
        .filter((category) => !category.parentId && category.isActive)
        .map((category) => ({ value: category.id, label: category.name })),
    [categoryTree, shop.app],
  );
  const subCategoryOptions = useMemo<SelectOption<string>[]>(
    () =>
      !shop.categoryId
        ? []
        : (categoryTree[shop.app] ?? [])
            .filter((category) => category.isActive && category.parentId === shop.categoryId)
            .map((category) => ({ value: category.id, label: category.name })),
    [categoryTree, shop.app, shop.categoryId],
  );
  const categoriesLoading = categoryLoading[shop.app] === true;

  // 0211: a shop may sell under several leaves of the one root it picked. The picker's own state
  // (which shop's menu is open, the search text) is screen-local; the picks live on the draft, with
  // `subCategoryId` mirroring the first leaf so every older read keeps working.
  const [leafMenuFor, setLeafMenuFor] = useState<string | null>(null);
  const [leafQuery, setLeafQuery] = useState('');
  const pickedLeaves =
    shop.subCategoryIds.length > 0
      ? shop.subCategoryIds
      : shop.subCategoryId
        ? [shop.subCategoryId]
        : [];
  const allLeavesPicked =
    subCategoryOptions.length > 0 && pickedLeaves.length === subCategoryOptions.length;
  const leafHint = !shop.categoryId
    ? 'Pick a category first'
    : categoriesLoading
      ? 'Loading sub-categories…'
      : subCategoryOptions.length === 0
        ? `No sub-categories under this ${shop.app === 'FOOD' ? 'restaurant type' : 'category'}`
        : 'Pick every sub-category this shop sells — or “All” for the whole category';
  const toggleLeaf = (target: VendorDraft, id: string, on: boolean) => {
    const current =
      target.subCategoryIds.length > 0
        ? target.subCategoryIds
        : target.subCategoryId
          ? [target.subCategoryId]
          : [];
    const next = (on ? [...current, id] : current.filter((leaf) => leaf !== id)).filter(
      (leaf, index, all) => all.indexOf(leaf) === index,
    );
    updateVendor(target.key, { subCategoryIds: next, subCategoryId: next[0] ?? null });
  };
  const toggleAllLeaves = (target: VendorDraft, on: boolean) => {
    const ids = on ? subCategoryOptions.map((option) => option.value) : [];
    updateVendor(target.key, { subCategoryIds: ids, subCategoryId: ids[0] ?? null });
  };

  // 0229: a FOOD shop sells under several RESTAURANT TYPES (roots) instead and picks no leaf. The
  // same picker pattern (open menu, search, "All") reads the root list for Food; the leaf picker
  // above stays a Mart/Pharma picker and is hidden for Food.
  const [rootMenuFor, setRootMenuFor] = useState<string | null>(null);
  const [rootQuery, setRootQuery] = useState('');
  const pickedCategories =
    shop.categoryIds.length > 0
      ? shop.categoryIds
      : shop.categoryId
        ? [shop.categoryId]
        : [];
  const allCategoriesPicked =
    categoryOptions.length > 0 && pickedCategories.length === categoryOptions.length;
  const rootHint = categoriesLoading
    ? 'Loading restaurant types…'
    : categoryOptions.length === 0
      ? `No restaurant types published for ${shop.app}`
      : 'Pick every restaurant type this shop sells — or “All” to cover them all';
  const toggleCategory = (target: VendorDraft, id: string, on: boolean) => {
    const current =
      target.categoryIds.length > 0
        ? target.categoryIds
        : target.categoryId
          ? [target.categoryId]
          : [];
    const next = (on ? [...current, id] : current.filter((pick) => pick !== id)).filter(
      (pick, index, all) => all.indexOf(pick) === index,
    );
    updateVendor(target.key, { categoryIds: next, categoryId: next[0] ?? null });
  };
  const toggleAllCategories = (target: VendorDraft, on: boolean) => {
    const ids = on ? categoryOptions.map((option) => option.value) : [];
    updateVendor(target.key, { categoryIds: ids, categoryId: ids[0] ?? null });
  };

  // Step 1 — who they are and the one shop. Stops the wizard at the business-account sheet.
  const validateBusiness = (): string | null => {
    const required: [string, string][] = [
      [form.ownerName, 'owner name'],
      [form.contactPhone, 'owner number'],
      [shop.shopName, 'shop name'],
      [shop.shopPhone, 'shop number'],
      [form.contactEmail, 'contact email'],
      [shop.shopAddress, 'shop address'],
    ];
    const missing = required.filter(([, value]) => !value.trim()).map(([label]) => label);
    if (missing.length > 0) return `Please fill in: ${missing.join(', ')}.`;
    if (!categoryChosen) return 'Choose where to sell — Mart, Food or Pharma.';
    // 0229: a FOOD shop picks several restaurant types and no leaf; the leaf rule is Mart/Pharma's.
    if (shop.app === 'FOOD') {
      if (pickedCategories.length === 0) {
        return 'Pick at least one restaurant type this shop sells.';
      }
    } else {
      if (!shop.categoryId) return 'Pick the shop’s category.';
      if (!shop.subCategoryId && shop.subCategoryIds.length === 0) {
        return 'Pick the shop’s sub-category (one or more).';
      }
    }
    if (!phoneValid) return 'Enter a valid owner number for the selected country.';
    if (!isValidPhone(shop.shopPhone, DEFAULT_COUNTRY)) {
      return 'Enter a valid 10-digit shop number.';
    }
    if (!/^\S+@\S+\.\S+$/.test(form.contactEmail.trim())) return 'Enter a valid contact email.';
    if (shop.shopPhotoUris.length === 0) {
      return 'Add a shop photo — customers see it, and an admin cannot review a shop without one.';
    }
    if (shop.latitude == null || shop.longitude == null) {
      return 'Pin the shop on the map so its location is shared with Faazio and customers.';
    }
    return null;
  };

  // Step 2 — licence, payout bank and passbook. 0233: another shop under the same owner number is
  // its own seller account with its own payouts, so EVERY application carries the account bank and
  // passbook (the 0192 "added shop rides on the reviewed account" shortcut is gone).
  const validatePayout = (): string | null => {
    if (!form.pan.trim()) return 'Enter the owner PAN number.';
    if (!/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(form.pan.trim().toUpperCase())) {
      return 'Enter a valid PAN (10 characters, e.g. ABCDE1234F).';
    }
    const licence = licenceFor(shop);
    if (licence.required && !licence.number.trim()) return `Enter the ${licence.name} number.`;
    if (licence.required && !licence.uri) return `Capture the ${licence.name} document.`;
    if (licence.number.trim() && !licence.uri) return `Capture the ${licence.name} document.`;
    if (!licence.number.trim() && licence.uri && licence.required) {
      return `Enter the ${licence.name} number.`;
    }
    const required: [string, string][] = [
      [form.bankBeneficiary, 'beneficiary name'],
      [form.bankName, 'bank name'],
      [form.bankAccountNumber, 'bank account number'],
      [form.bankIfsc, 'IFSC code'],
    ];
    const missing = required.filter(([, value]) => !value.trim()).map(([label]) => label);
    if (missing.length > 0) return `Please fill in: ${missing.join(', ')}.`;
    const accountDigits = form.bankAccountNumber.replace(/\D/g, '');
    if (accountDigits.length < 6 || accountDigits.length > 20) {
      return 'Bank account number must be 6–20 digits (digits only).';
    }
    if (form.bankIfsc.trim().length !== 11) return 'IFSC must be 11 characters.';
    if (!passbookUri) return 'Capture your bank passbook photo.';
    if (!tierCode || !selectedTier) {
      return 'Could not load the rate card. Reconnect and try again.';
    }
    if (!/^[A-Z]{2}$/.test(form.stateCode.trim().toUpperCase())) {
      return 'Pin the shop on the map in Tamil Nadu / Puducherry so the state and district can be set.';
    }
    if (!form.districtCode.trim()) {
      // The gateway rejects a seller without a district code, so say so here — with the fix — instead
      // of letting "district is required" come back from the server.
      return 'We could not match the shop pin to a Faazio district. Open the shop location, search the shop address and pick the suggestion (or pin it inside the town), then submit again.';
    }
    return null;
  };

  const validate = (): string | null => validateBusiness() ?? validatePayout();

  const submit = async () => {
    if (submitting) return;
    const problem = validate();
    if (problem) {
      // The rate card loads in the background now; if that fetch failed, ask for it again so the
      // next press can go through instead of leaving the applicant stuck.
      if (!tierCode) loadTiers();
      setError(problem);
      // A step-2 problem on a hidden sheet is invisible: bring the sheet the problem belongs to back.
      if (!validateBusiness()) setStep(2);
      return;
    }
    setError(null);
    setSubmitting(true);
    const ownerId = user?.id ? `seller-${user.id}` : 'seller-pending';
    try {
      const passbook = await gateway.uploadSellerDocument(passbookUri!, ownerId);
      const v = shop;
      const licence = licenceFor(v);
      // The licence slot is per category: FSSAI and the Mart registration certificate share the
      // vendor FSSAI columns (the only generic licence columns on the table), Pharma uses the drug
      // columns. The gateway validates FSSAI format only for a Food shop.
      const licenceUpload = licence.uri
        ? await gateway.uploadSellerDocument(licence.uri, ownerId)
        : undefined;
      // Shop photos go through /media/avif one at a time: each is a server-side AVIF conversion, and
      // parallel encodes oversubscribe the CPU. Sequential is slower but reliable.
      const shopPhotoIds: string[] = [];
      for (const uri of v.shopPhotoUris) {
        shopPhotoIds.push((await gateway.uploadShopPhoto(uri)).assetId);
      }
      const isPharma = v.app === 'PHARMA';
      const vendorPayload: SellerApplicationInput['vendors'] = [
        {
          name: v.shopName.trim(),
          app: v.app,
          categoryId: v.categoryId ?? undefined,
          subCategoryId: v.subCategoryId ?? undefined,
          // 0211: the whole leaf set travels with the single field, so the gateway stores both and
          // keeps seller_subcategory_id as the first element.
          subCategoryIds:
            v.subCategoryIds.length > 0
              ? v.subCategoryIds
              : v.subCategoryId
                ? [v.subCategoryId]
                : undefined,
          // 0229: a FOOD shop sends every restaurant type it picked, with the single field mirroring
          // the first one. Mart/Pharma keep the one category with its leaves and send no set.
          categoryIds:
            v.app === 'FOOD'
              ? v.categoryIds.length > 0
                ? v.categoryIds
                : v.categoryId
                  ? [v.categoryId]
                  : undefined
              : undefined,
          dietaryMode: v.dietaryMode,
          platformFeePct: selectedTier?.commissionPct ?? Number(v.platformFee),
          // The pin's reverse-geocoded address is the complete one (house → pin code); a typed
          // address is only the fallback, so admins read the full address without a map call.
          address: v.pinnedAddress.trim() || v.shopAddress.trim(),
          phone: toE164(v.shopPhone, DEFAULT_COUNTRY),
          latitude: v.latitude,
          longitude: v.longitude,
          fssaiNumber: !isPharma ? licence.number.trim() || undefined : undefined,
          fssaiFileKey: !isPharma ? licenceUpload?.key : undefined,
          fssaiAssetId: !isPharma ? licenceUpload?.assetId : undefined,
          drugLicenseNumber: isPharma ? licence.number.trim() || undefined : undefined,
          drugLicenseFileKey: isPharma ? licenceUpload?.key : undefined,
          drugLicenseAssetId: isPharma ? licenceUpload?.assetId : undefined,
          shopPhotoIds,
        },
      ];
      const res = await gateway.submitSellerApplication({
        // One shop means the account identity is the shop's identity: no separate business-name or
        // address fields, and GSTIN stays optional (small/unregistered shops) and unasked here.
        ownerName: form.ownerName.trim(),
        gstin: form.gstin.trim().toUpperCase(),
        pan: form.pan.trim().toUpperCase(),
        businessAddress: v.shopAddress.trim(),
        contactPhone: phoneE164,
        contactEmail: form.contactEmail.trim(),
        stateCode: form.stateCode.trim().toUpperCase(),
        districtCode: form.districtCode || undefined,
        latitude: accountGeo?.latitude,
        longitude: accountGeo?.longitude,
        vendors: vendorPayload,
        bankName: form.bankName.trim(),
        bankAccountNumber: form.bankAccountNumber.replace(/\D/g, ''),
        bankIfsc: form.bankIfsc.trim().toUpperCase(),
        bankBeneficiary: form.bankBeneficiary.trim(),
        passbookFileKey: passbook?.key ?? '',
        passbookAssetId: passbook?.assetId,
        // The gateway requires a signature/consent record on every application. The app no longer
        // collects them separately: submitting this form is the applicant's acceptance.
        otpVerified: true,
        contractTier: tierCode!,
        termsAccepted: true,
        partnerAgreementAccepted: true,
        ipLicenseGranted: true,
      });
      setResult(res);
      setConflictApp(null);
      setRecoverField(null);
      setAddingShop(false);
      setSubmittedApps(vendorPayload.map((item) => item.app).filter(Boolean));
      // The application is on the server now — the local autosaved draft is no longer needed.
      draftDisabledRef.current = true;
      void clearSellerDraft(user?.id ?? '');
      void gateway.clearSellerDraft().catch(() => {});
    } catch (err) {
      // A shop photo the gateway cannot claim is a dead reference: emptying the field is the one
      // step that makes the retry work, so the merchant re-captures the photo instead of
      // resubmitting the same files that will fail again.
      if (err instanceof GatewayHttpError && err.code === 'shop_photo_unavailable') {
        updateVendor(shop.key, { shopPhotoUris: [] });
      }
      // A 409 naming an existing shop (shop phone or login email already registered) shows the
      // structured conflict card with the "Is this a different shop?" recovery; the form state
      // stays intact underneath it.
      if (err instanceof GatewayHttpError && err.status === 409 && err.conflict) {
        setConflictApp(err.conflict);
        setRecoverField(null);
        setError(null);
        return;
      }
      setError(describeSubmitError(err));
    } finally {
      setSubmitting(false);
    }
  };

  const nextStep = () => {
    const problem = validateBusiness();
    if (problem) {
      setError(problem);
      return;
    }
    setError(null);
    setStep(2);
    scrollRef.current?.scrollTo({ y: 0, animated: true });
  };

  // Status-derived UI. `result` comes from GET /sellers/me on mount or from the submit response;
  // rejected/suspended (and any unexpected status) fall back to the form (with a notice) so the
  // applicant is never left on a blank screen.
  const applicationStatus = (result?.status ?? 'NOT_APPLIED').toUpperCase();
  const isUnderReview = applicationStatus === 'PENDING_REVIEW';
  const isActiveSeller = applicationStatus === 'ACTIVE';
  // Every shop this account already holds, with the Mart category it is bound to (0192). The applicant
  // sees them above the "register another category" action, so a second registration is a choice, not
  // a guess about why the same category would be refused.
  const myShops = useMemo(
    () =>
      (result?.vendors ?? []).map((v) => ({
        key: v.id,
        name: v.name,
        app: v.app,
        category: v.sellerCategoryName ?? v.sellerCategoryId ?? '',
        subCategory: v.sellerSubCategoryName ?? '',
        live: v.isLive,
        feePct: v.platformFeePct,
      })),
    [result],
  );
  // An approved shop and a shop still waiting are different jobs: live shops can take a change
  // request today, a waiting shop needs the outcome first. Keep them in separate labeled sections.
  const liveShops = useMemo(() => myShops.filter((shop) => shop.live), [myShops]);
  const waitingShops = useMemo(() => myShops.filter((shop) => !shop.live), [myShops]);
  // 0233: another shop under the same owner number is a full, separate seller account — its own
  // shop phone, its own contact email (the portal login), its own bank and passbook. The form
  // reopens with the owner details carried over and the account-specific answers cleared.
  const startAnotherShop = () => {
    const r = result;
    if (!r) return;
    setForm((prev) => ({
      ...prev,
      ownerName: r.ownerName || prev.ownerName,
      gstin: r.gstin || prev.gstin,
      pan: r.pan || prev.pan,
      businessAddress: r.businessAddress || prev.businessAddress,
      contactPhone: r.contactPhone || prev.contactPhone,
      // A second account needs its own login email: the first account's email is taken.
      contactEmail: '',
      stateCode: r.stateCode || prev.stateCode,
      districtCode: r.districtCode || prev.districtCode,
    }));
    setVendors((prev) => {
      const app = prev[0]?.app ?? 'MART';
      const fresh = newVendorDraft();
      return [
        {
          ...fresh,
          key: prev[0]?.key ?? fresh.key,
          app,
          // The shop phone must be one no other shop uses, so the owner number cannot be copied in.
          sameAsOwnerPhone: false,
        },
      ];
    });
    setConflictApp(null);
    setRecoverField(null);
    setAddingShop(true);
    setStep(1);
    setError(null);
    scrollRef.current?.scrollTo({ y: 0, animated: true });
  };

  // The "Is this a different shop?" recovery: keep the owner details, KYC, bank and passbook,
  // clear only the colliding shop phone and/or login email, and return to step 1 with that input
  // focused and highlighted.
  const recoverDifferentShop = () => {
    const conflict = conflictApp;
    if (!conflict) return;
    const matched = conflict.matchedField;
    const clearShopPhone = matched === 'shop_phone' || matched === 'both' || matched === '';
    const clearEmail = matched === 'email' || matched === 'login_email' || matched === 'both';
    if (clearEmail) {
      setForm((prev) => ({ ...prev, contactEmail: '' }));
    }
    if (clearShopPhone) {
      setVendors((prev) =>
        prev.map((v, index) =>
          index === 0 ? { ...v, shopPhone: '', sameAsOwnerPhone: false } : v,
        ),
      );
    }
    setConflictApp(null);
    setRecoverField(clearShopPhone && clearEmail ? 'both' : clearEmail ? 'email' : 'shop_phone');
    setError(null);
    setStep(1);
    scrollRef.current?.scrollTo({ y: 0, animated: true });
  };

  // "View my existing shop": when the conflict is the shopper's own application (GET
  // /sellers/me already returned it), dismiss the card and show the shop/status screen.
  const viewExistingShop = () => {
    setConflictApp(null);
    setRecoverField(null);
    setError(null);
    scrollRef.current?.scrollTo({ y: 0, animated: true });
  };
  // Prefer the full vendor list when the detail is loaded; otherwise the server's vendorApps
  // rollup (returned by POST /sellers and GET /sellers/me), and only finally the local submit
  // selection. A cross-session fetch echoes the rollup, so it must not fall back to the empty draft.
  const displayedApps = (
    result?.vendors?.map((v) => v.app) ??
    result?.vendorApps ??
    submittedApps
  ).filter(Boolean);

  // Shops already on this account, split so an approved shop is never mixed with one still
  // waiting (0192). Each row states its status; the platform fee is admin-set and there is no
  // seller fee-request action.
  const renderShopRow = (shop: (typeof myShops)[number]) => (
    <View key={shop.key} style={styles.shopRow}>
      <View style={styles.shopRowCopy}>
        <AppText style={styles.shopRowName} numberOfLines={2}>
          {shop.name}
        </AppText>
        <AppText style={styles.shopRowMeta} numberOfLines={2}>
          {[shop.category, shop.subCategory].filter(Boolean).join(' › ') || shop.app}
        </AppText>
      </View>
      <View style={styles.shopRowEnd}>
        <AppText style={[styles.shopRowState, shop.live ? styles.shopRowStateLive : null]}>
          {shop.live ? 'Live' : 'Under review'}
        </AppText>
      </View>
    </View>
  );

  const shopsSummary =
    myShops.length > 0 ? (
      <View style={styles.shopList}>
        {liveShops.length > 0 ? (
          <View style={styles.shopSection}>
            <View style={styles.shopSectionHead}>
              <AppText style={styles.shopSectionTitle}>Active shops</AppText>
              <AppText style={styles.shopSectionCount}>{liveShops.length}</AppText>
            </View>
            {liveShops.map(renderShopRow)}
            <AppText style={styles.shopSectionNote}>
              A change request goes to a district admin. Your shop keeps selling while it is
              reviewed.
            </AppText>
          </View>
        ) : null}
        {waitingShops.length > 0 ? (
          <View style={styles.shopSection}>
            <View style={styles.shopSectionHead}>
              <AppText style={styles.shopSectionTitle}>Under review</AppText>
              <AppText style={styles.shopSectionCount}>{waitingShops.length}</AppText>
            </View>
            {waitingShops.map(renderShopRow)}
            <AppText style={styles.shopSectionNote}>
              These shops go live once Faazio approves them. Change requests open after approval.
            </AppText>
          </View>
        ) : null}
      </View>
    ) : null;

  const addShopAction = (
    <View style={styles.addShopBlock}>
      <TouchableOpacity
        style={styles.addShopBtn}
        onPress={startAnotherShop}
        activeOpacity={0.9}
        accessibilityRole="button"
        accessibilityLabel="Register another shop"
      >
        <AppText style={styles.addShopText}>Register another shop</AppText>
      </TouchableOpacity>
      <AppText style={styles.addShopNote}>
        Each shop is its own seller account with its own shop number, contact email, login and
        payouts. Registering another keeps your live shops running while the new one is reviewed.
      </AppText>
    </View>
  );

  const handleDownloadSellerApp = useCallback(() => {
    const androidUrl =
      'https://play.google.com/store/apps/details?id=com.faazio.sellerpartner';
    void Linking.openURL(androidUrl).catch(() => {
      Alert.alert('Unable to open', 'Could not open the Play Store link.');
    });
  }, []);

  const licence = licenceFor(shop);
  // The application as the gateway stored it: the under-review card lists these rows so the
  // merchant sees what was submitted, and the rejected card names the fields left blank.
  const submittedRows = submittedSummary(result);
  const rejectionChecks = submissionChecks(result);
  // The portal keeps the licence on the store page and PAN/bank on the profile page; land the
  // applicant on the page that edits the first failing field.
  const portalEditUrl = `${WEB_PORTAL_URL}/login?next=${encodeURIComponent(
    portalEditPath(result),
  )}`;

  const handleOpenPortalEditor = useCallback(() => {
    void openTrustedUrl(portalEditUrl).then((opened) => {
      if (!opened) {
        Alert.alert('Unable to open', 'Could not open the seller portal link.');
      }
    });
  }, [portalEditUrl]);

  const conflictMatched = conflictApp?.matchedField ?? '';
  const conflictEmail = conflictMatched === 'email' || conflictMatched === 'login_email';
  const conflictBoth = conflictMatched === 'both';
  const conflictTitle = conflictEmail
    ? 'Email already registered'
    : conflictBoth
      ? 'Shop phone and email already registered'
      : 'Shop phone already registered';
  const conflictShopValue = conflictApp?.maskedPhone || shop?.shopPhone || '';
  const conflictValue = conflictBoth
    ? [conflictShopValue, form.contactEmail].filter(Boolean).join(' · ')
    : conflictEmail
      ? form.contactEmail || 'the email you entered'
      : conflictShopValue || 'the shop number you entered';
  const conflictStatus =
    (conflictApp?.status ?? '').toUpperCase() === 'ACTIVE'
      ? 'Active'
      : (conflictApp?.status ?? '').toUpperCase() === 'SUSPENDED'
        ? 'Suspended'
        : 'Under review';
  // True when the conflict names the merchant's own application (GET /sellers/me already holds it):
  // the secondary action then returns to the existing shop/status screen.
  const conflictOwnShop =
    !!conflictApp?.existingSellerId && conflictApp.existingSellerId === result?.sellerId;

  return (
    <View style={styles.container}>
      <View style={[styles.header, { paddingTop: insets.top + vs(8) }]}>
        <TouchableOpacity
          onPress={() => navigation.goBack()}
          style={styles.backButton}
          activeOpacity={0.7}
          accessibilityRole="button"
          accessibilityLabel="Go back"
        >
          <ChevronLeft size={ms(26)} color={neutral.ink} strokeWidth={2.2} />
        </TouchableOpacity>
        <AppText style={styles.headerTitle}>Sell with us</AppText>
        <View style={{ width: 44 }} />
      </View>

      <ScrollView
        ref={scrollRef}
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
        bounces={false}
        keyboardShouldPersistTaps="handled"
      >
        {applicationStatus === 'REJECTED' ? (
          <View style={styles.statusNoticeCard}>
            <AppText style={styles.statusNoticeTitle}>Application not approved</AppText>
            <AppText style={styles.statusNoticeBody}>
              {result?.rejectionReason?.trim() ||
                'Please review your details below and submit again.'}
            </AppText>
            {result?.complianceNote?.trim() ? (
              <AppText style={styles.statusNoticeNote}>
                {`Verification note: ${result.complianceNote.trim()}`}
              </AppText>
            ) : null}
            {rejectionChecks.length > 0 ? (
              <View style={styles.reviewCheckList}>
                <AppText style={styles.reviewCheckHeading}>What to fix</AppText>
                {rejectionChecks.map((check) => (
                  <View key={check.key} style={styles.reviewCheckRow}>
                    <AlertCircle size={ms(14)} color={semantic.danger} strokeWidth={2.4} />
                    <View style={styles.reviewCheckCopy}>
                      <AppText style={styles.reviewCheckKey}>{check.key}</AppText>
                      <AppText style={styles.reviewCheckHint}>{check.hint}</AppText>
                    </View>
                  </View>
                ))}
              </View>
            ) : null}
            <TouchableOpacity
              style={styles.portalEditBtn}
              activeOpacity={0.9}
              onPress={() => scrollRef.current?.scrollToEnd({ animated: true })}
              accessibilityRole="button"
              accessibilityLabel="Edit the fields below and resubmit this application"
            >
              <AppText style={styles.portalEditText}>Edit and resubmit in this app</AppText>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.portalEditLink}
              activeOpacity={0.8}
              onPress={handleOpenPortalEditor}
              accessibilityRole="button"
              accessibilityLabel="Fix these details in the seller portal"
            >
              <AppText style={styles.portalEditNote}>
                Already have a seller portal login? Fix these details in the portal
              </AppText>
              <ExternalLink size={ms(13)} color={neutral.inkMuted} strokeWidth={2.2} />
            </TouchableOpacity>
          </View>
        ) : applicationStatus === 'SUSPENDED' ? (
          <View style={styles.statusNoticeCard}>
            <AppText style={styles.statusNoticeTitle}>Seller account suspended</AppText>
            <AppText style={styles.statusNoticeBody}>
              Contact Faazio support to restore your seller account.
            </AppText>
          </View>
        ) : applicationStatus === 'INQUIRY' ? (
          // An enquiry saved before the merchant finished onboarding (the legacy landing-page lead
          // shape). It must not look like a blank registration: the form below completes the same row.
          <View style={styles.statusNoticeCard}>
            <AppText style={styles.statusNoticeTitle}>Your enquiry is saved</AppText>
            <AppText style={styles.statusNoticeBody}>
              Finish the shop details below to send your seller application for review.
            </AppText>
          </View>
        ) : applicationStatus === 'PENDING_DELETION' ? (
          <View style={styles.statusNoticeCard}>
            <AppText style={styles.statusNoticeTitle}>This application is being closed</AppText>
            <AppText style={styles.statusNoticeBody}>
              Contact Faazio support if you did not ask to close your seller account.
            </AppText>
          </View>
        ) : null}

        {docRequests.length > 0
          ? docRequests.map((request) => (
              <View key={request.requestId} style={styles.docRequestCard}>
                <AppText style={styles.docRequestTitle}>
                  {`Faazio has requested you to upload your ${DOC_REQUEST_LABELS[request.docType] ?? 'document'}.`}
                </AppText>
                {request.note ? (
                  <AppText style={styles.docRequestNote}>{request.note}</AppText>
                ) : null}
                <TouchableOpacity
                  style={styles.docRequestBtn}
                  activeOpacity={0.9}
                  onPress={() => {
                    setError(null);
                    setDocRequestCapture(request);
                  }}
                  disabled={docRequestBusy}
                  accessibilityRole="button"
                  accessibilityLabel={`Upload ${DOC_REQUEST_LABELS[request.docType] ?? 'document'}`}
                >
                  {docRequestBusy && docRequestCapture?.requestId === request.requestId ? (
                    <ActivityIndicator size="small" color={parentRamp.onBase} />
                  ) : (
                    <AppText style={styles.docRequestBtnText}>Capture &amp; upload</AppText>
                  )}
                </TouchableOpacity>
              </View>
            ))
          : null}

        {loadingStatus ? (
          <View style={styles.statusLoading}>
            <ActivityIndicator color={parentRamp.base} />
          </View>
        ) : conflictApp ? (
          <View style={styles.conflictCard}>
            <View style={styles.conflictHead}>
              <AlertCircle size={ms(20)} color={semantic.warning} strokeWidth={2.2} />
              <AppText style={styles.conflictTitle}>{conflictTitle}</AppText>
            </View>
            <View style={styles.conflictPill}>
              <AppText style={styles.conflictValue} numberOfLines={2}>
                {conflictValue}
              </AppText>
              {conflictApp.businessName ? (
                <AppText style={styles.conflictShop} numberOfLines={1}>
                  {conflictApp.businessName}
                </AppText>
              ) : null}
              <AppText style={styles.conflictBadge}>{conflictStatus}</AppText>
            </View>
            <AppText style={styles.conflictGuidance}>
              Your owner number can own multiple shops — just use a separate shop number and login
              email for each shop.
            </AppText>
            <TouchableOpacity
              style={styles.conflictBtn}
              onPress={recoverDifferentShop}
              activeOpacity={0.9}
              accessibilityRole="button"
              accessibilityLabel="Is this a different shop? Change shop number and email"
            >
              <AppText style={styles.conflictBtnText}>
                Is this a different shop? Change shop number &amp; email
              </AppText>
            </TouchableOpacity>
            {conflictOwnShop ? (
              <TouchableOpacity
                style={styles.conflictSecondary}
                onPress={viewExistingShop}
                activeOpacity={0.85}
                accessibilityRole="button"
                accessibilityLabel="View my existing shop"
              >
                <AppText style={styles.conflictSecondaryText}>View my existing shop</AppText>
              </TouchableOpacity>
            ) : null}
          </View>
        ) : isUnderReview && !addingShop ? (
          <View style={styles.reviewCard}>
            <View style={styles.reviewIcon}>
              <Store size={ms(32)} color={parentRamp.base} strokeWidth={2.4} />
            </View>
            <AppText style={styles.workspaceEyebrow}>Seller workspace</AppText>
            <AppText style={styles.reviewTitle}>Your request is under review</AppText>
            <AppText style={styles.reviewBody}>
              Our professionals will contact you soon regarding your seller application.
            </AppText>
            {result?.sellerId ? (
              <View style={styles.reviewMetaRow}>
                <AppText style={styles.reviewMetaKey}>Application ID</AppText>
                <AppText style={styles.reviewMetaValue}>{result.sellerId}</AppText>
              </View>
            ) : null}
            {submittedRows.map((row) => (
              <View key={row.key} style={styles.reviewMetaRow}>
                <AppText style={styles.reviewMetaKey}>{row.key}</AppText>
                <AppText style={styles.reviewMetaValue} numberOfLines={3}>
                  {row.value}
                </AppText>
              </View>
            ))}
            {submittedRows.length === 0 && displayedApps.length > 0 ? (
              <View style={styles.reviewMetaRow}>
                <AppText style={styles.reviewMetaKey}>Shops</AppText>
                <AppText style={styles.reviewMetaValue}>{displayedApps.join(' / ')}</AppText>
              </View>
            ) : null}
            {result?.contractTier ? (
              <View style={styles.reviewMetaRow}>
                <AppText style={styles.reviewMetaKey}>Contract</AppText>
                <AppText style={styles.reviewMetaValue}>{result.contractTier}</AppText>
              </View>
            ) : null}
            {result?.complianceStatus ? (
              <View style={styles.reviewMetaRow}>
                <AppText style={styles.reviewMetaKey}>Compliance</AppText>
                <AppText style={styles.reviewMetaValue}>
                  {result.complianceStatus === 'VALIDATED'
                    ? 'Verified'
                    : result.complianceStatus === 'FAILED'
                      ? 'Needs attention'
                      : 'Pending verification'}
                </AppText>
              </View>
            ) : null}
            {shopsSummary}
            {addShopAction}
            <TouchableOpacity
              style={[styles.submitBtn, styles.reviewDone]}
              onPress={() => navigation.goBack()}
              activeOpacity={0.9}
              accessibilityRole="button"
              accessibilityLabel="Done"
            >
              <AppText style={styles.submitText}>Done</AppText>
            </TouchableOpacity>
          </View>
        ) : isActiveSeller && !addingShop ? (
          <View style={styles.activeCard}>
            <View style={styles.activeIcon}>
              <BadgeCheck size={ms(32)} color={semantic.success} strokeWidth={2.4} />
            </View>
            <AppText style={styles.workspaceEyebrow}>Seller workspace</AppText>
            <AppText style={styles.activeTitle}>You're an Official Faazio Seller partner.</AppText>
            <AppText style={styles.activeBody}>
              To continue, download the Faazio Seller Partner app.
            </AppText>
            {shopsSummary}
            <View style={styles.activeDownloadWrap}>
              {Platform.OS === 'android' ? (
                <TouchableOpacity
                  style={styles.downloadBtn}
                  onPress={handleDownloadSellerApp}
                  activeOpacity={0.85}
                  accessibilityRole="button"
                >
                  <AppText style={styles.downloadBtnText}>Download for Android</AppText>
                </TouchableOpacity>
              ) : (
                <AppText style={styles.iosNote}>
                  The Faazio Seller Partner app is available on Android devices only. Search "Faazio
                  seller partner app" on Play Store and tap Install.
                </AppText>
              )}
            </View>
            {addShopAction}
          </View>
        ) : (
          <>
            {addingShop ? (
              <View style={styles.addingShopBar}>
                <View style={styles.addingShopCopy}>
                  <AppText style={styles.addingShopTitle}>Adding a shop to your account</AppText>
                  <AppText style={styles.addingShopBody}>
                    Your owner details, KYC and bank are already on file. Only this shop's category
                    and details are needed.
                  </AppText>
                </View>
                <TouchableOpacity
                  onPress={() => {
                    setAddingShop(false);
                    setStep(1);
                    setError(null);
                  }}
                  activeOpacity={0.8}
                  accessibilityRole="button"
                  accessibilityLabel="Cancel adding a shop"
                >
                  <AppText style={styles.addingShopCancel}>Cancel</AppText>
                </TouchableOpacity>
              </View>
            ) : null}
            {step === 1 ? (
              <View style={styles.sheet}>
                <AppText style={styles.sheetTitle}>Business account</AppText>

              <PaperField
                label="Owner name"
                required
                placeholder="Full name as on PAN"
                value={form.ownerName}
                onChangeText={update('ownerName')}
                autoCapitalize="words"
              />

              {authPhone ? (
                <PaperField
                  label="Owner number"
                  required
                  placeholder="+91 00000 00000"
                  value={form.contactPhone}
                  keyboardType="phone-pad"
                  editable={false}
                />
              ) : (
                <View style={styles.phonePaperRow}>
                  <CountryCodePicker value={phoneCountry} onChange={setPhoneCountry} />
                  <View style={styles.phonePaperInput}>
                    <PaperField
                      label="Owner number"
                      required
                      placeholder="+91 00000 00000"
                      value={form.contactPhone}
                      onChangeText={update('contactPhone')}
                      keyboardType="phone-pad"
                      editable={!authPhone}
                    />
                  </View>
                </View>
              )}

              <PaperField
                label="Shop name"
                required
                placeholder="e.g. Sharma Provisions"
                value={shop.shopName}
                onChangeText={(v) => updateVendor(shop.key, { shopName: v })}
                autoCapitalize="words"
              />

              <PaperField
                label="Shop number"
                required
                prefix="+91"
                placeholder="10-digit number customers can call"
                value={shop.shopPhone}
                onChangeText={(v) => {
                  updateShopPhone(shop.key, v);
                  clearRecoverField('shop_phone');
                }}
                keyboardType="phone-pad"
                maxLength={10}
                editable={!shop.sameAsOwnerPhone}
                inputRef={shopPhoneRef}
                highlight={recoverField === 'shop_phone' || recoverField === 'both'}
              />
              {recoverField === 'shop_phone' || recoverField === 'both' ? (
                <AppText style={styles.conflictHelper}>Enter a new number for this shop</AppText>
              ) : null}

              <View style={styles.samePhoneRow}>
                <Checkbox checked={shop.sameAsOwnerPhone} onToggle={() => toggleSameAsOwnerPhone(shop)} />
                <TouchableOpacity
                  onPress={() => toggleSameAsOwnerPhone(shop)}
                  activeOpacity={0.7}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: shop.sameAsOwnerPhone }}
                  accessibilityLabel="Same as owner number"
                >
                  <AppText style={styles.samePhoneText}>Same as owner number</AppText>
                </TouchableOpacity>
              </View>

              <PaperField
                label="Contact email"
                required
                placeholder="owner@business.com"
                value={form.contactEmail}
                onChangeText={(v) => {
                  update('contactEmail')(v);
                  clearRecoverField('email');
                }}
                keyboardType="email-address"
                autoCapitalize="none"
                inputRef={emailRef}
                highlight={recoverField === 'email' || recoverField === 'both'}
              />
              {recoverField === 'email' || recoverField === 'both' ? (
                <AppText style={styles.conflictHelper}>
                  Enter a separate login email for this shop
                </AppText>
              ) : null}

              <PaperField
                label="Shop address"
                required
                placeholder="Door no., street, area, town"
                value={shop.shopAddress}
                onChangeText={(v) => updateVendor(shop.key, { shopAddress: v })}
              />

              <View style={styles.paperBlock}>
                <AppText style={styles.paperBlockLabel}>
                  Category<AppText style={styles.paperRequired}> *</AppText>
                </AppText>
                <View style={styles.categoryRow}>
                  {CATEGORY_OPTIONS.map((option) => {
                    const selected = categoryChosen && shop.app === option.app;
                    return (
                      <TouchableOpacity
                        key={option.app}
                        style={[styles.categoryChip, selected && styles.categoryChipActive]}
                        onPress={() => changeVendorApp(shop.key, option.app)}
                        activeOpacity={0.85}
                        accessibilityRole="button"
                        accessibilityState={{ selected }}
                      >
                        <AppText
                          style={[styles.categoryLabel, selected && styles.categoryLabelActive]}
                        >
                          {option.label}
                        </AppText>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              </View>

              {/* 0229: a kitchen is several restaurants at once, so a Food shop picks every
                  restaurant type it sells — and no leaf. Mart and Pharma keep the one category and its
                  sub-categories exactly as they were. */}
              {shop.app === 'FOOD' ? (
                <View style={styles.paperBlock}>
                  <AppText style={styles.paperBlockLabel}>
                    Restaurant types<AppText style={styles.paperRequired}> *</AppText>
                  </AppText>
                  <AppText style={styles.leafHint}>{rootHint}</AppText>
                  {categoryOptions.length === 0 ? null : (
                    <TouchableOpacity
                      style={styles.leafTrigger}
                      onPress={() => setRootMenuFor(rootMenuFor === shop.key ? null : shop.key)}
                      activeOpacity={0.85}
                      accessibilityRole="button"
                      accessibilityState={{ expanded: rootMenuFor === shop.key }}
                      accessibilityLabel={
                        pickedCategories.length === 0
                          ? 'Pick the restaurant types this shop sells'
                          : `${pickedCategories.length} restaurant types picked, tap to change`
                      }
                    >
                      <AppText style={styles.leafTriggerText}>
                        {pickedCategories.length === 0
                          ? 'Pick one or more restaurant types'
                          : `${pickedCategories.length} selected`}
                      </AppText>
                      <ChevronDown size={ms(16)} color={parentRamp.base} strokeWidth={2.2} />
                    </TouchableOpacity>
                  )}

                  {pickedCategories.length > 0 ? (
                    <View style={styles.leafChips}>
                      {pickedCategories.map((id) => {
                        const label = categoryOptions.find((o) => o.value === id)?.label ?? id;
                        return (
                          <View key={id} style={styles.leafChip}>
                            <AppText style={styles.leafChipText}>{label}</AppText>
                            <TouchableOpacity
                              onPress={() => toggleCategory(shop, id, false)}
                              accessibilityRole="button"
                              accessibilityLabel={`Remove ${label}`}
                              hitSlop={8}
                            >
                              <X size={ms(12)} color={parentRamp.base} strokeWidth={2.6} />
                            </TouchableOpacity>
                          </View>
                        );
                      })}
                    </View>
                  ) : null}

                  {rootMenuFor === shop.key ? (
                    <View style={styles.leafMenu}>
                      <TextInputField
                        label="Search restaurant types"
                        value={rootQuery}
                        onChangeText={setRootQuery}
                        placeholder="Search"
                        autoCapitalize="none"
                      />
                      <TouchableOpacity
                        style={styles.leafRow}
                        onPress={() => toggleAllCategories(shop, !allCategoriesPicked)}
                        accessibilityRole="checkbox"
                        accessibilityState={{ checked: allCategoriesPicked }}
                      >
                        <Checkbox
                          checked={allCategoriesPicked}
                          onToggle={() => toggleAllCategories(shop, !allCategoriesPicked)}
                        />
                        <AppText style={styles.leafRowText}>All restaurant types</AppText>
                      </TouchableOpacity>
                      <View style={styles.leafDivider} />
                      {categoryOptions
                        .filter((option) =>
                          rootQuery.trim()
                            ? option.label.toLowerCase().includes(rootQuery.trim().toLowerCase())
                            : true,
                        )
                        .map((option) => {
                          const on = pickedCategories.includes(option.value);
                          return (
                            <TouchableOpacity
                              key={option.value}
                              style={styles.leafRow}
                              onPress={() => toggleCategory(shop, option.value, !on)}
                              accessibilityRole="checkbox"
                              accessibilityState={{ checked: on }}
                            >
                              <Checkbox
                                checked={on}
                                onToggle={() => toggleCategory(shop, option.value, !on)}
                              />
                              <AppText style={styles.leafRowText}>{option.label}</AppText>
                            </TouchableOpacity>
                          );
                        })}
                    </View>
                  ) : null}
                </View>
              ) : (
                <SelectDropdown
                  label="Shop category"
                  required
                  searchable
                  options={categoryOptions}
                  value={shop.categoryId}
                  onChange={(categoryId) => {
                    setCategoryChosen(true);
                    // A sub-category belongs to one root: changing the root clears every stale pick.
                    updateVendor(shop.key, {
                      categoryId,
                      categoryIds: [],
                      subCategoryId: null,
                      subCategoryIds: [],
                    });
                  }}
                  placeholder={
                    categoriesLoading
                      ? 'Loading categories…'
                      : categoryOptions.length === 0
                        ? `Categories unavailable for ${shop.app}`
                        : 'Search and select a category'
                  }
                  disabled={categoriesLoading || categoryOptions.length === 0}
                />
              )}

              {serverRestored ? (
                <View style={styles.restoredNote}>
                  <AppText style={styles.restoredNoteText}>
                    We restored the application saved on your account. The licence and passbook photos
                    stayed on the other device, so capture them again before submitting.
                  </AppText>
                </View>
              ) : null}

              {shop.app === 'FOOD' ? null : (
              <View style={styles.paperBlock}>
                <AppText style={styles.paperBlockLabel}>
                  Sub-category<AppText style={styles.paperRequired}> *</AppText>
                </AppText>
                <AppText style={styles.leafHint}>{leafHint}</AppText>
                {!shop.categoryId || subCategoryOptions.length === 0 ? null : (
                  <TouchableOpacity
                    style={styles.leafTrigger}
                    onPress={() => setLeafMenuFor(leafMenuFor === shop.key ? null : shop.key)}
                    activeOpacity={0.85}
                    accessibilityRole="button"
                    accessibilityState={{ expanded: leafMenuFor === shop.key }}
                    accessibilityLabel={
                      pickedLeaves.length === 0
                        ? 'Pick the shop sub-categories'
                        : `${pickedLeaves.length} sub-categories picked, tap to change`
                    }
                  >
                    <AppText style={styles.leafTriggerText}>
                      {pickedLeaves.length === 0
                        ? 'Pick one or more sub-categories'
                        : `${pickedLeaves.length} selected`}
                    </AppText>
                    <ChevronDown size={ms(16)} color={parentRamp.base} strokeWidth={2.2} />
                  </TouchableOpacity>
                )}

                {pickedLeaves.length > 0 ? (
                  <View style={styles.leafChips}>
                    {pickedLeaves.map((id) => {
                      const label = subCategoryOptions.find((o) => o.value === id)?.label ?? id;
                      return (
                        <View key={id} style={styles.leafChip}>
                          <AppText style={styles.leafChipText}>{label}</AppText>
                          <TouchableOpacity
                            onPress={() => toggleLeaf(shop, id, false)}
                            accessibilityRole="button"
                            accessibilityLabel={`Remove ${label}`}
                            hitSlop={8}
                          >
                            <X size={ms(12)} color={parentRamp.base} strokeWidth={2.6} />
                          </TouchableOpacity>
                        </View>
                      );
                    })}
                  </View>
                ) : null}

                {leafMenuFor === shop.key ? (
                  <View style={styles.leafMenu}>
                    <TextInputField
                      label="Search sub-categories"
                      value={leafQuery}
                      onChangeText={setLeafQuery}
                      placeholder="Search"
                      autoCapitalize="none"
                    />
                    <TouchableOpacity
                      style={styles.leafRow}
                      onPress={() => toggleAllLeaves(shop, !allLeavesPicked)}
                      accessibilityRole="checkbox"
                      accessibilityState={{ checked: allLeavesPicked }}
                    >
                      <Checkbox checked={allLeavesPicked} onToggle={() => toggleAllLeaves(shop, !allLeavesPicked)} />
                      <AppText style={styles.leafRowText}>
                        All {shop.categoryId ? (categoryOptions.find((o) => o.value === shop.categoryId)?.label ?? 'category') : 'category'}
                      </AppText>
                    </TouchableOpacity>
                    <View style={styles.leafDivider} />
                    {subCategoryOptions
                      .filter((option) =>
                        leafQuery.trim()
                          ? option.label.toLowerCase().includes(leafQuery.trim().toLowerCase())
                          : true,
                      )
                      .map((option) => {
                        const on = pickedLeaves.includes(option.value);
                        return (
                          <TouchableOpacity
                            key={option.value}
                            style={styles.leafRow}
                            onPress={() => toggleLeaf(shop, option.value, !on)}
                            accessibilityRole="checkbox"
                            accessibilityState={{ checked: on }}
                          >
                            <Checkbox
                              checked={on}
                              onToggle={() => toggleLeaf(shop, option.value, !on)}
                            />
                            <AppText style={styles.leafRowText}>{option.label}</AppText>
                          </TouchableOpacity>
                        );
                      })}
                  </View>
                ) : null}
              </View>
              )}

              {shop.app === 'FOOD' ? (
                <View style={styles.paperBlock}>
                  <AppText style={styles.paperBlockLabel}>What does the restaurant serve?</AppText>
                  <AppText style={styles.leafHint}>
                    Customers see this on the restaurant card and can filter Food by it. Keep it
                    “Veg & Non-Veg” if the kitchen serves both.
                  </AppText>
                  <View style={styles.dietRow}>
                    {DIET_OPTIONS.map((option) => {
                      const on = shop.dietaryMode === option.value;
                      return (
                        <TouchableOpacity
                          key={option.value}
                          style={[styles.dietChip, on && styles.dietChipOn]}
                          onPress={() => updateVendor(shop.key, { dietaryMode: option.value })}
                          accessibilityRole="radio"
                          accessibilityState={{ selected: on }}
                          accessibilityLabel={option.label}
                          activeOpacity={0.85}
                        >
                          <AppText style={[styles.dietChipText, on && styles.dietChipTextOn]}>
                            {option.label}
                          </AppText>
                        </TouchableOpacity>
                      );
                    })}
                  </View>
                </View>
              ) : null}

              <View style={styles.paperBlock}>
                <AppText style={styles.paperBlockLabel}>
                  Shop photo<AppText style={styles.paperRequired}> *</AppText>
                </AppText>
                <View style={styles.photoRow}>
                  {shop.shopPhotoUris.map((uri) => (
                    <View key={uri} style={styles.photoTile}>
                      <Image source={{ uri }} style={styles.photoImage} resizeMode="cover" />
                      <TouchableOpacity
                        style={styles.photoRemove}
                        onPress={() =>
                          updateVendor(shop.key, {
                            shopPhotoUris: shop.shopPhotoUris.filter((u) => u !== uri),
                          })
                        }
                        accessibilityRole="button"
                        accessibilityLabel="Remove shop photo"
                      >
                        <X size={ms(12)} color="#FFFFFF" strokeWidth={2.6} />
                      </TouchableOpacity>
                    </View>
                  ))}
                  {shop.shopPhotoUris.length < 1 ? (
                    <TouchableOpacity
                      style={[styles.photoTile, styles.photoTileEmpty]}
                      onPress={() => {
                        setCaptureVendorKey(shop.key);
                        setCapture('shop');
                      }}
                      activeOpacity={0.85}
                      accessibilityRole="button"
                      accessibilityLabel="Add a photo of your shop"
                    >
                      <Camera size={ms(20)} color={parentRamp.base} strokeWidth={2} />
                      <AppText style={styles.photoTileText}>Add photo</AppText>
                    </TouchableOpacity>
                  ) : null}
                </View>
              </View>

              <View style={styles.paperBlock}>
                <AppText style={styles.paperBlockLabel}>
                  Shop location<AppText style={styles.paperRequired}> *</AppText>
                </AppText>
                <TouchableOpacity
                  style={styles.locationRow}
                  onPress={() => setPinTarget(shop.key)}
                  activeOpacity={0.85}
                  accessibilityRole="button"
                  accessibilityLabel="Pin the shop location on the map"
                >
                  <LocateFixed size={ms(18)} color={parentRamp.base} strokeWidth={2.2} />
                  <View style={styles.locationBody}>
                    <AppText
                      style={[
                        styles.locationValue,
                        shop.latitude == null && styles.locationValueMuted,
                      ]}
                      numberOfLines={2}
                    >
                      {shop.latitude != null
                        ? shop.shopAddress.trim() || 'Pinned on the map'
                        : 'Pin the shop on the map'}
                    </AppText>
                    <AppText style={styles.locationAction}>
                      {shop.latitude != null ? 'Change pin' : 'Open map'}
                    </AppText>
                  </View>
                </TouchableOpacity>
              </View>

                <TouchableOpacity
                  style={styles.primaryBtn}
                  onPress={nextStep}
                  activeOpacity={0.9}
                  accessibilityRole="button"
                  accessibilityLabel="Next: licence and payout"
                >
                  <AppText style={styles.primaryBtnText}>Next</AppText>
                  <ArrowRight size={ms(18)} color={parentRamp.onBase} strokeWidth={2.4} />
                </TouchableOpacity>
              </View>
            ) : (
              <>
            <View style={styles.sheet}>
              <AppText style={styles.sheetTitle}>Owner PAN & licence</AppText>

              <PaperField
                label="Owner PAN number"
                required
                placeholder="ABCDE1234F"
                value={form.pan}
                onChangeText={(v) => update('pan')(v.toUpperCase().slice(0, 10))}
                autoCapitalize="characters"
                maxLength={10}
              />

              <View style={styles.paperBlock}>
                <AppText style={styles.paperBlockLabel}>
                  {licence.name}
                  {licence.required ? <AppText style={styles.paperRequired}> *</AppText> : null}
                </AppText>
                <PaperField
                  label="Licence / certificate number"
                  required={licence.required}
                  placeholder={
                    shop.app === 'FOOD'
                      ? '14-digit FSSAI number'
                      : shop.app === 'PHARMA'
                        ? 'Drug licence number'
                        : 'Registration number'
                  }
                  value={licence.number}
                  onChangeText={(v) => updateLicence(shop.key, { number: v })}
                  autoCapitalize="characters"
                />
                <DocumentRow
                  label={licence.name}
                  uri={licence.uri}
                  onCapture={() => {
                    setCaptureVendorKey(shop.key);
                    setCapture(licence.capture);
                  }}
                  onRemove={() => updateLicence(shop.key, { uri: null })}
                />
              </View>
            </View>

            <View style={styles.sheet}>
              <AppText style={styles.sheetTitle}>Payout account</AppText>

              <PaperField
                label="Beneficiary name"
                required
                placeholder="As printed on the passbook"
                value={form.bankBeneficiary}
                onChangeText={update('bankBeneficiary')}
                autoCapitalize="words"
              />
              <PaperField
                label="Bank name"
                required
                placeholder="e.g. HDFC Bank"
                value={form.bankName}
                onChangeText={update('bankName')}
                autoCapitalize="words"
              />
              <PaperField
                label="Bank account number"
                required
                placeholder="Enter account number"
                value={form.bankAccountNumber}
                onChangeText={(v) => update('bankAccountNumber')(v.replace(/\D/g, '').slice(0, 20))}
                keyboardType="number-pad"
                maxLength={20}
              />
              <PaperField
                label="IFSC code"
                required
                placeholder="HDFC0001234"
                value={form.bankIfsc}
                onChangeText={update('bankIfsc')}
                autoCapitalize="characters"
                maxLength={11}
              />
              <View style={styles.paperBlock}>
                <AppText style={styles.paperBlockLabel}>
                  Bank passbook<AppText style={styles.paperRequired}> *</AppText>
                </AppText>
                <DocumentRow
                  label="Passbook page with account number and IFSC"
                  uri={passbookUri}
                  onCapture={() => setCapture('passbook')}
                  onRemove={() => setPassbookUri(null)}
                />
              </View>
            </View>

            <TouchableOpacity
              style={styles.backBtn}
              onPress={() => {
                setStep(1);
                scrollRef.current?.scrollTo({ y: 0, animated: true });
              }}
              activeOpacity={0.8}
              accessibilityRole="button"
              accessibilityLabel="Back to business account"
            >
              <ArrowLeft size={ms(16)} color={neutral.inkMuted} strokeWidth={2.2} />
              <AppText style={styles.backBtnText}>Back to business account</AppText>
            </TouchableOpacity>
            
            </>
            )}

            {error ? <AppText style={styles.errorText}>{error}</AppText> : null}

            {step === 2 ? (
              <TouchableOpacity
                style={[styles.primaryBtn, styles.submitBig]}
                activeOpacity={0.9}
                onPress={submit}
                disabled={submitting}
                accessibilityRole="button"
                accessibilityLabel="Submit"
              >
                {submitting ? (
                  <ActivityIndicator size="small" color={parentRamp.onBase} />
                ) : (
                  <AppText style={[styles.primaryBtnText, styles.submitBigText]}>
                    Submit
                  </AppText>
                )}
              </TouchableOpacity>
            ) : null}
            {submitting ? (
              <AppText style={styles.uploadingText}>Uploading documents securely…</AppText>
            ) : null}
          </>
        )}
      </ScrollView>

      <SellerLocationPicker
        visible={pinTarget !== null}
        initial={pinInitial}
        onCancel={() => setPinTarget(null)}
        onPick={(selection) => {
          if (pinTarget) handlePin(pinTarget, selection);
        }}
      />

      <DocumentCapture
        visible={capture !== null}
        title={
          capture === 'fssai'
            ? 'FSSAI certificate'
            : capture === 'drug'
              ? 'Drug licence certificate'
              : capture === 'shop'
                ? 'Photo of your shop'
                : 'Bank passbook'
        }
        onClose={() => {
          setCapture(null);
          setCaptureVendorKey(null);
        }}
        hint={
          capture === 'shop'
            ? 'Fill the frame with your shop front. Move to better light if it looks dark.'
            : undefined
        }
        onCaptured={(uri) => {
          if (capture === 'fssai' && captureVendorKey) {
            updateVendor(captureVendorKey, { fssaiUri: uri });
          } else if (capture === 'drug' && captureVendorKey) {
            updateVendor(captureVendorKey, { drugLicenseUri: uri });
          } else if (capture === 'shop' && captureVendorKey) {
            setVendors((prev) =>
              prev.map((v) =>
                v.key === captureVendorKey && v.shopPhotoUris.length < 5
                  ? { ...v, shopPhotoUris: [...v.shopPhotoUris, uri] }
                  : v,
              ),
            );
          } else if (capture === 'passbook') {
            setPassbookUri(uri);
          }
          setCapture(null);
          setCaptureVendorKey(null);
        }}
      />

      <DocumentCapture
        visible={docRequestCapture !== null}
        title={docRequestCapture ? DOC_REQUEST_LABELS[docRequestCapture.docType] ?? 'Document' : 'Document'}
        onClose={() => setDocRequestCapture(null)}
        onCaptured={(uri) => {
          if (docRequestCapture) void fulfillDocumentRequest(docRequestCapture, uri);
        }}
      />
    </View>
  );
}

export default SellerRegistrationScreen;

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: neutral.surfaceAlt },
  scroll: { flex: 1 },
  scrollContent: {
    paddingTop: SPACE.SECTION,
    paddingHorizontal: hs(16),
    paddingBottom: SPACE.LIST_BOTTOM,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: hs(16),
    paddingBottom: SPACE.BLOCK,
    backgroundColor: neutral.card,
    zIndex: 10,
    shadowColor: 'black',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.05,
    shadowRadius: 8,
    elevation: 2,
  },
  backButton: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  headerTitle: { fontSize: ms(18), fontWeight: '900', color: neutral.ink },
  sheet: {
    backgroundColor: neutral.card,
    borderRadius: ms(18),
    paddingHorizontal: hs(16),
    paddingTop: vs(16),
    paddingBottom: vs(18),
    marginBottom: SPACE.SECTION,
  },
  sheetTitle: { fontSize: ms(19), fontWeight: '900', color: neutral.ink, letterSpacing: -0.3 },
  paperBlock: { marginTop: vs(20) },
  paperBlockLabel: {
    fontSize: ms(11),
    fontWeight: '700',
    color: neutral.ink,
    textTransform: 'uppercase',
    letterSpacing: 0.6,
  },
  paperRequired: { color: neutral.inkMuted },
  // 0211: multi sub-category picker + Food dietary pills.
  leafHint: {
    marginTop: vs(4),
    fontSize: ms(12),
    lineHeight: ms(17),
    color: neutral.inkMuted,
  },
  leafTrigger: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: vs(8),
    minHeight: vs(46),
    paddingHorizontal: hs(14),
    borderRadius: ms(12),
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: neutral.border,
    backgroundColor: neutral.card,
  },
  leafTriggerText: { fontSize: ms(14), fontWeight: '600', color: neutral.ink },
  leafChips: { flexDirection: 'row', flexWrap: 'wrap', gap: hs(8), marginTop: vs(10) },
  leafChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(6),
    paddingVertical: vs(6),
    paddingLeft: hs(12),
    paddingRight: hs(8),
    borderRadius: ms(999),
    backgroundColor: semanticTint.info,
  },
  leafChipText: { fontSize: ms(12), fontWeight: '600', color: parentRamp.base },
  leafMenu: {
    marginTop: vs(10),
    padding: hs(12),
    borderRadius: ms(12),
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: neutral.border,
    backgroundColor: neutral.card,
  },
  leafRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(10),
    minHeight: vs(44),
  },
  leafRowText: { fontSize: ms(14), color: neutral.ink },
  leafDivider: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: neutral.border,
    marginTop: vs(4),
  },
  dietRow: { flexDirection: 'row', flexWrap: 'wrap', gap: hs(8), marginTop: vs(10) },
  dietChip: {
    minHeight: vs(44),
    paddingHorizontal: hs(16),
    justifyContent: 'center',
    borderRadius: ms(999),
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: neutral.border,
    backgroundColor: neutral.card,
  },
  dietChipOn: { borderColor: parentRamp.base, backgroundColor: semanticTint.info },
  dietChipText: { fontSize: ms(13), fontWeight: '600', color: neutral.inkMuted },
  dietChipTextOn: { color: parentRamp.base },
  restoredNote: {
    marginTop: vs(14),
    padding: hs(12),
    borderRadius: ms(12),
    backgroundColor: semanticTint.info,
  },
  restoredNoteText: { fontSize: ms(12), lineHeight: ms(17), color: parentRamp.base },
  categoryRow: { flexDirection: 'row', gap: hs(8), marginTop: vs(10) },
  samePhoneRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(8),
    marginTop: vs(10),
  },
  samePhoneText: {
    fontSize: ms(12),
    fontWeight: '600',
    color: neutral.inkMuted,
  },
  categoryChip: {
    flex: 1,
    minHeight: vs(44),
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: hs(10),
    paddingVertical: vs(8),
    borderRadius: ms(12),
    borderWidth: 1,
    borderColor: neutral.border,
    backgroundColor: neutral.surfaceAlt,
  },
  categoryChipActive: { borderColor: parentRamp.base, backgroundColor: parentRamp.tint },
  categoryLabel: { fontSize: ms(13.5), fontWeight: '800', color: neutral.ink },
  categoryLabelActive: { color: parentRamp.base },
  photoRow: { flexDirection: 'row', gap: hs(10), marginTop: vs(10) },
  photoTile: {
    width: ms(96),
    height: ms(72),
    borderRadius: ms(12),
    overflow: 'hidden',
    backgroundColor: neutral.surfaceAlt,
  },
  photoTileEmpty: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: vs(4),
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: neutral.border,
  },
  photoTileText: { fontSize: ms(10), fontWeight: '700', color: parentRamp.base },
  photoImage: { width: '100%', height: '100%' },
  photoRemove: {
    position: 'absolute',
    top: vs(4),
    right: hs(4),
    width: ms(20),
    height: ms(20),
    borderRadius: ms(10),
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(15,23,42,0.72)',
  },
  locationRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(10),
    paddingVertical: vs(12),
    paddingHorizontal: hs(12),
    marginTop: vs(10),
    borderRadius: ms(12),
    borderWidth: 1,
    borderColor: neutral.border,
    backgroundColor: neutral.surfaceAlt,
  },
  locationBody: { flex: 1 },
  locationValue: { fontSize: ms(13), fontWeight: '700', color: neutral.ink },
  locationValueMuted: { color: neutral.inkMuted, fontWeight: '600' },
  locationAction: {
    fontSize: ms(10.5),
    fontWeight: '800',
    color: parentRamp.base,
    marginTop: vs(2),
    textTransform: 'uppercase',
    letterSpacing: 0.4,
  },
  primaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: hs(8),
    minHeight: vs(50),
    borderRadius: ms(14),
    backgroundColor: parentRamp.base,
    marginTop: vs(24),
    paddingHorizontal: hs(16),
  },
  submitBig: {
    minHeight: vs(60),
    borderRadius: ms(16),
    marginTop: SPACE.SECTION,
  },
  primaryBtnText: {
    fontSize: ms(13.5),
    fontWeight: '900',
    color: parentRamp.onBase,
    textTransform: 'uppercase',
    letterSpacing: 0.4,
  },
  submitBigText: {
    fontSize: ms(16),
    letterSpacing: 0.5,
  },
  backBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: hs(6),
    minHeight: vs(44),
    marginTop: vs(14),
  },
  backBtnText: { fontSize: ms(12), fontWeight: '700', color: neutral.inkMuted },
  phonePaperRow: { flexDirection: 'row', alignItems: 'flex-end', gap: hs(10), marginTop: vs(2) },
  phonePaperInput: { flex: 1 },
  errorText: {
    fontSize: ms(12),
    fontWeight: '700',
    color: semantic.danger,
    marginBottom: vs(10),
    textAlign: 'center',
  },
  submitBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: hs(8),
    height: Math.max(50, vs(50)),
    borderRadius: ms(14),
    backgroundColor: parentRamp.base,
  },
  submitText: { fontSize: ms(13), fontWeight: '800', color: parentRamp.onBase, textTransform: 'uppercase' },
  uploadingText: {
    fontSize: ms(10.5),
    color: neutral.inkMuted,
    textAlign: 'center',
    marginTop: vs(8),
  },
  conflictCard: {
    backgroundColor: neutral.card,
    borderRadius: ms(16),
    borderWidth: 1,
    borderColor: semantic.warning,
    padding: hs(16),
    marginBottom: SPACE.BLOCK,
    alignSelf: 'stretch',
  },
  conflictHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(8),
  },
  conflictTitle: {
    flex: 1,
    fontSize: ms(14),
    fontWeight: '600',
    color: neutral.ink,
  },
  conflictPill: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: hs(8),
    marginTop: vs(12),
    paddingHorizontal: hs(12),
    paddingVertical: vs(10),
    borderRadius: ms(12),
    backgroundColor: semanticTint.warning,
  },
  conflictValue: {
    fontSize: ms(12),
    fontWeight: '600',
    color: neutral.ink,
    flexShrink: 1,
  },
  conflictShop: {
    fontSize: ms(12),
    fontWeight: '600',
    color: neutral.inkMuted,
    flexShrink: 1,
  },
  conflictBadge: {
    marginLeft: 'auto',
    fontSize: ms(11),
    fontWeight: '600',
    letterSpacing: 0.4,
    textTransform: 'uppercase',
    color: semantic.warning,
  },
  conflictGuidance: {
    fontSize: ms(12),
    color: neutral.inkMuted,
    lineHeight: ms(18),
    marginTop: vs(10),
  },
  conflictBtn: {
    alignSelf: 'stretch',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: vs(46),
    borderRadius: ms(12),
    backgroundColor: parentRamp.base,
    marginTop: vs(14),
    paddingHorizontal: hs(16),
  },
  conflictBtnText: {
    fontSize: ms(12),
    fontWeight: '600',
    color: parentRamp.onBase,
    textTransform: 'uppercase',
    letterSpacing: 0.4,
    textAlign: 'center',
  },
  conflictSecondary: {
    alignSelf: 'stretch',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: vs(44),
    marginTop: vs(8),
  },
  conflictSecondaryText: {
    fontSize: ms(12),
    fontWeight: '600',
    color: parentRamp.base,
  },
  conflictHelper: {
    fontSize: ms(11),
    fontWeight: '600',
    color: semantic.warning,
    marginTop: vs(6),
  },
  statusLoading: { paddingVertical: vs(48), alignItems: 'center', justifyContent: 'center' },
  statusNoticeCard: {
    backgroundColor: semanticTint.danger,
    borderRadius: ms(14),
    padding: hs(14),
    marginBottom: SPACE.BLOCK,
  },
  statusNoticeTitle: { fontSize: ms(13), fontWeight: '800', color: semantic.danger },
  statusNoticeBody: {
    fontSize: ms(12),
    color: semantic.danger,
    lineHeight: ms(18),
    marginTop: vs(4),
  },
  docRequestCard: {
    backgroundColor: neutral.card,
    borderRadius: ms(16),
    padding: hs(16),
    marginBottom: SPACE.SECTION,
    borderWidth: 1,
    borderColor: parentRamp.base,
  },
  docRequestTitle: {
    fontSize: ms(14),
    fontWeight: '800',
    color: neutral.ink,
    lineHeight: ms(20),
  },
  docRequestNote: {
    fontSize: ms(12),
    color: neutral.inkMuted,
    lineHeight: ms(18),
    marginTop: vs(6),
  },
  docRequestBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: vs(46),
    borderRadius: ms(12),
    backgroundColor: parentRamp.base,
    marginTop: vs(14),
    paddingHorizontal: hs(16),
  },
  docRequestBtnText: {
    fontSize: ms(13),
    fontWeight: '900',
    color: parentRamp.onBase,
    textTransform: 'uppercase',
    letterSpacing: 0.4,
  },
  reviewCard: {
    backgroundColor: neutral.card,
    borderRadius: ms(18),
    padding: hs(18),
    alignItems: 'center',
  },
  reviewIcon: {
    width: ms(52),
    height: ms(52),
    borderRadius: ms(26),
    backgroundColor: parentRamp.tint,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: SPACE.BLOCK,
  },
  reviewTitle: {
    fontSize: ms(16),
    fontWeight: '900',
    color: neutral.ink,
    textAlign: 'center',
  },
  reviewBody: {
    fontSize: ms(12),
    color: neutral.inkMuted,
    textAlign: 'center',
    lineHeight: ms(18),
    marginTop: vs(6),
    marginBottom: SPACE.SECTION,
  },
  reviewMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    alignSelf: 'stretch',
    paddingVertical: vs(8),
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: neutral.border,
  },
  reviewMetaKey: { fontSize: ms(12), fontWeight: '700', color: neutral.inkSubtle },
  reviewMetaValue: {
    fontSize: ms(13),
    fontWeight: '800',
    color: neutral.ink,
    flexShrink: 1,
    marginLeft: hs(12),
    textAlign: 'right',
  },
  statusNoticeNote: {
    fontSize: ms(12),
    fontWeight: '700',
    color: semantic.danger,
    lineHeight: ms(17),
    marginTop: vs(6),
  },
  reviewCheckList: { alignSelf: 'stretch', marginTop: SPACE.BLOCK },
  reviewCheckHeading: {
    fontSize: ms(11),
    fontWeight: '800',
    letterSpacing: 0.6,
    textTransform: 'uppercase',
    color: semantic.danger,
    marginBottom: vs(6),
  },
  reviewCheckRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    paddingVertical: vs(5),
  },
  reviewCheckCopy: { flex: 1, marginLeft: hs(8) },
  reviewCheckKey: { fontSize: ms(13), fontWeight: '800', color: neutral.ink },
  reviewCheckHint: {
    fontSize: ms(12),
    color: neutral.inkSubtle,
    lineHeight: ms(17),
    marginTop: vs(1),
  },
  portalEditBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'stretch',
    justifyContent: 'center',
    gap: hs(6),
    marginTop: SPACE.BLOCK,
    paddingVertical: vs(10),
    borderRadius: ms(12),
    backgroundColor: neutral.card,
  },
  portalEditText: { fontSize: ms(13), fontWeight: '800', color: semantic.danger },
  portalEditLink: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: hs(4),
    marginTop: vs(8),
  },
  portalEditNote: {
    fontSize: ms(11),
    color: neutral.inkSubtle,
    lineHeight: ms(16),
    marginTop: vs(6),
  },
  reviewDone: { alignSelf: 'stretch', marginTop: SPACE.SECTION },
  shopList: { alignSelf: 'stretch', marginTop: SPACE.BLOCK },
  shopSection: { alignSelf: 'stretch', marginTop: SPACE.BLOCK },
  shopSectionHead: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'stretch',
    marginBottom: vs(4),
  },
  shopSectionTitle: {
    fontSize: ms(11),
    fontWeight: '600',
    letterSpacing: 0.6,
    textTransform: 'uppercase',
    color: neutral.inkSubtle,
  },
  shopSectionCount: {
    marginLeft: hs(8),
    paddingHorizontal: hs(6),
    paddingVertical: vs(1),
    borderRadius: ms(9),
    overflow: 'hidden',
    fontSize: ms(11),
    fontWeight: '600',
    color: neutral.inkMuted,
    backgroundColor: neutral.card,
  },
  shopSectionNote: {
    fontSize: ms(11),
    color: neutral.inkSubtle,
    lineHeight: ms(16),
    marginTop: vs(6),
  },
  shopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    alignSelf: 'stretch',
    paddingVertical: vs(8),
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: neutral.border,
  },
  shopRowCopy: { flex: 1, paddingRight: hs(12) },
  shopRowName: { fontSize: ms(13), fontWeight: '600', color: neutral.ink },
  shopRowMeta: { fontSize: ms(12), color: neutral.inkSubtle, marginTop: vs(2) },
  shopRowEnd: { alignItems: 'flex-end' },
  shopRowState: { fontSize: ms(11), fontWeight: '600', color: neutral.inkMuted },
  shopRowStateLive: { color: semantic.success },
  workspaceEyebrow: {
    alignSelf: 'stretch',
    textAlign: 'center',
    fontSize: ms(11),
    fontWeight: '600',
    letterSpacing: 0.8,
    textTransform: 'uppercase',
    color: neutral.inkSubtle,
    marginTop: vs(10),
  },
  addShopBlock: { alignSelf: 'stretch', marginTop: SPACE.SECTION },
  addShopBtn: {
    alignSelf: 'stretch',
    alignItems: 'center',
    justifyContent: 'center',
    height: Math.max(44, vs(44)),
    borderRadius: ms(14),
    backgroundColor: parentRamp.base,
  },
  addShopText: {
    fontSize: ms(12),
    fontWeight: '600',
    color: parentRamp.onBase,
    textTransform: 'uppercase',
  },
  addShopNote: {
    fontSize: ms(11),
    color: neutral.inkSubtle,
    lineHeight: ms(16),
    marginTop: vs(8),
    textAlign: 'center',
  },
  addingShopBar: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    alignSelf: 'stretch',
    backgroundColor: neutral.card,
    borderRadius: ms(14),
    padding: hs(14),
    marginBottom: SPACE.BLOCK,
  },
  addingShopCopy: { flex: 1, paddingRight: hs(12) },
  addingShopTitle: { fontSize: ms(13), fontWeight: '600', color: neutral.ink },
  addingShopBody: {
    fontSize: ms(11),
    color: neutral.inkSubtle,
    lineHeight: ms(16),
    marginTop: vs(2),
  },
  addingShopCancel: {
    fontSize: ms(12),
    fontWeight: '600',
    color: semantic.danger,
    textTransform: 'uppercase',
  },
  activeDownloadWrap: { alignSelf: 'stretch' },
  activeCard: {
    backgroundColor: neutral.card,
    borderRadius: ms(18),
    padding: hs(18),
    alignItems: 'center',
  },
  activeIcon: {
    width: ms(52),
    height: ms(52),
    borderRadius: ms(26),
    backgroundColor: semanticTint.success,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: SPACE.BLOCK,
  },
  activeTitle: {
    fontSize: ms(16),
    fontWeight: '900',
    color: neutral.ink,
    textAlign: 'center',
  },
  activeBody: {
    fontSize: ms(12),
    color: neutral.inkMuted,
    textAlign: 'center',
    lineHeight: ms(18),
    marginTop: vs(6),
    marginBottom: SPACE.SECTION,
  },
  downloadBtn: {
    alignSelf: 'stretch',
    alignItems: 'center',
    justifyContent: 'center',
    height: Math.max(48, vs(48)),
    borderRadius: ms(14),
    backgroundColor: parentRamp.base,
  },
  downloadBtnText: {
    fontSize: ms(13),
    fontWeight: '800',
    color: parentRamp.onBase,
    textTransform: 'uppercase',
  },
  iosNote: {
    fontSize: ms(11),
    color: neutral.inkMuted,
    textAlign: 'center',
    lineHeight: ms(16),
  },
});
