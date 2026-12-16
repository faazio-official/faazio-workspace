"use client";
// "Set up your shop" (0232). What turns an approved account into a selling one — the missing KYC
// documents, the Firebase phone-OTP proof and the legal agreements — each read from the server's
// computed readiness (GET /sellers/me) instead of a local guess. Missing business details (GSTIN,
// PAN, bank, shop address, licences) are not asked here: they are edited in settings, and a reminder
// on the Notifications page lists what is still missing. Product and dish creation needs only a
// verified phone and signed agreements (readiness.creationReady).
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { BadgeCheck, Check, FileUp, ShieldCheck } from "lucide-react";
import { PageHeader, Card } from "@/components/sellers/kit";
import { AgreementViewerDialog } from "@/components/sellers/AgreementViewerDialog";
import { InputOTP, InputOTPGroup, InputOTPSlot } from "@/components/ui/input-otp";
import {
  fetchSellerMe,
  fulfillDocumentRequest,
  listMyDocumentRequests,
  listPublicLegal,
  signSellerAgreements,
  uploadSellerDocument,
  verifySellerPhone,
} from "@/lib/api";
import { uploadPrivateDocument } from "@/lib/media/kyc";
import { useSellerScope } from "@/lib/api/hooks";
import { confirmPhoneOtp, firebaseConfigured, sendPhoneOtp } from "@/lib/firebaseClient";
import { cn } from "@/lib/utils";
import type {
  KycDocument,
  LegalDocument,
  SellerDocumentRequest,
  SellerRecord,
} from "@/data/types";

const DOC_LABELS: Record<string, string> = {
  GSTIN: "GSTIN certificate",
  PAN: "PAN card",
  BANK_PROOF: "bank proof",
  PASSBOOK: "Passbook or cancelled cheque",
  FSSAI: "FSSAI certificate",
  DRUG_LICENSE: "Drug licence certificate",
  SHOP_PHOTO: "Shop-front photo",
  SHOP_LICENSE: "Shop registration certificate",
};

function needsReady(me: SellerRecord | null): boolean {
  return Boolean(me?.readiness);
}

