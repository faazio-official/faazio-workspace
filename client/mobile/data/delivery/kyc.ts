/**
 * PREVIEW FIXTURE — rider KYC application sets, one per `DeliveryPartnerStatus`.
 * Drives SubmissionSuccessScreen (status copy + KPI strip) and RegistrationFormScreen (document
 * pills: PENDING / VERIFIED / REJECTED / REUPLOAD_REQUESTED with the reviewer note).
 */
import type { DeliveryBankAccount, DeliveryDocType, DeliveryPartnerDocument, DeliveryPartnerStatus } from './types';
import { minutesAgo, PREVIEW_BANK_ACCOUNT, PREVIEW_DOCUMENTS, PREVIEW_RIDER } from './rider';

const REQUIRED_DOCS: DeliveryDocType[] = [
  'AADHAAR',
  'AADHAAR_BACK',
  'PAN',
  'PAN_BACK',
  'DL_FRONT',
  'DL_BACK',
  'RC_FRONT',
  'RC_BACK',
  'INSURANCE_FRONT',
  'INSURANCE_BACK',
  'SELFIE',
];

function doc(docType: DeliveryDocType, index: number): DeliveryPartnerDocument {
  const existing = PREVIEW_DOCUMENTS.find((entry) => entry.docType === docType);
  if (existing) return { ...existing };
  return {
    docId: `preview-doc-${docType.toLowerCase()}`,
    riderId: PREVIEW_RIDER.riderId,
    docType,
    fileKey: `preview/kyc/${docType.toLowerCase()}-arjun.jpg`,
    assetId: `preview-asset-${docType.toLowerCase()}`,
    status: 'PENDING',
    uploadedAt: minutesAgo(120 - index * 4),
  };
}

interface KycSeed {
  status: DeliveryPartnerStatus;
  isAvailable: boolean;
  rejectionReason?: string;
  /** Per-document override; the rest fall back to VERIFIED. */
  docs?: Partial<Record<DeliveryDocType, Pick<DeliveryPartnerDocument, 'status' | 'rejectionReason'>>>;
  bankAccount?: DeliveryBankAccount;
}

const SEEDS: Record<string, KycSeed> = {
  applied: {
    status: 'APPLIED',
    isAvailable: false,
    docs: { AADHAAR: { status: 'VERIFIED' }, PAN: { status: 'PENDING' }, DL_FRONT: { status: 'PENDING' } },
  },
  pending: {
    status: 'PENDING_REVIEW',
    isAvailable: false,
    docs: { RC_FRONT: { status: 'PENDING' } },
  },
  verified: {
    status: 'VERIFIED',
    isAvailable: false,
  },
  active: {
    status: 'ACTIVE',
    isAvailable: true,
  },
  suspended: {
    status: 'SUSPENDED',
    isAvailable: false,
    rejectionReason: 'Account under review: two customer complaints on 2026-12-06. Perumaal silai salai — Saathi Nagar. Contact Lalgudi hub.',
  },
  blacklisted: {
    status: 'BLACKLISTED',
    isAvailable: false,
    rejectionReason: 'Blocked after a proven cash-shortfall case (ORDER-2026-11-19-4471). Escalation only through the Tiruchirappalli regional office.',
  },
  rejected: {
    status: 'REJECTED',
    isAvailable: false,
    docs: {
      DL_FRONT: {
        status: 'REUPLOAD_REQUESTED',
        rejectionReason: 'Licence photo is blurred at the expiry date. Capture the front again.',
      },
      RC_FRONT: {
        status: 'REJECTED',
        rejectionReason: 'RC belongs to TN-45-BP-4821 but the applicant entered a different plate.',
      },
    },
  },
  changes: {
    status: 'CHANGES_REQUESTED',
    isAvailable: false,
    rejectionReason: 'The back of the Aadhaar card is cut off. Capture it flat and in one frame.',
    docs: {
      AADHAAR_BACK: {
        status: 'REUPLOAD_REQUESTED',
        rejectionReason: 'The back of the Aadhaar card is cut off. Capture it flat and in one frame.',
      },
    },
  },
};

export function previewKycProfile(set: keyof typeof SEEDS) {
  const seed = SEEDS[set];

  const documents = REQUIRED_DOCS.map((docType, index) => {
    const base = doc(docType, index);
    const override = seed.docs?.[docType];
    return {
      ...base,
      status: override?.status ?? 'VERIFIED',
      rejectionReason: override?.rejectionReason,
    };
  });

  const bankAccount: DeliveryBankAccount =
    seed.status === 'APPLIED'
      ? { ...PREVIEW_BANK_ACCOUNT, status: 'PENDING', createdAt: minutesAgo(150) }
      : { ...PREVIEW_BANK_ACCOUNT };

  return {
    detail: {
      ...PREVIEW_RIDER,
      status: seed.status,
      isAvailable: seed.isAvailable,
      rejectionReason: seed.rejectionReason,
      lastHeartbeatAt: seed.status === 'ACTIVE' ? minutesAgo(1) : undefined,
      documents,
      bankAccount,
    },
  };
}

/** The reviewer copy SubmissionSuccessScreen shows for a rider's application status. */
export const KYC_STATUS_COPY: Record<DeliveryPartnerStatus, string> = {
  APPLIED: 'Application received. Capture your documents to move it to review.',
  PENDING_REVIEW: 'Our Lalgudi hub team is reviewing your documents. This usually takes a day.',
  CHANGES_REQUESTED: 'Update the flagged items and resubmit — everything else stays as it is.',
  VERIFIED: 'Verified. A super admin will activate your account before you can go online.',
  ACTIVE: 'You are active. Go online to receive delivery offers.',
  SUSPENDED: 'Your account is suspended. Contact the Lalgudi hub to resolve it.',
  BLACKLISTED: 'This account is blocked. Only the regional office can reopen it.',
  REJECTED: 'Some documents need a fresh capture. Update them and resubmit your application.',
};

export const KYC_SETS = Object.keys(SEEDS) as (keyof typeof SEEDS)[];
