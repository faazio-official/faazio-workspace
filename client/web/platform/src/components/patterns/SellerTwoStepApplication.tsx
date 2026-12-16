"use client";
// The two steps of the merchant's "Sell with us" form, read back on an admin seller page.
//
// The landing page (`client/web/landingpage/src/components/sell-with-us/`) and the customer app
// (`client/mobile/src/features/seller-onboarding/SellerRegistrationScreen.tsx`) both capture exactly
// two steps — 1 · business account and shop, 2 · owner PAN, licences and payout account — and the
// gateway stores them on `sellers.sellers` (account), `directory.stores` (shop) and
// `sellers.kyc_documents` / `sellers.bank_accounts`. This card renders every one of those fields in
// that same order, so a reviewer reads the application as the merchant filed it, whichever route it
// came from (`source` = app | web) — never a reduced summary.
//
// Writes go through the gateway only: `PATCH /sellers/{id}` (business profile),
// `PUT /seller/stores/{id}` (shop profile, hours, pin, Food diet),
// `PATCH /sellers/{id}/stores/{storeId}` (shop category binding, per-shop verdict + licence),
// `PATCH /sellers/{id}/platform-fee`, `PUT /sellers/{id}/bank-account`,
// `POST /sellers/{id}/verify-doc/{docType}`, `POST /sellers/{id}/document-requests`,
// `POST /sellers/{id}/verify-kyc` and `POST /sellers/{id}/reject`. Nothing here is optimistic or
// invented: every action re-reads the seller through `onChanged` and every refusal is surfaced.
import { useCallback, useEffect, useMemo, useState } from "react";
import { ExternalLink, ImageIcon, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { SectionCard } from "@/components/patterns/SectionCard";
import { DataShell, EmptyState } from "@/components/patterns/DataState";
import { ImagePreviewDialog, type PreviewItem } from "@/components/patterns/ImagePreviewDialog";
import { SellerDocumentsOnFile } from "@/components/patterns/SellerDocumentsOnFile";
import { SellerCredentialCard } from "@/components/patterns/SellerCredentialCard";
import { SectorPill, StatusPill } from "@/components/patterns/Pills";
import { maskPan } from "@/components/patterns/SellerIdentityCard";
import { SellerSourceBadge } from "@/components/sellers/SellerSourceBadge";
import { SellerLoginCollisionDialog } from "@/components/sellers/SellerLoginCollisionDialog";
import {
  SellerContactEmailWarning,
  collisionFromError,
  findContactEmailOwner,
  type EmailCollision,
} from "@/components/sellers/SellerContactEmailCollision";
import { ShopEditDialog } from "@/components/sellers/ShopEditDialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { formatDate, formatDateTime, formatPercent } from "@/lib/format";
import { licenceDocType, licenceLabel } from "@/lib/sellerLicence";
import { uploadPrivateDocument } from "@/lib/media/kyc";
import { ApiError } from "@/lib/api/http";
import {
  fetchPrivateDocumentUrl,
  listPortalCredentials,
  loginEmailCollision,
  rejectSellerApplication,
  requestSellerDocument,
  setSellerStatus,
  updateSeller,
  updateSellerStore,
  updateSellerStoreApplication,
  updateVendorPlatformFee,
  upsertBankAccount,
  verifySellerDocument,
  verifySellerKyc,
  type LoginEmailCollision,
} from "@/lib/api";
import { useDistrictAdmins } from "@/lib/api/hooks";
import { usePortalStore } from "@/lib/api/store";
import { listAdmins, type DelegatedAdmin } from "@/lib/api/hierarchy";
import type {
  BankAccount,
  DistrictAdmin,
  KycDocument,
  PortalCredential,
  SellerDetail,
  SellerLoginCredential,
  SellerStatus,
  SellerVendorRecord,
} from "@/data/types";

/** The account-level KYC classes a reviewer can verify or chase. A shop photo is shop-scoped. */
const DOC_TYPES: KycDocument["docType"][] = [
  "GSTIN",
  "PAN",
  "BANK_PROOF",
  "SHOP_LICENSE",
  "PASSBOOK",
  "FSSAI",
  "DRUG_LICENSE",
];

/** PAN is 10 characters: 5 letters, 4 digits, 1 letter (the gateway enforces the same shape). */
const PAN_RE = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
/** GSTIN is 15 characters; the gateway rejects any other length and nothing else. */
const GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]Z[0-9A-Z]$/;
/** IFSC is 4 letters, a 0, then 6 alphanumerics — the same pattern the gateway checks. */
const IFSC_RE = /^[A-Z]{4}0[A-Z0-9]{6}$/;
/** A Food shop's FSSAI licence is 14 digits (0207); the gateway refuses anything else. */
const FSSAI_RE = /^[0-9]{14}$/;
/** The contact email is the seller's sign-in identity: shaped like the gateway's own check. */
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Which inline editor (or action) is in flight, so every button disables on its own write. */
type Busy =
  | null
  | "owner"
  | "tax"
  | "bank"
  | "decision"
  | "login"
  | "doc"
  | `fee:${string}`
  | `licence:${string}`
  | `verdict:${string}`;

interface PreviewState {
  items: PreviewItem[];
  index: number;
  title: string;
}

/** The payout-account form: exactly the fields `PUT /sellers/{id}/bank-account` accepts. */
interface BankDraft {
  bankName: string;
  beneficiaryName: string;
  ifsc: string;
  /** Left empty to keep the stored masked tail; a typed value replaces it (masked server-side). */
  accountNumber: string;
  upiId: string;
}

/**
 * 0207: a Food shop can only be approved live with a valid 14-digit FSSAI number, so the shop
 * card's Approve button carries the same rule the server enforces instead of letting the approval
 * fail on the round trip.
 */
function shopCanGoLive(vendor: SellerVendorRecord): boolean {
  if (vendor.app !== "FOOD") return true;
  return FSSAI_RE.test((vendor.fssaiNumber ?? "").trim());
}

/** The leaves a shop is bound to, by name, falling back to the ids the gateway sends. */
function shopLeaves(vendor: SellerVendorRecord): string[] {
  if (vendor.sellerSubCategoryNames?.length) return vendor.sellerSubCategoryNames;
  if (vendor.sellerSubCategoryIds?.length) return vendor.sellerSubCategoryIds;
  return vendor.sellerSubCategoryName ? [vendor.sellerSubCategoryName] : [];
}

/** The licence one shop carries: FSSAI (Food), its registration certificate (Mart) or a drug licence. */
function shopLicence(vendor: SellerVendorRecord): {
  docType: KycDocument["docType"];
  label: string;
  number: string;
  assetId: string;
} {
  const docType = licenceDocType(vendor.app);
  const drug = docType === "DRUG_LICENSE";
  return {
    docType,
    label: licenceLabel(docType),
    number: (drug ? vendor.drugLicenseNumber : vendor.fssaiNumber) ?? "",
    assetId: (drug ? vendor.drugLicenseCertAssetId : vendor.fssaiCertAssetId) ?? "",
  };
}

/** The diet a shop declares, in the words the merchant picked on the form (0211). */
function dietLabel(mode: string | undefined): string {
  switch ((mode ?? "").toUpperCase()) {
    case "VEG":
      return "Pure Veg";
    case "NON_VEG":
      return "Non-Veg";
    case "BOTH":
      return "Veg & Non-Veg";
    default:
      return "";
  }
}

/** Human copy for the portal-login verdict (0209), with its tone. */
function loginStateLabel(state: string | undefined): {
  label: string;
  tone: "neutral" | "success" | "warning" | "danger";
} {
  switch (state) {
    case "PROVISIONED":
      return { label: "Login issued", tone: "success" };
    case "SKIPPED":
      return { label: "No login — skipped", tone: "warning" };
    case "FAILED":
      return { label: "No login — provisioning failed", tone: "danger" };
    case "PENDING_APPROVAL":
      return { label: "Awaiting approval", tone: "neutral" };
    default:
      return { label: "Not recorded", tone: "neutral" };
  }
}

const TONE_CLASS: Record<"neutral" | "success" | "warning" | "danger", string> = {
  neutral: "border-border bg-muted text-muted-foreground",
  success: "border-success/40 bg-success/10 text-success",
  warning: "border-warning/40 bg-warning/10 text-warning",
  danger: "border-destructive/40 bg-destructive/10 text-destructive",
};

