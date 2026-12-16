import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { HiOutlineCheckCircle, HiOutlineExclamationCircle } from "react-icons/hi2";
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
  type RecoverField,
  type VendorDraft,
} from "@/lib/seller-registration";
import { matchShopState, resolveShopArea, type ShopArea } from "@/lib/seller-geo";
import { SELLER_CONSOLE_LOGIN_URL } from "@/lib/site";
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

/** The status of the application that already holds the identifier, as a short label. */
function applicationStatusName(status: string): string {
  switch (status) {
    case "ACTIVE":
      return "Active";
    case "SUSPENDED":
      return "Suspended";
    case "PENDING_REVIEW":
    default:
      return "Under review";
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
  // The field(s) the "Is this a different shop?" recovery cleared, so the business step focuses and
  // highlights exactly the input(s) the merchant has to change.
  const [recoverField, setRecoverField] = useState<RecoverField | null>(null);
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
    setRecoverField(null);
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
          setRecoverField(null);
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

  // "Is this a different shop?": keep every non-colliding answer (owner details, shop name, pin,
  // photos, KYC, bank), clear only the field(s) the 409 named, and return to step 1 with that
  // input focused and highlighted. The owner phone is never cleared — one owner number may own
  // many shops since 0233.
  function recoverDifferentShop() {
    const matched = existingApplication?.matchedField;
    if (!existingApplication) return;
    const clearShopPhone = matched === "shop_phone" || matched === "both" || matched === "";
    const clearEmail = matched === "email" || matched === "login_email" || matched === "both";
    setBusiness((current) => (clearEmail ? { ...current, contactEmail: "" } : current));
    setVendor((current) =>
      clearShopPhone ? { ...current, phone: "", sameAsOwnerPhone: false } : current,
    );
    setExistingApplication(null);
    setRecoverField(clearShopPhone && clearEmail ? "both" : clearEmail ? "email" : "shop_phone");
    setSubmitError("");
    setStep(1);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  if (existingApplication) {
    const matched = existingApplication.matchedField;
    const emailCollision = matched === "email" || matched === "login_email";
    const bothCollision = matched === "both";
    const heading = emailCollision
      ? "Email already registered"
      : bothCollision
        ? "Shop phone and email already registered"
        : "Shop phone already registered";
    const shopValue =
      existingApplication.maskedPhone || vendor.phone || "the shop number you entered";
    const emailValue = business.contactEmail || "the email you entered";
    const matchedValue = bothCollision
      ? `${shopValue} · ${emailValue}`
      : emailCollision
        ? emailValue
        : shopValue;
    const status = applicationStatusName(existingApplication.status);
    return (
      <div className="sell-conflict" role="status">
        <div className="sell-conflict-head">
          <HiOutlineExclamationCircle className="sell-conflict-icon" aria-hidden="true" />
          <h2>{heading}</h2>
        </div>
        <div className="sell-conflict-pill">
          <span className="sell-conflict-value">{matchedValue}</span>
          {existingApplication.businessName ? (
            <span className="sell-conflict-shop">{existingApplication.businessName}</span>
          ) : null}
          <span className="sell-conflict-badge">{status}</span>
        </div>
        <p className="sell-conflict-guidance">
          Owner phone numbers can be shared across multiple shops, but each shop requires its own
          shop phone and login email.
        </p>
        <div className="sell-conflict-actions">
          <a className="btn btn-primary" href={SELLER_CONSOLE_LOGIN_URL}>
            Sign in to Seller Console →
          </a>
          <button type="button" className="field-retry" onClick={recoverDifferentShop}>
            Is this a different shop? Change shop number &amp; email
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
            if (patch.contactEmail !== undefined && recoverField === "email") {
              setRecoverField(null);
            }
            setSubmitError("");
          }}
          vendor={vendor}
          onVendorChange={(patch) => {
            setVendor((current) => ({ ...current, ...patch }));
            if (patch.phone !== undefined && recoverField === "shop_phone") {
              setRecoverField(null);
            }
            if (
              patch.sameAsOwnerPhone !== undefined &&
              recoverField === "shop_phone"
            ) {
              setRecoverField(null);
            }
            setSubmitError("");
          }}
          recoverField={recoverField}
          onRecoverFieldDone={(field) => {
            setRecoverField((current) => {
              if (current === null) return current;
              if (current === "both") return field === "shop_phone" ? "email" : "shop_phone";
              return current === field ? null : current;
            });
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
