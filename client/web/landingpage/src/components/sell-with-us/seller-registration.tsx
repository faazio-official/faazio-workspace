import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { HiOutlineCheckCircle } from "react-icons/hi2";
import { StepBusiness } from "./step-business";
import { StepPayout } from "./step-payout";
import type { UploadState } from "./document-field";
import {
  acquireSubmitLock,
  buildApplication,
  buildWebDraft,
  clearWebDraft,
  hasWebDraftContent,
  newBusinessDraft,
  newPayoutDraft,
  newVendorDraft,
  readWebDraft,
  releaseSubmitLock,
  validateBusiness,
  validatePayout,
  writeWebDraft,
  type BusinessDraft,
  type PayoutDraft,
  type VendorDraft,
} from "@/lib/seller-registration";
import { matchShopState, resolveShopArea, type ShopArea } from "@/lib/seller-geo";
import { SELLER_CONSOLE_STORES_URL } from "@/lib/site";
import {
  GatewayError,
  fetchContractTiers,
  fetchDistricts,
  fetchStates,
  submitSellerApplication,
  type ContractTier,
  type DistrictRow,
  type ExistingApplication,
  type SellerApplication,
  type StateRow,
} from "@/lib/gateway-client";

/** Merchant-facing wording for the status the gateway reported on a duplicate submission. */
function applicationStatusLabel(status: string): string {
  switch (status) {
    case "ACTIVE":
      return "active — your shop is live";
    case "SUSPENDED":
      return "on hold while Super Admin reviews it";
    case "PENDING_REVIEW":
    default:
      return "under review";
  }
}

/** Every public fetch the form depends on — `loading`, `error` or `ready`, never a stuck "Loading…". */
export interface RowsState {
  status: "loading" | "ready" | "error";
  error: string;
  states: StateRow[];
  districts: DistrictRow[];
}
export interface TierState {
  status: "loading" | "ready" | "error";
  error: string;
  tiers: ContractTier[];
}

const initialGeo: RowsState = { status: "loading", error: "", states: [], districts: [] };
const initialTiers: TierState = { status: "loading", error: "", tiers: [] };

const netMessage = (err: unknown, fallback: string) =>
  err instanceof GatewayError || err instanceof Error ? err.message || fallback : fallback;