/** The refusals an admin can act on, as the sentence the toast shows. */
function refusal(err: unknown, fallback: string): string {
  if (err instanceof ApiError || err instanceof Error) {
    return err.message || fallback;
  }
  return fallback;
}

/** The rejection trail the gateway keeps as `rejection_history` JSONB (never trusted in shape). */
function rejectionEntries(raw: unknown): { reason: string; adminId: string; createdAt: string }[] {
  if (!Array.isArray(raw)) return [];
  const out: { reason: string; adminId: string; createdAt: string }[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    const reason = typeof row["reason"] === "string" ? row["reason"] : "";
    const adminId = typeof row["adminId"] === "string" ? row["adminId"] : "";
    const createdAt = typeof row["createdAt"] === "string" ? row["createdAt"] : "";
    if (!reason && !createdAt) continue;
    out.push({ reason, adminId, createdAt });
  }
  return out;
}

/** The contact email is PII: only its first two characters and its domain show by default. */
function maskEmail(email: string | undefined): string {
  const value = (email ?? "").trim();
  if (!value) return "";
  const [name, domain] = value.split("@");
  if (!name || !domain) return value;
  return `${name.slice(0, 2)}${"•".repeat(Math.max(name.length - 2, 2))}@${domain}`;
}

function pinUrl(latitude: number | undefined, longitude: number | undefined): string | null {
  if (typeof latitude !== "number" || typeof longitude !== "number") return null;
  return `https://www.google.com/maps/search/?api=1&query=${latitude},${longitude}`;
}

/**
 * Step 1 + Step 2 of "Sell with us" for one seller, plus the approval decision.
 *
 * `readOnly` renders the same two steps with every write removed: a seller parked in
 * PENDING_DELETION is being purged, so a correction filed against it would have nowhere to land.
 */
