"use client";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Eye, EyeOff } from "lucide-react";
import { PageHeader } from "@/components/patterns/PageHeader";
import { SectionCard } from "@/components/patterns/SectionCard";
import { KpiStrip } from "@/components/patterns/KpiCard";
import { StatusPill } from "@/components/patterns/Pills";
import { ComponentHelp } from "@/components/patterns/ComponentHelp";
import { SellerCredentialCard } from "@/components/patterns/SellerCredentialCard";
import { maskPan } from "@/components/patterns/SellerIdentityCard";
import { SellerDocumentsOnFile } from "@/components/patterns/SellerDocumentsOnFile";
import { SellerShopList } from "@/components/patterns/SellerShopList";
import { ImagePreviewDialog, type PreviewItem } from "@/components/patterns/ImagePreviewDialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { formatDate, formatINR, formatNumber } from "@/lib/format";
import { sumGmv, sumOrders } from "@/lib/analytics/derive";
import { licenceDocType, licenceLabel } from "@/lib/sellerLicence";
import {
  fetchPrivateDocumentUrl,
  fetchSellerDetail,
  rejectSellerApplication,
  requestSellerDocument,
  setSellerStatus,
  updateSeller,
  upsertBankAccount,
  updateVendorPlatformFee,
  updateSellerStoreApplication,
  verifySellerDocument,
  verifySellerKyc,
} from "@/lib/api";
import { useAnalyticsSeries } from "@/lib/api/hooks";
import type {
  BankAccountInput,
  KycDocument,
  SellerDetail,
  SellerLoginCredential,
  SellerProfilePatch,
} from "@/data/types";

// A GSTIN is 15 chars: 2-digit state code + 10-char PAN + entity no. + 'Z' + check digit.
const GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]Z[0-9A-Z]$/;
const IFSC_RE = /^[A-Z]{4}0[A-Z0-9]{6}$/;
const GSTIN_ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const DOC_TYPES: KycDocument["docType"][] = [
  "GSTIN",
  "PAN",
  "BANK_PROOF",
  "SHOP_LICENSE",
  "PASSBOOK",
  "FSSAI",
  "DRUG_LICENSE",
];

/** Mirrors the gateway's GSTIN mod-36 checksum so the portal accepts exactly what the server does. */
function gstinChecksumValid(gstin: string): boolean {
  if (gstin.length !== 15) return false;
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const value = GSTIN_ALPHABET.indexOf(gstin.charAt(i));
    if (value < 0) return false;
    const product = value * (i % 2 === 1 ? 2 : 1);
    sum += Math.floor(product / 36) + (product % 36);
  }
  return gstin.charAt(14) === GSTIN_ALPHABET.charAt((36 - (sum % 36)) % 36);
}

/** GSTIN is optional (small/unregistered shops); only a non-empty value has to be well-formed. */
function gstinValid(gstin?: string): boolean {
  const value = (gstin ?? "").trim().toUpperCase();
  return value === "" || (GSTIN_RE.test(value) && gstinChecksumValid(value));
}