export default function SellerSetupPage() {
  const router = useRouter();
  const { stores } = useSellerScope();
  const [me, setMe] = useState<SellerRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [docs, setDocs] = useState<LegalDocument[]>([]);
  const [requests, setRequests] = useState<SellerDocumentRequest[]>([]);
  const [busy, setBusy] = useState<string | null>(null);

  const [otp, setOtp] = useState("");
  const [sessionInfo, setSessionInfo] = useState<string | null>(null);
  const [phoneVerifiedLocal, setPhoneVerifiedLocal] = useState(false);

  const [agreed, setAgreed] = useState<Record<string, boolean>>({});
  const [openDoc, setOpenDoc] = useState<LegalDocument | null>(null);

  const reload = useCallback(async () => {
    const [row, open] = await Promise.all([fetchSellerMe(), listMyDocumentRequests()]);
    setMe(row);
    setRequests(open);
    return row;
  }, []);

  useEffect(() => {
    void (async () => {
      setLoading(true);
      const [row, legal, open] = await Promise.all([
        fetchSellerMe(),
        listPublicLegal("SELLER"),
        listMyDocumentRequests(),
      ]);
      setMe(row);
      setDocs(legal);
      setRequests(open);
      if (row) setPhoneVerifiedLocal(Boolean(row.otpVerified));
      setLoading(false);
    })();
  }, []);

  // Coming back to the tab re-reads the open asks, so a document request the super admin made
  // while the seller was away is already on the page instead of waiting for a manual refresh.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") void reload();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [reload]);

  const readiness = me?.readiness;
  const pendingRequests = useMemo(
    () => requests.filter((request) => request.status === "PENDING"),
    [requests],
  );
  const storeName = useCallback(
    (storeId: string | undefined) =>
      (storeId ? stores.find((store) => store.storeId === storeId)?.name : undefined) ??
      storeId ??
      "",
    [stores],
  );
  const missingDocs = useMemo(() => readiness?.missingDocuments ?? [], [readiness]);
  const phoneVerified = phoneVerifiedLocal || Boolean(readiness?.phoneVerified);

  const signedFor = useCallback(
    (doc: LegalDocument) => (me?.legalVersionsAccepted?.[doc.slug] ?? 0) >= doc.version,
    [me?.legalVersionsAccepted],
  );
  const allAgreed = docs.length > 0 && docs.every((d) => signedFor(d) || agreed[d.slug] === true);

  async function run(key: string, fn: () => Promise<void>, success: string) {
    setBusy(key);
    try {
      await fn();
      await reload();
      toast.success(success);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save that change");
    } finally {
      setBusy(null);
    }
  }

  async function uploadDoc(docType: string, file: File | undefined) {
    if (!file) return;
    await run(
      `doc-${docType}`,
      async () => {
        const upload = await uploadPrivateDocument(file);
        await uploadSellerDocument(docType as KycDocument["docType"], upload);
      },
      `${DOC_LABELS[docType] ?? docType} uploaded`,
    );
  }

  // A super-admin document request is fulfilled with the same private upload, then the request clears
  // from this panel (the re-read drops the FULFILLED row).
  async function uploadRequestedDoc(request: SellerDocumentRequest, file: File | undefined) {
    if (!file) return;
    await run(
      `request-${request.requestId}`,
      async () => {
        const upload = await uploadPrivateDocument(file);
        await fulfillDocumentRequest(request.requestId, upload);
      },
      `${DOC_LABELS[request.docType] ?? request.docType} uploaded`,
    );
  }

  async function sendOtp() {
    const phone = readiness?.targetPhone ?? "";
    if (!firebaseConfigured() || !phone) {
      toast.error("Phone verification is not available — the gateway or Firebase project is not configured");
      return;
    }
    setBusy("otp-send");
    try {
      const session = await sendPhoneOtp(phone);
      setSessionInfo(session);
      setOtp("");
      toast.success(`OTP sent to ${phone}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not send the OTP");
    } finally {
      setBusy(null);
    }
  }

  async function verifyOtp() {
    if (!sessionInfo) return;
    if (otp.trim().length !== 6) {
      toast.error("Enter the 6-digit code");
      return;
    }
    setBusy("otp-verify");
    try {
      const token = await confirmPhoneOtp(sessionInfo, otp.trim());
      await verifySellerPhone(token);
      setPhoneVerifiedLocal(true);
      await reload();
      toast.success("Phone verified");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "The code could not be verified");
    } finally {
      setBusy(null);
    }
  }

  async function signAll() {
    setBusy("sign");
    try {
      await signSellerAgreements(docs.map((d) => d.slug));
      await reload();
      toast.success("Agreements signed");
      router.push("/seller/orders");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not record the signature");
    } finally {
      setBusy(null);
    }
  }

  if (loading) {
    return (
      <div className="space-y-3 px-4 py-6">
        <p className="text-sm text-muted-foreground">Loading your shop setup…</p>
        {[0, 1, 2].map((i) => (
          <div key={i} className="h-24 animate-pulse rounded-2xl bg-muted" />
        ))}
      </div>
    );
  }

  if (!me || !needsReady(me)) {
    return (
      <div className="px-4 py-6">
        <Card>
          <p className="text-sm font-semibold">No seller account found</p>
          <p className="mt-1 text-xs text-muted-foreground">
            Sign in with the account that applied to sell on Faazio, or open the onboarding screen.
          </p>
          <Link
            href="/seller/onboarding"
            className="mt-3 inline-flex min-h-10 items-center rounded-xl bg-foreground px-4 text-sm font-semibold text-background"
          >
            Open onboarding
          </Link>
        </Card>
      </div>
    );
  }

  const setupDone = Boolean(readiness?.setupComplete);

  return (
    <div className="space-y-3 px-4 pb-24 pt-3">
      <PageHeader
        title="Set up your shop"
        sub={
          setupDone
            ? "Your shop is fully set up — you can add products and dishes."
            : "Upload your documents, verify your phone and sign the agreements."
        }
      />

      {pendingRequests.length > 0 ? (
        <Card>
          <p className="text-sm font-bold">Requested documents</p>
          <p className="mt-1 text-xs text-muted-foreground">
            Faazio has asked you to upload these documents. Upload a clear photo or PDF for each
            request and it clears from this panel.
          </p>
          <div className="mt-2 space-y-2">
            {pendingRequests.map((request) => (
              <div
                key={request.requestId}
                className="flex items-center justify-between gap-3 rounded-xl border border-border bg-muted/40 px-3 py-2.5"
              >
                <span className="min-w-0">
                  <span className="block text-xs font-semibold">
                    {DOC_LABELS[request.docType] ?? request.docType}
                  </span>
                  {request.storeId ? (
                    <span className="block text-[11px] text-muted-foreground">
                      For shop: {storeName(request.storeId)}
                    </span>
                  ) : null}
                  {request.note ? (
                    <span className="mt-0.5 block text-[11px] text-muted-foreground">
                      {request.note}
                    </span>
                  ) : null}
                  <span className="block text-[11px] text-muted-foreground">
                    {busy === `request-${request.requestId}`
                      ? "Uploading…"
                      : "Upload a clear photo or PDF"}
                  </span>
                </span>
                <label className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-1.5 text-[11px] font-semibold">
                  <FileUp className="h-3.5 w-3.5" />
                  Choose
                  <input
                    type="file"
                    accept="image/*,application/pdf"
                    className="hidden"
                    disabled={busy === `request-${request.requestId}`}
                    onChange={(e) => void uploadRequestedDoc(request, e.target.files?.[0])}
                  />
                </label>
              </div>
            ))}
          </div>
        </Card>
      ) : null}

      {setupDone ? (
        <Card className="border-success/40 bg-success-soft">
          <p className="flex items-center gap-2 text-sm font-semibold text-success">
            <BadgeCheck className="h-4 w-4" /> Shop setup complete
          </p>
          <Link
            href="/seller/orders"
            className="mt-3 inline-flex min-h-10 items-center rounded-xl bg-foreground px-4 text-sm font-semibold text-background"
          >
            Back to orders
          </Link>
        </Card>
      ) : null}

      {/* ------------------------------------------------ 1. missing documents */}
      {missingDocs.length > 0 ? (
        <Card>
          <p className="text-sm font-bold">1. Missing KYC &amp; shop documents</p>
          <div className="mt-2 space-y-2">
            {missingDocs.map((docType) => (
              <label
                key={docType}
                className="flex items-center justify-between gap-3 rounded-xl border border-border bg-muted/40 px-3 py-2.5"
              >
                <span className="min-w-0">
                  <span className="block text-xs font-semibold">{DOC_LABELS[docType] ?? docType}</span>
                  <span className="block text-[11px] text-muted-foreground">
                    {busy === `doc-${docType}` ? "Uploading…" : "Upload a clear photo or PDF"}
                  </span>
                </span>
                <span className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-1.5 text-[11px] font-semibold">
                  <FileUp className="h-3.5 w-3.5" />
                  Choose
                  <input
                    type="file"
                    accept="image/*,application/pdf"
                    className="hidden"
                    disabled={busy === `doc-${docType}`}
                    onChange={(e) => void uploadDoc(docType, e.target.files?.[0])}
                  />
                </span>
              </label>
            ))}
          </div>
        </Card>
      ) : null}

      {/* ------------------------------------------------ 2. phone OTP */}
      <Card className={cn(phoneVerified && "border-success/40")}>
        <p className="text-sm font-bold">2. Verify your registered phone</p>
        {phoneVerified ? (
          <p className="mt-2 inline-flex items-center gap-1.5 rounded-full bg-success-soft px-2.5 py-1 text-xs font-semibold text-success">
            <Check className="h-3.5 w-3.5" /> Phone Verified ✓
          </p>
        ) : (
          <>
            <p className="mt-1 text-xs text-muted-foreground">
              We send a one-time code to the number registered on this account.
            </p>
            <div className="mt-2 flex items-center gap-2">
              <input
                readOnly
                value={readiness?.targetPhone ?? ""}
                aria-label="Registered phone number"
                className="min-h-11 flex-1 rounded-xl border border-border bg-muted px-3 text-sm font-semibold"
              />
              <button
                type="button"
                disabled={busy === "otp-send" || !firebaseConfigured()}
                onClick={() => void sendOtp()}
                className="min-h-11 rounded-xl bg-foreground px-4 text-sm font-semibold text-background disabled:opacity-40"
              >
                {busy === "otp-send" ? "Sending…" : "Send OTP"}
              </button>
            </div>
            {!firebaseConfigured() ? (
              <p className="mt-2 text-[11px] text-warning">
                Firebase phone sign-in is not configured for this portal build.
              </p>
            ) : null}
            {sessionInfo ? (
              <>
                <div className="mt-3 flex justify-center">
                  <InputOTP maxLength={6} value={otp} onChange={setOtp}>
                    <InputOTPGroup>
                      {[0, 1, 2, 3, 4, 5].map((i) => (
                        <InputOTPSlot key={i} index={i} />
                      ))}
                    </InputOTPGroup>
                  </InputOTP>
                </div>
                <button
                  type="button"
                  disabled={busy === "otp-verify" || otp.length !== 6}
                  onClick={() => void verifyOtp()}
                  className="mt-3 min-h-11 w-full rounded-xl bg-foreground px-4 text-sm font-semibold text-background disabled:opacity-40"
                >
                  {busy === "otp-verify" ? "Verifying…" : "Verify OTP"}
                </button>
              </>
            ) : null}
          </>
        )}
      </Card>

      {/* ------------------------------------------------ 3. legal agreements */}
      <Card>
        <p className="text-sm font-bold">3. Legal agreements</p>
        <p className="mt-1 text-xs text-muted-foreground">
          Read each agreement to the end and tick the box to sign it. Signing needs your phone to be verified.
        </p>
        <div className="mt-2 space-y-2">
          {docs.map((doc) => {
            const signed = signedFor(doc);
            const checked = signed || agreed[doc.slug] === true;
            return (
              <div
                key={doc.slug}
                className="flex items-center justify-between gap-3 rounded-xl border border-border bg-muted/40 px-3 py-2.5"
              >
                <span className="min-w-0">
                  <span className="block truncate text-xs font-semibold">{doc.title}</span>
                  <span className="mt-0.5 flex items-center gap-1.5 text-[11px] text-muted-foreground">
                    <span className="rounded bg-card px-1.5 py-0.5 font-semibold">v{doc.version}</span>
                    <span className={cn(checked ? "text-success" : "text-warning")}>
                      {signed ? `Signed v${doc.version} ✓` : agreed[doc.slug] ? "Ready to sign" : "Pending signature"}
                    </span>
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() => setOpenDoc(doc)}
                  className="shrink-0 rounded-lg border border-border bg-card px-3 py-1.5 text-[11px] font-semibold"
                >
                  {checked ? "View" : "Click to view & sign"}
                </button>
              </div>
            );
          })}
        </div>

        {!phoneVerified ? (
          <p className="mt-3 flex items-center gap-1.5 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-[11px] font-semibold text-warning">
            <ShieldCheck className="h-3.5 w-3.5" /> Verify your phone above before signing the agreements.
          </p>
        ) : null}

        <button
          type="button"
          disabled={busy === "sign" || !allAgreed || !phoneVerified}
          onClick={() => void signAll()}
          className="mt-3 min-h-11 w-full rounded-xl bg-foreground px-4 text-sm font-semibold text-background disabled:opacity-40"
        >
          {busy === "sign" ? "Signing…" : "Sign & Complete Shop Setup"}
        </button>
      </Card>

      <AgreementViewerDialog
        document={openDoc}
        agreed={openDoc ? (signedFor(openDoc) || agreed[openDoc.slug] === true) : false}
        onAgreedChange={(next) => {
          if (!openDoc) return;
          setAgreed((cur) => ({ ...cur, [openDoc.slug]: next }));
        }}
        onClose={() => setOpenDoc(null)}
      />
    </div>
  );
}