export function SellerTwoStepApplication({
  detail,
  onChanged,
  onMerged,
  readOnly = false,
}: {
  detail: SellerDetail;
  /** Re-read the seller (and the page's other reads) after a write actually landed. */
  onChanged: () => void | Promise<void>;
  /**
   * Called after the shop merged into another account: this seller row is retired, so a detail
   * page leaves it instead of re-reading a seller the gateway no longer serves.
   */
  onMerged?: (() => void) | undefined;
  /** PENDING_DELETION: the account is frozen, so nothing here writes. */
  readOnly?: boolean | undefined;
}) {
  const vendors = detail.vendors ?? [];
  const docs = detail.kycDocuments ?? [];
  const requests = detail.documentRequests ?? [];
  const isInquiry = detail.status === "INQUIRY";
  const canWrite = !readOnly && !isInquiry;

  const [revealed, setRevealed] = useState(false);
  const [busy, setBusy] = useState<Busy>(null);
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [credential, setCredential] = useState<SellerLoginCredential | null>(null);
  const [reason, setReason] = useState("");
  const [collision, setCollision] = useState<LoginEmailCollision | null>(null);
  const [collisionMode, setCollisionMode] = useState<"approve" | "recover">("approve");

  const [editingOwner, setEditingOwner] = useState(false);
  const [ownerDraft, setOwnerDraft] = useState({
    ownerName: detail.ownerName,
    contactPhone: detail.contactPhone,
    contactEmail: detail.contactEmail ?? "",
    businessAddress: detail.businessAddress,
  });
  // Cross-role sources for the contact-email check: every portal login (admins + sellers), the
  // district-admin roster (pending invites have no login yet) and the loaded seller roster.
  const [loginDirectory, setLoginDirectory] = useState<PortalCredential[]>([]);
  const [teamAdmins, setTeamAdmins] = useState<DelegatedAdmin[]>([]);
  const [serverEmailConflict, setServerEmailConflict] = useState<EmailCollision | null>(null);
  const [editingTax, setEditingTax] = useState(false);
  const [taxDraft, setTaxDraft] = useState({ pan: detail.pan, gstin: detail.gstin ?? "" });

  const bank = detail.bankAccount;
  const [editingBank, setEditingBank] = useState(false);
  const [bankDraft, setBankDraft] = useState<BankDraft>({
    bankName: bank?.bankName ?? "",
    beneficiaryName: bank?.beneficiaryName ?? "",
    ifsc: bank?.ifsc ?? "",
    accountNumber: "",
    upiId: bank?.upiId ?? "",
  });

  // The server copy is the draft's truth: after a save (or a re-read) the form starts from it again
  // instead of keeping a stale edit on screen.
  useEffect(() => {
    setOwnerDraft({
      ownerName: detail.ownerName,
      contactPhone: detail.contactPhone,
      contactEmail: detail.contactEmail ?? "",
      businessAddress: detail.businessAddress,
    });
    setEditingOwner(false);
    setServerEmailConflict(null);
  }, [
    detail.sellerId,
    detail.ownerName,
    detail.contactPhone,
    detail.contactEmail,
    detail.businessAddress,
  ]);

  useEffect(() => {
    setTaxDraft({ pan: detail.pan, gstin: detail.gstin ?? "" });
    setEditingTax(false);
  }, [detail.sellerId, detail.pan, detail.gstin]);

  useEffect(() => {
    const account = detail.bankAccount;
    setBankDraft({
      bankName: account?.bankName ?? "",
      beneficiaryName: account?.beneficiaryName ?? "",
      ifsc: account?.ifsc ?? "",
      accountNumber: "",
      upiId: account?.upiId ?? "",
    });
    setEditingBank(false);
  }, [
    detail.sellerId,
    detail.bankAccount?.bankName,
    detail.bankAccount?.beneficiaryName,
    detail.bankAccount?.ifsc,
    detail.bankAccount?.upiId,
  ]);

  // The email check reads the team & access logins when the owner form opens, so a typed address
  // that already belongs to an admin tier or another seller is caught before Save is pressed.
  useEffect(() => {
    if (!editingOwner) return;
    let cancelled = false;
    void Promise.allSettled([listAdmins(), listPortalCredentials()]).then(([admins, logins]) => {
      if (cancelled) return;
      setTeamAdmins(admins.status === "fulfilled" ? admins.value : []);
      setLoginDirectory(logins.status === "fulfilled" ? logins.value : []);
    });
    return () => {
      cancelled = true;
    };
  }, [editingOwner]);

  const districtRoster: DistrictAdmin[] = useDistrictAdmins();
  const sellers = usePortalStore((s) => s.sellers);
  // Live cross-role match on the typed address, plus the gateway's 409 if it landed first.
  const emailConflict: EmailCollision | null = useMemo(() => {
    if (!editingOwner) return null;
    const local = findContactEmailOwner(ownerDraft.contactEmail, detail.sellerId, {
      credentials: loginDirectory,
      admins: teamAdmins,
      districtAdmins: districtRoster,
      sellers,
    });
    return local ?? serverEmailConflict;
  }, [
    editingOwner,
    ownerDraft.contactEmail,
    detail.sellerId,
    loginDirectory,
    teamAdmins,
    districtRoster,
    sellers,
    serverEmailConflict,
  ]);

  const emailDraft = ownerDraft.contactEmail.trim().toLowerCase();
  const emailChanged = emailDraft !== (detail.contactEmail ?? "").trim().toLowerCase();

  // A document request is per (docType, shop): a licence ask names its shop, an account-level KYC ask
  // carries no shop at all (SellerShopList applies the same rule to the shop cards).
  const pendingRequests = useMemo(() => {
    const key = (docType: string, storeId: string) => `${docType}\u0000${storeId}`;
    const set = new Set<string>();
    for (const request of requests) {
      if (request.status !== "PENDING") continue;
      set.add(key(request.docType, request.storeId ?? ""));
    }
    return set;
  }, [requests]);
  const pendingDocTypes = useMemo(
    () => new Set(requests.filter((r) => r.status === "PENDING").map((r) => r.docType)),
    [requests],
  );
  const missingDocTypes = useMemo(
    () => DOC_TYPES.filter((docType) => !docs.some((doc) => doc.docType === docType)),
    [docs],
  );

  const openDocument = useCallback(async (assetId: string, label: string, title: string) => {
    if (!assetId) {
      toast.error("This document has no downloadable file");
      return;
    }
    setPreviewLoading(true);
    setPreview({ items: [{ url: "", label }], index: 0, title });
    try {
      const url = await fetchPrivateDocumentUrl(assetId);
      if (!url) {
        setPreview(null);
        toast.error("This document has no downloadable file");
        return;
      }
      setPreview({ items: [{ url, label }], index: 0, title });
    } catch {
      setPreview(null);
      toast.error("Could not open this document");
    } finally {
      setPreviewLoading(false);
    }
  }, []);

  const previewPhotos = useCallback((urls: string[], index: number, shopName: string) => {
    if (urls.length === 0) return;
    setPreview({
      items: urls.map((url, n) => ({ url, label: `${shopName} shop photo ${n + 1}` })),
      index,
      title: `${shopName} shop photos`,
    });
  }, []);

  const verifyDoc = useCallback(
    async (doc: KycDocument) => {
      setBusy("doc");
      try {
        await verifySellerDocument(detail.sellerId, doc.docType);
        toast.success(`${doc.docType.replace(/_/g, " ")} verified`);
        await onChanged();
      } catch (err) {
        toast.error("Could not verify this document", { description: refusal(err, "") });
      } finally {
        setBusy(null);
      }
    },
    [detail.sellerId, onChanged],
  );

  const requestDoc = useCallback(
    async (docType: KycDocument["docType"], storeId?: string) => {
      setBusy("doc");
      try {
        const next = await requestSellerDocument(detail.sellerId, docType, "", storeId);
        const unclaimed = next?.documentRequestDelivery === "queued_unclaimed";
        toast.success(`Asked the seller to re-upload the ${docType.replace(/_/g, " ").toLowerCase()}`, {
          description: unclaimed
            ? `No app account is linked yet — this request appears in Sell with us as soon as the seller signs in with ${next?.documentRequestPhone || "their phone"}.`
            : undefined,
        });
        await onChanged();
      } catch (err) {
        toast.error("Could not send the document request", { description: refusal(err, "") });
      } finally {
        setBusy(null);
      }
    },
    [detail.sellerId, onChanged],
  );

  const saveOwner = useCallback(async () => {
    const ownerName = ownerDraft.ownerName.trim();
    if (!ownerName) {
      toast.error("An owner name is required");
      return;
    }
    if (!/^[0-9]{10}$/.test(ownerDraft.contactPhone.trim())) {
      toast.error("The owner number is 10 digits");
      return;
    }
    if (!EMAIL_RE.test(emailDraft)) {
      toast.error("Enter a valid contact email");
      return;
    }
    if (emailConflict) return;
    const changed = emailChanged;
    setBusy("owner");
    setServerEmailConflict(null);
    try {
      await updateSeller(detail.sellerId, {
        ownerName,
        contactPhone: ownerDraft.contactPhone.trim(),
        contactEmail: emailDraft,
        businessAddress: ownerDraft.businessAddress.trim(),
      });
      toast.success(changed ? "Contact email updated" : "Business details saved");
      setEditingOwner(false);
      await onChanged();
    } catch (err) {
      const clash = collisionFromError(err);
      if (clash) {
        // The gateway checked the same roles in its transaction: show the same inline card.
        setServerEmailConflict(clash);
        return;
      }
      toast.error("Could not save those details", { description: refusal(err, "") });
    } finally {
      setBusy(null);
    }
  }, [
    detail.sellerId,
    emailChanged,
    emailConflict,
    emailDraft,
    onChanged,
    ownerDraft,
  ]);

  const saveTax = useCallback(async () => {
    const pan = taxDraft.pan.trim().toUpperCase();
    const gstin = taxDraft.gstin.trim().toUpperCase();
    if (!PAN_RE.test(pan)) {
      toast.error("Enter a valid PAN (10 characters, e.g. ABCDE1234F)");
      return;
    }
    if (gstin !== "" && !GSTIN_RE.test(gstin)) {
      toast.error("Enter a valid 15-character GSTIN, or leave it blank");
      return;
    }
    setBusy("tax");
    try {
      await updateSeller(detail.sellerId, { pan, gstin });
      toast.success("PAN and GSTIN saved");
      await onChanged();
    } catch (err) {
      toast.error("Could not save PAN and GSTIN", { description: refusal(err, "") });
    } finally {
      setBusy(null);
    }
  }, [detail.sellerId, onChanged, taxDraft]);

  const saveBank = useCallback(async () => {
    const ifsc = bankDraft.ifsc.trim().toUpperCase();
    if (!bankDraft.beneficiaryName.trim()) {
      toast.error("Enter the beneficiary name");
      return;
    }
    if (!bankDraft.bankName.trim()) {
      toast.error("Enter the bank name");
      return;
    }
    if (!IFSC_RE.test(ifsc)) {
      toast.error("Enter a valid 11-character IFSC (e.g. HDFC0001234)");
      return;
    }
    // The gateway stores only the masked tail; an untouched account number posts back the masked
    // value the seller already had, which is exactly what the district console sends too.
    const typed = bankDraft.accountNumber.replace(/\D/g, "");
    if (typed !== "" && (typed.length < 6 || typed.length > 20)) {
      toast.error("The account number is 6–20 digits");
      return;
    }
    if (typed === "" && !bank?.accountNumberMasked) {
      toast.error("Enter the account number the payouts settle into");
      return;
    }
    setBusy("bank");
    try {
      await upsertBankAccount(detail.sellerId, {
        bankName: bankDraft.bankName.trim(),
        accountNumber: typed || bank?.accountNumberMasked || "",
        ifsc,
        beneficiaryName: bankDraft.beneficiaryName.trim(),
        upiId: bankDraft.upiId.trim() || undefined,
      });
      toast.success("Payout account saved");
      await onChanged();
    } catch (err) {
      toast.error("Could not save the payout account", { description: refusal(err, "") });
    } finally {
      setBusy(null);
    }
  }, [bank?.accountNumberMasked, bankDraft, detail.sellerId, onChanged]);

  const saveFee = useCallback(
    async (storeId: string, pct: number) => {
      setBusy(`fee:${storeId}`);
      try {
        await updateVendorPlatformFee(detail.sellerId, storeId, pct);
        toast.success(`Platform fee set to ${pct}%`);
        await onChanged();
      } catch (err) {
        toast.error("Could not update the platform fee", { description: refusal(err, "") });
      } finally {
        setBusy(null);
      }
    },
    [detail.sellerId, onChanged],
  );

  // 0192: one shop's verdict — approving publishes that shop alone, never the account's others.
  const setVerdict = useCallback(
    async (vendor: SellerVendorRecord, status: SellerStatus) => {
      setBusy(`verdict:${vendor.storeId}`);
      try {
        await updateSellerStoreApplication(detail.sellerId, vendor.storeId, {
          approvalStatus: status,
        });
        toast.success(
          status === "ACTIVE" ? "Shop approved and published" : "Shop reopened for review",
          { description: vendor.name },
        );
        await onChanged();
      } catch (err) {
        toast.error("Could not update the shop verdict", { description: refusal(err, "") });
      } finally {
        setBusy(null);
      }
    },
    [detail.sellerId, onChanged],
  );

  const saveLicence = useCallback(
    async (
      vendor: SellerVendorRecord,
      number: string,
      fileKey: string,
      assetId: string,
    ) => {
      const licence = shopLicence(vendor);
      const value = number.trim();
      // Only a FOOD shop's FSSAI is 14 digits: a Mart shop's registration certificate and a drug
      // licence carry the state's own shape, so every brand is corrected from this one row.
      if (!value) {
        toast.error(`Enter the ${licence.label.toLowerCase()} number`);
        return;
      }
      if (licence.docType === "FSSAI" && !FSSAI_RE.test(value)) {
        toast.error("The FSSAI number is 14 digits");
        return;
      }
      if (!fileKey || !assetId) {
        toast.error(`Upload the ${licence.label.toLowerCase()} with the number`);
        return;
      }
      setBusy(`licence:${vendor.storeId}`);
      try {
        await updateSellerStoreApplication(
          detail.sellerId,
          vendor.storeId,
          licence.docType === "DRUG_LICENSE"
            ? {
                drugLicenseNumber: value,
                drugLicenseFileKey: fileKey,
                drugLicenseAssetId: assetId,
              }
            : { fssaiNumber: value, fssaiFileKey: fileKey, fssaiAssetId: assetId },
        );
        toast.success(`${licence.label} saved`);
        await onChanged();
      } catch (err) {
        toast.error("Could not save the licence", { description: refusal(err, "") });
      } finally {
        setBusy(null);
      }
    },
    [detail.sellerId, onChanged],
  );

  const approve = useCallback(async () => {
    setBusy("decision");
    try {
      const next = await verifySellerKyc(detail.sellerId);
      if (next?.credential) setCredential(next.credential);
      toast.success("KYC verified — the seller is active");
      setReason("");
      await onChanged();
    } catch (err) {
      const clash = loginEmailCollision(err);
      if (clash) {
        // The approval was refused BEFORE it committed: the contact email already owns another
        // portal login, so the fix belongs in the dialog rather than in a second attempt.
        setCollision(clash);
        setCollisionMode("approve");
        return;
      }
      toast.error("Could not activate the seller", { description: refusal(err, "") });
    } finally {
      setBusy(null);
    }
  }, [detail.sellerId, onChanged]);

  const reject = useCallback(async () => {
    const why = reason.trim();
    if (why.length < 4) return;
    setBusy("decision");
    try {
      await rejectSellerApplication(detail.sellerId, why);
      toast.success("Application rejected");
      setReason("");
      await onChanged();
    } catch (err) {
      toast.error("Could not reject this application", { description: refusal(err, "") });
    } finally {
      setBusy(null);
    }
  }, [detail.sellerId, onChanged, reason]);

  const issueLogin = useCallback(async () => {
    setBusy("login");
    try {
      // Re-running the activation is the recovery the credentials board offers: it re-checks the
      // address, so a freed one mints the login and a colliding one opens the same dialog.
      const minted = await setSellerStatus(
        detail.sellerId,
        "ACTIVE",
        "Super admin override: resolve the skipped login",
      );
      if (minted) setCredential(minted);
      toast.success(minted ? "Login issued — share the temporary password once" : "Login resolved");
      await onChanged();
    } catch (err) {
      const clash = loginEmailCollision(err);
      if (clash) {
        setCollision(clash);
        setCollisionMode("recover");
        return;
      }
      toast.error("Could not issue a login", { description: refusal(err, "") });
    } finally {
      setBusy(null);
    }
  }, [detail.sellerId, onChanged]);

  const login = loginStateLabel(detail.loginState);
  const approvedBy = detail.approvedBy?.trim() ?? "";
  const accountPin = pinUrl(detail.latitude, detail.longitude);
  const history = rejectionEntries(detail.rejectionHistory);

  return (
    <div className="space-y-4">
      <SellerCredentialPanel credential={credential} detail={detail} />

      <SectionCard
        title="1 · Business account & shop details"
        description="Step 1 of Sell with us: the owner, how to reach them, and the one shop the account registered. Every value below is what the merchant submitted."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <SellerSourceBadge source={detail.source} />
            {!isInquiry ? (
              <Button
                size="sm"
                variant="outline"
                aria-pressed={revealed}
                onClick={() => setRevealed((v) => !v)}
              >
                {revealed ? "Hide contact details" : "Show contact details"}
              </Button>
            ) : null}
          </div>
        }
      >
        {editingOwner ? (
          <div className="space-y-3">
            <Field label="Owner name">
              <Input
                value={ownerDraft.ownerName}
                onChange={(e) => setOwnerDraft((d) => ({ ...d, ownerName: e.target.value }))}
              />
            </Field>
            <Field label="Owner number">
              <Input
                className="num"
                inputMode="numeric"
                maxLength={10}
                value={ownerDraft.contactPhone}
                onChange={(e) =>
                  setOwnerDraft((d) => ({
                    ...d,
                    contactPhone: e.target.value.replace(/\D/g, "").slice(0, 10),
                  }))
                }
              />
            </Field>
            <Field label="Contact email">
              <Input
                type="email"
                className="num"
                autoComplete="off"
                value={ownerDraft.contactEmail}
                onChange={(e) => {
                  setServerEmailConflict(null);
                  setOwnerDraft((d) => ({ ...d, contactEmail: e.target.value }));
                }}
              />
            </Field>
            {emailConflict ? <SellerContactEmailWarning conflict={emailConflict} /> : null}
            <Field label="Business address">
              <Textarea
                rows={2}
                value={ownerDraft.businessAddress}
                onChange={(e) => setOwnerDraft((d) => ({ ...d, businessAddress: e.target.value }))}
              />
            </Field>
            <div className="flex justify-end gap-2">
              <Button
                size="sm"
                variant="ghost"
                disabled={busy === "owner"}
                onClick={() => setEditingOwner(false)}
              >
                Cancel
              </Button>
              <Button
                size="sm"
                disabled={
                  busy === "owner" || Boolean(emailConflict) || !EMAIL_RE.test(emailDraft)
                }
                onClick={() => void saveOwner()}
              >
                {busy === "owner" ? "Saving…" : "Save business details"}
              </Button>
            </div>
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                Account &amp; owner
              </p>
              {canWrite ? (
                <Button size="sm" variant="outline" onClick={() => setEditingOwner(true)}>
                  Edit
                </Button>
              ) : null}
            </div>
            <dl className="mt-3 grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-3">
              <Fact label="Owner name" value={detail.ownerName} />
              <Fact label="Owner number" value={detail.contactPhone} mono />
              <Fact
                label={revealed ? "Contact email" : "Contact email (hidden)"}
                value={revealed ? detail.contactEmail : maskEmail(detail.contactEmail)}
              />
              <Fact label="Registered via" wide>
                <span className="flex flex-wrap items-center gap-2">
                  <SellerSourceBadge source={detail.source} />
                  <span className="text-[13px] text-muted-foreground">
                    submitted {formatDate(detail.createdAt)}
                  </span>
                </span>
              </Fact>
              <Fact label="OTP verification" wide>
                <span className="flex flex-wrap items-center gap-2">
                  <Badge variant="outline" className="text-[11px]">
                    {detail.otpVerified == null
                      ? "Not recorded"
                      : detail.otpVerified
                        ? "Phone verified"
                        : "Phone not verified"}
                  </Badge>
                  {detail.otpVerifiedAt ? (
                    <span className="text-[12px] text-muted-foreground">
                      {formatDateTime(detail.otpVerifiedAt)}
                    </span>
                  ) : null}
                </span>
              </Fact>
              <Fact label="Portal login">
                <span className="flex flex-wrap items-center gap-2">
                  <span
                    className={cn(
                      "rounded-full border px-2 py-0.5 text-[11px] font-semibold",
                      TONE_CLASS[login.tone],
                    )}
                  >
                    {login.label}
                  </span>
                  {detail.loginBlockReason ? (
                    <span className="text-[12px] text-muted-foreground">
                      {detail.loginBlockReason}
                    </span>
                  ) : null}
                </span>
              </Fact>
              <Fact
                label="Customer app account"
                value={detail.userId || undefined}
                mono
              >
                {detail.userId ? undefined : (
                  <span className="text-muted-foreground">
                    Not linked — a landing-page submission, claimed when the merchant signs in with
                    {detail.contactPhone ? ` ${detail.contactPhone}` : " their phone"}
                  </span>
                )}
              </Fact>
              <Fact
                label="State · district"
                value={[detail.stateCode, detail.districtCode].filter(Boolean).join(" · ")}
                mono
              />
              <Fact label="Business address" value={detail.businessAddress} wide />
              <Fact label="Account shop pin" wide>
                {accountPin ? (
                  <a
                    href={accountPin}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="num inline-flex items-center gap-1 font-medium text-primary hover:underline"
                  >
                    {detail.latitude?.toFixed(5)}, {detail.longitude?.toFixed(5)}
                    <ExternalLink className="size-3.5" aria-hidden />
                  </a>
                ) : (
                  <span className="text-muted-foreground">Not pinned</span>
                )}
              </Fact>
              <Fact label="Approval" wide>
                {detail.approvedAt ? (
                  <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px]">
                    <span>{formatDate(detail.approvedAt)}</span>
                    <span className="text-muted-foreground">
                      {approvedBy ? `by ${approvedBy}` : "approving admin not recorded"}
                    </span>
                    <StatusPill status={detail.status} />
                  </span>
                ) : (
                  <span className="text-muted-foreground">
                    Not approved yet — the account is {detail.status.toLowerCase().replace(/_/g, " ")}
                  </span>
                )}
              </Fact>
              <Fact label="Terms of service" wide>
                <span className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px]">
                  <span>
                    Terms{" "}
                    {detail.termsAcceptedAt ? (
                      <span className="text-foreground">{formatDate(detail.termsAcceptedAt)}</span>
                    ) : (
                      <span className="text-muted-foreground">not recorded</span>
                    )}
                  </span>
                  <span>
                    Partner agreement{" "}
                    {detail.partnerAgreementAcceptedAt ? (
                      <span className="text-foreground">
                        {formatDate(detail.partnerAgreementAcceptedAt)}
                      </span>
                    ) : (
                      <span className="text-muted-foreground">not recorded</span>
                    )}
                  </span>
                  <span>
                    Content licence{" "}
                    {detail.ipLicenseGrantedAt ? (
                      <span className="text-foreground">{formatDate(detail.ipLicenseGrantedAt)}</span>
                    ) : (
                      <span className="text-muted-foreground">not recorded</span>
                    )}
                  </span>
                </span>
              </Fact>
            </dl>
          </>
        )}

        <div className="mt-4 space-y-3 border-t border-border pt-4">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
            Shop submitted in step 1
          </p>
          <DataShell
            loading={false}
            isEmpty={vendors.length === 0}
            empty={
              <EmptyState
                title={isInquiry ? "No shop on this enquiry" : "No shop on this account"}
                description={
                  isInquiry
                    ? "A web enquiry records its shop facts on the account itself; there is no shop row until the merchant files the full application."
                    : "A shop appears here as soon as the merchant submits one — the gateway writes it in the same transaction as the account."
                }
              />
            }
          >
            <div className="space-y-3">
              {vendors.map((vendor) => (
                <ShopBlock
                  key={vendor.storeId}
                  sellerId={detail.sellerId}
                  vendor={vendor}
                  busy={busy}
                  readOnly={readOnly}
                  canWrite={canWrite}
                  pendingRequests={pendingRequests}
                  onFee={(pct) => saveFee(vendor.storeId, pct)}
                  onPhotos={(urls, index) => previewPhotos(urls, index, vendor.name)}
                  onRequestPhotos={() => requestDoc("SHOP_PHOTO", vendor.storeId)}
                  onVerdict={(status) => setVerdict(vendor, status)}
                  onChanged={onChanged}
                />
              ))}
            </div>
          </DataShell>
        </div>
      </SectionCard>

      <SectionCard
        title="2 · Owner PAN, licences & payout account"
        description="Step 2 of Sell with us: the owner's PAN and GSTIN, the licence each shop trades under, the bank account payouts settle into, and the contract the account accepted."
        actions={
          canWrite ? (
            <Button
              size="sm"
              variant="outline"
              disabled={busy === "tax"}
              onClick={() => setEditingTax((v) => !v)}
            >
              {editingTax ? "Cancel" : "Edit PAN & GSTIN"}
            </Button>
          ) : undefined
        }
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
            Tax &amp; regulatory
          </p>
          {detail.complianceStatus ? (
            <span className="flex flex-wrap items-center gap-2">
              <StatusPill status={detail.complianceStatus} />
              {detail.complianceNote ? (
                <span className="text-[12px] text-muted-foreground">{detail.complianceNote}</span>
              ) : null}
            </span>
          ) : null}
        </div>

        {editingTax ? (
          <div className="mt-3 space-y-3">
            <Field label="Owner PAN">
              <Input
                className="num"
                maxLength={10}
                value={taxDraft.pan}
                onChange={(e) =>
                  setTaxDraft((d) => ({ ...d, pan: e.target.value.toUpperCase() }))
                }
              />
            </Field>
            <Field label="GSTIN">
              <Input
                className="num"
                maxLength={15}
                placeholder="e.g. 27AAPFU0939F1ZV (optional)"
                value={taxDraft.gstin}
                onChange={(e) =>
                  setTaxDraft((d) => ({ ...d, gstin: e.target.value.toUpperCase() }))
                }
              />
            </Field>
            <p className="text-[12px] text-muted-foreground">
              A GSTIN is optional for a small or unregistered shop. A change to PAN or GSTIN
              re-runs the gateway&apos;s compliance check and can send the account back to review.
            </p>
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="ghost" onClick={() => setEditingTax(false)}>
                Cancel
              </Button>
              <Button size="sm" disabled={busy === "tax"} onClick={() => void saveTax()}>
                {busy === "tax" ? "Saving…" : "Save PAN & GSTIN"}
              </Button>
            </div>
          </div>
        ) : (
          <dl className="mt-3 grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-3">
            <Fact label="Owner PAN" value={maskPan(detail.pan, revealed)} mono />
            <Fact label="GSTIN" mono>
              {detail.gstin ? (
                detail.gstin
              ) : (
                <span className="text-muted-foreground">Not provided (optional)</span>
              )}
            </Fact>
            <Fact label="Compliance check">
              {detail.complianceStatus ? (
                <StatusPill status={detail.complianceStatus} />
              ) : (
                <span className="text-muted-foreground">Not run yet</span>
              )}
            </Fact>
          </dl>
        )}

        <div className="mt-4 space-y-3 border-t border-border pt-4">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
            Shop licences
          </p>
          {vendors.length === 0 ? (
            <p className="text-[13px] text-muted-foreground">
              An enquiry has no shop licence yet — the merchant attaches one with the shop in the app.
            </p>
          ) : (
            <div className="space-y-2">
              {vendors.map((vendor) => (
                <LicenceRow
                  key={vendor.storeId}
                  vendor={vendor}
                  busy={busy}
                  canWrite={canWrite}
                  requested={pendingRequests.has(
                    `${shopLicence(vendor).docType}\u0000${vendor.storeId}`,
                  )}
                  kycDocs={docs}
                  onOpen={() => {
                    const licence = shopLicence(vendor);
                    void openDocument(
                      licence.assetId,
                      `${licence.label} — ${vendor.name}`,
                      `${vendor.name} licence`,
                    );
                  }}
                  onRequest={() => requestDoc(shopLicence(vendor).docType, vendor.storeId)}
                  onVerify={(doc) => void verifyDoc(doc)}
                  onSave={(number, fileKey, assetId) =>
                    saveLicence(vendor, number, fileKey, assetId)
                  }
                />
              ))}
            </div>
          )}
        </div>

        <div className="mt-4 border-t border-border pt-4">
          <PayoutAccount
            bank={detail.bankAccount}
            busy={busy}
            canWrite={canWrite}
            editing={editingBank}
            draft={bankDraft}
            onEdit={() => setEditingBank((v) => !v)}
            onChange={(patch) => setBankDraft((d) => ({ ...d, ...patch }))}
            onSave={() => void saveBank()}
          />
        </div>

        <div className="mt-4 border-t border-border pt-4">
          <SellerDocumentsOnFile
            seller={detail}
            docs={docs}
            isInquiry={isInquiry}
            revealed={revealed}
            busy={busy === "doc"}
            pendingDocRequests={pendingDocTypes}
            missingDocTypes={missingDocTypes}
            onVerify={(doc) => void verifyDoc(doc)}
            onOpen={(doc) => {
              const assetId = doc.assetId ?? "";
              void openDocument(
                assetId,
                doc.docType.replace(/_/g, " "),
                `${doc.docType.replace(/_/g, " ")} file`,
              );
            }}
            onRequest={(docType) => requestDoc(docType)}
          />
        </div>

        <div className="mt-4 space-y-3 border-t border-border pt-4">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
            Commercial contract
          </p>
          <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-3">
            <Fact label="Contract tier" value={detail.contractTier} />
            <Fact label="Rate card version" value={detail.rateCardVersion} mono />
            <Fact
              label="Platform commission"
              value={
                typeof detail.commissionPct === "number" && detail.commissionPct > 0
                  ? formatPercent(detail.commissionPct)
                  : undefined
              }
            />
            <Fact label="Settlement terms" value={detail.settlementTerms} wide />
          </dl>
          <p className="text-[12px] text-muted-foreground">
            The rate card is server-owned: the commission and settlement terms are resolved from the
            tier the merchant accepted, never entered by an admin.
          </p>
        </div>

        {detail.status === "ACTIVE" && login.tone !== "success" ? (
          <div className="mt-4 rounded-lg border border-warning/40 bg-warning/10 p-3">
            <p className="text-[13px] font-semibold text-foreground">This seller has no login</p>
            <p className="mt-1 text-[12px] text-muted-foreground">
              {detail.loginBlockReason ||
                "The approval could not mint a portal login, so nobody can sign in as this seller yet."}
            </p>
            {canWrite ? (
              <Button
                size="sm"
                className="mt-2"
                disabled={busy === "login"}
                onClick={() => void issueLogin()}
              >
                {busy === "login" ? "Issuing…" : "Issue login"}
              </Button>
            ) : null}
          </div>
        ) : null}
      </SectionCard>

      {detail.status !== "ACTIVE" ? (
        <SectionCard
          title="Decision"
          description="Approval activates the account and publishes every shop on it; a rejection records the reason for the merchant. Both are audited, and the decision is refused if the contact email already owns another portal login."
          actions={<StatusPill status={detail.status} />}
        >
          {detail.rejectionReason ? (
            <div className="rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-destructive">
                Last rejection
              </p>
              <p className="mt-1 text-[13px]">{detail.rejectionReason}</p>
            </div>
          ) : null}

          {history.length > 0 ? (
            <div className="mt-3">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                Rejection trail
              </p>
              <ul className="mt-1 space-y-1">
                {history.map((entry, index) => (
                  <li
                    key={`${entry.createdAt}-${index}`}
                    className="flex flex-wrap items-baseline gap-x-2 text-[12px]"
                  >
                    <span className="num text-muted-foreground">
                      {entry.createdAt ? formatDateTime(entry.createdAt) : "date not recorded"}
                    </span>
                    <span className="text-foreground">{entry.reason || "no reason recorded"}</span>
                    {entry.adminId ? (
                      <span className="num text-muted-foreground">{entry.adminId}</span>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {detail.deletionRequestedAt ? (
            <p className="mt-3 text-[12px] text-destructive">
              Removal requested {formatDateTime(detail.deletionRequestedAt)}
              {detail.deletionRequestedBy ? ` by ${detail.deletionRequestedBy}` : ""}. Approving a
              seller mid-purge would publish shops that are about to be erased.
            </p>
          ) : null}

          {isInquiry ? (
            <p className="mt-3 rounded-lg border border-border bg-muted/40 px-3 py-2 text-[12px] text-muted-foreground">
              A web enquiry has no KYC to verify, so the gateway refuses activation. The merchant
              finishes onboarding in the app, which turns this row into a full application.
            </p>
          ) : null}

          {detail.complianceStatus === "FAILED" ? (
            <p className="mt-3 rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-[12px] text-destructive">
              Activation is blocked by a compliance check: {detail.complianceNote || "checks failed"}.
              Correct the flagged PAN, GSTIN, IFSC or licence above — the check re-runs on save.
            </p>
          ) : null}

          {readOnly ? (
            <p className="mt-3 text-[12px] text-muted-foreground">
              This account is being closed, so neither action is available from here.
            </p>
          ) : (
            <>
              <div className="mt-3">
                <Label htmlFor="decision-reason" className="text-[12px] text-muted-foreground">
                  Reason (rejection or suspension note, at least 4 characters)
                </Label>
                <Textarea
                  id="decision-reason"
                  className="mt-1"
                  rows={2}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="What the merchant has to fix, in their own words"
                />
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  // The whole Decision card is rendered only when the account is not ACTIVE
                  // (`detail.status !== "ACTIVE"` above), so an ACTIVE row can never reach this
                  // button and the guard is the enquiry alone.
                  disabled={busy === "decision" || isInquiry}
                  onClick={() => void approve()}
                >
                  {busy === "decision" ? "Activating…" : "Approve & activate"}
                </Button>
                <Button
                  size="sm"
                  variant="destructive"
                  disabled={busy === "decision" || reason.trim().length < 4}
                  onClick={() => void reject()}
                >
                  Reject application
                </Button>
                <span className="text-[12px] text-muted-foreground">
                  Approval publishes every shop on this account; the merchant can correct and resubmit
                  a rejection.
                </span>
              </div>
            </>
          )}
        </SectionCard>
      ) : null}

      <ImagePreviewDialog
        open={preview !== null}
        onOpenChange={(open) => {
          if (!open) setPreview(null);
        }}
        items={preview?.items ?? []}
        index={preview?.index ?? 0}
        loading={previewLoading}
        title={preview?.title ?? "Preview"}
      />

      <SellerLoginCollisionDialog
        seller={detail}
        collision={collision}
        mode={collisionMode}
        open={collision !== null}
        onOpenChange={(open) => {
          if (!open) setCollision(null);
        }}
        onResolved={() => {
          void onChanged();
        }}
        onMerged={onMerged}
        onCredential={(minted) => setCredential(minted)}
      />
    </div>
  );
}

/** The one-time login minted by an approval or a recovery, shown until the admin dismisses it. */
function SellerCredentialPanel({
  credential,
  detail,
}: {
  credential: SellerLoginCredential | null;
  detail: SellerDetail;
}) {
  const [dismissed, setDismissed] = useState(false);
  useEffect(() => setDismissed(false), [credential]);
  if (!credential || dismissed) return null;
  return (
    <SectionCard
      title="Seller login"
      description="Minted by the approval. The password is shown once and is never stored in the clear — share it with the merchant now."
      actions={
        <Button size="sm" variant="outline" onClick={() => setDismissed(true)}>
          Dismiss
        </Button>
      }
    >
      <SellerCredentialCard
        credential={credential}
        shopName={detail.shopName || detail.ownerName}
        phone={detail.contactPhone}
      />
    </SectionCard>
  );
}

/** One shop of step 1: identity, the taxonomy binding, the licence, the gallery and its fee. */
function ShopBlock({
  sellerId,
  vendor,
  busy,
  readOnly,
  canWrite,
  pendingRequests,
  onFee,
  onPhotos,
  onRequestPhotos,
  onVerdict,
  onChanged,
}: {
  sellerId: string;
  vendor: SellerVendorRecord;
  busy: Busy;
  readOnly: boolean;
  /** Not read-only and not an enquiry: the shop's verdict, its Edit dialog and its fee are live. */
  canWrite: boolean;
  pendingRequests: Set<string>;
  onFee: (pct: number) => Promise<void>;
  onPhotos: (urls: string[], index: number) => void;
  onRequestPhotos: () => Promise<void>;
  onVerdict: (status: SellerStatus) => Promise<void>;
  onChanged: () => void | Promise<void>;
}) {
  const [fee, setFee] = useState(String(vendor.platformFeePct));
  useEffect(() => setFee(String(vendor.platformFeePct)), [vendor.platformFeePct]);
  const [editing, setEditing] = useState(false);

  const floor = vendor.app === "FOOD" ? 5 : 1;
  const photos = vendor.photoUrls ?? [];
  const pin = pinUrl(vendor.latitude, vendor.longitude);
  const leaves = shopLeaves(vendor);
  const licence = shopLicence(vendor);
  const photosRequested = pendingRequests.has(`SHOP_PHOTO\u0000${vendor.storeId}`);
  const feeBusy = busy === `fee:${vendor.storeId}`;
  const verdictBusy = busy === `verdict:${vendor.storeId}`;
  const verdict = vendor.approvalStatus ?? "PENDING_REVIEW";
  const liveOk = shopCanGoLive(vendor);

  return (
    <div className="rounded-xl border border-border p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h3 className="text-[14px] font-semibold text-foreground">{vendor.name}</h3>
            <SectorPill sector={vendor.app} />
            <StatusPill status={verdict} />
            <span className="inline-flex items-center gap-1.5 text-[12px] text-muted-foreground">
              <span
                aria-hidden
                className={cn(
                  "size-1.5 rounded-full",
                  vendor.isLive ? "bg-success" : "bg-muted-foreground",
                )}
              />
              {vendor.isLive ? "Live" : "Not live"}
            </span>
            {vendor.app === "FOOD" && dietLabel(vendor.dietaryMode) ? (
              <span className="text-[12px] text-muted-foreground">
                {dietLabel(vendor.dietaryMode)}
              </span>
            ) : null}
          </div>
          <p className="num mt-0.5 text-[12px] text-muted-foreground">{vendor.storeId}</p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {verdict === "PENDING_REVIEW" ? (
            <Button
              size="sm"
              disabled={!canWrite || verdictBusy || !liveOk}
              title={
                liveOk
                  ? undefined
                  : "This Food shop has no valid 14-digit FSSAI licence, so it cannot be approved live."
              }
              onClick={() => void onVerdict("ACTIVE")}
            >
              {verdictBusy ? "Approving…" : "Approve"}
            </Button>
          ) : verdict === "REJECTED" ? (
            <Button
              size="sm"
              variant="outline"
              disabled={!canWrite || verdictBusy}
              onClick={() => void onVerdict("PENDING_REVIEW")}
            >
              {verdictBusy ? "Reopening…" : "Reopen"}
            </Button>
          ) : null}
          {canWrite ? (
            <Button size="sm" variant="outline" onClick={() => setEditing(true)}>
              Edit
            </Button>
          ) : null}
          <span className="text-[12px] text-muted-foreground">Platform fee</span>
          <Input
            className="num h-9 w-20"
            value={fee}
            inputMode="numeric"
            aria-label={`Platform fee percent for ${vendor.name}`}
            disabled={readOnly || feeBusy}
            onChange={(e) => setFee(e.target.value.replace(/\D/g, "").slice(0, 3))}
          />
          <Button
            size="sm"
            disabled={readOnly || feeBusy}
            onClick={() => {
              const pct = Number(fee);
              if (!Number.isInteger(pct) || pct < floor || pct > 100) {
                toast.error(`Allowed: ${floor}–100% for ${vendor.app}`);
                return;
              }
              void onFee(pct);
            }}
          >
            {feeBusy ? "Saving…" : "Save fee"}
          </Button>
        </div>
      </div>

      <dl className="mt-3 grid gap-x-6 gap-y-3 border-t border-border pt-3 sm:grid-cols-2 lg:grid-cols-3">
        <Fact label="Primary category">
          {vendor.sellerCategoryName ? (
            vendor.sellerCategoryName
          ) : (
            <span className="text-muted-foreground">Not bound</span>
          )}
        </Fact>
        <Fact label="Sub-categories" wide>
          {leaves.length > 0 ? (
            <span className="flex flex-wrap gap-1">
              {leaves.map((leaf) => (
                <span
                  key={leaf}
                  className="rounded-full border border-border bg-muted px-2 py-0.5 text-[11px] font-medium text-foreground"
                >
                  {leaf}
                </span>
              ))}
            </span>
          ) : (
            <span className="text-muted-foreground">Not bound</span>
          )}
        </Fact>
        <Fact label="Shop phone" value={vendor.phone} mono />
        <Fact label="Operating hours">
          {vendor.openTime && vendor.closeTime ? (
            <span className="num">
              {vendor.openTime} – {vendor.closeTime}
            </span>
          ) : (
            <span className="text-muted-foreground">{vendor.hours || "Not recorded"}</span>
          )}
        </Fact>
        <Fact label="Shop address" wide value={vendor.address} />
        <Fact label="Shop pin" wide>
          {pin ? (
            <a
              href={pin}
              target="_blank"
              rel="noopener noreferrer"
              className="num inline-flex items-center gap-1 font-medium text-primary hover:underline"
            >
              {vendor.latitude?.toFixed(5)}, {vendor.longitude?.toFixed(5)}
              <ExternalLink className="size-3.5" aria-hidden />
            </a>
          ) : (
            <span className="text-muted-foreground">Not pinned</span>
          )}
        </Fact>
        <Fact label={licence.label} wide>
          <span className="flex flex-wrap items-center gap-2">
            <span className={cn("num", licence.number ? "" : "text-destructive")}>
              {licence.number ||
                (vendor.app === "FOOD" ? "Missing — required" : "Not provided")}
            </span>
            {licence.assetId ? (
              <span className="text-[12px] text-muted-foreground">certificate on file</span>
            ) : (
              <span className="text-[12px] text-destructive">no certificate uploaded</span>
            )}
          </span>
        </Fact>
      </dl>

      <div className="mt-3 border-t border-border pt-3">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
            Shop photos · tap to preview
          </p>
          {!readOnly ? (
            <Button
              size="sm"
              variant="ghost"
              disabled={photosRequested}
              onClick={() => void onRequestPhotos()}
            >
              <ImageIcon className="size-3.5" aria-hidden />
              {photosRequested ? "Photos requested" : "Request new photos"}
            </Button>
          ) : null}
        </div>
        {photos.length > 0 ? (
          <div className="flex flex-wrap items-start gap-2">
            {photos.map((url, index) => (
              <button
                key={url}
                type="button"
                title={`Preview shop photo ${index + 1}`}
                onClick={() => onPhotos(photos, index)}
                className="block cursor-zoom-in overflow-hidden rounded-lg border border-border bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              >
                <img
                  src={url}
                  alt={`${vendor.name} shop photo ${index + 1}`}
                  loading="lazy"
                  className="h-32 w-auto max-w-[14rem] object-contain"
                />
              </button>
            ))}
          </div>
        ) : (
          <p className="text-[13px] text-muted-foreground">
            No shop photo is stored on this shop — the gateway requires at least one, so a photo is
            missing from the review.
          </p>
        )}
      </div>

      {editing ? (
        <ShopEditDialog
          sellerId={sellerId}
          vendor={vendor}
          onClose={() => setEditing(false)}
          onSaved={onChanged}
        />
      ) : null}
    </div>
  );
}

/** One shop's licence: its number, its certificate, and the ask when the file is unusable. */
function LicenceRow({
  vendor,
  busy,
  canWrite,
  requested,
  kycDocs,
  onOpen,
  onRequest,
  onVerify,
  onSave,
}: {
  vendor: SellerVendorRecord;
  busy: Busy;
  canWrite: boolean;
  requested: boolean;
  kycDocs: KycDocument[];
  onOpen: () => void;
  onRequest: () => Promise<void>;
  onVerify: (doc: KycDocument) => void;
  onSave: (number: string, fileKey: string, assetId: string) => Promise<void>;
}) {
  const licence = shopLicence(vendor);
  const drug = licence.docType === "DRUG_LICENSE";
  // Each brand's licence lives in its own pair on the shop row: a MART shop's registration
  // certificate shares the FOOD pair (0068), a PHARMA drug licence has its own (0069).
  const storedKey = (drug ? vendor.drugLicenseCertKey : vendor.fssaiCertKey) ?? "";
  const storedAsset = (drug ? vendor.drugLicenseCertAssetId : vendor.fssaiCertAssetId) ?? "";

  const [editing, setEditing] = useState(false);
  const [number, setNumber] = useState(licence.number);
  // The gateway stores the licence number and its certificate as one pair: a corrected number needs
  // a certificate key + asset id in the same write (0207), so a replacement is uploaded here and
  // sent with the number rather than typed over a licence that would lose its file.
  const [cert, setCert] = useState({ key: storedKey, assetId: storedAsset });
  const [uploading, setUploading] = useState(false);
  useEffect(() => {
    setNumber(licence.number);
    setCert({ key: storedKey, assetId: storedAsset });
    setEditing(false);
  }, [vendor.storeId, licence.number, storedKey, storedAsset]);

  // A FOOD shop's FSSAI number is 14 digits; a Mart shop's registration certificate and a drug
  // licence carry the state's own shape, so only an empty number is refused for those.
  const numberOk =
    number.trim().length > 0 && (licence.docType !== "FSSAI" || FSSAI_RE.test(number.trim()));
  const certOnFile = Boolean(cert.key && cert.assetId);
  const canSave = numberOk && certOnFile;

  const uploadCert = async (file: File) => {
    setUploading(true);
    try {
      const uploaded = await uploadPrivateDocument(file);
      setCert({ key: uploaded.key, assetId: uploaded.assetId });
      setEditing(true);
      toast.success("Certificate uploaded — Save the licence to apply it");
    } catch (err) {
      toast.error("Could not upload the certificate", { description: refusal(err, "") });
    } finally {
      setUploading(false);
    }
  };

  // A direct re-upload from the row: the certificate is applied at once with the number already on
  // file, so an unreadable file is replaced without retyping a licence number nothing is wrong with.
  // A shop that has no number yet opens the editor instead, where the number is typed with it.
  const uploadAndSave = async (file: File) => {
    const value = licence.number.trim();
    if (value === "") {
      await uploadCert(file);
      return;
    }
    setUploading(true);
    try {
      const uploaded = await uploadPrivateDocument(file);
      setCert({ key: uploaded.key, assetId: uploaded.assetId });
      await onSave(value, uploaded.key, uploaded.assetId);
    } catch (err) {
      toast.error("Could not upload the certificate", { description: refusal(err, "") });
    } finally {
      setUploading(false);
    }
  };

  // A shop's licence is corrected here for every brand: FOOD's FSSAI, a MART shop's registration
  // certificate (which the gateway keeps in the FSSAI pair) and a PHARMA drug licence all write
  // through the same per-shop review endpoint, so no brand needs the merchant's own console.
  const editable = canWrite;
  const kycDoc = kycDocs.find((doc) => doc.docType === licence.docType);
  const busyRow = busy === `licence:${vendor.storeId}`;

  return (
    <div className="rounded-lg border border-border px-3 py-2">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-[13px] font-medium text-foreground">
            {vendor.name} · {licence.label}
          </p>
          <p className="num text-[12px] text-muted-foreground">
            {licence.number || "number not stored"}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {licence.assetId ? (
            <Button size="sm" variant="outline" onClick={onOpen}>
              Preview
            </Button>
          ) : (
            <span className="text-[12px] text-destructive">No certificate uploaded</span>
          )}
          {kycDoc ? (
            <Button
              size="sm"
              variant="outline"
              disabled={kycDoc.verified || busy === "doc"}
              onClick={() => onVerify(kycDoc)}
            >
              {kycDoc.verified ? "Verified" : "Verify"}
            </Button>
          ) : null}
          {canWrite ? (
            <Button
              size="sm"
              variant="ghost"
              disabled={busy === "doc" || requested}
              onClick={() => void onRequest()}
            >
              <RefreshCw className="size-3.5" aria-hidden />
              {requested ? "Re-upload requested" : "Request re-upload"}
            </Button>
          ) : null}
          {editable ? (
            <>
              <Button asChild size="sm" variant="outline">
                <label>
                  {uploading ? "Uploading…" : "Upload certificate"}
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    className="hidden"
                    disabled={uploading || busyRow}
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) void uploadAndSave(file);
                      e.target.value = "";
                    }}
                  />
                </label>
              </Button>
              <Button size="sm" variant="outline" onClick={() => setEditing((v) => !v)}>
                {editing ? "Cancel" : "Edit licence"}
              </Button>
            </>
          ) : null}
        </div>
      </div>

      {editing && editable ? (
        <div className="mt-2 space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <Input
              className="num h-9 w-44"
              inputMode={licence.docType === "FSSAI" ? "numeric" : "text"}
              maxLength={licence.docType === "FSSAI" ? 14 : 40}
              placeholder={`${licence.label} number`}
              aria-label={`${licence.label} number for ${vendor.name}`}
              value={number}
              onChange={(e) =>
                setNumber(
                  licence.docType === "FSSAI"
                    ? e.target.value.replace(/\D/g, "").slice(0, 14)
                    : e.target.value.toUpperCase(),
                )
              }
            />
            <label className="cursor-pointer text-[12px] font-medium text-primary hover:underline">
              {cert.key ? "Replace certificate" : "Upload certificate"}
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp"
                className="hidden"
                disabled={uploading}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void uploadCert(file);
                  e.target.value = "";
                }}
              />
            </label>
            <Button
              size="sm"
              disabled={!canSave || busyRow || uploading}
              onClick={() =>
                void onSave(number, cert.key, cert.assetId).then(() => setEditing(false))
              }
            >
              {busyRow ? "Saving…" : uploading ? "Uploading…" : "Save licence"}
            </Button>
          </div>
          <p className="text-[12px] text-muted-foreground">
            The gateway saves the number and its certificate as one pair, so a corrected number needs
            the certificate it belongs to. A FOOD shop cannot be live without a 14-digit FSSAI number;
            a Mart registration certificate and a drug licence carry the state&apos;s own shape.
          </p>
        </div>
      ) : null}
    </div>
  );
}

