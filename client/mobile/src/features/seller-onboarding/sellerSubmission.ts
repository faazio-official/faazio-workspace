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