function SellerReview() {
  const { id } = useParams<{ id: string }>();
  const series = useAnalyticsSeries("seller", id, 30);
  const [detail, setDetail] = useState<SellerDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(true);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [credential, setCredential] = useState<SellerLoginCredential | null>(null);
  const [revealed, setRevealed] = useState(false);
  const [preview, setPreview] = useState<{ items: PreviewItem[]; index: number } | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);

  const loadDetail = useCallback(async () => {
    setDetailLoading(true);
    setDetailError(null);
    try {
      const next = await fetchSellerDetail(id);
      if (next) {
        setDetail(next);
      } else {
        setDetailError("No seller record came back for this seller.");
      }
    } catch (err) {
      setDetailError(
        err instanceof Error && err.message
          ? err.message
          : "The seller's application could not be loaded.",
      );
    } finally {
      setDetailLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void loadDetail();
  }, [loadDetail]);

  // 0207: this console renders the live application only. The seed fallback that stood here (a local
  // seller with `vendors: []`) is gone — it hid the shop row, and with it the FSSAI number the
  // admin has to check before the shop can be approved live.
  const seller = detail;

  if (!seller) {
    if (detailLoading) {
      return (
        <p className="text-[13px] text-muted-foreground">Loading the seller's application…</p>
      );
    }
    return (
      <div className="space-y-3">
        <p className="text-[13px] text-destructive">
          {detailError ?? "The seller's application could not be loaded."}
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <Button size="sm" variant="outline" onClick={() => void loadDetail()}>
            Retry
          </Button>
          <Link href="/admin/district/sellers" className="text-[13px] font-medium text-primary">
            Back to sellers
          </Link>
        </div>
      </div>
    );
  }

  const docs = seller.kycDocuments ?? [];
  const pendingDocRequests = new Set(
    (seller.documentRequests ?? []).filter((r) => r.status === "PENDING").map((r) => r.docType),
  );
  const missingDocTypes = DOC_TYPES.filter((t) => !docs.some((doc) => doc.docType === t));
  const isInquiry = seller.status === "INQUIRY";

  const verifyDoc = async (doc: KycDocument) => {
    setBusy(true);
    try {
      const next = await verifySellerDocument(seller.sellerId, doc.docType);
      if (next) setDetail(next);
      toast.success(`${doc.docType.replace(/_/g, " ")} verified`);
    } catch {
      toast.error("Could not verify this document");
    } finally {
      setBusy(false);
    }
  };

  const openDoc = async (doc: KycDocument) => {
    setPreviewLoading(true);
    setPreview({ items: [{ url: "", label: doc.docType.replace(/_/g, " ") }], index: 0 });
    try {
      const url = doc.assetId ? await fetchPrivateDocumentUrl(doc.assetId) : doc.fileUrl;
      if (url) setPreview({ items: [{ url, label: doc.docType.replace(/_/g, " ") }], index: 0 });
      else {
        setPreview(null);
        toast.error("This document has no downloadable file");
      }
    } catch {
      setPreview(null);
      toast.error("Could not open this document");
    } finally {
      setPreviewLoading(false);
    }
  };

  const previewDoc = (doc: KycDocument) => {
    if (doc.fileUrl && !doc.assetId) {
      setPreview({ items: [{ url: doc.fileUrl, label: doc.docType.replace(/_/g, " ") }], index: 0 });
      return;
    }
    void openDoc(doc);
  };

  const requestDoc = async (docType: KycDocument["docType"], storeId?: string) => {
    setBusy(true);
    try {
      const next = await requestSellerDocument(seller.sellerId, docType, "", storeId);
      setDetail(next);
      toast.success(`Requested ${docType.replace(/_/g, " ")} re-upload from the seller`);
    } catch {
      toast.error("Could not send the document request");
    } finally {
      setBusy(false);
    }
  };

  const saveProfile = async (patch: SellerProfilePatch) => {
    setBusy(true);
    try {
      await updateSeller(seller.sellerId, patch);
      await loadDetail();
      toast.success("Registered details updated");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not save those details");
    } finally {
      setBusy(false);
    }
  };

  const saveBank = async (input: BankAccountInput) => {
    setBusy(true);
    try {
      await upsertBankAccount(seller.sellerId, input);
      await loadDetail();
      toast.success("Payout account updated");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not save the payout account");
      throw error;
    } finally {
      setBusy(false);
    }
  };

  const approve = async () => {
    setBusy(true);
    try {
      const next = await verifySellerKyc(seller.sellerId);
      if (next) {
        setDetail(next);
        if (next.credential) setCredential(next.credential);
      }
      toast.success("KYC verified — seller activated");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not activate the seller");
    } finally {
      setBusy(false);
    }
  };

  const suspend = async (why: string) => {
    setBusy(true);
    try {
      await setSellerStatus(seller.sellerId, "SUSPENDED", why);
      toast.success("Seller suspended");
      await loadDetail();
    } catch {
      toast.error("Could not suspend the seller");
    } finally {
      setBusy(false);
    }
  };

  const reject = async () => {
    if (reason.trim().length < 4) return;
    setBusy(true);
    try {
      await rejectSellerApplication(seller.sellerId, reason.trim());
      toast.success("Application rejected");
      await loadDetail();
    } catch {
      toast.error("Could not reject this application");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <PageHeader
        title={seller.shopName || seller.ownerName}
        description={`${seller.ownerName} · ${seller.districtCode ?? seller.stateCode} · applied ${formatDate(seller.createdAt)}`}
        actions={
          <div className="flex items-center gap-2">
            <StatusPill status={seller.status} />
            <Button
              size="sm"
              variant="outline"
              onClick={() => setRevealed((v) => !v)}
              aria-pressed={revealed}
            >
              {revealed ? <EyeOff className="size-3.5" aria-hidden /> : <Eye className="size-3.5" aria-hidden />}
              {revealed ? "Hide sensitive details" : "Show hidden details"}
            </Button>
          </div>
        }
      />

      <KpiStrip
        items={[
          { label: "GMV (30d)", value: formatINR(sumGmv(series), { compact: true }) },
          { label: "Orders (30d)", value: formatNumber(sumOrders(series)) },
          { label: "Vendors", value: String(Math.min(seller.vendors?.length ?? 0, 1)) },
          {
            label: "KYC",
            value:
              docs.length === 0 ? "No docs" : docs.every((d) => d.verified) ? "Verified" : "In review",
          },
        ]}
      />

      {isInquiry ? (
        <SectionCard
          title="This is a web enquiry, not an application yet"
          description="The merchant has not submitted KYC. The legacy enquiry queue is retired; wait for the merchant to submit the application."
        >
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild size="sm" variant="outline">
              <Link href="/admin/district/sellers">Back to sellers</Link>
            </Button>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => void approve()}>
              Verify KYC &amp; activate
            </Button>
            <span className="text-[12px] text-muted-foreground">
              Activation is refused while no KYC exists — ask the merchant to finish onboarding first.
            </span>
          </div>
        </SectionCard>
      ) : null}

      <BusinessAccountForm
        seller={seller}
        revealed={revealed}
        busy={busy}
        onSave={saveProfile}
        isInquiry={isInquiry}
        onRequestDoc={requestDoc}
        onSaveFee={async (storeId, pct) => {
          setBusy(true);
          try {
            await updateVendorPlatformFee(seller.sellerId, storeId, pct);
            toast.success(`Platform fee set to ${pct}%`);
            await loadDetail();
          } catch {
            toast.error("Could not update the platform fee");
          } finally {
            setBusy(false);
          }
        }}
        // 0207: the FSSAI number and its certificate are corrected here like any other field; the
        // gateway pairs them and the card shows the refusal when a live shop cannot keep the number.
        onSaveLicence={async (storeId, licence) => {
          setBusy(true);
          try {
            await updateSellerStoreApplication(seller.sellerId, storeId, {
              fssaiNumber: licence.number,
              fssaiFileKey: licence.fileKey,
              fssaiAssetId: licence.assetId,
            });
            await loadDetail();
          } finally {
            setBusy(false);
          }
        }}
      />

      <OwnerPanLicenceForm
        seller={seller}
        revealed={revealed}
        busy={busy}
        onSave={saveProfile}
        documents={
          <SellerDocumentsOnFile
            seller={seller}
            docs={docs}
            isInquiry={isInquiry}
            revealed={revealed}
            busy={busy}
            pendingDocRequests={pendingDocRequests}
            missingDocTypes={missingDocTypes}
            onVerify={(doc) => void verifyDoc(doc)}
            onOpen={(doc) => previewDoc(doc)}
            onRequest={(docType) => void requestDoc(docType)}
          />
        }
        payout={<PayoutAccountForm seller={seller} revealed={revealed} busy={busy} onSave={saveBank} />}
      />

      {seller.rejectionReason ? (
        <SectionCard title="Last rejection" description="The seller can edit and resubmit.">
          <p className="text-[13px]">{seller.rejectionReason}</p>
        </SectionCard>
      ) : null}

      <SectionCard title="Decision" description="Approval creates the Razorpay Route linked account; every action is audited.">
        {seller.complianceStatus === "FAILED" ? (
          <p className="mb-3 rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-[12px] text-destructive">
            Activation is blocked by a compliance check: {seller.complianceNote || "checks failed"}. Correct
            the flagged bank or business detail above, then retry — the check re-runs automatically.
          </p>
        ) : null}
        <Textarea
          rows={3}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder="Reason for rejection or suspension"
        />
        <div className="mt-3 flex flex-wrap gap-2">
          <div className="flex items-center gap-1.5">
            <Button size="sm" disabled={busy || seller.status === "ACTIVE"} onClick={() => void approve()}>
              Verify KYC &amp; activate
            </Button>
            <ComponentHelp id="verify-kyc-button" label="About verifying KYC" />
          </div>
          <div className="flex items-center gap-1.5">
            <ConfirmButton
              label="Reject"
              variant="outline"
              disabled={busy || reason.trim().length < 4}
              description="The seller can re-apply with corrected documents."
              onConfirm={() => void reject()}
            />
            <ComponentHelp id="reject-button" label="About rejecting a seller" />
          </div>
          <ConfirmButton
            label="Suspend"
            variant="destructive"
            disabled={busy || reason.trim().length < 4}
            description="Listings go offline in the consumer app immediately."
            onConfirm={() => void suspend(reason.trim())}
          />
        </div>
      </SectionCard>

      {credential ? (
        <SectionCard
          title="Seller login"
          description="Provisioned automatically on approval. The password is stored encrypted and can be viewed from Portal credentials."
        >
          <SellerCredentialCard
            credential={credential}
            shopName={seller.shopName}
            phone={seller.contactPhone}
          />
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
        title="Seller documents"
      />
    </div>
  );
}

/**
 * Step 1 of the merchant's "Sell with us" form, laid out as the app's business-account sheet:
 * the owner, how to reach them, and the one shop (name, category, photo, pin) the account owns.
 */
function BusinessAccountForm({
  seller,
  revealed,
  busy,
  onSave,
  onSaveFee,
  onSaveLicence,
  isInquiry,
  onRequestDoc,
}: {
  seller: SellerDetail;
  revealed: boolean;
  busy: boolean;
  onSave: (patch: SellerProfilePatch) => Promise<void>;
  onSaveFee: (storeId: string, pct: number) => Promise<void>;
  /** 0207: correct the shop's FSSAI number + certificate (an admin acts for the seller here). */
  onSaveLicence: (
    storeId: string,
    licence: { number: string; fileKey: string; assetId: string },
  ) => Promise<void>;
  isInquiry: boolean;
  onRequestDoc: (docType: KycDocument["docType"], storeId?: string) => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState({
    ownerName: seller.ownerName,
    contactPhone: seller.contactPhone,
    businessAddress: seller.businessAddress,
  });

  useEffect(() => {
    setDraft({
      ownerName: seller.ownerName,
      contactPhone: seller.contactPhone,
      businessAddress: seller.businessAddress,
    });
  }, [seller]);

  const save = async () => {
    try {
      await onSave({
        ownerName: draft.ownerName,
        contactPhone: draft.contactPhone,
        businessAddress: draft.businessAddress,
      });
      setEditing(false);
    } catch {
      // The parent already surfaced the error; keep the form open for correction.
    }
  };

  return (
    <SectionCard
      title="1 · Business account"
      description="What the merchant enters in the first form of Sell with us. Corrections here change the KYC-bearing owner record; an address change re-enters review."
      actions={
        <Button size="sm" variant="outline" disabled={busy} onClick={() => setEditing((v) => !v)}>
          {editing ? "Cancel" : "Edit"}
        </Button>
      }
    >
      {editing ? (
        <div className="space-y-3">
          <Field label="Owner name">
            <Input
              value={draft.ownerName}
              onChange={(e) => setDraft((d) => ({ ...d, ownerName: e.target.value }))}
            />
          </Field>
          <Field label="Owner number">
            <Input
              className="num"
              inputMode="numeric"
              value={draft.contactPhone}
              onChange={(e) =>
                setDraft((d) => ({ ...d, contactPhone: e.target.value.replace(/\D/g, "").slice(0, 10) }))
              }
            />
          </Field>
          <Field label="Shop address">
            <Textarea
              rows={2}
              value={draft.businessAddress}
              onChange={(e) => setDraft((d) => ({ ...d, businessAddress: e.target.value }))}
            />
          </Field>
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
              Cancel
            </Button>
            <Button size="sm" disabled={busy} onClick={() => void save()}>
              Save business account
            </Button>
          </div>
        </div>
      ) : (
        <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
          <Fact label="Owner name" value={seller.ownerName} />
          <Fact label="Owner number" value={seller.contactPhone} mono />
          <Fact
            label="Contact email"
            value={revealed ? seller.contactEmail : maskEmail(seller.contactEmail)}
          />
          <Fact label="Shop name" value={seller.shopName} />
          <Fact label="Shop address" value={seller.businessAddress} className="sm:col-span-2" />
          <Fact
            label="OTP verified"
            value={
              seller.otpVerified == null
                ? "Not recorded"
                : seller.otpVerified
                  ? seller.otpVerifiedAt
                    ? `Yes, ${formatDate(seller.otpVerifiedAt)}`
                    : "Yes"
                  : "No"
            }
          />
          <Fact
            label="Terms accepted"
            value={seller.termsAcceptedAt ? formatDate(seller.termsAcceptedAt) : undefined}
          />
        </dl>
      )}

      <div className="mt-4 space-y-3 border-t border-border pt-4">
        <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
          The one shop on this account
        </p>
        <SellerShopList
          vendors={seller.vendors ?? []}
          requests={seller.documentRequests ?? []}
          busy={busy}
          isInquiry={isInquiry}
          onRequestDoc={onRequestDoc}
          onSaveFee={onSaveFee}
          onSaveLicence={onSaveLicence}
        />
      </div>
    </SectionCard>
  );
}

/** Step 2 of the app form: the owner's PAN, licence, KYC files and the payout account, one stacked form. */
function OwnerPanLicenceForm({
  seller,
  revealed,
  busy,
  onSave,
  documents,
  payout,
}: {
  seller: SellerDetail;
  revealed: boolean;
  busy: boolean;
  onSave: (patch: SellerProfilePatch) => Promise<void>;
  documents: React.ReactNode;
  payout: React.ReactNode;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState({ pan: seller.pan, gstin: seller.gstin ?? "" });

  useEffect(() => {
    setDraft({ pan: seller.pan, gstin: seller.gstin ?? "" });
  }, [seller]);

  const vendor = seller.vendors?.[0];
  const licence = licenceLabel(licenceDocType(vendor?.app ?? "FOOD"));
  const licenceNumber =
    licenceDocType(vendor?.app ?? "FOOD") === "DRUG_LICENSE" ? vendor?.drugLicenseNumber : vendor?.fssaiNumber;
  const gstinOk = gstinValid(draft.gstin);

  const save = async () => {
    if (!gstinOk) {
      toast.error("Enter a valid 15-character GSTIN (e.g. 27AAPFU0939F1ZV), or leave it blank.");
      return;
    }
    try {
      await onSave({ pan: draft.pan.toUpperCase(), gstin: draft.gstin.toUpperCase() });
      setEditing(false);
    } catch {
      // The parent already surfaced the error; keep the form open for correction.
    }
  };

  return (
    <SectionCard
      title="2 · Owner PAN, licence & payout"
      description="The second form of Sell with us: the owner's PAN, the licence that fits the category, the documents uploaded with them, and the payout account."
      actions={
        <Button size="sm" variant="outline" disabled={busy} onClick={() => setEditing((v) => !v)}>
          {editing ? "Cancel" : "Edit"}
        </Button>
      }
    >
      {editing ? (
        <div className="space-y-3">
          <Field label="Owner PAN number">
            <Input
              className="num"
              maxLength={10}
              value={draft.pan}
              onChange={(e) => setDraft((d) => ({ ...d, pan: e.target.value.toUpperCase() }))}
            />
          </Field>
          <Field label="GSTIN">
            <Input
              className="num"
              maxLength={15}
              placeholder="e.g. 27AAPFU0939F1ZV (optional)"
              value={draft.gstin}
              onChange={(e) => setDraft((d) => ({ ...d, gstin: e.target.value.toUpperCase() }))}
            />
            {!gstinOk ? (
              <p className="mt-1 text-[11px] text-destructive">
                Not a valid GSTIN (15 characters, e.g. 27AAPFU0939F1ZV). Leave blank if unregistered.
              </p>
            ) : null}
          </Field>
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
              Cancel
            </Button>
            <Button size="sm" disabled={busy} onClick={() => void save()}>
              Save PAN &amp; licence
            </Button>
          </div>
        </div>
      ) : (
        <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
          <Fact label="Owner PAN number" value={maskPan(seller.pan, revealed)} mono />
          <Fact label="GSTIN" value={seller.gstin} mono />
          <Fact label={licence} value={licenceNumber} mono />
          <Fact label="Contract tier" value={seller.contractTier} />
        </dl>
      )}

      <div className="mt-4 border-t border-border pt-4">{documents}</div>
      <div className="mt-4 border-t border-border pt-4">{payout}</div>
    </SectionCard>
  );
}

/** The bank account the shop is paid into, shown inside the app's second form. */
function PayoutAccountForm({
  seller,
  revealed,
  busy,
  onSave,
}: {
  seller: SellerDetail;
  revealed: boolean;
  busy: boolean;
  onSave: (input: BankAccountInput) => Promise<void>;
}) {
  const bank = seller.bankAccount;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState({
    bankName: bank?.bankName ?? "",
    ifsc: bank?.ifsc ?? "",
    beneficiaryName: bank?.beneficiaryName ?? "",
  });

  useEffect(() => {
    setDraft({
      bankName: bank?.bankName ?? "",
      ifsc: bank?.ifsc ?? "",
      beneficiaryName: bank?.beneficiaryName ?? "",
    });
  }, [bank]);

  if (!bank) {
    return (
      <div>
        <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
          Payout account
        </p>
        <p className="mt-1 text-[13px] text-muted-foreground">
          No payout account on record. The merchant adds it in the app; verification is refused until one exists.
        </p>
      </div>
    );
  }

  const ifscOk = IFSC_RE.test(draft.ifsc.trim().toUpperCase());

  const save = async () => {
    if (!ifscOk) {
      toast.error("Enter a valid 11-character IFSC (e.g. HDFC0001234).");
      return;
    }
    try {
      await onSave({
        bankName: draft.bankName.trim(),
        accountNumber: bank.accountNumberMasked,
        ifsc: draft.ifsc.trim().toUpperCase(),
        beneficiaryName: draft.beneficiaryName.trim(),
      });
      setEditing(false);
    } catch {
      // The parent already surfaced the error; keep the form open for correction.
    }
  };

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
            Payout account
          </p>
          <p className="mt-0.5 text-[12px] text-muted-foreground">
            The bank account the shop's payouts settle into. A corrected IFSC clears a compliance block on save.
          </p>
        </div>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => setEditing((v) => !v)}>
          {editing ? "Cancel" : "Edit"}
        </Button>
      </div>
      {editing ? (
        <div className="space-y-3">
          <Field label="Beneficiary name">
            <Input
              value={draft.beneficiaryName}
              onChange={(e) => setDraft((d) => ({ ...d, beneficiaryName: e.target.value }))}
            />
          </Field>
          <Field label="Bank name">
            <Input
              value={draft.bankName}
              onChange={(e) => setDraft((d) => ({ ...d, bankName: e.target.value }))}
            />
          </Field>
          <Field label="IFSC">
            <Input
              className="num"
              maxLength={11}
              placeholder="e.g. HDFC0001234"
              value={draft.ifsc}
              onChange={(e) => setDraft((d) => ({ ...d, ifsc: e.target.value.toUpperCase() }))}
            />
            {!ifscOk ? (
              <p className="mt-1 text-[11px] text-destructive">
                Not a valid IFSC format (4 letters, 0, then 6 alphanumerics), e.g. HDFC0001234.
              </p>
            ) : null}
          </Field>
          <p className="text-[11px] text-muted-foreground">
            Account {bank.accountNumberMasked} stays masked; only the beneficiary, bank and IFSC are editable.
          </p>
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
              Cancel
            </Button>
            <Button size="sm" disabled={busy} onClick={() => void save()}>
              Save payout account
            </Button>
          </div>
        </div>
      ) : (
        <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
          <Fact label="Beneficiary name" value={bank.beneficiaryName} />
          <Fact label="Bank name" value={bank.bankName} />
          <Fact label="Account number" value={bank.accountNumberMasked} mono />
          <Fact label="IFSC" value={bank.ifsc} mono />
        </dl>
      )}
    </div>
  );
}

/** A labelled fact inside a form: the field label above its value, as the app's sheets render it. */
function Fact({
  label,
  value,
  mono = false,
  className,
}: {
  label: string;
  value?: string | undefined;
  mono?: boolean | undefined;
  className?: string | undefined;
}) {
  return (
    <div className={["min-w-0", className].filter(Boolean).join(" ")}>
      <dt className="text-[12px] text-muted-foreground">{label}</dt>
      <dd
        className={[
          "mt-0.5 text-[14px] leading-5",
          mono ? "num" : "",
          value ? "text-foreground" : "text-muted-foreground",
        ]
          .filter(Boolean)
          .join(" ")}
      >
        {value || "Not provided"}
      </dd>
    </div>
  );
}

/** The contact email is only needed in full once the admin has confirmed identity. */
function maskEmail(email?: string): string {
  if (!email) return "";
  const [name, domain] = email.split("@");
  if (!name || !domain) return email;
  return `${name.slice(0, 2)}${"•".repeat(Math.max(name.length - 2, 2))}@${domain}`;
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <p className="mb-1 text-[12px] text-muted-foreground">{label}</p>
      {children}
    </div>
  );
}

function ConfirmButton({
  label,
  description,
  onConfirm,
  variant,
  disabled,
}: {
  label: string;
  description: string;
  onConfirm: () => void;
  variant: "outline" | "destructive";
  disabled?: boolean;
}) {
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button size="sm" variant={variant} disabled={disabled}>
          {label}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{label} this seller?</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm}>{label}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export default SellerReview;