/** The bank account payouts settle into, with its own inline edit. */
function PayoutAccount({
  bank,
  busy,
  canWrite,
  editing,
  draft,
  onEdit,
  onChange,
  onSave,
}: {
  bank: BankAccount | undefined;
  busy: Busy;
  canWrite: boolean;
  editing: boolean;
  draft: BankDraft;
  onEdit: () => void;
  onChange: (patch: Partial<BankDraft>) => void;
  onSave: () => void;
}) {
  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
          Payout account
        </p>
        {canWrite && bank ? (
          <Button size="sm" variant="outline" disabled={busy === "bank"} onClick={onEdit}>
            {editing ? "Cancel" : "Edit"}
          </Button>
        ) : null}
      </div>

      {!bank ? (
        <p className="mt-2 text-[13px] text-muted-foreground">
          No payout account on record. The merchant adds it in the app, and activation is refused
          until one exists — a shop with nowhere to settle cannot be paid.
        </p>
      ) : editing ? (
        <div className="mt-3 space-y-3">
          <Field label="Beneficiary name">
            <Input
              value={draft.beneficiaryName}
              onChange={(e) => onChange({ beneficiaryName: e.target.value })}
            />
          </Field>
          <Field label="Bank name">
            <Input value={draft.bankName} onChange={(e) => onChange({ bankName: e.target.value })} />
          </Field>
          <Field label="Account number">
            <Input
              className="num"
              inputMode="numeric"
              placeholder={bank.accountNumberMasked}
              value={draft.accountNumber}
              onChange={(e) =>
                onChange({ accountNumber: e.target.value.replace(/\D/g, "").slice(0, 20) })
              }
            />
          </Field>
          <Field label="IFSC">
            <Input
              className="num"
              maxLength={11}
              placeholder="e.g. HDFC0001234"
              value={draft.ifsc}
              onChange={(e) => onChange({ ifsc: e.target.value.toUpperCase() })}
            />
          </Field>
          <Field label="UPI ID (optional)">
            <Input
              className="num"
              placeholder="name@bank"
              value={draft.upiId}
              onChange={(e) => onChange({ upiId: e.target.value })}
            />
          </Field>
          <p className="text-[12px] text-muted-foreground">
            Only the masked tail is stored ({bank.accountNumberMasked}); leave the account number
            empty to keep it, or type a new one to replace it.
          </p>
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="ghost" disabled={busy === "bank"} onClick={onEdit}>
              Cancel
            </Button>
            <Button size="sm" disabled={busy === "bank"} onClick={onSave}>
              {busy === "bank" ? "Saving…" : "Save payout account"}
            </Button>
          </div>
        </div>
      ) : (
        <dl className="mt-3 grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-3">
          <Fact label="Beneficiary name" value={bank.beneficiaryName} />
          <Fact label="Bank name" value={bank.bankName} />
          <Fact label="Account number" value={bank.accountNumberMasked} mono />
          <Fact label="IFSC" value={bank.ifsc} mono />
          <Fact label="UPI ID" value={bank.upiId} mono />
        </dl>
      )}
    </div>
  );
}

/** A labelled fact inside the two steps: the label above its value, as the app's sheets render it. */
function Fact({
  label,
  value,
  mono = false,
  wide = false,
  children,
}: {
  label: string;
  value?: string | undefined;
  mono?: boolean | undefined;
  wide?: boolean | undefined;
  children?: React.ReactNode;
}) {
  const text = value?.trim();
  return (
    <div className={cn("min-w-0", wide && "sm:col-span-2")}>
      <dt className="text-[12px] text-muted-foreground">{label}</dt>
      <dd
        className={cn(
          "mt-0.5 text-[14px] leading-5 text-foreground",
          mono && "num",
          !text && !children && "text-muted-foreground",
        )}
      >
        {text ? text : (children ?? "Not provided")}
      </dd>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <p className="mb-1 text-[12px] text-muted-foreground">{label}</p>
      {children}
    </div>
  );
}
