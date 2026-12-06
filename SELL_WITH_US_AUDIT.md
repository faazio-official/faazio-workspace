# "Sell with us" flow — verbatim audit

Every file below is reproduced byte-for-byte from the working tree; nothing is summarised or
elided. Line counts are the real `wc -l` values. Sections:

1. Customer app (React Native) — 2-page seller registration, validation, R2 upload, submit call
2. Backend (Go gateway) — route registration, auth middleware, request structs, service logic, SQL
3. Database — Postgres schema and every migration that touches sellers.sellers / seller_leads
4. Super admin (Next.js portal) — sellers list + detail, legacy seller-inquiries page
5. Landing page (TanStack Start) — sell-with-us page, form, API client, env, package.json



# 1. CUSTOMER APP (React Native)


---

## Page 1 + Page 2 — SellerRegistrationScreen.tsx (both form pages live in this one component)

`client/mobile/src/features/seller-onboarding/SellerRegistrationScreen.tsx`  (2268 lines)


```tsx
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
  type GeoState,
  type SellerApplication,
  type SellerApplicationInput,
  type SellerDocumentRequest,
  type SellerDraftDetails,
} from '@/services/api/GatewayClient';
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
  writeSellerDraft,
  type SellerDraft,
} from './sellerDraft';
import { DocumentRow, PaperField } from './components/FormControls';
import { openTrustedUrl } from '@/lib/externalLinks';
import { WEB_PORTAL_URL } from '@/lib/config';
import { portalEditPath, submissionChecks, submittedSummary } from './sellerSubmission';

type Props = NativeStackScreenProps<RootStackParamList, 'SellWithUs'>;

const CATEGORY_OPTIONS: { app: VendorDraft['app']; label: string }[] = [
  { app: 'MART', label: 'Mart' },
  { app: 'FOOD', label: 'Food' },
  { app: 'PHARMA', label: 'Pharma' },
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
  const path: string[] = [];
  if (vendor?.categoryId) {
    const top = vendor.categories.find((c) => c.id === vendor.categoryId);
    if (top) path.push(top.name);
    if (vendor.subCategoryId) {
      const sub = vendor.categories.find((c) => c.id === vendor.subCategoryId);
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
    categoryLabel: CATEGORY_OPTIONS.find((o) => o.app === vendor?.app)?.label ?? '',
    categoryPath: path.join(' › '),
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

  const toggleSameAsOwnerPhone = (shop: VendorDraft) => {
    const same = !shop.sameAsOwnerPhone;
    updateVendor(shop.key, {
      sameAsOwnerPhone: same,
      shopPhone: same ? ownerPhoneDigits : shop.shopPhone,
    });
  };

  // Keep a ticked shop number in step with the owner number, including while the owner edits it.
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
      subCategoryId: null,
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
  // the applicant fulfils these from this same screen.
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
  }, []);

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
        if (!alive || !draft || draftDisabledRef.current) return;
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
    if (!shop.categoryId) return 'Pick the shop’s category.';
    if (!shop.subCategoryId) return 'Pick the shop’s sub-category.';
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

  // Step 2 — licence, payout bank and passbook. An added shop rides on the account that was already
  // reviewed, so the bank and passbook block belongs to a first application only (0192).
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
    if (!addingShop) {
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
    }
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
      const passbook = addingShop
        ? undefined
        : await gateway.uploadSellerDocument(passbookUri!, ownerId);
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
        bankName: addingShop ? '' : form.bankName.trim(),
        bankAccountNumber: addingShop ? '' : form.bankAccountNumber.replace(/\D/g, ''),
        bankIfsc: addingShop ? '' : form.bankIfsc.trim().toUpperCase(),
        bankBeneficiary: addingShop ? '' : form.bankBeneficiary.trim(),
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
      setAddingShop(false);
      setSubmittedApps(vendorPayload.map((item) => item.app).filter(Boolean));
      // The application is on the server now — the local autosaved draft is no longer needed.
      draftDisabledRef.current = true;
      void clearSellerDraft(user?.id ?? '');
      void gateway.clearSellerDraft().catch(() => {});
    } catch (err) {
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
  // Reopen the form for another shop on the same account: owner/KYC/bank are already reviewed, so
  // they are carried over from the server copy and only the new shop is asked for.
  const startAnotherShop = () => {
    const r = result;
    if (!r) return;
    const accountPhone = (r.contactPhone ?? form.contactPhone).replace(/\D/g, '').slice(-10);
    setForm((prev) => ({
      ...prev,
      ownerName: r.ownerName || prev.ownerName,
      gstin: r.gstin || prev.gstin,
      pan: r.pan || prev.pan,
      businessAddress: r.businessAddress || prev.businessAddress,
      contactPhone: r.contactPhone || prev.contactPhone,
      contactEmail: r.contactEmail || prev.contactEmail,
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
          sameAsOwnerPhone: true,
          shopPhone: accountPhone,
        },
      ];
    });
    setAddingShop(true);
    setStep(1);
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
  // waiting (0192). Each live row carries its own change request; each waiting row states its
  // status instead of offering an action that cannot run yet.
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
        {shop.live ? (
          <TouchableOpacity
            style={styles.shopRowAction}
            onPress={() =>
              navigation.navigate('SellerPlatformFeeRequest', {
                sellerId: result?.sellerId,
                storeId: shop.key,
                app: shop.app,
                currentFeePct: shop.feePct,
              })
            }
            activeOpacity={0.8}
            accessibilityRole="button"
            accessibilityLabel={`Request a platform fee change for ${shop.name}`}
          >
            <AppText style={styles.shopRowActionText}>Request change</AppText>
          </TouchableOpacity>
        ) : null}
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
        accessibilityLabel="Register another category or shop"
      >
        <AppText style={styles.addShopText}>Register another shop</AppText>
      </TouchableOpacity>
      <AppText style={styles.addShopNote}>
        Each shop sells in one Mart category. Registering another keeps your live shops running
        while the new one is reviewed.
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
              onPress={handleOpenPortalEditor}
              accessibilityRole="button"
              accessibilityLabel="Fix these details in the seller portal"
            >
              <AppText style={styles.portalEditText}>Fix in the seller portal</AppText>
              <ExternalLink size={ms(15)} color={semantic.danger} strokeWidth={2.4} />
            </TouchableOpacity>
            <AppText style={styles.portalEditNote}>
              Needs your seller portal login (issued when a shop is approved). No login yet? Fix
              the fields below and submit again from this app.
            </AppText>
          </View>
        ) : applicationStatus === 'SUSPENDED' ? (
          <View style={styles.statusNoticeCard}>
            <AppText style={styles.statusNoticeTitle}>Seller account suspended</AppText>
            <AppText style={styles.statusNoticeBody}>
              Contact Faazio support to restore your seller account.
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
                onChangeText={(v) => updateShopPhone(shop.key, v)}
                keyboardType="phone-pad"
                maxLength={10}
                editable={!shop.sameAsOwnerPhone}
              />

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
                onChangeText={update('contactEmail')}
                keyboardType="email-address"
                autoCapitalize="none"
              />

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

              <SelectDropdown
                label={shop.app === 'FOOD' ? 'Restaurant type' : 'Shop category'}
                required
                searchable
                options={categoryOptions}
                value={shop.categoryId}
                onChange={(categoryId) => {
                  setCategoryChosen(true);
                  // A sub-category belongs to one root: changing the root clears any stale pick.
                  updateVendor(shop.key, { categoryId, subCategoryId: null });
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

              <SelectDropdown
                label="Sub-category"
                required
                searchable
                options={subCategoryOptions}
                value={shop.subCategoryId}
                onChange={(subCategoryId) => updateVendor(shop.key, { subCategoryId })}
                placeholder={
                  !shop.categoryId
                    ? 'Pick a category first'
                    : categoriesLoading
                      ? 'Loading sub-categories…'
                      : subCategoryOptions.length === 0
                        ? `No sub-categories under this ${shop.app === 'FOOD' ? 'restaurant type' : 'category'}`
                        : 'Search and select a sub-category'
                }
                disabled={!shop.categoryId || categoriesLoading || subCategoryOptions.length === 0}
              />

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
    fontSize: ms(10),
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
  shopRowAction: { minHeight: 44, justifyContent: 'center', marginTop: vs(2) },
  shopRowActionText: {
    fontSize: ms(11),
    fontWeight: '600',
    color: parentRamp.base,
    textTransform: 'uppercase',
  },
  workspaceEyebrow: {
    alignSelf: 'stretch',
    textAlign: 'center',
    fontSize: ms(10),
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
```


---

## Validation / submit result mapping — sellerSubmission.ts

`client/mobile/src/features/seller-onboarding/sellerSubmission.ts`  (168 lines)


```ts
import type {
  SellerApplication,
  SellerApplicationVendor,
} from '@/services/api/GatewayClient';

/** One submitted value, shown as a label/value row on the under-review card. */
export interface SubmissionRow {
  key: string;
  value: string;
}

/** One check the reviewer (or the applicant) can verify on a rejected application. */
export interface SubmissionCheck {
  key: string;
  ok: boolean;
  /** What to change when `ok` is false — the field name plus the fix. */
  hint: string;
  /** The portal page that edits this field. */
  target: '/seller/stores' | '/seller/settings';
}

const APP_LABEL: Record<string, string> = {
  MART: 'Mart',
  FOOD: 'Food',
  PHARMA: 'Pharma',
};

/** The licence that decides a shop's trade, keyed by the app brand it sells in. */
export interface VendorLicence {
  name: string;
  number: string;
  /** CDN/object key of the uploaded certificate; empty when none was sent. */
  documentKey: string;
  required: boolean;
}

export function licenceOf(vendor?: SellerApplicationVendor | null): VendorLicence {
  switch ((vendor?.app ?? '').toUpperCase()) {
    case 'PHARMA':
      return {
        name: 'Drug licence',
        number: vendor?.drugLicenseNumber?.trim() ?? '',
        documentKey: vendor?.drugLicenseCertKey?.trim() ?? '',
        required: true,
      };
    case 'FOOD':
      return {
        name: 'FSSAI licence',
        number: vendor?.fssaiNumber?.trim() ?? '',
        documentKey: vendor?.fssaiCertKey?.trim() ?? '',
        required: true,
      };
    default:
      return {
        name: 'Shop certificate',
        number: vendor?.fssaiNumber?.trim() ?? '',
        documentKey: vendor?.fssaiCertKey?.trim() ?? '',
        required: false,
      };
  }
}

/** "12345678901234 · document attached", "… · document missing", or "Not provided". */
export function describeLicence(licence: VendorLicence): string {
  if (!licence.number && !licence.documentKey) {
    return licence.required ? 'Not provided' : 'Not provided (optional)';
  }
  const number = licence.number || 'Number missing';
  const document = licence.documentKey ? 'document attached' : 'document missing';
  return `${number} · ${document}`;
}

function submittedOn(iso?: string): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

/**
 * The shop exactly as the gateway stored it, so a merchant waiting for review (or fixing a
 * rejected application) sees the values they submitted rather than the empty form.
 */
export function submittedSummary(app?: SellerApplication | null): SubmissionRow[] {
  const rows: SubmissionRow[] = [];
  const vendor = app?.vendors?.[0];
  const appLabel = vendor ? (APP_LABEL[(vendor.app ?? '').toUpperCase()] ?? vendor.app) : '';
  const licence = licenceOf(vendor);

  const shopName = vendor?.name?.trim() || app?.shopName?.trim();
  if (shopName) rows.push({ key: 'Shop', value: shopName });
  if (appLabel) rows.push({ key: 'App', value: appLabel });
  // The picks themselves, resolved server-side from the taxonomy, so the merchant sees the stored
  // category and sub-category rather than the raw ids.
  if (vendor?.sellerCategoryName) rows.push({ key: 'Category', value: vendor.sellerCategoryName });
  if (vendor?.sellerSubCategoryName) {
    rows.push({ key: 'Sub-category', value: vendor.sellerSubCategoryName });
  }
  if (vendor) rows.push({ key: 'Licence', value: `${licence.name}: ${describeLicence(licence)}` });
  const address = vendor?.address?.trim() || app?.businessAddress?.trim();
  if (address) rows.push({ key: 'Address', value: address });
  const phone = vendor?.phone?.trim() || app?.contactPhone?.trim();
  if (phone) rows.push({ key: 'Phone', value: phone });
  const submitted = submittedOn(app?.createdAt);
  if (submitted) rows.push({ key: 'Submitted', value: submitted });
  return rows;
}

/**
 * What a rejected applicant has to change: only fields whose submitted value is genuinely
 * missing, so the notice names the failing field instead of repeating generic advice.
 */
export function submissionChecks(app?: SellerApplication | null): SubmissionCheck[] {
  const vendor = app?.vendors?.[0];
  const licence = licenceOf(vendor);
  const checks: SubmissionCheck[] = [];

  if (licence.required && !licence.number) {
    checks.push({
      key: licence.name,
      ok: false,
      hint: `Enter the ${licence.name.toLowerCase()} number.`,
      target: '/seller/stores',
    });
  }
  if (licence.required && !licence.documentKey) {
    checks.push({
      key: `${licence.name} document`,
      ok: false,
      hint: `Capture a clear photo of the ${licence.name.toLowerCase()}.`,
      target: '/seller/stores',
    });
  }
  if (vendor && !(vendor.address ?? '').trim()) {
    checks.push({
      key: 'Shop address',
      ok: false,
      hint: 'Add the shop address.',
      target: '/seller/stores',
    });
  }
  if (vendor && (vendor.photoUrls ?? vendor.photoKeys ?? []).length === 0) {
    checks.push({
      key: 'Shop photo',
      ok: false,
      hint: 'Upload a shop-front photo.',
      target: '/seller/stores',
    });
  }
  if (!(app?.pan ?? '').trim()) {
    checks.push({
      key: 'Owner PAN',
      ok: false,
      hint: 'Enter the owner PAN number.',
      target: '/seller/settings',
    });
  }
  return checks;
}

/** The portal page that fixes the first failing field ('/seller/settings' when nothing fails). */
export function portalEditPath(app?: SellerApplication | null): string {
  return submissionChecks(app).find((check) => !check.ok)?.target ?? '/seller/settings';
}
```


---

## Draft persistence — sellerDraft.ts

`client/mobile/src/features/seller-onboarding/sellerDraft.ts`  (250 lines)


```ts
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { AppBrand } from '@data/types';
import type { VendorDraft } from './components/ShopCard';

/**
 * Local, device-only draft of the "Sell with us" onboarding form. The screen autosaves on every
 * change (no separate Save button) and restores the draft on the next open, so a half-filled
 * application survives leaving the screen, backgrounding or an app restart.
 *
 * Scope and honesty:
 * - A key is per signed-in account (`user?.id`, else `anon`) so one account's draft never leaks into
 *   another's form on a shared device.
 * - The OTP signature is deliberately NOT stored: it is a live Firebase confirmation, so the phone
 *   must be re-verified on a fresh open. The phone number itself is kept.
 * - Captured image URIs point at the app's local cache (Vision Camera `takePhoto`). They usually
 *   survive restarts but the OS may purge them; a missing file simply makes that field need a
 *   re-capture at submit time. We never upload or copy KYC bytes to persist a draft.
 * - This is the user's own data on their own device; nothing here is sent to the gateway.
 */

const VERSION = 1;

/** One shop, reduced to persisted fields (server-fetched `categories` are re-loaded on restore). */
export interface DraftVendor {
  key: string;
  app: AppBrand;
  shopName: string;
  shopPhone: string;
  sameAsOwnerPhone: boolean;
  shopAddress: string;
  platformFee: string;
  categoryId: string | null;
  subCategoryId: string | null;
  fssaiNumber: string;
  fssaiUri: string | null;
  drugLicenseNumber: string;
  drugLicenseUri: string | null;
  shopPhotoUris: string[];
  sameAsAccountBank: boolean;
  bankName: string;
  bankAccountNumber: string;
  bankIfsc: string;
  bankBeneficiary: string;
  latitude?: number;
  longitude?: number;
  pinnedAddress: string;
}

export interface DraftForm {
  ownerName: string;
  gstin: string;
  pan: string;
  businessAddress: string;
  contactPhone: string;
  contactEmail: string;
  stateCode: string;
  districtCode: string;
  bankName: string;
  bankAccountNumber: string;
  bankIfsc: string;
  bankBeneficiary: string;
}

export interface SellerDraft {
  version: number;
  updatedAt: number;
  phoneCountry: string;
  form: DraftForm;
  vendors: DraftVendor[];
  passbookUri: string | null;
  tierCode: string | null;
}

function keyFor(userKey: string): string {
  return `faazio:seller-onboarding:draft:v${VERSION}:${userKey || 'anon'}`;
}

function toDraftVendor(v: VendorDraft): DraftVendor {
  return {
    key: v.key,
    app: v.app,
    shopName: v.shopName,
    shopPhone: v.shopPhone,
    sameAsOwnerPhone: v.sameAsOwnerPhone,
    shopAddress: v.shopAddress,
    platformFee: v.platformFee,
    categoryId: v.categoryId,
    subCategoryId: v.subCategoryId,
    fssaiNumber: v.fssaiNumber,
    fssaiUri: v.fssaiUri,
    drugLicenseNumber: v.drugLicenseNumber,
    drugLicenseUri: v.drugLicenseUri,
    shopPhotoUris: v.shopPhotoUris,
    sameAsAccountBank: v.sameAsAccountBank,
    bankName: v.bankName,
    bankAccountNumber: v.bankAccountNumber,
    bankIfsc: v.bankIfsc,
    bankBeneficiary: v.bankBeneficiary,
    latitude: v.latitude,
    longitude: v.longitude,
    pinnedAddress: v.pinnedAddress,
  };
}

/** Rebuild a full `VendorDraft` from a stored one; the category list is fetched again on restore.
 * Every field is coerced so a partially-written/corrupt blob can never yield `undefined` strings
 * (which would crash `.trim()` in validation or render an empty label). */
export function restoreVendor(d: DraftVendor): VendorDraft {
  const str = (v: unknown): string => (typeof v === 'string' ? v : '');
  return {
    key: str(d.key) || `v-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    app: d.app === 'FOOD' || d.app === 'PHARMA' || d.app === 'MART' ? d.app : 'MART',
    shopName: str(d.shopName),
    shopPhone: str(d.shopPhone),
    // Older drafts predate the tick: keep their typed shop number rather than overwriting it.
    sameAsOwnerPhone: d.sameAsOwnerPhone === true,
    shopAddress: str(d.shopAddress),
    platformFee: str(d.platformFee) || '10',
    categoryId: typeof d.categoryId === 'string' ? d.categoryId : null,
    subCategoryId: typeof d.subCategoryId === 'string' ? d.subCategoryId : null,
    fssaiNumber: str(d.fssaiNumber),
    fssaiUri: typeof d.fssaiUri === 'string' ? d.fssaiUri : null,
    drugLicenseNumber: str(d.drugLicenseNumber),
    drugLicenseUri: typeof d.drugLicenseUri === 'string' ? d.drugLicenseUri : null,
    shopPhotoUris: Array.isArray(d.shopPhotoUris)
      ? d.shopPhotoUris.filter((u): u is string => typeof u === 'string')
      : [],
    sameAsAccountBank: d.sameAsAccountBank !== false,
    bankName: str(d.bankName),
    bankAccountNumber: str(d.bankAccountNumber),
    bankIfsc: str(d.bankIfsc),
    bankBeneficiary: str(d.bankBeneficiary),
    latitude: typeof d.latitude === 'number' ? d.latitude : undefined,
    longitude: typeof d.longitude === 'number' ? d.longitude : undefined,
    pinnedAddress: str(d.pinnedAddress),
    categories: [],
    categoriesLoading: false,
  };
}

/** True when the draft holds anything worth restoring (so an emptied form clears its draft). */
export function hasDraftContent(draft: SellerDraft): boolean {
  const f = draft.form;
  const filled = (v: unknown): boolean => typeof v === 'string' && v.trim().length > 0;
  const formFilled =
    filled(f.ownerName) ||
    filled(f.gstin) ||
    filled(f.pan) ||
    filled(f.businessAddress) ||
    filled(f.contactEmail) ||
    filled(f.bankName) ||
    filled(f.bankAccountNumber) ||
    filled(f.bankIfsc) ||
    filled(f.bankBeneficiary);
  if (formFilled || draft.passbookUri || draft.tierCode) return true;
  return draft.vendors.some(
    (v) =>
      filled(v.shopName) ||
      filled(v.shopAddress) ||
      filled(v.fssaiNumber) ||
      Boolean(v.fssaiUri) ||
      filled(v.drugLicenseNumber) ||
      Boolean(v.drugLicenseUri) ||
      (Array.isArray(v.shopPhotoUris) && v.shopPhotoUris.length > 0) ||
      v.latitude != null ||
      v.longitude != null ||
      filled(v.bankName) ||
      Boolean(v.categoryId) ||
      Boolean(v.subCategoryId),
  );
}

export function buildDraft(input: {
  form: DraftForm;
  vendors: VendorDraft[];
  passbookUri: string | null;
  tierCode: string | null;
  phoneCountry: string;
}): SellerDraft {
  return {
    version: VERSION,
    updatedAt: Date.now(),
    phoneCountry: input.phoneCountry,
    form: input.form,
    vendors: input.vendors.map(toDraftVendor),
    passbookUri: input.passbookUri,
    tierCode: input.tierCode,
  };
}

/** Read + validate the stored draft for one account. Corrupt/other-version data is ignored. */
export async function readSellerDraft(userKey: string): Promise<SellerDraft | null> {
  try {
    const raw = await AsyncStorage.getItem(keyFor(userKey));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SellerDraft>;
    if (!parsed || parsed.version !== VERSION || !parsed.form || !Array.isArray(parsed.vendors)) {
      return null;
    }
    return {
      version: VERSION,
      updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now(),
      phoneCountry: typeof parsed.phoneCountry === 'string' ? parsed.phoneCountry : '',
      form: parsed.form as DraftForm,
      vendors: parsed.vendors as DraftVendor[],
      passbookUri: parsed.passbookUri ?? null,
      tierCode: parsed.tierCode ?? null,
    };
  } catch {
    return null;
  }
}

/** Persist a draft. Best-effort: storage failure never blocks the form. */
export async function writeSellerDraft(userKey: string, draft: SellerDraft): Promise<void> {
  try {
    await AsyncStorage.setItem(keyFor(userKey), JSON.stringify(draft));
  } catch {
    // Device storage full/unavailable — the in-memory form still works.
  }
}

/** Remove a draft (after a successful submit or when an application is already on the server). */
export async function clearSellerDraft(userKey: string): Promise<void> {
  try {
    await AsyncStorage.removeItem(keyFor(userKey));
  } catch {
    // ignore
  }
}

/**
 * The shop the seller shell last had open. The seller-shell WebView reopens the portal scoped to it
 * on a cold start, so it is seller state too and must be dropped with the rest.
 */
export const SELLER_LAST_VENDOR_KEY = 'faazio.seller.lastVendorId';

/**
 * Drop every local trace of a seller identity. Used when the server says this account has no seller
 * any more (`GET /sellers/me` → 404), e.g. after an admin purge: the seller shell would otherwise
 * keep reopening a shop that no longer exists.
 */
export async function clearSellerCaches(userKey: string): Promise<void> {
  await clearSellerDraft(userKey);
  try {
    await AsyncStorage.removeItem(SELLER_LAST_VENDOR_KEY);
  } catch {
    // ignore
  }
}
```


---

## Location picker — SellerLocationPicker.tsx

`client/mobile/src/features/seller-onboarding/SellerLocationPicker.tsx`  (585 lines)


```tsx
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import MapView, { Marker, PROVIDER_GOOGLE } from 'react-native-maps';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { LocateFixed, MapPin, Navigation, Search, X } from 'lucide-react-native';
import AppText from '@/components/AppText';
import OverlaySurface from '@/components/shared/OverlaySurface';
import AppTextInput from '@/components/AppTextInput';
import PreciseLocationSheet from '@/components/shared/PreciseLocationSheet';
import { ms, vs, hs } from '@/utils/responsive';
import {
  getBestEffortCurrentPosition,
  getCurrentPosition,
  isLocationServicesEnabled,
  requestEnableLocation,
  requestLocationAccess,
  reverseGeocode,
  type Coordinates,
} from '@/services/location';
import {
  resolvePlaceLocation,
  usePlaceAutocomplete,
} from '@/hooks/usePlaceAutocomplete';
import { useLocationStore } from '@/state/locationStore';
import { parentRamp, neutral, semantic } from '@/theme/brandTokens';

interface Props {
  visible: boolean;
  initial: Coordinates | null;
  onCancel: () => void;
  onPick: (selection: { coordinates: Coordinates; address: string }) => void;
}

function coordsLabel(point: Coordinates): string {
  return `${point.latitude.toFixed(5)}, ${point.longitude.toFixed(5)}`;
}

// Viewport centre when there is no existing pin and no live fix. Karaikal town — the service area's
// home. This is only the map's initial camera position, never a submitted shop location.
const MAP_FALLBACK = { latitude: 10.9254, longitude: 79.838 };
const MAP_DELTA = 0.008;

/**
 * Foreground shop-pin picker for seller onboarding.
 *
 * The primary control is a native map with a draggable marker (matching the landing page's
 * sell-with-us form), so a seller can place the pin on the shop door itself. Search and "use my
 * current location" stay as the reliable alternatives: on a build whose Android Maps key is missing
 * or mismatched the tiles can render blank, but a search result or a live fix still drops a real
 * pin. A pin only counts once it is real (a tap/drag on the map, a search result, or a live fix).
 */
export default function SellerLocationPicker({
  visible,
  initial,
  onCancel,
  onPick,
}: Props) {
  const insets = useSafeAreaInsets();
  const mapRef = useRef<MapView>(null);

  const [pin, setPin] = useState<Coordinates | null>(null);
  const [address, setAddress] = useState('');
  const [query, setQuery] = useState('');
  const [error, setError] = useState('');
  const [locating, setLocating] = useState(false);
  const [resolving, setResolving] = useState(false);
  const [accuracySheetVisible, setAccuracySheetVisible] = useState(false);

  // Select the store object itself (stable identity between store updates) and derive the point
  // with useMemo — a selector returning a fresh object per call breaks useSyncExternalStore's
  // snapshot cache and re-renders forever ("Maximum update depth exceeded").
  const activeLocation = useLocationStore((s) => s.activeLocation);
  const stored = useMemo(
    () =>
      activeLocation &&
      typeof activeLocation.latitude === 'number' &&
      typeof activeLocation.longitude === 'number' &&
      !(activeLocation.latitude === 0 && activeLocation.longitude === 0)
        ? { latitude: activeLocation.latitude, longitude: activeLocation.longitude }
        : null,
    [activeLocation],
  );

  // The marker is drawn for a real point (existing pin, parent-supplied pin, or live fix); with no
  // real point yet it sits at the camera centre (`MAP_FALLBACK`), where a tap or drag replaces it.
  // The map must never open pinless, or the "tap or drag the pin" hint points at nothing.
  const realPoint = pin ?? initial ?? stored;
  const centre = realPoint ?? MAP_FALLBACK;
  const markerPoint = centre;

  // Blank tiles (a missing or wrongly restricted Android Maps key) fire no load callback. Detect it
  // and point the seller at search / current location instead of leaving a silent beige rectangle.
  const [mapLoaded, setMapLoaded] = useState(false);
  const [mapUnavailable, setMapUnavailable] = useState(false);
  useEffect(() => {
    if (!visible) {
      setMapLoaded(false);
      setMapUnavailable(false);
      return;
    }
    const timer = setTimeout(() => setMapUnavailable((unavailable) => unavailable || !mapLoaded), 6000);
    return () => clearTimeout(timer);
  }, [visible, mapLoaded]);

  const focusMap = (point: Coordinates) => {
    mapRef.current?.animateToRegion(
      {
        latitude: point.latitude,
        longitude: point.longitude,
        latitudeDelta: MAP_DELTA,
        longitudeDelta: MAP_DELTA,
      },
      300,
    );
  };

  const { suggestions, loading: suggestionsLoading, enabled: placesEnabled } =
    usePlaceAutocomplete(query, pin ?? initial ?? stored);

  useEffect(() => {
    if (!visible) return;
    setQuery('');
    setError('');
    setAddress('');
    setAccuracySheetVisible(false);
    if (initial) {
      setPin(initial);
      focusMap(initial);
      void resolveAddress(initial);
    } else {
      setPin(null);
    }
    // Reset only when the modal opens; picking updates deliberately.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  const resolveAddress = async (point: Coordinates) => {
    setResolving(true);
    const place = await reverseGeocode(point.latitude, point.longitude);
    // `adminDistrict` is the revenue district the coverage master is keyed on (Tiruchirappalli, not
    // the taluk `district`/`city` may name), so it must reach the seller form's address string.
    const parts: string[] = [];
    for (const part of [place?.name, place?.street, place?.adminDistrict, place?.district, place?.city, place?.region]) {
      const value = part?.trim();
      if (value && !parts.some((seen) => seen.toLowerCase() === value.toLowerCase())) parts.push(value);
    }
    const formatted = parts.join(', ') || coordsLabel(point);
    setAddress(formatted);
    setResolving(false);
  };

  const selectPoint = (point: Coordinates, formatted?: string) => {
    setPin(point);
    focusMap(point);
    setError('');
    setQuery('');
    if (formatted) {
      setAddress(formatted);
    } else {
      setAddress('');
      void resolveAddress(point);
    }
  };

  const pickSuggestion = async (placeId: string) => {
    setResolving(true);
    const resolved = await resolvePlaceLocation(placeId);
    setResolving(false);
    if (!resolved) {
      setError('Could not find that place. Try another search or use your current location.');
      return;
    }
    selectPoint(resolved.coordinates, resolved.address);
  };

  const useMyLocation = async () => {
    setError('');
    setLocating(true);
    try {
      // iOS's global Location Services switch has no in-app prompt — explain and point to Settings.
      if (Platform.OS === 'ios' && !(await isLocationServicesEnabled())) {
        setError(
          'Turn on Location Services in Settings → Privacy & Security → Location Services, then try again.',
        );
        return;
      }
      const access = await requestLocationAccess();
      if (access !== 'granted' && access !== 'approximate') {
        if (access === 'blocked') {
          setError(
            'Location access is off for Faazio. Enable it in Settings → Location, then use the Open settings button below.',
          );
        } else {
          setError(
            'Location permission is required to pin your shop. You can still search for its address.',
          );
        }
        return;
      }
      if (!(await isLocationServicesEnabled())) {
        const enabled = await requestEnableLocation();
        if (enabled !== 'enabled') {
          setError('Turn on device location (GPS) to use your current location.');
          return;
        }
      }
      const fix =
        access === 'approximate'
          ? await getCurrentPosition({
              highAccuracy: false,
              maximumAge: 60000,
              timeout: 10000,
            })
          : await getBestEffortCurrentPosition();
      selectPoint({ latitude: fix.latitude, longitude: fix.longitude });
      if (access === 'approximate') {
        setAccuracySheetVisible(true);
      }
    } catch {
      setError(
        'We could not get your location right now. Try again, or search for the shop address.',
      );
    } finally {
      setLocating(false);
    }
  };

  const confirm = () => {
    if (!pin) return;
    onPick({ coordinates: pin, address: address || coordsLabel(pin) });
  };

  return (
      <OverlaySurface visible={visible} onRequestClose={onCancel} fade={false}>
        <View style={[styles.container, { paddingTop: insets.top + vs(8) }]}>
          <View style={styles.header}>
          <Pressable
            onPress={onCancel}
            style={styles.iconBtn}
            accessibilityRole="button"
            accessibilityLabel="Close"
          >
            <X size={ms(20)} color={neutral.ink} />
          </Pressable>
          <AppText style={styles.title}>Pin your shop</AppText>
          <View style={styles.iconBtn} />
        </View>

        <View style={styles.mapCard}>
          {visible ? (
            <MapView
              ref={mapRef}
              style={styles.flex}
              provider={Platform.OS === 'android' ? PROVIDER_GOOGLE : undefined}
              initialRegion={{
                latitude: centre.latitude,
                longitude: centre.longitude,
                latitudeDelta: MAP_DELTA,
                longitudeDelta: MAP_DELTA,
              }}
              onPress={(event) => selectPoint(event.nativeEvent.coordinate)}
              onMapLoaded={() => setMapLoaded(true)}
              accessibilityLabel="Shop location map"
              accessibilityHint="Tap the map or drag the pin onto your shop"
            >
              <Marker
                coordinate={markerPoint}
                draggable
                pinColor={semantic.danger}
                onDragEnd={(event) => selectPoint(event.nativeEvent.coordinate)}
                title="Shop location"
              />
            </MapView>
          ) : null}
          <View style={styles.mapHint} pointerEvents="none">
            <MapPin size={ms(13)} color={neutral.card} />
            <AppText style={styles.mapHintText}>Tap or drag the pin onto your shop</AppText>
          </View>
          {mapUnavailable ? (
            <View style={styles.mapNotice} pointerEvents="none">
              <MapPin size={ms(30)} color={semantic.danger} fill={semantic.danger} strokeWidth={1.6} />
              <AppText style={styles.mapNoticeText}>
                Map tiles aren’t loading on this device — set the pin with search or your current
                location below.
              </AppText>
            </View>
          ) : null}
        </View>

        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          style={styles.flex}
        >
          <ScrollView
            style={styles.flex}
            contentContainerStyle={styles.content}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
          >
            <AppText style={styles.helper}>
              Tap the map or drag the pin onto your shop, search its address, or use your current
              location. This pin sets your state, district and where customers see the shop.
            </AppText>

            <View style={styles.searchRow}>
              <Search size={ms(17)} color={neutral.inkSubtle} />
              <AppTextInput
                style={styles.searchInput}
                placeholder="Search shop address or area"
                placeholderTextColor={neutral.inkSubtle}
                value={query}
                onChangeText={(value) => {
                  setError('');
                  setQuery(value);
                }}
                autoCapitalize="none"
                returnKeyType="search"
              />
              {query.length > 0 ? (
                <Pressable
                  onPress={() => setQuery('')}
                  hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
                  accessibilityRole="button"
                  accessibilityLabel="Clear search"
                >
                  <X size={ms(13)} color={neutral.inkMuted} />
                </Pressable>
              ) : null}
            </View>

            {query.trim().length >= 3 ? (
              <View style={styles.suggestions}>
                {suggestionsLoading || resolving ? (
                  <ActivityIndicator color={parentRamp.base} style={styles.inlineLoader} />
                ) : suggestions.length > 0 ? (
                  suggestions.map((item) => (
                    <Pressable
                      key={item.placeId}
                      style={({ pressed }) => [
                        styles.suggestionRow,
                        pressed && { backgroundColor: neutral.surfaceAlt },
                      ]}
                      onPress={() => void pickSuggestion(item.placeId)}
                      accessibilityRole="button"
                    >
                      <Navigation
                        size={ms(14)}
                        color={neutral.inkSubtle}
                        style={{ transform: [{ rotate: '135deg' }] }}
                      />
                      <View style={styles.flex}>
                        <AppText style={styles.suggestionTitle}>{item.title}</AppText>
                        {item.subtitle ? (
                          <AppText style={styles.suggestionSubtitle}>{item.subtitle}</AppText>
                        ) : null}
                      </View>
                    </Pressable>
                  ))
                ) : (
                  <AppText style={styles.emptyText}>
                    {placesEnabled
                      ? 'No matching places. Try a different area or use your current location.'
                      : 'Address search is unavailable right now. Use your current location.'}
                  </AppText>
                )}
              </View>
            ) : null}

            <Pressable
              style={({ pressed }) => [styles.locateBtn, pressed && { opacity: 0.75 }]}
              onPress={() => void useMyLocation()}
              disabled={locating}
              accessibilityRole="button"
              accessibilityLabel="Use my current location"
              accessibilityState={{ busy: locating }}
            >
              {locating ? (
                <ActivityIndicator size="small" color={parentRamp.base} />
              ) : (
                <LocateFixed size={ms(16)} color={parentRamp.base} />
              )}
              <AppText style={styles.locateText}>Use my current location</AppText>
            </Pressable>

            {error ? (
              <View style={styles.errorBlock}>
                <AppText style={styles.errorText}>{error}</AppText>
                <Pressable
                  onPress={() => void Linking.openSettings()}
                  accessibilityRole="button"
                  accessibilityLabel="Open device settings"
                  style={styles.settingsLink}
                >
                  <AppText style={styles.settingsLinkText}>Open settings</AppText>
                </Pressable>
              </View>
            ) : null}

            <View style={styles.pinRow}>
              <MapPin size={ms(18)} color={parentRamp.base} />
              <View style={styles.flex}>
                <AppText style={styles.pinLabel}>Selected shop point</AppText>
                <AppText style={styles.pinValue} numberOfLines={3}>
                  {!pin
                    ? 'Search or use your current location to drop the shop pin'
                    : resolving
                      ? 'Resolving address…'
                      : address}
                </AppText>
              </View>
            </View>
          </ScrollView>
        </KeyboardAvoidingView>

        <View style={[styles.footer, { paddingBottom: insets.bottom + vs(14) }]}>
          <Pressable
            style={({ pressed }) => [
              styles.confirmBtn,
              pressed && { opacity: 0.9 },
              (!pin || resolving) && styles.confirmBtnDisabled,
            ]}
            onPress={confirm}
            disabled={!pin || resolving}
            accessibilityRole="button"
            accessibilityLabel="Confirm shop pin"
            accessibilityState={{ disabled: !pin || resolving }}
          >
            <AppText style={styles.confirmText}>Confirm pin</AppText>
          </Pressable>
        </View>
        <PreciseLocationSheet
          visible={accuracySheetVisible}
          onClose={() => setAccuracySheetVisible(false)}
        />
      </View>
    </OverlaySurface>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: neutral.card },
  flex: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: hs(16),
    paddingBottom: vs(10),
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: neutral.border,
  },
  iconBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  title: { fontSize: ms(15), fontWeight: '800', color: neutral.ink },
  mapCard: {
    height: vs(220),
    marginHorizontal: hs(16),
    marginTop: vs(12),
    borderRadius: ms(14),
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: neutral.border,
    backgroundColor: neutral.surface,
  },
  mapHint: {
    position: 'absolute',
    left: hs(10),
    top: vs(10),
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(6),
    paddingHorizontal: hs(10),
    paddingVertical: vs(5),
    borderRadius: ms(8),
    backgroundColor: 'rgba(15,23,42,0.62)',
  },
  mapHintText: { fontSize: ms(10.5), fontWeight: '700', color: neutral.card },
  mapNotice: {
    position: 'absolute',
    left: hs(10),
    right: hs(10),
    bottom: vs(10),
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(10),
    paddingHorizontal: hs(10),
    paddingVertical: vs(8),
    borderRadius: ms(10),
    backgroundColor: neutral.surface,
    borderWidth: 1,
    borderColor: semantic.danger,
  },
  mapNoticeText: { flex: 1, fontSize: ms(10.5), fontWeight: '600', color: neutral.ink, lineHeight: ms(15) },
  content: { paddingHorizontal: hs(16), paddingTop: vs(14), paddingBottom: vs(24) },
  helper: { fontSize: ms(11.5), color: neutral.inkMuted, lineHeight: ms(17), marginBottom: vs(14) },
  searchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(10),
    height: Math.max(44, vs(44)),
    paddingHorizontal: hs(14),
    borderRadius: ms(12),
    borderWidth: 1,
    borderColor: neutral.border,
    backgroundColor: neutral.surface,
  },
  searchInput: { flex: 1, fontSize: ms(12.5), fontWeight: '600', color: neutral.ink },
  suggestions: { marginTop: vs(8) },
  inlineLoader: { alignSelf: 'center', marginVertical: vs(12) },
  suggestionRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: hs(10),
    paddingVertical: vs(10),
    paddingHorizontal: hs(8),
    borderRadius: ms(10),
  },
  suggestionTitle: { fontSize: ms(12.5), fontWeight: '600', color: neutral.ink },
  suggestionSubtitle: { fontSize: ms(11), color: neutral.inkSubtle, marginTop: vs(2) },
  emptyText: { fontSize: ms(11.5), color: neutral.inkSubtle, paddingVertical: vs(8) },
  locateBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: hs(8),
    minHeight: 44,
    paddingVertical: vs(11),
    borderRadius: ms(10),
    backgroundColor: parentRamp.tint,
    marginTop: vs(12),
  },
  locateText: { fontSize: ms(12), fontWeight: '800', color: parentRamp.base },
  errorBlock: { marginTop: vs(10) },
  errorText: { fontSize: ms(11.5), color: semantic.danger, fontWeight: '600', lineHeight: ms(16) },
  settingsLink: { minHeight: 36, justifyContent: 'center', alignSelf: 'flex-start' },
  settingsLinkText: {
    fontSize: ms(12),
    fontWeight: '600',
    color: parentRamp.base,
    textDecorationLine: 'underline',
  },
  pinRow: {
    flexDirection: 'row',
    gap: hs(10),
    alignItems: 'flex-start',
    marginTop: vs(16),
    padding: hs(12),
    borderRadius: ms(12),
    borderWidth: 1,
    borderColor: neutral.border,
    backgroundColor: neutral.surface,
  },
  pinLabel: {
    fontSize: ms(11),
    fontWeight: '700',
    color: neutral.ink,
    textTransform: 'uppercase',
  },
  pinValue: { fontSize: ms(12), fontWeight: '600', color: neutral.ink, marginTop: vs(2) },
  footer: {
    paddingHorizontal: hs(16),
    paddingTop: vs(10),
    borderTopWidth: StyleSheet.hairlineWidth,
    borderColor: neutral.border,
    backgroundColor: neutral.card,
  },
  confirmBtn: {
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 48,
    paddingVertical: vs(12),
    borderRadius: ms(10),
    backgroundColor: parentRamp.base,
  },
  confirmText: { fontSize: ms(12.5), fontWeight: '800', color: neutral.card },
  confirmBtnDisabled: { opacity: 0.4 },
});
```


---

## Child components — FormControls.tsx

`client/mobile/src/features/seller-onboarding/components/FormControls.tsx`  (222 lines)


```tsx
import React from 'react';
import { StyleSheet, TouchableOpacity, View } from 'react-native';
import { Camera, BadgeCheck } from 'lucide-react-native';
import AppText from '@/components/AppText';
import AppTextInput from '@/components/AppTextInput';
import { hs, ms, vs } from '@/utils/responsive';
import { neutral, parentRamp } from '@/theme/brandTokens';

export interface TextInputFieldProps {
  label: string;
  placeholder: string;
  value: string;
  onChangeText?: (value: string) => void;
  autoCapitalize?: 'none' | 'sentences' | 'words' | 'characters';
  keyboardType?: 'default' | 'phone-pad' | 'number-pad' | 'email-address';
  maxLength?: number;
  editable?: boolean;
}

export function TextInputField({
  label,
  placeholder,
  value,
  onChangeText,
  autoCapitalize,
  keyboardType,
  maxLength,
  editable = true,
}: TextInputFieldProps) {
  return (
    <View style={styles.fieldWrap}>
      <AppText style={styles.inputLabel}>{label}</AppText>
      <AppTextInput
        style={[styles.input, !editable && styles.inputReadOnly]}
        placeholder={placeholder}
        placeholderTextColor={neutral.inkSubtle}
        value={value}
        onChangeText={onChangeText}
        autoCapitalize={autoCapitalize}
        keyboardType={keyboardType}
        maxLength={maxLength}
        editable={editable}
      />
    </View>
  );
}

export interface PaperFieldProps extends Omit<TextInputFieldProps, 'label'> {
  label: string;
  required?: boolean;
  hint?: string;
  /** Fixed text shown inline before the value, e.g. a `+91` dial code. */
  prefix?: string;
}

/**
 * Underline field used by the two-step application sheet: label above, hairline rule under the value,
 * no boxed chrome. Reads like the printed form it replaces.
 */
export function PaperField({
  label,
  placeholder,
  value,
  onChangeText,
  autoCapitalize,
  keyboardType,
  maxLength,
  editable = true,
  required = false,
  hint,
  prefix,
}: PaperFieldProps) {
  return (
    <View style={styles.paperField}>
      <View style={styles.paperLabelRow}>
        <AppText style={styles.paperLabel}>
          {label}
          {required ? <AppText style={styles.paperRequired}> *</AppText> : null}
        </AppText>
      </View>
      <View style={prefix ? styles.paperValueRow : undefined}>
        {prefix ? <AppText style={styles.paperPrefix}>{prefix}</AppText> : null}
        <AppTextInput
          style={[
            styles.paperInput,
            prefix ? styles.paperInputInline : null,
            !editable && styles.paperInputReadOnly,
          ]}
          placeholder={placeholder}
          placeholderTextColor={neutral.inkSubtle}
          value={value}
          onChangeText={onChangeText}
          autoCapitalize={autoCapitalize}
          keyboardType={keyboardType}
          maxLength={maxLength}
          editable={editable}
        />
      </View>
      {hint ? <AppText style={styles.paperHint}>{hint}</AppText> : null}
    </View>
  );
}

export function DocumentRow({
  label,
  uri,
  optional = false,
  onCapture,
  onRemove,
}: {
  label: string;
  uri: string | null;
  optional?: boolean;
  onCapture: () => void;
  onRemove: () => void;
}) {
  return (
    <View style={styles.docRow}>
      <View style={[styles.docIcon, uri && styles.docIconDone]}>
        {uri ? (
          <BadgeCheck size={ms(18)} color={neutral.ink} strokeWidth={2.2} />
        ) : (
          <Camera size={ms(18)} color={parentRamp.base} strokeWidth={2.2} />
        )}
      </View>
      <View style={{ flex: 1 }}>
        <AppText style={styles.docLabel}>{label}</AppText>
        <AppText style={styles.docStatus}>{uri ? 'Captured' : optional ? 'Optional' : 'Required'}</AppText>
      </View>
      <TouchableOpacity style={styles.docButton} onPress={uri ? onRemove : onCapture} activeOpacity={0.8}>
        <AppText style={styles.docButtonText}>{uri ? 'Retake' : 'Capture'}</AppText>
      </TouchableOpacity>
    </View>
  );
}

const styles = StyleSheet.create({
  fieldWrap: { marginTop: vs(12) },
  inputLabel: {
    fontSize: ms(11),
    fontWeight: '700',
    color: neutral.ink,
    textTransform: 'uppercase',
    letterSpacing: 0.4,
    marginBottom: vs(6),
  },
  input: {
    height: Math.max(46, vs(46)),
    backgroundColor: neutral.surface,
    borderRadius: ms(12),
    borderWidth: 1,
    borderColor: neutral.border,
    paddingHorizontal: hs(12),
    fontSize: ms(14),
    fontWeight: '600',
    color: neutral.ink,
  },
  inputReadOnly: { backgroundColor: '#EEF2F7', color: neutral.inkMuted },
  paperField: { marginTop: vs(14) },
  paperLabelRow: { flexDirection: 'row', alignItems: 'center' },
  paperLabel: {
    fontSize: ms(11),
    fontWeight: '700',
    color: neutral.ink,
    textTransform: 'uppercase',
    letterSpacing: 0.6,
  },
  paperRequired: { color: neutral.inkMuted },
  paperInput: {
    height: Math.max(44, vs(44)),
    paddingHorizontal: 0,
    paddingVertical: 0,
    borderBottomWidth: 1,
    borderBottomColor: neutral.border,
    fontSize: ms(15.5),
    fontWeight: '600',
    color: neutral.ink,
  },
  paperInputReadOnly: { color: neutral.inkMuted },
  paperValueRow: {
    flexDirection: 'row',
    alignItems: 'center',
    borderBottomWidth: 1,
    borderBottomColor: neutral.border,
  },
  paperPrefix: {
    fontSize: ms(15.5),
    fontWeight: '600',
    color: neutral.inkMuted,
    paddingRight: hs(4),
  },
  paperInputInline: { flex: 1, borderBottomWidth: 0 },
  paperHint: { fontSize: ms(10.5), color: neutral.inkSubtle, marginTop: vs(5) },
  docRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(10),
    paddingVertical: vs(10),
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: '#EEF1F5',
  },
  docIcon: {
    width: ms(38),
    height: ms(38),
    borderRadius: ms(11),
    backgroundColor: parentRamp.tint,
    alignItems: 'center',
    justifyContent: 'center',
  },
  docIconDone: { backgroundColor: '#DCFCE7' },
  docLabel: { fontSize: ms(13), fontWeight: '800', color: neutral.ink },
  docStatus: { fontSize: ms(10.5), color: neutral.inkSubtle, marginTop: vs(2) },
  docButton: {
    paddingHorizontal: hs(12),
    paddingVertical: vs(8),
    borderRadius: ms(10),
    borderWidth: 1,
    borderColor: neutral.border,
    backgroundColor: parentRamp.tint,
  },
  docButtonText: { fontSize: ms(11), fontWeight: '800', color: parentRamp.base },
});
```


---

## Child components — ContractTerms.tsx

`client/mobile/src/features/seller-onboarding/components/ContractTerms.tsx`  (210 lines)


```tsx
import React from 'react';
import { StyleSheet, TouchableOpacity, View } from 'react-native';
import { FileText } from 'lucide-react-native';
import AppText from '@/components/AppText';
import Checkbox from '@/components/shared/Checkbox';
import SlideUpSheet from '@/components/shared/SlideUpSheet';
import { neutral, parentRamp } from '@/theme/brandTokens';
import { hs, ms, vs } from '@/utils/responsive';
import type { ContractTier } from '@/services/api/GatewayClient';

export type AgreementKind = 'terms' | 'partner' | 'ip';

/**
 * Short, plain-language summaries shown in-app. The binding full text is published at
 * faazio.com/terms; these screens exist so the applicant understands what they are accepting
 * without scrolling a wall of legal prose.
 */
export const AGREEMENT_COPY: Record<
  AgreementKind,
  { title: string; intro: string; points: string[] }
> = {
  terms: {
    title: 'Terms of Service',
    intro: 'The rules that apply while your shops sell on Faazio.',
    points: [
      'You keep ownership of your business and your products.',
      'Faazio charges the commission on your rate card for each delivered order.',
      'Payouts settle after delivery, net of commission, TCS and TDS.',
      'A shop that breaches food-safety or listing rules can be suspended.',
      'Either side can end the agreement with written notice.',
    ],
  },
  partner: {
    title: 'Seller / Partner Agreement',
    intro: 'What you commit to as a Faazio seller partner.',
    points: [
      'Your business, PAN, GSTIN and licence details are accurate.',
      'Prices, stock and opening hours are kept up to date.',
      'Orders are packed and handed over to the agreed standard.',
      'Faazio may review shops and remove listings that break these rules.',
    ],
  },
  ip: {
    title: 'Content & IP licence',
    intro: 'How Faazio may use your brand and product material.',
    points: [
      'You grant Faazio a royalty-free, worldwide licence to use your brand name, logo, product images and menus.',
      'The licence covers the apps, the website and marketing campaigns.',
      'It lasts while your account is active and ends when the agreement ends.',
      'You confirm you own or control the material you upload.',
    ],
  },
};

/** Compact rate-card summary for the selected tier. Reads only server values. */
export function ContractSummary({ tier }: { tier: ContractTier | null }) {
  if (!tier) {
    return (
      <View style={styles.summary}>
        <AppText style={styles.summaryMuted}>
          Select a contract tier to see your commission and payout terms.
        </AppText>
      </View>
    );
  }
  return (
    <View style={styles.summary}>
      <View style={styles.summaryRow}>
        <AppText style={styles.summaryKey}>Commission</AppText>
        <AppText style={styles.summaryValue}>{tier.commissionPct}%</AppText>
      </View>
      <View style={styles.summaryRow}>
        <AppText style={styles.summaryKey}>Payout</AppText>
        <AppText style={styles.summaryValue}>T+{tier.settlementDays} business days</AppText>
      </View>
      <AppText style={styles.summaryTerms}>{tier.settlementTerms}</AppText>
      <AppText style={styles.summaryVersion}>Rate card {tier.rateCardVersion}</AppText>
    </View>
  );
}

/** Checkbox + short label + a "Read" link that opens the summary sheet. */
export function ClickwrapRow({
  label,
  checked,
  onToggle,
  onRead,
}: {
  label: string;
  checked: boolean;
  onToggle: () => void;
  onRead: () => void;
}) {
  return (
    <View style={styles.row}>
      <Checkbox checked={checked} onToggle={onToggle} size={20} />
      <View style={styles.rowBody}>
        <TouchableOpacity
          onPress={onToggle}
          activeOpacity={0.8}
          accessibilityRole="checkbox"
          accessibilityState={{ checked }}
        >
          <AppText style={styles.rowLabel}>{label}</AppText>
        </TouchableOpacity>
        <TouchableOpacity onPress={onRead} activeOpacity={0.7} accessibilityRole="button">
          <AppText style={styles.readLink}>Read the summary</AppText>
        </TouchableOpacity>
      </View>
    </View>
  );
}

/** Bottom-sheet summary for one agreement. Concise bullets, not long paragraphs. */
export function TermsViewer({
  kind,
  visible,
  onClose,
}: {
  kind: AgreementKind | null;
  visible: boolean;
  onClose: () => void;
}) {
  const copy = kind ? AGREEMENT_COPY[kind] : null;
  return (
    <SlideUpSheet visible={visible} onRequestClose={onClose}>
      <View style={styles.sheet}>
        <View style={styles.sheetIcon}>
          <FileText size={ms(20)} color={parentRamp.base} strokeWidth={2.2} />
        </View>
        <AppText style={styles.sheetTitle}>{copy?.title ?? ''}</AppText>
        <AppText style={styles.sheetIntro}>{copy?.intro ?? ''}</AppText>
        {(copy?.points ?? []).map((point) => (
          <View key={point} style={styles.point}>
            <View style={styles.dot} />
            <AppText style={styles.pointText}>{point}</AppText>
          </View>
        ))}
        <TouchableOpacity style={styles.doneBtn} onPress={onClose} activeOpacity={0.85}>
          <AppText style={styles.doneText}>Done</AppText>
        </TouchableOpacity>
      </View>
    </SlideUpSheet>
  );
}

const styles = StyleSheet.create({
  summary: {
    marginTop: vs(10),
    backgroundColor: parentRamp.tint,
    borderRadius: ms(12),
    paddingHorizontal: hs(14),
    paddingVertical: vs(12),
  },
  summaryRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: vs(2),
  },
  summaryKey: { fontSize: ms(12), color: neutral.inkMuted },
  summaryValue: { fontSize: ms(13), fontWeight: '600', color: neutral.ink },
  summaryTerms: {
    marginTop: vs(6),
    fontSize: ms(12),
    lineHeight: ms(18),
    color: neutral.inkMuted,
  },
  summaryVersion: { marginTop: vs(4), fontSize: ms(11), color: neutral.inkSubtle },
  summaryMuted: { fontSize: ms(12), lineHeight: ms(18), color: neutral.inkMuted },
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: hs(10),
    marginTop: vs(14),
  },
  rowBody: { flex: 1 },
  rowLabel: { fontSize: ms(13), lineHeight: ms(19), color: neutral.ink },
  readLink: { marginTop: vs(2), fontSize: ms(12), color: parentRamp.base, fontWeight: '600' },
  sheet: { width: '100%', paddingBottom: vs(8) },
  sheetIcon: {
    width: ms(40),
    height: ms(40),
    borderRadius: ms(12),
    backgroundColor: parentRamp.tint,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: vs(10),
  },
  sheetTitle: { fontSize: ms(20), fontWeight: '600', color: neutral.ink },
  sheetIntro: { marginTop: vs(4), fontSize: ms(13), lineHeight: ms(19), color: neutral.inkMuted },
  point: { flexDirection: 'row', gap: hs(8), marginTop: vs(10) },
  dot: {
    width: ms(6),
    height: ms(6),
    borderRadius: ms(3),
    backgroundColor: parentRamp.base,
    marginTop: vs(6),
  },
  pointText: { flex: 1, fontSize: ms(13), lineHeight: ms(20), color: neutral.ink },
  doneBtn: {
    marginTop: vs(20),
    minHeight: Math.max(46, vs(46)),
    borderRadius: ms(10),
    backgroundColor: parentRamp.base,
    alignItems: 'center',
    justifyContent: 'center',
  },
  doneText: { fontSize: ms(14), fontWeight: '600', color: parentRamp.onBase },
});
```


---

## Child components — ShopCard.tsx

`client/mobile/src/features/seller-onboarding/components/ShopCard.tsx`  (488 lines)


```tsx
import React from 'react';
import { ActivityIndicator, Image, StyleSheet, TouchableOpacity, View } from 'react-native';
import { Camera, CheckCircle2, LocateFixed, Plus, Store, X } from 'lucide-react-native';
import AppText from '@/components/AppText';
import Checkbox from '@/components/shared/Checkbox';
import SelectDropdown, { type SelectOption } from '@/components/shared/SelectDropdown';
import { hs, ms, vs } from '@/utils/responsive';
import { neutral, parentRamp, semantic, semanticTint } from '@/theme/brandTokens';
import type { AppBrand } from '@data/types';
import type { Category } from '@/services/api/GatewayClient';
import { DocumentRow, TextInputField } from './FormControls';

/** One shop (vendor) the account applies to carry. */
export interface VendorDraft {
  key: string;
  app: AppBrand;
  shopName: string;
  shopPhone: string;
  /** Shop number mirrors the owner number while ticked; `shopPhone` still holds the national digits. */
  sameAsOwnerPhone: boolean;
  shopAddress: string;
  platformFee: string;
  categoryId: string | null;
  /** Finer taxonomy row under `categoryId`; cleared whenever the category changes. */
  subCategoryId: string | null;
  /** The app's whole category tree (top-level rows plus their children), from one gateway read. */
  categories: Category[];
  categoriesLoading: boolean;
  fssaiNumber: string;
  fssaiUri: string | null;
  drugLicenseNumber: string;
  drugLicenseUri: string | null;
  /**
   * Public shop-front photos (captured URIs). At least one is required: the gateway rejects a shop
   * with no picture, because an unreviewable shop cannot be activated and customers need a preview.
   */
  shopPhotoUris: string[];
  sameAsAccountBank: boolean;
  bankName: string;
  bankAccountNumber: string;
  bankIfsc: string;
  bankBeneficiary: string;
  latitude?: number;
  longitude?: number;
  pinnedAddress: string;
}

export function newVendorDraft(app: AppBrand = 'MART'): VendorDraft {
  return {
    key: `v-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    app,
    shopName: '',
    shopPhone: '',
    sameAsOwnerPhone: true,
    shopAddress: '',
    platformFee: '10',
    categoryId: null,
    subCategoryId: null,
    categories: [],
    categoriesLoading: false,
    fssaiNumber: '',
    fssaiUri: null,
    drugLicenseNumber: '',
    drugLicenseUri: null,
    shopPhotoUris: [],
    sameAsAccountBank: true,
    bankName: '',
    bankAccountNumber: '',
    bankIfsc: '',
    bankBeneficiary: '',
    pinnedAddress: '',
  };
}

const APP_OPTIONS: SelectOption<AppBrand>[] = [
  { value: 'MART', label: 'Mart' },
  { value: 'FOOD', label: 'Food' },
  { value: 'PHARMA', label: 'Pharma' },
];

interface Props {
  vendor: VendorDraft;
  index: number;
  canRemove: boolean;
  onRemove: () => void;
  onChange: (patch: Partial<VendorDraft>) => void;
  onAppChange: (app: AppBrand) => void;
  onPinLocation: () => void;
  onCaptureDoc: (kind: 'fssai' | 'drug') => void;
  onAddShopPhoto: () => void;
  onRemoveShopPhoto: (uri: string) => void;
  onAddAnother: () => void;
}

/** Repeatable shop card: identity, app/category, fee, licence and optional bank override. */
export default function ShopCard({
  vendor,
  index,
  canRemove,
  onRemove,
  onChange,
  onAppChange,
  onPinLocation,
  onCaptureDoc,
  onAddShopPhoto,
  onRemoveShopPhoto,
  onAddAnother,
}: Props) {
  const categoryOptions: SelectOption<string>[] = vendor.categories
    .filter((c) => !c.parentId)
    .map((c) => ({
      value: c.id,
      label: c.name,
    }));
  const subCategoryOptions: SelectOption<string>[] = vendor.categories
    .filter((c) => c.parentId && c.parentId === vendor.categoryId)
    .map((c) => ({
      value: c.id,
      label: c.name,
    }));
  const pinned = vendor.latitude != null && vendor.longitude != null;
  const locationLabel = pinned
    ? vendor.pinnedAddress ||
      `${vendor.latitude!.toFixed(5)}, ${vendor.longitude!.toFixed(5)}`
    : 'Not shared yet — customers use this to find and deliver to your shop.';

  return (
    <View style={styles.card}>
      <View style={styles.header}>
        <View style={styles.badge}>
          <Store size={ms(14)} color={parentRamp.onBase} strokeWidth={2.2} />
        </View>
        <AppText style={styles.title}>Shop {index + 1}</AppText>
        {canRemove ? (
          <TouchableOpacity
            onPress={onRemove}
            style={styles.remove}
            accessibilityRole="button"
            accessibilityLabel={`Remove shop ${index + 1}`}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          >
            <X size={ms(16)} color={neutral.inkSubtle} strokeWidth={2.2} />
          </TouchableOpacity>
        ) : null}
      </View>

      <SelectDropdown
        label="App"
        required
        options={APP_OPTIONS}
        value={vendor.app}
        onChange={onAppChange}
      />

      <TextInputField
        label="Shop name"
        placeholder={vendor.app === 'FOOD' ? 'e.g. Paradise Biryani House' : 'e.g. Darling Mobiles'}
        value={vendor.shopName}
        onChangeText={(value) => onChange({ shopName: value })}
      />
      <TextInputField
        label="Shop address"
        placeholder="Street, area, city"
        value={vendor.shopAddress}
        onChangeText={(value) => onChange({ shopAddress: value })}
      />

      {vendor.categoriesLoading ? (
        <ActivityIndicator color={parentRamp.base} style={styles.categoryLoader} />
      ) : (
        <>
          <SelectDropdown
            label={vendor.app === 'FOOD' ? 'Restaurant type' : 'Category'}
          required
          searchable
          options={categoryOptions}
          value={vendor.categoryId}
          onChange={(categoryId) =>
            // A sub-category belongs to one parent: changing the category clears any stale pick.
            onChange({ categoryId, subCategoryId: null })
          }
          placeholder={
            vendor.categories.length === 0
              ? `Categories unavailable for ${vendor.app}`
              : 'Search and select a category'
          }
          disabled={vendor.categories.length === 0}
        />

        <SelectDropdown
          label="Sub-category"
          required
          searchable
          options={subCategoryOptions}
          value={vendor.subCategoryId}
          onChange={(subCategoryId) => onChange({ subCategoryId })}
          placeholder={
            !vendor.categoryId
              ? 'Pick a category first'
              : subCategoryOptions.length === 0
                ? `No sub-categories under this ${vendor.app === 'FOOD' ? 'restaurant type' : 'category'}`
                : 'Search and select a sub-category'
          }
            disabled={subCategoryOptions.length === 0}
          />
        </>
      )}

      <TextInputField
        label="Platform fee %"
        placeholder={vendor.app === 'FOOD' ? '5 – 100' : '1 – 100'}
        value={vendor.platformFee}
        onChangeText={(value) => onChange({ platformFee: value })}
        keyboardType="number-pad"
        maxLength={3}
      />
      <AppText style={styles.helper}>
        The platform retains this share of each order; the rest is settled to your bank after the
        7-day buyer-protection hold.
      </AppText>

      <View style={styles.photoBlock}>
        <AppText style={styles.photoLabel}>
          Photos of your shop <AppText style={styles.photoRequired}>(at least one)</AppText>
        </AppText>
        <AppText style={styles.helper}>
          A photo of the shop front is what customers see once you go live. It is converted to AVIF
          before it is stored.
        </AppText>
        <View style={styles.photoGrid}>
          {vendor.shopPhotoUris.map((uri, photoIndex) => (
            <View key={uri} style={styles.photoTile}>
              <Image source={{ uri }} style={styles.photoImage} resizeMode="cover" />
              <TouchableOpacity
                style={styles.photoRemove}
                onPress={() => onRemoveShopPhoto(uri)}
                accessibilityRole="button"
                accessibilityLabel={`Remove shop photo ${photoIndex + 1}`}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              >
                <X size={ms(12)} color={neutral.surface} strokeWidth={2.6} />
              </TouchableOpacity>
            </View>
          ))}
          {vendor.shopPhotoUris.length < 5 ? (
            <TouchableOpacity
              style={styles.photoAdd}
              onPress={onAddShopPhoto}
              activeOpacity={0.8}
              accessibilityRole="button"
              accessibilityLabel="Add a photo of your shop"
            >
              <Camera size={ms(18)} color={parentRamp.base} strokeWidth={2.2} />
              <AppText style={styles.photoAddText}>
                {vendor.shopPhotoUris.length ? 'Add' : 'Add photo'}
              </AppText>
            </TouchableOpacity>
          ) : null}
        </View>
      </View>

      {vendor.app === 'FOOD' ? (
        <>
          <TextInputField
            label="FSSAI licence number (optional)"
            placeholder="14-digit licence number"
            value={vendor.fssaiNumber}
            onChangeText={(value) => onChange({ fssaiNumber: value })}
            keyboardType="number-pad"
          />
          <DocumentRow
            label="FSSAI certificate (optional)"
            optional
            uri={vendor.fssaiUri}
            onCapture={() => onCaptureDoc('fssai')}
            onRemove={() => onChange({ fssaiUri: null })}
          />
        </>
      ) : null}

      {vendor.app === 'PHARMA' ? (
        <>
          <TextInputField
            label="Drug licence number (optional)"
            placeholder="Licence number"
            value={vendor.drugLicenseNumber}
            onChangeText={(value) => onChange({ drugLicenseNumber: value })}
          />
          <DocumentRow
            label="Drug licence certificate (optional)"
            optional
            uri={vendor.drugLicenseUri}
            onCapture={() => onCaptureDoc('drug')}
            onRemove={() => onChange({ drugLicenseUri: null })}
          />
        </>
      ) : null}

      <View style={[styles.locationBlock, pinned ? styles.locationBlockPinned : null]}>
        <View style={styles.locationHead}>
          <AppText style={styles.pinTitle}>
            {pinned ? 'Shop location shared' : 'Shop location'}
            <AppText style={styles.pinRequired}> (required)</AppText>
          </AppText>
          {pinned ? (
            <CheckCircle2 size={ms(14)} color={semantic.success} strokeWidth={2.4} />
          ) : null}
        </View>
        <AppText style={styles.pinValue} numberOfLines={2}>
          {locationLabel}
        </AppText>
        <TouchableOpacity
          style={styles.pinButton}
          onPress={onPinLocation}
          activeOpacity={0.85}
          accessibilityRole="button"
          accessibilityLabel={
            pinned ? 'Update this shop location on the map' : 'Share this shop location on the map'
          }
        >
          <LocateFixed size={ms(16)} color={parentRamp.onBase} strokeWidth={2.2} />
          <AppText style={styles.pinButtonText}>
            {pinned ? 'Update shop location' : 'Share shop location'}
          </AppText>
        </TouchableOpacity>
      </View>

      <View style={styles.bankToggle}>
        <Checkbox
          checked={vendor.sameAsAccountBank}
          onToggle={() => onChange({ sameAsAccountBank: !vendor.sameAsAccountBank })}
          size={20}
        />
        <TouchableOpacity
          style={{ flex: 1 }}
          onPress={() => onChange({ sameAsAccountBank: !vendor.sameAsAccountBank })}
          activeOpacity={0.8}
        >
          <AppText style={styles.bankToggleText}>Same as account bank details</AppText>
        </TouchableOpacity>
      </View>

      {!vendor.sameAsAccountBank ? (
        <View style={styles.bankFields}>
          <TextInputField
            label="Bank name"
            placeholder="e.g. HDFC Bank"
            value={vendor.bankName}
            onChangeText={(value) => onChange({ bankName: value })}
          />
          <TextInputField
            label="Account number"
            placeholder="Enter account number"
            value={vendor.bankAccountNumber}
            onChangeText={(value) => onChange({ bankAccountNumber: value })}
            keyboardType="number-pad"
          />
          <TextInputField
            label="IFSC"
            placeholder="HDFC0001234"
            value={vendor.bankIfsc}
            onChangeText={(value) => onChange({ bankIfsc: value })}
            autoCapitalize="characters"
            maxLength={11}
          />
          <TextInputField
            label="Beneficiary name"
            placeholder="As printed on the passbook"
            value={vendor.bankBeneficiary}
            onChangeText={(value) => onChange({ bankBeneficiary: value })}
          />
        </View>
      ) : null}

      <TouchableOpacity style={styles.addButton} onPress={onAddAnother} activeOpacity={0.8}>
        <Plus size={ms(15)} color={parentRamp.base} strokeWidth={2.2} />
        <AppText style={styles.addText}>Add another shop</AppText>
      </TouchableOpacity>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: neutral.surface,
    borderRadius: ms(14),
    borderWidth: 1,
    borderColor: neutral.border,
    padding: hs(14),
    marginBottom: 12,
  },
  header: { flexDirection: 'row', alignItems: 'center', marginBottom: vs(4) },
  badge: {
    width: ms(26),
    height: ms(26),
    borderRadius: ms(8),
    backgroundColor: parentRamp.base,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: hs(8),
  },
  title: { flex: 1, fontSize: ms(13), fontWeight: '900', color: neutral.ink },
  remove: { width: ms(28), height: ms(28), alignItems: 'center', justifyContent: 'center', borderRadius: ms(8) },
  categoryLoader: { alignSelf: 'flex-start', marginVertical: vs(10) },
  helper: { fontSize: ms(10.5), color: neutral.inkSubtle, lineHeight: ms(15), marginTop: vs(8) },
  photoBlock: { marginTop: vs(12) },
  photoLabel: {
    fontSize: ms(11),
    fontWeight: '700',
    color: neutral.inkSubtle,
    textTransform: 'uppercase',
    letterSpacing: 0.4,
  },
  photoRequired: { fontWeight: '400', textTransform: 'none', letterSpacing: 0 },
  photoGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: hs(8), marginTop: vs(8) },
  photoTile: { width: ms(72), height: ms(72), borderRadius: ms(10), overflow: 'hidden' },
  photoImage: { width: '100%', height: '100%' },
  photoRemove: {
    position: 'absolute',
    top: ms(3),
    right: ms(3),
    width: ms(20),
    height: ms(20),
    borderRadius: ms(10),
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0,0,0,0.55)',
  },
  photoAdd: {
    width: ms(72),
    height: ms(72),
    borderRadius: ms(10),
    alignItems: 'center',
    justifyContent: 'center',
    gap: vs(4),
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: neutral.border,
  },
  photoAddText: { fontSize: ms(10), color: parentRamp.base, fontWeight: '600' },
  pinButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: hs(8),
    minHeight: Math.max(44, vs(44)),
    paddingHorizontal: hs(14),
    borderRadius: ms(10),
    backgroundColor: parentRamp.base,
  },
  pinButtonText: { fontSize: ms(12), fontWeight: '800', color: parentRamp.onBase },
  locationBlock: {
    marginTop: vs(12),
    borderRadius: ms(12),
    borderWidth: 1,
    borderColor: neutral.border,
    backgroundColor: neutral.card,
    padding: hs(12),
    gap: vs(8),
  },
  locationBlockPinned: { borderColor: semanticTint.success },
  locationHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: hs(8),
  },
  pinTitle: { fontSize: ms(11.5), fontWeight: '800', color: neutral.ink },
  pinRequired: { fontWeight: '400', color: neutral.inkSubtle },
  pinValue: { fontSize: ms(10.5), color: neutral.inkMuted, lineHeight: ms(15) },
  bankToggle: { flexDirection: 'row', alignItems: 'center', gap: hs(10), marginTop: vs(14) },
  bankToggleText: { fontSize: ms(12), fontWeight: '700', color: neutral.inkMuted },
  bankFields: { marginTop: vs(2) },
  addButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: hs(6),
    height: Math.max(42, vs(42)),
    borderRadius: ms(10),
    borderWidth: 1,
    borderColor: neutral.border,
    borderStyle: 'dashed',
    backgroundColor: neutral.card,
    marginTop: vs(14),
  },
  addText: { fontSize: ms(11.5), fontWeight: '800', color: parentRamp.base },
});
```


---

## Types — SellerDraftDetails

`client/mobile/src/services/api/GatewayClient.ts lines 55-115`  (61 lines)


```ts
/** Seller portal user returned by POST /auth/portal/login (web credentials). */
export interface PortalSessionUser {
  id: string;
  email: string;
  name: string;
  role: string;
  mustChange?: boolean;
  active?: boolean;
  sellerId?: string;
  stateCode?: string;
  districtCode?: string;
}

/**
 * The in-progress "Sell with us" form as the superadmin console reads it back, mirroring the app's
 * own questions. Attachment slots carry a status only — the file never leaves the device.
 */
export interface SellerDraftDetails {
  ownerName?: string;
  ownerPhone?: string;
  ownerPhoneCountry?: string;
  contactEmail?: string;
  pan?: string;
  gstin?: string;
  businessAddress?: string;
  shopName?: string;
  shopPhone?: string;
  shopPhoneSameAsOwner?: boolean;
  shopAddress?: string;
  category?: string;
  categoryLabel?: string;
  categoryPath?: string;
  stateCode?: string;
  districtCode?: string;
  pinAddress?: string;
  latitude?: number;
  longitude?: number;
  pinned?: boolean;
  licenceLabel?: string;
  licenceNumber?: string;
  platformFee?: string;
  tierCode?: string;
  bankBeneficiary?: string;
  bankName?: string;
  bankAccount?: string;
  bankIfsc?: string;
  photos?: { shop?: string; licence?: string; passbook?: string };
}

/** Token pair issued by the gateway-native portal auth endpoints. */
export interface PortalLoginResult {
  accessToken: string;
  refreshToken: string;
  tokenType: string;
  expiresIn: number;
  user: PortalSessionUser;
}

/** A seller-visible order (checkout.orders + totals). */
export interface SellerOrder extends OrderRow {
  totalChargedPaisa?: number;
```


---

## Types — seller application / document / media tickets

`client/mobile/src/services/api/GatewayClient.ts lines 740-1010`  (271 lines)


```ts
  updatedAt: string;
}

/** Body for POST /sellers — a partner onboarding application (sellers.sellers). */
export interface SellerApplicationVendorInput {
  /** Shop display name. */
  name: string;
  /** app_brand enum (MART | FOOD | PHARMA). */
  app: AppBrand;
  /** Optional taxonomy.categories id within the app brand (a Food restaurant's type). */
  categoryId?: string;
  /** Finer taxonomy row under `categoryId`; must be an active child of it in the same app. */
  subCategoryId?: string;
  /** Server-owned split percentage; admin may edit per vendor before approval. */
  platformFeePct: number;
  fssaiNumber?: string;
  fssaiFileKey?: string;
  fssaiAssetId?: string;
  /** PHARMA drug-selling licence (number + private object key); sent together or not at all. */
  drugLicenseNumber?: string;
  drugLicenseFileKey?: string;
  drugLicenseAssetId?: string;
  /** Per-shop payout override; sent only when the shop uses its own bank account. */
  bankName?: string;
  bankAccountNumber?: string;
  bankIfsc?: string;
  bankBeneficiary?: string;
  address?: string;
  phone?: string;
  hours?: string;
  latitude?: number;
  longitude?: number;
  /** Public shop-front photos (media ids from POST /media/avif). At least one is required. */
  shopPhotoIds?: string[];
}

/** One active state/UT from `GET /geo/states` (admins.states). */
export interface GeoState {
  stateCode: string;
  name: string;
  kind?: string;
}

/** One active contract tier / rate card from `GET /sellers/contract-tiers` (server-owned). */
export interface ContractTier {
  tierCode: string;
  name: string;
  description: string;
  /** Commission percentage on each delivered order. */
  commissionPct: number;
  settlementDays: number;
  settlementTerms: string;
  rateCardVersion: string;
}

export interface SellerApplicationInput {
  ownerName: string;
  gstin: string;
  pan: string;
  businessAddress: string;
  contactPhone: string;
  contactEmail: string;
  /** 2-letter state code (sellers.sellers.state_code). */
  stateCode: string;
  /** 3-letter district code (sellers.sellers.district_code) — required by the district rollout. */
  districtCode?: string;
  /** Optional account-level pin; vendors carry their own shop pin. */
  latitude?: number;
  longitude?: number;
  /** One or more shops owned by this account. */
  vendors: SellerApplicationVendorInput[];
  /** Full account number is sent transiently and never stored (masked tail only). */
  bankName: string;
  bankAccountNumber: string;
  bankIfsc: string;
  bankBeneficiary: string;
  /** Private R2 object key + media asset id for the bank passbook page. */
  passbookFileKey: string;
  passbookAssetId?: string;
  /** Digital-signature gate: true only after a successful Firebase OTP round-trip. */
  otpVerified: boolean;
  /** Server-owned tier selected by the applicant; commission/settlement resolve server-side. */
  contractTier: string;
  /** Clickwrap acceptances. The gateway records timestamp, IP hash and account id from the request. */
  termsAccepted: boolean;
  partnerAgreementAccepted: boolean;
  ipLicenseGranted: boolean;
}

/** A sellers.sellers row (server creates it PENDING_REVIEW; contactPhone is PII). */
export interface SellerApplicationVendor {
  id: string;
  name: string;
  app: string;
  isLive: boolean;
  rating: number;
  platformFeePct: number;
  sellerCategoryId?: string;
  sellerSubCategoryId?: string;
  /** Names resolved server-side from the taxonomy, so the app never re-reads the tree. */
  sellerCategoryName?: string;
  sellerSubCategoryName?: string;
  fssaiNumber?: string;
  fssaiCertKey?: string;
  fssaiCertAssetId?: string;
  /** PHARMA drug-selling licence (number + object key), stored on its own columns. */
  drugLicenseNumber?: string;
  drugLicenseCertKey?: string;
  drugLicenseCertAssetId?: string;
  /** Public shop-front gallery (AVIF keys + media ids, parallel arrays). */
  photoKeys?: string[];
  photoAssetIds?: string[];
  /** CDN URLs resolved from photoKeys by the gateway on read. */
  photoUrls?: string[];
  address?: string;
  phone?: string;
  hours?: string;
  latitude?: number;
  longitude?: number;
  deliveryTime?: string;
  isVeg?: boolean;
  updatedAt?: string;
}

export interface SellerApplication {
  sellerId: string;
  /** The account's display name: its first shop's name (owner-name fallback). */
  shopName: string;
  ownerName: string;
  gstin: string;
  pan: string;
  businessAddress: string;
  contactPhone?: string;
  contactEmail?: string;
  stateCode: string;
  districtCode?: string;
  latitude?: number;
  longitude?: number;
  status: string;
  rating: number;
  vendorCount?: number;
  vendorApps?: string[];
  vendors?: SellerApplicationVendor[];
  otpVerified: boolean;
  otpVerifiedAt?: string;
  rejectionReason?: string;
  rejectionHistory?: unknown;
  createdAt: string;
  /** Contract acceptance audit (server-observed timestamp/IP hash/account id). */
  termsAcceptedAt?: string;
  termsAcceptedIp?: string;
  termsAcceptedAccountId?: string;
  partnerAgreementAcceptedAt?: string;
  partnerAgreementAcceptedIp?: string;
  partnerAgreementAcceptedAccountId?: string;
  ipLicenseGrantedAt?: string;
  ipLicenseGrantedIp?: string;
  ipLicenseGrantedAccountId?: string;
  /** Server-owned rate card resolved at submission. */
  contractTier?: string;
  rateCardVersion?: string;
  commissionPct?: number;
  settlementTerms?: string;
  /** PENDING | VALIDATED | FAILED (government/format validation). */
  complianceStatus?: string;
  complianceNote?: string;
  validatedAt?: string;
  validatedBy?: string;
}

/** One sellers.seller_fee_change_requests row (seller-initiated, admin-reviewed). */
export interface FeeChangeRequest {  requestId: string;
  sellerId: string;
  storeId?: string;
  shopName?: string;
  districtCode?: string;
  currentFeePct: number;
  requestedFeePct: number;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED' | string;
  adminNote?: string;
  sellerNote?: string;
  requestedAt: string;
  reviewedBy?: string;
  reviewedAt?: string;
  reviewReason?: string;
}

/** One sellers.document_requests row: an admin ask for the applicant to (re)upload a KYC document. */
export interface SellerDocumentRequest {
  requestId: string;
  sellerId: string;
  docType: 'GSTIN' | 'PAN' | 'BANK_PROOF' | 'SHOP_LICENSE' | 'PASSBOOK' | 'FSSAI' | string;
  status: string;
  note?: string;
  requestedBy?: string;
  requestedAt: string;
  fulfilledAt?: string;
}

/** One sellers.kyc_documents row (private R2 key + media asset id, never a URL). */
export interface SellerKycDocument {
  kycId: string;
  sellerId: string;
  docType: 'GSTIN' | 'PAN' | 'BANK_PROOF' | 'SHOP_LICENSE' | 'PASSBOOK' | 'FSSAI' | string;
  fileKey: string;
  assetId?: string;
  verified: boolean;
  uploadedAt: string;
}

/** One sellers.bank_accounts row (masked tail only). */
export interface SellerBankAccount {
  bankAccountId: string;
  sellerId: string;
  bankName: string;
  accountNumberMasked: string;
  ifsc: string;
  beneficiaryName: string;
}

/** One manual PAN/GSTIN/FSSAI verification decision. */
export interface SellerVerificationLog {
  logId: string;
  sellerId: string;
  docType: string;
  verifiedBy: string;
  verifiedAt: string;
  notes?: string;
}

/** Admin review projection: seller + payout account + KYC documents + verification log. */
export interface SellerDetail extends SellerApplication {
  vendors: SellerApplicationVendor[];
  bankAccount?: SellerBankAccount;
  kycDocuments: SellerKycDocument[];
  verificationLog: SellerVerificationLog[];
}

/** A presigned R2 upload ticket minted by POST /media/upload-url. */
export interface MediaUploadTicket {
  assetId: string;
  key: string;
  bucket: string;
  uploadUrl: string;
  expiresIn: number;
  publicUrl?: string;
}

/** A seller document uploaded to the private R2 bucket. */
export interface UploadedSellerDocument {
  key: string;
  assetId: string;
}

/** Body for POST /prescriptions. */
export interface PrescriptionInput {
  vendorId?: string;
  fulfillment?: 'DELIVERY' | 'PICKUP';
  pages?: number;
  note?: string;
  /** Storage object keys (never URLs) — mint with uploadPrescriptionImage. */
  imagePaths?: string[];
  /** Delivery address id for a DELIVERY Rx (revealed to the seller only after READY). */
  addressId?: string;
}

/** A blood.donors row / blood.donor_directory projection. */
export interface BloodDonorProfile {
  userId: string;
  name: string;
  bloodGroup: string;
```


---

## Final submit call + R2 upload helpers (saveSellerDraft, submitSellerApplication, /media/upload-url, uploadSellerDocument, uploadShopPhoto)

`client/mobile/src/services/api/GatewayClient.ts lines 2390-2620`  (231 lines)


```ts
        body: JSON.stringify({ districtCode, vertical }),
      }),
    );
  }

  /**
   * Mirror the in-progress "Sell with us" draft to the gateway so the superadmin console shows the
   * application as the merchant typed it — every answered question plus whether each attachment was
   * captured. Attachment bytes never leave the device; only a "captured" / "missing" status does.
   * Best-effort: callers swallow failures — the local draft is the source of truth for the form.
   */
  async saveSellerDraft(input: {
    ownerName: string;
    contactPhone: string;
    shopName: string;
    step: number;
    details?: SellerDraftDetails;
  }): Promise<{ saved: boolean }> {
    if (!REMOTE_ENABLED) throw new GatewayOfflineError();
    return this.http<{ saved: boolean }>('/seller-drafts/me', {
      method: 'PUT',
      body: JSON.stringify(input),
    });
  }

  /** Drop the caller's server-side draft (application submitted or form emptied). */
  async clearSellerDraft(): Promise<void> {
    if (!REMOTE_ENABLED) throw new GatewayOfflineError();
    await this.http<null>('/seller-drafts/me', { method: 'DELETE' });
  }

  /**
   * Submit a partner onboarding application. Server-only: the gateway creates a PENDING_REVIEW
   * seller (sellers.sellers) and audits the write. Nothing is fabricated locally — an offline or
   * failed call throws (`GatewayOfflineError` / `GatewayHttpError`) so the screen shows an honest
   * error instead of a fake confirmation row.
   */
  async submitSellerApplication(input: SellerApplicationInput): Promise<SellerApplication> {
    if (!REMOTE_ENABLED) throw new GatewayOfflineError();
    return this.http<SellerApplication>('/sellers', { method: 'POST', body: JSON.stringify(input) });
  }

  /**
   * The authenticated shopper's latest seller application. Server-only. Throws
   * `GatewayHttpError` 404 when the shopper has never applied (callers treat that as NOT_APPLIED).
   * Uses `auth.Require` (not a SELLER role) so a pre-activation shopper can read their status.
   */
  async getMySellerApplication(): Promise<SellerApplication> {
    if (!REMOTE_ENABLED) throw new GatewayOfflineError();
    return this.http<SellerApplication>('/sellers/me');
  }

  /**
   * The signed-in applicant's still-open document requests (Faazio asked them to re-upload a KYC
   * document). Server-only; an account with no application returns an empty list. Uses `auth.Require`
   * so a pre-activation shopper can fulfil a request from Sell with us.
   */
  async listMyDocumentRequests(): Promise<SellerDocumentRequest[]> {
    if (!REMOTE_ENABLED) throw new GatewayOfflineError();
    return this.http<SellerDocumentRequest[]>('/sellers/me/document-requests');
  }

  /** Fulfil one pending document request with the file the applicant just uploaded. */
  async fulfillDocumentRequest(
    requestId: string,
    input: { fileKey: string; assetId: string },
  ): Promise<SellerDocumentRequest> {
    if (!REMOTE_ENABLED) throw new GatewayOfflineError();
    return this.http<SellerDocumentRequest>(
      `/sellers/me/document-requests/${encodeURIComponent(requestId)}/fulfill`,
      { method: 'POST', body: JSON.stringify(input) },
    );
  }

  /**
   * Active contract tiers / rate cards. Server-owned: the client never hardcodes commission or
   * settlement terms, so an admin change reaches the registration screen without a release.
   */
  async listContractTiers(): Promise<ContractTier[]> {
    if (!REMOTE_ENABLED) throw new GatewayOfflineError();
    return this.http<ContractTier[]>('/sellers/contract-tiers');
  }

  /** One seller with payout account, KYC documents and manual verification log. */
  async getSellerDetail(sellerId: string): Promise<SellerDetail> {
    return this.http<SellerDetail>(`/sellers/${encodeURIComponent(sellerId)}`);
  }

  /**
   * Short-lived presigned GET for a PRIVATE media asset. Only the asset's creator or an admin may
   * fetch it (the gateway re-checks); used by the admin review screens to view KYC documents.
   */
  async getPrivateMediaUrl(assetId: string): Promise<{ url: string; expiresIn: number }> {
    return this.http<{ url: string; expiresIn: number }>(
      `/media/private/${encodeURIComponent(assetId)}`,
    );
  }

  /**
   * Seller request queue for DISTRICT_ADMIN (their district) / SUPER_ADMIN (all districts). The server
   * scopes the caller; the optional state/status filters are applied on top.
   */
  async listSellerRequests(state?: string, status?: string, district?: string): Promise<SellerApplication[]> {
    const params = new URLSearchParams();
    if (state) params.set('state', state.toUpperCase());
    if (district) params.set('district', district.toUpperCase());
    if (status) params.set('status', status.toUpperCase());
    const qs = params.toString();
    return this.http<SellerApplication[]>(`/sellers${qs ? `?${qs}` : ''}`);
  }

  /** Mint a short-lived R2 upload ticket (the gateway is the only signer). */
  async getMediaUploadUrl(input: {
    kind: 'PUBLIC' | 'PRIVATE';
    ownerType: string;
    ownerId: string;
    mime: string;
    bytes: number;
    hash?: string;
  }): Promise<MediaUploadTicket> {
    return this.http<MediaUploadTicket>('/media/upload-url', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  /** Confirm a DRAFT media asset, linking it to its owner. */
  async confirmMedia(assetId: string, ownerType: string, ownerId: string): Promise<void> {
    await this.http('/media/confirm', {
      method: 'POST',
      body: JSON.stringify({ assetId, ownerType, ownerId }),
    });
  }

  /**
   * Upload a KYC image to the private R2 bucket: mint → PUT straight to R2 → confirm. Returns the
   * object key + asset id the seller application stores (never a URL, never the image bytes).
   * Server-only: a disabled gateway throws instead of fabricating a mock key.
   */
  async uploadSellerDocument(
    uri: string,
    ownerId: string,
    mime: 'image/jpeg' | 'image/png' | 'image/webp' | 'image/avif' = 'image/jpeg',
  ): Promise<UploadedSellerDocument> {
    if (!REMOTE_ENABLED) throw new GatewayOfflineError();
    const blob = await (await fetch(uri)).blob();
    let ticket: MediaUploadTicket;
    try {
      ticket = await this.getMediaUploadUrl({
        kind: 'PRIVATE',
        ownerType: 'KYC',
        ownerId,
        mime,
        bytes: blob.size,
      });
    } catch (err) {
      // The media registry shares the generic `media_unavailable` code with the AVIF converter.
      // Re-tag a document failure so the seller is not told the photo converter is busy.
      if (err instanceof GatewayHttpError && err.status !== 401) {
        throw new GatewayHttpError(err.status, 'document_upload_failed', err.message);
      }
      throw err;
    }
    const res = await fetch(ticket.uploadUrl, {
      method: 'PUT',
      headers: { 'Content-Type': mime },
      body: blob,
    });
    if (!res.ok) {
      throw new GatewayHttpError(res.status, 'document_upload_failed', 'could not upload the document to storage');
    }
    try {
      await this.confirmMedia(ticket.assetId, 'KYC', ownerId);
    } catch (err) {
      if (err instanceof GatewayHttpError && err.status !== 401) {
        throw new GatewayHttpError(err.status, 'document_upload_failed', err.message);
      }
      throw err;
    }
    return { key: ticket.key, assetId: ticket.assetId };
  }

  /**
   * Upload a shop-front photo: POST the raw bytes to `/media/avif`, which converts them to AVIF
   * server-side and stores a PUBLIC SHOP draft. Returns the asset id + key the application then claims.
   *
   * The gateway is the converter because no React Native image pipeline encodes AVIF. Bytes are
   * re-encoded from pixels, so the camera's EXIF/GPS never reaches storage.
   */
  async uploadShopPhoto(uri: string): Promise<UploadedSellerDocument> {
    if (!REMOTE_ENABLED) throw new GatewayOfflineError();
    const blob = await (await fetch(uri)).blob();
    // Early guard: a capture that still exceeds 4 MiB would take longer than the gateway's 15s
    // ReadTimeout to upload on mobile upstream and then fail mid-conversion. Fail here, in a
    // second, with an actionable code instead of a 20s+ wait that ends in media_unavailable.
    if (blob.size > 4 * 1024 * 1024) {
      throw new GatewayHttpError(413, 'photo_too_large', 'the photo is too large to upload');
    }
    // React Native does not always populate `Blob.type` for a `file://` pick, so fall back to the
    // picked file's extension. The gateway decodes JPEG/PNG only and rejects anything else.
    const mime = blob.type === 'image/png' || /\.png$/i.test(uri) ? 'image/png' : 'image/jpeg';
    const res = await fetch(`${GATEWAY_URL}/media/avif`, {
      method: 'POST',
      headers: { 'Content-Type': mime },
      body: blob,
    });
    if (!res.ok) {
      // Surface the gateway's { code, error } so a slow conversion or a bad image reads as a
      // specific message, not a bare status. A non-JSON proxy error degrades to the status.
      let code: string | undefined;
      let message: string | undefined;
      try {
        const text = await res.text();
        if (text) {
          const parsed = JSON.parse(text) as { code?: string; error?: string };
          code = parsed.code;
          message = parsed.error;
        }
      } catch {
        // non-JSON error body — fall through to the status-only error
      }
      throw new GatewayHttpError(res.status, code, message);
    }
    const body = (await res.json()) as { assetId?: string; key?: string };
    if (!body.assetId || !body.key) throw new GatewayHttpError(502);
    return { key: body.key, assetId: body.assetId };
  }

  /** The signed-in seller's vendor shops (GET /seller/stores). */
  async listSellerStores(): Promise<SellerApplicationVendor[]> {
    return this.http<SellerApplicationVendor[]>('/seller/stores');
```


# 2. BACKEND (Go / API Gateway)


---

## Router — sellers wiring and route mounting

`server/gateway/internal/server/router.go`  (525 lines)


```go
// Package server is the composition root: it wires every context onto one chi router.
// It is the only package allowed to import all contexts (monolith-breakdown §2).
package server

import (
	"context"
	"log/slog"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/faazio/server/gateway/internal/admins"
	"github.com/faazio/server/gateway/internal/ads"
	"github.com/faazio/server/gateway/internal/alerts"
	"github.com/faazio/server/gateway/internal/analytics"
	"github.com/faazio/server/gateway/internal/appconfig"
	"github.com/faazio/server/gateway/internal/approvals"
	"github.com/faazio/server/gateway/internal/blood"
	"github.com/faazio/server/gateway/internal/cartstock"
	"github.com/faazio/server/gateway/internal/catalog"
	"github.com/faazio/server/gateway/internal/categories"
	"github.com/faazio/server/gateway/internal/checkout"
	"github.com/faazio/server/gateway/internal/contracts"
	"github.com/faazio/server/gateway/internal/delivery"
	"github.com/faazio/server/gateway/internal/directory"
	"github.com/faazio/server/gateway/internal/districts"
	"github.com/faazio/server/gateway/internal/errorsink"
	"github.com/faazio/server/gateway/internal/favourites"
	"github.com/faazio/server/gateway/internal/festival"
	"github.com/faazio/server/gateway/internal/hierarchy"
	"github.com/faazio/server/gateway/internal/media"
	"github.com/faazio/server/gateway/internal/notifications"
	"github.com/faazio/server/gateway/internal/payouts"
	"github.com/faazio/server/gateway/internal/pharma"
	"github.com/faazio/server/gateway/internal/platform/auth"
	"github.com/faazio/server/gateway/internal/platform/cache"
	"github.com/faazio/server/gateway/internal/platform/cloudflare"
	"github.com/faazio/server/gateway/internal/platform/config"
	"github.com/faazio/server/gateway/internal/platform/db"
	"github.com/faazio/server/gateway/internal/platform/geo"
	"github.com/faazio/server/gateway/internal/platform/httpx"
	"github.com/faazio/server/gateway/internal/platform/r2"
	"github.com/faazio/server/gateway/internal/platform/razorpaypay"
	"github.com/faazio/server/gateway/internal/portal"
	"github.com/faazio/server/gateway/internal/promo"
	"github.com/faazio/server/gateway/internal/reco"
	"github.com/faazio/server/gateway/internal/reference"
	"github.com/faazio/server/gateway/internal/reviews"
	"github.com/faazio/server/gateway/internal/rewards"
	"github.com/faazio/server/gateway/internal/sdui"
	"github.com/faazio/server/gateway/internal/search"
	"github.com/faazio/server/gateway/internal/sellers"
	"github.com/faazio/server/gateway/internal/support"
	"github.com/faazio/server/gateway/internal/tax"
	"github.com/faazio/server/gateway/internal/translit"
	"github.com/faazio/server/gateway/internal/weather"
	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"
	gomongo "go.mongodb.org/mongo-driver/mongo"
)

// Deps are the shared platform dependencies.
type Deps struct {
	Config config.Config
	Pool   *db.Pool
	Cache  *cache.Cache
	Mongo  *gomongo.Database
	// Drainer runs one synchronous notification-outbox drain for the manual admin trigger. Optional
	// (nil disables POST /notifications/drain).
	Drainer contracts.Drainer
	// PushNudger wakes the outbox drain worker so a ring push is delivered immediately rather than on
	// the next 30s tick. Optional: nil keeps calls working, just with the tick's latency.
	PushNudger contracts.PushNudger
	// Signer is the shared R2 presigner (nil when credentials are unset → media disabled). Built in
	// main so the media workers and every context share one signing path.
	Signer *r2.Signer
	// Sweeper runs one media GC pass for the manual admin trigger. Optional (nil disables POST /media/gc).
	Sweeper contracts.Sweeper
	// AuditPurger runs one audit-log retention pass for the SUPER_ADMIN manual trigger (nil disables
	// POST /audit-logs/purge; the nightly 00:00 IST pass is the gateway worker in main.go).
	AuditPurger contracts.AuditPurger
	// WorkersCtx starts background workers owned by this router (delivery offer expiry). Main passes
	// its cancellable worker context; tests and tooling leave it nil so no goroutines leak.
	WorkersCtx context.Context
}

// NewRouter builds the HTTP router with all contexts mounted.
func NewRouter(d Deps) http.Handler {
	r := chi.NewRouter()
	r.Use(middleware.RequestID)
	r.Use(middleware.RealIP)
	r.Use(middleware.Recoverer)
	r.Use(middleware.Timeout(10 * time.Second))
	r.Use(middleware.Throttle(100))
	r.Use(bodyLimit())
	r.Use(mediaBodyLimit())
	r.Use(sensitiveThrottle())
	r.Use(corsMiddleware(d.Config.AllowedOrigins))
	if d.Config.OTelEnabled {
		r.Use(requestLogger())
	}

	catalogRepo := catalog.New(d.Pool, d.Signer.MediaBase())
	directoryRepo := directory.New(d.Pool, d.Signer.MediaBase())
	cartRepo := cartstock.New(d.Pool)
	favouritesRepo := favourites.New(d.Pool)
	checkoutRepo := checkout.NewWithCache(d.Pool, d.Cache)
	reviewsRepo := reviews.New(d.Pool)
	rewardsRepo := rewards.New(d.Pool)
	recoRepo := reco.New(d.Mongo)
	pharmaRepo := pharma.New(d.Pool)
	// R2 signer is built in main (shared with the media GC/purge workers); nil when credentials are
	// unset (media disabled). One signing path for the media registry, pharma Rx and seller KYC.
	r2Signer := d.Signer
	// Rx images prefer the R2 private bucket; fall back to Supabase Storage when R2 is off.
	pharmaStorage := pharma.NewR2Storage(r2Signer)
	if pharmaStorage == nil {
		pharmaStorage = pharma.NewStorage(d.Config.SupabaseURL, d.Config.SupabaseServiceKey, d.Config.PrescriptionBucket)
	}
	mediaRepo := media.New(d.Pool)
	notificationsRepo := notifications.New(d.Pool, d.Cache)
	bloodRepo := blood.New(d.Pool)
	// Customer Razorpay rail (UPI order creation + webhook). Disabled (503) when keys are unset —
	// there is no mock/synthetic paid order. Razorpay Route/settlement was removed (0077); payouts
	// are a recorded manual "Mark as Paid" ledger.
	razorpayPay := razorpaypay.New(d.Config.RazorpayKeyID, d.Config.RazorpayKeySecret, d.Config.RazorpayWebhookSecret)

	// Partner control plane (0015). adminsRepo also implements contracts.AuditWriter so every
	// partner mutation is recorded.
	sellersRepo := sellers.New(d.Pool)
	adminsRepo := admins.New(d.Pool)
	appconfigRepo := appconfig.New(d.Pool)
	promoRepo := promo.New(d.Pool)
	adsRepo := ads.New(d.Pool)
	payoutsRepo := payouts.New(d.Pool)
	supportRepo := support.New(d.Pool)
	// Gateway-native portal credentials (0032 + 0033) and credential management. Audited through the admins context.
	portalRepo := portal.New(d.Pool)
	// Delivery partner (0042/0043): rider onboarding/KYC, availability, dispatch fallback and multi-stop execution.
	deliveryRepo := delivery.New(d.Pool)
	deliveryMatrix := delivery.NewRoutesMatrix(d.Config.GoogleRoutesAPIKey, d.Cache)
	deliveryHandler := delivery.NewHandler(deliveryRepo, d.Cache, adminsRepo, notificationsRepo, deliveryMatrix, checkoutRepo,
		d.Config.DeliveryMaxDispatchAttempts).WithHandoverSecret(d.Config.PickupHandoverSecret).
		WithGeofenceMaxMeters(float64(d.Config.DeliveryGeofenceMaxMeters)).
		WithCalling(delivery.CallConfig{
			VirtualNumber:        d.Config.DeliveryCallVirtualNumber,
			PSTNProvider:         d.Config.PSTNProvider,
			ExotelAccountSID:     d.Config.ExotelAccountSID,
			ExotelAPIKey:         d.Config.ExotelAPIKey,
			ExotelAPIToken:       d.Config.ExotelAPIToken,
			ExotelSubdomain:      d.Config.ExotelSubdomain,
			PSTNWebhookURL:       d.Config.PSTNWebhookURL,
			PSTNWebhookToken:     d.Config.PSTNWebhookToken,
			PSTNTimeLimitSeconds: d.Config.PSTNTimeLimitSeconds,
			PSTNTimeOutSeconds:   d.Config.PSTNTimeOutSeconds,
			HMSAppAccessKey:      d.Config.HMSAppAccessKey,
			HMSAppSecret:         d.Config.HMSAppSecret,
			HMSManagementToken:   d.Config.HMSManagementToken,
			HMSTemplateID:        d.Config.HMSTemplateID,
			HMSRoomID:            d.Config.HMSRoomID,
			HMSRole:              d.Config.HMSRole,
			HMSEndpoint:          d.Config.HMSEndpoint,
			RingingAckSeconds:    d.Config.HMSRingingAckSeconds,
		}).WithPushNudger(d.PushNudger)
	if d.WorkersCtx != nil && d.Pool != nil {
		go deliveryHandler.RunExpiry(d.WorkersCtx)
	}

	// Server-authoritative delivery pricing: weather budget/override (Weather Union) + festival
	// calendar. Checkout reads the rider surge card via deliveryHandler (contracts.SurgeReader).
	weatherRepo := weather.NewRepo(d.Pool)
	weatherChecker := weather.NewChecker(d.Cache,
		weather.NewClient(d.Config.ZomatoWeatherUnionBaseURL, d.Config.ZomatoWeatherUnionKey),
		weatherRepo, weather.AnnualCallLimit)
	festivalRepo := festival.NewRepo(d.Pool)

	// Auth: Firebase ID tokens for the mobile app (phone OTP); portal HS256 tokens are verified
	// separately. The legacy Supabase/GoTrue path remains for older partner tokens during the
	// migration. checkout resolves the auth subject → app user slug.
	authConfig := auth.Config{
		JWTSecret: []byte(d.Config.SupabaseJWTSecret),
		Resolver:  checkoutRepo,
	}
	if d.Config.FirebaseProjectID != "" {
		authConfig.Firebase = auth.NewFirebaseVerifier(d.Config.FirebaseProjectID)
	} else {
		// Mobile phone-OTP sessions carry Firebase ID tokens (RS256). With no project id the verifier
		// is nil, so every Firebase token is rejected with 401 (only portal/legacy HS256 tokens
		// verify). Flag the misconfig loudly at startup so it shows up in the host logs.
		slog.Warn("FIREBASE_PROJECT_ID is empty — Firebase ID tokens (mobile phone OTP) will be rejected with 401; set it to the client's Firebase project id")
	}
	if d.Config.PortalJWTSecret != "" {
		authConfig.Portal = auth.NewPortalVerifier([]byte(d.Config.PortalJWTSecret), d.Cache)
	}
	r.Use(auth.Middleware(authConfig))
	// Seller sub-users with the VIEWER role are read-only server-side (all contexts, not just
	// settings); portal credential endpoints stay open so they can rotate their own password.
	r.Use(auth.EnforceSubUserReadOnly())
	// Maker–checker (0179): the dual-control routes are parked as approvals here and replayed through
	// this same router when a second admin approves, so audit/cache side effects stay single-pathed.
	approvalsStore := approvals.NewStore(d.Pool, approvals.Registry{})
	r.Use(approvals.NewGate(approvalsStore, r, grantLimits{pool: d.Pool}).Middleware())

	r.Get("/health", healthHandler(d))

	// Crash/error sink (mobile apps, fire-and-forget, non-PII). Mounted before the contexts.
	errorsink.New(d.Pool).Register(r)

	// Contexts. Each owns its routes; cross-context calls use contracts interfaces.
	checkoutService := checkout.NewService(checkoutRepo, cartRepo, d.Cache, rewardsRepo, promoRepo, promoRepo, adsRepo,
		deliveryHandler, weatherChecker, festivalRepo)
	reviewsService := reviews.NewService(reviewsRepo, checkoutRepo, checkoutRepo, d.Cache)
	sduiService := sdui.NewService(recoRepo, recoRepo, catalogRepo, directoryRepo, d.Cache).
		WithAutoFill(catalogRepo, directoryRepo)
	recoService := reco.NewService(recoRepo, catalogRepo, d.Cache)

	catalog.NewHandler(catalogRepo, d.Cache, adminsRepo, mediaRepo, notificationsRepo).Register(r)
	search.NewHandler(catalogRepo, d.Cache).Register(r)
	// English→Tamil spelling for the seller portal's live name_ta field.
	translit.NewHandler(d.Cache).Register(r)
	directory.NewHandler(directoryRepo, d.Cache, adminsRepo, mediaRepo).Register(r)
	cartstock.NewHandler(cartRepo, d.Cache).Register(r)
	favourites.NewHandler(favouritesRepo, d.Cache).Register(r)
	rewards.NewHandler(rewardsRepo, d.Cache, adminsRepo).Register(r)
	pharma.NewHandler(pharmaRepo, pharmaStorage, d.Cache, adminsRepo, notificationsRepo).Register(r)
	notifications.NewHandler(notificationsRepo, d.Cache, d.Drainer).Register(r)
	// Super Admin stale-order alerts (0177): the admin bell feed plus the 30 s scanner that keeps
	// one open row per stale (order, kind) and auto-resolves it when the condition clears.
	alertsRepo := alerts.New(d.Pool)
	alerts.NewHandler(alertsRepo).Register(r)
	if d.WorkersCtx != nil && d.Pool != nil {
		go alerts.NewWorker(alertsRepo, 30*time.Second, slog.Default()).Run(d.WorkersCtx)
	}
	blood.NewHandler(bloodRepo, d.Cache, adminsRepo, notificationsRepo).Register(r)
	checkout.NewHandler(checkoutRepo, checkoutService, d.Cache, adminsRepo, notificationsRepo, promoRepo,
		directoryRepo, deliveryHandler, d.Signer).WithRxBlobDeleter(pharmaStorage).WithPaymentGateway(razorpayPay).
		WithRxQuotes(pharmaRepo).WithPickupHandover(deliveryHandler).WithSellerDeletionDrainer(sellersRepo).Register(r)
	reviews.NewHandler(reviewsRepo, reviewsService, d.Cache, adminsRepo).Register(r)
	reco.NewHandler(recoRepo, recoService).Register(r)
	sdui.NewHandler(sduiService, adminsRepo).WithSigner(d.Signer).Register(r)
	// SDUI control plane (0148): versioned, district-targeted screen layouts + R2 upload signing.
	// A publish flushes Valkey and purges the matching Cloudflare URLs (purge disabled when the CF
	// zone credentials are unset), so the edge copy can never outlive a publish.
	var edgePurger sdui.EdgePurger
	if p := cloudflare.New(cloudflare.Config{ZoneID: d.Config.CFZoneID, APIToken: d.Config.CFAPIToken}); p != nil {
		edgePurger = p
	}
	sdui.NewControlHandler(sdui.NewStore(d.Pool), d.Cache, d.Signer, adminsRepo, sdui.ControlOptions{
		PublicBaseURL: d.Config.PublicBaseURL,
		Edge:          edgePurger,
	}).Register(r)
	admins.NewHandler(adminsRepo, admins.NewProvisioner(d.Pool, portal.NewHasher(d.Config.PortalPepper)), d.AuditPurger).
		WithInviteNotifier(admins.NewInviteNotifier(
			admins.NewPortalInviteMailer(d.Config.PortalInviteEmailURL, d.Config.PortalInviteEmailSecret),
			d.Config.PortalPublicURL,
		)).
		// A roster write can switch a vertical back on for a district; the counters of the pages
		// customers saw while it was off are dropped then (0178).
		WithVerticalCoverage(districts.NewRepo(d.Pool)).
		// The customer directory is read-through cached per (role, scope, search, page) in Valkey.
		WithCache(d.Cache).
		Register(r)
	portal.NewHandler(portalRepo, d.Cache, adminsRepo, d.Config.PortalJWTSecret, d.Config.PortalPepper).Register(r)
	// Central remote config (0059): public GET /app-config for the mobile apps + SUPER_ADMIN control
	// plane (GET/PUT/DELETE /admin/app-config). Audited through the admins context.
	appconfig.NewHandler(appconfigRepo, adminsRepo).Register(r)
	portalHasher := portal.NewHasher(d.Config.PortalPepper)
	// Delegated admin hierarchy (0179): super sub admins, super zonal admins and district sub admins.
	// Grants are minted into the portal token; auth.Require enforces the authz route map.
	hierarchy.NewHandler(hierarchy.NewRepo(d.Pool, portalHasher)).Register(r)
	// Maker–checker queue (0179): pending approvals, decision and execution.
	approvals.NewHandler(approvalsStore).Register(r)
	sellers.NewHandler(sellersRepo, d.Cache, adminsRepo,
		portal.NewSellerLoginProvisioner(portalRepo, portalHasher)).
		WithSubUsers(portal.NewSubUserLoginProvisioner(portalRepo, portalHasher)).
		WithAdminAudience(notificationsRepo).
		WithPhotos(mediaRepo).
		WithPhotoURLs(d.Signer.PublicURL).
		WithNotifier(notificationsRepo).Register(r)
	promo.NewHandler(promoRepo, d.Cache, adminsRepo).Register(r)
	ads.NewHandler(adsRepo, d.Cache, adminsRepo).Register(r)
	// Manual seller payouts: super/state board + seller-read ledger. Razorpay Route/settlement was
	// removed; a payout is a recorded "Mark as Paid" entry with balance carry-forward (0077).
	payouts.NewHandler(payoutsRepo, d.Cache, adminsRepo).Register(r)
	tax.NewHandler(tax.NewRepo(d.Pool)).Register(r)
	// Central superadmin category taxonomy (0067): read tree/rail for every app + CRUD for the portal.
	categories.NewHandler(categories.NewRepo(d.Pool)).Register(r)
	districts.NewHandler(districts.NewRepo(d.Pool), adminsRepo, func() error {
		return geo.Reload(context.Background(), d.Pool)
	}).Register(r)
	reference.NewHandler(reference.NewRepo(d.Pool)).Register(r)
	analytics.NewHandler(analytics.NewRepo(d.Pool)).Register(r)
	support.NewHandler(supportRepo, adminsRepo).Register(r)
	deliveryHandler.Register(r)
	weather.NewHandler(weatherChecker, adminsRepo).Register(r)
	festival.NewHandler(festivalRepo, adminsRepo).Register(r)
	media.NewHandler(mediaRepo, r2Signer, d.Cache, adminsRepo, d.Sweeper).Register(r)
	// Public media without a CDN custom domain: a stable /assets/{key} URL that 302-redirects to a
	// short-lived presigned GET, so cached JSON can hold a non-expiring URL (R2_CDN_BASE unset).
	r.Get("/assets/*", publicAssetRedirect(d.Signer))

	return r
}

// publicAssetRedirect serves the gateway's own stable public-media path when no CDN custom domain is
// configured (R2_CDN_BASE unset). It presigns a short-lived GET for the public bucket and redirects;
// when a CDN base is set, PublicURL points straight at the CDN and this route is never used.
func publicAssetRedirect(signer *r2.Signer) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		key := strings.TrimLeft(chi.URLParam(r, "*"), "/")
		if signer == nil || !signer.Enabled() || key == "" || strings.Contains(key, "..") {
			http.NotFound(w, r)
			return
		}
		url, err := signer.PresignGet(r.Context(), signer.PublicBucket(), key, 300*time.Second)
		if err != nil {
			http.NotFound(w, r)
			return
		}
		// The Location is a presigned URL that expires in five minutes, so the redirect itself must
		// never be stored: a cached 302 replays a dead signature and reloads get a 403 from R2.
		w.Header().Set("Cache-Control", "private, no-store, max-age=0")
		w.Header().Set("CDN-Cache-Control", "no-store")
		w.Header().Set("Pragma", "no-cache")
		http.Redirect(w, r, url, http.StatusFound)
	}
}

// healthHandler reports liveness plus per-dependency probes (latency + ok) so a Render
// health-check and uptime alert see a real signal, not just `status:"ok"`. Postgres is the core
// dependency: a configured-but-unreachable pool returns 503. Cache/Mongo are optional (the gateway
// degrades without them) and only mark the response `degraded`.
func healthHandler(d Deps) http.HandlerFunc {
	probe := func(ctx context.Context, fn func(context.Context) error) map[string]any {
		start := time.Now()
		err := fn(ctx)
		return map[string]any{"configured": true, "ok": err == nil, "ms": time.Since(start).Milliseconds()}
	}
	return func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
		defer cancel()

		deps := map[string]any{}
		healthy := true
		if d.Pool == nil {
			deps["db"] = map[string]any{"configured": false}
		} else {
			deps["db"] = probe(ctx, d.Pool.Ping)
			if deps["db"].(map[string]any)["ok"] != true {
				healthy = false
			}
		}
		if d.Cache == nil || !d.Cache.Enabled() {
			deps["cache"] = map[string]any{"configured": false}
		} else {
			deps["cache"] = probe(ctx, d.Cache.Ping)
		}
		if d.Mongo == nil {
			deps["mongo"] = map[string]any{"configured": false}
		} else {
			deps["mongo"] = probe(ctx, func(ctx context.Context) error { return d.Mongo.Client().Ping(ctx, nil) })
		}

		status, code := "ok", http.StatusOK
		if !healthy {
			status, code = "degraded", http.StatusServiceUnavailable
		}
		httpx.JSON(w, code, map[string]any{
			"status":       status,
			"db":           d.Pool != nil,
			"cache":        d.Cache.Enabled(),
			"mongo":        d.Mongo != nil,
			"dependencies": deps,
			"time":         time.Now().UTC().Format(time.RFC3339),
		})
	}
}

// maxAVIFBodyBytes is the request-body ceiling for POST /media/avif. It must match the handler's
// own input cap (media.maxAVIFInputBytes): the conversion endpoint is the only route that carries raw
// image bytes, because no client on either surface can encode AVIF.
const maxAVIFBodyBytes = 12 << 20

// maxPosterBodyBytes is the request-body ceiling for POST /admin/sdui/media. The portal sends an
// already-cropped 16:10 WebP poster as raw bytes (server-side upload, no browser→R2 PUT), so it is
// the second binary-ingest exception.
const maxPosterBodyBytes = 8 << 20

// bodyLimit applies the JSON body ceiling per path. Every endpoint is JSON and stays at the global
// DefaultMaxBodyBytes; the two binary-ingest routes (AVIF conversion, SDUI poster) get their own caps.
// One middleware (rather than nesting a bigger reader inside a smaller one) because an inner
// MaxBytesReader cannot raise a limit the outer one already clamped.
func bodyLimit() func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Body == nil {
				next.ServeHTTP(w, r)
				return
			}
			limit := int64(httpx.DefaultMaxBodyBytes)
			switch r.URL.Path {
			case "/media/avif":
				limit = maxAVIFBodyBytes
			case "/admin/sdui/media":
				limit = maxPosterBodyBytes
			}
			r.Body = http.MaxBytesReader(w, r.Body, limit)
			next.ServeHTTP(w, r)
		})
	}
}

// mediaBodyLimit caps bodies on the R2 media routes at 256 KiB — well below the global 1 MiB — so
// an oversized presign/confirm body is rejected before it is read. Uploads stream directly to R2 via
// a presigned URL, so no media endpoint legitimately carries image bytes. /media/avif is exempt: it is
// the byte-ingest exception and owns its limit in bodyLimit.
func mediaBodyLimit() func(http.Handler) http.Handler {
	const mediaMaxBodyBytes = 256 << 10
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Body != nil && strings.HasPrefix(r.URL.Path, "/media/") && r.URL.Path != "/media/avif" {
				r.Body = http.MaxBytesReader(w, r.Body, mediaMaxBodyBytes)
			}
			next.ServeHTTP(w, r)
		})
	}
}

// sensitiveThrottle applies a tighter concurrency cap (10) to abuse-prone writes on top of the
// global Throttle(100): OTP/rating/media bursts must not be able to consume the whole
// server's concurrency. The limiter is built once so the semaphore is shared across requests.
func sensitiveThrottle() func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		sensitive := middleware.Throttle(10)(next)
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if isSensitiveRequest(r) {
				sensitive.ServeHTTP(w, r)
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}

func isSensitiveRequest(r *http.Request) bool {
	path := r.URL.Path
	switch {
	case r.Method == http.MethodPost && path == "/errors":
		return true
	case r.Method == http.MethodPost && path == "/ads/events":
		return true
	case r.Method == http.MethodPut && strings.HasPrefix(path, "/vendors/") && strings.HasSuffix(path, "/rating"):
		return true
	case strings.HasPrefix(path, "/media/"):
		return true
	case r.Method == http.MethodPost && path == "/seller-inquiries":
		return true
	case strings.HasPrefix(path, "/auth/portal/"):
		return true
	case strings.HasPrefix(path, "/admin/portal-users"):
		return true
	default:
		return false
	}
}

// requestLogger emits one structured slog line per request. It is gated by OTEL_ENABLED
// so local dev (and tests) stay quiet; never logs request bodies or auth headers.
func requestLogger() func(http.Handler) http.Handler {
	logger := slog.New(slog.NewJSONHandler(os.Stdout, nil))
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			start := time.Now()
			ww := middleware.NewWrapResponseWriter(w, r.ProtoMajor)
			next.ServeHTTP(ww, r)
			logger.Info("request",
				"method", r.Method,
				"path", r.URL.Path,
				"status", ww.Status(),
				"bytes", ww.BytesWritten(),
				"request_id", middleware.GetReqID(r.Context()),
				"duration_ms", time.Since(start).Milliseconds(),
			)
		})
	}
}

// corsMiddleware is an explicit allow-list: only a configured origin gets CORS headers (default
// deny). A literal `*` is honoured only when the operator explicitly configures it.
func corsMiddleware(origins []string) func(http.Handler) http.Handler {
	allowed := map[string]struct{}{}
	wildcard := false
	for _, o := range origins {
		o = strings.TrimSpace(o)
		switch o {
		case "":
			continue
		case "*":
			wildcard = true
		default:
			allowed[o] = struct{}{}
		}
	}
	const allowHeaders = "Authorization, Content-Type"
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if origin := r.Header.Get("Origin"); origin != "" {
				_, ok := allowed[origin]
				if wildcard || ok {
					// Reflect the origin (rather than "*") so bearer/credentialed calls and Vary behave.
					w.Header().Set("Access-Control-Allow-Origin", origin)
					w.Header().Set("Vary", "Origin")
					w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
					w.Header().Set("Access-Control-Allow-Headers", allowHeaders)
				}
			}
			if r.Method == http.MethodOptions {
				w.WriteHeader(http.StatusNoContent)
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}
```


---

## Auth middleware — auth.go (JWT, Require, RequireRole, RequireSellerOwner, UserID)

`server/gateway/internal/platform/auth/auth.go`  (884 lines)


```go
// Package auth verifies caller tokens (Firebase ID tokens for the mobile app; legacy Supabase
// HS256 for the partner portal) and resolves the app user id + role claims. Platform code carries
// no domain knowledge: the auth_uid → app user_id mapping is injected as a UserResolver by the
// checkout context.
//
// Partner roles (portal) travel as custom JWT claims — `app_role`, `seller_id`, `state_code`,
// `district_code` — either top-level or under `app_metadata`. The retired `STATE_ADMIN` spelling is
// canonicalised to `DISTRICT_ADMIN` on read. There is no header-based identity bypass: every caller
// must present a verified bearer token.
package auth

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"

	"github.com/faazio/server/gateway/internal/platform/authz"
	"github.com/go-chi/chi/v5"
	"strings"
	"time"

	"github.com/faazio/server/gateway/internal/platform/geo"
)

type ctxKey struct{}
type identityKey struct{}

// Role constants (mirror the portal's Role union).
const (
	RoleSeller = "SELLER"
	// RoleDistrictAdmin is the scoped partner admin: one district (state_code is still minted as the
	// coarse parent scope for legacy read models).
	RoleDistrictAdmin = "DISTRICT_ADMIN"
	// RoleStateAdmin is the deprecated spelling kept as an alias so existing call sites and tests
	// keep compiling; the wire value is DISTRICT_ADMIN.
	RoleStateAdmin = RoleDistrictAdmin
	RoleSuperAdmin = "SUPER_ADMIN"
	// RoleSuperSubAdmin is a delegated super console login: global scope, capabilities fixed by the
	// owner's grant (0179). It can never touch owner-only settings, secrets or the last super admin.
	RoleSuperSubAdmin = "SUPER_SUB_ADMIN"
	// RoleSuperZonalAdmin is a delegated super console login narrowed to an explicit district set.
	RoleSuperZonalAdmin = "SUPER_ZONAL_ADMIN"
	// RoleDistrictSubAdmin is a district admin's own sub admin: one district, never further delegates.
	RoleDistrictSubAdmin = "DISTRICT_SUB_ADMIN"
)

// IsAdminRole reports whether a role belongs to the portal admin hierarchy (any super variant or any
// district variant). Seller credentials are not admins.
func IsAdminRole(role string) bool {
	switch role {
	case RoleSuperAdmin, RoleSuperSubAdmin, RoleSuperZonalAdmin, RoleDistrictAdmin, RoleDistrictSubAdmin:
		return true
	default:
		return false
	}
}

// IsSuperFamilyRole reports whether the role logs into the super console.
func IsSuperFamilyRole(role string) bool {
	switch role {
	case RoleSuperAdmin, RoleSuperSubAdmin, RoleSuperZonalAdmin:
		return true
	default:
		return false
	}
}

// canonicalRole maps the retired STATE_ADMIN wiring value onto its DISTRICT_ADMIN replacement so
// legacy tokens, dev headers and old tests keep working after the rename.
func canonicalRole(raw string) string {
	role := strings.ToUpper(strings.TrimSpace(raw))
	if role == "STATE_ADMIN" {
		return RoleDistrictAdmin
	}
	return role
}

// Identity is the resolved caller: app user id (may be empty for admins with no checkout.users
// row) plus the partner role claims.
type Identity struct {
	UserID       string
	Role         string
	SellerID     string
	StateCode    string
	DistrictCode string
	// SubRole distinguishes a seller sub-user credential: STAFF (full console except owner-only
	// actions) or VIEWER (read-only). Empty for a seller owner and every admin.
	SubRole string
	// Jti is the access-token id (portal tokens only) — used for logout denylisting.
	Jti string
	// Portal marks a gateway-native portal session (sub is a admins.portal_users id, not an app
	// user id), so the middleware never tries to resolve it against checkout.users.
	Portal bool
	// MustChange is set when a portal user still has the initial password; every route except
	// /auth/portal/* is refused until they rotate it. SUPER_ADMIN is never issued a forced
	// rotation, so this is only ever set for SELLER/STATE_ADMIN.
	MustChange bool
	// Phone is the verified `phone_number` claim of a Firebase ID token. Empty for portal/legacy
	// tokens — a caller with an empty Phone has no server-verified phone, so OTPSigned rejects them.
	Phone string
	// Vertical scope (0130): only a DISTRICT_ADMIN portal login carries it. VerticalSet=false means
	// the caller is unrestricted (every non-district-admin, and a pre-0130 district login).
	VerticalSet  bool
	MartAccess   bool
	FoodAccess   bool
	PharmaAccess bool
	// Capabilities is the effective capability set (role baseline ∪ granted) minted at login (0179).
	// Empty for non-portal callers and for a pre-0179 token; such a token falls back to the role
	// baseline so a live session is never locked out by the upgrade.
	Capabilities []string
	// ScopeDistricts is a SUPER_ZONAL_ADMIN's explicit district set. Empty means "not district-set
	// scoped" (every other role, and a legacy token).
	ScopeDistricts []string
	// ParentUserID is the admin that created this delegated login ("" for a root login).
	ParentUserID string
	// DelegationFlags is the JSON-decoded delegation policy of a SUPER_ADMIN/DISTRICT_ADMIN row.
	DelegationFlags DelegationFlags
	// GrantVersion changes on every grant edit; the portal surfaces it so a stale session can be
	// detected. GrantExpired drops every granted capability but keeps the role baseline.
	GrantVersion int
	GrantExpired bool
}

// DelegationFlags is the owner-controlled delegation policy on an admin row.
type DelegationFlags struct {
	CanManageSubAdmins      bool `json:"canManageSubAdmins"`
	CanManageDistrictRecord bool `json:"canManageDistrictRecord"`
	CanCreateZonalAdmins    bool `json:"canCreateZonalAdmins"`
	CanAssignZonalDistricts bool `json:"canAssignZonalDistricts"`
}

// UserResolver maps a verified auth subject (Firebase UID / legacy auth.uid) to an app user slug.
type UserResolver interface {
	ResolveUserID(ctx context.Context, authUID string) (string, error)
}

// UserProvisioner is the optional stronger contract: resolve-or-create. Phone-OTP users have no
// pre-existing checkout.users row, so the checkout resolver implements this to link the subject on
// first authenticated call (and record the phone/email from the verified token).
type UserProvisioner interface {
	ProvisionUserID(ctx context.Context, authUID, phone, email string) (string, error)
}

// Config is the auth middleware configuration.
type Config struct {
	// JWTSecret verifies legacy Supabase/GoTrue HS256 tokens (portal partners). Mobile phone
	// OTP uses Firebase and is verified by Firebase when set.
	JWTSecret []byte
	Firebase  *FirebaseVerifier
	// Portal verifies gateway-native portal tokens (HS256, iss/aud pinned; role + scope checked). Distinct
	// from JWTSecret so a portal token can never pass the legacy GoTrue verifier.
	Portal   *PortalVerifier
	Resolver UserResolver
}

// Middleware returns a chi-compatible middleware that attaches the caller identity to the
// request context. A missing, malformed or expired token never fails the request here: the
// identity stays empty and the handler or a later gate (Require / RequireRole) decides. That is
// what keeps public catalog reads answering 200 for a guest whose stale Bearer header is still
// attached by the client. The one exception is a portal session that still has the initial
// password: it is confined to /auth/portal/* so a shared default can never reach the control
// plane. SUPER_ADMIN is exempt: it is never issued a forced rotation (see portal.defaultForceChange).
func Middleware(cfg Config) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			id := Identity{}
			if claims, err := verifyToken(r, cfg); err == nil {
				if claims.Portal {
					// A portal subject is already the portal user id (never an app user id).
					id.UserID = claims.Sub
					id.Portal = true
				} else if cfg.Resolver != nil {
					// Prefer resolve-or-create so a first phone-OTP login links auth.users.id →
					// checkout.users without a portal/manual row; fall back to read-only resolution.
					if p, ok := cfg.Resolver.(UserProvisioner); ok {
						if resolved, rerr := p.ProvisionUserID(r.Context(), claims.Sub, claims.Phone, claims.Email); rerr == nil {
							id.UserID = resolved
						}
					} else if resolved, rerr := cfg.Resolver.ResolveUserID(r.Context(), claims.Sub); rerr == nil {
						id.UserID = resolved
					}
				}
				id.Role = claims.appRole()
				id.SellerID = claims.sellerID()
				id.StateCode = claims.stateCode()
				id.DistrictCode = claims.districtCode()
				id.SubRole = claims.subRole()
				id.Jti = claims.Jti
				id.MustChange = claims.MustChange
				id.Phone = claims.Phone
				id.VerticalSet = claims.VerticalScoped
				id.MartAccess = claims.MartAccess
				id.FoodAccess = claims.FoodAccess
				id.PharmaAccess = claims.PharmaAccess
				id.Capabilities = claims.effectiveCaps(time.Now().Unix())
				id.ScopeDistricts = claims.ScopeDistricts
				id.ParentUserID = claims.ParentUserID
				if claims.DelegationFlags != nil {
					id.DelegationFlags = *claims.DelegationFlags
				}
				id.GrantVersion = claims.GrantVersion
				id.GrantExpired = claims.grantExpired(time.Now().Unix())
			}
			if id.Portal && id.MustChange && id.Role != RoleSuperAdmin && !strings.HasPrefix(r.URL.Path, "/auth/portal/") {
				w.Header().Set("Content-Type", "application/json; charset=utf-8")
				w.WriteHeader(http.StatusForbidden)
				_, _ = w.Write([]byte(`{"error":"password change required","code":"password_change_required"}`))
				return
			}
			if id.UserID != "" || id.Role != "" || id.SellerID != "" {
				ctx := context.WithValue(r.Context(), identityKey{}, id)
				if id.UserID != "" {
					ctx = context.WithValue(ctx, ctxKey{}, id.UserID)
				}
				r = r.WithContext(ctx)
			}
			next.ServeHTTP(w, r)
		})
	}
}

// Require rejects unauthenticated requests (no resolved app user id). It also enforces the
// route → capability map (internal/platform/authz): when the resolved pattern requires a capability
// the caller's effective set lacks, the request is refused with 403 and the missing key. Routes
// outside the map are unaffected, so mobile/app routes and public flows keep their own gates.
func Require(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if UserID(r.Context()) == "" {
			unauthorized(w)
			return
		}
		if required, ok := authz.Lookup(r.Method, chi.RouteContext(r.Context()).RoutePattern()); ok {
			if id, found := IdentityFromContext(r.Context()); !found {
				forbiddenCapability(w, required)
				return
			} else if id.Role != RoleSeller && !id.HasCapability(required) {
				// Sellers keep their own per-handler ownership checks: every seller-scoped route is
				// authorized by the JWT seller_id, and a seller holds no portal capability baseline.
				forbiddenCapability(w, required)
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

func forbiddenCapability(w http.ResponseWriter, capability string) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(http.StatusForbidden)
	_, _ = w.Write([]byte(`{"error":"you do not have permission for this action","code":"forbidden","capability":"` + capability + `"}`))
}

// RequireRole rejects callers whose app_role is not one of roles. A resolved app user id with no
// role is not accepted (partner routes are role-gated). HTTP semantics: an anonymous caller (no
// resolved identity) is 401 (sign in again); an authenticated caller whose role is simply not
// allowed is 403 — the caller is known but lacks the privilege, so clients must keep the session.
func RequireRole(roles ...string) func(http.Handler) http.Handler {
	allowed := make(map[string]struct{}, len(roles))
	for _, role := range roles {
		allowed[strings.ToUpper(role)] = struct{}{}
	}
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if _, ok := allowed[Role(r.Context())]; ok {
				next.ServeHTTP(w, r)
				return
			}
			id, identified := IdentityFromContext(r.Context())
			if !identified {
				unauthorized(w)
				return
			}
			// Delegated hierarchy roles (0179) are not in the legacy role lists above. For them the
			// authz route map is the authority: a mapped route is allowed exactly when the identity
			// holds its capability, and refused with that capability named. Legacy roles keep their
			// role-list semantics unchanged, so nothing widens for SELLER/DISTRICT_ADMIN.
			if isDelegatedRole(id.Role) {
				if required, mapped := authz.Lookup(r.Method, chi.RouteContext(r.Context()).RoutePattern()); mapped {
					if id.HasCapability(required) {
						next.ServeHTTP(w, r)
						return
					}
					forbiddenCapability(w, required)
					return
				}
			}
			forbidden(w)
		})
	}
}

// RequireSellerOwner blocks a seller sub-user (STAFF or VIEWER) from an owner-only action: managing
// the staff roster, account-level alert preferences, the business profile/bank account and the
// sign-in identity. Admins are unaffected (this is a sub-user boundary, not a role gate).
func RequireSellerOwner(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if Role(r.Context()) == RoleSeller && SubRole(r.Context()) != "" {
			w.Header().Set("Content-Type", "application/json; charset=utf-8")
			w.WriteHeader(http.StatusForbidden)
			_, _ = w.Write([]byte(`{"error":"the shop owner only","code":"owner_only"}`))
			return
		}
		next.ServeHTTP(w, r)
	})
}

// EnforceSubUserReadOnly makes VIEWER credentials read-only server-side. It is mounted globally
// after the auth middleware so it covers every seller-scoped write across contexts, not just the
// settings routes. Portal credential endpoints are exempt so a viewer can rotate their own password,
// refresh and sign out. Non-sub-user callers are unaffected.
func EnforceSubUserReadOnly() func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if SubRole(r.Context()) == "VIEWER" {
				switch r.Method {
				case http.MethodGet, http.MethodHead, http.MethodOptions:
				default:
					if !strings.HasPrefix(r.URL.Path, "/auth/portal/") {
						w.Header().Set("Content-Type", "application/json; charset=utf-8")
						w.WriteHeader(http.StatusForbidden)
						_, _ = w.Write([]byte(`{"error":"viewer accounts are read-only","code":"read_only"}`))
						return
					}
				}
			}
			next.ServeHTTP(w, r)
		})
	}
}

// isDelegatedRole reports the 0179 roles whose authority is the capability map, not a role list.
func isDelegatedRole(role string) bool {
	switch role {
	case RoleSuperSubAdmin, RoleSuperZonalAdmin, RoleDistrictSubAdmin:
		return true
	}
	return false
}

func unauthorized(w http.ResponseWriter) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(http.StatusUnauthorized)
	_, _ = w.Write([]byte(`{"error":"authentication required","code":"unauthorized"}`))
}

func forbidden(w http.ResponseWriter) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(http.StatusForbidden)
	_, _ = w.Write([]byte(`{"error":"authorization required","code":"forbidden"}`))
}

// UserID returns the resolved app user id, or "" when unauthenticated.
func UserID(ctx context.Context) string {
	if v, ok := ctx.Value(ctxKey{}).(string); ok {
		return v
	}
	return ""
}

// Role returns the caller's app_role, or "".
func Role(ctx context.Context) string {
	if id, ok := ctx.Value(identityKey{}).(Identity); ok {
		return id.Role
	}
	return ""
}

// SellerID returns the caller's seller_id claim, or "".
func SellerID(ctx context.Context) string {
	if id, ok := ctx.Value(identityKey{}).(Identity); ok {
		return id.SellerID
	}
	return ""
}

// SubRole returns the seller sub-user role (STAFF/VIEWER), or "" for an owner/admin.
func SubRole(ctx context.Context) string {
	if id, ok := ctx.Value(identityKey{}).(Identity); ok {
		return id.SubRole
	}
	return ""
}

// StateCode returns the caller's state_code claim, or "".
func StateCode(ctx context.Context) string {
	if id, ok := ctx.Value(identityKey{}).(Identity); ok {
		return id.StateCode
	}
	return ""
}

// DistrictCode returns the caller's district_code claim, or "" for state-scoped legacy admins.
func DistrictCode(ctx context.Context) string {
	if id, ok := ctx.Value(identityKey{}).(Identity); ok {
		return id.DistrictCode
	}
	return ""
}

// Jti returns the access-token id (portal sessions only), or "".
func Jti(ctx context.Context) string {
	if id, ok := ctx.Value(identityKey{}).(Identity); ok {
		return id.Jti
	}
	return ""
}

// IsPortal reports whether the caller authenticated with a gateway-native portal token.
func IsPortal(ctx context.Context) bool {
	if id, ok := ctx.Value(identityKey{}).(Identity); ok {
		return id.Portal
	}
	return false
}

// AdminScope returns the district filter for an admin caller. super=true means no row filter
// (SUPER_ADMIN). ok=false means the caller is not an admin, or is a DISTRICT_ADMIN without a
// district claim — strict scoping never falls back to state for a district-scoped resource.
func AdminScope(ctx context.Context) (district string, super bool, ok bool) {
	switch Role(ctx) {
	case RoleSuperAdmin, RoleSuperSubAdmin:
		return "", true, true
	case RoleSuperZonalAdmin:
		// A zonal admin acts district by district: the acting district arrives from the verified
		// X-Acting-District header (see Middleware), so every district-scoped handler keeps its
		// single-district shape without widening.
		d := DistrictCode(ctx)
		return d, false, d != ""
	case RoleDistrictAdmin, RoleDistrictSubAdmin:
		d := DistrictCode(ctx)
		return d, false, d != ""
	default:
		return "", false, false
	}
}

// AllowedDistricts returns the district set a caller may act for. unrestricted=true means every
// district (super family). ok=false means the caller is not an admin or has no resolvable scope.
// The returned slice is never the Identity's backing slice.
func AllowedDistricts(ctx context.Context) (districts []string, unrestricted bool, ok bool) {
	switch Role(ctx) {
	case RoleSuperAdmin, RoleSuperSubAdmin:
		return nil, true, true
	case RoleSuperZonalAdmin:
		id, found := ctx.Value(identityKey{}).(Identity)
		if !found || len(id.ScopeDistricts) == 0 {
			return nil, false, false
		}
		return append([]string(nil), id.ScopeDistricts...), false, true
	case RoleDistrictAdmin, RoleDistrictSubAdmin:
		d := DistrictCode(ctx)
		if d == "" {
			return nil, false, false
		}
		return []string{d}, false, true
	default:
		return nil, false, false
	}
}

// InDistrictScope reports whether a district is inside the caller's allowed set. A non-admin (or a
// caller with no scope) is never in scope; unrestricted admins always are.
func InDistrictScope(ctx context.Context, districtCode string) bool {
	districts, unrestricted, ok := AllowedDistricts(ctx)
	if !ok {
		return false
	}
	if unrestricted {
		return true
	}
	for _, d := range districts {
		if d == districtCode && d != "" {
			return true
		}
	}
	return false
}

// IsAdmin reports whether the caller is a state or super admin (any super variant included).
func IsAdmin(ctx context.Context) bool {
	switch Role(ctx) {
	case RoleStateAdmin, RoleSuperAdmin, RoleSuperSubAdmin, RoleSuperZonalAdmin:
		return true
	default:
		return false
	}
}

// CanActForSeller reports whether the caller may act on the given seller's data: the seller
// themself, a super admin, or a district/state admin whose scope matches. A zonal admin needs the
// seller's district — use CanActForSellerDistrict.
func CanActForSeller(ctx context.Context, sellerID, stateCode string) bool {
	switch Role(ctx) {
	case RoleSuperAdmin, RoleSuperSubAdmin:
		return true
	case RoleSuperZonalAdmin:
		return false
	case RoleDistrictAdmin, RoleDistrictSubAdmin:
		return StateCode(ctx) != "" && StateCode(ctx) == stateCode
	case RoleSeller:
		return SellerID(ctx) != "" && SellerID(ctx) == sellerID
	default:
		return false
	}
}

// CanActForDistrict reports whether the caller may act on a row scoped to a district. Super admins
// may act anywhere; a zonal admin only inside their district set; a district admin must match its
// district; a legacy state-scoped admin (no district claim) falls back to the parent state.
func CanActForDistrict(ctx context.Context, districtCode, stateCode string) bool {
	switch Role(ctx) {
	case RoleSuperAdmin, RoleSuperSubAdmin:
		return true
	case RoleSuperZonalAdmin:
		return InDistrictScope(ctx, districtCode)
	case RoleDistrictAdmin, RoleDistrictSubAdmin:
		if d := DistrictCode(ctx); d != "" {
			return districtCode != "" && d == districtCode
		}
		return StateCode(ctx) != "" && StateCode(ctx) == stateCode
	default:
		return false
	}
}

// CanActForState reports whether the caller may act on a resource that only carries a parent-state
// scope (e.g. support tickets). Super admins may act anywhere; a district admin must match the
// state claim. A zonal admin has no state claim, so state-only rows stay super-only for them.
func CanActForState(ctx context.Context, stateCode string) bool {
	switch Role(ctx) {
	case RoleSuperAdmin, RoleSuperSubAdmin:
		return true
	case RoleSuperZonalAdmin:
		return false
	case RoleStateAdmin:
		return stateCode != "" && StateCode(ctx) == stateCode
	default:
		return false
	}
}

// Vertical constants (store/product `app` values and enquiry categories).
const (
	VerticalMart   = "MART"
	VerticalFood   = "FOOD"
	VerticalPharma = "PHARMA"
)

// CanAccessVertical reports whether the caller may act on the given vertical. Every caller except a
// scoped DISTRICT_ADMIN is unrestricted; an unscoped district admin (legacy token / no roster row)
// keeps full access. An unknown vertical is not narrowed (callers still enforce their own scope).
func CanAccessVertical(ctx context.Context, vertical string) bool {
	id, ok := ctx.Value(identityKey{}).(Identity)
	if !ok || id.Role != RoleDistrictAdmin || !id.VerticalSet {
		return true
	}
	switch strings.ToUpper(strings.TrimSpace(vertical)) {
	case VerticalMart:
		return id.MartAccess
	case VerticalFood:
		return id.FoodAccess
	case VerticalPharma:
		return id.PharmaAccess
	default:
		return true
	}
}

// AllowedVerticals returns the verticals a scoped DISTRICT_ADMIN may act on. nil means unrestricted
// (every other caller and a legacy district login) — callers treat nil as "no filter".
func AllowedVerticals(ctx context.Context) []string {
	id, ok := ctx.Value(identityKey{}).(Identity)
	if !ok || id.Role != RoleDistrictAdmin || !id.VerticalSet {
		return nil
	}
	out := make([]string, 0, 3)
	if id.MartAccess {
		out = append(out, VerticalMart)
	}
	if id.FoodAccess {
		out = append(out, VerticalFood)
	}
	if id.PharmaAccess {
		out = append(out, VerticalPharma)
	}
	return out
}

// AllowsVertical reports whether any one of a row's verticals (a seller can own shops in several
// apps) is within the caller's scope. An empty list is treated as unrestricted.
func AllowsVertical(ctx context.Context, verticals ...string) bool {
	if len(verticals) == 0 {
		return true
	}
	for _, v := range verticals {
		if CanAccessVertical(ctx, v) {
			return true
		}
	}
	return false
}

// CanActForSellerDistrict is the district-precise predicate used by the sellers context. A district
// admin with a district claim may only act on sellers in that district; a legacy state-scoped admin
// (district claim empty) falls back to the state match. A zonal admin is limited to their district
// set. Super admins (including the delegated super variants) may act anywhere.
func CanActForSellerDistrict(ctx context.Context, sellerID, districtCode, stateCode string) bool {
	switch Role(ctx) {
	case RoleSuperAdmin, RoleSuperSubAdmin:
		return true
	case RoleSuperZonalAdmin:
		return InDistrictScope(ctx, districtCode)
	case RoleDistrictAdmin, RoleDistrictSubAdmin:
		// A district claim is authoritative when the seller has a district; legacy sellers without
		// one still fall back to the parent-state match (migration 0047 backfill is best-effort).
		if d := DistrictCode(ctx); d != "" && districtCode != "" {
			return d == districtCode
		}
		return StateCode(ctx) != "" && StateCode(ctx) == stateCode
	case RoleSeller:
		return SellerID(ctx) != "" && SellerID(ctx) == sellerID
	default:
		return false
	}
}

// OTPSigned reports whether the caller's identity carries a server-verified phone that matches the
// given contact phone. The OTP is the "digital signature" on a seller application: trusting a
// client-asserted `otpVerified` flag without binding it to a verified phone would let any caller
// sign an application for an arbitrary contact phone.
func OTPSigned(ctx context.Context, contactPhone string) bool {
	id, ok := ctx.Value(identityKey{}).(Identity)
	if !ok {
		return false
	}
	if id.Phone == "" {
		return false
	}
	return samePhone(id.Phone, contactPhone)
}

// samePhone compares two phone strings by their trailing 10 digits (robust to +91, spaces, dashes).
func samePhone(a, b string) bool {
	da, db := phoneDigits(a), phoneDigits(b)
	if len(da) < 10 || len(db) < 10 {
		return false
	}
	return da[len(da)-10:] == db[len(db)-10:]
}

// phoneDigits keeps only the digits of a phone string.
func phoneDigits(v string) string {
	var b strings.Builder
	for _, r := range v {
		if r >= '0' && r <= '9' {
			b.WriteRune(r)
		}
	}
	return b.String()
}

var errNoToken = errors.New("no token")

// jwtClaims is the subset of a verified JWT we read.
type jwtClaims struct {
	Sub          string `json:"sub"`
	Exp          int64  `json:"exp"`
	Iss          string `json:"iss"`
	Aud          string `json:"aud"`
	Jti          string `json:"jti"`
	Phone        string `json:"phone"`
	Email        string `json:"email"`
	AppRole      string `json:"app_role"`
	SellerID     string `json:"seller_id"`
	StateCode    string `json:"state_code"`
	DistrictCode string `json:"district_code"`
	SubRole      string `json:"sub_role"`
	AppMetadata  struct {
		AppRole      string `json:"app_role"`
		Role         string `json:"role"`
		SellerID     string `json:"seller_id"`
		StateCode    string `json:"state_code"`
		DistrictCode string `json:"district_code"`
	} `json:"app_metadata"`
	// MustChange confines a first-login portal session to the password-change routes.
	MustChange bool `json:"must_change"`
	// Vertical scope (0130): present only on a DISTRICT_ADMIN portal token minted after the flags
	// shipped. Absent → unrestricted (legacy token).
	VerticalScoped bool `json:"vertical_scoped"`
	MartAccess     bool `json:"mart_access"`
	FoodAccess     bool `json:"food_access"`
	PharmaAccess   bool `json:"pharma_access"`
	// Hierarchy grant (0179): minted only on portal tokens. A legacy token (claims absent) falls
	// back to the role baseline in grantFallback() so a live session is never locked out.
	Capabilities    []string         `json:"caps"`
	ScopeDistricts  []string         `json:"scope_districts"`
	ParentUserID    string           `json:"parent_user_id"`
	DelegationFlags *DelegationFlags `json:"delegation_flags"`
	GrantVersion    int              `json:"grant_version"`
	GrantExpiresAt  int64            `json:"grant_expires_at"`
	// Portal marks a gateway-native portal token (never serialized from the wire).
	Portal bool `json:"-"`
}

// grantExpired reports whether a minted grant has lapsed at time now.
func (c jwtClaims) grantExpired(now int64) bool {
	return c.GrantExpiresAt > 0 && now >= c.GrantExpiresAt
}

// effectiveCaps resolves the token's capability set: the minted list when present, otherwise the
// role baseline (pre-0179 token). Owner-only capabilities never survive a grant even if a stale
// token still lists them.
func (c jwtClaims) effectiveCaps(now int64) []string {
	expired := c.grantExpired(now)
	granted := c.Capabilities
	if len(granted) == 0 && !expired {
		// Legacy token: mint the baseline into the identity so RequireCapability works unchanged.
		return RoleBaseline(c.appRole())
	}
	return EffectiveCapabilities(c.appRole(), granted, expired)
}

func (c jwtClaims) appRole() string {
	if c.AppRole != "" {
		return canonicalRole(c.AppRole)
	}
	if c.AppMetadata.AppRole != "" {
		return canonicalRole(c.AppMetadata.AppRole)
	}
	role := canonicalRole(c.AppMetadata.Role)
	switch role {
	case RoleSeller, RoleDistrictAdmin, RoleSuperAdmin:
		return role
	}
	return ""
}

func (c jwtClaims) sellerID() string {
	if c.SellerID != "" {
		return c.SellerID
	}
	return c.AppMetadata.SellerID
}

func (c jwtClaims) stateCode() string {
	if c.StateCode != "" {
		return strings.ToUpper(c.StateCode)
	}
	return strings.ToUpper(c.AppMetadata.StateCode)
}

func (c jwtClaims) districtCode() string {
	if c.DistrictCode != "" {
		return geo.Normalise(c.DistrictCode)
	}
	return geo.Normalise(c.AppMetadata.DistrictCode)
}

// subRole canonicalises the seller sub-user role; anything other than STAFF/VIEWER becomes "".
func (c jwtClaims) subRole() string {
	switch strings.ToUpper(strings.TrimSpace(c.SubRole)) {
	case "STAFF":
		return "STAFF"
	case "VIEWER":
		return "VIEWER"
	default:
		return ""
	}
}

// verifyToken accepts a Firebase ID token when configured, then falls back to the legacy
// Supabase/GoTrue HS256 verifier so the partner portal keeps working during the migration.
// A token must still pass one full signature+claim check; the fallback is not a bypass.
func verifyToken(r *http.Request, cfg Config) (jwtClaims, error) {
	if cfg.Firebase != nil {
		claims, err := cfg.Firebase.Verify(r.Context(), tokenFromRequest(r))
		if err == nil {
			return claims, nil
		}
		if len(cfg.JWTSecret) == 0 && cfg.Portal == nil {
			return jwtClaims{}, err
		}
	}
	if cfg.Portal != nil {
		claims, err := cfg.Portal.Verify(r.Context(), tokenFromRequest(r))
		if err == nil {
			return claims, nil
		}
		if len(cfg.JWTSecret) == 0 {
			return jwtClaims{}, err
		}
	}
	return claimsFromRequest(r, cfg.JWTSecret)
}

// tokenFromRequest returns the raw bearer token (empty when absent); Firebase verification
// reports the malformed/missing-token error itself.
func tokenFromRequest(r *http.Request) string {
	header := r.Header.Get("Authorization")
	if !strings.HasPrefix(header, "Bearer ") {
		return ""
	}
	return strings.TrimSpace(strings.TrimPrefix(header, "Bearer "))
}

func bearerToken(r *http.Request) (string, error) {
	header := r.Header.Get("Authorization")
	if !strings.HasPrefix(header, "Bearer ") {
		return "", errNoToken
	}
	token := strings.TrimSpace(strings.TrimPrefix(header, "Bearer "))
	if token == "" {
		return "", errNoToken
	}
	return token, nil
}

func claimsFromRequest(r *http.Request, secret []byte) (jwtClaims, error) {
	if len(secret) == 0 {
		return jwtClaims{}, errors.New("auth secret not configured")
	}
	token, err := bearerToken(r)
	if err != nil {
		return jwtClaims{}, err
	}
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return jwtClaims{}, errors.New("malformed token")
	}
	signingInput := parts[0] + "." + parts[1]
	sig, err := base64.RawURLEncoding.DecodeString(parts[2])
	if err != nil {
		return jwtClaims{}, errors.New("bad signature encoding")
	}
	mac := hmac.New(sha256.New, secret)
	mac.Write([]byte(signingInput))
	if !hmac.Equal(sig, mac.Sum(nil)) {
		return jwtClaims{}, errors.New("signature mismatch")
	}
	payload, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return jwtClaims{}, errors.New("bad payload encoding")
	}
	var claims jwtClaims
	if err := json.Unmarshal(payload, &claims); err != nil {
		return jwtClaims{}, errors.New("bad claims")
	}
	if claims.Exp != 0 && time.Unix(claims.Exp, 0).Before(time.Now()) {
		return jwtClaims{}, errors.New("token expired")
	}
	if claims.Sub == "" {
		return jwtClaims{}, errors.New("no subject")
	}
	return claims, nil
}

// Phone returns the verified `phone_number` claim (E.164), or "" for anonymous/legacy/dev callers.
func Phone(ctx context.Context) string {
	if id, ok := ctx.Value(identityKey{}).(Identity); ok {
		return id.Phone
	}
	return ""
}

// IdentityFromContext returns the verified identity (the same value Role/UserID read) and whether
// one is present. Contexts without a verified identity yield the zero Identity.
func IdentityFromContext(ctx context.Context) (Identity, bool) {
	id, ok := ctx.Value(identityKey{}).(Identity)
	return id, ok
}

// WithIdentity returns a context carrying an explicit identity. It is used by in-process tests and
// internal tooling; HTTP callers always go through Middleware and a verified bearer token.
func WithIdentity(ctx context.Context, id Identity) context.Context {
	ctx = context.WithValue(ctx, identityKey{}, id)
	if id.UserID != "" {
		ctx = context.WithValue(ctx, ctxKey{}, id.UserID)
	}
	return ctx
}
```


---

## Handler — sellers/handler.go (routes, request structs, create/update/review)

`server/gateway/internal/sellers/handler.go`  (2562 lines)


```go
package sellers

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/faazio/server/gateway/internal/contracts"
	"github.com/faazio/server/gateway/internal/platform/auth"
	"github.com/faazio/server/gateway/internal/platform/cache"
	"github.com/faazio/server/gateway/internal/platform/geo"
	"github.com/faazio/server/gateway/internal/platform/httpx"
	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

// Handler serves the seller directory + onboarding. Reads and writes are role-gated; every mutation
// writes an admins.audit_logs row via contracts.AuditWriter. Seller records carry PII, so they are
// never cached (caching-cloudflare-valkey.md §8).
type Handler struct {
	repo  *Repo
	cache *cache.Cache
	audit contracts.AuditWriter
	// logins auto-provisions the seller's portal credential on approval; nil disables it.
	logins contracts.SellerLoginProvisioner
	// subUsers mints/deactivates a staff sub-user credential when an invite is accepted/revoked.
	// nil leaves invites roster-only (unit/test wiring) and refuses accept with 503.
	subUsers contracts.SubUserProvisioner
	// compliance is the government/provider validation adapter. Defaults to format checks; the
	// router may install a real provider with WithCompliance.
	compliance ComplianceValidator
	// photos claims the DRAFT media assets a shop photo was uploaded as (POST /media/avif). nil
	// leaves claiming disabled (unit/test wiring) — a real deployment always wires it, otherwise an
	// application could not attach shop pictures.
	photos contracts.PhotoClaimer
	// photoURL turns a stored object key into a browser-usable URL for a public shop photo. nil (test
	// wiring) leaves the keys only; the portal then renders a placeholder instead of a broken image.
	photoURL func(key string) string
	// notifier tells the applicant when their onboarding status changes (approve/reject/suspend).
	// nil disables it (unit/test wiring); a notification failure never fails the status change.
	notifier contracts.Notifier
	// admins resolves the Super Admin audience for a shop awaiting review (a second "Sell with us"
	// shop on an existing account). nil disables the nudge; the shop itself is already committed.
	admins AdminAudience
}

// AdminAudience lists the user ids that review seller onboarding.
type AdminAudience interface {
	ActiveSuperAdminIDs(ctx context.Context) ([]string, error)
}

// NewHandler builds the sellers handler.
func NewHandler(repo *Repo, c *cache.Cache, audit contracts.AuditWriter, logins contracts.SellerLoginProvisioner) *Handler {
	return &Handler{repo: repo, cache: c, audit: audit, logins: logins, compliance: FormatComplianceValidator{}}
}

// WithCompliance swaps the compliance validation adapter (nil keeps the format-only default).
func (h *Handler) WithCompliance(v ComplianceValidator) *Handler {
	if v != nil {
		h.compliance = v
	}
	return h
}

// WithSubUsers wires the portal sub-user credential provisioner (accept/revoke lifecycle).
func (h *Handler) WithSubUsers(p contracts.SubUserProvisioner) *Handler {
	h.subUsers = p
	return h
}

// WithPhotos wires the media photo-claim adapter (POST /media/avif drafts → ACTIVE, owned by the
// seller). Without it onboarding cannot attach a shop-front picture.
func (h *Handler) WithPhotos(p contracts.PhotoClaimer) *Handler {
	h.photos = p
	return h
}

// WithPhotoURLs wires the public-URL builder for shop-front photos (r2.Signer.PublicURL). Without it
// reads carry the object key but no `url`, so the portal cannot preview a gallery.
func (h *Handler) WithPhotoURLs(fn func(key string) string) *Handler {
	h.photoURL = fn
	return h
}

// WithNotifier wires the notification outbox so a seller is told in-app when their onboarding status
// changes (approved / rejected / suspended). nil leaves the status change silent (test wiring).
func (h *Handler) WithNotifier(n contracts.Notifier) *Handler {
	h.notifier = n
	return h
}

// WithAdminAudience wires the Super Admin lookup a newly submitted shop is announced to.
func (h *Handler) WithAdminAudience(a AdminAudience) *Handler {
	h.admins = a
	return h
}

// withPhotoURLs fills ShopPhoto.URL on one seller's gallery. Called on every read that can return an
// INQUIRY row, because the photos are stored as keys (the CDN origin is deployment config, not data).
func (h *Handler) withPhotoURLs(s Seller) Seller {
	if h.photoURL == nil || len(s.ShopPhotos) == 0 {
		return s
	}
	out := make([]ShopPhoto, len(s.ShopPhotos))
	copy(out, s.ShopPhotos)
	for i := range out {
		if out[i].URL == "" {
			out[i].URL = h.photoURL(out[i].Key)
		}
	}
	s.ShopPhotos = out
	return s
}

// withVendorPhotoURLs fills the browser-usable CDN URLs for one vendor's shop-front gallery. The
// keys are what is stored; the URL is deployment config resolved on read.
func (h *Handler) withVendorPhotoURLs(v Vendor) Vendor {
	if h.photoURL == nil || len(v.PhotoKeys) == 0 {
		return v
	}
	urls := make([]string, 0, len(v.PhotoKeys))
	for _, key := range v.PhotoKeys {
		if key == "" {
			continue
		}
		if u := h.photoURL(key); u != "" {
			urls = append(urls, u)
		}
	}
	if len(urls) > 0 {
		v.PhotoURLs = urls
	}
	return v
}

// withPhotoURLsList applies withPhotoURLs across a queue/list read.
func (h *Handler) withPhotoURLsList(items []Seller) []Seller {
	if h.photoURL == nil {
		return items
	}
	for i := range items {
		items[i] = h.withPhotoURLs(items[i])
	}
	return items
}

// Register mounts the sellers routes.
func (h *Handler) Register(r chi.Router) {
	// Onboarding: any authenticated applicant can create a PENDING_REVIEW seller.
	r.With(auth.Require).Post("/sellers", h.create)
	// The applicant's own status. auth.Require (not RequireRole) is intentional: a shopper is
	// authenticated via Firebase but has no SELLER role until an admin activates the account.
	r.With(auth.Require).Get("/sellers/me", h.me)
	// Applicant-side document requests: what Faazio has asked them to (re)upload, and the fulfilment
	// once they pick a file. auth.Require for the same reason as /sellers/me (no SELLER role yet).
	r.With(auth.Require).Get("/sellers/me/document-requests", h.myDocumentRequests)
	r.With(auth.Require).Post("/sellers/me/document-requests/{requestId}/fulfill", h.fulfillDocumentRequest)
	// Server-owned contract tiers/rate cards. Read by the applicant before accepting the agreement;
	// never hardcoded on the client.
	r.With(auth.Require).Get("/sellers/contract-tiers", h.listContractTiers)

	// Seller-scoped reads/writes + admin moderation. Admin-only actions re-check the role and the
	// state scope inside the handler so a seller can never moderate their own application.
	r.Group(func(g chi.Router) {
		g.Use(auth.RequireRole(auth.RoleSeller, auth.RoleStateAdmin, auth.RoleSuperAdmin))
		g.Get("/sellers", h.list)
		g.Get("/sellers/{id}", h.get)
		g.Get("/sellers/{id}/detail", h.get)
		g.Get("/sellers/{id}/kyc", h.listKYC)
		g.Post("/sellers/{id}/kyc", h.addKYC)
		// Replace (not append) the current document of one type: the admin re-uploads over a bad or
		// expired document. The replacement clears verification so it is re-checked.
		g.Put("/sellers/{id}/kyc/{docType}", h.replaceKYC)
		// Ask the applicant to (re)upload a KYC document themselves. The applicant fulfils it from the
		// customer-app Sell with us screen (POST /sellers/me/document-requests/{id}/fulfill).
		g.Post("/sellers/{id}/document-requests", h.requestDocument)
		// Payout account + business profile are owner-only for a seller sub-user (admins unaffected).
		g.With(auth.RequireSellerOwner).Get("/sellers/{id}/bank-account", h.getBank)
		g.With(auth.RequireSellerOwner).Put("/sellers/{id}/bank-account", h.putBank)
		g.Patch("/sellers/{id}/status", h.setStatus)
		// Seller-initiated platform-fee change (the fee itself is immutable once set at registration).
		g.Post("/sellers/{id}/platform-fee-request", h.requestPlatformFeeChange)
		g.Get("/sellers/{id}/platform-fee-requests", h.listSellerFeeChangeRequests)
		// Admin review actions (DISTRICT_ADMIN in-district, SUPER_ADMIN anywhere; sellers are rejected).
		g.Patch("/sellers/{id}/platform-fee", h.updatePlatformFee)
		g.Post("/sellers/{id}/verify-kyc", h.verifyKYC)
		g.Post("/sellers/{id}/verify-doc/{docType}", h.verifyDoc)
		g.Post("/sellers/{id}/reject", h.reject)
		// Super Admin "Drain & Purge" deletion (0193): what the purge would remove and which live
		// orders still block it, the two-phase delete itself, and the undo before the drain finishes.
		g.Get("/sellers/{id}/deletion-preview", h.deletionPreview)
		g.Delete("/sellers/{id}", h.deleteSeller)
		g.Post("/sellers/{id}/cancel-deletion", h.cancelDeletion)
		// Seller resubmission of a rejected application (history preserved until approval).
		g.Post("/sellers/{id}/edit", h.edit)
		// Seller self-service business-profile edit (KYC-bearing fields re-enter admin review).
		// This is the generic PATCH the portal has always called; POST /sellers/{id}/edit stays the
		// REJECTED-application resubmission path.
		g.With(auth.RequireSellerOwner).Patch("/sellers/{id}", h.editProfile)
		// Per-shop review (0192): a shop added by an already-approved seller waits as PENDING_REVIEW.
		// Super Admin fixes its Mart category binding and/or approves it on its own, leaving the
		// account's already-live shops untouched.
		g.Patch("/sellers/{id}/stores/{storeId}", h.updateStoreApplication)
	})

	// Seller self-service settings: alert preferences + staff sub-users. Scope comes from the JWT
	// seller_id, never a request body. These are owner-only: a sub-user (STAFF/VIEWER) may work the
	// console but cannot manage the roster, account preferences or the sign-in identity.
	r.Group(func(g chi.Router) {
		g.Use(auth.RequireRole(auth.RoleSeller))
		g.Use(auth.RequireSellerOwner)
		g.Get("/seller/notifications/preferences", h.getNotificationPreferences)
		g.Put("/seller/notifications/preferences", h.putNotificationPreferences)
		// Payout cadence the seller chooses (WEEKLY | MONTHLY, 0150). Superadmins read it on the
		// seller ledger and it never appears on the district admin console.
		g.Get("/seller/payout-cycle", h.getPayoutCycle)
		g.Put("/seller/payout-cycle", h.putPayoutCycle)
		g.Get("/seller/sub-users", h.listSubUsers)
		g.Post("/seller/sub-users", h.inviteSubUser)
		g.Post("/seller/sub-users/{id}/resend", h.resendSubUserInvite)
		g.Delete("/seller/sub-users/{id}", h.revokeSubUser)
	})

	// Accept an invite: public (the invitee has no session yet). The one-time token in the body is
	// the capability; the invitee sets their password here and the credential is minted.
	r.Post("/seller/sub-users/accept", h.acceptSubUserInvite)

	// In-progress "Sell with us" drafts (0163): the app autosaves on typing; the superadmin console
	// lists who started and stopped. Authenticated caller saves their own; admins list all.
	r.With(auth.Require).Put("/seller-drafts/me", h.saveDraft)
	r.With(auth.Require).Delete("/seller-drafts/me", h.clearDraft)
	r.Group(func(g chi.Router) {
		g.Use(auth.RequireRole(auth.RoleSuperAdmin))
		g.Get("/seller-drafts", h.listDrafts)
		// Dismiss a dead lead: the applicant never signed back in, so only an admin can clear the row.
		g.Delete("/seller-drafts/{userId}", h.dismissDraft)
	})

	// Public "Sell with us" enquiry. Public by design (the page is open to visitors). It creates a
	// sellers.sellers row with status INQUIRY (source 'web') — the SAME row the merchant later
	// completes in the app, which promotes it to PENDING_REVIEW instead of duplicating them (0129).
	r.Post("/seller-inquiries", h.createInquiry)
	// The same form reads the active district master to resolve its pin's district to canonical
	// state/district codes before submitting. Public, no DB round-trip (the geo mirror answers).
	r.Get("/seller-inquiries/districts", h.inquiryDistricts)

	// Admin follow-up queue for those enquiries. District admins see their district, super admins see
	// every district; a seller is refused outright.
	r.Group(func(g chi.Router) {
		g.Use(auth.RequireRole(auth.RoleDistrictAdmin, auth.RoleSuperAdmin))
		g.Get("/seller-inquiries", h.listInquiries)
		g.Patch("/seller-inquiries/{id}", h.updateInquiry)
		// Claim / release the call-back (owner is always the caller).
		g.Post("/seller-inquiries/{id}/assign", h.claimInquiry)
	})

	// Platform-fee change review queue: district admin sees their district, super admin sees all.
	r.Group(func(g chi.Router) {
		g.Use(auth.RequireRole(auth.RoleDistrictAdmin, auth.RoleSuperAdmin))
		g.Get("/seller/fee-change-requests", h.listFeeChangeRequests)
		g.Patch("/seller/fee-change-requests/{id}/approve", h.approveFeeChangeRequest)
		g.Patch("/seller/fee-change-requests/{id}/reject", h.rejectFeeChangeRequest)
		// Operator activity feed: new applications, uploaded KYC documents and fulfilled document
		// requests, scoped like the rest of the console. Read straight from the seller tables, not
		// the customer push outbox (which has no admin recipient).
		g.Get("/admin/seller-activity", h.sellerActivity)
	})
}

// sellerActivity returns the admin console's seller-onboarding event feed (registrations, document
// uploads, requested-document fulfilments), scoped to the caller's district (or state fallback) and
// unscoped for a super admin.
func (h *Handler) sellerActivity(w http.ResponseWriter, r *http.Request) {
	district, state := "", ""
	if auth.Role(r.Context()) != auth.RoleSuperAdmin {
		if d := auth.DistrictCode(r.Context()); d != "" {
			district = d
		} else {
			state = auth.StateCode(r.Context())
		}
	}
	items, err := h.repo.SellerActivity(r.Context(), district, state, 100)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "seller_activity_unavailable", "seller activity unavailable")
		return
	}
	httpx.JSON(w, http.StatusOK, items)
}

func (h *Handler) list(w http.ResponseWriter, r *http.Request) {
	f := ListFilter{
		SellerID:     strings.TrimSpace(r.URL.Query().Get("sellerId")),
		StateCode:    strings.ToUpper(strings.TrimSpace(r.URL.Query().Get("state"))),
		DistrictCode: geo.Normalise(r.URL.Query().Get("district")),
		Status:       strings.ToUpper(strings.TrimSpace(r.URL.Query().Get("status"))),
	}
	// Role scoping: a seller sees only themself; a district admin only their district (falling back
	// to the parent state for legacy admins without a district claim).
	switch auth.Role(r.Context()) {
	case auth.RoleSeller:
		f.SellerID = auth.SellerID(r.Context())
		if f.SellerID == "" {
			httpx.Fail(w, http.StatusForbidden, "forbidden", "no seller scope on this account")
			return
		}
		f.StateCode = ""
		f.DistrictCode = ""
	case auth.RoleDistrictAdmin:
		if d := auth.DistrictCode(r.Context()); d != "" {
			f.DistrictCode = d
			f.StateCode = ""
		} else {
			f.StateCode = auth.StateCode(r.Context())
		}
	}
	items, err := h.repo.List(r.Context(), f)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "sellers_unavailable", "sellers unavailable")
		return
	}
	if allowed := auth.AllowedVerticals(r.Context()); allowed != nil {
		filtered := items[:0]
		for _, it := range items {
			if sellerInVerticalScope(r.Context(), it) {
				filtered = append(filtered, it)
			}
		}
		items = filtered
	}
	httpx.JSON(w, http.StatusOK, h.withPhotoURLsList(items))
}

// listContractTiers returns the active server-owned rate cards.
func (h *Handler) listContractTiers(w http.ResponseWriter, r *http.Request) {
	tiers, err := h.repo.ContractTiers(r.Context())
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "sellers_unavailable", "sellers unavailable")
		return
	}
	httpx.JSON(w, http.StatusOK, tiers)
}

func (h *Handler) get(w http.ResponseWriter, r *http.Request) {
	d, ok, err := h.repo.DetailByID(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "sellers_unavailable", "sellers unavailable")
		return
	}
	if !ok || !auth.CanActForSellerDistrict(r.Context(), d.SellerID, d.DistrictCode, d.StateCode) {
		httpx.Fail(w, http.StatusNotFound, "not_found", "seller not found")
		return
	}
	d.Seller = h.withPhotoURLs(d.Seller)
	for i := range d.Vendors {
		d.Vendors[i] = h.withVendorPhotoURLs(d.Vendors[i])
	}
	httpx.JSON(w, http.StatusOK, d)
}

// me returns the authenticated shopper's latest seller application, or 404 when none exists.
func (h *Handler) me(w http.ResponseWriter, r *http.Request) {
	s, ok, err := h.repo.GetByUserID(r.Context(), auth.UserID(r.Context()))
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "sellers_unavailable", "sellers unavailable")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "no seller application")
		return
	}
	httpx.JSON(w, http.StatusOK, h.withPhotoURLs(s))
}

// vendorApplication is one VENDOR (shop) created with the account. The account itself is
// brand-agnostic (0068); app brand, platform fee, taxonomy category and FSSAI live here.
type vendorApplication struct {
	Name       string `json:"name"`
	App        string `json:"app"`
	CategoryID string `json:"categoryId"`
	// SubCategoryID is the finer taxonomy row picked in the app under CategoryID; optional, but when
	// present it must be an active child of CategoryID in the same app pool.
	SubCategoryID  string `json:"subCategoryId"`
	PlatformFeePct int    `json:"platformFeePct"`
	FSSAINumber    string `json:"fssaiNumber"`
	FSSAIFileKey   string `json:"fssaiFileKey"`
	FSSAIAssetID   string `json:"fssaiAssetId"`
	// PHARMA shops carry a drug-selling licence (number + certificate), optional like FSSAI.
	DrugLicenseNumber  string `json:"drugLicenseNumber"`
	DrugLicenseFileKey string `json:"drugLicenseFileKey"`
	DrugLicenseAssetID string `json:"drugLicenseAssetId"`
	// Per-shop payout override; falls back to the account bank when omitted. The full account number
	// is accepted transiently and masked before it is stored.
	BankName          string   `json:"bankName"`
	BankAccountNumber string   `json:"bankAccountNumber"`
	BankIFSC          string   `json:"bankIfsc"`
	BankBeneficiary   string   `json:"bankBeneficiary"`
	Address           string   `json:"address"`
	Phone             string   `json:"phone"`
	Hours             string   `json:"hours"`
	// OpenTime / CloseTime are the shop's IST selling window (migration 0155), collected at
	// registration. Omitted clocks fall back to the 09:00–21:00 defaults.
	OpenTime  string `json:"openTime"`
	CloseTime string `json:"closeTime"`
	Latitude          *float64 `json:"latitude"`
	Longitude         *float64 `json:"longitude"`
	// ShopPhotoIDs are the media ids returned by POST /media/avif. At least one is required: a shop
	// with no picture is not reviewable.
	ShopPhotoIDs []string `json:"shopPhotoIds"`
}

type createSellerRequest struct {
	OwnerName       string              `json:"ownerName"`
	GSTIN           string              `json:"gstin"`
	PAN             string              `json:"pan"`
	BusinessAddress string              `json:"businessAddress"`
	ContactPhone    string              `json:"contactPhone"`
	ContactEmail    string              `json:"contactEmail"`
	StateCode       string              `json:"stateCode"`
	DistrictCode    string              `json:"districtCode"`
	Latitude        *float64            `json:"latitude"`
	Longitude       *float64            `json:"longitude"`
	Vendors         []vendorApplication `json:"vendors"`
	// Bank details. The full account number is accepted transiently for Razorpay Route and is
	// masked before it ever reaches Postgres.
	BankName          string `json:"bankName"`
	BankAccountNumber string `json:"bankAccountNumber"`
	BankIFSC          string `json:"bankIfsc"`
	BankBeneficiary   string `json:"bankBeneficiary"`
	// KYC uploads (private R2). Passbook is mandatory for the account.
	PassbookFileKey string `json:"passbookFileKey"`
	PassbookAssetID string `json:"passbookAssetId"`
	// OTPVerified is the digital-signature gate. The mobile client only sets it after a successful
	// Firebase OTP round-trip on the authenticated phone.
	OTPVerified bool `json:"otpVerified"`
	// Contract clickwrap. All three acceptances are mandatory: the server rejects a submission when
	// any is missing so a merchant can never be activated without an auditable agreement.
	TermsAccepted            bool `json:"termsAccepted"`
	PartnerAgreementAccepted bool `json:"partnerAgreementAccepted"`
	IPLicenseGranted         bool `json:"ipLicenseGranted"`
	// ContractTier selects a server-owned rate card; the commission/settlement are resolved from
	// sellers.contract_tiers, never trusted from the client.
	ContractTier string `json:"contractTier"`
}

func (h *Handler) create(w http.ResponseWriter, r *http.Request) {
	var req createSellerRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	// An account that already exists and is ACTIVE or PENDING_REVIEW is not filing a new account: it is
	// adding a shop for another Mart category (0192). Its KYC and bank were reviewed with the account,
	// so the account-level re-submission fields below are not required again — only the shop is written.
	accountID := auth.UserID(r.Context())
	existing, hasAccount, acctErr := h.repo.GetByUserID(r.Context(), accountID)
	if acctErr != nil {
		httpx.Fail(w, http.StatusInternalServerError, "sellers_unavailable", "sellers unavailable")
		return
	}
	addShopOnly := hasAccount && (existing.Status == "ACTIVE" || existing.Status == "PENDING_REVIEW")
	req.StateCode = strings.ToUpper(strings.TrimSpace(req.StateCode))
	req.DistrictCode = geo.Normalise(req.DistrictCode)
	req.GSTIN = strings.ToUpper(strings.TrimSpace(req.GSTIN))
	req.PAN = strings.ToUpper(strings.TrimSpace(req.PAN))
	req.ContactEmail = strings.TrimSpace(req.ContactEmail)

	if strings.TrimSpace(req.OwnerName) == "" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "owner name is required")
		return
	}
	if len(req.StateCode) != 2 {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "state is invalid")
		return
	}
	// The gateway is the write authority for sellers.sellers.state_code: reject a code that is not
	// an active ISO 3166-2:IN state/UT rather than persisting an out-of-master value (e.g. "ZZ").
	stateOK, serr := h.repo.ValidStateCode(r.Context(), req.StateCode)
	if serr != nil {
		httpx.Fail(w, http.StatusInternalServerError, "sellers_unavailable", "sellers unavailable")
		return
	}
	if !stateOK {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "state is invalid")
		return
	}
	// One account, one vendor (0149): the application carries exactly one shop. The multi-vendor
	// payload is kept for wire compatibility but more than one is rejected.
	if len(req.Vendors) == 0 {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "one vendor is required")
		return
	}
	if len(req.Vendors) > 1 {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "one account can own only one vendor")
		return
	}
	for i := range req.Vendors {
		v := &req.Vendors[i]
		v.App = strings.ToUpper(strings.TrimSpace(v.App))
		v.Name = strings.TrimSpace(v.Name)
		v.CategoryID = strings.TrimSpace(v.CategoryID)
		v.FSSAINumber = strings.TrimSpace(v.FSSAINumber)
		v.DrugLicenseNumber = strings.TrimSpace(v.DrugLicenseNumber)
		v.SubCategoryID = strings.TrimSpace(v.SubCategoryID)
		v.BankName = strings.TrimSpace(v.BankName)
		v.BankAccountNumber = strings.TrimSpace(v.BankAccountNumber)
		v.BankIFSC = strings.ToUpper(strings.TrimSpace(v.BankIFSC))
		v.BankBeneficiary = strings.TrimSpace(v.BankBeneficiary)
		v.OpenTime = strings.TrimSpace(v.OpenTime)
		v.CloseTime = strings.TrimSpace(v.CloseTime)
		if v.OpenTime == "" {
			v.OpenTime = "09:00"
		}
		if v.CloseTime == "" {
			v.CloseTime = "21:00"
		}
		if !validClock(v.OpenTime) || !validClock(v.CloseTime) {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "shop hours must be HH:MM (24-hour)")
			return
		}
		if v.OpenTime == v.CloseTime {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "shop open and close time must differ")
			return
		}
		if v.Name == "" || !validCategory(v.App) {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "each vendor needs a name and a valid app")
			return
		}
		if v.PlatformFeePct == 0 {
			v.PlatformFeePct = 10
		}
		if !validPlatformFee(v.App, v.PlatformFeePct) {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "platform fee is outside the allowed range for this app")
			return
		}
		if !validLatLng(v.Latitude, v.Longitude) {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "vendor shop location is invalid")
			return
		}
		// At least one shop-front picture per vendor. The landing page already requires one, and the
		// app matches it: an application that cannot show the shop is not reviewable.
		v.ShopPhotoIDs = dedupeIDs(v.ShopPhotoIDs)
		if len(v.ShopPhotoIDs) == 0 {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "at least one shop picture is required for each shop")
			return
		}
		if len(v.ShopPhotoIDs) > maxShopPhotos {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "at most 5 shop pictures per shop")
			return
		}
		// Mart binds a shop to exactly one ROOT category ("Sell with us"): the catalog refuses every
		// product outside that root's leaves (0192), so both picks are mandatory and a leaf can never
		// stand in for the root.
		if v.App == "MART" {
			if v.CategoryID == "" {
				httpx.Fail(w, http.StatusBadRequest, "category_required", "pick the Mart category this shop will sell in")
				return
			}
			ok, err := h.repo.ValidRootCategoryID(r.Context(), v.App, v.CategoryID)
			if err != nil {
				httpx.Fail(w, http.StatusInternalServerError, "sellers_unavailable", "sellers unavailable")
				return
			}
			if !ok {
				httpx.Fail(w, http.StatusBadRequest, "bad_request", "category must be an active Mart category")
				return
			}
			if v.SubCategoryID == "" {
				httpx.Fail(w, http.StatusBadRequest, "sub_category_required", "pick the sub-category of the chosen Mart category")
				return
			}
		}
		if v.CategoryID != "" {
			ok, err := h.repo.ValidCategoryID(r.Context(), v.App, v.CategoryID)
			if err != nil {
				httpx.Fail(w, http.StatusInternalServerError, "sellers_unavailable", "sellers unavailable")
				return
			}
			if !ok {
				httpx.Fail(w, http.StatusBadRequest, "bad_request", "category is not an active category of this app")
				return
			}
		}
		// A sub-category needs its parent: reject a lone sub-category, then verify it is an active
		// child of the submitted category in the same app pool.
		if v.SubCategoryID != "" {
			if v.CategoryID == "" {
				httpx.Fail(w, http.StatusBadRequest, "bad_request", "sub-category requires a category")
				return
			}
			ok, err := h.repo.ValidSubCategoryID(r.Context(), v.App, v.SubCategoryID, v.CategoryID)
			if err != nil {
				httpx.Fail(w, http.StatusInternalServerError, "sellers_unavailable", "sellers unavailable")
				return
			}
			if !ok {
				httpx.Fail(w, http.StatusBadRequest, "bad_request", "sub-category is not an active sub-category of the chosen category")
				return
			}
		}
		// Licences are optional at submission: an admin verifies them during review, and a vendor may
		// attach them later. If one part is supplied, require the number + certificate key + media asset
		// together — the review card previews the file by asset id, so a licence saved without one is a
		// licence the reviewer can never open.
		if v.FSSAINumber != "" || v.FSSAIFileKey != "" || v.FSSAIAssetID != "" {
			if v.FSSAINumber == "" || !isStorageKey(v.FSSAIFileKey) || !isStorageKey(v.FSSAIAssetID) {
				httpx.Fail(w, http.StatusBadRequest, "bad_request",
					"fssai number, certificate key and asset id are required together")
				return
			}
		}
		// PHARMA drug licence follows the same all-or-none rule (accepted for any app, but it is
		// semantically a pharmacy licence).
		if v.DrugLicenseNumber != "" || v.DrugLicenseFileKey != "" || v.DrugLicenseAssetID != "" {
			if v.DrugLicenseNumber == "" || !isStorageKey(v.DrugLicenseFileKey) || !isStorageKey(v.DrugLicenseAssetID) {
				httpx.Fail(w, http.StatusBadRequest, "bad_request",
					"drug licence number, certificate key and asset id are required together")
				return
			}
		}
		// A per-shop payout override must be complete when any field is supplied; mask the account
		// number so only the tail reaches Postgres.
		if v.BankName != "" || v.BankAccountNumber != "" || v.BankIFSC != "" || v.BankBeneficiary != "" {
			masked, ok := maskAccount(v.BankAccountNumber)
			if !ok || v.BankName == "" || !isIFSC(v.BankIFSC) || v.BankBeneficiary == "" {
				httpx.Fail(w, http.StatusBadRequest, "bad_request", "shop bank name, account number, ifsc and beneficiary are required together")
				return
			}
			v.BankAccountNumber = masked
		}
	}
	// New onboarding requires a district (migration 0047): district-scoped admin queues
	// (auth.CanActForSellerDistrict) fall back to state scope for a NULL-district row, so a
	// district-less seller would break district routing. The district must be in the active master
	// (admins.district_master → geo) and belong to the selected state. Legacy sellers created before
	// the rollout keep a NULL district and can still be edited (see edit).
	if req.DistrictCode == "" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "district is required")
		return
	}
	if !geo.IsValid(req.DistrictCode) {
		httpx.Fail(w, http.StatusBadRequest, "unknown_district", "unknown district code")
		return
	}
	if geo.StateForDistrict(req.DistrictCode) != req.StateCode {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "district does not belong to the selected state")
		return
	}
	if !validLatLng(req.Latitude, req.Longitude) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "shop location is invalid")
		return
	}
	if !req.OTPVerified {
		httpx.Fail(w, http.StatusBadRequest, "otp_required", "OTP verification is required before submission")
		return
	}
	if !auth.OTPSigned(r.Context(), req.ContactPhone) {
		httpx.Fail(w, http.StatusUnauthorized, "otp_unverified", "a Firebase ID token for this phone is required")
		return
	}
	// GSTIN is optional for onboarding (small/unregistered shops); PAN + email remain required.
	if req.PAN == "" || !strings.Contains(req.ContactEmail, "@") {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "pan and contact email are required")
		return
	}
	// Clickwrap: every agreement must be explicitly accepted. The timestamp/IP/account audit is
	// written below from server-observed values, never from the request body.
	if !req.TermsAccepted || !req.PartnerAgreementAccepted || !req.IPLicenseGranted {
		httpx.Fail(w, http.StatusBadRequest, "agreements_required",
			"accept the Terms of Service, Partner Agreement and IP licence before submitting")
		return
	}
	req.ContractTier = strings.ToUpper(strings.TrimSpace(req.ContractTier))
	tier, tierOK, terr := h.repo.ContractTier(r.Context(), req.ContractTier)
	if terr != nil {
		httpx.Fail(w, http.StatusInternalServerError, "sellers_unavailable", "sellers unavailable")
		return
	}
	if !tierOK {
		httpx.Fail(w, http.StatusBadRequest, "invalid_contract_tier", "select a valid contract tier")
		return
	}
	// Account-level bank + passbook are re-submitted only with a first application; an added shop rides
	// on the reviewed account (it is written before these values are ever used).
	var masked string
	if !addShopOnly {
		var ok bool
		masked, ok = maskAccount(req.BankAccountNumber)
		if !ok || strings.TrimSpace(req.BankName) == "" ||
			!isIFSC(req.BankIFSC) || strings.TrimSpace(req.BankBeneficiary) == "" {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "bank name, account number, a valid ifsc (e.g. HDFC0001234) and beneficiary are required")
			return
		}
		if !isStorageKey(req.PassbookFileKey) {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "passbook document is required")
			return
		}
	}
	bank := &BankAccount{
		BankName: strings.TrimSpace(req.BankName), AccountNumberMasked: masked,
		IFSC:            strings.ToUpper(strings.TrimSpace(req.BankIFSC)),
		BeneficiaryName: strings.TrimSpace(req.BankBeneficiary),
	}
	docs := []KycDocument{
		{DocType: "PASSBOOK", FileKey: strings.TrimSpace(req.PassbookFileKey), AssetID: strings.TrimSpace(req.PassbookAssetID)},
	}
	vendors := make([]VendorSeed, 0, len(req.Vendors))
	for _, v := range req.Vendors {
		photos := make([]ShopPhoto, 0, len(v.ShopPhotoIDs))
		for _, id := range v.ShopPhotoIDs {
			photos = append(photos, ShopPhoto{AssetID: id})
		}
		vendors = append(vendors, VendorSeed{
			Name: v.Name, App: v.App, StateCode: req.StateCode, Address: v.Address, Phone: v.Phone,
			Hours: v.Hours, OpenTime: v.OpenTime, CloseTime: v.CloseTime,
			Latitude: v.Latitude, Longitude: v.Longitude, PlatformFeePct: v.PlatformFeePct,
			SellerCategoryID: v.CategoryID, SellerSubCategoryID: v.SubCategoryID, FSSAINumber: v.FSSAINumber,
			FSSAICertKey: strings.TrimSpace(v.FSSAIFileKey), FSSAICertAssetID: strings.TrimSpace(v.FSSAIAssetID),
			DrugLicenseNumber: v.DrugLicenseNumber, DrugLicenseCertKey: strings.TrimSpace(v.DrugLicenseFileKey),
			DrugLicenseCertAssetID: strings.TrimSpace(v.DrugLicenseAssetID),
			ShopPhotos:             photos,
			BankName:               v.BankName, BankAccountNumber: v.BankAccountNumber, BankIFSC: v.BankIFSC,
			BankBeneficiary: v.BankBeneficiary,
		})
	}
	now := time.Now().UTC().Format(time.RFC3339)
	ipHash := shortHash(clientIP(r))

	// One account, many shops (0192): a seller who already holds an ACTIVE or still-pending account
	// registers a shop for ANOTHER Mart category instead of filing a second account (which the contact
	// email would reject with 409). The account row — KYC, bank, agreements — is already reviewed, so
	// only the new shop is written, as PENDING_REVIEW with is_live=false: the shops that are already
	// live keep selling while Super Admin reviews this one.
	if addShopOnly {
		if len(vendors) != 1 {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "one shop per registration is required")
			return
		}
		shop, aerr := h.repo.AddVendor(r.Context(), existing.SellerID, vendors[0], h.photos)
		if aerr != nil {
			if errors.Is(aerr, ErrShopCategoryExists) {
				httpx.Fail(w, http.StatusConflict, "category_exists",
					"you already have a shop registered for this Mart category — pick another Mart category")
				return
			}
			logSellerPersistenceError(r, "add_shop", aerr)
			httpx.Fail(w, http.StatusInternalServerError, "seller_create_failed", "could not add the shop")
			return
		}
		h.log(r, "SELLER_SHOP_ADD", shop.SellerID, nil, map[string]string{
			"categoryId": vendors[0].SellerCategoryID, "subCategoryId": vendors[0].SellerSubCategoryID,
		})
		h.notifyNewShop(r.Context(), shop.SellerID, vendors[0])
		httpx.JSON(w, http.StatusCreated, shop)
		return
	}

	seller := Seller{
		OwnerName: req.OwnerName,
		GSTIN:     req.GSTIN, PAN: req.PAN, BusinessAddress: req.BusinessAddress,
		ContactPhone: req.ContactPhone, ContactEmail: req.ContactEmail, StateCode: req.StateCode,
		DistrictCode: req.DistrictCode,
		Latitude:     req.Latitude, Longitude: req.Longitude,
		TermsAcceptedAt:              now,
		TermsAcceptedIP:              ipHash,
		TermsAcceptedAccountID:       accountID,
		PartnerAgreementAcceptedAt:   now,
		PartnerAgreementAcceptedIP:   ipHash,
		PartnerAgreementAcceptedAcct: accountID,
		IPLicenseGrantedAt:           now,
		IPLicenseGrantedIP:           ipHash,
		IPLicenseGrantedAccountID:    accountID,
		ContractTier:                 tier.TierCode,
		RateCardVersion:              tier.RateCardVersion,
		CommissionPct:                tier.CommissionPct,
		SettlementTerms:              tier.SettlementTerms,
	}
	validator := h.compliance
	if validator == nil {
		validator = FormatComplianceValidator{}
	}
	report := validator.Validate(r.Context(), ComplianceInput{Seller: seller, Bank: bank, Vendors: vendors})
	seller.ComplianceStatus = report.Status
	seller.ComplianceNote = report.Note
	s, err := h.repo.CreateExtended(r.Context(), accountID, seller, bank, docs, vendors, report.Checks, h.photos)
	if err != nil {
		logSellerPersistenceError(r, "create", err)
		if errors.Is(err, ErrEmailTaken) {
			httpx.Fail(w, http.StatusConflict, "email_taken", "a seller application with this contact email already exists")
			return
		}
		httpx.Fail(w, http.StatusInternalServerError, "seller_create_failed", "could not create seller")
		return
	}

	h.log(r, "SELLER_CREATE", s.SellerID, nil, redactSeller(s))
	httpx.JSON(w, http.StatusCreated, s)
}

func (h *Handler) setStatus(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	before, ok, err := h.repo.ByID(r.Context(), id)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "sellers_unavailable", "sellers unavailable")
		return
	}
	if !ok || !auth.CanActForSellerDistrict(r.Context(), before.SellerID, before.DistrictCode, before.StateCode) {
		httpx.Fail(w, http.StatusNotFound, "not_found", "seller not found")
		return
	}
	if !h.sellerVerticalAllowed(w, r, before) {
		return
	}
	if auth.Role(r.Context()) == auth.RoleSeller {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "sellers cannot change their own status")
		return
	}
	var req setStatusRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	req.Status = strings.ToUpper(strings.TrimSpace(req.Status))
	req.Reason = strings.TrimSpace(req.Reason)
	if !validSellerStatus(req.Status) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid seller status")
		return
	}
	// An open web enquiry has no KYC, so it can never be activated (or suspended — there is nothing
	// live to suspend). It may only become a pending application or be rejected; the enquiry queue
	// owns that decision (inquiry_admin.go), not the generic status endpoint.
	if before.Status == "INQUIRY" && !validInquiryTransition(req.Status) {
		httpx.Fail(w, http.StatusConflict, "invalid_transition",
			"an enquiry can only move to PENDING_REVIEW or REJECTED — review it from the enquiry queue")
		return
	}
	if len(req.Reason) > 500 {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "reason is too long")
		return
	}
	// A failed compliance check blocks activation. Revalidate first so a corrected bank/profile
	// clears a stale FAILED verdict instead of blocking forever. PENDING is allowed because the
	// district admin's manual KYC review is the current verification path until a provider is linked.
	if req.Status == "ACTIVE" {
		fresh, rerr := h.revalidateCompliance(r.Context(), before)
		if rerr != nil {
			httpx.Fail(w, http.StatusInternalServerError, "compliance_unavailable", "could not revalidate compliance")
			return
		}
		before = fresh
		if before.ComplianceStatus == ComplianceFailed {
			note := before.ComplianceNote
			if note == "" {
				note = "compliance checks failed"
			}
			httpx.Fail(w, http.StatusConflict, "compliance_failed", "cannot activate: "+note)
			return
		}
	}
	after, ok, err := h.repo.SetStatus(r.Context(), id, req.Status, req.Reason, h.actor(r))
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "seller_update_failed", "could not update seller")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "seller not found")
		return
	}
	afterMap := map[string]string{"status": after.Status}
	if req.Reason != "" {
		afterMap["reason"] = req.Reason
	}
	h.log(r, "SELLER_"+req.Status, id, map[string]string{"status": before.Status}, afterMap)
	resp := sellerResponse{Seller: after}
	if after.Status == "ACTIVE" {
		resp.Credential = h.provisionLogin(r.Context(), after)
	}
	h.notifyStatus(r.Context(), after.SellerID, after.Status, req.Reason)
	httpx.JSON(w, http.StatusOK, resp)
}

type setStatusRequest struct {
	Status string `json:"status"`
	// Reason is an optional moderator note (e.g. a suspension/rejection reason). Persisted to the
	// rejection trail only on a REJECTED transition; always recorded in the audit entry.
	Reason string `json:"reason"`
}

type platformFeeRequest struct {
	StoreID        string `json:"storeId"`
	PlatformFeePct int    `json:"platformFeePct"`
}

// updatePlatformFee lets an admin apply a fee to one VENDOR (directory.stores). The fee is a property
// of the shop (0069), so a storeId is required; validation uses the store's real app.
func (h *Handler) updatePlatformFee(w http.ResponseWriter, r *http.Request) {
	before, ok := h.adminSeller(w, r)
	if !ok {
		return
	}
	var req platformFeeRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	storeID := strings.TrimSpace(req.StoreID)
	if storeID == "" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "storeId is required")
		return
	}
	_, app, owned, err := h.repo.StoreFeeForSeller(r.Context(), storeID, before.SellerID)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "seller_update_failed", "could not update platform fee")
		return
	}
	if !owned {
		httpx.Fail(w, http.StatusNotFound, "not_found", "vendor not found")
		return
	}
	if !validPlatformFee(app, req.PlatformFeePct) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "platform fee is outside the allowed range for this app")
		return
	}
	if _, err := h.repo.UpdateStorePlatformFee(r.Context(), before.SellerID, storeID, req.PlatformFeePct); err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "seller_update_failed", "could not update platform fee")
		return
	}
	after, ok, err := h.repo.ByID(r.Context(), before.SellerID)
	if err != nil || !ok {
		httpx.Fail(w, http.StatusInternalServerError, "seller_update_failed", "could not reload seller")
		return
	}
	h.log(r, "SELLER_PLATFORM_FEE", before.SellerID,
		map[string]string{"storeId": storeID},
		map[string]int{"platformFeePct": req.PlatformFeePct})
	httpx.JSON(w, http.StatusOK, map[string]any{
		"seller": after, "storeId": storeID, "platformFeePct": req.PlatformFeePct,
	})
}

// revalidateCompliance re-runs the compliance adapter against the current persisted application
// (profile + payout account + vendors) and stores the fresh verdict. Compliance is otherwise only
// computed at application creation, so a stale FAILED would permanently block activation even after
// the offending field (e.g. a bad payout IFSC) has been corrected.
func (h *Handler) revalidateCompliance(ctx context.Context, s Seller) (Seller, error) {
	var bank *BankAccount
	if b, found, err := h.repo.BankAccount(ctx, s.SellerID); err != nil {
		return Seller{}, err
	} else if found {
		bank = &b
	}
	vendors, err := h.repo.Vendors(ctx, s.SellerID)
	if err != nil {
		return Seller{}, err
	}
	seeds := make([]VendorSeed, 0, len(vendors))
	for _, v := range vendors {
		seeds = append(seeds, VendorSeed{App: v.App, FSSAINumber: v.FSSAINumber})
	}
	validator := h.compliance
	if validator == nil {
		validator = FormatComplianceValidator{}
	}
	report := validator.Validate(ctx, ComplianceInput{Seller: s, Bank: bank, Vendors: seeds})
	if err := h.repo.SaveCompliance(ctx, s.SellerID, report); err != nil {
		return Seller{}, err
	}
	s.ComplianceStatus = report.Status
	s.ComplianceNote = report.Note
	return s, nil
}

func (h *Handler) verifyKYC(w http.ResponseWriter, r *http.Request) {
	s, ok := h.adminSeller(w, r)
	if !ok {
		return
	}
	// verifyKYC is the activation shortcut: it has no meaning for an enquiry, which has no KYC.
	if s.Status == "INQUIRY" {
		httpx.Fail(w, http.StatusConflict, "not_an_application",
			"an enquiry has no KYC to verify — move it to PENDING_REVIEW first")
		return
	}
	fresh, err := h.revalidateCompliance(r.Context(), s)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "compliance_unavailable", "could not revalidate compliance")
		return
	}
	s = fresh
	if s.ComplianceStatus == ComplianceFailed {
		note := s.ComplianceNote
		if note == "" {
			note = "compliance checks failed"
		}
		httpx.Fail(w, http.StatusConflict, "compliance_failed", "cannot activate: "+note)
		return
	}
	after, ok, err := h.repo.SetStatus(r.Context(), s.SellerID, "ACTIVE", "", h.actor(r))
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "seller_update_failed", "could not activate seller")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "seller not found")
		return
	}
	h.log(r, "SELLER_VERIFY_KYC", s.SellerID,
		map[string]string{"status": s.Status},
		map[string]string{"status": after.Status})
	h.notifyStatus(r.Context(), after.SellerID, after.Status, "")
	detail, _, _ := h.repo.DetailByID(r.Context(), after.SellerID)
	httpx.JSON(w, http.StatusOK, sellerDetailResponse{
		Detail:     detail,
		Credential: h.provisionLogin(r.Context(), after),
	})
}

// sellerResponse is a seller row plus the one-time credential minted when it is activated. The
// embedded Seller keeps the existing camelCase fields at the top level of the JSON object.
type sellerResponse struct {
	Seller
	Credential *contracts.SellerLogin `json:"credential,omitempty"`
}

// sellerDetailResponse is the admin review projection plus the activation credential.
type sellerDetailResponse struct {
	Detail
	Credential *contracts.SellerLogin `json:"credential,omitempty"`
}

// provisionLogin creates (or reuses) the seller's portal login. It is best-effort: a provisioning
// failure must never roll back an approval the admin already committed, so it is reported in the
// response instead. The temporary password is never logged.
func (h *Handler) provisionLogin(ctx context.Context, s Seller) *contracts.SellerLogin {
	if h.logins == nil {
		return nil
	}
	login, err := h.logins.ProvisionSellerLogin(ctx, s.SellerID, s.ContactEmail, s.OwnerName)
	if err != nil {
		return &contracts.SellerLogin{Skipped: true, Reason: "login provisioning failed"}
	}
	return &login
}

type verifyDocRequest struct {
	Notes string `json:"notes"`
}

func (h *Handler) verifyDoc(w http.ResponseWriter, r *http.Request) {
	s, ok := h.adminSeller(w, r)
	if !ok {
		return
	}
	docType := strings.ToUpper(strings.TrimSpace(chi.URLParam(r, "docType")))
	if !validDocType(docType) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid document type")
		return
	}
	var req verifyDocRequest
	_ = httpx.Decode(r, &req)
	ok, err := h.repo.VerifyDoc(r.Context(), s.SellerID, docType, h.actor(r), strings.TrimSpace(req.Notes))
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "kyc_update_failed", "could not verify document")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "kyc document not found")
		return
	}
	h.log(r, "KYC_VERIFY_"+docType, s.SellerID, nil, map[string]string{"docType": docType})
	detail, _, _ := h.repo.DetailByID(r.Context(), s.SellerID)
	httpx.JSON(w, http.StatusOK, detail)
}

type rejectRequest struct {
	Reason string `json:"reason"`
}

func (h *Handler) reject(w http.ResponseWriter, r *http.Request) {
	s, ok := h.adminSeller(w, r)
	if !ok {
		return
	}
	var req rejectRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	req.Reason = strings.TrimSpace(req.Reason)
	if len(req.Reason) < 4 {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "a rejection reason is required")
		return
	}
	after, ok, err := h.repo.Reject(r.Context(), s.SellerID, req.Reason, h.actor(r))
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "seller_update_failed", "could not reject seller")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "seller not found")
		return
	}
	h.log(r, "SELLER_REJECTED", s.SellerID, map[string]string{"status": s.Status},
		map[string]string{"status": after.Status, "reason": req.Reason})
	h.notifyStatus(r.Context(), after.SellerID, after.Status, req.Reason)
	httpx.JSON(w, http.StatusOK, after)
}

// notifyStatus tells the applicant in-app when their onboarding status changes. It targets the auth
// user that owns the application (the account that applied from the app) AND the seller's owner
// portal logins (once provisioned), so the approval/rejection reaches whichever surface they use.
// Best-effort: the status is already committed, so a notification hiccup must never fail the action.
func (h *Handler) notifyStatus(ctx context.Context, sellerID, status, reason string) {
	if h.notifier == nil {
		return
	}
	var title, body string
	switch status {
	case "ACTIVE":
		title = "Your seller account is approved"
		body = "You can now start listing products and receiving orders."
	case "REJECTED":
		title = "Your seller application needs attention"
		body = "Your application was not approved."
		if reason != "" {
			body += " Reason: " + reason
		}
	case "SUSPENDED":
		title = "Your seller account is suspended"
		body = "Contact support for details."
	default:
		return
	}
	data := map[string]any{"status": status, "sellerId": sellerID}
	// The applicant's own auth identity gets the durable inbox row.
	if userID, err := h.repo.UserID(ctx, sellerID); err == nil && userID != "" {
		_ = h.notifier.Enqueue(ctx, userID, "SELLER_"+status, title, body, data)
	}
	// The seller's provisioned portal login(s) (the seller app signs in with a portal JWT) get the
	// same alert via EnqueueSeller, keyed by the shops the account owns.
	if storeIDs, err := h.repo.StoreIDs(ctx, sellerID); err == nil && len(storeIDs) > 0 {
		_ = h.notifier.EnqueueSeller(ctx, storeIDs, "SELLER_"+status, title, body, data)
	}
}

// notifyNewShop tells the Super Admin bench that an already-approved seller added a shop for another
// Mart category. Best effort: the shop is already committed, so a notification failure never fails
// the submission.
func (h *Handler) notifyNewShop(ctx context.Context, sellerID string, v VendorSeed) {
	if h.admins == nil || h.notifier == nil {
		return
	}
	ids, err := h.admins.ActiveSuperAdminIDs(ctx)
	if err != nil || len(ids) == 0 {
		return
	}
	_ = h.notifier.EnqueueMany(ctx, ids, "SELLER_SHOP_PENDING", "New Mart shop awaiting review",
		v.Name+" was added to an existing seller account and needs approval.", map[string]any{
			"sellerId": sellerID, "storeName": v.Name, "categoryId": v.SellerCategoryID,
		})
}

type editSellerRequest struct {
	OwnerName         string   `json:"ownerName"`
	GSTIN             string   `json:"gstin"`
	PAN               string   `json:"pan"`
	BusinessAddress   string   `json:"businessAddress"`
	ContactPhone      string   `json:"contactPhone"`
	ContactEmail      string   `json:"contactEmail"`
	StateCode         string   `json:"stateCode"`
	DistrictCode      string   `json:"districtCode"`
	Latitude          *float64 `json:"latitude"`
	Longitude         *float64 `json:"longitude"`
	PassbookFileKey   string   `json:"passbookFileKey"`
	PassbookAssetID   string   `json:"passbookAssetId"`
	BankName          string   `json:"bankName"`
	BankAccountNumber string   `json:"bankAccountNumber"`
	BankIFSC          string   `json:"bankIfsc"`
	BankBeneficiary   string   `json:"bankBeneficiary"`
}

func (h *Handler) edit(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	if auth.Role(r.Context()) != auth.RoleSeller || auth.SellerID(r.Context()) != id {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "only the seller can edit their application")
		return
	}
	var req editSellerRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	req.StateCode = strings.ToUpper(strings.TrimSpace(req.StateCode))
	req.DistrictCode = geo.Normalise(req.DistrictCode)
	req.GSTIN = strings.ToUpper(strings.TrimSpace(req.GSTIN))
	req.PAN = strings.ToUpper(strings.TrimSpace(req.PAN))
	if len(req.StateCode) != 2 {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "state is invalid")
		return
	}
	stateOK, serr := h.repo.ValidStateCode(r.Context(), req.StateCode)
	if serr != nil {
		httpx.Fail(w, http.StatusInternalServerError, "sellers_unavailable", "sellers unavailable")
		return
	}
	if !stateOK {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "state is invalid")
		return
	}
	if req.DistrictCode != "" {
		if !geo.IsValid(req.DistrictCode) {
			httpx.Fail(w, http.StatusBadRequest, "unknown_district", "unknown district code")
			return
		}
		if geo.StateForDistrict(req.DistrictCode) != req.StateCode {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "district does not belong to the selected state")
			return
		}
	}
	if !validLatLng(req.Latitude, req.Longitude) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "shop location is invalid")
		return
	}
	var bank *BankAccount
	if strings.TrimSpace(req.BankAccountNumber) != "" {
		masked, ok := maskAccount(req.BankAccountNumber)
		if !ok || !isIFSC(req.BankIFSC) || strings.TrimSpace(req.BankBeneficiary) == "" {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "bank details are incomplete or the ifsc is not valid (e.g. HDFC0001234)")
			return
		}
		bank = &BankAccount{
			BankName: strings.TrimSpace(req.BankName), AccountNumberMasked: masked,
			IFSC:            strings.ToUpper(strings.TrimSpace(req.BankIFSC)),
			BeneficiaryName: strings.TrimSpace(req.BankBeneficiary),
		}
	}
	if req.PassbookFileKey != "" && !isStorageKey(req.PassbookFileKey) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "passbook document is invalid")
		return
	}
	docs := []KycDocument{}
	if req.PassbookFileKey != "" {
		docs = append(docs, KycDocument{
			DocType: "PASSBOOK", FileKey: strings.TrimSpace(req.PassbookFileKey),
			AssetID: strings.TrimSpace(req.PassbookAssetID),
		})
	}
	after, changes, err := h.repo.EditRequest(r.Context(), id, Seller{
		OwnerName: req.OwnerName,
		GSTIN:     req.GSTIN, PAN: req.PAN, BusinessAddress: req.BusinessAddress,
		ContactPhone: req.ContactPhone, ContactEmail: strings.TrimSpace(req.ContactEmail),
		StateCode: req.StateCode, DistrictCode: req.DistrictCode,
		Latitude: req.Latitude, Longitude: req.Longitude,
	}, bank, docs, h.actor(r))
	if err != nil {
		if errors.Is(err, ErrNotEditable) {
			httpx.Fail(w, http.StatusConflict, "not_editable", "only a rejected application can be edited")
			return
		}
		if errors.Is(err, ErrEmailTaken) {
			httpx.Fail(w, http.StatusConflict, "email_taken", "a seller application with this contact email already exists")
			return
		}
		httpx.Fail(w, http.StatusInternalServerError, "seller_update_failed", "could not update application")
		return
	}
	h.log(r, "SELLER_RESUBMIT", id, nil, map[string]any{"changedFields": redactHistory(changes)})
	if _, err := h.revalidateCompliance(r.Context(), after); err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "seller_update_failed", "could not revalidate compliance")
		return
	}
	httpx.JSON(w, http.StatusOK, after)
}

// editProfileRequest is a partial PATCH body. Pointer fields distinguish "not provided" (leave
// unchanged) from a zero value, so editing only the phone never clears the stored GSTIN/PAN/address.
type editProfileRequest struct {
	OwnerName       *string `json:"ownerName"`
	GSTIN           *string `json:"gstin"`
	PAN             *string `json:"pan"`
	BusinessAddress *string `json:"businessAddress"`
	ContactPhone    *string `json:"contactPhone"`
}

func trimmedPtr(v *string) *string {
	if v == nil {
		return nil
	}
	t := strings.TrimSpace(*v)
	return &t
}

func upperPtr(v *string) *string {
	if v == nil {
		return nil
	}
	t := strings.ToUpper(strings.TrimSpace(*v))
	return &t
}

// editProfile updates a seller's editable business profile. A seller may only edit their own row; an
// admin may edit a seller in their district/state scope. A seller's KYC-bearing change (GSTIN/PAN/
// address) re-enters PENDING_REVIEW so it is re-verified; an admin edit is trusted as-is.
func (h *Handler) editProfile(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	requeue := auth.Role(r.Context()) == auth.RoleSeller
	if requeue {
		if auth.SellerID(r.Context()) != id {
			httpx.Fail(w, http.StatusForbidden, "forbidden", "only the seller can edit their profile")
			return
		}
	} else {
		s, ok, err := h.repo.ByID(r.Context(), id)
		if err != nil {
			httpx.Fail(w, http.StatusInternalServerError, "sellers_unavailable", "sellers unavailable")
			return
		}
		if !ok || !auth.CanActForSellerDistrict(r.Context(), s.SellerID, s.DistrictCode, s.StateCode) {
			httpx.Fail(w, http.StatusNotFound, "not_found", "seller not found")
			return
		}
	}
	var req editProfileRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	patch := ProfilePatch{
		OwnerName:       trimmedPtr(req.OwnerName),
		GSTIN:           upperPtr(req.GSTIN),
		PAN:             upperPtr(req.PAN),
		BusinessAddress: trimmedPtr(req.BusinessAddress),
		ContactPhone:    trimmedPtr(req.ContactPhone),
	}
	if patch.OwnerName == nil && patch.GSTIN == nil &&
		patch.PAN == nil && patch.BusinessAddress == nil && patch.ContactPhone == nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "no changes provided")
		return
	}
	if patch.OwnerName != nil && *patch.OwnerName == "" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "an owner name is required")
		return
	}
	after, ok, err := h.repo.UpdateProfile(r.Context(), id, patch, h.actor(r), requeue)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "seller_update_failed", "could not update profile")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "seller not found")
		return
	}
	h.log(r, "SELLER_PROFILE_UPDATE", id, nil, redactSeller(after))
	// GSTIN/PAN/address feed the compliance checks; recompute so a corrected identifier clears a
	// stale FAILED verdict instead of blocking activation forever.
	if _, err := h.revalidateCompliance(r.Context(), after); err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "seller_update_failed", "could not revalidate compliance")
		return
	}
	httpx.JSON(w, http.StatusOK, after)
}

// getNotificationPreferences returns the signed-in seller's alert preferences (all-on by default).
func (h *Handler) getNotificationPreferences(w http.ResponseWriter, r *http.Request) {
	sellerID := auth.SellerID(r.Context())
	if sellerID == "" {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "no seller scope on this account")
		return
	}
	prefs, err := h.repo.GetNotificationPreferences(r.Context(), sellerID)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "preferences_unavailable", "notification preferences unavailable")
		return
	}
	httpx.JSON(w, http.StatusOK, prefs)
}

type notificationPreferencesRequest struct {
	NewOrder  bool `json:"newOrder"`
	LowStock  bool `json:"lowStock"`
	SLABreach bool `json:"slaBreach"`
	Campaigns bool `json:"campaigns"`
}

// putNotificationPreferences stores the signed-in seller's alert preferences.
func (h *Handler) putNotificationPreferences(w http.ResponseWriter, r *http.Request) {
	sellerID := auth.SellerID(r.Context())
	if sellerID == "" {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "no seller scope on this account")
		return
	}
	var req notificationPreferencesRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	prefs, err := h.repo.UpsertNotificationPreferences(r.Context(), sellerID, NotificationPreferences{
		NewOrder: req.NewOrder, LowStock: req.LowStock, SLABreach: req.SLABreach, Campaigns: req.Campaigns,
	})
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "preferences_update_failed", "could not update notification preferences")
		return
	}
	h.log(r, "NOTIFICATION_PREFS_UPDATE", sellerID, nil, prefs)
	httpx.JSON(w, http.StatusOK, prefs)
}

// getPayoutCycle returns the signed-in seller's payout cadence for the settings screen.
func (h *Handler) getPayoutCycle(w http.ResponseWriter, r *http.Request) {
	sellerID := auth.SellerID(r.Context())
	if sellerID == "" {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "no seller scope on this account")
		return
	}
	cycle, err := h.repo.GetPayoutCycle(r.Context(), sellerID)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "payout_cycle_unavailable", "payout cycle unavailable")
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]string{"payoutCycle": cycle})
}

type payoutCycleRequest struct {
	PayoutCycle string `json:"payoutCycle"`
}

// putPayoutCycle stores the seller's chosen payout cadence (WEEKLY | MONTHLY).
func (h *Handler) putPayoutCycle(w http.ResponseWriter, r *http.Request) {
	sellerID := auth.SellerID(r.Context())
	if sellerID == "" {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "no seller scope on this account")
		return
	}
	var req payoutCycleRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	cycle := strings.ToUpper(strings.TrimSpace(req.PayoutCycle))
	if cycle != "WEEKLY" && cycle != "MONTHLY" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "payoutCycle must be WEEKLY or MONTHLY")
		return
	}
	if err := h.repo.SetPayoutCycle(r.Context(), sellerID, cycle); err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "payout_cycle_update_failed", "could not update payout cycle")
		return
	}
	h.log(r, "PAYOUT_CYCLE_UPDATE", sellerID, nil, map[string]string{"payoutCycle": cycle})
	httpx.JSON(w, http.StatusOK, map[string]string{"payoutCycle": cycle})
}

// listSubUsers returns the signed-in seller's staff roster.
func (h *Handler) listSubUsers(w http.ResponseWriter, r *http.Request) {
	sellerID := auth.SellerID(r.Context())
	if sellerID == "" {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "no seller scope on this account")
		return
	}
	users, err := h.repo.ListSubUsers(r.Context(), sellerID)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "sub_users_unavailable", "sub-users unavailable")
		return
	}
	httpx.JSON(w, http.StatusOK, users)
}

type inviteSubUserRequest struct {
	// SellerID is accepted for wire compatibility with the portal; the real scope is the JWT.
	SellerID string `json:"sellerId"`
	Name     string `json:"name"`
	Email    string `json:"email"`
	Role     string `json:"role"`
}

// subUserInviteResponse is the roster row plus the one-time accept token (returned only on create /
// resend; it is never projected by list).
type subUserInviteResponse struct {
	SubUser
	InviteToken string `json:"inviteToken"`
}

// inviteSubUser adds a PENDING_INVITE staff row scoped to the signed-in seller and returns the
// one-time accept token for the seller to share.
func (h *Handler) inviteSubUser(w http.ResponseWriter, r *http.Request) {
	sellerID := auth.SellerID(r.Context())
	if sellerID == "" {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "no seller scope on this account")
		return
	}
	var req inviteSubUserRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	req.Name = strings.TrimSpace(req.Name)
	req.Email = strings.TrimSpace(req.Email)
	req.Role = strings.ToUpper(strings.TrimSpace(req.Role))
	if req.Name == "" || len(req.Name) > 120 {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "a name is required")
		return
	}
	if !validEmailAddress(req.Email) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "a valid email is required")
		return
	}
	if req.Role != "STAFF" && req.Role != "VIEWER" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "role must be STAFF or VIEWER")
		return
	}
	// Reject an email that already has a portal login up front (the accept step would fail otherwise).
	if h.subUsers != nil {
		if inUse, err := h.subUsers.EmailInUse(r.Context(), req.Email); err != nil {
			httpx.Fail(w, http.StatusInternalServerError, "sub_user_create_failed", "could not invite sub-user")
			return
		} else if inUse {
			httpx.Fail(w, http.StatusConflict, "email_in_use", "that email already has a portal login")
			return
		}
	}
	u, token, err := h.repo.InviteSubUser(r.Context(), sellerID, req.Name, req.Email, req.Role, h.actor(r))
	if err != nil {
		if errors.Is(err, ErrSubUserExists) {
			httpx.Fail(w, http.StatusConflict, "sub_user_exists", "a sub-user with this email already exists")
			return
		}
		httpx.Fail(w, http.StatusInternalServerError, "sub_user_create_failed", "could not invite sub-user")
		return
	}
	h.log(r, "SUBUSER_INVITE", u.SubUserID, nil, map[string]string{"emailHash": shortEmailHash(u.Email), "role": u.Role})
	httpx.JSON(w, http.StatusCreated, subUserInviteResponse{SubUser: u, InviteToken: token})
}

// resendSubUserInvite rotates the accept token + expiry for a still-pending invite.
func (h *Handler) resendSubUserInvite(w http.ResponseWriter, r *http.Request) {
	sellerID := auth.SellerID(r.Context())
	if sellerID == "" {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "no seller scope on this account")
		return
	}
	id := chi.URLParam(r, "id")
	u, token, err := h.repo.ResendSubUserInvite(r.Context(), sellerID, id)
	if err != nil {
		if errors.Is(err, ErrSubUserNotPending) {
			httpx.Fail(w, http.StatusConflict, "invite_not_pending", "this invite can no longer be resent")
			return
		}
		httpx.Fail(w, http.StatusInternalServerError, "sub_user_resend_failed", "could not resend the invite")
		return
	}
	h.log(r, "SUBUSER_INVITE_RESEND", id, nil, map[string]string{"role": u.Role})
	httpx.JSON(w, http.StatusOK, subUserInviteResponse{SubUser: u, InviteToken: token})
}

type acceptSubUserRequest struct {
	Token    string `json:"token"`
	Password string `json:"password"`
}

// acceptSubUserInvite consumes a one-time invite token, mints the scoped staff credential with the
// invitee's chosen password and activates the roster row. Public: the invitee has no session yet.
func (h *Handler) acceptSubUserInvite(w http.ResponseWriter, r *http.Request) {
	if h.subUsers == nil {
		httpx.Fail(w, http.StatusServiceUnavailable, "sub_user_accept_unavailable", "sub-user invites are not enabled")
		return
	}
	var req acceptSubUserRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	req.Token = strings.TrimSpace(req.Token)
	if req.Token == "" || req.Password == "" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "token and password are required")
		return
	}
	u, ok, err := h.repo.SubUserByInviteToken(r.Context(), req.Token)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "sub_user_accept_failed", "could not accept the invite")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusBadRequest, "invite_invalid", "this invite link is invalid or has expired")
		return
	}
	result, err := h.subUsers.CreateSubUserLogin(r.Context(), contracts.SubUserLogin{
		SellerID:    u.SellerID,
		SubUserID:   u.SubUserID,
		Email:       u.Email,
		DisplayName: u.Name,
		Password:    req.Password,
		SubRole:     u.Role,
	})
	if err != nil {
		switch {
		case errors.Is(err, contracts.ErrWeakPassword):
			httpx.Fail(w, http.StatusBadRequest, "weak_password", "use at least 12 characters and avoid common passwords")
		case errors.Is(err, contracts.ErrSubUserEmailInUse):
			httpx.Fail(w, http.StatusConflict, "email_in_use", "that email already has a portal login")
		default:
			httpx.Fail(w, http.StatusInternalServerError, "sub_user_accept_failed", "could not accept the invite")
		}
		return
	}
	active, ok, err := h.repo.AcceptSubUserInvite(r.Context(), req.Token, result.UserID)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "sub_user_accept_failed", "could not accept the invite")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusConflict, "invite_invalid", "this invite link has already been used or expired")
		return
	}
	h.log(r, "SUBUSER_ACCEPT", active.SubUserID, nil, map[string]string{"role": active.Role})
	httpx.JSON(w, http.StatusOK, map[string]any{"ok": true, "email": result.Email})
}

// revokeSubUser marks a seller's sub-user REVOKED and deactivates its portal credential.
func (h *Handler) revokeSubUser(w http.ResponseWriter, r *http.Request) {
	sellerID := auth.SellerID(r.Context())
	if sellerID == "" {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "no seller scope on this account")
		return
	}
	id := chi.URLParam(r, "id")
	_, ok, err := h.repo.RevokeSubUser(r.Context(), sellerID, id)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "sub_user_revoke_failed", "could not revoke sub-user")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "sub-user not found")
		return
	}
	// Deactivate the linked credential + revoke its sessions (no-op when the invite was never accepted).
	if h.subUsers != nil {
		if err := h.subUsers.DeactivateSubUser(r.Context(), id); err != nil {
			httpx.Fail(w, http.StatusInternalServerError, "sub_user_revoke_failed", "could not revoke sub-user")
			return
		}
	}
	h.log(r, "SUBUSER_REVOKE", id, nil, nil)
	httpx.JSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// validEmailAddress is a deliberately small shape check (the portal login is the real identity
// authority); it rejects empty/oversized values and anything without an @.
func validEmailAddress(v string) bool {
	if v == "" || len(v) > 254 {
		return false
	}
	at := strings.IndexByte(v, '@')
	return at > 0 && at < len(v)-1 && !strings.ContainsAny(v, " \t\r\n")
}

// shortEmailHash returns a stable 64-bit hex prefix of an email for audit logs (never raw PII).
func shortEmailHash(v string) string {
	sum := sha256.Sum256([]byte(strings.ToLower(strings.TrimSpace(v))))
	return hex.EncodeToString(sum[:8])
}

type feeChangeRequestBody struct {
	StoreID        string `json:"storeId"`
	PlatformFeePct int    `json:"platformFeePct"`
	// Reason is the seller's optional explanation, stored on the request row as seller_note (0106).
	Reason string `json:"reason"`
}

// feeRequestReasonMaxLen mirrors the seller_note check constraint in 0106.
const feeRequestReasonMaxLen = 500

// requestPlatformFeeChange lets a seller ASK for a new platform fee for one of their VENDORS. It never
// mutates the live fee; that only happens when a district/super admin approves the request.
func (h *Handler) requestPlatformFeeChange(w http.ResponseWriter, r *http.Request) {
	if auth.Role(r.Context()) != auth.RoleSeller || auth.SellerID(r.Context()) != chi.URLParam(r, "id") {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "only the seller can request a fee change")
		return
	}
	s, ok, err := h.repo.ByID(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "sellers_unavailable", "sellers unavailable")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "seller not found")
		return
	}
	var req feeChangeRequestBody
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	// The fee is a property of the vendor: resolve the current fee + app from the named store and
	// screen the requested value against that app's floor.
	storeID := strings.TrimSpace(req.StoreID)
	if storeID == "" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "storeId is required")
		return
	}
	currentFee, app, owned, err := h.repo.StoreFeeForSeller(r.Context(), storeID, s.SellerID)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "sellers_unavailable", "sellers unavailable")
		return
	}
	if !owned {
		httpx.Fail(w, http.StatusNotFound, "not_found", "store not found")
		return
	}
	if !validPlatformFee(app, req.PlatformFeePct) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "platform fee is outside the allowed range for this app")
		return
	}
	if req.PlatformFeePct == currentFee {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "requested fee is the current fee")
		return
	}
	// The seller's "why" is optional. Trim it and refuse anything past the DB column bound instead of
	// silently truncating the seller's words.
	sellerNote := strings.TrimSpace(req.Reason)
	if len(sellerNote) > feeRequestReasonMaxLen {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "reason is too long (max 500 characters)")
		return
	}
	f, err := h.repo.CreateFeeChangeRequest(r.Context(), s.SellerID, storeID, s.DistrictCode, sellerNote, currentFee, req.PlatformFeePct)
	if err != nil {
		if errors.Is(err, ErrPendingRequest) {
			httpx.Fail(w, http.StatusConflict, "request_pending", "a fee-change request is already pending")
			return
		}
		httpx.Fail(w, http.StatusInternalServerError, "request_create_failed", "could not create the fee-change request")
		return
	}
	h.log(r, "SELLER_PLATFORM_FEE_REQUEST", s.SellerID,
		map[string]int{"platformFeePct": currentFee},
		map[string]int{"requestedFeePct": req.PlatformFeePct})
	httpx.JSON(w, http.StatusCreated, f)
}

// listSellerFeeChangeRequests returns the caller's own history (seller, or an admin with scope).
func (h *Handler) listSellerFeeChangeRequests(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	s, ok, err := h.repo.ByID(r.Context(), id)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "sellers_unavailable", "sellers unavailable")
		return
	}
	if !ok || !auth.CanActForSellerDistrict(r.Context(), s.SellerID, s.DistrictCode, s.StateCode) {
		httpx.Fail(w, http.StatusNotFound, "not_found", "seller not found")
		return
	}
	items, err := h.repo.ListSellerFeeChangeRequests(r.Context(), s.SellerID)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "requests_unavailable", "fee-change requests unavailable")
		return
	}
	httpx.JSON(w, http.StatusOK, items)
}

// listFeeChangeRequests returns the review queue: a district admin sees their district, a super
// admin sees everything (optionally filtered by ?district= / ?status=).
func (h *Handler) listFeeChangeRequests(w http.ResponseWriter, r *http.Request) {
	districtCode := geo.Normalise(r.URL.Query().Get("district"))
	stateCode := ""
	if auth.Role(r.Context()) == auth.RoleDistrictAdmin {
		if d := auth.DistrictCode(r.Context()); d != "" {
			districtCode = d
		} else {
			stateCode = auth.StateCode(r.Context())
		}
	}
	status := strings.ToUpper(strings.TrimSpace(r.URL.Query().Get("status")))
	items, err := h.repo.ListFeeChangeRequests(r.Context(), districtCode, stateCode, status)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "requests_unavailable", "fee-change requests unavailable")
		return
	}
	if allowed := auth.AllowedVerticals(r.Context()); allowed != nil {
		filtered := items[:0]
		for _, it := range items {
			apps, appErr := h.repo.SellerApps(r.Context(), it.SellerID)
			if appErr != nil {
				httpx.Fail(w, http.StatusInternalServerError, "requests_unavailable", "fee-change requests unavailable")
				return
			}
			if auth.AllowsVertical(r.Context(), apps...) {
				filtered = append(filtered, it)
			}
		}
		items = filtered
	}
	httpx.JSON(w, http.StatusOK, items)
}

type reviewFeeRequestBody struct {
	Reason string `json:"reason"`
	Note   string `json:"note"`
}

func (h *Handler) approveFeeChangeRequest(w http.ResponseWriter, r *http.Request) {
	f, ok := h.adminFeeRequest(w, r)
	if !ok {
		return
	}
	var req reviewFeeRequestBody
	_ = httpx.Decode(r, &req)
	seller, approved, ok, err := h.repo.ApproveFeeChangeRequest(r.Context(), f.RequestID, h.actor(r), strings.TrimSpace(req.Note))
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "request_update_failed", "could not approve the request")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusConflict, "not_pending", "request is not pending")
		return
	}
	h.log(r, "SELLER_PLATFORM_FEE_APPROVED", f.SellerID,
		map[string]int{"platformFeePct": f.CurrentFeePct},
		map[string]int{"platformFeePct": f.RequestedFeePct})
	httpx.JSON(w, http.StatusOK, map[string]any{"request": approved, "seller": seller})
}

func (h *Handler) rejectFeeChangeRequest(w http.ResponseWriter, r *http.Request) {
	f, ok := h.adminFeeRequest(w, r)
	if !ok {
		return
	}
	var req reviewFeeRequestBody
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	req.Reason = strings.TrimSpace(req.Reason)
	if len(req.Reason) < 4 {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "a rejection reason is required")
		return
	}
	rejected, ok, err := h.repo.RejectFeeChangeRequest(r.Context(), f.RequestID, h.actor(r), req.Reason)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "request_update_failed", "could not reject the request")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusConflict, "not_pending", "request is not pending")
		return
	}
	h.log(r, "SELLER_PLATFORM_FEE_REJECTED", f.SellerID,
		map[string]int{"requestedFeePct": f.RequestedFeePct}, map[string]string{"reason": req.Reason})
	httpx.JSON(w, http.StatusOK, rejected)
}

// adminFeeRequest resolves a pending request and enforces the admin's district/state scope.
func (h *Handler) adminFeeRequest(w http.ResponseWriter, r *http.Request) (FeeChangeRequest, bool) {
	f, ok, err := h.repo.FeeChangeRequestByID(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "requests_unavailable", "fee-change requests unavailable")
		return FeeChangeRequest{}, false
	}
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "request not found")
		return FeeChangeRequest{}, false
	}
	s, ok, err := h.repo.ByID(r.Context(), f.SellerID)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "sellers_unavailable", "sellers unavailable")
		return FeeChangeRequest{}, false
	}
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "request not found")
		return FeeChangeRequest{}, false
	}
	if !auth.CanActForSellerDistrict(r.Context(), f.SellerID, f.DistrictCode, s.StateCode) {
		httpx.Fail(w, http.StatusNotFound, "not_found", "request not found")
		return FeeChangeRequest{}, false
	}
	if !h.sellerVerticalAllowed(w, r, s) {
		httpx.Fail(w, http.StatusNotFound, "not_found", "request not found")
		return FeeChangeRequest{}, false
	}
	return f, true
}

// storeApplicationRequest is the Super Admin adjustment of one shop's review (0192).
type storeApplicationRequest struct {
	SellerCategoryID    *string `json:"sellerCategoryId"`
	SellerSubCategoryID *string `json:"sellerSubCategoryId"`
	ApprovalStatus      string  `json:"approvalStatus"`
}

// updateStoreApplication fixes a pending shop's Mart category binding and/or approves it. Approving
// one shop publishes that shop; the account's other shops keep their own verdict.
func (h *Handler) updateStoreApplication(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	storeID := chi.URLParam(r, "storeId")
	before, ok, err := h.repo.ByID(r.Context(), id)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "sellers_unavailable", "sellers unavailable")
		return
	}
	if !ok || !h.sellerVerticalAllowed(w, r, before) {
		if !ok {
			httpx.Fail(w, http.StatusNotFound, "not_found", "seller not found")
		}
		return
	}
	var req storeApplicationRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	var app string
	if a, found, err := h.repo.StoreApp(r.Context(), id, storeID); err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "sellers_unavailable", "sellers unavailable")
		return
	} else if found {
		app = a
	}
	if app == "" {
		httpx.Fail(w, http.StatusNotFound, "not_found", "store not found")
		return
	}
	upd := StoreApplicationUpdate{ApprovalStatus: strings.ToUpper(strings.TrimSpace(req.ApprovalStatus))}
	switch upd.ApprovalStatus {
	case "", "PENDING_REVIEW", "ACTIVE", "REJECTED":
	default:
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid approval status")
		return
	}
	if req.SellerCategoryID != nil {
		categoryID := strings.TrimSpace(*req.SellerCategoryID)
		if categoryID != "" {
			rootOK, err := h.repo.ValidRootCategoryID(r.Context(), app, categoryID)
			if err != nil {
				httpx.Fail(w, http.StatusInternalServerError, "sellers_unavailable", "sellers unavailable")
				return
			}
			if !rootOK {
				httpx.Fail(w, http.StatusBadRequest, "bad_request", "category must be an active root category of this app")
				return
			}
			subCategoryID := ""
			if req.SellerSubCategoryID != nil {
				subCategoryID = strings.TrimSpace(*req.SellerSubCategoryID)
			}
			if subCategoryID == "" {
				httpx.Fail(w, http.StatusBadRequest, "sub_category_required", "pick a sub-category of the chosen category")
				return
			}
			subOK, err := h.repo.ValidSubCategoryID(r.Context(), app, subCategoryID, categoryID)
			if err != nil {
				httpx.Fail(w, http.StatusInternalServerError, "sellers_unavailable", "sellers unavailable")
				return
			}
			if !subOK {
				httpx.Fail(w, http.StatusBadRequest, "bad_request", "sub-category is not an active sub-category of the chosen category")
				return
			}
			upd.SellerCategoryID = &categoryID
			upd.SellerSubCategoryID = &subCategoryID
		}
	}
	after, found, err := h.repo.UpdateStoreApplication(r.Context(), id, storeID, upd)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "sellers_unavailable", "sellers unavailable")
		return
	}
	if !found {
		httpx.Fail(w, http.StatusNotFound, "not_found", "store not found")
		return
	}
	h.log(r, "SELLER_STORE_REVIEW", id, nil, map[string]string{
		"storeId": storeID, "approvalStatus": upd.ApprovalStatus,
	})
	httpx.JSON(w, http.StatusOK, h.withPhotoURLs(after))
}

// adminSeller resolves the path seller and enforces admin role + state scope.

// sellerVerticalAllowed enforces district-admin vertical scope (0130) on a seller action. A seller can
// own shops in several verticals, so any one in scope allows the action; an enquiry with no vendor yet
// is judged by its enquiry category. Writes the response and answers false when it is outside scope.
func (h *Handler) sellerVerticalAllowed(w http.ResponseWriter, r *http.Request, s Seller) bool {
	verticals := append([]string{}, s.VendorApps...)
	if len(verticals) == 0 && s.InquiryCategory != "" {
		verticals = append(verticals, s.InquiryCategory)
	}
	if len(verticals) == 0 || auth.AllowsVertical(r.Context(), verticals...) {
		return true
	}
	httpx.Fail(w, http.StatusNotFound, "not_found", "seller not found")
	return false
}

// sellerInVerticalScope is the read-side predicate used to narrow a district queue to the verticals
// the caller manages. Unrestricted callers (nil allowed set) keep every row.
func sellerInVerticalScope(ctx context.Context, s Seller) bool {
	verticals := s.VendorApps
	if len(verticals) == 0 && s.InquiryCategory != "" {
		verticals = []string{s.InquiryCategory}
	}
	return auth.AllowsVertical(ctx, verticals...)
}

func (h *Handler) adminSeller(w http.ResponseWriter, r *http.Request) (Seller, bool) {
	if !auth.IsAdmin(r.Context()) {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "admin role required")
		return Seller{}, false
	}
	s, ok, err := h.repo.ByID(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "sellers_unavailable", "sellers unavailable")
		return Seller{}, false
	}
	if !ok || !auth.CanActForSellerDistrict(r.Context(), s.SellerID, s.DistrictCode, s.StateCode) {
		httpx.Fail(w, http.StatusNotFound, "not_found", "seller not found")
		return Seller{}, false
	}
	if !h.sellerVerticalAllowed(w, r, s) {
		return Seller{}, false
	}
	return s, true
}

func (h *Handler) listKYC(w http.ResponseWriter, r *http.Request) {
	s, ok, err := h.repo.ByID(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "sellers_unavailable", "sellers unavailable")
		return
	}
	if !ok || !auth.CanActForSellerDistrict(r.Context(), s.SellerID, s.DistrictCode, s.StateCode) {
		httpx.Fail(w, http.StatusNotFound, "not_found", "seller not found")
		return
	}
	docs, err := h.repo.KYC(r.Context(), s.SellerID)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "kyc_unavailable", "kyc documents unavailable")
		return
	}
	httpx.JSON(w, http.StatusOK, docs)
}

type kycRequest struct {
	DocType string `json:"docType"`
	FileKey string `json:"fileKey"`
	AssetID string `json:"assetId"`
}

// kycReplaceRequest is the body of PUT /sellers/{id}/kyc/{docType}: the fresh private upload that
// replaces the seller's current document of that type.
type kycReplaceRequest struct {
	FileKey string `json:"fileKey"`
	AssetID string `json:"assetId"`
}

// addKYC appends one KYC document (admin- or seller-supplied). Replacing an existing document of the
// same type is PUT /sellers/{id}/kyc/{docType}, which clears its verification.
func (h *Handler) addKYC(w http.ResponseWriter, r *http.Request) {
	s, ok := h.adminSeller(w, r)
	if !ok {
		return
	}
	if s.Status == "INQUIRY" {
		httpx.Fail(w, http.StatusConflict, "not_an_application",
			"an enquiry has no KYC documents yet — the merchant uploads them from the app")
		return
	}
	var req kycRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	req.DocType = strings.ToUpper(strings.TrimSpace(req.DocType))
	if !validDocType(req.DocType) || !isStorageKey(req.FileKey) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "docType or fileKey is invalid")
		return
	}
	doc, err := h.repo.AddKYC(r.Context(), KycDocument{
		SellerID: s.SellerID, DocType: req.DocType, FileKey: req.FileKey, AssetID: strings.TrimSpace(req.AssetID),
	})
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "kyc_create_failed", "could not record kyc document")
		return
	}
	h.log(r, "KYC_ADD", s.SellerID, nil, map[string]string{"docType": doc.DocType})
	httpx.JSON(w, http.StatusCreated, doc)
}

// replaceKYC swaps the seller's current document of one type for a fresh upload and clears the old
// verification. It is the admin "re-upload over this document" action on the seller detail page,
// distinct from POST /sellers/{id}/kyc which only appends.
func (h *Handler) replaceKYC(w http.ResponseWriter, r *http.Request) {
	s, ok := h.adminSeller(w, r)
	if !ok {
		return
	}
	if s.Status == "INQUIRY" {
		httpx.Fail(w, http.StatusConflict, "not_an_application",
			"an enquiry has no KYC documents yet — the merchant uploads them from the app")
		return
	}
	docType := strings.ToUpper(strings.TrimSpace(chi.URLParam(r, "docType")))
	if !validDocType(docType) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid document type")
		return
	}
	var req kycReplaceRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	if !isStorageKey(strings.TrimSpace(req.FileKey)) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "fileKey is invalid")
		return
	}
	doc, err := h.repo.ReplaceKYC(r.Context(), KycDocument{
		SellerID: s.SellerID, DocType: docType,
		FileKey: strings.TrimSpace(req.FileKey), AssetID: strings.TrimSpace(req.AssetID),
	})
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "kyc_update_failed", "could not replace document")
		return
	}
	h.log(r, "KYC_REPLACE_"+docType, s.SellerID, nil, map[string]string{"docType": doc.DocType})
	detail, _, _ := h.repo.DetailByID(r.Context(), s.SellerID)
	httpx.JSON(w, http.StatusOK, detail)
}

type documentRequestBody struct {
	DocType string `json:"docType"`
	Note    string `json:"note"`
	// StoreID targets a shop for SHOP_PHOTO requests (ignored for KYC document types).
	StoreID string `json:"storeId"`
}

// requestDocument is the admin "ask the applicant to (re)upload this document" action. It replaces the
// old admin-side Replace: the applicant uploads from their own device on the Sell with us screen, which
// then calls the fulfilment endpoint. Returns the refreshed detail so the review page shows the ask.
func (h *Handler) requestDocument(w http.ResponseWriter, r *http.Request) {
	s, ok := h.adminSeller(w, r)
	if !ok {
		return
	}
	if s.Status == "INQUIRY" {
		httpx.Fail(w, http.StatusConflict, "not_an_application",
			"an enquiry has no KYC documents yet — the merchant uploads them from the app")
		return
	}
	var req documentRequestBody
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	docType := strings.ToUpper(strings.TrimSpace(req.DocType))
	if !validDocType(docType) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid document type")
		return
	}
	// A shop document is asked for against one shop: shop photos are appended to that shop's gallery and
	// a licence lands in that shop's *_cert_* columns, so the request has to name the shop it repairs.
	// Licence requests keep `storeId` optional for backwards compatibility with account-level KYC asks
	// (the fulfil path then falls back to the first shop of the matching brand), but a supplied shop must
	// belong to this seller and carry the brand the document class belongs to.
	storeID := strings.TrimSpace(req.StoreID)
	if docType == "SHOP_PHOTO" {
		if storeID == "" {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "storeId is required for a shop-photo request")
			return
		}
	}
	if storeID != "" {
		vendors, err := h.repo.Vendors(r.Context(), s.SellerID)
		if err != nil {
			httpx.Fail(w, http.StatusInternalServerError, "document_request_failed", "could not request document")
			return
		}
		var shop *Vendor
		for i := range vendors {
			if vendors[i].StoreID == storeID {
				shop = &vendors[i]
				break
			}
		}
		if shop == nil {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "storeId does not belong to this seller")
			return
		}
		if app := licenceDocApp(docType); app != "" && shop.App != app {
			httpx.Fail(w, http.StatusBadRequest, "bad_request",
				"this shop is not a "+app+" shop, so it has no "+documentLabel(docType))
			return
		}
	}
	created, err := h.repo.CreateDocumentRequest(r.Context(), s.SellerID, docType,
		strings.TrimSpace(req.Note), h.actor(r), storeID)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "document_request_failed", "could not request document")
		return
	}
	h.log(r, "DOCUMENT_REQUEST", s.SellerID, nil, map[string]string{"docType": docType})
	// Tell the applicant in-app if we can reach them; the request itself is the source of truth.
	if h.notifier != nil {
		if userID, uerr := h.repo.UserID(r.Context(), s.SellerID); uerr == nil && userID != "" {
			_ = h.notifier.Enqueue(r.Context(), userID, "SELLER_DOC_REQUEST",
				"Faazio has requested a document",
				"Please upload your "+documentLabel(docType)+" in Sell with us.",
				map[string]any{
					"kind":      "SELLER_DOC_REQUEST",
					"screen":    "SellWithUs",
					"docType":   docType,
					"requestId": created.RequestID,
					"sellerId":  s.SellerID,
				})
		}
	}
	detail, _, _ := h.repo.DetailByID(r.Context(), s.SellerID)
	httpx.JSON(w, http.StatusCreated, detail)
}

// myDocumentRequests lists the signed-in applicant's still-open document requests. An account with no
// application gets an empty list (not a 404) so the screen can stay simple.
func (h *Handler) myDocumentRequests(w http.ResponseWriter, r *http.Request) {
	s, ok, err := h.repo.GetByUserID(r.Context(), auth.UserID(r.Context()))
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "document_requests_unavailable", "document requests unavailable")
		return
	}
	if !ok {
		httpx.JSON(w, http.StatusOK, []DocumentRequest{})
		return
	}
	reqs, err := h.repo.PendingDocumentRequests(r.Context(), s.SellerID)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "document_requests_unavailable", "document requests unavailable")
		return
	}
	httpx.JSON(w, http.StatusOK, reqs)
}

type fulfillDocumentRequestBody struct {
	FileKey string `json:"fileKey"`
	AssetID string `json:"assetId"`
}

// fulfillDocumentRequest consumes one of the applicant's pending requests with the file they uploaded.
func (h *Handler) fulfillDocumentRequest(w http.ResponseWriter, r *http.Request) {
	s, ok, err := h.repo.GetByUserID(r.Context(), auth.UserID(r.Context()))
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "sellers_unavailable", "sellers unavailable")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "no seller application")
		return
	}
	var req fulfillDocumentRequestBody
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	if !isStorageKey(strings.TrimSpace(req.FileKey)) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "fileKey is invalid")
		return
	}
	fulfilled, err := h.repo.FulfillDocumentRequest(r.Context(), chi.URLParam(r, "requestId"),
		s.SellerID, strings.TrimSpace(req.FileKey), strings.TrimSpace(req.AssetID))
	if errors.Is(err, pgx.ErrNoRows) {
		httpx.Fail(w, http.StatusNotFound, "request_not_found", "document request not found or already fulfilled")
		return
	}
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "document_upload_failed", "could not save the document")
		return
	}
	httpx.JSON(w, http.StatusOK, fulfilled)
}

// documentLabel is the human label used in the applicant notification.
func documentLabel(docType string) string {
	switch docType {
	case "GSTIN":
		return "GSTIN"
	case "PAN":
		return "PAN"
	case "BANK_PROOF":
		return "bank proof"
	case "SHOP_LICENSE":
		return "shop licence"
	case "PASSBOOK":
		return "bank passbook"
	case "FSSAI":
		return "FSSAI licence"
	case "SHOP_PHOTO":
		return "shop photos"
	default:
		return "document"
	}
}

func (h *Handler) getBank(w http.ResponseWriter, r *http.Request) {
	s, ok, err := h.repo.ByID(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "sellers_unavailable", "sellers unavailable")
		return
	}
	if !ok || !auth.CanActForSellerDistrict(r.Context(), s.SellerID, s.DistrictCode, s.StateCode) {
		httpx.Fail(w, http.StatusNotFound, "not_found", "seller not found")
		return
	}
	b, found, err := h.repo.BankAccount(r.Context(), s.SellerID)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "bank_unavailable", "bank account unavailable")
		return
	}
	if !found {
		httpx.Fail(w, http.StatusNotFound, "not_found", "bank account not found")
		return
	}
	httpx.JSON(w, http.StatusOK, b)
}

type bankRequest struct {
	BankName            string `json:"bankName"`
	AccountNumberMasked string `json:"accountNumberMasked"`
	IFSC                string `json:"ifsc"`
	BeneficiaryName     string `json:"beneficiaryName"`
}

func (h *Handler) putBank(w http.ResponseWriter, r *http.Request) {
	s, ok, err := h.repo.ByID(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "sellers_unavailable", "sellers unavailable")
		return
	}
	if !ok || !auth.CanActForSellerDistrict(r.Context(), s.SellerID, s.DistrictCode, s.StateCode) {
		httpx.Fail(w, http.StatusNotFound, "not_found", "seller not found")
		return
	}
	var req bankRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	req.IFSC = strings.ToUpper(strings.TrimSpace(req.IFSC))
	req.BeneficiaryName = strings.TrimSpace(req.BeneficiaryName)
	// Only a masked tail may be stored — reject a full number.
	if !strings.Contains(req.AccountNumberMasked, "*") || !isIFSC(req.IFSC) || req.BeneficiaryName == "" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "provide a masked account number, a valid IFSC (e.g. HDFC0001234) and a beneficiary")
		return
	}
	b, err := h.repo.UpsertBankAccount(r.Context(), BankAccount{
		SellerID: s.SellerID, BankName: strings.TrimSpace(req.BankName),
		AccountNumberMasked: req.AccountNumberMasked, IFSC: req.IFSC, BeneficiaryName: req.BeneficiaryName,
	})
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "bank_update_failed", "could not update bank account")
		return
	}
	h.log(r, "BANK_UPDATE", s.SellerID, nil, map[string]string{"ifsc": b.IFSC})
	// A corrected IFSC must clear a stale FAILED verdict; otherwise activation stays blocked by the
	// compliance check computed at application creation.
	if _, err := h.revalidateCompliance(r.Context(), s); err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "bank_update_failed", "could not revalidate bank account")
		return
	}
	httpx.JSON(w, http.StatusOK, b)
}

func logSellerPersistenceError(r *http.Request, operation string, err error) {
	fields := []any{"operation", operation, "request_id", middleware.GetReqID(r.Context())}
	fields = append(fields, sellerPersistenceErrorFields(err)...)
	slog.ErrorContext(r.Context(), "seller_persistence_failed", fields...)
}

func sellerPersistenceErrorFields(err error) []any {
	var fields []any
	var staged interface{ PersistenceStage() string }
	if errors.As(err, &staged) {
		fields = append(fields, "stage", staged.PersistenceStage())
	}
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) {
		fields = append(fields, "sqlstate", pgErr.Code)
		if pgErr.SchemaName != "" {
			fields = append(fields, "schema", pgErr.SchemaName)
		}
		if pgErr.TableName != "" {
			fields = append(fields, "table", pgErr.TableName)
		}
		if pgErr.ColumnName != "" {
			fields = append(fields, "column", pgErr.ColumnName)
		}
		if pgErr.ConstraintName != "" {
			fields = append(fields, "constraint", pgErr.ConstraintName)
		}
		return fields
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return append(fields, "error_type", "deadline_exceeded")
	}
	if errors.Is(err, context.Canceled) {
		return append(fields, "error_type", "canceled")
	}
	return append(fields, "error_type", fmt.Sprintf("%T", err))
}

// log writes one audit row; never fails the request (best-effort, but recorded).
func (h *Handler) log(r *http.Request, action, entityID string, before, after any) {
	if h.audit == nil {
		return
	}
	_ = h.audit.Audit(r.Context(), contracts.AuditEntry{
		ActorID: h.actor(r), ActorRole: h.role(r), Action: action,
		Entity: "sellers.sellers", EntityID: entityID,
		Before: marshal(before), After: marshal(after),
	})
}

func (h *Handler) actor(r *http.Request) string {
	if id := auth.UserID(r.Context()); id != "" {
		return id
	}
	if id := auth.SellerID(r.Context()); id != "" {
		return id
	}
	return "anonymous"
}

func (h *Handler) role(r *http.Request) string {
	role := auth.Role(r.Context())
	if role == "" {
		return auth.RoleSeller
	}
	return role
}

func marshal(v any) json.RawMessage {
	if v == nil {
		return nil
	}
	b, err := json.Marshal(v)
	if err != nil {
		return nil
	}
	return b
}

// auditPIIFields are seller field names whose values must never be written to admins.audit_logs
// (AGENTS.md: never log PII). The live row and API responses keep the values; only the audit
// snapshot is masked.
var auditPIIFields = map[string]bool{"contactPhone": true, "contactEmail": true}

// redactSeller returns a copy safe to serialize into the audit trail: contact phone and email are
// dropped, everything else (status, names, geo, KYC flags) is retained for accountability.
func redactSeller(s Seller) Seller {
	s.ContactPhone = ""
	s.ContactEmail = ""
	return s
}

// redactHistory masks the old/new values of PII fields in a resubmission diff before it is audited.
func redactHistory(in []RequestHistoryEntry) []RequestHistoryEntry {
	out := make([]RequestHistoryEntry, len(in))
	copy(out, in)
	for i := range out {
		if auditPIIFields[out[i].FieldName] {
			out[i].OldValue = ""
			out[i].NewValue = ""
		}
	}
	return out
}

// validClock accepts a 24-hour HH:MM clock (the IST selling-window format of 0155/0195).
func validClock(clock string) bool {
	if len(clock) != 5 || clock[2] != ':' {
		return false
	}
	h, errH := strconv.Atoi(clock[:2])
	m, errM := strconv.Atoi(clock[3:])
	return errH == nil && errM == nil && h >= 0 && h <= 23 && m >= 0 && m <= 59
}

// validLatLng accepts absent coordinates or a complete in-range pair.
func validLatLng(lat, lng *float64) bool {
	if lat == nil && lng == nil {
		return true
	}
	if lat == nil || lng == nil {
		return false
	}
	return *lat >= -90 && *lat <= 90 && *lng >= -180 && *lng <= 180
}

func validCategory(c string) bool { return c == "MART" || c == "FOOD" || c == "PHARMA" }

// validPlatformFee enforces the product rule: 1–100 for MART/PHARMA, 5–100 for FOOD.
func validPlatformFee(category string, pct int) bool {
	if pct < 1 || pct > 100 {
		return false
	}
	if category == "FOOD" && pct < 5 {
		return false
	}
	return true
}

func validSellerStatus(s string) bool {
	switch s {
	case "PENDING_REVIEW", "ACTIVE", "SUSPENDED", "REJECTED", "INQUIRY":
		return true
	default:
		return false
	}
}

func validDocType(d string) bool {
	switch d {
	case "GSTIN", "PAN", "BANK_PROOF", "SHOP_LICENSE", "PASSBOOK", "FSSAI", "SHOP_PHOTO", "DRUG_LICENSE":
		return true
	default:
		return false
	}
}

// maskAccount keeps only the last four digits. The full number never enters Postgres.
func maskAccount(raw string) (string, bool) {
	digits := digitsOnly(raw)
	if len(digits) < 6 || len(digits) > 20 {
		return "", false
	}
	return "******" + digits[len(digits)-4:], true
}

func digitsOnly(v string) string {
	var b strings.Builder
	for _, r := range v {
		if r >= '0' && r <= '9' {
			b.WriteRune(r)
		}
	}
	return b.String()
}

// isStorageKey rejects URLs and inline data — KYC files live in R2 as private object keys.
func isStorageKey(k string) bool {
	k = strings.TrimSpace(k)
	if k == "" || len(k) > 512 {
		return false
	}
	lower := strings.ToLower(k)
	if strings.HasPrefix(lower, "http://") || strings.HasPrefix(lower, "https://") ||
		strings.HasPrefix(lower, "data:") || strings.HasPrefix(lower, "mock://") {
		return false
	}
	return true
}
```


---

## Service + SQL — sellers/repo.go

`server/gateway/internal/sellers/repo.go`  (2705 lines)


```go
// Package sellers owns the seller directory + onboarding (sellers.sellers), KYC documents
// (sellers.kyc_documents, private R2 object keys only) and payout accounts (sellers.bank_accounts).
// Future service: Go + Postgres (monolith-breakdown.md §1). Every mutation is audited by the
// handler via contracts.AuditWriter. Writes are service_role only.
package sellers

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/faazio/server/gateway/internal/contracts"
	"github.com/faazio/server/gateway/internal/platform/db"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

// ErrNotEditable is returned when a seller tries to edit an application that is not REJECTED.
var ErrNotEditable = errors.New("sellers: application is not editable")

// ErrEmailTaken is returned when the contact email already belongs to another application
// (migration 0068 enforces one application per lower-cased contact email).
var ErrEmailTaken = errors.New("sellers: contact email already registered")

// ErrShopCategoryExists is returned when an already-approved (or still pending) seller submits a
// shop for a Mart root category they already hold. Selling in another category means registering
// another shop under a different root; the same root twice is a duplicate.
var ErrShopCategoryExists = errors.New("sellers: shop already registered for this category")

type sellerPersistenceError struct {
	stage string
	err   error
}

func (e *sellerPersistenceError) Error() string            { return e.err.Error() }
func (e *sellerPersistenceError) Unwrap() error            { return e.err }
func (e *sellerPersistenceError) PersistenceStage() string { return e.stage }

// Seller is one sellers.sellers row (contact_phone is PII — auth/role-scoped only).
// Seller is one sellers.sellers row: the ACCOUNT (brand-agnostic business identity). App brand,
// platform fee, taxonomy category and FSSAI are properties of each vendor (directory.stores), not
// of this row. contact_phone is PII — auth/role-scoped only.
type Seller struct {
	SellerID        string  `json:"sellerId"`
	ShopName        string  `json:"shopName,omitempty"`
	OwnerName       string  `json:"ownerName"`
	GSTIN           string  `json:"gstin"`
	PAN             string  `json:"pan"`
	BusinessAddress string  `json:"businessAddress"`
	ContactPhone    string  `json:"contactPhone,omitempty"`
	ContactEmail    string  `json:"contactEmail,omitempty"`
	StateCode       string  `json:"stateCode"`
	DistrictCode    string  `json:"districtCode,omitempty"`
	Status          string  `json:"status"`
	Rating          float64 `json:"rating"`
	// ActiveOrderCount is set on list reads for a PENDING_DELETION seller: live orders still holding
	// the purge back (0193 drain phase). Zero elsewhere.
	ActiveOrderCount int `json:"activeOrderCount,omitempty"`
	// Shop pin captured during onboarding (public business location, not customer PII).
	Latitude  *float64 `json:"latitude,omitempty"`
	Longitude *float64 `json:"longitude,omitempty"`
	// OTPVerified is tri-state (migration 0158): nil = not recorded, which is what an app submission
	// leaves behind; true/false record an actual verification outcome.
	OTPVerified      *bool           `json:"otpVerified"`
	OTPVerifiedAt    string          `json:"otpVerifiedAt,omitempty"`
	RejectionReason  string          `json:"rejectionReason,omitempty"`
	RejectionHistory json.RawMessage `json:"rejectionHistory,omitempty"`
	CreatedAt        string          `json:"createdAt"`
	// Contract acceptance audit (migration 0100). IP fields are short SHA-256 hashes, never the
	// plaintext address. The timestamps prove who accepted which agreement and when.
	TermsAcceptedAt              string `json:"termsAcceptedAt,omitempty"`
	TermsAcceptedIP              string `json:"termsAcceptedIp,omitempty"`
	TermsAcceptedAccountID       string `json:"termsAcceptedAccountId,omitempty"`
	PartnerAgreementAcceptedAt   string `json:"partnerAgreementAcceptedAt,omitempty"`
	PartnerAgreementAcceptedIP   string `json:"partnerAgreementAcceptedIp,omitempty"`
	PartnerAgreementAcceptedAcct string `json:"partnerAgreementAcceptedAccountId,omitempty"`
	IPLicenseGrantedAt           string `json:"ipLicenseGrantedAt,omitempty"`
	IPLicenseGrantedIP           string `json:"ipLicenseGrantedIp,omitempty"`
	IPLicenseGrantedAccountID    string `json:"ipLicenseGrantedAccountId,omitempty"`
	ContractTier                 string `json:"contractTier,omitempty"`
	RateCardVersion              string `json:"rateCardVersion,omitempty"`
	CommissionPct                int    `json:"commissionPct,omitempty"`
	SettlementTerms              string `json:"settlementTerms,omitempty"`
	ComplianceStatus             string `json:"complianceStatus,omitempty"`
	ComplianceNote               string `json:"complianceNote,omitempty"`
	ValidatedAt                  string `json:"validatedAt,omitempty"`
	ValidatedBy                  string `json:"validatedBy,omitempty"`
	// Source is where the row originated: 'web' for a public /sell-with-us enquiry (status INQUIRY),
	// 'app' for a KYC-complete application submitted from the mobile app (0129).
	Source string `json:"source,omitempty"`
	// Inquiry* are the shop facts a web enquiry collects before any vendor row exists. They are
	// null/empty on an app application, where each vendor carries its own category and fee.
	InquiryCategory    string      `json:"inquiryCategory,omitempty"`
	InquiryPlatformFee *int        `json:"inquiryPlatformFeePct,omitempty"`
	InquiryNotes       string      `json:"inquiryNotes,omitempty"`
	ShopPhotos         []ShopPhoto `json:"shopPhotos,omitempty"`
	// InquiryStage/InquiryAssigned* track the operator call-back on an open enquiry (0129).
	InquiryStage      string `json:"inquiryStage,omitempty"`
	InquiryAssignedTo string `json:"inquiryAssignedTo,omitempty"`
	InquiryAssignedAt string `json:"inquiryAssignedAt,omitempty"`
	// VendorCount/VendorApps are populated by List (one account can own shops in several apps).
	VendorCount int      `json:"vendorCount,omitempty"`
	VendorApps  []string `json:"vendorApps,omitempty"`
	// StoreID + the customer-visibility flags (0169) let the superadmin seller list show the
	// per-seller toggle without a second round-trip. No store (an enquiry) defaults both flags true.
	StoreID        string `json:"storeId,omitempty"`
	ShowSellerName bool   `json:"showSellerName"`
	ShowAddress    bool   `json:"showAddress"`
	// The first shop's Mart binding (0192), so the admin seller list can show the one root category
	// and sub-category a seller is registered under without opening the detail page.
	VendorCategoryName    string `json:"vendorCategoryName,omitempty"`
	VendorSubCategoryName string `json:"vendorSubCategoryName,omitempty"`
}

// ContractTier is one sellers.contract_tiers row: the server-owned commission + settlement terms a
// seller accepts at registration. The client reads this catalogue; it is never hardcoded.
type ContractTier struct {
	TierCode        string `json:"tierCode"`
	Name            string `json:"name"`
	Description     string `json:"description"`
	CommissionPct   int    `json:"commissionPct"`
	SettlementDays  int    `json:"settlementDays"`
	SettlementTerms string `json:"settlementTerms"`
	RateCardVersion string `json:"rateCardVersion"`
}

// VendorSeed is one VENDOR created alongside an onboarding account. Commercial fields belong to the
// shop and are written to directory.stores.
type VendorSeed struct {
	Name                   string
	App                    string
	StateCode              string
	Address                string
	Phone                  string
	Hours                  string
	OpenTime               string
	CloseTime              string
	Latitude               *float64
	Longitude              *float64
	PlatformFeePct         int
	SellerCategoryID       string
	SellerSubCategoryID    string
	FSSAINumber            string
	FSSAICertKey           string
	FSSAICertAssetID       string
	DrugLicenseNumber      string
	DrugLicenseCertKey     string
	DrugLicenseCertAssetID string
	// ShopPhotos are the public shop-front gallery attached to this vendor. At least one is required:
	// a shop with no picture is not reviewable. Asset IDs are DRAFT media rows the caller uploaded;
	// the create transaction claims them (contracts.PhotoClaimer) and stores the resulting keys.
	ShopPhotos []ShopPhoto
	// Per-shop payout override (masked account tail only); empty means use the account bank.
	BankName          string
	BankAccountNumber string
	BankIFSC          string
	BankBeneficiary   string
}

// KycDocument is one sellers.kyc_documents row; file_key is a private R2 object key, never a URL.
type KycDocument struct {
	KycID      string `json:"kycId"`
	SellerID   string `json:"sellerId"`
	DocType    string `json:"docType"`
	FileKey    string `json:"fileKey"`
	AssetID    string `json:"assetId,omitempty"`
	Verified   bool   `json:"verified"`
	UploadedAt string `json:"uploadedAt"`
}

// DocumentRequest is one sellers.document_requests row: an admin asking the applicant to (re)upload a
// KYC document. It is PENDING until the applicant uploads the file, then FULFILLED.
type DocumentRequest struct {
	RequestID   string `json:"requestId"`
	SellerID    string `json:"sellerId"`
	DocType     string `json:"docType"`
	Status      string `json:"status"`
	Note        string `json:"note,omitempty"`
	RequestedBy string `json:"requestedBy,omitempty"`
	RequestedAt string `json:"requestedAt"`
	FulfilledAt string `json:"fulfilledAt,omitempty"`
	// StoreID is the shop a SHOP_PHOTO request targets; empty for KYC document requests.
	StoreID string `json:"storeId,omitempty"`
}

// SellerActivity is one operator-facing event derived from the seller tables (registration, document
// upload, requested-document fulfilment). These are not push-outbox rows — the admin console reads
// them straight from the source of truth so seller onboarding events always appear there.
type SellerActivity struct {
	ID        string `json:"id"`
	Kind      string `json:"kind"`
	Title     string `json:"title"`
	Body      string `json:"body"`
	SellerID  string `json:"sellerId"`
	Status    string `json:"status,omitempty"`
	CreatedAt string `json:"createdAt"`
}

// BankAccount is one sellers.bank_accounts row (masked tail only — the full number is never stored).
type BankAccount struct {
	BankAccountID       string `json:"bankAccountId"`
	SellerID            string `json:"sellerId"`
	BankName            string `json:"bankName"`
	AccountNumberMasked string `json:"accountNumberMasked"`
	IFSC                string `json:"ifsc"`
	BeneficiaryName     string `json:"beneficiaryName"`
}

// VerificationLog is one manual PAN/GSTIN/FSSAI/passbook verification decision.
type VerificationLog struct {
	LogID      string `json:"logId"`
	SellerID   string `json:"sellerId"`
	DocType    string `json:"docType"`
	VerifiedBy string `json:"verifiedBy"`
	VerifiedAt string `json:"verifiedAt"`
	Notes      string `json:"notes,omitempty"`
}

// Detail is the admin review projection: the seller plus payout account, documents and log.
// Vendor is one directory.stores row owned by the account. Commercial fields (app brand, platform
// fee, taxonomy category, FSSAI) live here, never on the account.
type Vendor struct {
	StoreID          string `json:"storeId"`
	Name             string `json:"name"`
	App              string `json:"app"`
	IsLive           bool   `json:"isLive"`
	PlatformFeePct   int    `json:"platformFeePct"`
	SellerCategoryID string `json:"sellerCategoryId,omitempty"`
	// SellerSubCategoryID is the finer taxonomy row picked in the app under SellerCategoryID;
	// SellerCategoryName/SellerSubCategoryName are resolved on read (taxonomy.categories join).
	SellerSubCategoryID    string `json:"sellerSubCategoryId,omitempty"`
	SellerCategoryName     string `json:"sellerCategoryName,omitempty"`
	SellerSubCategoryName  string `json:"sellerSubCategoryName,omitempty"`
	FSSAINumber            string `json:"fssaiNumber,omitempty"`
	FSSAICertKey           string `json:"fssaiCertKey,omitempty"`
	FSSAICertAssetID       string `json:"fssaiCertAssetId,omitempty"`
	DrugLicenseNumber      string `json:"drugLicenseNumber,omitempty"`
	DrugLicenseCertKey     string `json:"drugLicenseCertKey,omitempty"`
	DrugLicenseCertAssetID string `json:"drugLicenseCertAssetId,omitempty"`
	StateCode              string `json:"stateCode,omitempty"`
	DistrictCode           string `json:"districtCode,omitempty"`
	// The shop's own identity + location, as captured during onboarding (directory.stores).
	Address   string   `json:"address,omitempty"`
	Phone     string   `json:"phone,omitempty"`
	Hours     string   `json:"hours,omitempty"`
	Latitude  *float64 `json:"latitude,omitempty"`
	Longitude *float64 `json:"longitude,omitempty"`
	// PhotoKeys/PhotoAssetIDs are the public shop-front gallery (AVIF), parallel arrays.
	PhotoKeys     []string `json:"photoKeys,omitempty"`
	PhotoAssetIDs []string `json:"photoAssetIds,omitempty"`
	// PhotoURLs are the browser-usable CDN URLs resolved from PhotoKeys (never persisted).
	PhotoURLs []string `json:"photoUrls,omitempty"`
}

type Detail struct {
	Seller
	BankAccount     *BankAccount      `json:"bankAccount,omitempty"`
	KYCDocuments    []KycDocument     `json:"kycDocuments"`
	VerificationLog []VerificationLog `json:"verificationLog"`
	Vendors         []Vendor          `json:"vendors"`
	// DocumentRequests are the admin "please re-upload" asks for this application, newest first.
	DocumentRequests []DocumentRequest `json:"documentRequests"`
}

// RequestHistoryEntry is one changed field on a rejected application resubmission.
type RequestHistoryEntry struct {
	HistoryID string `json:"historyId"`
	SellerID  string `json:"sellerId"`
	FieldName string `json:"fieldName"`
	OldValue  string `json:"oldValue"`
	NewValue  string `json:"newValue"`
	ChangedBy string `json:"changedBy"`
	ChangedAt string `json:"changedAt"`
}

// ListFilter narrows List.
type ListFilter struct {
	SellerID     string
	StateCode    string
	DistrictCode string
	Status       string
}

// Repo reads/writes the sellers schema.
type Repo struct {
	pool *db.Pool
}

// New returns a sellers repo.
func New(pool *db.Pool) *Repo { return &Repo{pool: pool} }

// FirstStoreApp returns the app brand of the seller's first vendor. Linked-account provisioning is
// vendor-scoped: an account with no vendor cannot be provisioned.
func (r *Repo) FirstStoreApp(ctx context.Context, sellerID string) (string, error) {
	if r.pool == nil {
		return "", fmt.Errorf("sellers: database not configured")
	}
	var app string
	err := r.pool.QueryRow(ctx, `
		select app::text from directory.stores
		 where seller_id = $1 order by id limit 1`, sellerID).Scan(&app)
	return app, err
}

// ValidCategoryID reports whether id is an active taxonomy.categories row for the given app brand.
func (r *Repo) ValidCategoryID(ctx context.Context, app, id string) (bool, error) {
	if r.pool == nil {
		return false, fmt.Errorf("sellers: database not configured")
	}
	var exists bool
	err := r.pool.QueryRow(ctx, `
		select exists(select 1 from taxonomy.categories
		               where id = $1 and app::text = $2 and is_active)`, id, app).Scan(&exists)
	return exists, err
}

// ValidRootCategoryID reports whether id is an active root of the given app (parent_id IS NULL).
// A Mart shop binds to exactly one root: that binding is what the catalog enforces on every product
// write, so a leaf can never stand in for the root.
func (r *Repo) ValidRootCategoryID(ctx context.Context, app, id string) (bool, error) {
	if r.pool == nil {
		return false, fmt.Errorf("sellers: database not configured")
	}
	if id == "" {
		return false, nil
	}
	var exists bool
	err := r.pool.QueryRow(ctx, `
		select exists(select 1 from taxonomy.categories
		               where id = $1 and app::text = $2 and is_active and parent_id is null)`, id, app).Scan(&exists)
	return exists, err
}

// ValidSubCategoryID reports whether id is an active taxonomy.categories row of the given app whose
// parent is the already-validated category, so a sub-category can never orphan its parent.
func (r *Repo) ValidSubCategoryID(ctx context.Context, app, id, parentID string) (bool, error) {
	if r.pool == nil {
		return false, fmt.Errorf("sellers: database not configured")
	}
	var exists bool
	err := r.pool.QueryRow(ctx, `
		select exists(select 1 from taxonomy.categories
		               where id = $1 and app::text = $2 and is_active and parent_id = $3)`,
		id, app, parentID).Scan(&exists)
	return exists, err
}

// ValidStateCode reports whether code is an active ISO 3166-2:IN state/UT (admins.states, 0073).
// The gateway is the write authority: an out-of-master code (e.g. "ZZ") is rejected rather than
// silently persisted to sellers.sellers.state_code and directory.stores.state_code.
func (r *Repo) ValidStateCode(ctx context.Context, code string) (bool, error) {
	if r.pool == nil {
		return false, fmt.Errorf("sellers: database not configured")
	}
	var exists bool
	err := r.pool.QueryRow(ctx, `
		select exists(select 1 from admins.states
		               where state_code::text = $1 and is_active)`, code).Scan(&exists)
	return exists, err
}

// ContractTiers returns the active server-owned rate cards, cheapest commitment first.
func (r *Repo) ContractTiers(ctx context.Context) ([]ContractTier, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("sellers: database not configured")
	}
	rows, err := r.pool.Query(ctx, `
		select tier_code, name, description, commission_pct, settlement_days,
		       settlement_terms, rate_card_version
		  from sellers.contract_tiers
		 where is_active
		 order by commission_pct desc, tier_code`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []ContractTier{}
	for rows.Next() {
		var t ContractTier
		if err := rows.Scan(&t.TierCode, &t.Name, &t.Description, &t.CommissionPct,
			&t.SettlementDays, &t.SettlementTerms, &t.RateCardVersion); err != nil {
			return nil, err
		}
		out = append(out, t)
	}
	return out, rows.Err()
}

// ContractTier returns one active tier by code, used to resolve the rate card at submission so the
// client cannot inject a commission or rate-card version.
func (r *Repo) ContractTier(ctx context.Context, code string) (ContractTier, bool, error) {
	if r.pool == nil {
		return ContractTier{}, false, fmt.Errorf("sellers: database not configured")
	}
	var t ContractTier
	err := r.pool.QueryRow(ctx, `
		select tier_code, name, description, commission_pct, settlement_days,
		       settlement_terms, rate_card_version
		  from sellers.contract_tiers
		 where tier_code = $1 and is_active`, strings.ToUpper(strings.TrimSpace(code))).
		Scan(&t.TierCode, &t.Name, &t.Description, &t.CommissionPct,
			&t.SettlementDays, &t.SettlementTerms, &t.RateCardVersion)
	if errors.Is(err, pgx.ErrNoRows) {
		return ContractTier{}, false, nil
	}
	if err != nil {
		return ContractTier{}, false, err
	}
	return t, true, nil
}

const sellerColumns = `seller_id, owner_name, gstin, pan, address,
	coalesce(phone,''), coalesce(contact_email,''), state_code, coalesce(district_code,''), status::text, rating,
	otp_verified, otp_verified_at, coalesce(rejection_reason,''), rejection_history, created_at,
	latitude, longitude,
	terms_accepted_at, coalesce(terms_accepted_ip,''), coalesce(terms_accepted_account_id,''),
	partner_agreement_accepted_at, coalesce(partner_agreement_accepted_ip,''),
	coalesce(partner_agreement_accepted_account_id,''),
	ip_license_granted_at, coalesce(ip_license_granted_ip,''), coalesce(ip_license_granted_account_id,''),
	coalesce(contract_tier,''), coalesce(rate_card_version,''), coalesce(commission_pct,0),
	coalesce(settlement_terms,''), coalesce(compliance_status,'PENDING'), coalesce(compliance_note,''),
	validated_at, coalesce(validated_by,''),
	coalesce(source,'app'), coalesce(inquiry_category::text,''), inquiry_platform_fee_pct,
	coalesce(inquiry_notes,''), shop_photos,
	coalesce(inquiry_stage,'NEW'), coalesce(inquiry_assigned_to,''), inquiry_assigned_at`

const sellerSelect = `select ` + sellerColumns + ` from sellers.sellers`

// sellerColumnsOnS is sellerColumns qualified with the `s` alias. The rollup read joins
// directory.stores and taxonomy.categories, which also carry seller_id / created_at, so an
// unqualified column list there is ambiguous ("column reference seller_id is ambiguous").
// Keep this byte-identical to sellerColumns apart from the `s.` qualifiers.
const sellerColumnsOnS = `s.seller_id, s.owner_name, s.gstin, s.pan, s.address,
	coalesce(s.phone,''), coalesce(s.contact_email,''), s.state_code, coalesce(s.district_code,''), s.status::text, s.rating,
	s.otp_verified, s.otp_verified_at, coalesce(s.rejection_reason,''), s.rejection_history, s.created_at,
	s.latitude, s.longitude,
	s.terms_accepted_at, coalesce(s.terms_accepted_ip,''), coalesce(s.terms_accepted_account_id,''),
	s.partner_agreement_accepted_at, coalesce(s.partner_agreement_accepted_ip,''),
	coalesce(s.partner_agreement_accepted_account_id,''),
	s.ip_license_granted_at, coalesce(s.ip_license_granted_ip,''), coalesce(s.ip_license_granted_account_id,''),
	coalesce(s.contract_tier,''), coalesce(s.rate_card_version,''), coalesce(s.commission_pct,0),
	coalesce(s.settlement_terms,''), coalesce(s.compliance_status,'PENDING'), coalesce(s.compliance_note,''),
	s.validated_at, coalesce(s.validated_by,''),
	coalesce(s.source,'app'), coalesce(s.inquiry_category::text,''), s.inquiry_platform_fee_pct,
	coalesce(s.inquiry_notes,''), s.shop_photos,
	coalesce(s.inquiry_stage,'NEW'), coalesce(s.inquiry_assigned_to,''), s.inquiry_assigned_at`

// vendorRollup aggregates each account's shops (directory.stores) so a seller read can carry the
// vendor count and the distinct app brands it operates — one account may own shops in several apps.
// directory.stores.seller_id is indexed (0015 stores_seller_idx, 0070 stores_seller_live_idx).
// The derived table is joined onto the alias `s` in sellerSelectWithVendors.
const vendorRollup = `
	left join (
	  select seller_id as vendor_seller_id, count(*)::int as vendor_count,
	         array_agg(distinct app::text) as vendor_apps,
	         (array_agg(id order by created_at))[1] as vendor_store_id,
	         bool_and(show_seller_name) as show_seller_name,
	         bool_and(show_address) as show_address
	    from directory.stores group by seller_id
	) v on v.vendor_seller_id = s.seller_id
	left join directory.stores vst on vst.id = v.vendor_store_id
	left join taxonomy.categories vcat on vcat.id = vst.seller_category_id
	left join taxonomy.categories vsub on vsub.id = vst.seller_subcategory_id`

// vendorRollupColumns are the aggregate columns appended after sellerColumns. Order matters:
// scanSellerWithVendors decodes them last: count, apps, store id, name flag, address flag, shop name,
// then the first shop's Mart root + sub-category names (0192).
// The trailing shop-name column is the account's display name: the first shop it registered
// (directory.stores), falling back to the owner's name. Business name was a separate column until 0149.
const vendorRollupColumns = `, coalesce(v.vendor_count, 0), coalesce(v.vendor_apps, '{}'),
	coalesce(v.vendor_store_id, ''),
	coalesce(v.show_seller_name, true), coalesce(v.show_address, true),
	coalesce((select st.name from directory.stores st where st.seller_id = s.seller_id
	           order by st.created_at limit 1), s.owner_name),
	coalesce(vcat.name, ''), coalesce(vsub.name, '')`

// sellerSelectWithVendors is the shared rollup read used by GET /sellers/me, the create response
// and the admin detail so every seller read exposes vendorCount/vendorApps consistently. The base
// sellerSelect stays rollup-free for the INSERT/UPDATE ... RETURNING write paths, which cannot join.
const sellerSelectWithVendors = `select ` + sellerColumnsOnS + vendorRollupColumns + ` from sellers.sellers s` + vendorRollup

const bankColumns = `bank_account_id, seller_id, bank_name, account_number_masked, ifsc, beneficiary_name`

// List returns sellers, newest first, optionally scoped.
func (r *Repo) List(ctx context.Context, f ListFilter) ([]Seller, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("sellers: database not configured")
	}
	rows, err := r.pool.Query(ctx, sellerSelectWithVendors+`
		 where ($1 = '' or s.state_code = $1)
		   and ($2 = '' or s.status::text = $2)
		   and ($3 = '' or s.seller_id = $3)
		   and ($4 = '' or s.district_code = $4)
		 order by s.created_at desc`, f.StateCode, f.Status, f.SellerID, f.DistrictCode)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Seller{}
	for rows.Next() {
		s, err := scanSellerWithVendors(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, s)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if err := r.attachActiveOrderCounts(ctx, out); err != nil {
		return nil, err
	}
	return out, nil
}

// attachActiveOrderCounts fills ActiveOrderCount for sellers parked in PENDING_DELETION, so the Super
// Admin list can say how many live orders still hold each purge back. One grouped read for the page.
func (r *Repo) attachActiveOrderCounts(ctx context.Context, sellers []Seller) error {
	ids := make([]string, 0, len(sellers))
	for i := range sellers {
		if sellers[i].Status == "PENDING_DELETION" {
			ids = append(ids, sellers[i].SellerID)
		}
	}
	if len(ids) == 0 {
		return nil
	}
	rows, err := r.pool.Query(ctx, `
		select st.seller_id, count(distinct o.order_id)
		  from directory.stores st
		  join checkout.order_items oi on oi.store_id = st.id
		  join checkout.orders o on o.order_id = oi.order_id
		 where st.seller_id = any($1)
		   and o.status::text = any($2)
		 group by 1`, ids, activeOrderStatuses)
	if err != nil {
		return err
	}
	defer rows.Close()
	counts := map[string]int{}
	for rows.Next() {
		var id string
		var n int
		if err := rows.Scan(&id, &n); err != nil {
			return err
		}
		counts[id] = n
	}
	if err := rows.Err(); err != nil {
		return err
	}
	for i := range sellers {
		sellers[i].ActiveOrderCount = counts[sellers[i].SellerID]
	}
	return nil
}

// GetByUserID returns the latest seller application linked to an authenticated shopper.
// A shopper can submit more than once, so the newest row wins for the "my application" read.
func (r *Repo) GetByUserID(ctx context.Context, userID string) (Seller, bool, error) {
	if r.pool == nil {
		return Seller{}, false, fmt.Errorf("sellers: database not configured")
	}
	if userID == "" {
		return Seller{}, false, nil
	}
	s, err := scanSellerWithVendors(r.pool.QueryRow(ctx, sellerSelectWithVendors+` where s.user_id = $1 order by s.created_at desc limit 1`, userID))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return Seller{}, false, nil
		}
		return Seller{}, false, err
	}
	return s, true, nil
}

// UserID returns the auth user_id that owns this seller application (the applicant's identity), or
// "" when unlinked. Used to target an onboarding status notification at the applicant.
func (r *Repo) UserID(ctx context.Context, sellerID string) (string, error) {
	if r.pool == nil {
		return "", fmt.Errorf("sellers: database not configured")
	}
	var userID string
	err := r.pool.QueryRow(ctx,
		`select coalesce(user_id,'') from sellers.sellers where seller_id = $1`, sellerID).Scan(&userID)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	return userID, nil
}

// StoreIDs returns the ids of the shops this seller owns. Used to fan an onboarding status
// notification out to the seller's portal owner logins (EnqueueSeller targets by store).
func (r *Repo) StoreIDs(ctx context.Context, sellerID string) ([]string, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("sellers: database not configured")
	}
	rows, err := r.pool.Query(ctx,
		`select id from directory.stores where seller_id = $1`, sellerID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	ids := []string{}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}

// ByID returns one seller.
func (r *Repo) ByID(ctx context.Context, id string) (Seller, bool, error) {
	if r.pool == nil {
		return Seller{}, false, fmt.Errorf("sellers: database not configured")
	}
	s, err := scanSellerWithVendors(r.pool.QueryRow(ctx, sellerSelectWithVendors+` where s.seller_id = $1`, id))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return Seller{}, false, nil
		}
		return Seller{}, false, err
	}
	return s, true, nil
}

// DetailByID returns the seller plus its payout account, KYC documents and verification log.
func (r *Repo) DetailByID(ctx context.Context, id string) (Detail, bool, error) {
	s, ok, err := r.ByID(ctx, id)
	if err != nil || !ok {
		return Detail{}, ok, err
	}
	d := Detail{Seller: s, KYCDocuments: []KycDocument{}, VerificationLog: []VerificationLog{}, Vendors: []Vendor{}, DocumentRequests: []DocumentRequest{}}
	if vendors, verr := r.Vendors(ctx, id); verr != nil {
		return Detail{}, false, verr
	} else {
		d.Vendors = vendors
	}
	if b, found, berr := r.BankAccount(ctx, id); berr != nil {
		return Detail{}, false, berr
	} else if found {
		d.BankAccount = &b
	}
	if docs, kerr := r.KYC(ctx, id); kerr != nil {
		return Detail{}, false, kerr
	} else {
		d.KYCDocuments = docs
	}
	if logs, lerr := r.VerificationHistory(ctx, id); lerr != nil {
		return Detail{}, false, lerr
	} else {
		d.VerificationLog = logs
	}
	if reqs, rerr := r.DocumentRequests(ctx, id); rerr != nil {
		return Detail{}, false, rerr
	} else {
		d.DocumentRequests = reqs
	}
	return d, true, nil
}

// Vendors returns every vendor (directory.stores row) owned by the account.
func (r *Repo) Vendors(ctx context.Context, sellerID string) ([]Vendor, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("sellers: database not configured")
	}
	rows, err := r.pool.Query(ctx, `
		select st.id, st.name, st.app::text, st.is_live, st.platform_fee_pct,
		       coalesce(st.seller_category_id,''), coalesce(st.seller_subcategory_id,''),
		       coalesce(c1.name,''), coalesce(c2.name,''), coalesce(st.fssai_number,''),
		       coalesce(st.fssai_cert_key,''), coalesce(st.fssai_cert_asset_id,''),
		       coalesce(st.drug_license_number,''), coalesce(st.drug_license_cert_key,''),
		       coalesce(st.drug_license_cert_asset_id,''),
		       coalesce(st.state_code,''), coalesce(s.district_code,''),
		       coalesce(st.address,''), coalesce(st.phone,''), coalesce(st.hours,''),
		       st.latitude, st.longitude,
		       coalesce(st.photo_keys,'{}'), coalesce(st.photo_asset_ids,'{}')
		  from directory.stores st
		  join sellers.sellers s on s.seller_id = st.seller_id
		  left join taxonomy.categories c1 on c1.id = st.seller_category_id
		  left join taxonomy.categories c2 on c2.id = st.seller_subcategory_id
		 where st.seller_id = $1
		 order by st.name`, sellerID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Vendor{}
	for rows.Next() {
		var v Vendor
		if err := rows.Scan(&v.StoreID, &v.Name, &v.App, &v.IsLive, &v.PlatformFeePct,
			&v.SellerCategoryID, &v.SellerSubCategoryID, &v.SellerCategoryName, &v.SellerSubCategoryName,
			&v.FSSAINumber, &v.FSSAICertKey, &v.FSSAICertAssetID,
			&v.DrugLicenseNumber, &v.DrugLicenseCertKey, &v.DrugLicenseCertAssetID,
			&v.StateCode, &v.DistrictCode, &v.Address, &v.Phone, &v.Hours,
			&v.Latitude, &v.Longitude, &v.PhotoKeys, &v.PhotoAssetIDs); err != nil {
			return nil, err
		}
		out = append(out, v)
	}
	return out, rows.Err()
}

// SaveCompliance persists a fresh compliance verdict on the account and appends each check to the
// append-only validation log. Used to revalidate after a payout/profile correction or at activation,
// so a stale FAILED cannot permanently block an application whose offending field was fixed.
func (r *Repo) SaveCompliance(ctx context.Context, sellerID string, report ComplianceReport) error {
	if r.pool == nil {
		return fmt.Errorf("sellers: database not configured")
	}
	status := report.Status
	if status == "" {
		status = CompliancePending
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, `
		update sellers.sellers
		   set compliance_status = $2, compliance_note = nullif($3,''), updated_at = now()
		 where seller_id = $1`, sellerID, status, report.Note); err != nil {
		return err
	}
	for _, c := range report.Checks {
		if _, err := tx.Exec(ctx, `
			insert into sellers.compliance_validations
			  (log_id, seller_id, check_type, subject_masked, status, source, reason)
			values ($1,$2,$3,$4,$5,$6,$7)`,
			"cvl-"+shortID(), sellerID, c.CheckType, c.SubjectMasked, c.Status, c.Source, c.Reason); err != nil {
			return err
		}
	}
	return tx.Commit(ctx)
}

// Create inserts an onboarding seller (status PENDING_REVIEW) and returns the new row.
func (r *Repo) Create(ctx context.Context, userID string, s Seller) (Seller, error) {
	return r.CreateExtended(ctx, userID, s, nil, nil, nil, nil, nil)
}

// CreateExtended inserts (or promotes) the account, payout account, KYC documents, its vendors and the
// compliance checks in one transaction. The account row carries no brand/fee/FSSAI: those live on each
// vendor row. userID links the application to the authenticated shopper for GET /sellers/me.
//
// Promotion, not duplication (0129): when an INQUIRY row already exists for the same contact phone or
// email — a merchant who enquired on the landing page and is now completing onboarding in the app —
// that SAME row becomes the application (status PENDING_REVIEW, source 'app'). The operator's
// call-back history (stage, claim) and the enquiry's shop photos survive, and the merchant does not
// appear twice in the seller list.
//
// photos claims the DRAFT shop-photo assets inside this transaction (nil disables claiming, e.g. in
// tests that pass no photos).
func (r *Repo) CreateExtended(ctx context.Context, userID string, s Seller, bank *BankAccount, docs []KycDocument, vendors []VendorSeed, checks []ComplianceCheck, photos contracts.PhotoClaimer) (result Seller, err error) {
	stage := "begin"
	defer func() {
		if err != nil {
			err = &sellerPersistenceError{stage: stage, err: err}
		}
	}()
	if r.pool == nil {
		return Seller{}, fmt.Errorf("sellers: database not configured")
	}
	stage = "begin"
	var otpAt any
	if s.OTPVerified != nil && *s.OTPVerified {
		if s.OTPVerifiedAt == "" {
			otpAt = time.Now().UTC()
		} else if t, err := time.Parse(time.RFC3339, s.OTPVerifiedAt); err == nil {
			otpAt = t
		}
	}
	if s.ComplianceStatus == "" {
		s.ComplianceStatus = CompliancePending
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return Seller{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	stage = "match_inquiry"

	// Is this merchant already an open web enquiry, or an application this account is resubmitting
	// after a rejection? Match on the owner account first, then the normalised phone / lower-cased
	// email — the same identity rules the old lead link used, now applied at the row level.
	existingID, inheritedPhotos, err := r.matchOpenInquiry(ctx, tx, s.ContactPhone, s.ContactEmail)
	if err != nil {
		return Seller{}, err
	}
	resuming := false
	if existingID == "" {
		existingID, inheritedPhotos, err = r.matchRejectedApplication(ctx, tx, userID, s.ContactPhone, s.ContactEmail)
		if err != nil {
			return Seller{}, err
		}
		resuming = existingID != ""
	}
	s.Source = "app"
	s.Status = "PENDING_REVIEW"

	stage = "write_seller"
	var created Seller
	if resuming {
		// The corrected application replaces the shops and documents that were under review before,
		// so the reviewer never sees a duplicate shop. A shop that already went live (a seller
		// rejected after activation) keeps its row and listings; only pending shops are replaced.
		// Past compliance checks stay in sellers.compliance_validations as history.
		for _, q := range []string{
			`delete from directory.stores where seller_id = $1 and is_live = false`,
			`delete from sellers.kyc_documents where seller_id = $1`,
		} {
			if _, derr := tx.Exec(ctx, q, existingID); derr != nil {
				return Seller{}, derr
			}
		}
		created, err = scanSeller(tx.QueryRow(ctx, `
			update sellers.sellers set
			  user_id = coalesce(nullif($2,''), user_id),
			  owner_name = $3, gstin = $4, pan = $5, address = $6,
			  phone = nullif($7,''), contact_email = $8, state_code = $9,
			  district_code = nullif($10,''), latitude = $11, longitude = $12,
			  otp_verified = $13, otp_verified_at = $14, status = 'PENDING_REVIEW'::seller_status,
			  source = 'app', rejection_reason = null,
			  terms_accepted_at = $15, terms_accepted_ip = $16, terms_accepted_account_id = $17,
			  partner_agreement_accepted_at = $18, partner_agreement_accepted_ip = $19,
			  partner_agreement_accepted_account_id = $20,
			  ip_license_granted_at = $21, ip_license_granted_ip = $22,
			  ip_license_granted_account_id = $23,
			  contract_tier = nullif($24,''), rate_card_version = nullif($25,''),
			  commission_pct = nullif($26,0), settlement_terms = nullif($27,''),
			  compliance_status = $28, compliance_note = nullif($29,''),
			  validated_at = $30, validated_by = nullif($31,''),
			  updated_at = now()
			 where seller_id = $1
			 returning `+sellerColumns,
			existingID, userID, s.OwnerName, s.GSTIN, s.PAN, s.BusinessAddress,
			s.ContactPhone, s.ContactEmail, s.StateCode, s.DistrictCode, s.Latitude, s.Longitude,
			s.OTPVerified, otpAt,
			timeOrNil(s.TermsAcceptedAt), nullIfEmpty(s.TermsAcceptedIP), nullIfEmpty(s.TermsAcceptedAccountID),
			timeOrNil(s.PartnerAgreementAcceptedAt), nullIfEmpty(s.PartnerAgreementAcceptedIP),
			nullIfEmpty(s.PartnerAgreementAcceptedAcct),
			timeOrNil(s.IPLicenseGrantedAt), nullIfEmpty(s.IPLicenseGrantedIP), nullIfEmpty(s.IPLicenseGrantedAccountID),
			s.ContractTier, s.RateCardVersion, s.CommissionPct, s.SettlementTerms,
			s.ComplianceStatus, s.ComplianceNote, timeOrNil(s.ValidatedAt), s.ValidatedBy))
	} else if existingID != "" {
		created, err = scanSeller(tx.QueryRow(ctx, `
			update sellers.sellers set
			  user_id = coalesce(nullif($2,''), user_id),
			  owner_name = $3, gstin = $4, pan = $5, address = $6,
			  phone = nullif($7,''), contact_email = $8, state_code = $9,
			  district_code = nullif($10,''), latitude = $11, longitude = $12,
			  otp_verified = $13, otp_verified_at = $14, status = 'PENDING_REVIEW'::seller_status,
			  source = 'app', rejection_reason = null, rejection_history = '[]'::jsonb,
			  terms_accepted_at = $15, terms_accepted_ip = $16, terms_accepted_account_id = $17,
			  partner_agreement_accepted_at = $18, partner_agreement_accepted_ip = $19,
			  partner_agreement_accepted_account_id = $20,
			  ip_license_granted_at = $21, ip_license_granted_ip = $22,
			  ip_license_granted_account_id = $23,
			  contract_tier = nullif($24,''), rate_card_version = nullif($25,''),
			  commission_pct = nullif($26,0), settlement_terms = nullif($27,''),
			  compliance_status = $28, compliance_note = nullif($29,''),
			  validated_at = $30, validated_by = nullif($31,''),
			  updated_at = now()
			 where seller_id = $1
			 returning `+sellerColumns,
			existingID, userID, s.OwnerName, s.GSTIN, s.PAN, s.BusinessAddress,
			s.ContactPhone, s.ContactEmail, s.StateCode, s.DistrictCode, s.Latitude, s.Longitude,
			s.OTPVerified, otpAt,
			timeOrNil(s.TermsAcceptedAt), nullIfEmpty(s.TermsAcceptedIP), nullIfEmpty(s.TermsAcceptedAccountID),
			timeOrNil(s.PartnerAgreementAcceptedAt), nullIfEmpty(s.PartnerAgreementAcceptedIP),
			nullIfEmpty(s.PartnerAgreementAcceptedAcct),
			timeOrNil(s.IPLicenseGrantedAt), nullIfEmpty(s.IPLicenseGrantedIP), nullIfEmpty(s.IPLicenseGrantedAccountID),
			s.ContractTier, s.RateCardVersion, s.CommissionPct, s.SettlementTerms,
			s.ComplianceStatus, s.ComplianceNote, timeOrNil(s.ValidatedAt), s.ValidatedBy))
	} else {
		s.SellerID = "sel-" + shortID()
		created, err = scanSeller(tx.QueryRow(ctx, `
			insert into sellers.sellers
			  (seller_id, user_id, owner_name, gstin, pan, address, phone, contact_email,
			   state_code, district_code,
			   otp_verified, otp_verified_at, latitude, longitude,
			   terms_accepted_at, terms_accepted_ip, terms_accepted_account_id,
			   partner_agreement_accepted_at, partner_agreement_accepted_ip,
			   partner_agreement_accepted_account_id,
			   ip_license_granted_at, ip_license_granted_ip, ip_license_granted_account_id,
			   contract_tier, rate_card_version, commission_pct, settlement_terms,
			   compliance_status, compliance_note, validated_at, validated_by, status, source)
			values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,
			        $16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,
			        'PENDING_REVIEW'::seller_status,'app')
			returning `+sellerColumns,
			s.SellerID, nullIfEmpty(userID), s.OwnerName, s.GSTIN, s.PAN, s.BusinessAddress,
			nullIfEmpty(s.ContactPhone), s.ContactEmail, s.StateCode, nullIfEmpty(s.DistrictCode),
			s.OTPVerified, otpAt, s.Latitude, s.Longitude,
			timeOrNil(s.TermsAcceptedAt), nullIfEmpty(s.TermsAcceptedIP), nullIfEmpty(s.TermsAcceptedAccountID),
			timeOrNil(s.PartnerAgreementAcceptedAt), nullIfEmpty(s.PartnerAgreementAcceptedIP),
			nullIfEmpty(s.PartnerAgreementAcceptedAcct),
			timeOrNil(s.IPLicenseGrantedAt), nullIfEmpty(s.IPLicenseGrantedIP), nullIfEmpty(s.IPLicenseGrantedAccountID),
			nullIfEmpty(s.ContractTier), nullIfEmpty(s.RateCardVersion), nullIfZero(s.CommissionPct),
			nullIfEmpty(s.SettlementTerms), s.ComplianceStatus, nullIfEmpty(s.ComplianceNote),
			timeOrNil(s.ValidatedAt), nullIfEmpty(s.ValidatedBy)))
	}
	if err != nil {
		// The only unique constraint this write can hit is the contact-email index
		// (seller_id is a random slug); surface it as a typed error so the handler returns 409.
		if isUniqueViolation(err) {
			return Seller{}, ErrEmailTaken
		}
		return Seller{}, err
	}
	stage = "write_compliance"
	for _, c := range checks {
		if _, err := tx.Exec(ctx, `
			insert into sellers.compliance_validations
			  (log_id, seller_id, check_type, subject_masked, status, source, reason)
			values ($1,$2,$3,$4,$5,$6,$7)`,
			"cvl-"+shortID(), created.SellerID, c.CheckType, c.SubjectMasked, c.Status, c.Source, c.Reason); err != nil {
			return Seller{}, err
		}
	}
	if bank != nil {
		stage = "write_bank"
		bank.SellerID = created.SellerID
		if _, err := upsertBank(ctx, tx, *bank); err != nil {
			return Seller{}, err
		}
	}
	stage = "write_kyc"
	for i := range docs {
		docs[i].SellerID = created.SellerID
		if _, err := insertKYC(ctx, tx, docs[i]); err != nil {
			return Seller{}, err
		}
	}
	for _, v := range vendors {
		stage = "claim_shop_photos"
		fee := v.PlatformFeePct
		if fee == 0 {
			fee = 10
		}
		// Shop-front gallery: the vendor's own photos win; a merchant who enquired first and now
		// applies without re-attaching keeps the photos the enquiry already had.
		photoIDs := make([]string, 0, len(v.ShopPhotos))
		for _, p := range v.ShopPhotos {
			photoIDs = append(photoIDs, p.AssetID)
		}
		var photoKeys = make([]string, 0, len(v.ShopPhotos))
		if len(photoIDs) > 0 {
			photoKeys, err = claimShopPhotos(ctx, tx, photos, photoIDs, created.SellerID)
			if err != nil {
				return Seller{}, err
			}
		} else if len(inheritedPhotos) > 0 && len(vendors) == 1 {
			// Only a single-vendor application can inherit the enquiry gallery unambiguously.
			for _, p := range inheritedPhotos {
				photoIDs = append(photoIDs, p.AssetID)
				photoKeys = append(photoKeys, p.Key)
			}
		}
		stage = "write_store"
		if _, err := tx.Exec(ctx, `
			insert into directory.stores
			  (id, app, name, seller_id, state_code, address, phone, hours, open_time, close_time, latitude, longitude,
			   platform_fee_pct, seller_category_id, seller_subcategory_id, fssai_number, fssai_cert_key, fssai_cert_asset_id,
			   drug_license_number, drug_license_cert_key, drug_license_cert_asset_id,
			   bank_name, bank_account_number, bank_ifsc, bank_beneficiary_name, is_live,
			   photo_keys, photo_asset_ids)
			values ($1, $2::app_brand, $3, $4, nullif($5,''), nullif($6,''), nullif($7,''), nullif($8,''), $9, $10,
			        $11, $12, $13, nullif($14,''), nullif($15,''), $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, false,
			        $26, $27)`,
			"store-"+shortID(), v.App, v.Name, created.SellerID, v.StateCode, v.Address, v.Phone, v.Hours,
			defaultClock(v.OpenTime, "09:00"), defaultClock(v.CloseTime, "21:00"),
			v.Latitude, v.Longitude, fee, v.SellerCategoryID, v.SellerSubCategoryID, v.FSSAINumber, v.FSSAICertKey, v.FSSAICertAssetID,
			v.DrugLicenseNumber, v.DrugLicenseCertKey, v.DrugLicenseCertAssetID,
			v.BankName, v.BankAccountNumber, v.BankIFSC, v.BankBeneficiary,
			photoKeys, photoIDs); err != nil {
			return Seller{}, err
		}
	}
	// The create response carries the same vendor rollup as GET /sellers/me. The INSERT ... RETURNING
	// above has no join, so re-read once the vendor stores exist (inside the same tx, so they are
	// visible). A re-read failure is non-fatal: the application was already written and the base row
	// is a valid response, so we keep it rather than rolling back a successful submission.
	if enriched, rerr := scanSellerWithVendors(tx.QueryRow(ctx, sellerSelectWithVendors+` where s.seller_id = $1`, created.SellerID)); rerr == nil {
		created = enriched
	}
	stage = "commit"
	if err := tx.Commit(ctx); err != nil {
		return Seller{}, err
	}
	return created, nil
}

// defaultClock keeps a collected shop clock, falling back to the schema default when the caller
// sent none (older app builds do not collect hours).
func defaultClock(clock, fallback string) string {
	if clock == "" {
		return fallback
	}
	return clock
}

// AddVendor registers one more shop on an existing seller account (0192). The account itself is left
// untouched — its KYC, bank and agreements were reviewed with the account — and the new
// directory.stores row is written as approval_status = PENDING_REVIEW, is_live = false, so shops that
// are already live keep selling while Super Admin reviews this one. A shop for a Mart root the seller
// already holds (pending or active) is ErrShopCategoryExists: another category means another root.
func (r *Repo) AddVendor(ctx context.Context, sellerID string, v VendorSeed, photos contracts.PhotoClaimer) (Seller, error) {
	if r.pool == nil {
		return Seller{}, fmt.Errorf("sellers: database not configured")
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return Seller{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if v.SellerCategoryID != "" {
		var dup bool
		if err := tx.QueryRow(ctx, `
			select exists(select 1 from directory.stores
			               where seller_id = $1 and app::text = $2 and seller_category_id = $3
			                 and approval_status in ('PENDING_REVIEW','ACTIVE'))`,
			sellerID, v.App, v.SellerCategoryID).Scan(&dup); err != nil {
			return Seller{}, err
		}
		if dup {
			return Seller{}, ErrShopCategoryExists
		}
	}

	photoIDs := make([]string, 0, len(v.ShopPhotos))
	for _, p := range v.ShopPhotos {
		photoIDs = append(photoIDs, p.AssetID)
	}
	photoKeys, err := claimShopPhotos(ctx, tx, photos, photoIDs, sellerID)
	if err != nil {
		return Seller{}, err
	}

	fee := v.PlatformFeePct
	if fee == 0 {
		fee = 10
	}
	if _, err := tx.Exec(ctx, `
		insert into directory.stores
		  (id, app, name, seller_id, state_code, address, phone, hours, open_time, close_time, latitude, longitude,
		   platform_fee_pct, seller_category_id, seller_subcategory_id, fssai_number, fssai_cert_key, fssai_cert_asset_id,
		   drug_license_number, drug_license_cert_key, drug_license_cert_asset_id,
		   bank_name, bank_account_number, bank_ifsc, bank_beneficiary_name, is_live,
		   photo_keys, photo_asset_ids, approval_status)
		values ($1, $2::app_brand, $3, $4, nullif($5,''), nullif($6,''), nullif($7,''), nullif($8,''), $9, $10, $11, $12, $13, nullif($14,''), nullif($15,''), $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, false, $26, $27, 'PENDING_REVIEW'::seller_status)`,
		"store-"+shortID(), v.App, v.Name, sellerID, v.StateCode, v.Address, v.Phone, v.Hours,
		defaultClock(v.OpenTime, "09:00"), defaultClock(v.CloseTime, "21:00"),
		v.Latitude, v.Longitude, fee, v.SellerCategoryID, v.SellerSubCategoryID, v.FSSAINumber, v.FSSAICertKey, v.FSSAICertAssetID,
		v.DrugLicenseNumber, v.DrugLicenseCertKey, v.DrugLicenseCertAssetID,
		v.BankName, v.BankAccountNumber, v.BankIFSC, v.BankBeneficiary,
		photoKeys, photoIDs); err != nil {
		return Seller{}, err
	}

	// Same rollup as GET /sellers/me: the response carries every shop, so the app can show the new one
	// next to the ones already approved. Read inside the tx so the just-inserted store is visible.
	shop, err := scanSellerWithVendors(tx.QueryRow(ctx, sellerSelectWithVendors+` where s.seller_id = $1`, sellerID))
	if err != nil {
		return Seller{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return Seller{}, err
	}
	return shop, nil
}

// matchOpenInquiry finds an INQUIRY row this merchant already owns, by contact phone or email. It
// returns its seller id and any shop photos it carries, so an app application promotes the enquiry
// instead of duplicating it (0129). No match is the normal case.
func (r *Repo) matchOpenInquiry(ctx context.Context, q contracts.Querier, phone, email string) (string, []ShopPhoto, error) {
	if phone == "" && email == "" {
		return "", nil, nil
	}
	var (
		id     string
		photos []byte
	)
	err := q.QueryRow(ctx, `
		select seller_id, shop_photos from sellers.sellers
		 where status = 'INQUIRY'
		   and ((nullif($1,'') is not null and phone = $1)
		     or (nullif($2,'') is not null and lower(contact_email) = lower($2)))
		 order by created_at desc limit 1`, phone, email).Scan(&id, &photos)
	if err != nil {
		if isNoRows(err) {
			return "", nil, nil
		}
		return "", nil, err
	}
	return id, decodeShopPhotos(photos), nil
}

// matchRejectedApplication finds a rejected application this account is resubmitting, by owner
// account (the customer-app user) or by contact phone/email. Resubmitting rewrites that row instead
// of inserting a second application, which the contact-email unique index would refuse.
func (r *Repo) matchRejectedApplication(ctx context.Context, q contracts.Querier, userID, phone, email string) (string, []ShopPhoto, error) {
	if userID == "" && phone == "" && email == "" {
		return "", nil, nil
	}
	var (
		id     string
		photos []byte
	)
	err := q.QueryRow(ctx, `
		select seller_id, shop_photos from sellers.sellers
		 where status = 'REJECTED'
		   and ((nullif($1,'') is not null and user_id = $1)
		     or (nullif($2,'') is not null and phone = $2)
		     or (nullif($3,'') is not null and lower(contact_email) = lower($3)))
		 order by updated_at desc limit 1`, userID, phone, email).Scan(&id, &photos)
	if err != nil {
		if isNoRows(err) {
			return "", nil, nil
		}
		return "", nil, err
	}
	return id, decodeShopPhotos(photos), nil
}

// SetStatus changes a seller's moderation status. Returns ok=false when the seller is absent.
// Approving clears the rejection trail (clean state), per the product rule.
// SetStatus changes a seller's moderation status. A non-empty reason is persisted only for a
// REJECTED transition (reason + rejection-history entry, mirroring Reject); ACTIVE clears the
// rejection trail. The reason is always carried into the handler's audit entry.
func (r *Repo) SetStatus(ctx context.Context, id, status, reason, actorID string) (Seller, bool, error) {
	if r.pool == nil {
		return Seller{}, false, fmt.Errorf("sellers: database not configured")
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return Seller{}, false, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	s, err := scanSeller(tx.QueryRow(ctx, `
		update sellers.sellers set status = $2::seller_status,
		       rejection_reason = case
		         when $2::seller_status = 'ACTIVE'::seller_status then null
		         when $2::seller_status = 'REJECTED'::seller_status and $3::text <> '' then $3::text
		         else rejection_reason end,
		       rejection_history = case
		         when $2::seller_status = 'ACTIVE'::seller_status then '[]'::jsonb
		         when $2::seller_status = 'REJECTED'::seller_status and $3::text <> '' then
		           rejection_history || jsonb_build_object('reason', $3::text, 'adminId', $4::text, 'createdAt', now())
		         else rejection_history end
		 where seller_id = $1
		 returning `+sellerColumns, id, status, reason, actorID))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return Seller{}, false, nil
		}
		return Seller{}, false, err
	}
	if status == "ACTIVE" {
		if _, err := tx.Exec(ctx, `delete from sellers.seller_request_history where seller_id=$1`, id); err != nil {
			return Seller{}, false, err
		}
	}
	// The verdict cascades to the account's shops (0192): approving publishes every shop at once (no
	// dead manual toggle between "seller approved" and "shop live"), and suspending/rejecting stops
	// selling without losing the approval trail. A shop added later keeps PENDING_REVIEW until the
	// Super Admin approves that shop on its own.
	switch status {
	case "ACTIVE":
		if _, err := tx.Exec(ctx, `
			update directory.stores set approval_status = 'ACTIVE'::seller_status, is_live = true, updated_at = now()
			 where seller_id = $1`, id); err != nil {
			return Seller{}, false, err
		}
	case "SUSPENDED", "REJECTED":
		if _, err := tx.Exec(ctx, `
			update directory.stores set approval_status = $2::seller_status, is_live = false, updated_at = now()
			 where seller_id = $1`, id, status); err != nil {
			return Seller{}, false, err
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return Seller{}, false, err
	}
	return s, true, nil
}

// StoreApplicationUpdate is the Super Admin adjustment of one shop's review (0192): the Mart category
// binding it was submitted with, and/or the per-shop verdict.
type StoreApplicationUpdate struct {
	SellerCategoryID    *string
	SellerSubCategoryID *string
	ApprovalStatus      string
}

// StoreApp returns the app brand of one shop owned by sellerID, so an admin review validates the
// category binding against the shop's own brand. ok=false when the shop is not the seller's.
func (r *Repo) StoreApp(ctx context.Context, sellerID, storeID string) (string, bool, error) {
	if r.pool == nil {
		return "", false, fmt.Errorf("sellers: database not configured")
	}
	var app string
	err := r.pool.QueryRow(ctx,
		`select app::text from directory.stores where id = $1 and seller_id = $2`, storeID, sellerID).Scan(&app)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", false, nil
	}
	if err != nil {
		return "", false, err
	}
	return app, true, nil
}

// UpdateStoreApplication lets Super Admin fix or approve one shop of a seller account without touching
// the account or its other shops. Approving sets is_live so the shop sells immediately; a pending or
// rejected verdict unpublishes it. Returns ok=false when the shop does not belong to the seller.
func (r *Repo) UpdateStoreApplication(ctx context.Context, sellerID, storeID string, in StoreApplicationUpdate) (Seller, bool, error) {
	if r.pool == nil {
		return Seller{}, false, fmt.Errorf("sellers: database not configured")
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return Seller{}, false, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	tag, err := tx.Exec(ctx, `
		update directory.stores set
		       seller_category_id = coalesce($3, seller_category_id),
		       seller_subcategory_id = case when $3 is not null then $4 else seller_subcategory_id end,
		       approval_status = coalesce(nullif($5,'')::seller_status, approval_status),
		       is_live = case when nullif($5,'') = 'ACTIVE' then true
		                      when nullif($5,'') is not null then false
		                      else is_live end,
		       updated_at = now()
		 where id = $1 and seller_id = $2`, storeID, sellerID, in.SellerCategoryID, in.SellerSubCategoryID, in.ApprovalStatus)
	if err != nil {
		return Seller{}, false, err
	}
	if tag.RowsAffected() == 0 {
		return Seller{}, false, nil
	}
	s, err := scanSellerWithVendors(tx.QueryRow(ctx, sellerSelectWithVendors+` where s.seller_id = $1`, sellerID))
	if err != nil {
		return Seller{}, false, err
	}
	if err := tx.Commit(ctx); err != nil {
		return Seller{}, false, err
	}
	return s, true, nil
}

// UpdateStorePlatformFee applies a fee to one vendor shop owned by sellerID.
func (r *Repo) UpdateStorePlatformFee(ctx context.Context, sellerID, storeID string, pct int) (bool, error) {
	if r.pool == nil {
		return false, fmt.Errorf("sellers: database not configured")
	}
	tag, err := r.pool.Exec(ctx, `
		update directory.stores set platform_fee_pct = $3, updated_at = now()
		 where id = $1 and seller_id = $2`, storeID, sellerID, pct)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() > 0, nil
}

// VerifyDoc marks one KYC document verified and appends an immutable verification log row.
func (r *Repo) VerifyDoc(ctx context.Context, id, docType, verifiedBy, notes string) (bool, error) {
	if r.pool == nil {
		return false, fmt.Errorf("sellers: database not configured")
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return false, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	tag, err := tx.Exec(ctx, `
		update sellers.kyc_documents set verified = true
		 where seller_id = $1 and doc_type = $2::kyc_doc_type`, id, docType)
	if err != nil {
		return false, err
	}
	if tag.RowsAffected() == 0 {
		return false, nil
	}
	if _, err := tx.Exec(ctx, `
		insert into sellers.kyc_verification_log (log_id, seller_id, doc_type, verified_by, notes)
		values ($1,$2,$3::kyc_doc_type,$4,$5)`,
		"kyclog-"+shortID(), id, docType, verifiedBy, notes); err != nil {
		return false, err
	}
	return true, tx.Commit(ctx)
}

// Reject marks an application REJECTED and appends the reason to its rejection history.
func (r *Repo) Reject(ctx context.Context, id, reason, adminID string) (Seller, bool, error) {
	if r.pool == nil {
		return Seller{}, false, fmt.Errorf("sellers: database not configured")
	}
	s, err := scanSeller(r.pool.QueryRow(ctx, `
		update sellers.sellers set
		  status = 'REJECTED',
		  rejection_reason = $2,
		  rejection_history = rejection_history || jsonb_build_array(
		    jsonb_build_object('reason', $2::text, 'adminId', $3::text, 'createdAt', now()))
		 where seller_id = $1
		 returning `+sellerColumns, id, reason, adminID))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return Seller{}, false, nil
		}
		return Seller{}, false, err
	}
	return s, true, nil
}

// EditRequest updates a REJECTED application, records changed fields and resets it to PENDING_REVIEW.
func (r *Repo) EditRequest(ctx context.Context, id string, next Seller, bank *BankAccount, docs []KycDocument, actorID string) (Seller, []RequestHistoryEntry, error) {
	if r.pool == nil {
		return Seller{}, nil, fmt.Errorf("sellers: database not configured")
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return Seller{}, nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	before, err := scanSeller(tx.QueryRow(ctx, sellerSelect+` where seller_id=$1 for update`, id))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return Seller{}, nil, ErrNotEditable
		}
		return Seller{}, nil, err
	}
	if before.Status != "REJECTED" {
		return Seller{}, nil, ErrNotEditable
	}

	after, err := scanSeller(tx.QueryRow(ctx, `
		update sellers.sellers set
		  owner_name=$2, gstin=$3, pan=$4,
		  address=$5, phone=$6, contact_email=$7, state_code=$8, district_code=$9,
		  latitude=coalesce($10, latitude), longitude=coalesce($11, longitude),
		  status='PENDING_REVIEW', rejection_reason=null
		 where seller_id=$1
		 returning `+sellerColumns,
		id, next.OwnerName, next.GSTIN, next.PAN,
		next.BusinessAddress, nullIfEmpty(next.ContactPhone), next.ContactEmail, next.StateCode,
		nullIfEmpty(next.DistrictCode), next.Latitude, next.Longitude))
	if err != nil {
		if isUniqueViolation(err) {
			return Seller{}, nil, ErrEmailTaken
		}
		return Seller{}, nil, err
	}
	if bank != nil {
		bank.SellerID = id
		if _, err := upsertBank(ctx, tx, *bank); err != nil {
			return Seller{}, nil, err
		}
	}
	for i := range docs {
		docs[i].SellerID = id
		tag, err := tx.Exec(ctx, `
			update sellers.kyc_documents
			   set file_key = $3, asset_id = nullif($4,''), verified = false
			 where seller_id = $1 and doc_type = $2::kyc_doc_type`,
			id, docs[i].DocType, docs[i].FileKey, docs[i].AssetID)
		if err != nil {
			return Seller{}, nil, err
		}
		if tag.RowsAffected() == 0 {
			if _, err := insertKYC(ctx, tx, docs[i]); err != nil {
				return Seller{}, nil, err
			}
		}
	}

	changes := diffFields(before, after)
	entries := make([]RequestHistoryEntry, 0, len(changes))
	for _, c := range changes {
		h := RequestHistoryEntry{
			HistoryID: "reqhist-" + shortID(), SellerID: id, FieldName: c.field,
			OldValue: c.oldValue, NewValue: c.newValue, ChangedBy: actorID,
		}
		var changedAt time.Time
		if err := tx.QueryRow(ctx, `
			insert into sellers.seller_request_history
			  (history_id, seller_id, field_name, old_value, new_value, changed_by)
			values ($1,$2,$3,$4,$5,$6)
			returning changed_at`,
			h.HistoryID, h.SellerID, h.FieldName, h.OldValue, h.NewValue, h.ChangedBy).
			Scan(&changedAt); err != nil {
			return Seller{}, nil, err
		}
		h.ChangedAt = changedAt.UTC().Format(time.RFC3339)
		entries = append(entries, h)
	}
	if err := tx.Commit(ctx); err != nil {
		return Seller{}, nil, err
	}
	return after, entries, nil
}

type fieldChange struct {
	field    string
	oldValue string
	newValue string
}

func diffFields(before, after Seller) []fieldChange {
	pairs := []struct {
		name string
		old  string
		new  string
	}{
		{"ownerName", before.OwnerName, after.OwnerName},
		{"gstin", before.GSTIN, after.GSTIN},
		{"pan", before.PAN, after.PAN},
		{"businessAddress", before.BusinessAddress, after.BusinessAddress},
		{"contactPhone", before.ContactPhone, after.ContactPhone},
		{"contactEmail", before.ContactEmail, after.ContactEmail},
		{"stateCode", before.StateCode, after.StateCode},
		{"districtCode", before.DistrictCode, after.DistrictCode},
	}
	out := []fieldChange{}
	for _, p := range pairs {
		if p.old != p.new {
			out = append(out, fieldChange{field: p.name, oldValue: p.old, newValue: p.new})
		}
	}
	return out
}

// KYC returns a seller's documents, newest first.
func (r *Repo) KYC(ctx context.Context, sellerID string) ([]KycDocument, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("sellers: database not configured")
	}
	rows, err := r.pool.Query(ctx, `
		select kyc_id, seller_id, doc_type::text, file_key, coalesce(asset_id,''), verified, uploaded_at
		  from sellers.kyc_documents where seller_id = $1 order by uploaded_at desc`, sellerID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []KycDocument{}
	for rows.Next() {
		var (
			d          KycDocument
			uploadedAt time.Time
		)
		if err := rows.Scan(&d.KycID, &d.SellerID, &d.DocType, &d.FileKey, &d.AssetID, &d.Verified, &uploadedAt); err != nil {
			return nil, err
		}
		d.UploadedAt = uploadedAt.UTC().Format(time.RFC3339)
		out = append(out, d)
	}
	return out, rows.Err()
}

// VerificationHistory returns the manual verification log, newest first.
func (r *Repo) VerificationHistory(ctx context.Context, sellerID string) ([]VerificationLog, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("sellers: database not configured")
	}
	rows, err := r.pool.Query(ctx, `
		select log_id, seller_id, doc_type::text, verified_by, verified_at, notes
		  from sellers.kyc_verification_log where seller_id=$1 order by verified_at desc`, sellerID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []VerificationLog{}
	for rows.Next() {
		var (
			l  VerificationLog
			at time.Time
		)
		if err := rows.Scan(&l.LogID, &l.SellerID, &l.DocType, &l.VerifiedBy, &at, &l.Notes); err != nil {
			return nil, err
		}
		l.VerifiedAt = at.UTC().Format(time.RFC3339)
		out = append(out, l)
	}
	return out, rows.Err()
}

// AddKYC records a KYC document (a private R2 object key, never a URL). It is insert-only: the
// document trail keeps every upload, so replacing a document is a new row plus a verify of the new
// one. Use ReplaceKYC for the "re-upload over the current document" admin action.
func (r *Repo) AddKYC(ctx context.Context, d KycDocument) (KycDocument, error) {
	if r.pool == nil {
		return KycDocument{}, fmt.Errorf("sellers: database not configured")
	}
	return insertKYC(ctx, r.pool, d)
}

// ReplaceKYC overwrites the seller's current document of docType with a new upload and clears its
// verification: a replaced document must be re-verified, never silently inherit the old approval.
// The previous row is deleted (one row per seller+doc type) and the replacement is written; both
// happen in one transaction so a failure leaves the old document in place.
func (r *Repo) ReplaceKYC(ctx context.Context, d KycDocument) (KycDocument, error) {
	if r.pool == nil {
		return KycDocument{}, fmt.Errorf("sellers: database not configured")
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return KycDocument{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, `
		delete from sellers.kyc_documents where seller_id = $1 and doc_type = $2::kyc_doc_type`,
		d.SellerID, d.DocType); err != nil {
		return KycDocument{}, err
	}
	doc, err := insertKYC(ctx, tx, d)
	if err != nil {
		return KycDocument{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return KycDocument{}, err
	}
	return doc, nil
}

type execQuerier interface {
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

func insertKYC(ctx context.Context, q execQuerier, d KycDocument) (KycDocument, error) {
	d.KycID = "kyc-" + shortID()
	var uploadedAt time.Time
	err := q.QueryRow(ctx, `
		insert into sellers.kyc_documents (kyc_id, seller_id, doc_type, file_key, asset_id)
		values ($1,$2,$3::kyc_doc_type,$4,$5)
		returning verified, uploaded_at`, d.KycID, d.SellerID, d.DocType, d.FileKey, nullIfEmpty(d.AssetID)).
		Scan(&d.Verified, &uploadedAt)
	if err != nil {
		return KycDocument{}, err
	}
	d.UploadedAt = uploadedAt.UTC().Format(time.RFC3339)
	return d, nil
}

// documentRequestColumns is the shared projection for sellers.document_requests reads.
const documentRequestColumns = `request_id, seller_id, doc_type::text, status, note, requested_by, requested_at, fulfilled_at, coalesce(store_id,'')`

// scanDocumentRequest fills one row from documentRequestColumns.
func scanDocumentRequest(row pgx.Row) (DocumentRequest, error) {
	var (
		d           DocumentRequest
		requestedAt time.Time
		fulfilledAt *time.Time
	)
	if err := row.Scan(&d.RequestID, &d.SellerID, &d.DocType, &d.Status, &d.Note, &d.RequestedBy,
		&requestedAt, &fulfilledAt, &d.StoreID); err != nil {
		return DocumentRequest{}, err
	}
	d.RequestedAt = requestedAt.UTC().Format(time.RFC3339)
	if fulfilledAt != nil {
		d.FulfilledAt = fulfilledAt.UTC().Format(time.RFC3339)
	}
	return d, nil
}

// DocumentRequests returns every document request for a seller, newest first (all statuses).
func (r *Repo) DocumentRequests(ctx context.Context, sellerID string) ([]DocumentRequest, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("sellers: database not configured")
	}
	rows, err := r.pool.Query(ctx, `
		select `+documentRequestColumns+`
		  from sellers.document_requests where seller_id = $1
		 order by requested_at desc`, sellerID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []DocumentRequest{}
	for rows.Next() {
		d, err := scanDocumentRequest(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, d)
	}
	return out, rows.Err()
}

// PendingDocumentRequests returns the seller's still-open asks (what the applicant must upload).
func (r *Repo) PendingDocumentRequests(ctx context.Context, sellerID string) ([]DocumentRequest, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("sellers: database not configured")
	}
	rows, err := r.pool.Query(ctx, `
		select `+documentRequestColumns+`
		  from sellers.document_requests
		 where seller_id = $1 and status = 'PENDING'
		 order by requested_at desc`, sellerID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []DocumentRequest{}
	for rows.Next() {
		d, err := scanDocumentRequest(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, d)
	}
	return out, rows.Err()
}

// CreateDocumentRequest records (or refreshes) the admin ask for one KYC document. The partial unique
// index means a second request for the same seller+doc_type updates the open row instead of queuing a
// duplicate, so repeated taps are idempotent. storeID is only meaningful for SHOP_PHOTO requests
// (which shop the photos belong to).
func (r *Repo) CreateDocumentRequest(ctx context.Context, sellerID, docType, note, requestedBy, storeID string) (DocumentRequest, error) {
	if r.pool == nil {
		return DocumentRequest{}, fmt.Errorf("sellers: database not configured")
	}
	id := "dreq-" + shortID()
	return scanDocumentRequest(r.pool.QueryRow(ctx, `
		insert into sellers.document_requests (request_id, seller_id, doc_type, note, requested_by, store_id)
		values ($1,$2,$3::kyc_doc_type,$4,$5,$6)
		on conflict (seller_id, doc_type) where status = 'PENDING'
		do update set note = excluded.note, requested_by = excluded.requested_by,
		              requested_at = now(), store_id = excluded.store_id
		returning `+documentRequestColumns,
		id, sellerID, docType, note, requestedBy, storeID))
}

// FulfillDocumentRequest consumes a PENDING request: the seller-supplied upload replaces (or adds) the
// KYC document of that type, unverified so it re-enters review, and the request is marked FULFILLED in
// the same transaction. Returns pgx.ErrNoRows when the request does not belong to this seller or is no
// longer pending.
func (r *Repo) FulfillDocumentRequest(ctx context.Context, requestID, sellerID, fileKey, assetID string) (DocumentRequest, error) {
	if r.pool == nil {
		return DocumentRequest{}, fmt.Errorf("sellers: database not configured")
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return DocumentRequest{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	d, err := scanDocumentRequest(tx.QueryRow(ctx, `
		select `+documentRequestColumns+`
		  from sellers.document_requests
		 where request_id = $1 and seller_id = $2 and status = 'PENDING'
		 for update`, requestID, sellerID))
	if err != nil {
		return DocumentRequest{}, err
	}
	var fulfilledKycID any
	if d.DocType == "SHOP_PHOTO" {
		// A shop-photo ask appends the new upload to the target shop's gallery, not the KYC set.
		storeID := d.StoreID
		if storeID == "" {
			if err := tx.QueryRow(ctx, `
				select id from directory.stores where seller_id = $1
				 order by created_at limit 1`, sellerID).Scan(&storeID); err != nil {
				return DocumentRequest{}, err
			}
		}
		tag, err := tx.Exec(ctx, `
			update directory.stores
			   set photo_keys = array_append(photo_keys, $2),
			       photo_asset_ids = array_append(photo_asset_ids, $3)
			 where id = $1 and seller_id = $4`, storeID, fileKey, assetID, sellerID)
		if err != nil {
			return DocumentRequest{}, err
		}
		if tag.RowsAffected() == 0 {
			return DocumentRequest{}, pgx.ErrNoRows
		}
	} else {
		if _, err := tx.Exec(ctx, `
			delete from sellers.kyc_documents where seller_id = $1 and doc_type = $2::kyc_doc_type`,
			sellerID, d.DocType); err != nil {
			return DocumentRequest{}, err
		}
		doc, err := insertKYC(ctx, tx, KycDocument{
			SellerID: sellerID, DocType: d.DocType, FileKey: fileKey, AssetID: assetID,
		})
		if err != nil {
			return DocumentRequest{}, err
		}
		fulfilledKycID = doc.KycID
		// A licence lives on two rows: sellers.kyc_documents is the audit/KYC history, while the admin
		// review card renders the file from the shop row (directory.stores.*_cert_*). Writing only the
		// KYC row made a fulfilled re-upload invisible — the card kept saying no certificate was
		// uploaded. Both writes share this transaction so they can never diverge.
		if err := syncLicenceStore(ctx, tx, sellerID, d.StoreID, d.DocType, fileKey, assetID); err != nil {
			return DocumentRequest{}, err
		}
	}
	if _, err := tx.Exec(ctx, `
		update sellers.document_requests
		   set status = 'FULFILLED', fulfilled_at = now(), fulfilled_kyc_id = $2
		 where request_id = $1`, requestID, fulfilledKycID); err != nil {
		return DocumentRequest{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return DocumentRequest{}, err
	}
	d.Status = "FULFILLED"
	d.FulfilledAt = time.Now().UTC().Format(time.RFC3339)
	return d, nil
}

// licenceDocApp is the shop brand a per-shop licence document class belongs to. MART's registration
// certificate is stored in the fssai_* pair (0068 keeps its number in fssai_number), so SHOP_LICENSE
// targets a MART shop; the empty result means the document is not a shop licence.
func licenceDocApp(docType string) string {
	switch docType {
	case "FSSAI":
		return "FOOD"
	case "SHOP_LICENSE":
		return "MART"
	case "DRUG_LICENSE":
		return "PHARMA"
	}
	return ""
}

// syncLicenceStore copies a fulfilled licence onto the shop row the review card reads. When the request
// named no shop (an account-level KYC ask), it falls back to the seller's first shop of the document's
// brand; a shop id that belongs to another seller matches no row and returns pgx.ErrNoRows so the whole
// fulfilment rolls back instead of leaving KYC history that the reviewer cannot see.
func syncLicenceStore(ctx context.Context, tx pgx.Tx, sellerID, storeID, docType, fileKey, assetID string) error {
	app := licenceDocApp(docType)
	if app == "" {
		return nil
	}
	if storeID == "" {
		if err := tx.QueryRow(ctx, `
			select id from directory.stores
			 where seller_id = $1 and app = $2
			 order by created_at limit 1`, sellerID, app).Scan(&storeID); err != nil {
			return err
		}
	}
	var tag pgconn.CommandTag
	var err error
	if docType == "DRUG_LICENSE" {
		tag, err = tx.Exec(ctx, `
			update directory.stores
			   set drug_license_cert_key = $2, drug_license_cert_asset_id = $3
			 where id = $1 and seller_id = $4`, storeID, fileKey, assetID, sellerID)
	} else {
		tag, err = tx.Exec(ctx, `
			update directory.stores
			   set fssai_cert_key = $2, fssai_cert_asset_id = $3
			 where id = $1 and seller_id = $4`, storeID, fileKey, assetID, sellerID)
	}
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return pgx.ErrNoRows
	}
	return nil
}

// SellerActivity returns recent seller-onboarding events (new applications, uploaded KYC documents,
// fulfilled document requests), newest first, scoped to one district or (when districtCode is empty)
// one state. Pass both empty for the super admin's cross-platform view.
func (r *Repo) SellerActivity(ctx context.Context, districtCode, stateCode string, limit int) ([]SellerActivity, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("sellers: database not configured")
	}
	districtCode = strings.ToUpper(strings.TrimSpace(districtCode))
	stateCode = strings.ToUpper(strings.TrimSpace(stateCode))
	if limit <= 0 || limit > 200 {
		limit = 100
	}
	rows, err := r.pool.Query(ctx, `
		with events as (
		  select 'SELLER_REGISTERED' as kind, s.seller_id, s.seller_id as entity_id,
		         coalesce((select st.name from directory.stores st where st.seller_id = s.seller_id
		                    order by st.created_at limit 1), s.owner_name) as name,
		         coalesce(s.status::text,'') as detail, s.created_at as at,
		         coalesce(s.district_code,'') as district_code, coalesce(s.state_code,'') as state_code
		    from sellers.sellers s
		  union all
		  select 'SELLER_DOCUMENT_UPLOADED', s.seller_id, k.kyc_id,
		         coalesce((select st.name from directory.stores st where st.seller_id = s.seller_id
		                    order by st.created_at limit 1), s.owner_name), k.doc_type::text, k.uploaded_at,
		         coalesce(s.district_code,''), coalesce(s.state_code,'')
		    from sellers.kyc_documents k
		    join sellers.sellers s on s.seller_id = k.seller_id
		  union all
		  select 'SELLER_DOCUMENT_FULFILLED', s.seller_id, d.request_id,
		         coalesce((select st.name from directory.stores st where st.seller_id = s.seller_id
		                    order by st.created_at limit 1), s.owner_name), d.doc_type::text, d.fulfilled_at,
		         coalesce(s.district_code,''), coalesce(s.state_code,'')
		    from sellers.document_requests d
		    join sellers.sellers s on s.seller_id = d.seller_id
		   where d.fulfilled_at is not null
		)
		select kind, seller_id, entity_id, name, detail, at
		  from events
		 where ($1 = '' or district_code = $1)
		   and ($2 = '' or state_code = $2)
		 order by at desc
		 limit $3`, districtCode, stateCode, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []SellerActivity{}
	for rows.Next() {
		var (
			kind, sellerID, entityID, name, detail string
			at                                     time.Time
		)
		if err := rows.Scan(&kind, &sellerID, &entityID, &name, &detail, &at); err != nil {
			return nil, err
		}
		a := SellerActivity{
			ID:        kind + ":" + entityID,
			Kind:      kind,
			SellerID:  sellerID,
			CreatedAt: at.UTC().Format(time.RFC3339),
		}
		switch kind {
		case "SELLER_REGISTERED":
			a.Title = "New seller registration"
			a.Body = name
			a.Status = detail
		case "SELLER_DOCUMENT_UPLOADED":
			a.Title = "Document uploaded"
			a.Body = name + " uploaded " + documentLabel(detail)
			a.Status = detail
		case "SELLER_DOCUMENT_FULFILLED":
			a.Title = "Requested document received"
			a.Body = name + " uploaded " + documentLabel(detail)
			a.Status = detail
		default:
			a.Title = kind
			a.Body = name
		}
		out = append(out, a)
	}
	return out, rows.Err()
}

// BankAccount returns the seller's current payout account.
func (r *Repo) BankAccount(ctx context.Context, sellerID string) (BankAccount, bool, error) {
	if r.pool == nil {
		return BankAccount{}, false, fmt.Errorf("sellers: database not configured")
	}
	var b BankAccount
	err := r.pool.QueryRow(ctx, `
		select `+bankColumns+` from sellers.bank_accounts where seller_id = $1`, sellerID).
		Scan(&b.BankAccountID, &b.SellerID, &b.BankName, &b.AccountNumberMasked, &b.IFSC, &b.BeneficiaryName)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return BankAccount{}, false, nil
		}
		return BankAccount{}, false, err
	}
	return b, true, nil
}

// UpsertBankAccount inserts or replaces the seller's payout account (one per seller).
func (r *Repo) UpsertBankAccount(ctx context.Context, b BankAccount) (BankAccount, error) {
	if r.pool == nil {
		return BankAccount{}, fmt.Errorf("sellers: database not configured")
	}
	return upsertBank(ctx, r.pool, b)
}

func upsertBank(ctx context.Context, q execQuerier, b BankAccount) (BankAccount, error) {
	b.BankAccountID = "bank-" + shortID()
	err := q.QueryRow(ctx, `
		insert into sellers.bank_accounts
		  (bank_account_id, seller_id, bank_name, account_number_masked, ifsc, beneficiary_name)
		values ($1,$2,$3,$4,$5,$6)
		on conflict (seller_id) do update
		  set bank_name = excluded.bank_name,
		      account_number_masked = excluded.account_number_masked,
		      ifsc = excluded.ifsc,
		      beneficiary_name = excluded.beneficiary_name
		returning `+bankColumns,
		b.BankAccountID, b.SellerID, b.BankName, b.AccountNumberMasked, b.IFSC, b.BeneficiaryName).
		Scan(&b.BankAccountID, &b.SellerID, &b.BankName, &b.AccountNumberMasked, &b.IFSC, &b.BeneficiaryName)
	if err != nil {
		return BankAccount{}, err
	}
	return b, nil
}

type rowScanner interface {
	Scan(dest ...any) error
}

type sellerScan struct {
	s           Seller
	otp         *bool
	otpAt       *time.Time
	termsAt     *time.Time
	partnerAt   *time.Time
	ipAt        *time.Time
	validatedAt *time.Time
	history     []byte
	createdAt   time.Time
	lat, lng    *float64
	fee         *int
	photos      []byte
	assignedAt  *time.Time
}

// dest returns the scan targets in sellerColumns order. Both seller readers share it so a new
// column only has to be added once.
func (sc *sellerScan) dest() []any {
	return []any{
		&sc.s.SellerID, &sc.s.OwnerName, &sc.s.GSTIN, &sc.s.PAN,
		&sc.s.BusinessAddress, &sc.s.ContactPhone, &sc.s.ContactEmail, &sc.s.StateCode, &sc.s.DistrictCode, &sc.s.Status, &sc.s.Rating,
		&sc.otp, &sc.otpAt, &sc.s.RejectionReason, &sc.history, &sc.createdAt,
		&sc.lat, &sc.lng,
		&sc.termsAt, &sc.s.TermsAcceptedIP, &sc.s.TermsAcceptedAccountID,
		&sc.partnerAt, &sc.s.PartnerAgreementAcceptedIP, &sc.s.PartnerAgreementAcceptedAcct,
		&sc.ipAt, &sc.s.IPLicenseGrantedIP, &sc.s.IPLicenseGrantedAccountID,
		&sc.s.ContractTier, &sc.s.RateCardVersion, &sc.s.CommissionPct, &sc.s.SettlementTerms,
		&sc.s.ComplianceStatus, &sc.s.ComplianceNote, &sc.validatedAt, &sc.s.ValidatedBy,
		&sc.s.Source, &sc.s.InquiryCategory, &sc.fee, &sc.s.InquiryNotes, &sc.photos,
		&sc.s.InquiryStage, &sc.s.InquiryAssignedTo, &sc.assignedAt,
	}
}

func (sc *sellerScan) seller() Seller {
	s := sc.s
	s.OTPVerified = sc.otp
	if sc.otpAt != nil {
		s.OTPVerifiedAt = sc.otpAt.UTC().Format(time.RFC3339)
	}
	if sc.termsAt != nil {
		s.TermsAcceptedAt = sc.termsAt.UTC().Format(time.RFC3339)
	}
	if sc.partnerAt != nil {
		s.PartnerAgreementAcceptedAt = sc.partnerAt.UTC().Format(time.RFC3339)
	}
	if sc.ipAt != nil {
		s.IPLicenseGrantedAt = sc.ipAt.UTC().Format(time.RFC3339)
	}
	if sc.validatedAt != nil {
		s.ValidatedAt = sc.validatedAt.UTC().Format(time.RFC3339)
	}
	if sc.assignedAt != nil {
		s.InquiryAssignedAt = sc.assignedAt.UTC().Format(time.RFC3339)
	}
	if len(sc.history) > 0 {
		s.RejectionHistory = json.RawMessage(sc.history)
	} else {
		s.RejectionHistory = json.RawMessage("[]")
	}
	s.InquiryPlatformFee = sc.fee
	s.ShopPhotos = decodeShopPhotos(sc.photos)
	s.CreatedAt = sc.createdAt.UTC().Format(time.RFC3339)
	s.Latitude = sc.lat
	s.Longitude = sc.lng
	return s
}

func scanSeller(row rowScanner) (Seller, error) {
	sc := &sellerScan{}
	if err := row.Scan(sc.dest()...); err != nil {
		return Seller{}, err
	}
	return sc.seller(), nil
}

// scanSellerWithVendors decodes the base seller columns plus the aggregated vendor rollup
// (count, apps, store id, visibility flags, display name — the trailing vendorRollupColumns).
// Used by every rollup read via sellerSelectWithVendors.
func scanSellerWithVendors(row rowScanner) (Seller, error) {
	sc := &sellerScan{}
	dest := append(sc.dest(), &sc.s.VendorCount)
	var apps []string
	dest = append(dest, &apps, &sc.s.StoreID, &sc.s.ShowSellerName, &sc.s.ShowAddress, &sc.s.ShopName,
		&sc.s.VendorCategoryName, &sc.s.VendorSubCategoryName)
	if err := row.Scan(dest...); err != nil {
		return Seller{}, err
	}
	s := sc.seller()
	s.VendorApps = apps
	return s, nil
}

// ErrPendingRequest is returned when a seller already has a PENDING fee-change request.
var ErrPendingRequest = errors.New("sellers: a platform-fee request is already pending")

// FeeChangeRequest is one sellers.seller_fee_change_requests row (joined with the seller's name).
type FeeChangeRequest struct {
	RequestID       string `json:"requestId"`
	SellerID        string `json:"sellerId"`
	StoreID         string `json:"storeId,omitempty"`
	ShopName        string `json:"shopName,omitempty"`
	DistrictCode    string `json:"districtCode,omitempty"`
	CurrentFeePct   int    `json:"currentFeePct"`
	RequestedFeePct int    `json:"requestedFeePct"`
	Status          string `json:"status"`
	AdminNote       string `json:"adminNote,omitempty"`
	SellerNote      string `json:"sellerNote,omitempty"`
	RequestedAt     string `json:"requestedAt"`
	ReviewedBy      string `json:"reviewedBy,omitempty"`
	ReviewedAt      string `json:"reviewedAt,omitempty"`
	ReviewReason    string `json:"reviewReason,omitempty"`
}

const feeRequestColumns = `r.request_id, r.seller_id, coalesce(r.store_id,''),
	coalesce((select st.name from directory.stores st where st.seller_id = s.seller_id
	           order by st.created_at limit 1), s.owner_name, ''),
	coalesce(r.district_code, coalesce(s.district_code,'')), r.current_fee_pct, r.requested_fee_pct,
	r.status, r.admin_note, coalesce(r.seller_note,''), r.requested_at, coalesce(r.reviewed_by,''),
	r.reviewed_at, r.review_reason`

func scanFeeRequest(row rowScanner) (FeeChangeRequest, error) {
	var (
		f          FeeChangeRequest
		requested  time.Time
		reviewedAt *time.Time
	)
	if err := row.Scan(&f.RequestID, &f.SellerID, &f.StoreID, &f.ShopName, &f.DistrictCode,
		&f.CurrentFeePct, &f.RequestedFeePct, &f.Status, &f.AdminNote, &f.SellerNote, &requested,
		&f.ReviewedBy, &reviewedAt, &f.ReviewReason); err != nil {
		return FeeChangeRequest{}, err
	}
	f.RequestedAt = requested.UTC().Format(time.RFC3339)
	if reviewedAt != nil {
		f.ReviewedAt = reviewedAt.UTC().Format(time.RFC3339)
	}
	return f, nil
}

// StoreFeeForSeller returns a vendor store's current platform fee and app brand, only when the store
// is owned by sellerID. ok=false means the store does not exist or is not owned by the caller.
func (r *Repo) StoreFeeForSeller(ctx context.Context, storeID, sellerID string) (feePct int, app string, ok bool, err error) {
	if r.pool == nil {
		return 0, "", false, fmt.Errorf("sellers: database not configured")
	}
	err = r.pool.QueryRow(ctx, `
		select platform_fee_pct, app::text from directory.stores
		 where id = $1 and seller_id = $2`, storeID, sellerID).Scan(&feePct, &app)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return 0, "", false, nil
		}
		return 0, "", false, err
	}
	return feePct, app, true, nil
}

// CreateFeeChangeRequest inserts a PENDING request for a VENDOR (store_id). A second pending row for
// the same store is rejected by the partial unique index and surfaces as ErrPendingRequest.
// sellerNote is the seller's own explanation (already trimmed/capped by the handler).
func (r *Repo) CreateFeeChangeRequest(ctx context.Context, sellerID, storeID, districtCode, sellerNote string, currentPct, requestedPct int) (FeeChangeRequest, error) {
	if r.pool == nil {
		return FeeChangeRequest{}, fmt.Errorf("sellers: database not configured")
	}
	f, err := scanFeeRequest(r.pool.QueryRow(ctx, `
		insert into sellers.seller_fee_change_requests
		  (request_id, seller_id, store_id, district_code, current_fee_pct, requested_fee_pct, seller_note)
		values ($1,$2,nullif($3,''),$4,$5,$6,$7)
		returning request_id, seller_id, coalesce(store_id,''), '', coalesce(district_code,''), current_fee_pct,
		          requested_fee_pct, status, admin_note, coalesce(seller_note,''), requested_at,
		          coalesce(reviewed_by,''), reviewed_at, review_reason`,
		"fee-"+shortID(), sellerID, storeID, nullIfEmpty(districtCode), currentPct, requestedPct, sellerNote))
	if err != nil {
		if isUniqueViolation(err) {
			return FeeChangeRequest{}, ErrPendingRequest
		}
		return FeeChangeRequest{}, err
	}
	return f, nil
}

// ListFeeChangeRequests returns requests newest first, optionally scoped to a district/state and
// status. The state filter exists for legacy state-scoped admins without a district claim.
func (r *Repo) ListFeeChangeRequests(ctx context.Context, districtCode, stateCode, status string) ([]FeeChangeRequest, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("sellers: database not configured")
	}
	rows, err := r.pool.Query(ctx, `
		select `+feeRequestColumns+`
		  from sellers.seller_fee_change_requests r
		  join sellers.sellers s on s.seller_id = r.seller_id
		 where ($1 = '' or coalesce(r.district_code, s.district_code) = $1)
		   and ($2 = '' or coalesce(s.state_code,'') = $2)
		   and ($3 = '' or r.status = $3)
		 order by r.requested_at desc
		 limit 200`, districtCode, stateCode, status)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []FeeChangeRequest{}
	for rows.Next() {
		f, err := scanFeeRequest(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, f)
	}
	return out, rows.Err()
}

// ListSellerFeeChangeRequests returns one seller's own request history, newest first.
func (r *Repo) ListSellerFeeChangeRequests(ctx context.Context, sellerID string) ([]FeeChangeRequest, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("sellers: database not configured")
	}
	rows, err := r.pool.Query(ctx, `
		select `+feeRequestColumns+`
		  from sellers.seller_fee_change_requests r
		  join sellers.sellers s on s.seller_id = r.seller_id
		 where r.seller_id = $1
		 order by r.requested_at desc
		 limit 50`, sellerID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []FeeChangeRequest{}
	for rows.Next() {
		f, err := scanFeeRequest(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, f)
	}
	return out, rows.Err()
}

// FeeChangeRequestByID returns one request (used to enforce the admin's district scope).
func (r *Repo) FeeChangeRequestByID(ctx context.Context, requestID string) (FeeChangeRequest, bool, error) {
	if r.pool == nil {
		return FeeChangeRequest{}, false, fmt.Errorf("sellers: database not configured")
	}
	f, err := scanFeeRequest(r.pool.QueryRow(ctx, `
		select `+feeRequestColumns+`
		  from sellers.seller_fee_change_requests r
		  join sellers.sellers s on s.seller_id = r.seller_id
		 where r.request_id = $1`, requestID))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return FeeChangeRequest{}, false, nil
		}
		return FeeChangeRequest{}, false, err
	}
	return f, true, nil
}

// ApproveFeeChangeRequest applies the requested fee and marks the request APPROVED in one tx.
func (r *Repo) ApproveFeeChangeRequest(ctx context.Context, requestID, reviewer, note string) (Seller, FeeChangeRequest, bool, error) {
	if r.pool == nil {
		return Seller{}, FeeChangeRequest{}, false, fmt.Errorf("sellers: database not configured")
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return Seller{}, FeeChangeRequest{}, false, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var sellerID string
	var storeID *string
	var requested int
	err = tx.QueryRow(ctx, `
		select seller_id, store_id, requested_fee_pct
		  from sellers.seller_fee_change_requests
		 where request_id = $1 and status = 'PENDING'
		 for update`, requestID).Scan(&sellerID, &storeID, &requested)
	if errors.Is(err, pgx.ErrNoRows) {
		return Seller{}, FeeChangeRequest{}, false, nil
	}
	if err != nil {
		return Seller{}, FeeChangeRequest{}, false, err
	}
	// The fee lives on the VENDOR (directory.stores, 0069/0072). Legacy account-level rows carry no
	// store and cannot be applied to a single shop; they are left PENDING for an explicit review.
	if storeID == nil || *storeID == "" {
		return Seller{}, FeeChangeRequest{}, false, nil
	}
	if _, err := tx.Exec(ctx, `update directory.stores set platform_fee_pct = $2, updated_at = now() where id = $1`, *storeID, requested); err != nil {
		return Seller{}, FeeChangeRequest{}, false, err
	}
	seller, err := scanSeller(tx.QueryRow(ctx, `
		select `+sellerColumns+` from sellers.sellers where seller_id=$1`, sellerID))
	if err != nil {
		return Seller{}, FeeChangeRequest{}, false, err
	}
	req, err := scanFeeRequest(tx.QueryRow(ctx, `
		update sellers.seller_fee_change_requests
		   set status = 'APPROVED', reviewed_by = $2, reviewed_at = now(), review_reason = $3,
		       admin_note = case when $3 = '' then admin_note else $3 end
		 where request_id = $1
		 returning request_id, seller_id, coalesce(store_id,''), '', coalesce(district_code,''), current_fee_pct,
		           requested_fee_pct, status, admin_note, coalesce(seller_note,''), requested_at,
		           coalesce(reviewed_by,''), reviewed_at, review_reason`, requestID, reviewer, note))
	if err != nil {
		return Seller{}, FeeChangeRequest{}, false, err
	}
	if err := tx.Commit(ctx); err != nil {
		return Seller{}, FeeChangeRequest{}, false, err
	}
	return seller, req, true, nil
}

// RejectFeeChangeRequest marks a pending request REJECTED with a reason.
func (r *Repo) RejectFeeChangeRequest(ctx context.Context, requestID, reviewer, reason string) (FeeChangeRequest, bool, error) {
	if r.pool == nil {
		return FeeChangeRequest{}, false, fmt.Errorf("sellers: database not configured")
	}
	req, err := scanFeeRequest(r.pool.QueryRow(ctx, `
		update sellers.seller_fee_change_requests
		   set status = 'REJECTED', reviewed_by = $2, reviewed_at = now(), review_reason = $3
		 where request_id = $1 and status = 'PENDING'
		 returning request_id, seller_id, coalesce(store_id,''), '', coalesce(district_code,''), current_fee_pct,
		           requested_fee_pct, status, admin_note, coalesce(seller_note,''), requested_at,
		           coalesce(reviewed_by,''), reviewed_at, review_reason`, requestID, reviewer, reason))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return FeeChangeRequest{}, false, nil
		}
		return FeeChangeRequest{}, false, err
	}
	return req, true, nil
}

// ErrSubUserExists is returned when a live (non-revoked) invite already exists for the email.
var ErrSubUserExists = errors.New("sellers: sub-user already invited")

// ProfilePatch is the set of seller-editable business-profile fields (PATCH /sellers/{id}). A nil
// field is left unchanged (true PATCH semantics); a pointer to "" clears an optional KYC field.
type ProfilePatch struct {
	OwnerName       *string
	GSTIN           *string
	PAN             *string
	BusinessAddress *string
	ContactPhone    *string
}

// apply merges the provided fields onto a seller row (nil = unchanged).
func (p ProfilePatch) apply(s Seller) Seller {
	if p.OwnerName != nil {
		s.OwnerName = *p.OwnerName
	}
	if p.GSTIN != nil {
		s.GSTIN = *p.GSTIN
	}
	if p.PAN != nil {
		s.PAN = *p.PAN
	}
	if p.BusinessAddress != nil {
		s.BusinessAddress = *p.BusinessAddress
	}
	if p.ContactPhone != nil {
		s.ContactPhone = *p.ContactPhone
	}
	return s
}

// kycChanged reports whether a KYC-bearing field (GSTIN/PAN/address) actually changed. Presence alone
// is not enough: a seller saving an unchanged prefilled form must not be re-queued for review.
func kycChanged(before, after Seller) bool {
	return before.GSTIN != after.GSTIN ||
		before.PAN != after.PAN ||
		before.BusinessAddress != after.BusinessAddress
}

// UpdateProfile writes editable business fields for a seller and records the diff. When requeue is
// true (a seller editing their own profile) an actual KYC-bearing change resets an ACTIVE account to
// PENDING_REVIEW so a self-declared GSTIN/PAN/address is never trusted silently. A non-KYC edit, or
// an account that is already pending/suspended/rejected, keeps its current status. An admin edit
// (requeue=false) is trusted as-is because the admin is the reviewer. ok=false when the row is gone.
func (r *Repo) UpdateProfile(ctx context.Context, id string, patch ProfilePatch, actorID string, requeue bool) (Seller, bool, error) {
	if r.pool == nil {
		return Seller{}, false, fmt.Errorf("sellers: database not configured")
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return Seller{}, false, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	before, err := scanSeller(tx.QueryRow(ctx, sellerSelect+` where seller_id=$1 for update`, id))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return Seller{}, false, nil
		}
		return Seller{}, false, err
	}
	merged := patch.apply(before)
	merged.Status = before.Status
	// Re-queue from ACTIVE only: a moderator's SUSPENDED/REJECTED decision must not be lifted by a
	// self-service profile edit, and an already-pending review stays pending.
	if requeue && kycChanged(before, merged) && before.Status == "ACTIVE" {
		merged.Status = "PENDING_REVIEW"
	}
	after, err := scanSeller(tx.QueryRow(ctx, `
		update sellers.sellers set
		  owner_name=$2, gstin=$3, pan=$4, address=$5,
		  phone=nullif($6,''), status=$7, updated_at=now()
		 where seller_id=$1
		 returning `+sellerColumns,
		id, merged.OwnerName, merged.GSTIN, merged.PAN,
		merged.BusinessAddress, merged.ContactPhone, merged.Status))
	if err != nil {
		return Seller{}, false, err
	}
	for _, c := range diffFields(before, after) {
		oldValue, newValue := c.oldValue, c.newValue
		if auditPIIFields[c.field] {
			oldValue, newValue = "", ""
		}
		if _, err := tx.Exec(ctx, `
			insert into sellers.seller_request_history
			  (history_id, seller_id, field_name, old_value, new_value, changed_by)
			values ($1,$2,$3,$4,$5,$6)`,
			"reqhist-"+shortID(), id, c.field, oldValue, newValue, actorID); err != nil {
			return Seller{}, false, err
		}
	}
	// Re-read through the shared rollup projection so the response carries vendorCount/vendorApps
	// like every other seller read (the write path's RETURNING cannot join).
	if enriched, rerr := scanSellerWithVendors(tx.QueryRow(ctx, sellerSelectWithVendors+` where s.seller_id = $1`, id)); rerr == nil {
		after = enriched
	}
	if err := tx.Commit(ctx); err != nil {
		return Seller{}, false, err
	}
	return after, true, nil
}

// NotificationPreferences is one sellers.notification_preferences row. Absent row == all alerts on.
type NotificationPreferences struct {
	NewOrder  bool `json:"newOrder"`
	LowStock  bool `json:"lowStock"`
	SLABreach bool `json:"slaBreach"`
	Campaigns bool `json:"campaigns"`
}

// GetNotificationPreferences returns the seller's alert preferences, defaulting to all-on when the
// seller has never toggled one (no row).
func (r *Repo) GetNotificationPreferences(ctx context.Context, sellerID string) (NotificationPreferences, error) {
	prefs := NotificationPreferences{NewOrder: true, LowStock: true, SLABreach: true, Campaigns: true}
	if r.pool == nil {
		return prefs, fmt.Errorf("sellers: database not configured")
	}
	err := r.pool.QueryRow(ctx, `
		select new_order, low_stock, sla_breach, campaigns
		  from sellers.notification_preferences where seller_id = $1`, sellerID).
		Scan(&prefs.NewOrder, &prefs.LowStock, &prefs.SLABreach, &prefs.Campaigns)
	if errors.Is(err, pgx.ErrNoRows) {
		return prefs, nil
	}
	return prefs, err
}

// UpsertNotificationPreferences stores the seller's alert preferences (one row per seller).
func (r *Repo) UpsertNotificationPreferences(ctx context.Context, sellerID string, p NotificationPreferences) (NotificationPreferences, error) {
	if r.pool == nil {
		return p, fmt.Errorf("sellers: database not configured")
	}
	if _, err := r.pool.Exec(ctx, `
		insert into sellers.notification_preferences (seller_id, new_order, low_stock, sla_breach, campaigns, updated_at)
		values ($1,$2,$3,$4,$5, now())
		on conflict (seller_id) do update set
		  new_order  = excluded.new_order,
		  low_stock  = excluded.low_stock,
		  sla_breach = excluded.sla_breach,
		  campaigns  = excluded.campaigns,
		  updated_at = now()`,
		sellerID, p.NewOrder, p.LowStock, p.SLABreach, p.Campaigns); err != nil {
		return p, err
	}
	return p, nil
}

// GetPayoutCycle returns the seller's chosen payout cadence (WEEKLY default, 0150).
func (r *Repo) GetPayoutCycle(ctx context.Context, sellerID string) (string, error) {
	if r.pool == nil {
		return "", fmt.Errorf("sellers: database not configured")
	}
	var cycle string
	err := r.pool.QueryRow(ctx, `
		select coalesce(payout_cycle, 'WEEKLY') from sellers.sellers where seller_id = $1`, sellerID).Scan(&cycle)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", pgx.ErrNoRows
	}
	if err != nil {
		return "", err
	}
	return cycle, nil
}

// SetPayoutCycle stores the seller's payout cadence. The caller validates WEEKLY | MONTHLY; the
// check constraint on sellers.sellers is the last line of defence.
func (r *Repo) SetPayoutCycle(ctx context.Context, sellerID, cycle string) error {
	if r.pool == nil {
		return fmt.Errorf("sellers: database not configured")
	}
	tag, err := r.pool.Exec(ctx, `
		update sellers.sellers set payout_cycle = $2, updated_at = now() where seller_id = $1`, sellerID, cycle)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return pgx.ErrNoRows
	}
	return nil
}

// SubUser is one sellers.sub_users roster row. The invite token hash and the linked portal user id
// are never projected; `InviteExpiresAt` lets the console show/re-send a live invite.
type SubUser struct {
	SubUserID       string `json:"subUserId"`
	SellerID        string `json:"sellerId"`
	Name            string `json:"name"`
	Email           string `json:"email"`
	Role            string `json:"role"`
	Status          string `json:"status"`
	CreatedAt       string `json:"createdAt"`
	LastLoginAt     string `json:"lastLoginAt,omitempty"`
	InviteExpiresAt string `json:"inviteExpiresAt,omitempty"`
	AcceptedAt      string `json:"acceptedAt,omitempty"`
}

const subUserColumns = `sub_user_id, seller_id, name, email, role, status, created_at, last_login_at,
	invite_expires_at, accepted_at`

func scanSubUser(row rowScanner) (SubUser, error) {
	var (
		u           SubUser
		createdAt   time.Time
		lastLoginAt *time.Time
		expiresAt   *time.Time
		acceptedAt  *time.Time
	)
	if err := row.Scan(&u.SubUserID, &u.SellerID, &u.Name, &u.Email, &u.Role, &u.Status, &createdAt,
		&lastLoginAt, &expiresAt, &acceptedAt); err != nil {
		return SubUser{}, err
	}
	u.CreatedAt = createdAt.UTC().Format(time.RFC3339)
	if lastLoginAt != nil {
		u.LastLoginAt = lastLoginAt.UTC().Format(time.RFC3339)
	}
	if expiresAt != nil {
		u.InviteExpiresAt = expiresAt.UTC().Format(time.RFC3339)
	}
	if acceptedAt != nil {
		u.AcceptedAt = acceptedAt.UTC().Format(time.RFC3339)
	}
	return u, nil
}

// ListSubUsers returns a seller's staff roster, newest first.
func (r *Repo) ListSubUsers(ctx context.Context, sellerID string) ([]SubUser, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("sellers: database not configured")
	}
	rows, err := r.pool.Query(ctx, `select `+subUserColumns+`
		  from sellers.sub_users where seller_id = $1 order by created_at desc`, sellerID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []SubUser{}
	for rows.Next() {
		u, err := scanSubUser(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, u)
	}
	return out, rows.Err()
}

// Sub-user invite lifecycle errors.
var (
	ErrSubUserNotFound      = errors.New("sellers: sub-user not found")
	ErrSubUserNotPending    = errors.New("sellers: sub-user invite is no longer pending")
	ErrSubUserInviteInvalid = errors.New("sellers: invite is invalid, expired or already used")
)

// InviteTTL is how long a one-time accept link stays valid. There is no scheduler: expiry is checked
// when the link is used (and re-sending rotates the token + window).
const InviteTTL = 7 * 24 * time.Hour

// newInviteToken returns the raw token (shareable link secret) and its SHA-256 hash (stored at rest).
func newInviteToken() (raw, hash string, err error) {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		return "", "", err
	}
	raw = base64.RawURLEncoding.EncodeToString(b)
	sum := sha256.Sum256([]byte(raw))
	return raw, hex.EncodeToString(sum[:]), nil
}

// HashInviteToken is the at-rest representation of an accept token.
func HashInviteToken(raw string) string {
	sum := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(sum[:])
}

// InviteSubUser adds a PENDING_INVITE staff row and returns its one-time accept token. A live
// duplicate email returns ErrSubUserExists. The raw token is returned to the inviter once and is
// never persisted (only its hash is).
func (r *Repo) InviteSubUser(ctx context.Context, sellerID, name, email, role, invitedBy string) (SubUser, string, error) {
	if r.pool == nil {
		return SubUser{}, "", fmt.Errorf("sellers: database not configured")
	}
	raw, hash, err := newInviteToken()
	if err != nil {
		return SubUser{}, "", err
	}
	u, err := scanSubUser(r.pool.QueryRow(ctx, `
		insert into sellers.sub_users
		  (sub_user_id, seller_id, name, email, role, status, invite_token_hash, invite_expires_at, invited_by, last_sent_at)
		values ($1,$2,$3,$4,$5,'PENDING_INVITE',$6, now() + $7::interval, $8, now())
		returning `+subUserColumns,
		"sub-"+shortID(), sellerID, name, email, role, hash, InviteTTL.String(), invitedBy))
	if err != nil {
		if isUniqueViolation(err) {
			return SubUser{}, "", ErrSubUserExists
		}
		return SubUser{}, "", err
	}
	return u, raw, nil
}

// ResendSubUserInvite rotates the accept token + expiry for a still-pending invite. The previous
// link stops working immediately. Returns the new raw token.
func (r *Repo) ResendSubUserInvite(ctx context.Context, sellerID, subUserID string) (SubUser, string, error) {
	if r.pool == nil {
		return SubUser{}, "", fmt.Errorf("sellers: database not configured")
	}
	raw, hash, err := newInviteToken()
	if err != nil {
		return SubUser{}, "", err
	}
	u, err := scanSubUser(r.pool.QueryRow(ctx, `
		update sellers.sub_users
		   set invite_token_hash = $3, invite_expires_at = now() + $4::interval, last_sent_at = now()
		 where sub_user_id = $1 and seller_id = $2 and status = 'PENDING_INVITE'
		 returning `+subUserColumns,
		subUserID, sellerID, hash, InviteTTL.String()))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return SubUser{}, "", ErrSubUserNotPending
		}
		return SubUser{}, "", err
	}
	return u, raw, nil
}

// SubUserByInviteToken resolves a live (pending, unexpired) invite by its raw token. It does not
// consume the token; AcceptSubUserInvite does that atomically after the credential is minted.
func (r *Repo) SubUserByInviteToken(ctx context.Context, rawToken string) (SubUser, bool, error) {
	if r.pool == nil {
		return SubUser{}, false, fmt.Errorf("sellers: database not configured")
	}
	u, err := scanSubUser(r.pool.QueryRow(ctx, `
		select `+subUserColumns+`
		  from sellers.sub_users
		 where invite_token_hash = $1 and status = 'PENDING_INVITE'
		   and invite_expires_at is not null and invite_expires_at > now()`, HashInviteToken(rawToken)))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return SubUser{}, false, nil
		}
		return SubUser{}, false, err
	}
	return u, true, nil
}

// AcceptSubUserInvite marks a pending invite ACTIVE and links its credential. The token hash is
// cleared so the link is single-use. ok=false when the row is no longer a live pending invite.
func (r *Repo) AcceptSubUserInvite(ctx context.Context, rawToken, portalUserID string) (SubUser, bool, error) {
	if r.pool == nil {
		return SubUser{}, false, fmt.Errorf("sellers: database not configured")
	}
	u, err := scanSubUser(r.pool.QueryRow(ctx, `
		update sellers.sub_users
		   set status = 'ACTIVE', accepted_at = now(), portal_user_id = $2,
		       invite_token_hash = null, invite_expires_at = null
		 where invite_token_hash = $1 and status = 'PENDING_INVITE'
		   and invite_expires_at is not null and invite_expires_at > now()
		 returning `+subUserColumns,
		HashInviteToken(rawToken), portalUserID))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return SubUser{}, false, nil
		}
		return SubUser{}, false, err
	}
	return u, true, nil
}

// RevokeSubUser marks a seller's sub-user REVOKED and clears any live invite. ok=false only when the
// row does not exist for this seller; an already-revoked row is a successful no-op. The returned row
// carries the linked credential id so the handler can deactivate it.
func (r *Repo) RevokeSubUser(ctx context.Context, sellerID, subUserID string) (SubUser, bool, error) {
	if r.pool == nil {
		return SubUser{}, false, fmt.Errorf("sellers: database not configured")
	}
	u, err := scanSubUser(r.pool.QueryRow(ctx, `
		update sellers.sub_users
		   set status = 'REVOKED', invite_token_hash = null, invite_expires_at = null
		 where sub_user_id = $1 and seller_id = $2
		 returning `+subUserColumns, subUserID, sellerID))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return SubUser{}, false, nil
		}
		return SubUser{}, false, err
	}
	return u, true, nil
}

func shortID() string {
	b := make([]byte, 5)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func isUniqueViolation(err error) bool {
	var pgErr interface{ SQLState() string }
	return errors.As(err, &pgErr) && pgErr.SQLState() == "23505"
}

// isNoRows reports pgx.ErrNoRows (a RETURNING that matched nothing).
func isNoRows(err error) bool {
	return errors.Is(err, pgx.ErrNoRows)
}

func nullIfEmpty(v string) any {
	if strings.TrimSpace(v) == "" {
		return nil
	}
	return v
}

// timeOrNil parses an RFC3339 timestamp for a nullable timestamptz column.
func timeOrNil(v string) any {
	if strings.TrimSpace(v) == "" {
		return nil
	}
	t, err := time.Parse(time.RFC3339, v)
	if err != nil {
		return nil
	}
	return t
}

// nullIfZero keeps optional numeric columns NULL rather than storing a misleading 0.
func nullIfZero(v int) any {
	if v == 0 {
		return nil
	}
	return v
}

// SellerApps returns the verticals of every store the seller owns (an account can hold shops in
// several apps), for district-admin vertical-scope enforcement.
func (r *Repo) SellerApps(ctx context.Context, sellerID string) ([]string, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("sellers: database not configured")
	}
	rows, err := r.pool.Query(ctx, `select distinct app::text from directory.stores where seller_id = $1`, sellerID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []string{}
	for rows.Next() {
		var app string
		if err := rows.Scan(&app); err != nil {
			return nil, err
		}
		out = append(out, app)
	}
	return out, rows.Err()
}
```


---

## Draft endpoints — sellers/draft.go

`server/gateway/internal/sellers/draft.go`  (366 lines)


```go
package sellers

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/faazio/server/gateway/internal/platform/auth"
	"github.com/faazio/server/gateway/internal/platform/httpx"
)

// In-progress "Sell with us" drafts (migrations 0163, 0184). The customer app autosaves the
// onboarding form on the device on every change; this mirrors the same form to the server so the
// superadmin console can follow up on a half-filled application — who they are, what they typed,
// which step they stopped at, and which attachments they already captured.
//
// What crosses the wire is the applicant's own answers (identity, shop, category, licence, payout)
// plus an attachment *status* per captured slot. Draft image/PDF bytes never leave the device: they
// are uploaded only when the merchant submits the real application (POST /sellers).

const (
	draftNameMax    = 160
	draftPhoneMax   = 20
	draftEmailMax   = 160
	draftTextMax    = 240
	draftAccountMax = 34
	draftCodeMax    = 32
	draftStepMax    = 9
)

// DraftPhotos records whether the applicant captured each attachment, never the bytes.
// "captured" or "missing" — anything else is treated as missing.
type DraftPhotos struct {
	Shop     string `json:"shop,omitempty"`
	Licence  string `json:"licence,omitempty"`
	Passbook string `json:"passbook,omitempty"`
}

// DraftDetails is the whole "Sell with us" form as the applicant typed it: every question on both
// steps plus attachment status. The superadmin console renders it in the same section layout the
// applicant sees, so support can read an application back to them instead of guessing.
type DraftDetails struct {
	OwnerName            string      `json:"ownerName,omitempty"`
	OwnerPhone           string      `json:"ownerPhone,omitempty"`
	OwnerPhoneCountry    string      `json:"ownerPhoneCountry,omitempty"`
	ContactEmail         string      `json:"contactEmail,omitempty"`
	PAN                  string      `json:"pan,omitempty"`
	GSTIN                string      `json:"gstin,omitempty"`
	BusinessAddress      string      `json:"businessAddress,omitempty"`
	ShopName             string      `json:"shopName,omitempty"`
	ShopPhone            string      `json:"shopPhone,omitempty"`
	ShopPhoneSameAsOwner bool        `json:"shopPhoneSameAsOwner,omitempty"`
	ShopAddress          string      `json:"shopAddress,omitempty"`
	Category             string      `json:"category,omitempty"`
	CategoryLabel        string      `json:"categoryLabel,omitempty"`
	CategoryPath         string      `json:"categoryPath,omitempty"`
	StateCode            string      `json:"stateCode,omitempty"`
	DistrictCode         string      `json:"districtCode,omitempty"`
	PinAddress           string      `json:"pinAddress,omitempty"`
	Latitude             float64     `json:"latitude,omitempty"`
	Longitude            float64     `json:"longitude,omitempty"`
	Pinned               bool        `json:"pinned,omitempty"`
	LicenceLabel         string      `json:"licenceLabel,omitempty"`
	LicenceNumber        string      `json:"licenceNumber,omitempty"`
	PlatformFee          string      `json:"platformFee,omitempty"`
	TierCode             string      `json:"tierCode,omitempty"`
	BankBeneficiary      string      `json:"bankBeneficiary,omitempty"`
	BankName             string      `json:"bankName,omitempty"`
	BankAccount          string      `json:"bankAccount,omitempty"`
	BankIFSC             string      `json:"bankIfsc,omitempty"`
	Photos               DraftPhotos `json:"photos"`
}

// anyTyped reports whether the applicant has answered anything at all. A draft with no identity
// fields but a typed email or a captured shop photo is still worth a support row.
func (d DraftDetails) anyTyped() bool {
	for _, v := range []string{
		d.OwnerName, d.OwnerPhone, d.ContactEmail, d.PAN, d.GSTIN, d.BusinessAddress,
		d.ShopName, d.ShopPhone, d.ShopAddress, d.Category, d.CategoryPath, d.PinAddress,
		d.LicenceNumber, d.TierCode, d.BankBeneficiary, d.BankName, d.BankAccount, d.BankIFSC,
		d.Photos.Shop, d.Photos.Licence, d.Photos.Passbook,
	} {
		if v != "" {
			return true
		}
	}
	return false
}

// sanitized trims and bounds every mirrored field. The client is our own app, but a draft row is
// readable by the console, so nothing unbounded or multi-line is stored.
func (d DraftDetails) sanitized() DraftDetails {
	out := DraftDetails{
		OwnerName:            clampText(d.OwnerName, draftNameMax),
		OwnerPhone:           clampText(d.OwnerPhone, draftPhoneMax),
		OwnerPhoneCountry:    clampText(d.OwnerPhoneCountry, 6),
		ContactEmail:         clampText(d.ContactEmail, draftEmailMax),
		PAN:                  clampCode(d.PAN, 10),
		GSTIN:                clampCode(d.GSTIN, 15),
		BusinessAddress:      clampText(d.BusinessAddress, draftTextMax),
		ShopName:             clampText(d.ShopName, draftNameMax),
		ShopPhone:            clampText(d.ShopPhone, draftPhoneMax),
		ShopPhoneSameAsOwner: d.ShopPhoneSameAsOwner,
		ShopAddress:          clampText(d.ShopAddress, draftTextMax),
		Category:             clampCode(d.Category, draftCodeMax),
		CategoryLabel:        clampText(d.CategoryLabel, draftCodeMax),
		CategoryPath:         clampText(d.CategoryPath, draftTextMax),
		StateCode:            clampCode(d.StateCode, draftCodeMax),
		DistrictCode:         clampCode(d.DistrictCode, draftCodeMax),
		PinAddress:           clampText(d.PinAddress, draftTextMax),
		LicenceLabel:         clampText(d.LicenceLabel, draftCodeMax),
		LicenceNumber:        clampCode(d.LicenceNumber, 40),
		PlatformFee:          clampCode(d.PlatformFee, 10),
		TierCode:             clampCode(d.TierCode, draftCodeMax),
		BankBeneficiary:      clampText(d.BankBeneficiary, draftNameMax),
		BankName:             clampText(d.BankName, draftNameMax),
		BankAccount:          clampCode(d.BankAccount, draftAccountMax),
		BankIFSC:             clampCode(d.BankIFSC, 11),
		Photos: DraftPhotos{
			Shop:     attachmentStatus(d.Photos.Shop),
			Licence:  attachmentStatus(d.Photos.Licence),
			Passbook: attachmentStatus(d.Photos.Passbook),
		},
	}
	if d.Pinned && d.Latitude >= -90 && d.Latitude <= 90 && d.Longitude >= -180 && d.Longitude <= 180 &&
		(d.Latitude != 0 || d.Longitude != 0) {
		out.Pinned = true
		out.Latitude = d.Latitude
		out.Longitude = d.Longitude
	}
	return out
}

// attachmentStatus keeps the two values the console renders and drops anything else.
func attachmentStatus(v string) string {
	switch strings.ToLower(strings.TrimSpace(v)) {
	case "captured":
		return "captured"
	case "missing":
		return "missing"
	}
	return ""
}

// clampCode trims and upper-cases a code-ish draft field (PAN, IFSC, category code), no inner spaces.
func clampCode(v string, max int) string {
	v = strings.ToUpper(strings.Join(strings.Fields(v), ""))
	if len(v) > max {
		v = v[:max]
	}
	return v
}

// Draft is one sellers.drafts row as the superadmin console reads it.
type Draft struct {
	UserID       string       `json:"userId"`
	OwnerName    string       `json:"ownerName"`
	ContactPhone string       `json:"contactPhone"`
	ShopName     string       `json:"shopName"`
	Step         int          `json:"step"`
	Details      DraftDetails `json:"details"`
	UpdatedAt    string       `json:"updatedAt"`
}

type draftRequest struct {
	OwnerName    string       `json:"ownerName"`
	ContactPhone string       `json:"contactPhone"`
	ShopName     string       `json:"shopName"`
	Step         int          `json:"step"`
	Details      DraftDetails `json:"details"`
}

func (h *Handler) saveDraft(w http.ResponseWriter, r *http.Request) {
	userID := auth.UserID(r.Context())
	if userID == "" {
		httpx.Fail(w, http.StatusUnauthorized, "unauthorized", "sign in to save this draft")
		return
	}
	var req draftRequest
	if err := httpx.Decode(r, &req); err != nil {
		return
	}
	details := req.Details.sanitized()
	// The identity columns mirror the form's own fields when the app does not repeat them.
	owner := clampText(req.OwnerName, draftNameMax)
	if owner == "" {
		owner = details.OwnerName
	}
	phone := clampText(req.ContactPhone, draftPhoneMax)
	if phone == "" {
		phone = details.OwnerPhone
	}
	shop := clampText(req.ShopName, draftNameMax)
	if shop == "" {
		shop = details.ShopName
	}
	if owner == "" && phone == "" && shop == "" && !details.anyTyped() {
		// Nothing worth a support row yet — the device draft still exists locally.
		httpx.JSON(w, http.StatusOK, map[string]bool{"saved": false})
		return
	}
	step := req.Step
	if step < 1 {
		step = 1
	}
	if step > draftStepMax {
		step = draftStepMax
	}
	if err := h.repo.SaveDraft(r.Context(), userID, owner, phone, shop, step, details); err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "draft_unavailable", "draft unavailable")
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]bool{"saved": true})
}

func (h *Handler) clearDraft(w http.ResponseWriter, r *http.Request) {
	userID := auth.UserID(r.Context())
	if userID == "" {
		httpx.Fail(w, http.StatusUnauthorized, "unauthorized", "sign in to clear this draft")
		return
	}
	if err := h.repo.DeleteDraft(r.Context(), userID); err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "draft_unavailable", "draft unavailable")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) listDrafts(w http.ResponseWriter, r *http.Request) {
	items, err := h.repo.ListDrafts(r.Context(), 200)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "draft_unavailable", "drafts unavailable")
		return
	}
	// Bare array: the portal reads this as `SellerDraftRecord[]` (useSellerDrafts), unlike the
	// paginated `{items, nextCursor}` reads it uses for cursor lists.
	httpx.JSON(w, http.StatusOK, items)
}

// dismissDraft clears another account's draft from the superadmin console (a dead lead the applicant
// will not return to). Scoped to the superadmin group; never exposes the applicant's data back.
func (h *Handler) dismissDraft(w http.ResponseWriter, r *http.Request) {
	userID := strings.TrimSpace(chi.URLParam(r, "userId"))
	if userID == "" {
		httpx.Fail(w, http.StatusBadRequest, "invalid_request", "a draft account id is required")
		return
	}
	removed, err := h.repo.DeleteDraftForUser(r.Context(), userID)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "draft_unavailable", "draft unavailable")
		return
	}
	if !removed {
		httpx.Fail(w, http.StatusNotFound, "not_found", "no draft for that account")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// clampText trims and bounds a free-text draft field (single line, no control noise).
func clampText(v string, max int) string {
	v = strings.TrimSpace(v)
	v = strings.Join(strings.Fields(v), " ")
	if len(v) > max {
		v = v[:max]
	}
	return v
}

// SaveDraft upserts the caller's single in-progress draft row with the full form snapshot.
func (r *Repo) SaveDraft(ctx context.Context, userID, ownerName, contactPhone, shopName string, step int, details DraftDetails) error {
	if r.pool == nil {
		return fmt.Errorf("sellers: database not configured")
	}
	blob, err := json.Marshal(details)
	if err != nil {
		return err
	}
	_, err = r.pool.Exec(ctx, `
		insert into sellers.drafts (user_id, owner_name, contact_phone, shop_name, step, details, updated_at)
		values ($1, $2, $3, $4, $5, $6::jsonb, now())
		on conflict (user_id) do update
		   set owner_name    = excluded.owner_name,
		       contact_phone = excluded.contact_phone,
		       shop_name     = excluded.shop_name,
		       step          = excluded.step,
		       details       = excluded.details,
		       updated_at    = now()`,
		userID, ownerName, contactPhone, shopName, step, blob)
	return err
}

// DeleteDraft removes the caller's draft (successful submission or an emptied form).
func (r *Repo) DeleteDraft(ctx context.Context, userID string) error {
	if r.pool == nil {
		return fmt.Errorf("sellers: database not configured")
	}
	_, err := r.pool.Exec(ctx, `delete from sellers.drafts where user_id = $1`, userID)
	return err
}

// DeleteDraftForUser removes any account's draft. Superadmin dismiss of a dead lead: the applicant
// never signed back in, so nobody else can clear the row.
func (r *Repo) DeleteDraftForUser(ctx context.Context, userID string) (bool, error) {
	if r.pool == nil {
		return false, fmt.Errorf("sellers: database not configured")
	}
	tag, err := r.pool.Exec(ctx, `delete from sellers.drafts where user_id = $1`, userID)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() > 0, nil
}

// ListDrafts returns in-progress drafts, newest first (superadmin console). Drafts whose account has
// already submitted an application are excluded: the submit path clears the row, but a clear that
// failed (offline, transient) would otherwise leave a submitted applicant on the drop-off board
// forever. REJECTED applicants are kept — the form reopens for them, so their draft is live again.
func (r *Repo) ListDrafts(ctx context.Context, limit int) ([]Draft, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("sellers: database not configured")
	}
	if limit <= 0 || limit > 500 {
		limit = 200
	}
	rows, err := r.pool.Query(ctx, `
		select d.user_id, d.owner_name, d.contact_phone, d.shop_name, d.step, d.details, d.updated_at
		  from sellers.drafts d
		 where not exists (
		         select 1
		           from sellers.sellers s
		          where s.user_id = d.user_id
		            and s.status <> 'REJECTED'
		       )
		 order by d.updated_at desc
		 limit $1`, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Draft{}
	for rows.Next() {
		var (
			d   Draft
			raw []byte
			at  time.Time
		)
		if err := rows.Scan(&d.UserID, &d.OwnerName, &d.ContactPhone, &d.ShopName, &d.Step, &raw, &at); err != nil {
			return nil, err
		}
		if len(raw) > 0 {
			if err := json.Unmarshal(raw, &d.Details); err != nil {
				// A row written by an older build (or hand-edited) must not fail the whole board.
				d.Details = DraftDetails{}
			}
		}
		d.UpdatedAt = at.UTC().Format(time.RFC3339)
		out = append(out, d)
	}
	return out, rows.Err()
}
```


---

## Web inquiry intake — sellers/inquiry.go

`server/gateway/internal/sellers/inquiry.go`  (373 lines)


```go
package sellers

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/faazio/server/gateway/internal/contracts"
	"github.com/faazio/server/gateway/internal/platform/cache"
	"github.com/faazio/server/gateway/internal/platform/geo"
	"github.com/faazio/server/gateway/internal/platform/httpx"
)

// A web enquiry and an app application are the same merchant at two depths of one funnel, so they now
// share ONE row in sellers.sellers (0129). A public "Sell with us" submission creates the row with
// status INQUIRY and source 'web'; the merchant completing onboarding in the app (POST /sellers) is
// matched on contact phone/email and PROMOTES that same row to PENDING_REVIEW with source 'app'.
//
// The write stays unauthenticated, so it is hardened instead: a honeypot, a per-IP daily counter
// (Valkey, fail-open), strict validation, a district resolved against the server master, and shop
// photos that must be AVIF drafts the caller uploaded (claimed inside the insert transaction).

const (
	// maxInquiriesPerIPPerDay caps one submitter per UTC day. A real merchant submits once.
	maxInquiriesPerIPPerDay = 5
	inquiryFieldMax         = 160
	inquiryAddressMax       = 500
	inquiryNotesMax         = 500
	inquiryPhoneMax         = 20
	// maxShopPhotos bounds the public gallery a single enquiry may attach.
	maxShopPhotos = 5
)

// stateCodePattern is the ISO 3166-2:IN shape (two uppercase letters) for a client-supplied state
// code. The landing page resolves it from the district master; a malformed one is a client bug, not an
// enquiry, so it is rejected rather than silently dropped.
var stateCodePattern = regexp.MustCompile(`^[A-Z]{2}$`)

// ShopPhoto is one public shop-front image on an enquiry: the media registry id plus its object key.
type ShopPhoto struct {
	AssetID string `json:"assetId"`
	Key     string `json:"key"`
	URL     string `json:"url,omitempty"`
}

type createInquiryRequest struct {
	OwnerName       string `json:"ownerName"`
	Category        string `json:"category"`
	ContactPhone    string `json:"contactPhone"`
	ContactEmail    string `json:"contactEmail"`
	BusinessAddress string `json:"businessAddress"`
	StateCode       string `json:"stateCode"`
	DistrictCode    string `json:"districtCode"`
	// DistrictPlaceID is the Google place_id of the district's administrative_area_level_3
	// component, as reverse-geocoded by the landing page from the visitor's shared location. It is
	// the preferred join (see resolveInquiryDistrict): a place_id cannot be misspelled or renamed the
	// way a district name can ("Bengaluru" vs "Bangalore"). Name matching stays as the fallback for
	// older cached bundles and for districts Google cannot resolve.
	DistrictPlaceID string   `json:"districtPlaceId"`
	StateName       string   `json:"stateName"`
	DistrictName    string   `json:"districtName"`
	Latitude        *float64 `json:"latitude"`
	Longitude       *float64 `json:"longitude"`
	PlatformFeePct  *int     `json:"platformFeePct"`
	Notes           string   `json:"notes"`
	// ShopPhotoIDs are media ids returned by POST /media/avif (unclaimed PUBLIC AVIF drafts). At
	// least one is required: a shop with no picture is not reviewable.
	ShopPhotoIDs []string `json:"shopPhotoIds"`
	// Website is the honeypot: a real visitor never sees or fills it. A non-empty value is treated as
	// a bot and accepted silently, so a scraper learns nothing.
	Website string `json:"website"`
}

// CreateInquiry inserts an INQUIRY seller row plus its claimed shop photos in one transaction.
//
// The caller has already validated the fields and resolved the district; this only owns the SQL. The
// photos are claimed through the media contract so the row is never written pointing at an asset the
// submitter did not upload.
func (r *Repo) CreateInquiry(ctx context.Context, s Seller, inquiryCategory string, feePct *int, notes string, photoIDs []string, photos contracts.PhotoClaimer) (Seller, []string, error) {
	if r.pool == nil {
		return Seller{}, nil, fmt.Errorf("sellers: database not configured")
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return Seller{}, nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	s.SellerID = "sel-" + shortID()
	s.Status = "INQUIRY"
	s.Source = "web"
	created, err := scanSeller(tx.QueryRow(ctx, `
		insert into sellers.sellers
		  (seller_id, owner_name, address, phone, contact_email,
		   state_code, district_code, latitude, longitude, status, source,
		   inquiry_category, inquiry_platform_fee_pct, inquiry_notes)
		values ($1,$2,$3,nullif($4,''),$5,$6,nullif($7,''),$8,$9,'INQUIRY'::seller_status,'web',
		        $10::app_brand,$11,$12)
		returning `+sellerColumns,
		s.SellerID, s.OwnerName, s.BusinessAddress, s.ContactPhone, s.ContactEmail,
		s.StateCode, s.DistrictCode, s.Latitude, s.Longitude,
		nullIfEmpty(inquiryCategory), feePct, nullIfEmpty(notes)))
	if err != nil {
		if isUniqueViolation(err) {
			return Seller{}, nil, ErrEmailTaken
		}
		return Seller{}, nil, err
	}
	keys, err := claimShopPhotos(ctx, tx, photos, photoIDs, created.SellerID)
	if err != nil {
		return Seller{}, nil, err
	}
	// Persist the gallery on the row itself. Without this the claim would succeed and the enquiry
	// would come back with `shopPhotos: []` — the admin queue and the promotion path both read this
	// column, so the photos have to live here, not only in media.assets.
	if len(keys) > 0 {
		rows := make([]ShopPhoto, 0, len(keys))
		for i, key := range keys {
			rows = append(rows, ShopPhoto{AssetID: photoIDs[i], Key: key})
		}
		encoded, mErr := json.Marshal(rows)
		if mErr != nil {
			return Seller{}, nil, mErr
		}
		// string, not []byte: pgx sends a byte slice as bytea, which jsonb does not accept.
		if _, err := tx.Exec(ctx,
			`update sellers.sellers set shop_photos = $2::jsonb where seller_id = $1`,
			created.SellerID, string(encoded)); err != nil {
			return Seller{}, nil, err
		}
		created.ShopPhotos = rows
	}
	if err := tx.Commit(ctx); err != nil {
		return Seller{}, nil, err
	}
	return created, keys, nil
}

// claimShopPhotos promotes the submitted drafts to ACTIVE and records them on the seller row. It is
// shared by the web inquiry and the app application so both attach photos the same way.
func claimShopPhotos(ctx context.Context, q contracts.Querier, claimer contracts.PhotoClaimer, ids []string, sellerID string) ([]string, error) {
	if len(ids) == 0 || claimer == nil {
		return nil, nil
	}
	return claimer.Claim(ctx, q, ids, "SHOP", sellerID)
}

// createInquiry accepts a public "Sell with us" enquiry. No auth: the landing page is open to visitors.
func (h *Handler) createInquiry(w http.ResponseWriter, r *http.Request) {
	var req createInquiryRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	// Honeypot: silently accept so a bot cannot tell it was dropped.
	if strings.TrimSpace(req.Website) != "" {
		httpx.JSON(w, http.StatusCreated, map[string]string{"status": "INQUIRY"})
		return
	}

	req.OwnerName = strings.TrimSpace(req.OwnerName)
	req.Category = strings.ToUpper(strings.TrimSpace(req.Category))
	req.ContactPhone = strings.TrimSpace(req.ContactPhone)
	req.ContactEmail = strings.TrimSpace(req.ContactEmail)
	req.BusinessAddress = strings.TrimSpace(req.BusinessAddress)
	req.StateCode = strings.ToUpper(strings.TrimSpace(req.StateCode))
	req.DistrictCode = geo.Normalise(req.DistrictCode)
	req.DistrictPlaceID = strings.TrimSpace(req.DistrictPlaceID)
	req.StateName = strings.TrimSpace(req.StateName)
	req.DistrictName = strings.TrimSpace(req.DistrictName)
	req.Notes = strings.TrimSpace(req.Notes)

	if req.OwnerName == "" || len(req.OwnerName) > inquiryFieldMax {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "owner name is required")
		return
	}
	if !validCategory(req.Category) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "category must be MART, FOOD or PHARMA")
		return
	}
	if len(digitsOnly(req.ContactPhone)) < 10 || len(req.ContactPhone) > inquiryPhoneMax {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "a valid contact phone is required")
		return
	}
	if !validEmailAddress(req.ContactEmail) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "a valid contact email is required")
		return
	}
	if len(req.BusinessAddress) < 5 || len(req.BusinessAddress) > inquiryAddressMax {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "a shop address is required")
		return
	}
	if req.DistrictCode == "" && req.DistrictName == "" && req.DistrictPlaceID == "" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "a district is required")
		return
	}
	if len(req.Notes) > inquiryNotesMax {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "notes are too long")
		return
	}
	if req.StateCode != "" && !stateCodePattern.MatchString(req.StateCode) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "state code must be a 2-letter code")
		return
	}
	if !validLatLng(req.Latitude, req.Longitude) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "shop location is invalid")
		return
	}
	// The platform fee is required: it is the number the partner team opens the call-back with, and an
	// enquiry without one forces a second conversation. The range follows the product rule (1–100,
	// 5–100 for FOOD), the same rule the mobile application applies.
	if req.PlatformFeePct == nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "a platform fee is required")
		return
	}
	if !validPlatformFee(req.Category, *req.PlatformFeePct) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "platform fee is outside the allowed range")
		return
	}
	// At least one shop picture, at most maxShopPhotos. Each id must be a draft the caller uploaded;
	// the claim inside CreateInquiry enforces that, but rejecting the obvious cases here gives a
	// clearer error than a rolled-back transaction.
	photoIDs := dedupeIDs(req.ShopPhotoIDs)
	if len(photoIDs) == 0 {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "at least one shop picture is required")
		return
	}
	if len(photoIDs) > maxShopPhotos {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "at most 5 shop pictures")
		return
	}

	// Resolve the district against the server master. An explicit valid code wins; otherwise the
	// submitted district name is matched (case-insensitive) so the map picker's reverse-geocoded
	// address needs no lookup table on the client. An unresolved name is kept as text for the admin.
	stateCode, districtCode, _, _ := resolveInquiryDistrict(req)
	if req.DistrictCode != "" && districtCode == "" {
		httpx.Fail(w, http.StatusBadRequest, "unknown_district", "unknown district code")
		return
	}
	// sellers.sellers.state_code is NOT NULL. A pin outside the seeded master still resolves to a
	// state when the client sent one; otherwise the enquiry is refused rather than guessed.
	if stateCode == "" {
		if req.StateCode != "" {
			stateCode = req.StateCode
		} else {
			httpx.Fail(w, http.StatusBadRequest, "unknown_district", "we could not resolve the shop's state")
			return
		}
	}

	ipHash := shortHash(clientIP(r))
	day := time.Now().UTC().Format("20060102")
	if n, err := h.cache.Incr(r.Context(), cache.SellerInquiryRate(ipHash, day), cache.TTLSellerInquiryRate); err == nil && n > maxInquiriesPerIPPerDay {
		httpx.Fail(w, http.StatusTooManyRequests, "rate_limited", "too many enquiries from this connection today")
		return
	}

	created, keys, err := h.repo.CreateInquiry(r.Context(), Seller{
		OwnerName:    req.OwnerName,
		ContactPhone: req.ContactPhone, ContactEmail: req.ContactEmail,
		BusinessAddress: req.BusinessAddress, StateCode: stateCode, DistrictCode: districtCode,
		Latitude: req.Latitude, Longitude: req.Longitude,
	}, req.Category, req.PlatformFeePct, req.Notes, photoIDs, h.photos)
	if err != nil {
		if isUniqueViolation(err) || err == ErrEmailTaken {
			httpx.Fail(w, http.StatusConflict, "duplicate_inquiry",
				"an enquiry with this email already exists — our team will call you")
			return
		}
		httpx.Fail(w, http.StatusInternalServerError, "inquiry_unavailable", "could not record your enquiry")
		return
	}
	// No admins.audit_logs row: the actor is an anonymous visitor and that table's actor_role check
	// only accepts seller/admin roles. The row itself (with the IP hash) is the trail.
	httpx.JSON(w, http.StatusCreated, map[string]any{
		"sellerId":   created.SellerID,
		"status":     created.Status,
		"shopPhotos": keys,
	})
}

// resolveInquiryDistrict returns the canonical state/district codes plus the display names.
//
// Order of preference, strongest identity first:
//  1. districtPlaceId — the Google place_id of the administrative_area_level_3 the visitor's shared
//     location reverse-geocoded to. This is the durable join: it is immune to the spelling and rename
//     drift that breaks name matching (e.g. "Bengaluru" vs "Bangalore", "Mahé" vs "Mahe"), and it is
//     what the landing page sends once "Use my current location" has run.
//  2. An explicit, valid districtCode (a caller that already speaks codes).
//  3. The submitted district name, matched case-insensitively — the fallback for an older cached
//     bundle (which sends no place_id) and for a district Google cannot resolve.
//
// An unresolved name/place_id is still accepted and kept as text, so a visitor in a district outside
// the seeded master is never rejected — the admin following up can still read where the shop is.
func resolveInquiryDistrict(req createInquiryRequest) (stateCode, districtCode, stateName, districtName string) {
	districtName = req.DistrictName
	stateName = req.StateName

	if req.DistrictPlaceID != "" {
		if d, ok := geo.ByPlaceID(req.DistrictPlaceID); ok {
			return d.StateCode, d.Code, stateName, d.Name
		}
	}
	if req.DistrictCode != "" && geo.IsValid(req.DistrictCode) {
		return geo.StateForDistrict(req.DistrictCode), req.DistrictCode, stateName, geo.Name(req.DistrictCode)
	}
	if req.DistrictName != "" {
		want := strings.ToLower(strings.TrimSpace(req.DistrictName))
		for _, d := range geo.All() {
			if strings.ToLower(d.Name) == want {
				return d.StateCode, d.Code, stateName, d.Name
			}
		}
	}
	return req.StateCode, "", stateName, districtName
}

func inquiryID() string {
	b := make([]byte, 6)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func dedupeIDs(ids []string) []string {
	out := make([]string, 0, len(ids))
	seen := map[string]struct{}{}
	for _, raw := range ids {
		id := strings.TrimSpace(raw)
		if id == "" {
			continue
		}
		if _, dup := seen[id]; dup {
			continue
		}
		seen[id] = struct{}{}
		out = append(out, id)
	}
	return out
}

// inquiryDistrict is one active row of the district master as the public enquiry form reads it.
type inquiryDistrict struct {
	DistrictCode string `json:"districtCode"`
	Name         string `json:"name"`
	StateCode    string `json:"stateCode"`
}

// inquiryDistricts serves the active district master to the anonymous enquiry form, so the page can
// send the canonical `stateCode`/`districtCode` alongside the reverse-geocoded name instead of leaving
// the gateway to re-match a label. It answers from the in-process geo mirror (no DB round-trip, no
// auth) and carries no PII: it is the same picker projection `GET /geo/districts` returns, minus the
// login.
func (h *Handler) inquiryDistricts(w http.ResponseWriter, r *http.Request) {
	all := geo.All()
	out := make([]inquiryDistrict, 0, len(all))
	for _, d := range all {
		if !d.Active {
			continue
		}
		out = append(out, inquiryDistrict{DistrictCode: d.Code, Name: d.Name, StateCode: d.StateCode})
	}
	// Public reference data changes only when an admin edits the master; a short shared cache keeps
	// the form snappy without serving a deactivated district for long.
	w.Header().Set("Cache-Control", "public, max-age=300")
	httpx.JSON(w, http.StatusOK, out)
}
```


# 3. DATABASE (Postgres migrations)


---

## 0015_partner_control.sql

`server/supabase/migrations/0015_partner_control.sql`  (418 lines)


```sql
-- Faazio MVP — partner control plane (the durable home for the Partner Portal workflows).
-- Authority: docs/architecture/db-schema.md §12.9, monolith-breakdown.md §1, mvp-backend.md §2.
-- Why: the Portal shipped 45 routes against localStorage only. This migration is the origin of
-- truth they converge on — additive only (never rewrites 0001–0014), so the mobile app keeps running.
--
-- Inherits the lean dtype policy (§0.1 freeze) instead of re-deciding per table:
--   money `*_paisa` = INT8 · ratings = REAL 0–5 · counts = INT4 · qty/percent = SMALLINT · ids = TEXT
--   slugs · time = TIMESTAMPTZ · enums = native ENUM · JSONB guarded ≤ 8 KB · writes = service_role.
-- Idempotent throughout: safe to re-run on a database that already has partial state.

-- ================================================================ enum alignment (Option A)
-- One lifecycle both apps read: the portal speaks NEW/PACKED/RETURNED; mobile speaks Processing.
-- The gateway maps mobile Processing ↔ NEW/PACKED (internal/checkout). Additive only — existing
-- values keep their meaning. `IF NOT EXISTS` keeps this re-runnable.
alter type order_status add value if not exists 'NEW';
alter type order_status add value if not exists 'PACKED';
alter type order_status add value if not exists 'RETURNED';

-- ================================================================ sellers schema
create schema if not exists sellers;

do $$ begin
  create type seller_status as enum ('PENDING_REVIEW', 'ACTIVE', 'SUSPENDED', 'REJECTED');
exception when duplicate_object then null; end $$;

do $$ begin
  create type kyc_doc_type as enum ('GSTIN', 'PAN', 'BANK_PROOF', 'SHOP_LICENSE');
exception when duplicate_object then null; end $$;

create table if not exists sellers.sellers (
  seller_id     text primary key,               -- stable slug, e.g. 'sel-1'
  business_name text not null,
  owner_name    text not null,
  category      app_brand not null,
  gstin         text not null default '',
  pan           text not null default '',
  address       text not null default '',
  phone         text,                            -- PII — never cached, never anon-exposed
  state_code    char(2) not null,
  status        seller_status not null default 'PENDING_REVIEW',
  rating        real not null default 0 check (rating between 0 and 5),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index if not exists sellers_state_status_idx on sellers.sellers (state_code, status);
create index if not exists sellers_category_idx     on sellers.sellers (category);

create table if not exists sellers.kyc_documents (
  kyc_id      text primary key,
  seller_id   text not null references sellers.sellers (seller_id) on delete cascade,
  doc_type    kyc_doc_type not null,
  file_key    text not null,                     -- Storage object key — never a URL/data-URL
  verified    boolean not null default false,
  uploaded_at timestamptz not null default now()
);
create index if not exists kyc_documents_seller_idx on sellers.kyc_documents (seller_id);

create table if not exists sellers.bank_accounts (
  bank_account_id       text primary key,
  seller_id             text not null references sellers.sellers (seller_id) on delete cascade,
  account_number_masked text not null,           -- masked tail only; never the full number
  ifsc                  text not null,
  beneficiary_name      text not null,
  created_at            timestamptz not null default now()
);
create index if not exists bank_accounts_seller_idx on sellers.bank_accounts (seller_id);
-- One current payout account per seller (MVP): makes the upsert idempotent.
create unique index if not exists bank_accounts_seller_uniq on sellers.bank_accounts (seller_id);

-- ================================================================ extend catalog + directory
-- Seller scoping + the moderation queue need a column to filter on; the live flag already exists
-- on directory.stores, so products borrow the same model through `status`.
-- 0005 narrowed catalog.products.rating to REAL but missed directory.stores.rating; align it here.
alter table directory.stores alter column rating type real using rating::real;
alter table directory.stores add column if not exists seller_id  text;
alter table directory.stores add column if not exists state_code char(2);
create index if not exists stores_seller_idx      on directory.stores (seller_id);
create index if not exists stores_state_live_idx  on directory.stores (state_code);

do $$ begin
  create type product_status as enum ('DRAFT', 'PENDING_REVIEW', 'ACTIVE', 'REJECTED', 'DELISTED');
exception when duplicate_object then null; end $$;

alter table catalog.products add column if not exists seller_id text;
alter table catalog.products add column if not exists status product_status not null default 'DRAFT';
create index if not exists products_seller_status_idx on catalog.products (seller_id, status);
create index if not exists products_status_idx        on catalog.products (status);

-- ================================================================ promo schema (festival + coupons)
create schema if not exists promo;

do $$ begin
  create type campaign_status as enum ('DRAFT', 'SCHEDULED', 'LIVE', 'ENDED');
exception when duplicate_object then null; end $$;

do $$ begin
  create type campaign_scope as enum ('GLOBAL', 'STATE');
exception when duplicate_object then null; end $$;

do $$ begin
  create type optin_status as enum ('PENDING', 'APPROVED', 'REJECTED');
exception when duplicate_object then null; end $$;

create table if not exists promo.sector_caps (
  cap_id       text primary key,
  sector       app_brand not null,
  state_code   char(2),                          -- null = global cap
  max_discount smallint not null check (max_discount between 0 and 90),
  updated_at   timestamptz not null default now()
);
create unique index if not exists sector_caps_scope_idx
  on promo.sector_caps (sector, coalesce(state_code, ''));

create table if not exists promo.festival_campaigns (
  campaign_id text primary key,
  name        text not null,
  scope       campaign_scope not null default 'GLOBAL',
  state_code  char(2),
  starts_at   timestamptz not null,
  ends_at     timestamptz not null,
  banner_url  text not null default '',
  status      campaign_status not null default 'DRAFT',
  created_by  text not null default '',
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  check (ends_at > starts_at),
  check ((scope = 'STATE') = (state_code is not null))
);
create index if not exists festival_campaigns_status_idx
  on promo.festival_campaigns (status, starts_at desc);

create table if not exists promo.festival_optins (
  optin_id    text primary key,
  campaign_id text not null references promo.festival_campaigns (campaign_id) on delete cascade,
  seller_id   text not null references sellers.sellers (seller_id) on delete cascade,
  product_id  text not null check (char_length(product_id) between 1 and 64),
  discount    smallint not null check (discount between 0 and 90),
  status      optin_status not null default 'PENDING',
  created_at  timestamptz not null default now(),
  unique (campaign_id, product_id)
);
create index if not exists festival_optins_campaign_idx on promo.festival_optins (campaign_id, status);
create index if not exists festival_optins_seller_idx   on promo.festival_optins (seller_id);

create table if not exists promo.coupons (
  coupon_id          text primary key,
  code               text not null unique,
  scope              campaign_scope not null default 'GLOBAL',
  state_code         char(2),
  sector             app_brand,                  -- null = all sectors
  value_percent      smallint not null check (value_percent between 0 and 90),
  max_discount_paisa int8 not null default 0 check (max_discount_paisa >= 0),
  valid_till         timestamptz not null,
  active             boolean not null default true,
  created_at         timestamptz not null default now(),
  check ((scope = 'STATE') = (state_code is not null))
);
create index if not exists coupons_active_scope_idx on promo.coupons (active, scope);

-- ================================================================ ads schema
create schema if not exists ads;

do $$ begin
  create type ad_placement as enum ('HOME_TOP', 'SPONSORED_SHOWCASE', 'SECTOR_RAIL');
exception when duplicate_object then null; end $$;

do $$ begin
  create type ad_status as enum ('REQUESTED', 'APPROVED', 'REJECTED', 'LIVE');
exception when duplicate_object then null; end $$;

create table if not exists ads.sponsored_slots (
  slot_id           text primary key,
  seller_id         text not null references sellers.sellers (seller_id) on delete cascade,
  product_id        text not null check (char_length(product_id) between 1 and 64),
  placement         ad_placement not null,
  state_code        char(2),
  status            ad_status not null default 'REQUESTED',
  impressions       int4 not null default 0 check (impressions >= 0),
  clicks            int4 not null default 0 check (clicks >= 0),
  orders_attributed int8 not null default 0 check (orders_attributed >= 0),
  requested_at      timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
create index if not exists sponsored_slots_placement_idx on ads.sponsored_slots (placement, status);
create index if not exists sponsored_slots_seller_idx    on ads.sponsored_slots (seller_id);

-- ================================================================ payments settlement + payouts
-- Real money is never client-computed (fixes the portal's derived commission/TCS). The gateway
-- (service_role) is the only writer; there are no RLS update/delete policies, so rows are
-- append-by-convention (mirrors rewards.ledger). A payout freezes one cycle's net.
create schema if not exists payments;

do $$ begin
  create type payout_status as enum ('SCHEDULED', 'PAID', 'ON_HOLD');
exception when duplicate_object then null; end $$;

create table if not exists payments.settlement_ledger (
  entry_id          text primary key,
  seller_id         text not null references sellers.sellers (seller_id) on delete cascade,
  cycle             text not null,               -- 'YYYY-MM'
  order_value_paisa int8 not null check (order_value_paisa >= 0),
  commission_paisa  int8 not null check (commission_paisa >= 0),
  tcs_paisa         int8 not null check (tcs_paisa >= 0),
  net_paisa         int8 not null,
  created_at        timestamptz not null default now()
);
create index if not exists settlement_ledger_seller_cycle_idx
  on payments.settlement_ledger (seller_id, cycle);

create table if not exists payments.payouts (
  payout_id     text primary key,
  seller_id     text not null references sellers.sellers (seller_id) on delete cascade,
  cycle         text not null,
  amount_paisa  int8 not null check (amount_paisa >= 0),
  status        payout_status not null default 'SCHEDULED',
  scheduled_for timestamptz not null,
  created_at    timestamptz not null default now()
);
create index if not exists payouts_seller_cycle_idx on payments.payouts (seller_id, cycle);

-- ================================================================ admins schema (state admins + audit)
create schema if not exists admins;

create table if not exists admins.state_admins (
  admin_id       text primary key,
  name           text not null,
  email          text not null,                  -- PII
  phone          text not null,                  -- PII
  state_code     char(2) not null,
  active         boolean not null default true,
  created_at     timestamptz not null default now(),
  last_active_at timestamptz not null default now()
);
create index if not exists state_admins_state_idx on admins.state_admins (state_code, active);

create table if not exists admins.audit_logs (
  log_id     text primary key,
  actor_id   text not null,
  actor_role text not null check (actor_role in ('SELLER', 'STATE_ADMIN', 'SUPER_ADMIN')),
  action     text not null,
  entity     text not null,
  entity_id  text not null default '',
  before     jsonb check (before is null or octet_length(before::text) <= 8192),
  after      jsonb check (after  is null or octet_length(after::text)  <= 8192),
  created_at timestamptz not null default now()
);
create index if not exists audit_logs_created_idx on admins.audit_logs (created_at desc);
create index if not exists audit_logs_entity_idx  on admins.audit_logs (entity, entity_id);

-- ================================================================ support tickets + returns
create schema if not exists support;

do $$ begin
  create type ticket_status as enum ('OPEN', 'IN_PROGRESS', 'RESOLVED', 'CLOSED');
exception when duplicate_object then null; end $$;

create table if not exists support.tickets (
  ticket_id  text primary key,
  user_id    text references checkout.users (user_id) on delete set null,
  seller_id  text references sellers.sellers (seller_id) on delete set null,
  subject    text not null default '',
  body       text not null default '' check (char_length(body) <= 2000),
  status     ticket_status not null default 'OPEN',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists tickets_status_created_idx on support.tickets (status, created_at desc);

do $$ begin
  create type return_status as enum ('REQUESTED', 'APPROVED', 'REJECTED', 'COMPLETED');
exception when duplicate_object then null; end $$;

create table if not exists checkout.returns (
  return_id  text primary key,
  order_id   text not null references checkout.orders (order_id) on delete cascade,
  user_id    text not null references checkout.users (user_id) on delete cascade,
  seller_id  text,
  reason     text not null default '' check (char_length(reason) <= 2000),
  status     return_status not null default 'REQUESTED',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists returns_order_idx        on checkout.returns (order_id);
create index if not exists returns_seller_status_idx on checkout.returns (seller_id, status);

-- ================================================================ updated_at triggers
-- Reuse the generic util.touch_updated_at() from 0014; only tables that actually carry updated_at.
do $$
declare
  target text;
begin
  foreach target in array array[
    'sellers.sellers', 'promo.sector_caps', 'promo.festival_campaigns', 'ads.sponsored_slots',
    'support.tickets', 'checkout.returns'
  ] loop
    execute format('drop trigger if exists touch_updated_at on %s', target);
    execute format(
      'create trigger touch_updated_at before update on %s
         for each row execute function util.touch_updated_at()', target);
  end loop;
end;
$$;

-- ================================================================ RLS + grants (Supabase only)
-- The gateway connects as service_role (bypasses RLS) and is the real authority. These policies are
-- defence-in-depth for direct Supabase anon/authenticated clients. App roles travel in custom JWT
-- claims (`app_role`, `seller_id`, `state_code`) set at login — `auth.jwt()` returns jsonb.
do $$
declare
  s text;
begin
  if not exists (select 1 from pg_namespace where nspname = 'auth')
     or not exists (select 1 from pg_roles where rolname = 'authenticated') then
    raise notice 'auth schema or Supabase roles absent — skipping 0015 RLS + grants (non-Supabase environment)';
    return;
  end if;

  foreach s in array array['sellers', 'promo', 'ads', 'payments', 'admins', 'support'] loop
    execute format('grant usage on schema %I to anon, authenticated', s);
  end loop;

  -- Enable RLS (no-op if already on).
  foreach s in array array[
    'sellers.sellers', 'sellers.kyc_documents', 'sellers.bank_accounts',
    'promo.sector_caps', 'promo.festival_campaigns', 'promo.festival_optins', 'promo.coupons',
    'ads.sponsored_slots', 'payments.settlement_ledger', 'payments.payouts',
    'admins.state_admins', 'admins.audit_logs', 'support.tickets', 'checkout.returns'
  ] loop
    execute format('alter table %s enable row level security', s);
  end loop;

  -- Helper predicates (jsonb claim access, null-safe). Inner function bodies use a distinct
  -- dollar tag so the delimiter never collides with the outer DO block.
  execute $fn$
    create or replace function sellers.is_super() returns boolean
    language sql stable as $body$ select coalesce(auth.jwt() ->> 'app_role', '') = 'SUPER_ADMIN' $body$
  $fn$;
  execute $fn$
    create or replace function sellers.is_state_admin_for(p_state char(2)) returns boolean
    language sql stable as $body$
      select coalesce(auth.jwt() ->> 'app_role', '') = 'STATE_ADMIN'
         and coalesce(auth.jwt() ->> 'state_code', '') = p_state
    $body$
  $fn$;
  execute $fn$
    create or replace function sellers.current_seller_id() returns text
    language sql stable as $body$ select nullif(auth.jwt() ->> 'seller_id', '') $body$
  $fn$;

  -- sellers.* : owner or admin read; writes service_role only.
  execute 'drop policy if exists seller_read on sellers.sellers';
  execute $p$create policy seller_read on sellers.sellers for select to authenticated
    using (seller_id = sellers.current_seller_id()
           or sellers.is_super()
           or sellers.is_state_admin_for(state_code))$p$;
  execute 'drop policy if exists seller_read on sellers.kyc_documents';
  execute $p$create policy seller_read on sellers.kyc_documents for select to authenticated
    using (seller_id = sellers.current_seller_id() or sellers.is_super()
           or exists (select 1 from sellers.sellers s where s.seller_id = kyc_documents.seller_id
                       and sellers.is_state_admin_for(s.state_code)))$p$;
  execute 'drop policy if exists seller_read on sellers.bank_accounts';
  execute $p$create policy seller_read on sellers.bank_accounts for select to authenticated
    using (seller_id = sellers.current_seller_id() or sellers.is_super()
           or exists (select 1 from sellers.sellers s where s.seller_id = bank_accounts.seller_id
                       and sellers.is_state_admin_for(s.state_code)))$p$;

  -- promo.* : super or state admin read.
  execute 'drop policy if exists admin_read on promo.sector_caps';
  execute $p$create policy admin_read on promo.sector_caps for select to authenticated
    using (sellers.is_super()
           or (state_code is null and coalesce(auth.jwt() ->> 'app_role','') in ('STATE_ADMIN','SUPER_ADMIN'))
           or sellers.is_state_admin_for(state_code))$p$;
  execute 'drop policy if exists admin_read on promo.festival_campaigns';
  execute $p$create policy admin_read on promo.festival_campaigns for select to authenticated
    using (sellers.is_super() or scope = 'GLOBAL' or sellers.is_state_admin_for(state_code))$p$;
  execute 'drop policy if exists admin_read on promo.festival_optins';
  execute $p$create policy admin_read on promo.festival_optins for select to authenticated
    using (seller_id = sellers.current_seller_id() or sellers.is_super()
           or exists (select 1 from sellers.sellers s where s.seller_id = festival_optins.seller_id
                       and sellers.is_state_admin_for(s.state_code)))$p$;
  execute 'drop policy if exists admin_read on promo.coupons';
  execute $p$create policy admin_read on promo.coupons for select to authenticated
    using (sellers.is_super() or scope = 'GLOBAL' or sellers.is_state_admin_for(state_code))$p$;

  -- ads.* : owner or admin read.
  execute 'drop policy if exists seller_read on ads.sponsored_slots';
  execute $p$create policy seller_read on ads.sponsored_slots for select to authenticated
    using (seller_id = sellers.current_seller_id() or sellers.is_super()
           or sellers.is_state_admin_for(state_code))$p$;

  -- payments.* : owner or super read.
  execute 'drop policy if exists seller_read on payments.settlement_ledger';
  execute $p$create policy seller_read on payments.settlement_ledger for select to authenticated
    using (seller_id = sellers.current_seller_id() or sellers.is_super())$p$;
  execute 'drop policy if exists seller_read on payments.payouts';
  execute $p$create policy seller_read on payments.payouts for select to authenticated
    using (seller_id = sellers.current_seller_id() or sellers.is_super())$p$;

  -- admins.* : super manages state admins; admins read the audit trail.
  execute 'drop policy if exists super_read on admins.state_admins';
  execute $p$create policy super_read on admins.state_admins for select to authenticated
    using (sellers.is_super() or sellers.is_state_admin_for(state_code))$p$;
  execute 'drop policy if exists admin_read on admins.audit_logs';
  execute $p$create policy admin_read on admins.audit_logs for select to authenticated
    using (coalesce(auth.jwt() ->> 'app_role','') in ('STATE_ADMIN','SUPER_ADMIN'))$p$;

  -- support.tickets + checkout.returns : customer own, seller own, or admin.
  execute 'drop policy if exists own_or_admin on support.tickets';
  execute $p$create policy own_or_admin on support.tickets for select to authenticated
    using (user_id = checkout.current_app_user_id()
           or seller_id = sellers.current_seller_id()
           or coalesce(auth.jwt() ->> 'app_role','') in ('STATE_ADMIN','SUPER_ADMIN'))$p$;
  execute 'drop policy if exists own_or_admin on checkout.returns';
  execute $p$create policy own_or_admin on checkout.returns for select to authenticated
    using (user_id = checkout.current_app_user_id()
           or seller_id = sellers.current_seller_id()
           or coalesce(auth.jwt() ->> 'app_role','') in ('STATE_ADMIN','SUPER_ADMIN'))$p$;
end;
$$;
```


---

## 0039_seller_onboarding_extended.sql

`server/supabase/migrations/0039_seller_onboarding_extended.sql`  (123 lines)


```sql
-- Faazio MVP — production seller onboarding: platform fee, OTP digital signature, FSSAI,
-- manual PAN/GSTIN verification, rejection history and Razorpay Route linked accounts.
-- Authority: docs/architecture/db-schema.md §12, docs/architecture/mvp-backend.md §2/§12,
-- docs/architecture/monolith-breakdown.md §1 (sellers + settlement rows),
-- docs/RUNBOOKS/RELEASE.md (Razorpay Route env), docs/RUNBOOKS/TROUBLESHOOTING.md.
--
-- Additive only (never rewrites 0001–0038). Existing sellers keep working: platform_fee_pct defaults
-- to 10 and otp_verified defaults to false (legacy rows were created before OTP was mandatory).
--
-- SECURITY: the full bank account number is never stored. The mobile client sends it transiently at
-- onboarding so the gateway can create the Razorpay Route linked account; Postgres keeps only the
-- masked tail + IFSC + beneficiary + bank name. KYC bytes live in the private R2 bucket; the rows
-- here hold object keys / media asset ids only, never URLs or bytes.

-- ================================================================ seller columns
alter table sellers.sellers
  add column if not exists platform_fee_pct smallint not null default 10
    check (platform_fee_pct between 1 and 100),
  add column if not exists razorpay_linked_account_id text,
  add column if not exists contact_email text not null default '',
  add column if not exists fssai_number text,
  add column if not exists fssai_cert_key text,
  add column if not exists fssai_cert_asset_id text,
  add column if not exists otp_verified boolean not null default false,
  add column if not exists otp_verified_at timestamptz,
  add column if not exists rejection_reason text,
  add column if not exists rejection_history jsonb not null default '[]'::jsonb;

create index if not exists sellers_status_created_idx
  on sellers.sellers (status, created_at desc);

-- ================================================================ bank + KYC extensions
alter table sellers.bank_accounts
  add column if not exists bank_name text not null default '';

-- New document classes: a bank passbook page (always) and an FSSAI certificate (FOOD only).
do $$ begin
  alter type kyc_doc_type add value if not exists 'PASSBOOK';
exception when duplicate_object then null; end $$;
do $$ begin
  alter type kyc_doc_type add value if not exists 'FSSAI';
exception when duplicate_object then null; end $$;

-- Link a KYC row to its media.assets identity so the portal can mint a short-lived private GET.
alter table sellers.kyc_documents
  add column if not exists asset_id text;

-- ================================================================ manual verification log
-- Every PAN / GSTIN / FSSAI / passbook decision is an append-only audit row (who + when + notes).
create table if not exists sellers.kyc_verification_log (
  log_id      text primary key,
  seller_id   text not null references sellers.sellers (seller_id) on delete cascade,
  doc_type    kyc_doc_type not null,
  verified_by text not null,
  verified_at timestamptz not null default now(),
  notes       text not null default ''
);
create index if not exists kyc_verification_log_seller_idx
  on sellers.kyc_verification_log (seller_id, verified_at desc);

-- ================================================================ resubmission history
-- A rejected application can be edited and resubmitted. Each changed field is recorded here; the
-- rows are deleted when an admin approves (clean state after approval), per the product rule.
create table if not exists sellers.seller_request_history (
  history_id text primary key,
  seller_id  text not null references sellers.sellers (seller_id) on delete cascade,
  field_name text not null,
  old_value  text not null default '',
  new_value  text not null default '',
  changed_by text not null,
  changed_at timestamptz not null default now()
);
create index if not exists seller_request_history_seller_idx
  on sellers.seller_request_history (seller_id, changed_at desc);

-- ================================================================ settlement hold columns
-- A Route transfer is held (on_hold) for the 7-day buyer-protection window. The payout row is the
-- durable record of that hold; release marks it PAID and stamps released_at.
alter table payments.payouts
  add column if not exists razorpay_transfer_id text,
  add column if not exists release_after timestamptz,
  add column if not exists released_at timestamptz;

create index if not exists payouts_hold_idx
  on payments.payouts (status, release_after);

-- ================================================================ RLS + grants (Supabase only)
-- Same posture as 0015: the gateway (service_role) is the only writer. Direct authenticated clients
-- may read their own seller rows (or their state, for a state admin); nothing here is anon-readable.
do $$
begin
  if not exists (select 1 from pg_namespace where nspname = 'auth')
     or not exists (select 1 from pg_roles where rolname = 'authenticated') then
    raise notice 'auth schema or Supabase roles absent — skipping 0039 RLS + grants (non-Supabase environment)';
    return;
  end if;

  grant usage on schema sellers to authenticated;
  grant select on sellers.kyc_verification_log to authenticated;
  grant select on sellers.seller_request_history to authenticated;

  alter table sellers.kyc_verification_log enable row level security;
  alter table sellers.seller_request_history enable row level security;

  execute 'drop policy if exists kyc_log_read on sellers.kyc_verification_log';
  execute $p$create policy kyc_log_read on sellers.kyc_verification_log for select to authenticated
    using (exists (
      select 1 from sellers.sellers s
       where s.seller_id = kyc_verification_log.seller_id
         and (s.seller_id = sellers.current_seller_id()
              or sellers.is_super()
              or sellers.is_state_admin_for(s.state_code))))$p$;

  execute 'drop policy if exists request_history_read on sellers.seller_request_history';
  execute $p$create policy request_history_read on sellers.seller_request_history for select to authenticated
    using (exists (
      select 1 from sellers.sellers s
       where s.seller_id = seller_request_history.seller_id
         and (s.seller_id = sellers.current_seller_id()
              or sellers.is_super()
              or sellers.is_state_admin_for(s.state_code))))$p$;
end;
$$;
```


---

## 0041_store_geo.sql

`server/supabase/migrations/0041_store_geo.sql`  (108 lines)


```sql
-- 0041_store_geo.sql — live-location retrieval.
--
-- Adds public store/venue coordinates so the gateway can answer nearby reads
-- (GET /stores/nearby, GET /products/nearby) with a bounding-box + Haversine
-- pass. Rows are nullable: a seller application may not have a pinned location
-- yet. Fixture coordinates are the deterministic points from @data/storeGeo.ts.
--
-- Apply after 0040_route_webhook_reversal.sql.

alter table directory.stores
  add column if not exists latitude  float8,
  add column if not exists longitude float8;

alter table directory.dining_venues
  add column if not exists latitude  float8,
  add column if not exists longitude float8;

-- Bounding-box scans then Haversine ordering; partial so un-pinned rows are skipped.
create index if not exists stores_geo_idx
  on directory.stores (latitude, longitude)
  where latitude is not null and longitude is not null;

create index if not exists dining_venues_geo_idx
  on directory.dining_venues (latitude, longitude)
  where latitude is not null and longitude is not null;

-- Seller applications capture the shop pin (foreground place-picker on mobile).
alter table sellers.sellers
  add column if not exists latitude  float8,
  add column if not exists longitude float8;

-- Backfill the fixture directory. Re-running is safe; live rows added later are untouched.
update directory.stores s
set latitude = v.latitude,
    longitude = v.longitude,
    updated_at = now()
from (values
  ('store-m1', 17.429824, 78.366828),
  ('store-m2', 17.453858, 78.397311),
  ('store-m3', 17.421730, 78.357970),
  ('store-m4', 17.446028, 78.389367),
  ('store-m5', 17.435363, 78.373058),
  ('store-m6', 17.447920, 78.391426),
  ('store-m7', 17.415672, 78.346160),
  ('store-m8', 17.463356, 78.422403),
  ('store-m9', 17.427045, 78.357401),
  ('store-g1', 17.445668, 78.371516),
  ('store-m10', 17.450163, 78.390653),
  ('store-m11', 17.426272, 78.365099),
  ('store-m12', 17.460830, 78.403414),
  ('store-m13', 17.423771, 78.361107),
  ('store-f1', 17.427377, 78.394695),
  ('store-f2', 17.447915, 78.369755),
  ('store-f3', 17.435381, 78.385770),
  ('store-f4', 17.460326, 78.358694),
  ('store-f5', 17.432892, 78.387195),
  ('store-f6', 17.464506, 78.352454),
  ('store-f7', 17.421903, 78.399642),
  ('store-f8', 17.464407, 78.357761),
  ('store-f9', 17.433119, 78.386052),
  ('store-f10', 17.417761, 78.376724),
  ('store-f11', 17.479231, 78.385049),
  ('store-f12', 17.434640, 78.379409),
  ('store-p1', 17.427082, 78.373396),
  ('store-p2', 17.448804, 78.384702),
  ('store-p3', 17.421757, 78.369833),
  ('store-p4', 17.463482, 78.389448),
  ('store-p5', 17.411681, 78.368007),
  ('store-p6', 17.472249, 78.394349)
) as v(id, latitude, longitude)
where s.id = v.id;

update directory.dining_venues v
set latitude = g.latitude,
    longitude = g.longitude
from (values
  ('store-f1', 17.427377, 78.394695),
  ('store-f2', 17.447915, 78.369755),
  ('store-f3', 17.435381, 78.38577),
  ('store-f4', 17.460326, 78.358694),
  ('store-f5', 17.432892, 78.387195),
  ('store-f6', 17.464506, 78.352454),
  ('store-f7', 17.421903, 78.399642),
  ('store-f8', 17.464407, 78.357761),
  ('store-f9', 17.433119, 78.386052),
  ('store-f10', 17.417761, 78.376724),
  ('store-f11', 17.479231, 78.385049),
  ('store-f12', 17.43464, 78.379409),
  ('tr-1', 17.422, 78.442),
  ('tr-2', 17.4319, 78.414),
  ('tr-3', 17.4435, 78.3772),
  ('tr-4', 17.4156, 78.4348),
  ('tr-5', 17.4287, 78.4041),
  ('tr-6', 17.4137, 78.4621),
  ('dn-1', 17.4435, 78.3772),
  ('dn-2', 17.4496, 78.3914),
  ('dn-3', 17.448, 78.3868),
  ('dn-4', 17.4435, 78.3772),
  ('dn-5', 17.4367, 78.3577),
  ('dn-6', 17.4849, 78.3993),
  ('dn-7', 17.4258, 78.3697),
  ('dn-8', 17.4415, 78.3813),
  ('dn-9', 17.4879, 78.3993),
  ('dn-10', 17.4297, 78.4094),
  ('dn-11', 17.4803, 78.3923),
  ('dn-12', 17.4419, 78.3806)
) as g(id, latitude, longitude)
where v.id = g.id;
```


---

## 0047_seller_district.sql

`server/supabase/migrations/0047_seller_district.sql`  (17 lines)


```sql
-- Faazio MVP — district scoping for sellers.
-- Authority: docs/architecture/db-schema.md §12, monolith-breakdown.md §1 (sellers row).
--
-- Sellers now belong to a district. The column is nullable for legacy rows (created before the
-- district rollout) and backfilled by operators; the gateway falls back to state scope for those
-- rows so no existing seller becomes unreachable. New onboarding requires a district.

alter table sellers.sellers
  add column if not exists district_code text
    references admins.district_master (district_code) on delete restrict;

create index if not exists sellers_district_status_idx
  on sellers.sellers (district_code, status, created_at desc)
  where district_code is not null;

-- Direct Supabase clients keep the existing state-scoped read policy; the new column inherits it
-- (RLS is row-level, not column-level). Nothing to grant.
```


---

## 0068_seller_account_multibrand.sql

`server/supabase/migrations/0068_seller_account_multibrand.sql`  (38 lines)


```sql
-- Faazio MVP — seller ACCOUNT becomes brand-agnostic (one account → many vendors across apps).
-- Authority: docs/architecture/db-schema.md §sellers, docs/architecture/monolith-breakdown.md §1.
--
-- Why: a seller account is a business identity (GSTIN/PAN/bank/KYC). The app brand (MART/FOOD/
-- PHARMA), the platform fee, the taxonomy category and FSSAI belong to the SHOP, not the account.
-- A single account may therefore own a Mart shop and a Food restaurant at the same time.
--
-- This migration only relaxes the account-level constraint. The vendor-level columns land in 0069.
-- The account-level `category` column is kept nullable as a transitional default until every client
-- stops sending it; a later migration drops it.
--
-- Idempotent: safe to re-run.

-- ---------------------------------------------------------------- account is brand-agnostic
-- `category` was NOT NULL app_brand. It is now meaningless at account level (an account can span
-- brands), so relax it. New code derives the brand from each vendor; the column is transitional.
alter table sellers.sellers alter column category drop not null;

-- ---------------------------------------------------------------- contact_email is an identity key
-- 0039 added contact_email but never made it unique, so two accounts can claim the same address.
-- A seller signs in / is contacted by this address, so it must be a real identity key. Partial
-- index: empty string is "not provided" and must not collide.
create unique index if not exists sellers_contact_email_lower_uniq
  on sellers.sellers (lower(contact_email))
  where contact_email is not null and contact_email <> '';

-- ---------------------------------------------------------------- vendor count helper
-- The seller console needs "how many vendors does this account own" without a second round trip
-- per row. A view keeps it a single read and stays correct as stores are added/removed.
create or replace view sellers.seller_vendor_counts as
  select s.seller_id,
         count(d.id)::int as vendor_count
    from sellers.sellers s
    left join directory.stores d on d.seller_id = s.seller_id
   group by s.seller_id;

comment on view sellers.seller_vendor_counts is
  'Vendors (directory.stores) owned per seller account. Source for the seller console switcher.';
```


---

## 0069_vendor_ownership.sql

`server/supabase/migrations/0069_vendor_ownership.sql`  (47 lines)


```sql
-- Faazio MVP — the vendor (directory.stores) becomes a first-class owned object.
-- Authority: docs/architecture/db-schema.md §directory, docs/architecture/monolith-breakdown.md §1.
--
-- Why: directory.stores is the VENDOR (the real shop/restaurant/pharmacy). It must carry everything
-- that is true of that shop rather than of the account: app brand (already there), platform fee,
-- taxonomy category and FSSAI. It must also be owned by exactly one seller account.
--
-- Today (0015:75) `seller_id` is a bare nullable text column with no FK and no NOT NULL, so a store
-- can exist with no owner and nothing stops a dangling id. This migration makes ownership real.
--
-- Idempotent: safe to re-run.

-- ---------------------------------------------------------------- per-vendor commercial fields
-- Platform fee is per shop (a 12% Mart electronics shop and a 6% Food kitchen are different deals).
alter table directory.stores
  add column if not exists platform_fee_pct smallint not null default 10
    check (platform_fee_pct between 1 and 100);

-- Taxonomy category for the vendor (e.g. a Food restaurant type). Was on the account (0067:50).
alter table directory.stores
  add column if not exists seller_category_id text references taxonomy.categories (id);

-- FSSAI is a FOOD-shop licence, not a company licence.
alter table directory.stores add column if not exists fssai_number       text not null default '';
alter table directory.stores add column if not exists fssai_cert_key     text not null default '';
alter table directory.stores add column if not exists fssai_cert_asset_id text not null default '';

create index if not exists stores_category_id_idx on directory.stores (seller_category_id);

-- ---------------------------------------------------------------- ownership is real
-- Backfill any pre-existing owner links before the FK/NOT NULL land. The authoritative backfill of
-- currently-unowned stores is 0071; this only guards rows that already carry an id.
update directory.stores d
   set seller_id = null
 where d.seller_id is not null
   and not exists (select 1 from sellers.sellers s where s.seller_id = d.seller_id);

-- FK: a store cannot outlive its owner, and a seller with stores cannot be deleted out from under
-- them (RESTRICT — deleting an account with live vendors must be an explicit, deliberate act).
do $$ begin
  alter table directory.stores
    add constraint stores_seller_fk
    foreign key (seller_id) references sellers.sellers (seller_id) on delete restrict;
exception when duplicate_object then null; end $$;

-- NOT NULL is applied in 0071 after the live backfill, so this migration can run on a database
-- that still has unowned stores.
```


---

## 0074_drop_account_commercial_fields.sql

`server/supabase/migrations/0074_drop_account_commercial_fields.sql`  (14 lines)


```sql
-- The account (sellers.sellers) is brand-agnostic. Category, platform fee and FSSAI belong to the
-- vendor (directory.stores). Drop the legacy account-level copies now that code and seed no longer
-- read them.

drop index if exists sellers.sellers_category_idx;
drop index if exists sellers.sellers_seller_category_idx;

alter table sellers.sellers
  drop column if exists category,
  drop column if exists platform_fee_pct,
  drop column if exists seller_category_id,
  drop column if exists fssai_number,
  drop column if exists fssai_cert_key,
  drop column if exists fssai_cert_asset_id;
```


---

## 0084_seller_user_id_link.sql

`server/supabase/migrations/0084_seller_user_id_link.sql`  (10 lines)


```sql
-- Faazio MVP — link a seller application to its authenticated shopper.
-- Authority: docs/architecture/db-schema.md §sellers, docs/architecture/monolith-breakdown.md §1.
--
-- Why: the customer app's "Sell with us" applicant is an authenticated shopper (checkout.users.id via
-- auth.UserID()) but has no SELLER role until an admin activates the account. Storing that user id on
-- the application lets GET /sellers/me answer "what is my application status?" across app sessions.
--
-- Idempotent: safe to re-run.
alter table sellers.sellers add column if not exists user_id text;
create index if not exists sellers_user_id_idx on sellers.sellers (user_id) where user_id is not null;
```


---

## 0100_seller_contract_compliance.sql

`server/supabase/migrations/0100_seller_contract_compliance.sql`  (111 lines)


```sql
-- Faazio MVP — seller contract & compliance layer.
-- Authority: docs/architecture/db-schema.md §12.38, monolith-breakdown.md §1 (sellers row),
-- user-interaction-workflow/seller/onboarding/seller-registration.md.
--
-- Why: onboarding captured business/KYC data and a phone OTP signature, but no clickwrap acceptance,
-- no IP-licence grant, no contract tier/rate card and no government-validation status. A merchant
-- could be activated without an auditable agreement. This migration adds the acceptance audit, the
-- server-owned tier catalogue and the append-only compliance validation log.
--
-- Additive and idempotent; safe to apply after the gateway build ships. Apply from a dev terminal per
-- docs/RUNBOOKS/DATABASE_MIGRATIONS.md; never auto-run on Render.
--
-- IP columns hold a short SHA-256 hash of the request IP (never the plaintext address), matching the
-- portal session/audit posture (internal/portal/handler.go shortHash).

-- ================================================================ contract tiers / rate cards
-- Server-owned so the client never hardcodes commission or settlement terms.
create table if not exists sellers.contract_tiers (
  tier_code         text primary key,
  name              text not null,
  description       text not null default '',
  commission_pct    smallint not null check (commission_pct between 1 and 100),
  settlement_days   integer not null default 3 check (settlement_days between 0 and 30),
  settlement_terms  text not null default '',
  rate_card_version text not null default 'v1',
  is_active         boolean not null default true,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

insert into sellers.contract_tiers
  (tier_code, name, description, commission_pct, settlement_days, settlement_terms, rate_card_version)
values
  ('STARTER', 'Starter', 'Single-shop partners getting started.', 12, 3,
   'Payouts settle T+3 business days after delivery, net of commission, TCS and TDS.', 'v1'),
  ('STANDARD', 'Standard', 'Established partners with steady order volume.', 10, 2,
   'Payouts settle T+2 business days after delivery, net of commission, TCS and TDS.', 'v1'),
  ('ENTERPRISE', 'Enterprise', 'Multi-shop partners on negotiated volume terms.', 8, 1,
   'Payouts settle T+1 business day after delivery, net of commission, TCS and TDS.', 'v1')
on conflict (tier_code) do nothing;

-- ================================================================ acceptance + compliance audit
alter table sellers.sellers
  add column if not exists terms_accepted_at timestamptz,
  add column if not exists terms_accepted_ip text,
  add column if not exists terms_accepted_account_id text,
  add column if not exists partner_agreement_accepted_at timestamptz,
  add column if not exists partner_agreement_accepted_ip text,
  add column if not exists partner_agreement_accepted_account_id text,
  add column if not exists ip_license_granted_at timestamptz,
  add column if not exists ip_license_granted_ip text,
  add column if not exists ip_license_granted_account_id text,
  add column if not exists contract_tier text references sellers.contract_tiers (tier_code),
  add column if not exists rate_card_version text,
  add column if not exists commission_pct smallint,
  add column if not exists settlement_terms text,
  add column if not exists compliance_status text not null default 'PENDING'
    check (compliance_status in ('PENDING', 'VALIDATED', 'FAILED')),
  add column if not exists compliance_note text,
  add column if not exists validated_at timestamptz,
  add column if not exists validated_by text;

create index if not exists sellers_contract_tier_idx
  on sellers.sellers (contract_tier);

-- Append-only record of every compliance attempt (format or government provider). The full
-- PAN/GSTIN/FSSAI is never stored here: subject_masked keeps only the tail.
create table if not exists sellers.compliance_validations (
  log_id         text primary key,
  seller_id      text not null references sellers.sellers (seller_id) on delete cascade,
  check_type     text not null check (check_type in ('GSTIN', 'PAN', 'FSSAI', 'BANK')),
  subject_masked text not null default '',
  status         text not null check (status in ('PENDING', 'VALIDATED', 'FAILED')),
  source         text not null default 'format',
  reason         text not null default '',
  created_at     timestamptz not null default now()
);

create index if not exists compliance_validations_seller_idx
  on sellers.compliance_validations (seller_id, created_at desc);

-- ================================================================ RLS + grants (Supabase only)
-- The gateway connects as service_role (bypasses RLS) and is the write authority. These policies are
-- defence-in-depth for direct Supabase clients: the tier catalogue is readable by authenticated
-- users, a seller reads only its own compliance attempts, admins read in scope. Writes stay
-- service_role only.
do $$
begin
  if exists (select 1 from pg_namespace where nspname = 'auth')
     and exists (select 1 from pg_roles where rolname = 'authenticated') then
    grant select on sellers.contract_tiers to authenticated;
    grant select on sellers.compliance_validations to authenticated;

    execute 'alter table sellers.contract_tiers enable row level security';
    execute 'alter table sellers.compliance_validations enable row level security';

    execute 'drop policy if exists authenticated_read on sellers.contract_tiers';
    execute $p$create policy authenticated_read on sellers.contract_tiers for select to authenticated
      using (is_active) $p$;

    execute 'drop policy if exists seller_read on sellers.compliance_validations';
    execute $p$create policy seller_read on sellers.compliance_validations for select to authenticated
      using (seller_id = sellers.current_seller_id()
             or sellers.is_super()
             or exists (
               select 1 from sellers.sellers s
                where s.seller_id = compliance_validations.seller_id
                  and sellers.is_admin_for(s.state_code, s.district_code))) $p$;
  end if;
end;
$$;
```


---

## 0111_seller_leads.sql

`server/supabase/migrations/0111_seller_leads.sql`  (63 lines)


```sql
-- Faazio MVP — public "Sell with us" lead intake from the landing page.
-- SUPERSEDED BY 0129: sellers.seller_leads was merged into sellers.sellers as status = 'INQUIRY'
-- (source = 'web'). This migration is kept only so the applied history stays reproducible.
-- Authority: docs/architecture/db-schema.md §12.41, monolith-breakdown.md §1 (sellers row),
-- user-interaction-workflow/seller/onboarding/seller-web-intake.md.
--
-- Why: the landing page (/sell-with-us) lets any visitor register interest before they install the
-- app. That enquiry is NOT a seller account: it carries no PAN/bank/passbook/OTP, so it must never
-- touch sellers.sellers (whose create path stays auth-gated and KYC-complete). A lead is a durable
-- row an admin follows up on; the merchant later completes full onboarding in the mobile app
-- (`SellWithUs` → POST /sellers).
--
-- Additive and idempotent; safe to apply after the gateway build ships. Apply from a dev terminal per
-- docs/RUNBOOKS/DATABASE_MIGRATIONS.md; never auto-run on Render.

create table if not exists sellers.seller_leads (
  lead_id           text primary key,
  business_name     text not null check (octet_length(business_name) between 1 and 160),
  owner_name        text not null check (octet_length(owner_name) between 1 and 160),
  category          app_brand not null,
  contact_phone     text not null,
  contact_email     text not null,
  business_address  text not null default '' check (octet_length(business_address) <= 500),
  -- Resolved from the gateway's district master when the submitted names match; the raw names are
  -- kept so a near-miss ("Karaikal district") is still readable by the admin following up.
  state_code        char(2),
  district_code     text references admins.district_master (district_code) on delete set null,
  state_name        text not null default '',
  district_name     text not null default '',
  latitude          float8,
  longitude         float8,
  platform_fee_pct  smallint check (platform_fee_pct is null or platform_fee_pct between 1 and 100),
  notes             text not null default '' check (octet_length(notes) <= 500),
  status            text not null default 'NEW' check (status in ('NEW', 'CONTACTED', 'APPROVED', 'REJECTED')),
  source            text not null default 'web',
  -- Abuse mitigation only: a 64-bit hex prefix of the submitter IP, never the plaintext address.
  ip_hash           text not null default '',
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  -- A pin is either complete or absent; a half coordinate cannot be routed on a map.
  check (
    (latitude is null and longitude is null)
    or (latitude between -90 and 90 and longitude between -180 and 180)
  )
);

create index if not exists seller_leads_status_created_idx
  on sellers.seller_leads (status, created_at desc);
create index if not exists seller_leads_district_idx
  on sellers.seller_leads (district_code);

comment on table sellers.seller_leads is
  'Public landing-page "Sell with us" enquiries (no KYC, no auth). Followed up by an admin; the merchant completes onboarding in the mobile app (POST /sellers). Read/write only by the gateway (service_role).';

-- The gateway connects as service_role (bypasses RLS) and is the only writer/reader. Leads are PII,
-- so no direct Supabase client role is granted anything — defence in depth on top of that boundary.
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'alter table sellers.seller_leads enable row level security';
  end if;
end;
$$;
```


---

## 0112_seller_lead_review.sql

`server/supabase/migrations/0112_seller_lead_review.sql`  (42 lines)


```sql
-- Faazio MVP — admin follow-up fields for the landing-page "Sell with us" lead queue.
-- SUPERSEDED BY 0129: sellers.seller_leads was merged into sellers.sellers as status = 'INQUIRY'
-- (source = 'web'). This migration is kept only so the applied history stays reproducible.
-- Authority: docs/architecture/db-schema.md §12.41, monolith-breakdown.md §1 (sellers row),
-- user-interaction-workflow/seller/onboarding/seller-web-intake.md.
--
-- Why: 0111 created sellers.seller_leads but only the public write existed, so the
-- NEW → CONTACTED → APPROVED → REJECTED lifecycle was schema-only. The admin queue
-- (GET /seller-leads, PATCH /seller-leads/{id}) needs to record WHO decided, WHEN, and the
-- operator's note (the reason a lead was rejected, or what the call established).
--
-- Additive and idempotent; safe to apply after the gateway build ships. Apply from a dev terminal per
-- docs/RUNBOOKS/DATABASE_MIGRATIONS.md; never auto-run on Render.

alter table sellers.seller_leads
  add column if not exists admin_note  text not null default '',
  add column if not exists reviewed_by text not null default '',
  add column if not exists reviewed_at timestamptz;

-- A note is operator prose, not a document: bound it so a paste cannot bloat the row.
do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'seller_leads_admin_note_len'
  ) then
    alter table sellers.seller_leads
      add constraint seller_leads_admin_note_len
      check (octet_length(admin_note) <= 500);
  end if;
end;
$$;

-- The queue opens on NEW leads per district, so the existing (status, created_at desc) index is not
-- enough: a district admin filters by district first. Partial-free composite keeps both filters and
-- the ORDER BY covered.
create index if not exists seller_leads_district_status_created_idx
  on sellers.seller_leads (district_code, status, created_at desc);

comment on column sellers.seller_leads.admin_note is
  'Operator note from the follow-up call / the reason a lead was rejected. Shown to the seller in the rejection copy only after review.';
comment on column sellers.seller_leads.reviewed_by is
  'admins.portal_users id of the admin who last moved the status; empty while the lead is NEW.';
```


---

## 0113_seller_lead_owner_link.sql

`server/supabase/migrations/0113_seller_lead_owner_link.sql`  (35 lines)


```sql
-- Faazio MVP — close the two open gaps in the landing-page lead queue.
-- SUPERSEDED BY 0129: sellers.seller_leads was merged into sellers.sellers as status = 'INQUIRY'
-- (source = 'web'). This migration is kept only so the applied history stays reproducible.
-- Authority: docs/architecture/db-schema.md §12.41, monolith-breakdown.md §1 (sellers row),
-- user-interaction-workflow/seller/onboarding/seller-lead-queue.md.
--
-- Gap 1 — an approved lead was never linked to the application it became: the merchant re-entered
--   their details in the mobile app and nothing recorded the resulting seller. `seller_id` is
--   back-filled when `POST /sellers` arrives with the same contact phone or email, so the queue shows
--   "applied" instead of silently going stale.
-- Gap 2 — a lead had no owner: any admin in the district could act on it, and no one was told a lead
--   existed. `assigned_to`/`assigned_at` let an admin claim a lead (and release it), and the district
--   dashboard surfaces the NEW count so a lead is never invisible.
--
-- Additive and idempotent; safe to apply after the gateway build ships. Apply from a dev terminal per
-- docs/RUNBOOKS/DATABASE_MIGRATIONS.md; never auto-run on Render.

alter table sellers.seller_leads
  -- The seller application this enquiry became, once the merchant applies in the app. Nullable:
  -- most leads never apply, and a deleted seller must not delete the enquiry record.
  add column if not exists seller_id text references sellers.sellers (seller_id) on delete set null,
  -- admins.portal_users id of the admin who took the call-back. Empty = unclaimed, anyone may claim.
  add column if not exists assigned_to text not null default '',
  add column if not exists assigned_at timestamptz;

-- The queue's "who is mine" view, and the unclaimed NEW view the dashboard counts.
create index if not exists seller_leads_assigned_status_idx
  on sellers.seller_leads (assigned_to, status, created_at desc);
create index if not exists seller_leads_seller_idx
  on sellers.seller_leads (seller_id) where seller_id is not null;

comment on column sellers.seller_leads.seller_id is
  'The seller application this lead became, back-filled on POST /sellers when the contact phone or email matches. Null until the merchant applies.';
comment on column sellers.seller_leads.assigned_to is
  'admins.portal_users id of the admin who claimed the call-back; empty = unclaimed.';
```


---

## 0129_merge_seller_leads.sql

`server/supabase/migrations/0129_merge_seller_leads.sql`  (145 lines)


```sql
-- Faazio MVP — merge the public "Sell with us" leads into sellers.sellers.
-- Authority: docs/architecture/db-schema.md §12.42, monolith-breakdown.md §1 (sellers row),
-- user-interaction-workflow/seller/onboarding/seller-web-intake.md.
--
-- Why: 0111–0113 created a parallel sellers.seller_leads table with its own lifecycle
-- (NEW/CONTACTED/APPROVED/REJECTED), its own admin queue and its own portal pages. A landing-page
-- enquiry and an app application are the same merchant at two different depths of the same funnel, so
-- they now share ONE row: a web submission creates sellers.sellers with status = INQUIRY and
-- source = 'web'; the merchant completing onboarding in the app (POST /sellers, matched on contact
-- phone/email) promotes that same row to PENDING_REVIEW with source = 'app'.
--
-- Additive except the drop of the superseded lead table (its rows become INQUIRY seller rows first,
-- so no enquiry is lost).
--
-- Apply from a dev terminal per docs/RUNBOOKS/DATABASE_MIGRATIONS.md; never auto-run on Render.

-- ================================================================ 1. the INQUIRY lifecycle state
do $$ begin
  alter type seller_status add value if not exists 'INQUIRY';
exception when duplicate_object then null; end $$;

-- ================================================================ 2. provenance + inquiry payload
-- `source` records where the row came from. Existing rows are app applications (default 'app').
alter table sellers.sellers
  add column if not exists source text not null default 'app',
  -- A web enquiry is a shop, so it carries the shop-level facts the form collects. They are
  -- nullable: a full application derives category/fee from each vendor (directory.stores).
  add column if not exists inquiry_category app_brand,
  add column if not exists inquiry_platform_fee_pct smallint,
  add column if not exists inquiry_notes text,
  -- Public shop-front photos captured on the landing page before any vendor row exists. Rows are
  -- {"assetId": <media.assets id>, "key": <R2 object key>}; bytes are AVIF only.
  add column if not exists shop_photos jsonb not null default '[]'::jsonb,
  -- Operator follow-up state for an open enquiry. Distinct from seller_status: the call-back can be
  -- CONTACTED while the application is still INQUIRY. A decision moves seller_status, not this.
  add column if not exists inquiry_stage text not null default 'NEW',
  -- The admin who claimed the call-back (admins.portal_users id); empty = unclaimed.
  add column if not exists inquiry_assigned_to text not null default '',
  add column if not exists inquiry_assigned_at timestamptz;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'sellers_inquiry_stage_chk') then
    alter table sellers.sellers
      add constraint sellers_inquiry_stage_chk
      check (inquiry_stage in ('NEW', 'CONTACTED', 'APPROVED', 'REJECTED'));
  end if;
end;
$$;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'sellers_source_chk') then
    alter table sellers.sellers
      add constraint sellers_source_chk check (source in ('web', 'app'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'sellers_inquiry_fee_chk') then
    alter table sellers.sellers
      add constraint sellers_inquiry_fee_chk
      check (inquiry_platform_fee_pct is null or inquiry_platform_fee_pct between 1 and 100);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'sellers_inquiry_notes_len') then
    alter table sellers.sellers
      add constraint sellers_inquiry_notes_len
      check (inquiry_notes is null or octet_length(inquiry_notes) <= 500);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'sellers_shop_photos_arr') then
    alter table sellers.sellers
      add constraint sellers_shop_photos_arr check (jsonb_typeof(shop_photos) = 'array');
  end if;
end;
$$;

comment on column sellers.sellers.source is
  'Where the row originated: web = public /sell-with-us enquiry (status INQUIRY), app = KYC-complete application submitted from the mobile app.';
comment on column sellers.sellers.inquiry_category is
  'Shop brand chosen on the web enquiry form; becomes each vendor''s app on app completion.';
comment on column sellers.sellers.inquiry_platform_fee_pct is
  'Platform fee the enquirer expects, captured on the web form so the call-back opens with a number.';
comment on column sellers.sellers.shop_photos is
  'Public shop-front photos attached to a web enquiry before any directory.stores row exists. AVIF object keys + media.assets ids.';

-- The unified admin list filters INQUIRY rows newest-first per district.
create index if not exists sellers_district_status_created_idx
  on sellers.sellers (district_code, status, created_at desc);

-- The enquiry queue: stage + claimed owner, district-scoped, newest first.
create index if not exists sellers_inquiry_queue_idx
  on sellers.sellers (district_code, inquiry_stage, created_at desc)
  where status = 'INQUIRY';

-- ================================================================ 3. shop photos on the vendor row
-- A full application attaches at least one shop-front photo to each vendor (directory.stores).
alter table directory.stores
  add column if not exists photo_keys text[] not null default '{}',
  add column if not exists photo_asset_ids text[] not null default '{}';

comment on column directory.stores.photo_keys is
  'Public AVIF object keys for the shop-front gallery (>=1 on onboarding). Parallel to photo_asset_ids.';

-- Shop-front galleries get their own media owner type: they are neither a store banner/logo (STORE)
-- nor a private KYC document, and the claim path requires a PUBLIC AVIF draft.
alter table media.assets drop constraint if exists media_assets_owner_type_chk;
alter table media.assets add constraint media_assets_owner_type_chk check (
  owner_type in ('', 'PRODUCT', 'STORE', 'MENU', 'BRAND', 'BANNER', 'AVATAR', 'PRESCRIPTION', 'KYC', 'QR', 'SHOP')
);

-- ================================================================ 4. carry surviving leads across
-- Every lead that has not already become an application becomes an INQUIRY seller row, so the
-- operator's call-back list survives the table drop. A lead that already links to a seller
-- (seller_id IS NOT NULL) is redundant — that application row is its record.
insert into sellers.sellers
  (seller_id, business_name, owner_name, address, phone, contact_email, state_code, district_code,
   latitude, longitude, status, source, inquiry_category, inquiry_platform_fee_pct, inquiry_notes,
   rejection_reason, created_at, updated_at)
select
  'sel-' || substr(md5(l.lead_id || clock_timestamp()::text), 1, 12),
  l.business_name,
  l.owner_name,
  l.business_address,
  nullif(l.contact_phone, ''),
  l.contact_email,
  coalesce(nullif(l.state_code, ''), 'PY'),
  l.district_code,
  l.latitude,
  l.longitude,
  case when l.status = 'REJECTED' then 'REJECTED'::seller_status else 'INQUIRY'::seller_status end,
  'web',
  l.category,
  l.platform_fee_pct,
  nullif(l.notes, ''),
  case when l.status = 'REJECTED'
       then coalesce(nullif(l.admin_note, ''), 'Enquiry rejected during the web lead queue') end,
  l.created_at,
  l.updated_at
from sellers.seller_leads l
where l.seller_id is null
  and not exists (
    select 1 from sellers.sellers s
     where s.status = 'INQUIRY'
       and (s.phone = l.contact_phone or lower(coalesce(s.contact_email,'')) = lower(l.contact_email))
  );

-- ================================================================ 5. retire the lead table
drop table if exists sellers.seller_leads;
```


---

## 0147_seller_document_requests.sql

`server/supabase/migrations/0147_seller_document_requests.sql`  (50 lines)


```sql
-- Faazio MVP — admin "request a document" for a seller application.
-- Authority: docs/architecture/db-schema.md §12, monolith-breakdown.md §1 (sellers row).
--
-- Product rule: instead of an admin replacing a seller's KYC document themselves, the district/super
-- admin asks the applicant to (re)upload it. The applicant sees the request on the customer-app
-- "Sell with us" screen, uploads the file from their own device, and the fulfilment clears the
-- request and writes the new sellers.kyc_documents row (unverified, so it re-enters review).
--
-- One row per request. At most one PENDING request per seller+doc_type (partial unique index), so a
-- repeated admin tap cannot queue duplicates.

create table if not exists sellers.document_requests (
  request_id      text primary key,
  seller_id       text not null references sellers.sellers (seller_id) on delete cascade,
  doc_type        kyc_doc_type not null,
  status          text not null default 'PENDING'
                    check (status in ('PENDING', 'FULFILLED', 'CANCELLED')),
  note            text not null default '',
  requested_by    text not null default '',
  requested_at    timestamptz not null default now(),
  fulfilled_at    timestamptz,
  fulfilled_kyc_id text
);

create index if not exists seller_document_requests_seller_idx
  on sellers.document_requests (seller_id, requested_at desc);
create index if not exists seller_document_requests_status_idx
  on sellers.document_requests (status, requested_at desc);

create unique index if not exists seller_document_requests_one_pending_idx
  on sellers.document_requests (seller_id, doc_type)
  where status = 'PENDING';

do $$
begin
  if exists (select 1 from pg_namespace where nspname = 'auth')
     and exists (select 1 from pg_roles where rolname = 'authenticated') then
    grant select on sellers.document_requests to authenticated;
    execute 'alter table sellers.document_requests enable row level security';
    execute 'drop policy if exists document_request_read on sellers.document_requests';
    execute $p$create policy document_request_read on sellers.document_requests for select to authenticated
      using (seller_id = sellers.current_seller_id()
             or sellers.is_super()
             or exists (
               select 1 from sellers.sellers s
                where s.seller_id = document_requests.seller_id
                  and sellers.is_state_admin_for(s.state_code))) $p$;
  end if;
end;
$$;
```


---

## 0149_one_account_one_vendor.sql

`server/supabase/migrations/0149_one_account_one_vendor.sql`  (89 lines)


```sql
-- Faazio — one account, one vendor (one-account-one-vendor restructure).
-- Authority: docs/architecture/db-schema.md §sellers/§directory, docs/architecture/monolith-breakdown.md §1.
--
-- The platform previously allowed a seller ACCOUNT (sellers.sellers) to own many vendors
-- (directory.stores.seller_id, multi-brand, 0068/0069). That is retired: every account owns
-- EXACTLY ONE vendor, enforced by a unique index on directory.stores(seller_id) so no code path
-- (onboarding, super-admin create, seed) can silently reintroduce a second vendor.
--
-- Data fix: for every account holding N>1 stores, keep the OLDEST store on the original account
-- and move each newer store to a freshly created sibling account that copies the owner profile
-- (business/owner name, GSTIN, PAN, address, phone, state, district, geo, status, terms, contract,
-- compliance). Store ids never move, so vendor-attached rows (catalog.products, order_items,
-- ads store_id columns, per-store fees) stay valid; only the owning account changes. Account-scoped
-- rows (portal credentials, KYC docs, bank accounts, ads seller_id) stay with the ORIGINAL account.
-- Split accounts are profile shells: no portal credentials, empty contact_email, user_id NULL.
--
-- Idempotent: re-running only touches accounts that still hold more than one store.

do $$
declare
    rec record;
    new_id text;
begin
    for rec in
        select s.id as store_id, s.seller_id as old_seller_id
        from directory.stores s
        join (
            select seller_id
            from directory.stores
            group by seller_id
            having count(*) > 1
        ) m on m.seller_id = s.seller_id
        where s.id <> (
            select s2.id
            from directory.stores s2
            where s2.seller_id = s.seller_id
            order by s2.created_at asc, s2.id asc
            limit 1
        )
        order by s.seller_id, s.created_at asc, s.id asc
    loop
        new_id := 'sel-' || substr(md5('vendor:' || rec.store_id), 1, 10);

        if not exists (select 1 from sellers.sellers where seller_id = new_id) then
            insert into sellers.sellers (
                seller_id, business_name, owner_name, gstin, pan, address, phone,
                state_code, status, rating, contact_email, district_code, latitude, longitude,
                terms_accepted_at, terms_accepted_ip, terms_accepted_account_id,
                partner_agreement_accepted_at, partner_agreement_accepted_ip,
                partner_agreement_accepted_account_id,
                ip_license_granted_at, ip_license_granted_ip, ip_license_granted_account_id,
                contract_tier, rate_card_version, commission_pct, settlement_terms,
                compliance_status, compliance_note, source
            )
            select
                new_id,
                left(acc.business_name || ' · ' || split_part(rec.store_id, '-', -1), 120),
                acc.owner_name, acc.gstin, acc.pan, acc.address, acc.phone,
                acc.state_code, acc.status, acc.rating, '', acc.district_code,
                acc.latitude, acc.longitude,
                acc.terms_accepted_at, acc.terms_accepted_ip, acc.terms_accepted_account_id,
                acc.partner_agreement_accepted_at, acc.partner_agreement_accepted_ip,
                acc.partner_agreement_accepted_account_id,
                acc.ip_license_granted_at, acc.ip_license_granted_ip, acc.ip_license_granted_account_id,
                acc.contract_tier, acc.rate_card_version, acc.commission_pct, acc.settlement_terms,
                acc.compliance_status, acc.compliance_note, acc.source
            from sellers.sellers acc
            where acc.seller_id = rec.old_seller_id;
        end if;

        update directory.stores
        set seller_id = new_id,
            updated_at = now()
        where id = rec.store_id
          and seller_id = rec.old_seller_id;
    end loop;
end $$;

-- Hard guarantee: an account owns at most one vendor.
create unique index if not exists stores_one_per_seller_uniq
    on directory.stores (seller_id);

comment on index directory.stores_one_per_seller_uniq is
    'One account = one vendor: a seller account owns at most one store (multi-vendor retired).';

comment on view sellers.seller_vendor_counts is
    'Vendor count per seller account. Always 0 or 1 — accounts are one-account-one-vendor (0149); '
    'kept as the integrity signal surfaced in the admin seller list.';

```


---

## 0150_drop_seller_business_name.sql

`server/supabase/migrations/0150_drop_seller_business_name.sql`  (28 lines)


```sql
-- 0150 — Drop sellers.sellers.business_name.
--
-- The "Sell with us" application no longer asks for a business name: the account is identified by
-- the owner's name (step 1) and displayed everywhere through its first registered shop
-- (directory.stores.name). Existing rows are migrated by copying the business name into the shop
-- row that Create/CreateExtended already writes, so no display name is lost. Any legacy row
-- without a store keeps the name in the new backfill column-free form: owner_name is the fallback
-- used by the gateway's display-name coalesce.
--
-- Idempotent; safe to re-run.

-- 1. Copy the business name into each seller's first shop where the shop name is missing.
update directory.stores st
   set name = s.business_name
  from sellers.sellers s
 where st.seller_id = s.seller_id
   and s.business_name is not null
   and s.business_name <> ''
   and (st.name is null or st.name = '')
   and st.id = (
         select st2.id from directory.stores st2
          where st2.seller_id = s.seller_id
          order by st2.created_at
          limit 1
       );

-- 2. Drop the dependent indexes/constraints, then the column.
alter table sellers.sellers drop column if exists business_name;
```


---

## 0158_seller_otp_null_and_shop_photo_requests.sql

`server/supabase/migrations/0158_seller_otp_null_and_shop_photo_requests.sql`  (37 lines)


```sql
-- Faazio MVP — OTP verification recorded only when known; shop photos become requestable.
-- Authority: docs/architecture/db-schema.md §12, monolith-breakdown.md §1 (sellers row),
-- docs/user-interaction-workflow/seller/onboarding/seller-registration.md.
--
-- 1. sellers.sellers.otp_verified becomes tri-state (0063/0039 previously required a boolean):
--    true = phone verified, false = verification failed, null = not recorded. An app submission only
--    proves the request carried an OTP-signed token; it is no longer stamped as a verification, so
--    the flag starts null and an operator records a real verification out-of-band. Legacy rows that
--    were auto-stamped true are cleared to null — they recorded the same submission gate, not a
--    separate verification.
-- 2. 'SHOP_PHOTO' joins kyc_doc_type so a district admin can ask a seller to (re)upload shop-front
--    photos, alongside the licence re-uploads that reused an existing doc type.
-- 3. sellers.document_requests.store_id records which shop a SHOP_PHOTO request belongs to, so the
--    fulfilment appends the upload to that shop's directory.stores photo gallery.

alter table sellers.sellers alter column otp_verified drop not null;
alter table sellers.sellers alter column otp_verified drop default;

update sellers.sellers
   set otp_verified = null, otp_verified_at = null
 where otp_verified is true;

do $$ begin
  alter type kyc_doc_type add value if not exists 'SHOP_PHOTO';
exception when duplicate_object then null; end $$;

alter table sellers.document_requests
  add column if not exists store_id text;

create index if not exists seller_document_requests_store_idx
  on sellers.document_requests (store_id)
  where store_id is not null;

comment on column sellers.sellers.otp_verified is
  'Tri-state: true = phone verified, false = failed, null = not recorded (app submissions start null).';
comment on column sellers.document_requests.store_id is
  'Shop a SHOP_PHOTO request targets (directory.stores.id); null for KYC document requests.';
```


---

## 0164_seller_onboarding_drafts.sql

`server/supabase/migrations/0164_seller_onboarding_drafts.sql`  (24 lines)


```sql
-- Faazio — server-side autosave of in-progress "Sell with us" onboarding drafts (0164).
--
-- Authority: docs/architecture/db-schema.md §sellers, monolith-breakdown.md §1 (sellers context),
-- docs/user-interaction-workflow/customer/sell-with-us/.
--
-- Why: the customer app autosaves the onboarding form on the device, so a half-filled application
-- survives leaving the screen. Support cannot see it. This table holds the same draft reduced to the
-- contact identity support needs (owner name, phone, shop name, step) so the superadmin console can
-- show "N sellers started and stopped", follow up, and quantify the drop-off.
--
-- Privacy: deliberately minimal. KYC numbers, documents, bank details, PAN/GSTIN, addresses and
-- captured photos are NEVER mirrored here — they stay on the device until the merchant submits the
-- real application (POST /sellers). One row per signed-in account, replaced on every autosave.

create table if not exists sellers.drafts (
  user_id       text primary key,
  owner_name    text not null default '',
  contact_phone text not null default '',
  shop_name     text not null default '',
  step          int4 not null default 1 check (step between 1 and 9),
  updated_at    timestamptz not null default now()
);

create index if not exists seller_drafts_updated_idx on sellers.drafts (updated_at desc);
```


---

## 0184_seller_draft_details.sql

`server/supabase/migrations/0184_seller_draft_details.sql`  (15 lines)


```sql
-- 0184 — Full "Sell with us" draft snapshot, so the superadmin console shows the applicant's own
-- form (every question they answered and every attachment they captured) instead of four identity
-- columns (docs/architecture/db-schema.md §sellers_drafts).
--
-- The app mirrors the whole form as one JSON object on each autosave; the console renders it in the
-- same section layout the applicant sees, up to the minute it was last typed.
--
-- Privacy: text the applicant typed only. Draft image/PDF bytes are never uploaded — a captured
-- attachment is mirrored as a status ("captured" / "missing"). Rows are cleared on submit and are
-- readable only by the superadmin console.
alter table sellers.drafts
  add column if not exists details jsonb not null default '{}'::jsonb;

comment on column sellers.drafts.details is
  'Sell with us form as typed (identity, shop, category, licence, payout) plus attachment status. Never image bytes.';
```


---

## 0192_mart_store_category_binding.sql

`server/supabase/migrations/0192_mart_store_category_binding.sql`  (86 lines)


```sql
-- 0192 — Mart shops: hard binding to one active Mart root category + per-shop approval.
--
-- Why: a Mart seller may list products only under the root category its shop registered for
-- ("Sell with us" — 0069 keeps the root in directory.stores.seller_category_id, 0182 the leaf in
-- seller_subcategory_id). The gateway enforces that on every product write; this migration makes the
-- binding impossible to corrupt at the DB level, and gives each shop its own review verdict so an
-- already-approved seller can register a second Mart category as a NEW shop that waits for Super
-- Admin without touching the shop that is already live.
--
-- Additive + re-runnable: the column/backfill block is guarded, the trigger is re-created.

-- ---------------------------------------------------------------- per-shop approval verdict
do $$
begin
  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'directory' and table_name = 'stores'
       and column_name = 'approval_status'
  ) then
    alter table directory.stores
      add column approval_status seller_status not null default 'PENDING_REVIEW';

    -- Existing shops inherit their account's verdict. A shop added later by an ACTIVE seller is a
    -- new row and keeps the PENDING_REVIEW default, so the first shop stays live untouched.
    update directory.stores st
       set approval_status = 'ACTIVE'
      from sellers.sellers se
     where se.seller_id = st.seller_id
       and se.status = 'ACTIVE';
  end if;
end $$;

create index if not exists stores_seller_category_idx on directory.stores (seller_category_id);
create index if not exists stores_approval_status_idx on directory.stores (approval_status);

-- One ACCOUNT may now own several shops — one per Mart category — so 0149's one-vendor-per-account
-- unique index has to go, otherwise the second "Sell with us" shop cannot be inserted at all.
drop index if exists directory.stores_one_per_seller_uniq;

comment on view sellers.seller_vendor_counts is
  'Vendor count per seller account. 0..n since 0192: an account owns one vendor per Mart category it registered.';

comment on column directory.stores.approval_status is
  'Per-shop review verdict (0192): a shop added by an already-ACTIVE seller waits here for Super Admin; is_live stays the customer-facing publish flag.';

-- ---------------------------------------------------------------- MART category guard
-- A MART shop's seller_category_id must be an ACTIVE Mart root (parent_id IS NULL) and its
-- seller_subcategory_id, when present, must be a child of that root. Enforced in the database so no
-- write path (gateway, portal, admin SQL) can leave a shop bound to the wrong taxonomy row.
create or replace function directory.stores_mart_category_guard() returns trigger
language plpgsql as $$
declare
  root_id text;
begin
  if new.app <> 'MART'::app_brand or new.seller_category_id is null then
    return new;
  end if;

  select c.id into root_id
    from taxonomy.categories c
   where c.id = new.seller_category_id
     and c.app::text = 'MART'
     and c.parent_id is null
     and c.is_active;

  if root_id is null then
    raise exception 'seller_category_id % is not an active MART root category',
      new.seller_category_id using errcode = 'check_violation';
  end if;

  if new.seller_subcategory_id is not null and not exists (
    select 1 from taxonomy.categories c
     where c.id = new.seller_subcategory_id
       and c.parent_id = new.seller_category_id
  ) then
    raise exception 'seller_subcategory_id % is not a child of %',
      new.seller_subcategory_id, new.seller_category_id using errcode = 'check_violation';
  end if;

  return new;
end $$;

drop trigger if exists stores_mart_category_guard on directory.stores;
create trigger stores_mart_category_guard
  before insert or update of app, seller_category_id, seller_subcategory_id on directory.stores
  for each row execute function directory.stores_mart_category_guard();
```


---

## 0193_seller_drain_and_purge.sql

`server/supabase/migrations/0193_seller_drain_and_purge.sql`  (115 lines)


```sql
-- 0193 — Seller "Drain & Purge": two-phase seller deletion.
--
-- Why: Super Admin deletes a seller while their orders are still in delivery. The seller must vanish
-- from customers immediately, yet every live order has to finish first — and once it has, the seller's
-- rows (catalogue, menus, stores, inventory, ads, KYC, media) are hard-deleted. A paid receipt must
-- survive that: `checkout.order_items` freezes the line (name/variant/unit price) and marks the line
-- `item_removed`, while its `product_id`/`store_id` detach to NULL. Financial rows (payouts,
-- settlement ledger, ad wallet ledger) detach the same way so tax audits never break and the delete
-- never fails with 23503.
--
-- Additive + re-runnable. Enum value is added before any statement that uses it (the Go migrator runs
-- each statement in its own implicit transaction).

-- ---------------------------------------------------------------- two-phase status
alter type seller_status add value if not exists 'PENDING_DELETION';

alter table sellers.sellers add column if not exists deletion_requested_at timestamptz;
alter table sellers.sellers add column if not exists deletion_requested_by text;

create index if not exists sellers_pending_deletion_idx
  on sellers.sellers (deletion_requested_at)
  where status = 'PENDING_DELETION';

-- ---------------------------------------------------------------- frozen order lines
alter table checkout.order_items add column if not exists image_url text not null default '';
alter table checkout.order_items add column if not exists item_removed boolean not null default false;

-- One-time backfill so lines placed before this column existed still render an image on the receipt.
update checkout.order_items oi
   set image_url = coalesce(nullif(p.image_url, ''), nullif(p.emoji, ''), '')
  from catalog.products p
 where oi.product_id = p.id
   and oi.image_url = '';

-- ---------------------------------------------------------------- receipts outlive the catalogue
-- `checkout.order_items.product_id` holds a catalog.products id for Mart/Pharma lines and a
-- `directory.menus.dish_id` for Food lines, so it can never carry a foreign key to one catalogue
-- table without rejecting every food receipt. The purge detaches it (product_id = null) in the same
-- transaction that deletes the catalogue, and the frozen name/variant/unit price/image below keep the
-- receipt readable. Any legacy constraint is dropped so the delete can never hit 23503.
alter table checkout.order_items drop constraint if exists order_items_product_id_fkey;

alter table checkout.order_items drop constraint if exists order_items_store_id_fkey;
alter table checkout.order_items add constraint order_items_store_id_fkey
  foreign key (store_id) references directory.stores (id) on delete set null;

-- ---------------------------------------------------------------- financial rows detach, never vanish
alter table payments.payouts alter column seller_id drop not null;
alter table payments.payouts drop constraint if exists payouts_seller_id_fkey;
alter table payments.payouts add constraint payouts_seller_id_fkey
  foreign key (seller_id) references sellers.sellers (seller_id) on delete set null;

alter table payments.settlement_ledger alter column seller_id drop not null;
alter table payments.settlement_ledger drop constraint if exists settlement_ledger_seller_id_fkey;
alter table payments.settlement_ledger add constraint settlement_ledger_seller_id_fkey
  foreign key (seller_id) references sellers.sellers (seller_id) on delete set null;

alter table ads.wallet_ledger alter column seller_id drop not null;
alter table ads.wallet_ledger drop constraint if exists wallet_ledger_seller_id_fkey;
alter table ads.wallet_ledger add constraint wallet_ledger_seller_id_fkey
  foreign key (seller_id) references sellers.sellers (seller_id) on delete set null;

-- ---------------------------------------------------------------- R2 object purge queue
-- The purge transaction cannot talk to R2, so it queues the seller's object keys here; the media
-- sweeper drains the queue with DeleteObject and removes the row once R2 confirms.
create table if not exists media.purge_queue (
  id         bigserial primary key,
  bucket     text not null default '',
  object_key text not null,
  reason     text not null default '',
  queued_at  timestamptz not null default now(),
  unique (bucket, object_key)
);

create index if not exists purge_queue_queued_at_idx on media.purge_queue (queued_at);
create table if not exists sellers.purge_queue (
  seller_id text primary key references sellers.sellers (seller_id) on delete cascade,
  queued_at timestamptz not null default now()
);

-- Every terminal order transition checks whether its seller was waiting for the drain to finish and,
-- if this was the last non-terminal order, queues the seller for the Go purge worker. Doing it here
-- (not in one handler) means every path that can finish an order — seller status update, delivery
-- drop, customer cancel — triggers the purge exactly once.
create or replace function checkout.queue_drained_seller_purges() returns trigger
language plpgsql
as $$
declare
  active text[] := array['Processing','Shipped','PACKED','ACCEPTED','OUT_FOR_DELIVERY','NEW'];
begin
  if new.status::text = any(active) or not (old.status::text = any(active)) then
    return null;
  end if;
  insert into sellers.purge_queue (seller_id)
  select distinct st.seller_id
    from directory.stores st
    join sellers.sellers se on se.seller_id = st.seller_id
   where se.status = 'PENDING_DELETION'
     and st.id in (select store_id from checkout.order_items
                    where order_id = new.order_id and store_id is not null)
     and not exists (
           select 1
             from checkout.orders o
             join checkout.order_items oi on oi.order_id = o.order_id
            where oi.store_id = st.id
              and o.status::text = any(active)
         )
  on conflict (seller_id) do nothing;
  return null;
end $$;

drop trigger if exists orders_queue_seller_purge on checkout.orders;
create trigger orders_queue_seller_purge
  after update of status on checkout.orders
  for each row execute function checkout.queue_drained_seller_purges();
```


# 4. SUPER ADMIN (Next.js portal)


---

## Sellers list — page.tsx

`client/web/platform/app/admin/super/sellers/page.tsx`  (8 lines)


```tsx
import { pageMetadata } from "@/lib/seo";
import PageClient from "./page.client";

export const metadata = pageMetadata("All sellers", "Global seller list with power to approve, suspend or override state decisions.");

export default function Page() {
  return <PageClient />;
}
```


---

## Sellers list + row + detail sheet — page.client.tsx

`client/web/platform/app/admin/super/sellers/page.client.tsx`  (381 lines)


```tsx
"use client";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { PageHeader } from "@/components/patterns/PageHeader";
import { SectionCard } from "@/components/patterns/SectionCard";
import { ComponentHelp } from "@/components/patterns/ComponentHelp";
import { DataShell, EmptyState } from "@/components/patterns/DataState";
import { FilterChip } from "@/components/patterns/FilterChip";
import { SectorPill, StatusPill } from "@/components/patterns/Pills";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { SellerCredentialCard } from "@/components/patterns/SellerCredentialCard";
import { SellerDeletionCard } from "@/components/sellers/SellerDeletionCard";
import { Switch } from "@/components/ui/switch";
import { formatDate } from "@/lib/format";
import { ApiError } from "@/lib/api/http";
import { cancelSellerDeletion, setSellerStatus, updateStoreCustomerVisibility } from "@/lib/api";
import { usePortalLoading, useSellers } from "@/lib/api/hooks";
import type { SellerLoginCredential, SellerRecord, SellerStatus } from "@/data/types";


const STATUSES: (SellerStatus | "ALL")[] = [
  "ALL",
  "PENDING_REVIEW",
  "ACTIVE",
  "SUSPENDED",
  "REJECTED",
  "PENDING_DELETION",
];

function SuperSellers() {
  const loading = usePortalLoading();
  const [status, setStatus] = useState<SellerStatus | "ALL">("ALL");
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [visibilityBusy, setVisibilityBusy] = useState<string | null>(null);
  // A seller whose removal is being started from the list: the sheet reuses the detail page's
  // preview-backed confirmation.
  const [removing, setRemoving] = useState<SellerRecord | null>(null);
  const [cancelBusy, setCancelBusy] = useState<string | null>(null);
  // The one-time login minted by an activation. It exists only in this response, so it is held here
  // until the admin dismisses the sheet — closing it really does end the chance to share it.
  const [issued, setIssued] = useState<{
    sellerId: string;
    shopName: string;
    phone?: string | undefined;
    credential: SellerLoginCredential;
  } | null>(null);
  const sellers = useSellers({ status });
  const needle = query.trim().toLowerCase();
  // Phone numbers reach the admin in every shape (+91 98765 43210, 098765-43210, bare digits), so a
  // digit-only comparison runs alongside the literal one.
  const needleDigits = needle.replace(/\D/g, "");
  const rows = sellers.filter((s) => {
    if (!needle) return true;
    if (s.shopName.toLowerCase().includes(needle)) return true;
    if (s.contactEmail?.toLowerCase().includes(needle)) return true;
    if (s.contactPhone?.toLowerCase().includes(needle)) return true;
    if (needleDigits.length >= 3 && s.contactPhone?.replace(/\D/g, "").includes(needleDigits)) {
      return true;
    }
    return s.districtCode?.toLowerCase() === needle || s.stateCode.toLowerCase() === needle;
  });

  const activate = async (seller: SellerRecord) => {
    setBusy(seller.sellerId);
    try {
      const credential = await setSellerStatus(
        seller.sellerId,
        "ACTIVE",
        "Super admin override: activated",
      );
      if (credential) {
        setIssued({
          sellerId: seller.sellerId,
          shopName: seller.shopName,
          phone: seller.contactPhone,
          credential,
        });
      } else if (credential === null) {
        toast.success("Seller activated");
      }
    } catch (err) {
      toast.error("Could not activate the seller", {
        description: err instanceof ApiError ? err.message : err instanceof Error ? err.message : undefined,
      });
    } finally {
      setBusy(null);
    }
  };

  const suspend = async (seller: SellerRecord) => {
    setBusy(seller.sellerId);
    try {
      await setSellerStatus(seller.sellerId, "SUSPENDED", "Super admin override: suspended");
      toast.success("Seller suspended");
    } catch (err) {
      toast.error("Could not suspend the seller", {
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setBusy(null);
    }
  };

  const setVisibility = async (seller: SellerRecord, visible: boolean) => {
    if (!seller.storeId) return;
    setVisibilityBusy(seller.sellerId);
    try {
      // The seller name and registered address are one customer-facing identity: both follow the
      // same switch so the app never shows a half-hidden shop.
      await updateStoreCustomerVisibility(seller.storeId, visible, visible);
      toast.success(
        visible
          ? `${seller.shopName} is visible in the customer app`
          : `${seller.shopName} now shows as “Faazio store” with no address`,
      );
    } catch (err) {
      toast.error("Could not update customer visibility", {
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setVisibilityBusy(null);
    }
  };

  const cancelRemoval = async (seller: SellerRecord) => {
    setCancelBusy(seller.sellerId);
    try {
      await cancelSellerDeletion(seller.sellerId);
      toast.success(`${seller.shopName} restored — removal cancelled`);
    } catch (err) {
      toast.error("Could not cancel the removal", {
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setCancelBusy(null);
    }
  };

  return (
    <div className="space-y-4">
      <PageHeader
        title="Sellers"
        description="You can override any district admin decision; the override is logged."
      />

      <SectionCard bodyClassName="p-0">
        <div className="flex flex-wrap items-center gap-2 border-b border-border p-3">
          <div className="flex items-center gap-1.5">
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search name, phone, email, district or state"
              type="search"
              aria-label="Search sellers by name, phone, email, district or state"
              className="h-9 w-72"
            />
            <ComponentHelp id="seller-search" label="About searching sellers" />
          </div>
          {STATUSES.map((option) => (
            <FilterChip
              key={option}
              label={option === "ALL" ? "All" : option.replace("_", " ")}
              active={status === option}
              onClick={() => setStatus(option)}
            />
          ))}
          <ComponentHelp id="status-filter" label="About the status filter" />
        </div>
        <DataShell
          loading={loading}
          isEmpty={rows.length === 0}
          empty={<EmptyState title="No sellers match" description="Clear the filters to see every seller." />}
        >
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Business</TableHead>
                <TableHead>District</TableHead>
                <TableHead>Vendors</TableHead>
                <TableHead>Mart category</TableHead>
                <TableHead>Applied</TableHead>
                <TableHead className="text-right">Rating</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Customer view</TableHead>
                <TableHead className="text-right">
                  <span className="inline-flex items-center gap-1.5">
                    Override
                    <ComponentHelp id="seller-activate" label="About activating a seller" />
                    <ComponentHelp id="seller-suspend" label="About suspending a seller" />
                  </span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((seller) => (
                <TableRow key={seller.sellerId} className="h-12">
                  <TableCell className="text-[13px] font-medium">
                    <Link
                      href={`/admin/district/sellers/${seller.sellerId}`}
                      className="text-primary hover:underline"
                    >
                      {seller.shopName}
                    </Link>
                    {seller.contactPhone || seller.contactEmail ? (
                      <span className="block text-[11px] font-normal text-muted-foreground">
                        {[seller.contactPhone, seller.contactEmail].filter(Boolean).join(" · ")}
                      </span>
                    ) : null}
                  </TableCell>
                  <TableCell className="num text-[13px] font-medium">
                    {seller.districtCode ?? seller.stateCode}
                  </TableCell>
                  <TableCell>
                    <span className="flex flex-wrap gap-1">
                      {(seller.vendorApps ?? []).map((app) => (
                        <SectorPill key={app} sector={app} />
                      ))}
                      {!seller.vendorApps?.length ? (
                        <span className="text-[12px] text-muted-foreground">No vendor</span>
                      ) : null}
                    </span>
                  </TableCell>
                  <TableCell className="max-w-[200px]">
                    {seller.vendorCategoryName ? (
                      <span className="block">
                        <span className="block truncate text-[12px] font-medium">
                          {seller.vendorCategoryName}
                        </span>
                        <span className="block truncate text-[11px] text-muted-foreground">
                          {seller.vendorSubCategoryName || "No sub-category"}
                        </span>
                      </span>
                    ) : (
                      <span className="text-[12px] text-muted-foreground">—</span>
                    )}
                  </TableCell>
                  <TableCell className="num text-[12px]">{formatDate(seller.createdAt)}</TableCell>
                  <TableCell className="num text-right">{seller.rating.toFixed(1)}</TableCell>
                  <TableCell>
                    <StatusPill status={seller.status} />
                    {seller.status === "PENDING_DELETION" ? (
                      <span className="mt-1 block text-[11px] font-medium text-destructive">
                        Scheduled for deletion ({seller.activeOrderCount ?? 0} active order
                        {(seller.activeOrderCount ?? 0) === 1 ? "" : "s"} left)
                      </span>
                    ) : null}
                  </TableCell>
                  <TableCell className="text-right">
                    {seller.status === "ACTIVE" && seller.storeId ? (
                      <Switch
                        checked={seller.showSellerName !== false && seller.showAddress !== false}
                        disabled={visibilityBusy === seller.sellerId}
                        aria-label={`Show ${seller.shopName} name and address to customers`}
                        onCheckedChange={(checked) => void setVisibility(seller, checked)}
                      />
                    ) : (
                      <span className="text-[12px] text-muted-foreground">—</span>
                    )}
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="flex justify-end gap-2">
                      <Link
                        href={`/admin/super/sellers/${seller.sellerId}`}
                        className="focus-ringed inline-flex h-7 items-center rounded-md border border-border bg-card px-2.5 text-[12px] font-medium text-foreground hover:border-primary/40"
                      >
                        View
                      </Link>
                      <Button
                        size="sm"
                        disabled={
                          seller.status === "ACTIVE" ||
                          seller.status === "PENDING_DELETION" ||
                          busy === seller.sellerId
                        }
                        onClick={() => void activate(seller)}
                      >
                        {busy === seller.sellerId ? "Activating…" : "Activate"}
                      </Button>
                      <Button
                        size="sm"
                        variant="destructive"
                        disabled={
                          seller.status === "SUSPENDED" ||
                          seller.status === "PENDING_DELETION" ||
                          busy === seller.sellerId
                        }
                        onClick={() => void suspend(seller)}
                      >
                        Suspend
                      </Button>
                      {seller.status === "PENDING_DELETION" ? (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={cancelBusy === seller.sellerId}
                          onClick={() => void cancelRemoval(seller)}
                        >
                          {cancelBusy === seller.sellerId ? "Restoring…" : "Cancel deletion"}
                        </Button>
                      ) : (
                        <Button
                          size="sm"
                          variant="outline"
                          className="border-destructive/50 text-destructive hover:bg-destructive/10"
                          onClick={() => setRemoving(seller)}
                        >
                          Delete seller
                        </Button>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </DataShell>
      </SectionCard>

      <Sheet open={Boolean(removing)} onOpenChange={(next) => !next && setRemoving(null)}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-lg">
          <SheetHeader>
            <SheetTitle>Delete {removing?.shopName ?? "seller"}</SheetTitle>
            <SheetDescription>
              Check the live orders and data attached to this seller before confirming.
            </SheetDescription>
          </SheetHeader>
          {removing ? (
            <div className="px-4 pb-6">
              <SellerDeletionCard
                sellerId={removing.sellerId}
                initialOpen
                onChanged={() => setRemoving(null)}
              />
            </div>
          ) : null}
        </SheetContent>
      </Sheet>

      <Sheet open={Boolean(issued)} onOpenChange={(next) => !next && setIssued(null)}>
        <SheetContent className="w-full sm:max-w-md">
          <SheetHeader>
            <SheetTitle>Seller login for {issued?.shopName ?? "seller"}</SheetTitle>
            <SheetDescription>
              Provisioned automatically on approval. Share it once; the temporary password is never
              stored in the clear.
            </SheetDescription>
          </SheetHeader>
          {issued ? (
            <div className="px-4 pb-6">
              <SellerCredentialCard
                credential={issued.credential}
                shopName={issued.shopName}
                phone={issued.phone}
              />
            </div>
          ) : null}
        </SheetContent>
      </Sheet>
    </div>
  );
}

export default SuperSellers;
```


---

## Seller detail — page.tsx

`client/web/platform/app/admin/super/sellers/[id]/page.tsx`  (11 lines)


```tsx
import { pageMetadata } from "@/lib/seo";
import PageClient from "./page.client";

export const metadata = pageMetadata(
  "Seller ledger",
  "Product performance, platform fee, settlement balance and view-to-order conversion for one seller.",
);

export default function Page() {
  return <PageClient />;
}
```


---

## Seller detail view — page.client.tsx

`client/web/platform/app/admin/super/sellers/[id]/page.client.tsx`  (714 lines)


```tsx
"use client";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { useLiveJson } from "@/lib/api/live";
import { PageHeader } from "@/components/patterns/PageHeader";
import { SectionCard } from "@/components/patterns/SectionCard";
import { DataShell, EmptyState } from "@/components/patterns/DataState";
import { FilterChip } from "@/components/patterns/FilterChip";
import { KpiStrip } from "@/components/patterns/KpiCard";
import { SellerPayoutBoard } from "@/components/payouts/SellerPayoutBoard";
import { SellerDeletionCard } from "@/components/sellers/SellerDeletionCard";
import { ShopCategoryReview } from "@/components/patterns/ShopCategoryReview";
import { GmvTrend, OrdersTrend } from "@/components/patterns/Charts";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatDateTime, formatINR, formatNumber, formatPercent } from "@/lib/format";
import { Switch } from "@/components/ui/switch";
import { ImagePreviewDialog, type PreviewItem } from "@/components/patterns/ImagePreviewDialog";
import { SellerDocumentsOnFile } from "@/components/patterns/SellerDocumentsOnFile";
import { SellerShopList } from "@/components/patterns/SellerShopList";
import type { KycDocument, SellerDetail } from "@/data/types";
import {
  fetchPrivateDocumentUrl,
  fetchSellerDetail,
  requestSellerDocument,
  updateStoreCustomerVisibility,
  updateVendorPlatformFee,
  verifySellerDocument,
  type SellerDevices,
  type SellerLedger,
  type SellerLedgerStore,
} from "@/lib/api";

/** Daily · weekly · monthly order windows, all rolling IST days the gateway counts. */
const WINDOWS = [
  { days: 1, label: "Today" },
  { days: 7, label: "7 days" },
  { days: 30, label: "30 days" },
] as const;

const PRICE_BANDS = [
  { id: "ALL", label: "All prices", test: (_: number) => true },
  { id: "UNDER_200", label: "Under ₹200", test: (p: number) => p < 20000 },
  { id: "MID", label: "₹200 – ₹999", test: (p: number) => p >= 20000 && p < 100000 },
  { id: "PREMIUM", label: "₹1,000+", test: (p: number) => p >= 100000 },
] as const;

type SortKey = "views" | "orders" | "gmv";

export default function SellerLedgerPage() {
  const { id } = useParams<{ id: string }>();
  const [days, setDays] = useState<number>(30);
  // Live poll: the ledger re-reads on its own cadence, on focus and after any write, so there is
  // no refresh button and no skeleton flash between ticks (ETag 304s keep the same data object).
  const { data: ledger, error, loading, refresh } = useLiveJson<SellerLedger>(
    id ? `/admin/sellers/${encodeURIComponent(id)}/ledger?days=${days}` : null,
  );
  // Live poll: sign-ins appear and drop off on their own (the seller signs in from their phone
  // while this page is open), so this shares the ledger's polling cadence and ETag behaviour.
  const {
    data: sessions,
    error: sessionsError,
    loading: sessionsLoading,
  } = useLiveJson<SellerDevices>(id ? `/admin/sellers/${encodeURIComponent(id)}/devices` : null);

  const [category, setCategory] = useState("ALL");
  const [band, setBand] = useState<string>("ALL");
  const [sort, setSort] = useState<SortKey>("views");

  const [feeStore, setFeeStore] = useState<{ storeId: string; shopName: string } | null>(null);
  const [feeInput, setFeeInput] = useState("");
  const [savingFee, setSavingFee] = useState(false);
  const [visibilityBusy, setVisibilityBusy] = useState<string | null>(null);

  // The document half of the review (shop photos, licences, KYC files) is the same surface the district
  // console renders: read it from the seller detail endpoint and write through the same gateway actions,
  // so a Super Admin can inspect and chase a licence without bouncing to another console.
  const [detail, setDetail] = useState<SellerDetail | null>(null);
  const [docsBusy, setDocsBusy] = useState(false);
  const [preview, setPreview] = useState<{ items: PreviewItem[]; index: number } | null>(null);

  const loadDetail = useCallback(async () => {
    try {
      const next = await fetchSellerDetail(id);
      if (next) setDetail(next);
    } catch {
      // The ledger below still renders; the document card simply keeps its last known state.
    }
  }, [id]);

  useEffect(() => {
    void loadDetail();
  }, [loadDetail]);

  const requestDoc = useCallback(
    async (docType: KycDocument["docType"], storeId?: string) => {
      setDocsBusy(true);
      try {
        const next = await requestSellerDocument(id, docType, "", storeId);
        if (next) setDetail(next);
        toast.success(`Asked the seller to re-upload the ${docType.replace(/_/g, " ").toLowerCase()}`);
      } catch (err) {
        toast.error("Could not send the document request", {
          description: err instanceof Error ? err.message : undefined,
        });
      } finally {
        setDocsBusy(false);
      }
    },
    [id],
  );

  const verifyDoc = useCallback(
    async (doc: KycDocument) => {
      setDocsBusy(true);
      try {
        const next = await verifySellerDocument(id, doc.docType);
        if (next) setDetail(next);
        toast.success(`${doc.docType.replace(/_/g, " ")} verified`);
      } catch {
        toast.error("Could not verify this document");
      } finally {
        setDocsBusy(false);
      }
    },
    [id],
  );

  const openDoc = useCallback(async (doc: KycDocument) => {
    if (!doc.assetId) {
      toast.error("This document has no downloadable file");
      return;
    }
    try {
      const url = await fetchPrivateDocumentUrl(doc.assetId);
      if (!url) {
        toast.error("This document has no downloadable file");
        return;
      }
      setPreview({ items: [{ url, label: doc.docType.replace(/_/g, " ") }], index: 0 });
    } catch {
      toast.error("Could not open this document");
    }
  }, []);

  const saveShopFee = useCallback(
    async (storeId: string, pct: number) => {
      try {
        await updateVendorPlatformFee(id, storeId, pct);
        toast.success(`Platform fee set to ${pct}%`);
        refresh();
        void loadDetail();
      } catch (err) {
        toast.error("Could not update the platform fee", {
          description: err instanceof Error ? err.message : undefined,
        });
      }
    },
    [id, loadDetail, refresh],
  );

  const products = useMemo(() => {
    if (!ledger) return [];
    const priceBand = PRICE_BANDS.find((b) => b.id === band) ?? PRICE_BANDS[0];
    const rows = ledger.products.filter(
      (p) => (category === "ALL" || p.category === category) && priceBand.test(p.pricePaisa),
    );
    return [...rows].sort((a, b) => {
      if (sort === "orders") return b.orders - a.orders;
      if (sort === "gmv") return b.gmvPaisa - a.gmvPaisa;
      return b.views - a.views;
    });
  }, [band, category, ledger, sort]);

  const categories = useMemo(() => {
    const set = new Set<string>();
    for (const p of ledger?.products ?? []) if (p.category) set.add(p.category);
    return [...set].sort();
  }, [ledger]);

  const openFee = useCallback((storeId: string, shopName: string, pct: number) => {
    setFeeStore({ storeId, shopName });
    setFeeInput(String(pct));
  }, []);

  const saveFee = useCallback(async () => {
    if (!feeStore) return;
    const pct = Number(feeInput);
    if (!Number.isFinite(pct) || pct < 0 || pct > 100) {
      toast.error("Platform fee must be between 0 and 100");
      return;
    }
    setSavingFee(true);
    try {
      await updateVendorPlatformFee(id, feeStore.storeId, pct);
      toast.success(`Platform fee set to ${pct}% for ${feeStore.shopName}`);
      setFeeStore(null);
      // The fee panel and the totals both come from the ledger: revalidate instead of waiting
      // for the next poll tick.
      await refresh();
    } catch (err) {
      toast.error("Could not update the platform fee", {
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSavingFee(false);
    }
  }, [feeInput, feeStore, id, refresh]);

  const setCustomerVisibility = useCallback(
    async (store: SellerLedgerStore, visible: boolean) => {
      setVisibilityBusy(store.storeId);
      try {
        // One switch governs the whole customer-facing identity: the seller name and the
        // registered address move together so a shopper never sees a half-hidden shop.
        await updateStoreCustomerVisibility(store.storeId, visible, visible);
        toast.success(
          visible
            ? `${store.shopName} is visible in the customer app`
            : `${store.shopName} now shows as “Faazio store” with no address`,
        );
        await refresh();
      } catch (err) {
        toast.error("Could not update customer visibility", {
          description: err instanceof Error ? err.message : undefined,
        });
      } finally {
        setVisibilityBusy(null);
      }
    },
    [refresh],
  );

  const title = ledger?.sellerName ?? (loading ? "Seller ledger" : "Seller not found");
  const shop = ledger?.shopName ?? "";
  const cycle = ledger?.payoutCycle;

  if (!loading && !ledger && error) {
    return (
      <EmptyState
        title="Seller ledger unavailable"
        description={error}
        action={
          <Link href="/admin/super/sellers" className="text-[13px] font-medium text-primary">
            Back to sellers
          </Link>
        }
      />
    );
  }

  const totals = ledger?.totals;
  const avgOrders = totals && totals.uniqueDays > 0 ? totals.orders / totals.uniqueDays : 0;
  const conversion = totals && totals.views > 0 ? (totals.orders / totals.views) * 100 : 0;

  return (
    <div className="space-y-5">
      <PageHeader
        title={title}
        description={
          shop
            ? `${shop} · Platform split and settlement for this seller. Updates live — payouts stay on the cycle the seller set in their portal settings.`
            : "Platform split and settlement for this seller. Updates live."
        }
        actions={
          <Link
            href="/admin/super/sellers"
            className="focus-ringed rounded-md border border-border bg-card px-3 py-1.5 text-[13px] text-muted-foreground hover:text-foreground"
          >
            All sellers
          </Link>
        }
      />

      <div className="flex flex-wrap items-center gap-2">
        {WINDOWS.map((w) => (
          <FilterChip
            key={w.days}
            label={w.label}
            active={days === w.days}
            onClick={() => setDays(w.days)}
          />
        ))}
        {cycle ? (
          <span className="num ml-auto text-[12px] text-muted-foreground">
            Payout cycle · {cycle === "WEEKLY" ? "Weekly" : "Monthly"}
          </span>
        ) : null}
      </div>

      {totals ? (
        <KpiStrip
          items={[
            { label: "Orders", value: formatNumber(totals.orders) },
            { label: "Gross sales", value: formatINR(totals.gmvPaisa) },
            { label: "Platform fee", value: formatINR(totals.feePaisa) },
            { label: "Seller net", value: formatINR(totals.netPaisa) },
            { label: "Avg orders / day", value: avgOrders.toFixed(1) },
            { label: "Views → orders", value: formatPercent(conversion) },
          ]}
        />
      ) : null}

      <ShopCategoryReview
        sellerId={id}
        stores={ledger?.stores ?? []}
        loading={loading}
        error={error}
        onSaved={refresh}
      />

      <SectionCard
        title="Shop photos and licences"
        description="Every shop with its gallery and its one licence — FSSAI for food, the registration certificate for Mart, the drug licence for pharmacy. Preview a file, verify it, or ask the seller to re-upload it; the request lands in their seller app and the new file replaces the one shown here."
      >
        {detail ? (
          <div className="space-y-4">
            <SellerShopList
              vendors={detail.vendors ?? []}
              requests={detail.documentRequests ?? []}
              busy={docsBusy}
              isInquiry={detail.status === "INQUIRY"}
              onRequestDoc={requestDoc}
              onSaveFee={saveShopFee}
            />
            <div className="border-t border-border pt-4">
              <SellerDocumentsOnFile
                seller={detail}
                docs={detail.kycDocuments ?? []}
                isInquiry={detail.status === "INQUIRY"}
                revealed
                busy={docsBusy}
                pendingDocRequests={
                  new Set(
                    (detail.documentRequests ?? [])
                      .filter((r) => r.status === "PENDING")
                      .map((r) => r.docType),
                  )
                }
                missingDocTypes={[]}
                onVerify={(doc) => void verifyDoc(doc)}
                onOpen={(doc) => void openDoc(doc)}
                onRequest={(docType) => void requestDoc(docType)}
              />
            </div>
          </div>
        ) : (
          <p className="text-[13px] text-muted-foreground">Loading the seller's documents…</p>
        )}
      </SectionCard>

      <ImagePreviewDialog
        open={preview !== null}
        onOpenChange={(open) => {
          if (!open) setPreview(null);
        }}
        items={preview?.items ?? []}
        index={preview?.index ?? 0}
        title="Document preview"
      />

      <SectionCard
        title="Signed-in devices"
        description="Every seller login that is still signed in — the web portal and the seller app alike. Signing out, or a session running past its expiry, drops the device off this list."
        actions={
          <span
            className="num rounded-full border border-border bg-muted px-2.5 py-0.5 text-[12px] text-muted-foreground"
            aria-live="polite"
          >
            {sessions ? `${formatNumber(sessions.total)} signed in` : "—"}
          </span>
        }
        bodyClassName="p-0"
      >
        <DataShell
          loading={sessionsLoading}
          error={sessionsError}
          isEmpty={(sessions?.devices.length ?? 0) === 0}
          empty={
            <EmptyState
              title="No devices signed in"
              description="The seller is signed out everywhere, or every session has expired. They reappear here on their next sign-in."
            />
          }
        >
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Device</TableHead>
                <TableHead>Signed in as</TableHead>
                <TableHead>Signed in</TableHead>
                <TableHead>Last active</TableHead>
                <TableHead>Session expires</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(sessions?.devices ?? []).map((device) => (
                <TableRow key={device.sessionId}>
                  <TableCell className="whitespace-nowrap text-[13px]">{device.device}</TableCell>
                  <TableCell className="max-w-[260px]">
                    <span className="block truncate text-[13px]">{device.email}</span>
                    <span className="block text-[11px] text-muted-foreground">
                      {[device.name, device.subRole?.replace(/_/g, " ").toLowerCase()]
                        .filter(Boolean)
                        .join(" · ") || device.role}
                    </span>
                  </TableCell>
                  <TableCell className="num whitespace-nowrap text-[12px] text-muted-foreground">
                    {formatDateTime(device.signedInAt)}
                  </TableCell>
                  <TableCell className="num whitespace-nowrap text-[12px] text-muted-foreground">
                    {formatDateTime(device.lastSeenAt)}
                  </TableCell>
                  <TableCell className="num whitespace-nowrap text-[12px] text-muted-foreground">
                    {formatDateTime(device.expiresAt)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </DataShell>
      </SectionCard>

      <SectionCard
        title="Sales and visits"
        description="Orders and gross sales per IST day in the selected window. Visits count one view per signed-in customer per product per day."
      >
        <DataShell loading={loading} error={error}>
          {ledger && ledger.series.length > 0 ? (
            <div className="grid gap-4 lg:grid-cols-2">
              <div>
                <p className="mb-2 text-[12px] text-muted-foreground">Gross sales</p>
                <GmvTrend data={ledger.series} height={200} />
              </div>
              <div>
                <p className="mb-2 text-[12px] text-muted-foreground">Orders</p>
                <OrdersTrend data={ledger.series} height={200} />
              </div>
            </div>
          ) : (
            <EmptyState
              title="No sales in this window"
              description="Widen the window to see the seller's daily orders and gross sales."
            />
          )}
        </DataShell>
      </SectionCard>

      <SectionCard
        title="Customer visibility"
        description="Show this seller's name and registered address in the Mart, Food and Pharma customer app. Switched off, shoppers see “Faazio store” with no address."
        bodyClassName="p-0"
      >
        <DataShell
          loading={loading}
          error={error}
          isEmpty={(ledger?.stores.length ?? 0) === 0}
          empty={
            <EmptyState
              title="No stores on this seller"
              description="A store appears here once the seller's shop is approved."
            />
          }
        >
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Store</TableHead>
                <TableHead>Customer sees</TableHead>
                <TableHead className="text-right">Show name &amp; address</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(ledger?.stores ?? []).map((store) => {
                // Either flag off means the shopper never gets the seller identity.
                const visible = store.showSellerName !== false && store.showAddress !== false;
                return (
                  <TableRow key={store.storeId}>
                    <TableCell className="text-[13px]">{store.shopName}</TableCell>
                    <TableCell className="text-[12px] text-muted-foreground">
                      {visible ? (
                        <span>
                          {store.shopName}
                          <span className="block text-[11px]">Registered address shown</span>
                        </span>
                      ) : (
                        <span>
                          Faazio store
                          <span className="block text-[11px]">Address hidden</span>
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="text-right">
                      <Switch
                        checked={visible}
                        disabled={visibilityBusy === store.storeId}
                        aria-label={`Show ${store.shopName} name and address to customers`}
                        onCheckedChange={(checked) => void setCustomerVisibility(store, checked)}
                      />
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </DataShell>
      </SectionCard>

      <SectionCard
        title="Store platform fee"
        description="Each store carries its own commission percentage. The gateway re-checks the platform floor when you save."
        bodyClassName="p-0"
      >
        <DataShell
          loading={loading}
          error={error}
          isEmpty={(ledger?.stores.length ?? 0) === 0}
          empty={
            <EmptyState
              title="No stores on this seller"
              description="A store appears here once the seller's shop is approved."
            />
          }
        >
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Store</TableHead>
                <TableHead className="text-right">Platform fee</TableHead>
                <TableHead className="text-right">Change</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(ledger?.stores ?? []).map((store) => (
                <TableRow key={store.storeId}>
                  <TableCell className="text-[13px]">{store.shopName}</TableCell>
                  <TableCell className="num text-right">{formatPercent(store.platformFeePct)}</TableCell>
                  <TableCell className="text-right">
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => openFee(store.storeId, store.shopName, store.platformFeePct)}
                    >
                      Edit fee
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </DataShell>
      </SectionCard>

      <SectionCard
        title="Product performance"
        description="Every live product with its visits, orders and the fee those orders earn the platform in this window."
        bodyClassName="p-0"
        actions={
          <span className="num text-[12px] text-muted-foreground">
            {products.length} of {ledger?.products.length ?? 0}
          </span>
        }
      >
        <div className="flex flex-wrap items-end gap-2 border-b border-border px-4 py-3">
          <div className="space-y-1">
            <Label htmlFor="ledger-category" className="text-[11px] text-muted-foreground">
              Category
            </Label>
            <select
              id="ledger-category"
              className="h-9 rounded-md border border-border bg-background px-3 text-[13px]"
              value={category}
              onChange={(e) => setCategory(e.target.value)}
            >
              <option value="ALL">All categories</option>
              {categories.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="ledger-band" className="text-[11px] text-muted-foreground">
              Price
            </Label>
            <select
              id="ledger-band"
              className="h-9 rounded-md border border-border bg-background px-3 text-[13px]"
              value={band}
              onChange={(e) => setBand(e.target.value)}
            >
              {PRICE_BANDS.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.label}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="ledger-sort" className="text-[11px] text-muted-foreground">
              Sort
            </Label>
            <select
              id="ledger-sort"
              className="h-9 rounded-md border border-border bg-background px-3 text-[13px]"
              value={sort}
              onChange={(e) => setSort(e.target.value as SortKey)}
            >
              <option value="views">Most viewed</option>
              <option value="orders">Most ordered</option>
              <option value="gmv">Highest sales</option>
            </select>
          </div>
        </div>

        <DataShell
          loading={loading}
          error={error}
          isEmpty={products.length === 0}
          empty={
            <EmptyState
              title="No products match these filters"
              description="Clear the category or price filter, or widen the window."
            />
          }
        >
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Product</TableHead>
                <TableHead>Category</TableHead>
                <TableHead className="text-right">Price</TableHead>
                <TableHead className="text-right">Views</TableHead>
                <TableHead className="text-right">Orders</TableHead>
                <TableHead className="text-right">Views → orders</TableHead>
                <TableHead className="text-right">Sales</TableHead>
                <TableHead className="text-right">Platform fee</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {products.map((p) => (
                <TableRow key={p.productId}>
                  <TableCell className="max-w-[240px] truncate text-[13px]">{p.name}</TableCell>
                  <TableCell className="text-[12px] text-muted-foreground">{p.category || "—"}</TableCell>
                  <TableCell className="num text-right">{formatINR(p.pricePaisa)}</TableCell>
                  <TableCell className="num text-right">{formatNumber(p.views)}</TableCell>
                  <TableCell className="num text-right">{formatNumber(p.orders)}</TableCell>
                  <TableCell className="num text-right">
                    {p.views > 0 ? formatPercent((p.orders / p.views) * 100) : "—"}
                  </TableCell>
                  <TableCell className="num text-right">{formatINR(p.gmvPaisa)}</TableCell>
                  <TableCell className="num text-right">{formatINR(p.feePaisa)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </DataShell>
      </SectionCard>

      <SellerPayoutBoard scope="SUPER" sellerId={id} embedded />

      <SellerDeletionCard sellerId={id} onChanged={refresh} />

      <Dialog open={feeStore !== null} onOpenChange={(open) => (open ? null : setFeeStore(null))}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Platform fee · {feeStore?.shopName}</DialogTitle>
            <DialogDescription>
              Percentage of each delivered order line the platform keeps. The seller keeps the rest,
              less TCS and TDS.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="platform-fee">Platform fee (%)</Label>
            <Input
              id="platform-fee"
              inputMode="decimal"
              value={feeInput}
              onChange={(e) => setFeeInput(e.target.value)}
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setFeeStore(null)} disabled={savingFee}>
              Cancel
            </Button>
            <Button onClick={() => void saveFee()} disabled={savingFee}>
              {savingFee ? "Saving…" : "Save fee"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
```


---

## Legacy seller leads queue (to deprecate) — page.tsx

`client/web/platform/app/admin/super/seller-inquiries/page.tsx`  (11 lines)


```tsx
import { pageMetadata } from "@/lib/seo";
import PageClient from "./page.client";

export const metadata = pageMetadata(
  "Seller enquiries",
  "Landing-page Sell with us enquiries across every district, with call-back ownership and the decision to open an application.",
);

export default function Page() {
  return <PageClient />;
}
```


---

## Legacy seller leads queue (to deprecate) — page.client.tsx

`client/web/platform/app/admin/super/seller-inquiries/page.client.tsx`  (6 lines)


```tsx
"use client";
import { SellerInquiryBoard } from "@/components/sellers/SellerInquiryBoard";

export default function Page() {
  return <SellerInquiryBoard scope="global" />;
}
```


---

## Legacy seller leads board component (the actual list/detail used by both queue pages) — SellerInquiryBoard.tsx

`client/web/platform/src/components/sellers/SellerInquiryBoard.tsx`  (525 lines)


```tsx
"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { ExternalLink, MapPin, Phone, Mail, Percent, ArrowUpRight } from "lucide-react";
import { PageHeader } from "@/components/patterns/PageHeader";
import { SectionCard } from "@/components/patterns/SectionCard";
import { DataShell, EmptyState } from "@/components/patterns/DataState";
import { FilterChip } from "@/components/patterns/FilterChip";
import { StatusPill } from "@/components/patterns/Pills";
import { ComponentHelp } from "@/components/patterns/ComponentHelp";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatDateTime } from "@/lib/format";
import { assignSellerInquiry, listSellerInquiries, updateSellerInquiry } from "@/lib/api";
import { useSession } from "@/lib/hooks/useSession";
import { useDistricts } from "@/lib/api/hooks";
import { districtName } from "@/lib/api/reference";
import { ApiError } from "@/lib/api/http";
import type { InquiryStage, SellerRecord } from "@/data/types";

const STAGES: (InquiryStage | "ALL")[] = ["NEW", "CONTACTED", "APPROVED", "REJECTED", "ALL"];

/** Ownership filter: everything, only my call-backs, or only enquiries nobody has taken. */
const OWNERSHIP = [
  { value: "ALL", label: "Everyone" },
  { value: "me", label: "Mine" },
  { value: "unassigned", label: "Unclaimed" },
] as const;
type OwnershipFilter = (typeof OWNERSHIP)[number]["value"];

/**
 * Landing-page "Sell with us" follow-up queue.
 *
 * An enquiry is a `sellers.sellers` row with status INQUIRY, so the canonical record lives on the
 * seller detail page — this board only triages the call-back. `scope="district"` narrows the display;
 * the gateway already scopes a district admin to their own district and lets a super admin see every
 * district, so the client filter can never widen what the server returned.
 *
 * The decision here is PENDING_REVIEW ("proceeding — complete KYC in the app") or REJECTED. It is
 * never ACTIVE: an enquiry has no KYC documents, so the gateway refuses that transition.
 */
export function SellerInquiryBoard({ scope }: { scope: "district" | "global" }) {
  const session = useSession();
  const districts = useDistricts();
  const [stage, setStage] = useState<InquiryStage | "ALL">("NEW");
  const [ownership, setOwnership] = useState<OwnershipFilter>("ALL");
  const [district, setDistrict] = useState("");
  const [query, setQuery] = useState("");
  const [rows, setRows] = useState<SellerRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [selected, setSelected] = useState<SellerRecord | null>(null);
  const [note, setNote] = useState("");
  const [dialogError, setDialogError] = useState("");

  const detailHref = (sellerId: string) =>
    scope === "district"
      ? `/admin/district/sellers/${sellerId}`
      : `/admin/super/sellers/${sellerId}`;

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setRows(
        await listSellerInquiries({
          stage,
          districtCode: scope === "district" ? (session?.districtCode ?? undefined) : district || undefined,
          query: query.trim() || undefined,
          assigned: ownership === "ALL" ? undefined : ownership,
        }),
      );
    } catch {
      toast.error("Could not load seller enquiries");
      setRows([]);
    } finally {
      setLoading(false);
    }
  }, [scope, session?.districtCode, stage, district, query, ownership]);

  useEffect(() => {
    void load();
  }, [load]);

  const newCount = useMemo(() => rows.filter((r) => r.inquiryStage === "NEW").length, [rows]);

  async function claim(row: SellerRecord, take: boolean) {
    setBusy(row.sellerId);
    try {
      const updated = await assignSellerInquiry(row.sellerId, take);
      toast.success(take ? `You have ${row.shopName}` : `Released ${row.shopName}`);
      if (selected?.sellerId === row.sellerId) setSelected(updated);
      await load();
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        toast.error("Another admin already claimed this enquiry", {
          description: "The queue has been refreshed with their claim.",
        });
        await load();
        return;
      }
      toast.error(error instanceof ApiError ? error.message : "Could not update the enquiry");
    } finally {
      setBusy(null);
    }
  }

  async function move(row: SellerRecord, next: InquiryStage) {
    setBusy(row.sellerId);
    try {
      await updateSellerInquiry(row.sellerId, { stage: next });
      toast.success(`${row.shopName} → ${next.toLowerCase()}`);
      setSelected(null);
      setDialogError("");
      await load();
    } catch (error) {
      const message = error instanceof ApiError ? error.message : "Could not update the enquiry";
      if (selected) setDialogError(message);
      else toast.error(message);
    } finally {
      setBusy(null);
    }
  }

  async function decide(row: SellerRecord, status: "PENDING_REVIEW" | "REJECTED") {
    setBusy(row.sellerId);
    try {
      await updateSellerInquiry(row.sellerId, {
        status,
        stage: status === "REJECTED" ? "REJECTED" : "APPROVED",
        reason: status === "REJECTED" ? note : undefined,
      });
      toast.success(
        status === "REJECTED"
          ? `${row.shopName} rejected`
          : `${row.shopName} is proceeding — KYC now happens in the app`,
      );
      setSelected(null);
      setNote("");
      setDialogError("");
      await load();
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        toast.error("Another admin already decided this enquiry", {
          description: "The queue has been refreshed with their decision.",
        });
        setSelected(null);
        await load();
        return;
      }
      const message = error instanceof ApiError ? error.message : "Could not update the enquiry";
      if (selected) setDialogError(message);
      else toast.error(message);
    } finally {
      setBusy(null);
    }
  }

  function openInquiry(row: SellerRecord) {
    setSelected(row);
    setNote(row.inquiryNotes ?? "");
    setDialogError("");
  }

  const scopeDescription =
    scope === "district"
      ? `Enquiries from the landing page in ${districtName(districts, session?.districtCode ?? "") || "your district"}.`
      : "Enquiries from the landing page across every district.";

  return (
    <div className="space-y-4">
      <PageHeader title="Seller enquiries" description={scopeDescription} />

      <SectionCard bodyClassName="p-0">
        <div className="flex flex-wrap items-center gap-2 border-b border-border p-3">
          {STAGES.map((option) => (
            <FilterChip
              key={option}
              label={option === "ALL" ? "All" : option.charAt(0) + option.slice(1).toLowerCase()}
              active={stage === option}
              onClick={() => setStage(option)}
            />
          ))}
          <span aria-hidden className="mx-1 h-4 w-px bg-border" />
          {OWNERSHIP.map((option) => (
            <FilterChip
              key={option.value}
              label={option.label}
              active={ownership === option.value}
              onClick={() => setOwnership(option.value)}
            />
          ))}
          <div className="ml-auto flex flex-wrap items-center gap-2">
            {scope === "global" ? (
              <select
                aria-label="Filter by district"
                value={district}
                onChange={(event) => setDistrict(event.target.value)}
                className="focus-ringed h-8 rounded-md border border-border bg-card px-2 text-[12px]"
              >
                <option value="">All districts</option>
                {districts.map((d) => (
                  <option key={d.districtCode} value={d.districtCode}>
                    {d.name}
                  </option>
                ))}
              </select>
            ) : null}
            <Input
              aria-label="Search enquiries"
              placeholder="Shop, owner, phone or email"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              className="h-8 w-[15rem] text-[12px]"
            />
          </div>
        </div>

        <DataShell
          loading={loading}
          isEmpty={rows.length === 0}
          empty={
            <EmptyState
              title={stage === "NEW" ? "No new enquiries" : "No enquiries here"}
              description={
                stage === "NEW"
                  ? "New enquiries from the landing page land here. Nothing to call back yet."
                  : "No enquiries match this filter."
              }
            />
          }
        >
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Shop</TableHead>
                <TableHead>Contact</TableHead>
                <TableHead>District</TableHead>
                <TableHead>Received</TableHead>
                <TableHead>Owner</TableHead>
                <TableHead>Stage</TableHead>
                <TableHead className="text-right">
                  <span className="inline-flex items-center gap-1.5">
                    Actions
                    <ComponentHelp
                      helpKey="pattern:seller-inquiry-followup"
                      label="About following up a seller enquiry"
                    />
                  </span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.sellerId} className="h-12">
                  <TableCell className="text-[13px] font-medium">
                    <Link href={detailHref(row.sellerId)} className="text-primary hover:underline">
                      {row.shopName}
                    </Link>
                    <p className="mt-0.5 text-[11px] font-normal text-muted-foreground">
                      {row.inquiryCategory ?? "—"} · {row.ownerName}
                    </p>
                    {row.shopPhotos?.length ? (
                      <p className="mt-0.5 text-[11px] font-normal text-muted-foreground">
                        {row.shopPhotos.length} shop photo{row.shopPhotos.length === 1 ? "" : "s"}
                      </p>
                    ) : null}
                  </TableCell>
                  <TableCell className="text-[12px] text-muted-foreground">
                    <span className="inline-flex items-center gap-1.5">
                      <Phone className="size-3" aria-hidden />
                      {row.contactPhone}
                    </span>
                    <p className="mt-0.5 inline-flex items-center gap-1.5">
                      <Mail className="size-3" aria-hidden />
                      {row.contactEmail ?? "—"}
                    </p>
                  </TableCell>
                  <TableCell className="text-[12px] text-muted-foreground">
                    {row.districtCode ? districtName(districts, row.districtCode) || row.districtCode : "—"}
                  </TableCell>
                  <TableCell className="num text-[12px]">{formatDateTime(row.createdAt)}</TableCell>
                  <TableCell className="text-[12px] text-muted-foreground">
                    {row.inquiryAssignedTo ? (
                      row.inquiryAssignedTo === session?.accountId ? (
                        <span className="text-foreground">You</span>
                      ) : (
                        row.inquiryAssignedTo
                      )
                    ) : (
                      "Unclaimed"
                    )}
                  </TableCell>
                  <TableCell>
                    <StatusPill status={row.inquiryStage ?? "NEW"} />
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="flex justify-end gap-1.5">
                      <Button size="sm" variant="outline" onClick={() => openInquiry(row)}>
                        Open
                      </Button>
                      {!row.inquiryAssignedTo ? (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={busy === row.sellerId}
                          onClick={() => void claim(row, true)}
                        >
                          Claim
                        </Button>
                      ) : null}
                      {row.inquiryStage === "NEW" ? (
                        <Button
                          size="sm"
                          disabled={busy === row.sellerId}
                          onClick={() => void move(row, "CONTACTED")}
                        >
                          Mark contacted
                        </Button>
                      ) : null}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </DataShell>
        {newCount > 0 && stage !== "NEW" ? (
          <p className="border-t border-border px-3 py-2 text-[11px] text-muted-foreground">
            {newCount} new in this view.
          </p>
        ) : null}
      </SectionCard>

      <Dialog open={selected !== null} onOpenChange={(open) => !open && setSelected(null)}>
        <DialogContent className="sm:max-w-lg">
          {selected ? (
            <>
              <DialogHeader>
                <DialogTitle>{selected.shopName}</DialogTitle>
                <DialogDescription>
                  {selected.ownerName} · {selected.inquiryCategory ?? "—"} ·{" "}
                  {formatDateTime(selected.createdAt)}
                </DialogDescription>
              </DialogHeader>

              <div className="space-y-3 text-[13px]">
                {selected.shopPhotos?.length ? (
                  <div className="flex flex-wrap gap-2">
                    {selected.shopPhotos.map((photo) =>
                      photo.url ? (
                        // A raw <img> is deliberate: these are R2-hosted public URLs, already AVIF and
                        // sized by the gateway, so the Next image optimizer would only add a hop.
                        <img
                          key={photo.assetId}
                          src={photo.url}
                          alt={`${selected.shopName} shop front`}
                          className="size-20 rounded-md border border-border object-cover"
                        />
                      ) : (
                        <span
                          key={photo.assetId}
                          className="flex size-20 items-center justify-center rounded-md border border-border bg-muted text-[10px] text-muted-foreground"
                        >
                          no preview
                        </span>
                      ),
                    )}
                  </div>
                ) : null}

                <div className="flex items-start gap-2 text-muted-foreground">
                  <MapPin className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                  <span>{selected.businessAddress || "No address given"}</span>
                </div>
                <div className="flex items-start gap-2 text-muted-foreground">
                  <Percent className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                  <span>
                    Expected platform fee:{" "}
                    <span className="font-medium text-foreground">
                      {selected.inquiryPlatformFeePct != null
                        ? `${selected.inquiryPlatformFeePct}%`
                        : "not given"}
                    </span>
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-4 text-muted-foreground">
                  <a
                    href={`tel:${selected.contactPhone}`}
                    className="focus-ringed inline-flex items-center gap-1.5 underline"
                  >
                    <Phone className="size-3.5" aria-hidden />
                    {selected.contactPhone}
                  </a>
                  {selected.contactEmail ? (
                    <a
                      href={`mailto:${selected.contactEmail}`}
                      className="focus-ringed inline-flex items-center gap-1.5 underline"
                    >
                      <Mail className="size-3.5" aria-hidden />
                      {selected.contactEmail}
                    </a>
                  ) : null}
                </div>

                <Link
                  href={detailHref(selected.sellerId)}
                  className="focus-ringed inline-flex items-center gap-1.5 text-[12px] text-primary underline"
                >
                  <ArrowUpRight className="size-3" aria-hidden />
                  Open the full record
                </Link>

                {selected.inquiryNotes ? (
                  <div className="rounded-md border border-border bg-muted/40 p-2.5">
                    <p className="text-[11px] uppercase tracking-wide text-muted-foreground">
                      What they wrote
                    </p>
                    <p className="mt-1 text-[12px]">{selected.inquiryNotes}</p>
                  </div>
                ) : null}

                <div className="space-y-1.5">
                  <Label htmlFor="inquiry-note" className="text-[12px]">
                    Rejection reason (required to reject)
                  </Label>
                  <Textarea
                    id="inquiry-note"
                    value={note}
                    maxLength={500}
                    rows={3}
                    onChange={(event) => setNote(event.target.value)}
                    placeholder="What the call established, or why this enquiry is not a fit."
                  />
                  <p className="text-[11px] text-muted-foreground">
                    {note.length}/500 · shown to the merchant when rejecting, never public.
                  </p>
                </div>

                {dialogError ? (
                  <p role="alert" className="text-[12px] text-destructive">
                    {dialogError}
                  </p>
                ) : null}

                {selected.status !== "INQUIRY" ? (
                  <p className="rounded-md border border-success/40 bg-success/10 px-2.5 py-2 text-[12px]">
                    Decided — this is now a{" "}
                    <span className="font-medium">{selected.status.replace("_", " ").toLowerCase()}</span>{" "}
                    seller record. Work it in Sellers.
                  </p>
                ) : null}

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2.5 text-[11px] text-muted-foreground">
                  <span>
                    {selected.inquiryAssignedTo
                      ? selected.inquiryAssignedTo === session?.accountId
                        ? "You own this call-back"
                        : `Owned by ${selected.inquiryAssignedTo}`
                      : "Nobody has claimed this enquiry"}
                    {selected.inquiryAssignedAt
                      ? ` · since ${formatDateTime(selected.inquiryAssignedAt)}`
                      : ""}
                  </span>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy === selected.sellerId}
                    onClick={() => void claim(selected, !selected.inquiryAssignedTo)}
                  >
                    {selected.inquiryAssignedTo === session?.accountId ? "Release" : "Claim"}
                  </Button>
                </div>
              </div>

              {selected.status === "INQUIRY" ? (
                <div className="flex flex-wrap justify-end gap-2">
                  {selected.inquiryStage !== "CONTACTED" ? (
                    <Button
                      variant="outline"
                      disabled={busy === selected.sellerId}
                      onClick={() => void move(selected, "CONTACTED")}
                    >
                      Mark contacted
                    </Button>
                  ) : null}
                  <Button
                    disabled={busy === selected.sellerId}
                    onClick={() => void decide(selected, "PENDING_REVIEW")}
                  >
                    Proceeding — open application
                  </Button>
                  <Button
                    variant="destructive"
                    disabled={busy === selected.sellerId || note.trim().length < 4}
                    onClick={() => void decide(selected, "REJECTED")}
                  >
                    Reject
                  </Button>
                </div>
              ) : null}
            </>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}
```


---

## Drain & Purge card used by the sellers detail sheet — SellerDeletionCard.tsx

`client/web/platform/src/components/sellers/SellerDeletionCard.tsx`  (261 lines)


```tsx
"use client";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { AlertTriangle, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SectionCard } from "@/components/patterns/SectionCard";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  cancelSellerDeletion,
  deleteSeller,
  fetchSellerDeletionPreview,
  type SellerDeleteResult,
  type SellerDeletionPreview,
} from "@/lib/api";
import { ApiError } from "@/lib/api/http";

function rupees(paisa: number): string {
  return `₹${(paisa / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
}

/**
 * Super Admin "Drain & Purge" control for one seller (0193). The confirmation always shows the live
 * preview, so the admin sees exactly which catalogue, ads, media and money rows the purge would
 * erase — and which in-flight orders still hold it back — before confirming.
 */
export function SellerDeletionCard({
  sellerId,
  onChanged,
  initialOpen = false,
}: {
  sellerId: string;
  onChanged: () => void;
  /** Open the confirmation dialog as soon as the preview lands (the list page's Delete Seller action). */
  initialOpen?: boolean;
}) {
  const [preview, setPreview] = useState<SellerDeletionPreview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<SellerDeleteResult | null>(null);
  const [autoOpened, setAutoOpened] = useState(false);

  const loadPreview = useCallback(async () => {
    setPreviewError(null);
    try {
      setPreview(await fetchSellerDeletionPreview(sellerId));
    } catch (err) {
      setPreviewError(err instanceof ApiError ? err.message : "Could not load the deletion preview");
    }
  }, [sellerId]);

  useEffect(() => {
    void loadPreview();
  }, [loadPreview]);

  // The list page opens this card from a "Delete seller" button: show the same preview-backed
  // confirmation straight away, and keep the queued state as a card instead of a dialog.
  useEffect(() => {
    if (autoOpened || !initialOpen || !preview) return;
    if (preview.status === "PENDING_DELETION") return;
    setAutoOpened(true);
    setOpen(true);
  }, [autoOpened, initialOpen, preview]);

  async function confirmDelete() {
    setBusy(true);
    try {
      const res = await deleteSeller(sellerId);
      setResult(res);
      setPreview(res.preview);
      toast.success(
        res.purged
          ? "Seller removed and all their data purged"
          : "Seller hidden; removal completes when the last live order ends",
      );
      onChanged();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not remove the seller");
    } finally {
      setBusy(false);
    }
  }

  async function undo() {
    setBusy(true);
    try {
      await cancelSellerDeletion(sellerId);
      toast.success("Removal cancelled — the seller is restored to its previous status");
      await loadPreview();
      onChanged();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not cancel the removal");
    } finally {
      setBusy(false);
    }
  }

  const queued = preview?.status === "PENDING_DELETION";
  const blocked = (preview?.activeOrderCount ?? 0) > 0;

  return (
    <SectionCard
      title="Remove seller"
      description="Two-phase removal: the shop is hidden immediately, then purged now if it has no live orders — or the moment its last delivery finishes."
      className="border-destructive/40"
    >
      <div className="flex flex-col gap-4">
        <div className="flex items-start gap-3 rounded-md bg-destructive/5 p-3 text-sm">
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden />
          <p className="text-muted-foreground">
            Removal is permanent once purged: stores, catalogue, menus, inventory, ads and uploaded
            media are hard-deleted. Completed orders, GST/TCS/TDS ledger rows and payouts are kept
            and detached, so receipts, tax audits and customer history stay intact.
          </p>
        </div>

        {previewError ? (
          <p className="text-sm text-destructive">{previewError}</p>
        ) : !preview ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" aria-hidden /> Checking live orders and
            attached data…
          </div>
        ) : queued ? (
          <div className="flex flex-col gap-3 rounded-md border border-destructive/40 bg-destructive/5 p-3">
            <p className="text-sm font-medium text-destructive">
              Scheduled for removal — hidden from customers and unable to take new orders. It is
              purged automatically once every live order reaches a terminal state.
            </p>
            <p className="text-sm text-muted-foreground">
              {blocked
                ? `${preview.activeOrderCount} live order${preview.activeOrderCount === 1 ? "" : "s"} still in delivery.`
                : "No live orders remain — the purge runs on the next sweep."}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" size="sm" onClick={() => void undo()} disabled={busy}>
                {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
                Cancel removal
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setOpen(true)} disabled={busy}>
                View what will be purged
              </Button>
            </div>
          </div>
        ) : (
          <div>
            <Button variant="destructive" size="sm" onClick={() => setOpen(true)}>
              Remove seller
            </Button>
          </div>
        )}
      </div>

      <Dialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) setResult(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{result ? "Removal submitted" : "Remove this seller?"}</DialogTitle>
            <DialogDescription>
              {result?.purged
                ? "The seller and all of their operational data were purged. Orders and financial ledger rows were detached and kept."
                : result
                  ? "The seller is hidden and will be purged when the last live order ends."
                  : "This cannot be undone once the purge runs. Live deliveries are never cut off."}
            </DialogDescription>
          </DialogHeader>

          {!result && preview ? (
            <div className="flex flex-col gap-3 text-sm">
              <p>
                <span className="font-medium">{preview.shopName || preview.sellerId}</span>
                <span className="text-muted-foreground"> — status {preview.status}</span>
              </p>

              {blocked ? (
                <div className="rounded-md bg-destructive/5 p-3">
                  <p className="font-medium">
                    {preview.activeOrderCount} live order
                    {preview.activeOrderCount === 1 ? "" : "s"} still in delivery
                  </p>
                  <p className="text-muted-foreground">
                    The shop is hidden immediately; the purge waits for these to finish.
                  </p>
                  <ul className="mt-2 flex flex-col gap-1">
                    {preview.activeOrders.slice(0, 6).map((order) => (
                      <li key={order.orderId} className="text-xs text-muted-foreground">
                        {order.orderNumber} · {order.status}
                        {order.items.length ? ` · ${order.items.slice(0, 3).join(", ")}` : ""}
                      </li>
                    ))}
                  </ul>
                  {preview.activeOrderCount > 6 ? (
                    <p className="mt-1 text-xs text-muted-foreground">
                      +{preview.activeOrderCount - 6} more
                    </p>
                  ) : null}
                </div>
              ) : (
                <p className="text-muted-foreground">
                  No live orders — the purge runs immediately.
                </p>
              )}

              <dl className="grid grid-cols-2 gap-x-4 gap-y-1">
                <dt className="text-muted-foreground">Stores</dt>
                <dd>{preview.storeCount}</dd>
                <dt className="text-muted-foreground">Catalogue items</dt>
                <dd>
                  {preview.itemCounts.total}
                  {preview.itemCounts.total > 0 ? (
                    <span className="text-muted-foreground">
                      {" "}
                      (mart {preview.itemCounts.mart} · food {preview.itemCounts.food} · pharma{" "}
                      {preview.itemCounts.pharma})
                    </span>
                  ) : null}
                </dd>
                <dt className="text-muted-foreground">Unsettled payouts</dt>
                <dd>{rupees(preview.unsettledPayoutPaisa)}</dd>
                <dt className="text-muted-foreground">Ad wallet</dt>
                <dd>{rupees(preview.adWalletPaisa)}</dd>
              </dl>
            </div>
          ) : null}

          <DialogFooter>
            {result ? (
              <Button onClick={() => setOpen(false)}>Done</Button>
            ) : (
              <>
                <Button variant="outline" onClick={() => setOpen(false)} disabled={busy}>
                  Cancel
                </Button>
                <Button
                  variant="destructive"
                  onClick={() => void confirmDelete()}
                  disabled={busy || !preview}
                >
                  {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
                  {blocked ? "Hide now, purge after deliveries" : "Remove permanently"}
                </Button>
              </>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </SectionCard>
  );
}
```


# 5. LANDING PAGE


---

## Sell-with-us page — routes/sell-with-us.tsx

`client/web/landingpage/src/routes/sell-with-us.tsx`  (205 lines)


```tsx
import { createFileRoute } from "@tanstack/react-router";
import {
  HiArrowRight as ArrowRight,
  HiOutlineBanknotes,
  HiOutlineCheckCircle,
  HiOutlineClipboardDocumentCheck,
  HiOutlineIdentification,
  HiOutlineInformationCircle,
  HiOutlineMapPin,
  HiOutlineSparkles,
  HiOutlineUserGroup,
} from "react-icons/hi2";
import { SellerForm } from "@/components/sell-with-us/seller-form";
import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import { seoHead } from "@/lib/seo";

const title = "Sell with us — list your shop on Faazio in Karaikal";
const description =
  "Own a grocery store, restaurant or medical shop in Karaikal? Send your details, drop a pin on your shop, and the Faazio partner team will call you back to finish onboarding in the app.";
const keywords =
  "sell with Faazio, become a Faazio partner, list my shop Faazio, Faazio seller Karaikal, grocery partner Karaikal, restaurant partner Karaikal, pharmacy partner Karaikal";

export const Route = createFileRoute("/sell-with-us")({
  component: SellWithUs,
  head: () => seoHead({ path: "/sell-with-us", title, description, keywords }),
});

const benefits = [
  {
    icon: HiOutlineMapPin,
    title: "Be found nearby",
    copy: "Shoppers across Karaikal find your shop in the Faazio app — no advertising budget needed.",
  },
  {
    icon: HiOutlineUserGroup,
    title: "Bring in repeat buyers",
    copy: "Turn a walk-in customer into a regular who orders from you every week.",
  },
  {
    icon: HiOutlineSparkles,
    title: "Onboard at your pace",
    copy: "Send this short enquiry. Keep your rates, catalogue and terms; the app handles the rest.",
  },
];

const steps = [
  {
    title: "You send this enquiry",
    copy: "A minute of essentials and a pin on your shop. Nothing is created yet — no account, no password.",
  },
  {
    title: "The partner team calls you",
    copy: "We talk through your shop, your rates and the platform fee on the number you gave us.",
  },
  {
    title: "You finish the application in the app",
    copy: "The full, verified application — PAN, bank, documents and OTP — happens securely in the Faazio app.",
  },
];

const needs = [
  { icon: HiOutlineIdentification, lead: "PAN card", copy: "of the owner or the business" },
  {
    icon: HiOutlineClipboardDocumentCheck,
    lead: "A shop address and a phone",
    copy: "the number that receives the OTP",
  },
  { icon: HiOutlineBanknotes, lead: "Bank passbook", copy: "for payouts" },
  {
    icon: HiOutlineCheckCircle,
    lead: "GSTIN, if you have one",
    copy: "optional, but it speeds up verification",
  },
];

const faqs = [
  {
    q: "Is this the application?",
    a: "No. This page is an enquiry — it sends your interest to our partner team and creates no account. The full, verified application (PAN, bank, documents and OTP) happens in the Faazio app after we call you.",
  },
  {
    q: "What happens after I submit?",
    a: "The partner team calls the number you gave us to talk through your shop, your rates and the platform fee. If it's a fit, you finish the application in the app and a district admin reviews it.",
  },
  {
    q: "Do I need the app first?",
    a: "No. Send the enquiry here, then install the Faazio app when we call. The app is where the verified application is completed.",
  },
  {
    q: "What if I don't have a shop location yet?",
    a: "A registered shop address is required to list. If you're still setting up, call or email us and we'll explain what you'll need — nothing is sent without a pinned location.",
  },
  {
    q: "Is there a fee to list?",
    a: "Listing is free. Faazio earns a commission on delivered orders, at the platform fee you agree with the partner team — that's the percentage this form asks for.",
  },
];

function SellWithUs() {
  return (
    <>
      <SiteHeader />
      <main id="main">
        <section className="page-hero" aria-labelledby="sell-title">
          <div className="page-width">
            <p className="eyebrow">Sell with us</p>
            <h1 id="sell-title">Your shop, reachable by the whole neighbourhood.</h1>
            <p className="page-lead">
              Tell us a little about your shop and where it is. We&apos;ll call you back to get you
              onto Faazio — groceries, food or pharmacy.
            </p>
          </div>
        </section>

        <section className="section" aria-label="Why sell on Faazio">
          <div className="page-width">
            <div className="benefits-grid">
              {benefits.map(({ icon: Icon, title: benefitTitle, copy }) => (
                <div key={benefitTitle} className="benefit">
                  <span className="benefit-icon">
                    <Icon aria-hidden="true" />
                  </span>
                  <h3>{benefitTitle}</h3>
                  <p>{copy}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        <section className="section" aria-labelledby="enquiry-title">
          <div className="page-width">
            <div className="sell-intro">
              <h2 id="enquiry-title">Tell us about your shop</h2>
              <p>
                Fill in the essentials, then drop a pin where your shop is. The pin helps us route a
                delivery partner and show your shop accurately to nearby shoppers — it takes a
                minute.
              </p>
            </div>

            <aside className="sell-note" aria-labelledby="sell-note-title">
              <HiOutlineInformationCircle aria-hidden="true" className="sell-note-icon" />
              <div>
                <h2 id="sell-note-title">This is an enquiry, not the application</h2>
                <p>
                  You won&apos;t create an account or upload documents here. This short form just
                  starts the conversation; the verified application happens in the Faazio app once
                  we&apos;ve spoken. Already applied in the app?{" "}
                  <a href="/help-centre" className="sell-inline-link">
                    See the seller help centre <ArrowRight aria-hidden="true" />
                  </a>
                </p>
              </div>
            </aside>

            <div className="sell-expect">
              <div className="sell-panel">
                <h2>What happens next</h2>
                <ol className="sell-steps">
                  {steps.map((step) => (
                    <li key={step.title}>
                      <strong>{step.title}.</strong> {step.copy}
                    </li>
                  ))}
                </ol>
              </div>
              <div className="sell-panel">
                <h2>What you&apos;ll need when you apply</h2>
                <ul className="sell-needs">
                  {needs.map(({ icon: Icon, lead, copy }) => (
                    <li key={lead}>
                      <Icon aria-hidden="true" />
                      <span>
                        <strong>{lead}</strong> — {copy}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>

            <SellerForm />
          </div>
        </section>

        <section className="section" aria-labelledby="sell-faq-title">
          <div className="page-width sell-faq">
            <h2 id="sell-faq-title">Before you ask</h2>
            <div className="sell-faq-list">
              {faqs.map((item) => (
                <div key={item.q} className="sell-faq-q">
                  <h3>{item.q}</h3>
                  <p>{item.a}</p>
                </div>
              ))}
            </div>
          </div>
        </section>
      </main>
      <SiteFooter />
    </>
  );
}
```


---

## Submit handler / form — components/sell-with-us/seller-form.tsx

`client/web/landingpage/src/components/sell-with-us/seller-form.tsx`  (372 lines)


```tsx
import { useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { HiOutlineCheckCircle, HiOutlineEnvelope, HiOutlinePhone } from "react-icons/hi2";
import {
  inquirySchema,
  submitSellerInquiry,
  type InquiryInput,
  type ShopPhotoRef,
} from "@/lib/inquiries";
import { mapsKey } from "@/lib/google-maps";
import { BUSINESS_EMAIL, BUSINESS_PHONE } from "@/lib/site";
import {
  MapLocationPicker,
  type PickedLocation,
} from "@/components/sell-with-us/map-location-picker";
import { ShopPhotosField } from "@/components/sell-with-us/shop-photos-field";

const CATEGORIES = [
  { value: "MART", label: "Grocery / Mart" },
  { value: "FOOD", label: "Restaurant / Food" },
  { value: "PHARMA", label: "Pharmacy / Medical" },
] as const;

const CENTRE = { lat: 10.9254, lng: 79.838 };

/** The tel: href needs digits only; the visible number keeps its formatting. */
const TEL_HREF = `tel:${BUSINESS_PHONE.replace(/[^+\d]/g, "")}`;

type Submitted = { sellerId: string | null } | null;

/**
 * The public "Sell with us" enquiry form. It collects what a first conversation needs — who you are,
 * what you sell, where the shop is, at least one photo of it, and the platform fee you expect — and
 * never asks for PAN, bank details, a passbook or an OTP. Those belong to the KYC-complete application
 * in the mobile app, which is where an approved enquiry continues.
 *
 * Submitting creates the merchant row itself (`sellers.sellers`, status INQUIRY, source 'web'); the
 * merchant's app application later promotes that same row, so no enquiry is a dead-end contact card.
 */
export function SellerForm() {
  const [location, setLocation] = useState<PickedLocation | null>(null);
  const [locationError, setLocationError] = useState("");
  const [submitted, setSubmitted] = useState<Submitted>(null);
  const [photos, setPhotos] = useState<ShopPhotoRef[]>([]);
  const [serverError, setServerError] = useState("");
  const [mapAvailable, setMapAvailable] = useState(Boolean(mapsKey()));

  const {
    register,
    handleSubmit,
    setValue,
    watch,
    formState: { errors, isSubmitting },
    reset,
  } = useForm<InquiryInput>({
    resolver: zodResolver(inquirySchema),
    defaultValues: {
      ownerName: "",
      category: "MART",
      contactPhone: "",
      contactEmail: "",
      // A blank number input yields NaN via valueAsNumber, so the initial value is NaN too: the schema
      // then reports the friendly "Enter your expected platform fee" instead of a type mismatch.
      platformFeePct: Number.NaN,
      // Mirror fields: written from the shared pin via setValue, never typed.
      businessAddress: "",
      districtName: "",
      notes: "",
      shopPhotos: [],
      website: "",
    },
  });

  const category = watch("category");

  // A location with a district is the gate: the district's Google place_id is the lead's routing
  // identity, so an enquiry without it cannot be placed. The district input mirrors this value.
  const hasLocation = Boolean(location?.districtName);

  const onSubmit = async (values: InquiryInput) => {
    setServerError("");
    // Location is mandatory: the district is derived from it (the durable Google place_id), so an
    // enquiry with no pin has no district identity to route on. The submit button is disabled until
    // a location exists, but guard here too — Enter on a text field must not bypass it.
    if (!location || !location.districtName) {
      setLocationError("Share your shop location to continue — it sets your district.");
      return;
    }
    // Google occasionally returns a district but no formatted street address; the district + state
    // label is still a usable address, and a blank one would fail the gateway's >=5-char check.
    const address =
      location.address ||
      values.businessAddress ||
      [location.districtName, location.stateName].filter(Boolean).join(", ");
    const result = await submitSellerInquiry({
      data: {
        ...values,
        districtName: location.districtName,
        stateName: location.stateName || undefined,
        districtPlaceId: location.districtPlaceId || undefined,
        businessAddress: address,
        latitude: location.latitude,
        longitude: location.longitude,
        shopPhotos: photos.map((p) => ({ assetId: p.assetId, key: p.key })),
      },
    });
    if (!result.ok) {
      setServerError(result.message);
      return;
    }
    setSubmitted({ sellerId: result.sellerId });
    reset();
    setPhotos([]);
    setLocation(null);
  };

  if (submitted) {
    return (
      <div className="sell-done" role="status">
        <HiOutlineCheckCircle aria-hidden="true" className="sell-done-icon" />
        <h2>Enquiry received</h2>
        {submitted.sellerId ? (
          <p className="sell-ref">
            Your enquiry reference <strong>{submitted.sellerId}</strong> — quote it when the partner
            team calls.
          </p>
        ) : null}
        <p>
          Thank you — we have your details. Our partner team will call the number you gave us to
          talk through the next step: the full application happens in the Faazio app.
        </p>
        <div className="action-row">
          <a href="/download" className="btn btn-primary">
            Get the Faazio app
          </a>
          <a href="/seller-terms" className="btn btn-outline">
            Read the seller terms
          </a>
        </div>
      </div>
    );
  }

  return (
    <form className="sell-form" onSubmit={handleSubmit(onSubmit)} noValidate>
      <div className={mapAvailable ? "sell-grid" : "sell-grid sell-grid-solo"}>
        <div className="sell-fields">
          <div className="field-row">
            <div className="field">
              <label htmlFor="ownerName">Owner name</label>
              <input
                id="ownerName"
                type="text"
                autoComplete="name"
                aria-invalid={errors.ownerName ? "true" : undefined}
                {...register("ownerName")}
              />
              {errors.ownerName ? <p className="field-error">{errors.ownerName.message}</p> : null}
            </div>
            <div className="field">
              <label htmlFor="contactPhone">Contact phone</label>
              <input
                id="contactPhone"
                type="tel"
                inputMode="tel"
                autoComplete="tel"
                placeholder="10-digit mobile number"
                aria-invalid={errors.contactPhone ? "true" : undefined}
                {...register("contactPhone")}
              />
              {errors.contactPhone ? (
                <p className="field-error">{errors.contactPhone.message}</p>
              ) : null}
            </div>
          </div>

          <div className="field-row">
            <div className="field">
              <label htmlFor="contactEmail">Contact email</label>
              <input
                id="contactEmail"
                type="email"
                inputMode="email"
                autoComplete="email"
                aria-invalid={errors.contactEmail ? "true" : undefined}
                {...register("contactEmail")}
              />
              {errors.contactEmail ? (
                <p className="field-error">{errors.contactEmail.message}</p>
              ) : null}
            </div>
            <div className="field">
              <label htmlFor="category">What do you sell?</label>
              <select id="category" {...register("category")}>
                {CATEGORIES.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </select>
              {errors.category ? <p className="field-error">{errors.category.message}</p> : null}
            </div>
          </div>

          <div className="field">
            <label htmlFor="platformFeePct">Platform fee (%)</label>
            <input
              id="platformFeePct"
              type="number"
              inputMode="numeric"
              min={category === "FOOD" ? 5 : 1}
              max={100}
              step={1}
              placeholder={category === "FOOD" ? "5 or more" : "e.g. 10"}
              aria-describedby="platform-fee-hint"
              aria-invalid={errors.platformFeePct ? "true" : undefined}
              {...register("platformFeePct", { valueAsNumber: true })}
            />
            {errors.platformFeePct ? (
              <p className="field-error">{errors.platformFeePct.message}</p>
            ) : null}
            <p className="field-hint" id="platform-fee-hint">
              {category === "FOOD"
                ? "The commission you can offer. Food sellers: minimum 5%."
                : "The commission you can offer, from 1% to 100%."}
            </p>
          </div>

          {/* Address + district are read-only views of the shared location — never typed. The form
              values themselves are registered hidden inputs, written from the picker's onChange. */}
          <input type="hidden" {...register("businessAddress")} />
          <input type="hidden" {...register("districtName")} />
          <div className="field">
            <label htmlFor="shop-address-readout">Pinned shop location</label>
            <input
              id="shop-address-readout"
              type="text"
              readOnly
              placeholder="Filled from your shared location"
              aria-invalid={errors.districtName || errors.businessAddress ? "true" : undefined}
              value={
                location?.districtName
                  ? `${location.address || "Pinned location"} — ${location.districtName}${
                      location.stateName ? `, ${location.stateName}` : ""
                    }`
                  : ""
              }
            />
            {errors.districtName || errors.businessAddress ? (
              <p className="field-error">
                {errors.districtName?.message ?? errors.businessAddress?.message}
              </p>
            ) : null}
            {location?.latitude != null && location.longitude != null ? (
              <p className="sell-pin-meta">
                {location.latitude.toFixed(5)}, {location.longitude.toFixed(5)}
              </p>
            ) : null}
          </div>
          <p className="field-hint">
            {location?.districtName
              ? "Read from the location you shared — no need to type it."
              : "Share your shop location beside the map — the address, district and coordinates are read from it."}
          </p>

          <ShopPhotosField
            photos={photos}
            onChange={(next) => {
              setPhotos(next);
              // The photo ids live in form state too, so the schema's "at least one" rule runs with
              // the rest of the validation instead of as a second, parallel gate.
              setValue("shopPhotos", next, { shouldValidate: true, shouldDirty: true });
            }}
            error={errors.shopPhotos?.message}
          />

          <div className="field">
            <label htmlFor="notes">Anything we should know? (optional)</label>
            <textarea id="notes" rows={3} maxLength={500} {...register("notes")} />
            {errors.notes ? <p className="field-error">{errors.notes.message}</p> : null}
          </div>

          {/* Honeypot: off-screen and hidden from assistive tech; a person never fills it. */}
          <div className="sell-honeypot" aria-hidden="true">
            <label htmlFor="website">Website</label>
            <input
              id="website"
              type="text"
              tabIndex={-1}
              autoComplete="off"
              {...register("website")}
            />
          </div>

          <button
            type="submit"
            className="btn btn-primary sell-submit"
            disabled={isSubmitting || !hasLocation}
            aria-describedby={hasLocation ? undefined : "location-required-note"}
          >
            {isSubmitting ? "Sending…" : "Send my enquiry"}
          </button>
          {!hasLocation ? (
            <p className="field-hint" id="location-required-note">
              {mapAvailable
                ? "Share your shop location above to send your enquiry."
                : "Location sharing is unavailable in this browser, so your enquiry can't be sent here. Reach us by phone or email instead."}
            </p>
          ) : null}
          {serverError ? (
            <p className="field-error" role="alert">
              {serverError}
            </p>
          ) : null}
          <p className="sell-consent">
            By sending this, you agree to be contacted about selling on Faazio and accept the{" "}
            <a href="/seller-terms">Seller &amp; Partner Terms</a> and{" "}
            <a href="/privacy">Privacy Policy</a>.
          </p>
        </div>

        {mapAvailable ? (
          <div className="sell-map">
            <MapLocationPicker
              centre={CENTRE}
              value={location}
              onChange={(next) => {
                setLocationError("");
                setLocation(next);
                // The address and district are read-only mirrors of the shared location: neither is
                // typed, so the submitted district always matches the place_id beside it.
                if (next.address) setValue("businessAddress", next.address, { shouldDirty: true });
                if (next.districtName)
                  setValue("districtName", next.districtName, { shouldDirty: true });
              }}
              onAddressError={(message) => setLocationError(message)}
              onUnavailable={() => {
                // Location is mandatory, so a map that cannot load blocks the enquiry rather than
                // silently falling back to a typed address (which would have no district identity).
                setMapAvailable(false);
                setLocation(null);
                setLocationError("");
              }}
            />
            {locationError ? (
              <p className="field-error" role="alert">
                {locationError}
              </p>
            ) : null}
          </div>
        ) : (
          <div className="sell-map sell-fallback">
            <h3>Send it to us directly instead</h3>
            <p>
              Location sharing isn&apos;t available in this browser, so this form can&apos;t be sent
              here. Call or email us and we&apos;ll take your shop details by hand.
            </p>
            <div className="sell-fallback-actions">
              <a href={TEL_HREF} className="btn btn-primary">
                <HiOutlinePhone aria-hidden="true" /> Call {BUSINESS_PHONE}
              </a>
              <a href={`mailto:${BUSINESS_EMAIL}`} className="btn btn-outline">
                <HiOutlineEnvelope aria-hidden="true" /> Email us
              </a>
            </div>
          </div>
        )}
      </div>
    </form>
  );
}
```


---

## Shop photos upload field — components/sell-with-us/shop-photos-field.tsx

`client/web/landingpage/src/components/sell-with-us/shop-photos-field.tsx`  (151 lines)


```tsx
import { useRef, useState } from "react";
import { HiOutlineCamera, HiOutlineTrash } from "react-icons/hi2";
import { uploadShopPhoto, type ShopPhotoRef } from "@/lib/inquiries";

/**
 * Shop-front photos for the public enquiry.
 *
 * Every photo is converted to AVIF by the gateway, so this component's job is to make the source as
 * cheap as possible: downscale to 1600px on the long edge in a canvas and re-encode JPEG (which also
 * drops the camera's EXIF/GPS before the bytes ever leave the browser), then hand the base64 to the
 * `uploadShopPhoto` server function.
 *
 * The upload happens on pick, not on submit, so the visitor sees each photo confirm immediately and
 * the final POST carries only asset ids.
 */

/** Matches the gateway's `maxAVIFLongEdge` — downscaling here only wastes bytes if it is larger. */
const MAX_EDGE = 1600;
const MAX_BYTES = 20 * 1024 * 1024;
const MAX_PHOTOS = 5;

async function toJpegBase64(file: File): Promise<{ data: string; preview: string }> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas unavailable");
  ctx.drawImage(bitmap, 0, 0, width, height);
  bitmap.close?.();
  const dataUrl = canvas.toDataURL("image/jpeg", 0.82);
  return { data: dataUrl.slice(dataUrl.indexOf(",") + 1), preview: dataUrl };
}

export function ShopPhotosField({
  photos,
  onChange,
  error,
}: {
  photos: ShopPhotoRef[];
  onChange: (next: ShopPhotoRef[]) => void;
  error?: string | undefined;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [uploadError, setUploadError] = useState("");

  async function pick(files: FileList | null) {
    if (!files?.length) return;
    setUploadError("");
    const room = MAX_PHOTOS - photos.length;
    if (room <= 0) {
      setUploadError(`Up to ${MAX_PHOTOS} photos.`);
      return;
    }
    const chosen = Array.from(files).slice(0, room);
    setBusy(true);
    const next = [...photos];
    for (const file of chosen) {
      if (!file.type.startsWith("image/")) {
        setUploadError("Those are not images. Use JPG or PNG photos of your shop.");
        continue;
      }
      if (file.size > MAX_BYTES) {
        setUploadError("One of those photos is over 20 MB. Pick a smaller one.");
        continue;
      }
      try {
        const { data } = await toJpegBase64(file);
        const result = await uploadShopPhoto({ data: { data, mime: "image/jpeg" } });
        if (!result.ok) {
          setUploadError(result.message);
          continue;
        }
        next.push(result.photo);
        onChange([...next]);
      } catch {
        setUploadError("One of those photos could not be read. Try a different one.");
      }
    }
    setBusy(false);
  }

  return (
    <div className="field">
      <span className="sell-photos-label" id="shop-photos-label">
        Photos of your shop <span className="sell-photos-required">(at least one)</span>
      </span>
      <p className="field-hint" id="shop-photos-hint">
        A photo of the shop front helps the partner team and is what customers see once you go live.
      </p>

      <div className="sell-photos" role="group" aria-labelledby="shop-photos-label">
        {photos.map((photo, index) => (
          <figure key={photo.assetId} className="sell-photo">
            {photo.url ? (
              <img src={photo.url} alt={`Shop photo ${index + 1}`} loading="lazy" />
            ) : (
              <span className="sell-photo-fallback">Photo {index + 1}</span>
            )}
            <button
              type="button"
              className="sell-photo-remove"
              aria-label={`Remove shop photo ${index + 1}`}
              onClick={() => onChange(photos.filter((p) => p.assetId !== photo.assetId))}
            >
              <HiOutlineTrash aria-hidden="true" />
            </button>
          </figure>
        ))}

        {photos.length < MAX_PHOTOS ? (
          <button
            type="button"
            className="sell-photo-add"
            disabled={busy}
            aria-describedby="shop-photos-hint"
            onClick={() => inputRef.current?.click()}
          >
            <HiOutlineCamera aria-hidden="true" />
            <span>{busy ? "Uploading…" : photos.length ? "Add another" : "Add a photo"}</span>
          </button>
        ) : null}
      </div>

      <input
        ref={inputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        multiple
        className="sell-honeypot"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(event) => {
          void pick(event.target.files);
          event.target.value = "";
        }}
      />

      {error ? <p className="field-error">{error}</p> : null}
      {uploadError ? (
        <p className="field-error" role="alert">
          {uploadError}
        </p>
      ) : null}
    </div>
  );
}
```


---

## Map picker — components/sell-with-us/map-location-picker.tsx

`client/web/landingpage/src/components/sell-with-us/map-location-picker.tsx`  (348 lines)


```tsx
import { useCallback, useEffect, useRef, useState } from "react";
import { HiOutlineMagnifyingGlass, HiOutlineMapPin } from "react-icons/hi2";
import {
  describePlace,
  fetchSuggestions,
  loadGoogleMaps,
  mapsKey,
  newSessionToken,
  resolveSuggestion,
  reverseGeocode,
  type AddressPart,
  type LatLng,
  type MapsApi,
  type PlaceSuggestion,
} from "@/lib/google-maps";

export type PickedLocation = {
  latitude?: number;
  longitude?: number;
  address: string;
  stateName: string;
  districtName: string;
  /** Google place_id of the district (administrative_area_level_3); "" when Google has none. */
  districtPlaceId: string;
};

type Props = {
  /** Where the map opens when there is no pin yet (Karaikal town centre). */
  centre: LatLng;
  value: PickedLocation | null;
  onChange: (next: PickedLocation) => void;
  onAddressError?: (message: string) => void;
  /** The key is present but Maps refused to initialise — the form hides this panel. */
  onUnavailable?: () => void;
};

/** Keystroke settle time before a suggestion request goes out. */
const DEBOUNCE_MS = 220;

/**
 * Shop-pin picker for the public "Sell with us" page.
 *
 * Mirrors the mobile `SellerLocationPicker`: search a place, drag the pin until it sits on the shop,
 * and read back lat/lng plus a reverse-geocoded address, state, district and the district's Google
 * `place_id`. Sharing a location is **mandatory** on this form — the shop address and the district
 * identity are read from the pin, so there is no typed address field to fall back to. When no Maps
 * key is configured the picker renders nothing and the parent replaces it with a notice (the enquiry
 * cannot be sent); **no** pin is ever invented.
 *
 * Address search uses Places API (New) `AutocompleteSuggestion` rather than the retired
 * `places.Autocomplete` widget: suggestions are rendered into this component's own listbox so the
 * field keeps the page's type, palette and focus treatment.
 */
export function MapLocationPicker({
  centre,
  value,
  onChange,
  onAddressError,
  onUnavailable,
}: Props) {
  const hasKey = Boolean(mapsKey());
  const mapEl = useRef<HTMLDivElement | null>(null);
  const searchEl = useRef<HTMLInputElement | null>(null);
  const apiRef = useRef<MapsApi | null>(null);
  const mapRef = useRef<InstanceType<MapsApi["Map"]> | null>(null);
  const markerRef = useRef<InstanceType<MapsApi["Marker"]> | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  /** Billing session for the current search; replaced after each selection. */
  const sessionRef = useRef<unknown>(undefined);
  /** Guards against an older request resolving after a newer one. */
  const seqRef = useRef(0);
  const debounceRef = useRef<number | undefined>(undefined);

  const [status, setStatus] = useState<"idle" | "loading" | "ready" | "error">(
    hasKey ? "loading" : "idle",
  );
  const [resolving, setResolving] = useState(false);
  const [suggestions, setSuggestions] = useState<PlaceSuggestion[]>([]);
  const [active, setActive] = useState(-1);
  const [open, setOpen] = useState(false);

  const apply = useCallback((point: LatLng, address: AddressPart) => {
    onChangeRef.current({
      latitude: point.lat,
      longitude: point.lng,
      address: address.formattedAddress,
      stateName: address.stateName,
      districtName: address.districtName,
      districtPlaceId: address.districtPlaceId,
    });
  }, []);

  const resolveAndApply = useCallback(
    (api: MapsApi, point: LatLng) => {
      setResolving(true);
      void reverseGeocode(api, point).then((address) => {
        setResolving(false);
        if (!address.formattedAddress) onAddressError?.("We couldn't read that spot's address.");
        apply(point, address);
      });
    },
    [apply, onAddressError],
  );

  const moveTo = useCallback(
    (point: LatLng, address: AddressPart) => {
      const map = mapRef.current;
      const marker = markerRef.current;
      map?.panTo(point);
      map?.setZoom(16);
      marker?.setPosition(point);
      apply(point, address);
    },
    [apply],
  );

  const closeList = useCallback(() => {
    setOpen(false);
    setActive(-1);
  }, []);

  const choose = useCallback(
    (suggestion: PlaceSuggestion) => {
      const api = apiRef.current;
      if (!api) return;
      closeList();
      setSuggestions([]);
      if (searchEl.current) searchEl.current.value = suggestion.mainText;
      setResolving(true);
      void resolveSuggestion(api, suggestion.placeId).then((resolved) => {
        setResolving(false);
        // A picked suggestion that yields no coordinates is a dead end for the pin, but the typed
        // address still stands — so tell the user and leave the form usable.
        if (!resolved) {
          onAddressError?.("We couldn't place that suggestion. Drag the pin instead.");
          return;
        }
        moveTo(resolved.point, resolved.address);
      });
      sessionRef.current = newSessionToken(api);
    },
    [closeList, moveTo, onAddressError],
  );

  const onQueryChange = useCallback((raw: string) => {
    const api = apiRef.current;
    if (!api) return;
    window.clearTimeout(debounceRef.current);
    const seq = ++seqRef.current;
    debounceRef.current = window.setTimeout(() => {
      if (!sessionRef.current) sessionRef.current = newSessionToken(api);
      void fetchSuggestions(api, raw, sessionRef.current).then((next) => {
        if (seq !== seqRef.current) return;
        setSuggestions(next);
        setActive(-1);
        setOpen(next.length > 0);
      });
    }, DEBOUNCE_MS);
  }, []);

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (!suggestions.length) return;
      e.preventDefault();
      setOpen(true);
      setActive((i) => {
        const next = e.key === "ArrowDown" ? i + 1 : i - 1;
        if (next < 0) return suggestions.length - 1;
        if (next >= suggestions.length) return 0;
        return next;
      });
      return;
    }
    if (e.key === "Enter" && open && active >= 0) {
      e.preventDefault();
      const picked = suggestions[active];
      if (picked) choose(picked);
      return;
    }
    if (e.key === "Escape") {
      closeList();
    }
  };

  useEffect(() => {
    if (!hasKey) return;
    let cancelled = false;
    loadGoogleMaps()
      .then((api) => {
        if (cancelled || !mapEl.current) return;
        apiRef.current = api;
        const start: LatLng =
          value?.latitude != null && value.longitude != null
            ? { lat: value.latitude, lng: value.longitude }
            : centre;
        const map = new api.Map(mapEl.current, { center: start, zoom: 14, zoomControl: true });
        const marker = new api.Marker({
          map,
          position: start,
          draggable: true,
          title: "Shop location",
        });
        mapRef.current = map;
        markerRef.current = marker;

        api.event.addListener(marker, "dragend", () => {
          const pos = marker.getPosition();
          if (!pos) return;
          resolveAndApply(api, { lat: pos.lat(), lng: pos.lng() });
        });

        setStatus("ready");
        if (value?.latitude != null && value.longitude != null) resolveAndApply(api, start);
      })
      .catch(() => {
        if (cancelled) return;
        setStatus("error");
        // A configured-but-rejected key (referrer/billing/auth) can never draw a map, so the caller
        // collapses the panel instead of leaving a permanent error block on the page.
        onUnavailable?.();
      });
    return () => {
      cancelled = true;
      window.clearTimeout(debounceRef.current);
    };
    // The map is built once; later `value` changes come from this component's own callbacks.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasKey]);

  const locateMe = () => {
    const api = apiRef.current;
    const map = mapRef.current;
    const marker = markerRef.current;
    if (!api || !map || !marker) return;
    if (!navigator.geolocation) {
      onAddressError?.("This browser can't share your location.");
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const point = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        map.panTo(point);
        map.setZoom(16);
        marker.setPosition(point);
        resolveAndApply(api, point);
      },
      () => onAddressError?.("We couldn't get your location. Search for your shop instead."),
      { enableHighAccuracy: true, timeout: 8000 },
    );
  };

  const readout = value?.address
    ? value.address
    : value?.latitude != null && value.longitude != null
      ? `${value.latitude.toFixed(5)}, ${value.longitude.toFixed(5)}`
      : "";

  // No key → no map surface at all. A dead panel with a "type it below" apology is worse than the
  // form simply standing on its own two address/district fields.
  if (!hasKey) return null;

  const listId = "shop-search-suggestions";
  const optionId = (i: number) => `shop-search-option-${i}`;

  return (
    <div className="map-picker">
      <div className="map-picker-head">
        <p className="eyebrow">Shop location</p>
        <div className="map-picker-search">
          <div className="map-picker-field">
            <HiOutlineMagnifyingGlass aria-hidden="true" />
            <input
              id="shop-search"
              ref={searchEl}
              type="text"
              placeholder="Search your shop name or street"
              autoComplete="off"
              aria-label="Search for your shop location"
              role="combobox"
              aria-expanded={open}
              aria-controls={listId}
              aria-autocomplete="list"
              aria-activedescendant={open && active >= 0 ? optionId(active) : undefined}
              onChange={(e) => onQueryChange(e.target.value)}
              onKeyDown={onKeyDown}
              onBlur={closeList}
            />
          </div>
          {open && suggestions.length > 0 ? (
            <ul
              className="map-picker-suggestions"
              id={listId}
              role="listbox"
              aria-label="Shop address suggestions"
              // Keep focus in the field so `onBlur` does not close the list before the click lands.
              onMouseDown={(e) => e.preventDefault()}
            >
              {suggestions.map((s, i) => (
                <li
                  key={s.placeId}
                  id={optionId(i)}
                  role="option"
                  aria-selected={i === active}
                  className="map-picker-suggestion"
                  onMouseEnter={() => setActive(i)}
                  onClick={() => choose(s)}
                >
                  <span className="map-picker-suggestion-main">{s.mainText}</span>
                  {s.secondaryText ? (
                    <span className="map-picker-suggestion-secondary">{s.secondaryText}</span>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      </div>

      <div className="map-picker-canvas">
        <div ref={mapEl} className="map-picker-map" aria-hidden="true" />
        {status === "loading" ? <p className="map-picker-note">Loading the map…</p> : null}
        {status === "error" ? (
          <p className="map-picker-note">
            The map didn&apos;t load. Please reload the page to share your shop location.
          </p>
        ) : null}
      </div>

      <div className="map-picker-actions">
        <button type="button" className="btn btn-outline btn-sm" onClick={locateMe}>
          <HiOutlineMapPin aria-hidden="true" />
          Use my current location
        </button>
        <span className="meta">
          {resolving ? "Reading the address…" : "Drag the pin onto your shop door"}
        </span>
      </div>

      {readout ? (
        <p className="map-picker-readout">
          <HiOutlineMapPin aria-hidden="true" />
          <span>{readout}</span>
        </p>
      ) : null}
    </div>
  );
}
```


---

## API client (server function -> gateway) — lib/inquiries.ts

`client/web/landingpage/src/lib/inquiries.ts`  (317 lines)


```ts
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { gatewayUrl } from "@/lib/config";
import { BUSINESS_EMAIL } from "@/lib/site";

/**
 * Public "Sell with us" enquiry intake.
 *
 * The browser never calls the gateway directly: the production gateway's CORS allow-list is
 * `app.faazio.com`, not `faazio.com`, so a cross-origin `fetch` from this page would be blocked.
 * These server functions proxy from Nitro (same-origin):
 *
 *   - `submitSellerInquiry` → `POST /seller-inquiries`, public by design, writes the INQUIRY row
 *     (`sellers.sellers`) plus its claimed shop photos.
 *   - `uploadShopPhoto`  → `POST /media/avif`, the one endpoint that accepts image bytes. Browsers do
 *     not encode AVIF, so the gateway does the conversion and returns the stored asset id. The
 *     enquiry then references that id; without it the photo would never become an AVIF object.
 *
 * No credential is involved on either route: both are public.
 */

/** One accepted shop photo: media id + its object key (URL is for the confirmation preview). */
export type ShopPhotoRef = { assetId: string; key: string; url?: string };

export const inquirySchema = z
  .object({
    ownerName: z.string().trim().min(2, "Enter the owner's name").max(160),
    category: z.enum(["MART", "FOOD", "PHARMA"]),
    contactPhone: z
      .string()
      .trim()
      .refine(
        (v) => v.replace(/\D/g, "").length >= 10 && v.length <= 20,
        "Enter a valid phone number",
      ),
    contactEmail: z.string().trim().email("Enter a valid email").max(254),
    // The shop address is no longer typed by hand: it is the formatted address of the shared location.
    // It is still required (the gateway rejects an enquiry with no address), but it arrives from the
    // pin rather than a text field, so the minimum-length check happens at submit, not in the form UI.
    businessAddress: z.string().trim().min(5, "Share your shop location").max(500),
    districtName: z.string().trim().min(2, "Share your shop location").max(80),
    /**
     * Google place_id of the district (administrative_area_level_3), reverse-geocoded from the shared
     * location. The gateway resolves the district by this id first — it is immune to the spelling and
     * rename drift that breaks name matching. Absent only when Google returns no district for the
     * coordinate, in which case the gateway falls back to `districtName`.
     */
    districtPlaceId: z.string().trim().max(300).optional(),
    stateName: z.string().trim().max(80).optional(),
    /**
     * Canonical master codes resolved from `districtName` by `resolveDistrictCodes` (below), so the
     * enquiry carries the same identity the admin queue scopes on. Absent when the pin's district is
     * not in the master — the gateway then resolves the name itself.
     */
    stateCode: z
      .string()
      .trim()
      .regex(/^[A-Z]{2}$/, "Invalid state code")
      .optional(),
    districtCode: z
      .string()
      .trim()
      .regex(/^[A-Z]{2}[A-Z0-9]{1,3}$/, "Invalid district code")
      .optional(),
    latitude: z.number().min(-90).max(90).optional(),
    longitude: z.number().min(-180).max(180).optional(),
    /**
     * The seller's expected commission. Mandatory: the admin queue uses it to open the call-back with
     * a concrete number, and the gateway rejects an enquiry without one. FOOD has a 5% floor.
     */
    platformFeePct: z
      .number({
        required_error: "Enter your expected platform fee",
        invalid_type_error: "Enter your expected platform fee",
      })
      .int("Use a whole number")
      .min(1, "Enter a fee between 1 and 100")
      .max(100, "Enter a fee between 1 and 100"),
    notes: z.string().trim().max(500).optional(),
    /**
     * Shop photos uploaded before submit. At least one is required (the gateway rejects an empty
     * gallery): a shop with no picture cannot be reviewed or shown to customers later.
     */
    shopPhotos: z
      .array(z.object({ assetId: z.string().trim().min(1), key: z.string().trim().min(1) }))
      .min(1, "Add at least one photo of your shop")
      .max(5, "Up to 5 photos"),
    /** Honeypot — hidden from people, filled by bots. */
    website: z.string().max(200).optional(),
  })
  .superRefine((value, ctx) => {
    // Mirrors the gateway's validPlatformFee: 1–100 everywhere, 5–100 for food.
    if (value.category === "FOOD" && value.platformFeePct < 5) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["platformFeePct"],
        message: "Food sellers: minimum 5%",
      });
    }
  });

export type InquiryInput = z.infer<typeof inquirySchema>;

export type InquiryResult = { ok: true; sellerId: string | null } | { ok: false; message: string };

/**
 * The exact body posted to `POST /seller-inquiries`.
 *
 * The gateway decodes with `DisallowUnknownFields`, so a key here that `createInquiryRequest`
 * (`server/gateway/internal/sellers/inquiry.go`) does not declare makes every enquiry a 400.
 * Provenance (`source`) is server-owned — the handler always stamps it 'web' — so it is deliberately
 * not sent. `inquiries.test.ts` pins this key set against the Go contract.
 */
export function buildInquiryPayload(data: InquiryInput): Record<string, unknown> {
  return {
    ownerName: data.ownerName,
    category: data.category,
    contactPhone: data.contactPhone,
    contactEmail: data.contactEmail,
    businessAddress: data.businessAddress,
    stateCode: data.stateCode,
    districtCode: data.districtCode,
    districtName: data.districtName,
    districtPlaceId: data.districtPlaceId,
    stateName: data.stateName,
    latitude: data.latitude,
    longitude: data.longitude,
    platformFeePct: data.platformFeePct,
    notes: data.notes,
    shopPhotoIds: data.shopPhotos.map((photo) => photo.assetId),
  };
}

/** One row of the public district read (`GET /seller-inquiries/districts`). */
type InquiryDistrict = { districtCode: string; name: string; stateCode: string };

/** In-process cache of the district master, so a submit does not refetch it. */
let districtCache: { at: number; rows: InquiryDistrict[] } | null = null;
const DISTRICT_TTL_MS = 10 * 60 * 1000;

async function loadDistricts(): Promise<InquiryDistrict[]> {
  if (districtCache && Date.now() - districtCache.at < DISTRICT_TTL_MS) return districtCache.rows;
  try {
    const res = await fetch(`${gatewayUrl()}/seller-inquiries/districts`);
    if (!res.ok) return districtCache?.rows ?? [];
    const rows = (await res.json()) as InquiryDistrict[];
    if (!Array.isArray(rows)) return districtCache?.rows ?? [];
    districtCache = { at: Date.now(), rows };
    return rows;
  } catch {
    // Fail soft: the gateway still resolves the district by name, so an enquiry is never blocked by
    // this read. The stale snapshot is better than none when the master is briefly unreachable.
    return districtCache?.rows ?? [];
  }
}

/**
 * Maps the pin's district name onto the master's canonical `stateCode`/`districtCode`, so the
 * enquiry carries the codes the admin queue scopes on instead of relying on a name match server-side.
 * Returns `{}` when the name is not in the master (a new district, or Google's spelling differs) —
 * the gateway then falls back to `districtName`/`districtPlaceId`.
 */
export async function resolveDistrictCodes(
  data: Pick<InquiryInput, "districtName" | "districtCode" | "stateCode">,
): Promise<{ stateCode?: string; districtCode?: string }> {
  if (data.districtCode) {
    const out: { stateCode?: string; districtCode?: string } = { districtCode: data.districtCode };
    if (data.stateCode) out.stateCode = data.stateCode;
    return out;
  }
  const want = data.districtName.trim().toLowerCase();
  if (!want) return {};
  const rows = await loadDistricts();
  const hit = rows.find((row) => row.name.trim().toLowerCase() === want);
  if (!hit) return {};
  return { stateCode: hit.stateCode, districtCode: hit.districtCode };
}

function messageForStatus(status: number, code: string | undefined): string {
  if (status === 429 || code === "rate_limited") {
    return `That's a few enquiries from this connection today. Try again tomorrow, or email us at ${BUSINESS_EMAIL}.`;
  }
  if (status === 409 || code === "duplicate_inquiry") {
    return "An enquiry with this email is already with our team — we'll call you. Email us if you need to change something.";
  }
  if (status === 400) {
    return "Some details didn't look right. Check the phone number, email, district, photos and platform fee, then try again.";
  }
  return "We couldn't send your enquiry just now. Please try again in a moment.";
}

/**
 * The handler body, kept as a plain function so it is unit-testable without the TanStack Start
 * runtime (the exported `submitSellerInquiry` server function is just its transport). Returns the same
 * result shape either way.
 */
export async function postSellerInquiry(input: InquiryInput): Promise<InquiryResult> {
  const data = inquirySchema.parse(input);
  if (data.website && data.website.trim() !== "") {
    return { ok: true, sellerId: null };
  }
  try {
    const codes = await resolveDistrictCodes(data);
    const res = await fetch(`${gatewayUrl()}/seller-inquiries`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(buildInquiryPayload({ ...data, ...codes })),
    });
    if (!res.ok) {
      let code: string | undefined;
      try {
        const body = (await res.json()) as { code?: string };
        code = body.code;
      } catch {
        code = undefined;
      }
      return { ok: false, message: messageForStatus(res.status, code) };
    }
    const body = (await res.json()) as { sellerId?: string };
    return { ok: true, sellerId: body.sellerId ?? null };
  } catch {
    return {
      ok: false,
      message: "We couldn't reach our servers. Check your connection and try again.",
    };
  }
}

export const submitSellerInquiry = createServerFn({ method: "POST" })
  .validator((data: unknown) => inquirySchema.parse(data))
  .handler(({ data }): Promise<InquiryResult> => postSellerInquiry(data));

/* ------------------------------ shop photos ------------------------------ */

/**
 * The maximum source image the browser may hand us, after the canvas downscale. A 1600px JPEG is
 * typically 200–600 KB; 6 MiB is a generous ceiling that still fits the gateway's 12 MiB decode cap
 * with base64 (×1.33) headroom.
 */
export const MAX_SHOP_PHOTO_BYTES = 6 * 1024 * 1024;

const shopPhotoInput = z.object({
  /** base64 of the JPEG the browser already downscaled (canvas), no data: prefix. */
  data: z
    .string()
    .min(1)
    .max(Math.ceil((MAX_SHOP_PHOTO_BYTES * 4) / 3)),
  mime: z.enum(["image/jpeg", "image/png"]),
});

export type ShopPhotoResult = { ok: true; photo: ShopPhotoRef } | { ok: false; message: string };

/**
 * Forwards one image to `POST /media/avif` and returns the stored AVIF asset.
 *
 * The gateway decodes JPEG/PNG and re-encodes AVIF from pixels, which also strips EXIF/GPS — the
 * reason raw camera bytes are accepted here rather than a client-side encode nobody can do. A
 * failure is a hard failure: without an asset id the enquiry cannot carry the photo.
 */
export async function uploadShopPhotoBytes(input: {
  data: string;
  mime: "image/jpeg" | "image/png";
}): Promise<ShopPhotoResult> {
  const { data, mime } = shopPhotoInput.parse(input);
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    // Decoded without Buffer so this module stays runnable in both the Nitro server and the browser
    // (the form calls the server function, but the helpers above are also imported client-side).
    const binary = atob(data);
    bytes = new Uint8Array(new ArrayBuffer(binary.length));
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  } catch {
    return { ok: false, message: "That photo could not be read. Try picking it again." };
  }
  if (bytes.byteLength === 0) {
    return { ok: false, message: "That photo is empty. Try picking it again." };
  }
  if (bytes.byteLength > MAX_SHOP_PHOTO_BYTES) {
    return { ok: false, message: "That photo is too large. Pick a smaller one." };
  }
  try {
    const res = await fetch(`${gatewayUrl()}/media/avif`, {
      method: "POST",
      headers: { "Content-Type": mime },
      body: bytes,
    });
    if (!res.ok) {
      if (res.status === 429) {
        return {
          ok: false,
          message: "That's a lot of photo uploads from this connection. Try again tomorrow.",
        };
      }
      return {
        ok: false,
        message: "We couldn't process that photo. Try a JPG or PNG, or one taken with the camera.",
      };
    }
    const body = (await res.json()) as {
      assetId?: string;
      key?: string;
      url?: string;
    };
    if (!body.assetId || !body.key) {
      return { ok: false, message: "The photo upload did not complete. Try again." };
    }
    const photo: ShopPhotoRef = { assetId: body.assetId, key: body.key };
    if (body.url) photo.url = body.url;
    return { ok: true, photo };
  } catch {
    return { ok: false, message: "We couldn't upload that photo. Check your connection." };
  }
}

export const uploadShopPhoto = createServerFn({ method: "POST" })
  .validator((data: unknown) => shopPhotoInput.parse(data))
  .handler(({ data }): Promise<ShopPhotoResult> => uploadShopPhotoBytes(data));
```


---

## Env setup — lib/config.ts

`client/web/landingpage/src/lib/config.ts`  (48 lines)


```ts
/**
 * Landing-page environment — the only module that reads env, so app code stays portable.
 *
 * Mirrors `client/web/platform/src/lib/config.ts` (the Partner Portal): one gateway origin, read on
 * the server, with a hard default so the site works with no configuration at all.
 *
 * Two different env conventions meet here because the two runtimes differ:
 *   - `GATEWAY_URL`         server-only, read at request time by the lead server function.
 *   - `VITE_GATEWAY_URL`    build-time fallback for local dev (Vite inlines `VITE_*`).
 *   - `VITE_GOOGLE_MAPS_API_KEY` build-time, public (referrer-restricted) — browser only.
 *
 * No secret belongs here. The landing page never authenticates: the enquiry route is public and the
 * admin queue is the portal's job, so there is no token, cookie or credential to configure.
 */

/** Production gateway, behind Cloudflare. */
export const DEFAULT_GATEWAY_URL = "https://api.faazio.com";

/** Trim a value and drop a trailing slash so `${base}/path` never doubles up. */
function origin(value: string | undefined): string {
  return (value ?? "").trim().replace(/\/+$/, "");
}

/**
 * Gateway origin the lead server function posts to.
 *
 * Resolved at call time (not module load) so a server process can set `GATEWAY_URL` without a
 * rebuild, and so a local `VITE_GATEWAY_URL` still works. Falls back to production — a missing env
 * var must never silently disable seller intake.
 */
export function gatewayUrl(): string {
  if (typeof process !== "undefined" && process.env) {
    const server = origin(process.env["GATEWAY_URL"]);
    if (server) return server;
  }
  const build = origin((import.meta.env as Record<string, string | undefined>)["VITE_GATEWAY_URL"]);
  return build || DEFAULT_GATEWAY_URL;
}

/**
 * Public Google Maps JS key (Maps JS + Places), restricted by HTTP referrer in the Cloudflare/Google
 * console. Absent → the map panel is not rendered and the enquiry submits no pin.
 */
export function mapsKey(): string | undefined {
  const key = (import.meta.env as Record<string, string | undefined>)["VITE_GOOGLE_MAPS_API_KEY"];
  const trimmed = (key ?? "").trim();
  return trimmed === "" ? undefined : trimmed;
}
```


---

## package.json

`client/web/landingpage/package.json`  (104 lines)


```json
{
  "name": "faazio-landingpage",
  "private": true,
  "sideEffects": false,
  "type": "module",
  "engines": {
    "node": ">=22.12.0"
  },
  "scripts": {
    "dev": "vite dev",
    "build": "vite build",
    "build:dev": "vite build --mode development",
    "preview": "vite preview",
    "typecheck": "tsc --noEmit",
    "check:theme": "node scripts/check-theme.mjs",
    "check:tour": "node scripts/check-tour.mjs",
    "lint": "eslint .",
    "format": "prettier --write .",
    "test": "vitest run",
    "test:watch": "vitest"
  },
  "overrides": {
    "rolldown": "1.2.1"
  },
  "dependencies": {
    "@hookform/resolvers": "^5.2.2",
    "@radix-ui/react-accordion": "^1.2.12",
    "@radix-ui/react-alert-dialog": "^1.1.15",
    "@radix-ui/react-aspect-ratio": "^1.1.8",
    "@radix-ui/react-avatar": "^1.1.11",
    "@radix-ui/react-checkbox": "^1.3.3",
    "@radix-ui/react-collapsible": "^1.1.12",
    "@radix-ui/react-context-menu": "^2.2.16",
    "@radix-ui/react-dialog": "^1.1.15",
    "@radix-ui/react-dropdown-menu": "^2.1.16",
    "@radix-ui/react-hover-card": "^1.1.15",
    "@radix-ui/react-label": "^2.1.8",
    "@radix-ui/react-menubar": "^1.1.16",
    "@radix-ui/react-navigation-menu": "^1.2.14",
    "@radix-ui/react-popover": "^1.1.15",
    "@radix-ui/react-progress": "^1.1.8",
    "@radix-ui/react-radio-group": "^1.3.8",
    "@radix-ui/react-scroll-area": "^1.2.10",
    "@radix-ui/react-select": "^2.2.6",
    "@radix-ui/react-separator": "^1.1.8",
    "@radix-ui/react-slider": "^1.3.6",
    "@radix-ui/react-slot": "^1.2.4",
    "@radix-ui/react-switch": "^1.2.6",
    "@radix-ui/react-tabs": "^1.1.13",
    "@radix-ui/react-toggle": "^1.1.10",
    "@radix-ui/react-toggle-group": "^1.1.11",
    "@radix-ui/react-tooltip": "^1.2.8",
    "@tailwindcss/vite": "^4.2.1",
    "@tanstack/react-query": "^5.101.1",
    "@tanstack/react-router": "1.170.41",
    "@tanstack/react-start": "1.168.60",
    "@tanstack/router-plugin": "1.168.42",
    "class-variance-authority": "^0.7.1",
    "clsx": "^2.1.1",
    "cmdk": "^1.1.1",
    "date-fns": "^4.1.0",
    "embla-carousel-react": "^8.6.0",
    "input-otp": "^1.4.2",
    "lucide-react": "^0.575.0",
    "motion": "^14.2.0",
    "react": "^19.2.0",
    "react-day-picker": "^9.14.0",
    "react-dom": "^19.2.0",
    "react-hook-form": "^7.71.2",
    "react-icons": "^5.7.0",
    "react-resizable-panels": "^4.6.5",
    "recharts": "^2.15.4",
    "sonner": "^2.0.7",
    "tailwind-merge": "^3.5.0",
    "tailwindcss": "^4.2.1",
    "tw-animate-css": "^1.3.4",
    "vaul": "^1.1.2",
    "vite-tsconfig-paths": "^6.0.2",
    "zod": "^3.25.76"
  },
  "devDependencies": {
    "@eslint/js": "^9.32.0",
    "@testing-library/jest-dom": "^6.6.0",
    "@testing-library/react": "^16.0.0",
    "@types/node": "^22.16.5",
    "@types/react": "^19.2.0",
    "@types/react-dom": "^19.2.0",
    "@vitejs/plugin-react": "^5.2.0",
    "eslint": "^9.32.0",
    "eslint-config-prettier": "^10.1.1",
    "eslint-plugin-prettier": "^5.2.6",
    "eslint-plugin-react-hooks": "^5.2.0",
    "eslint-plugin-react-refresh": "^0.4.20",
    "globals": "^15.15.0",
    "jsdom": "^20.0.3",
    "nitro": "3.0.260603-beta",
    "playwright-core": "^1.65.1",
    "prettier": "^3.7.3",
    "typescript": "^5.8.3",
    "typescript-eslint": "^8.56.1",
    "vite": "8.1.5",
    "vitest": "^4.1.10"
  }
}
```