export function SellerRegistration() {
  const [step, setStep] = useState<1 | 2>(1);
  const [business, setBusiness] = useState<BusinessDraft>(newBusinessDraft);
  const [vendor, setVendor] = useState<VendorDraft>(newVendorDraft);
  const [payout, setPayout] = useState<PayoutDraft>(newPayoutDraft);
  const [geo, setGeo] = useState<RowsState>(initialGeo);
  const [tiers, setTiers] = useState<TierState>(initialTiers);
  const [tierCode, setTierCode] = useState("");
  const [submitError, setSubmitError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  // `submitting` is render state, so it cannot stop a second submit event dispatched before React
  // re-renders (Enter plus a click, a double tap, a slow commit). This latch flips synchronously
  // before any await and clears in the finally, so the second event is a no-op.
  const submittingRef = useRef(false);
  const [sent, setSent] = useState<SellerApplication | null>(null);
  // Set when the gateway answers 409 application_already_exists: the merchant already holds an
  // application for this number, so the form is replaced by a card that says where to find it.
  const [existingApplication, setExistingApplication] = useState<ExistingApplication | null>(null);
  // Upload lifecycle per document field: a submission never leaves while a file is in flight or failed.
  const [docStates, setDocStates] = useState<Record<string, UploadState>>({});
  const documentsUploading = Object.values(docStates).some((state) => state === "busy");
  const documentsFailed = Object.values(docStates).some((state) => state === "error");
  const documentsBlocked = documentsUploading || documentsFailed;
  const onDocumentState = useCallback((id: string, state: UploadState) => {
    setDocStates((current) => (current[id] === state ? current : { ...current, [id]: state }));
  }, []);

  // Accidental Back / reload recovery: the form keeps its own progress in localStorage, so a merchant
  // who leaves mid-application comes back to the same answers. `draftHydrated` blocks the first write
  // until the stored draft has been read, so the empty initial state never overwrites it.
  const [draftHydrated, setDraftHydrated] = useState(false);
  const [restoredDraft, setRestoredDraft] = useState(false);
  useEffect(() => {
    const stored = readWebDraft();
    if (stored) {
      setStep(stored.step);
      setBusiness(stored.business);
      setVendor(stored.vendor);
      setPayout(stored.payout);
      setRestoredDraft(true);
    }
    setDraftHydrated(true);
  }, []);

  const startFresh = useCallback(() => {
    clearWebDraft();
    setStep(1);
    setBusiness(newBusinessDraft());
    setVendor(newVendorDraft());
    setPayout(newPayoutDraft());
    setTierCode("");
    setSubmitError("");
    setSent(null);
    setExistingApplication(null);
    setRestoredDraft(false);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }, []);

  // Autosave (debounced 400 ms). The stored draft holds only the form's own answers; an uploaded
  // document is kept as its Storage key/asset id, never as the File. A form the merchant emptied
  // removes its draft instead of leaving a blank one behind.
  useEffect(() => {
    if (!draftHydrated || submitting || sent || existingApplication) return;
    const timer = window.setTimeout(() => {
      const draft = buildWebDraft({ step, business, vendor, payout, tierCode });
      if (hasWebDraftContent(draft)) writeWebDraft(draft);
      else clearWebDraft();
    }, 400);
    return () => window.clearTimeout(timer);
  }, [
    draftHydrated,
    submitting,
    sent,
    existingApplication,
    step,
    business,
    vendor,
    payout,
    tierCode,
  ]);

  const loadGeo = useCallback(async () => {
    setGeo({ ...initialGeo });
    try {
      const [states, districts] = await Promise.all([fetchStates(), fetchDistricts()]);
      setGeo({ status: "ready", error: "", states, districts });
    } catch (err) {
      setGeo({
        status: "error",
        error: netMessage(err, "The state and district lists could not be loaded."),
        states: [],
        districts: [],
      });
    }
  }, []);
  useEffect(() => {
    void loadGeo();
  }, [loadGeo]);

  const loadTiers = useCallback(async () => {
    setTiers({ ...initialTiers });
    try {
      const rows = await fetchContractTiers();
      setTiers({ status: "ready", error: "", tiers: rows });
    } catch (err) {
      setTiers({
        status: "error",
        error: netMessage(err, "Contract tiers could not be loaded."),
        tiers: [],
      });
    }
  }, []);
  useEffect(() => {
    void loadTiers();
  }, [loadTiers]);

  // Mobile parity (SellerRegistrationScreen: cheapest card is auto-selected): the shop goes on the
  // lowest-commission tier the gateway publishes; the rate is server-owned and never a web choice.
  const defaultTier = useMemo(() => {
    if (tiers.tiers.length === 0) return null;
    return tiers.tiers.reduce((low, t) => (t.commissionPct < low.commissionPct ? t : low));
  }, [tiers.tiers]);
  useEffect(() => {
    if (!defaultTier) return;
    setTierCode((current) =>
      current && tiers.tiers.some((t) => t.tierCode === current) ? current : defaultTier.tierCode,
    );
  }, [defaultTier, tiers.tiers]);

  // Mobile parity (SellerRegistrationScreen: the shop's state and district come from the pinned
  // address, not manual picks): match the pinned shop against the active district master.
  const pinned = useMemo(
    () => ({
      stateName: vendor.stateName,
      districtName: vendor.districtName,
      latitude: vendor.latitude,
      longitude: vendor.longitude,
    }),
    [vendor.stateName, vendor.districtName, vendor.latitude, vendor.longitude],
  );

  const shopArea = useMemo<ShopArea | null>(() => {
    if (geo.status !== "ready") return null;
    if (pinned.latitude == null || pinned.longitude == null) return null;
    return resolveShopArea(pinned, geo.states, geo.districts);
  }, [geo.status, geo.states, geo.districts, pinned]);

  /** The pinned state even when its district could not be matched — seeds the fallback pickers. */
  const pinnedState = useMemo(() => {
    if (geo.status !== "ready") return null;
    if (pinned.latitude == null || pinned.longitude == null) return null;
    return matchShopState(pinned, geo.states);
  }, [geo.status, geo.states, pinned]);

  // The derived area owns the codes; a manual fallback pick is wiped the next time the pin resolves,
  // so a stale district can never ride along with a new pin. When the pin matches a state but not a
  // district, the state is seeded so the district picker opens pre-filtered to that state.
  useEffect(() => {
    setPayout((current) => {
      const stateCode = shopArea?.stateCode ?? pinnedState?.stateCode ?? "";
      const districtCode = shopArea?.districtCode ?? "";
      if (current.stateCode === stateCode && current.districtCode === districtCode) return current;
      return { ...current, stateCode, districtCode };
    });
  }, [shopArea, pinnedState]);

  function nextStep() {
    const problem = validateBusiness(business, vendor);
    if (problem) {
      setSubmitError(problem);
      return;
    }
    if (!payout.stateCode || !payout.districtCode) {
      setSubmitError(
        geo.status === "error"
          ? "The state and district lists could not be loaded, so the pinned shop cannot be matched to a Faazio district. Retry the lists, then re-pin the shop."
          : "We could not match your pinned shop to a state and district. Pick them under the map, or re-pin the shop.",
      );
      return;
    }
    setSubmitError("");
    setStep(2);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function backToBusiness() {
    setSubmitError("");
    setStep(1);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function submit() {
    if (submittingRef.current) return;
    submittingRef.current = true;
    // Two tabs restore the same draft and each keeps its own `submitting`, so the latch above cannot
    // see the other tab; the shared lock can, and answers null while that tab is submitting.
    const lock = acquireSubmitLock();
    if (lock === null) {
      submittingRef.current = false;
      setSubmitError(
        "This application is already being sent from another tab. Wait for it to finish, then reload this page.",
      );
      return;
    }
    try {
      const businessProblem = validateBusiness(business, vendor);
      if (businessProblem) {
        setSubmitError(businessProblem);
        setStep(1);
        return;
      }
      const payoutProblem = validatePayout(payout, vendor, tierCode);
      if (payoutProblem) {
        setSubmitError(payoutProblem);
        return;
      }
      const tier =
        tiers.tiers.find((row) => row.tierCode === tierCode) ??
        (defaultTier && defaultTier.tierCode === tierCode ? defaultTier : null);
      if (!tier) {
        setSubmitError("Choose a contract tier from the current list.");
        return;
      }
      if (documentsUploading) {
        setSubmitError("Wait for the document upload to finish before submitting.");
        return;
      }
      if (documentsFailed) {
        setSubmitError("A document upload failed — retry it below before submitting.");
        return;
      }
      setSubmitting(true);
      setSubmitError("");
      try {
        const application = await submitSellerApplication(
          buildApplication({
            business,
            vendor,
            payout,
            tierCode: tier.tierCode,
            commissionPct: tier.commissionPct,
          }),
        );
        setSent(application);
        // The application is on the server now: the local draft has done its job.
        clearWebDraft();
        setRestoredDraft(false);
      } catch (err) {
        // The gateway could not attach the shop photos (their media asset is gone, or no longer one
        // this merchant may claim). Dropping the references is the one step that makes the retry
        // work, so the form says so and the photo field comes back empty.
        if (err instanceof GatewayError && err.code === "shop_photo_unavailable") {
          // The stored draft must drop them too: the autosave is debounced, and a reload before it
          // runs would restore the dead ids and submit them again.
          const cleared = { ...vendor, photos: [] };
          const draft = { step, business, vendor: cleared, payout, tierCode };
          setVendor(cleared);
          writeWebDraft(buildWebDraft(draft));
          setSubmitError(err.message);
          return;
        }
        if (err instanceof GatewayError && err.application) {
          setExistingApplication(err.application);
          // The application exists on the server: this draft, and every asset id in it, is spent.
          clearWebDraft();
          setRestoredDraft(false);
          return;
        }
        setSubmitError(
          err instanceof GatewayError
            ? err.message
            : "We could not send your application. Check your connection and try again.",
        );
      } finally {
        setSubmitting(false);
      }
    } finally {
      submittingRef.current = false;
      releaseSubmitLock(lock);
    }
  }

  /**
   * Back to Step 1 with the collided field cleared and focused. The gateway names the input that is
   * already taken, so the merchant changes that one instead of guessing — and a resubmit of the same
   * pair would only meet the same 409 again.
   */
  function changeCollidedField(field: "email" | "phone") {
    setExistingApplication(null);
    setSubmitError("");
    setStep(1);
    if (field === "email") {
      setBusiness((current) => ({ ...current, contactEmail: "" }));
    } else {
      setBusiness((current) => ({ ...current, contactPhone: "" }));
      // The shop number mirrors the owner number while the tick is on, so it is cleared with it.
      setVendor((current) => (current.sameAsOwnerPhone ? { ...current, phone: "" } : current));
    }
    window.scrollTo({ top: 0, behavior: "smooth" });
    // Step 1's inputs are mounted after this render: focus the one the fix belongs in.
    window.setTimeout(() => {
      document
        .getElementById(field === "email" ? "sell-owner-email" : "sell-owner-phone")
        ?.focus();
    }, 0);
  }

  if (existingApplication) {
    const matched = existingApplication.matchedField;
    // The rich 409 masks the number it holds; a conflict answered without one (an older gateway)
    // still has to read as a sentence, so the copy falls back to "that phone number".
    const signInPhone = existingApplication.maskedPhone || "that phone number";
    return (
      <div className="sell-done" role="status">
        <HiOutlineCheckCircle className="sell-done-icon" aria-hidden="true" />
        <h2>Application already submitted</h2>
        {/* The shop name is absent only when the row could not be read back (a purge between the
            write and the answer): the card still says what this is and keeps its two actions. */}
        <p>
          {existingApplication.businessName ? (
            <>
              Your application for <strong>{existingApplication.businessName}</strong> is already{" "}
              {applicationStatusLabel(existingApplication.status)}.
            </>
          ) : (
            <>Your application is already {applicationStatusLabel(existingApplication.status)}.</>
          )}
        </p>
        {matched === "email" ? (
          <p>
            That application already uses{" "}
            <strong>{business.contactEmail || "this email address"}</strong> as its contact email.
            Sign in to the Faazio app with <strong>{signInPhone}</strong> to view status or upload any
            requested documents.
          </p>
        ) : matched === "both" ? (
          <p>
            That application already has both this phone number (<strong>{signInPhone}</strong>) and
            this email address on it. Sign in to the Faazio app with that number to view status or
            upload any requested documents.
          </p>
        ) : (
          <p>
            That application is already registered with <strong>{signInPhone}</strong>. Sign in to the
            Faazio app with that number to view status or upload any requested documents.
          </p>
        )}
        <p className="sell-done-ref">
          Every document Super Admin asks for from here appears in the app under Sell with us.
        </p>
        <p>
          One login runs every outlet: an existing seller can add a second Mart, Food or Pharma shop
          under the same account and switch between them, so there is no second application to file.
        </p>
        <div className="field-retry-row">
          {/* The merchant already has an account: this page cannot add a shop to it, so the console —
              where "Set up your shop" lives on the same seller — is the one path forward. */}
          <a className="btn btn-primary" href={SELLER_CONSOLE_STORES_URL}>
            Sign in to Seller Console to manage or add a shop →
          </a>
          <button
            type="button"
            className="field-retry"
            onClick={() => changeCollidedField(matched === "email" ? "email" : "phone")}
          >
            {matched === "email" ? "Use a different email" : "Use a different phone number"}
          </button>
        </div>
      </div>
    );
  }

  if (sent) {
    return (
      <div className="sell-done" role="status">
        <HiOutlineCheckCircle className="sell-done-icon" aria-hidden="true" />
        <h2>Application received</h2>
        <p>{sent.shopName || vendor.name} is now in review.</p>
        <p className="sell-done-ref">Reference: {sent.sellerId}</p>
      </div>
    );
  }

  return (
    <div className="sell-application">
      {restoredDraft ? (
        <div className="sell-restored" role="status">
          <span>Draft restored — continue where you left off.</span>
          <button type="button" className="field-retry" onClick={startFresh}>
            Start fresh
          </button>
        </div>
      ) : null}
      <ol className="sell-progress" aria-label="Application progress">
        <li
          className={`sell-progress-step ${step === 1 ? "sell-progress-current" : "sell-progress-done"}`}
          aria-current={step === 1 ? "step" : undefined}
        >
          <span className="sell-progress-index">{step === 1 ? "1" : "✓"}</span>
          <span>Business &amp; shop details</span>
        </li>
        <li
          className={`sell-progress-step ${step === 2 ? "sell-progress-current" : ""}`}
          aria-current={step === 2 ? "step" : undefined}
        >
          <span className="sell-progress-index">2</span>
          <span>KYC &amp; bank details</span>
        </li>
      </ol>

      {step === 1 ? (
        <StepBusiness
          business={business}
          onBusinessChange={(patch) => {
            setBusiness((current) => ({ ...current, ...patch }));
            if (patch.contactPhone !== undefined) {
              const mirrored = patch.contactPhone;
              setVendor((current) =>
                current.sameAsOwnerPhone ? { ...current, phone: mirrored } : current,
              );
            }
            setSubmitError("");
          }}
          vendor={vendor}
          onVendorChange={(patch) => {
            setVendor((current) => ({ ...current, ...patch }));
            setSubmitError("");
          }}
          geo={geo}
          onRetryGeo={() => void loadGeo()}
          area={shopArea}
          areaCodes={{ stateCode: payout.stateCode, districtCode: payout.districtCode }}
          onAreaChange={(patch) => {
            setPayout((current) => ({ ...current, ...patch }));
            setSubmitError("");
          }}
          onNext={nextStep}
        />
      ) : (
        <StepPayout
          vendor={vendor}
          onVendorChange={(patch) => {
            setVendor((current) => ({ ...current, ...patch }));
            setSubmitError("");
          }}
          payout={payout}
          onPayoutChange={(patch) => {
            setPayout((current) => ({ ...current, ...patch }));
            setSubmitError("");
          }}
          tier={tiers}
          defaultTier={defaultTier}
          tierCode={tierCode}
          onRetryTiers={() => void loadTiers()}
          onBack={backToBusiness}
          onSubmit={() => void submit()}
          submitting={submitting}
          documentsBlocked={documentsBlocked}
          onDocumentState={onDocumentState}
        />
      )}

      {submitError ? (
        <p className="sell-alert" role="alert">
          {submitError}
        </p>
      ) : null}
    </div>
  );
}
