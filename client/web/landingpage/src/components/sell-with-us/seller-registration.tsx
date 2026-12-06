import { useEffect, useState } from "react";
import { HiOutlineCheckCircle } from "react-icons/hi2";
import { StepBusiness } from "./step-business";
import { StepPayout, type Agreements } from "./step-payout";
import {
  fetchContractTiers,
  fetchDistricts,
  fetchStates,
  GatewayError,
  submitSellerApplication,
  type ContractTier,
  type DistrictRow,
  type SellerApplication,
  type StateRow,
} from "@/lib/gateway-client";
import {
  buildApplication,
  newBusinessDraft,
  newPayoutDraft,
  newVendorDraft,
  validateBusiness,
  validatePayout,
  type BusinessDraft,
  type PayoutDraft,
  type VendorDraft,
} from "@/lib/seller-registration";

const AGREEMENT_DEFAULTS: Agreements = { terms: false, partner: false, content: false };

function normalise(value: string): string {
  return value.trim().toLowerCase();
}

export function SellerRegistration() {
  const [step, setStep] = useState<1 | 2>(1);
  const [business, setBusiness] = useState<BusinessDraft>(newBusinessDraft);
  const [vendor, setVendor] = useState<VendorDraft>(newVendorDraft);
  const [payout, setPayout] = useState<PayoutDraft>(newPayoutDraft);
  const [agreements, setAgreements] = useState<Agreements>(AGREEMENT_DEFAULTS);
  const [states, setStates] = useState<StateRow[]>([]);
  const [districts, setDistricts] = useState<DistrictRow[]>([]);
  const [tiers, setTiers] = useState<ContractTier[]>([]);
  const [tierCode, setTierCode] = useState("");
  const [tierError, setTierError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [sent, setSent] = useState<SellerApplication | null>(null);

  useEffect(() => {
    let alive = true;
    void Promise.all([fetchStates(), fetchDistricts()])
      .then(([stateRows, districtRows]) => {
        if (!alive) return;
        setStates(stateRows);
        setDistricts(districtRows);
      })
      .catch(() => {
        if (alive)
          setSubmitError("The state and district lists could not be loaded. Reload the page.");
      });
    return () => {
      alive = false;
    };
  }, []);

  function loadTiers() {
    setTierError("");
    void fetchContractTiers()
      .then((rows) => {
        setTiers(rows);
        if (rows.length === 0) {
          setTierError("No contract tiers are currently available.");
          return;
        }
        const cheapest = rows.reduce((low, tier) =>
          tier.commissionPct < low.commissionPct ? tier : low,
        );
        setTierCode((current) =>
          current && rows.some((tier) => tier.tierCode === current) ? current : cheapest.tierCode,
        );
      })
      .catch(() => {
        setTierError("Contract tiers could not be loaded. Try again before submitting.");
      });
  }

  useEffect(() => {
    loadTiers();
  }, []);

  useEffect(() => {
    if (!vendor.stateName) return;
    const state = states.find((row) => normalise(row.name) === normalise(vendor.stateName));
    if (!state) return;
    const district = vendor.districtName
      ? districts.find(
          (row) =>
            row.stateCode === state.stateCode &&
            normalise(row.name) === normalise(vendor.districtName),
        )
      : undefined;
    setPayout((current) => {
      const nextDistrict = district?.districtCode ?? current.districtCode;
      if (current.stateCode === state.stateCode && current.districtCode === nextDistrict)
        return current;
      return { ...current, stateCode: state.stateCode, districtCode: nextDistrict };
    });
  }, [vendor.stateName, vendor.districtName, states, districts]);

  function nextStep() {
    const problem = validateBusiness(business, vendor);
    if (problem) {
      setSubmitError(problem);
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
    if (submitting) return;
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
    if (!agreements.terms || !agreements.partner || !agreements.content) {
      setSubmitError(
        "Accept the Terms of Service, Partner Agreement and content licence before submitting.",
      );
      return;
    }
    const tier = tiers.find((row) => row.tierCode === tierCode);
    if (!tier) {
      setSubmitError("Choose a contract tier from the current list.");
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
          tierCode,
          commissionPct: tier.commissionPct,
        }),
      );
      setSent(application);
    } catch (err) {
      setSubmitError(
        err instanceof GatewayError
          ? err.message
          : "We could not send your application. Check your connection and try again.",
      );
    } finally {
      setSubmitting(false);
    }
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
          <span>KYC, bank &amp; agreement</span>
        </li>
      </ol>

      {step === 1 ? (
        <StepBusiness
          business={business}
          onBusinessChange={(patch) => {
            setBusiness((current) => ({ ...current, ...patch }));
            setSubmitError("");
          }}
          vendor={vendor}
          onVendorChange={(patch) => {
            setVendor((current) => ({ ...current, ...patch }));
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
          states={states}
          districts={districts}
          tiers={tiers}
          tierCode={tierCode}
          onTierChange={setTierCode}
          agreements={agreements}
          onAgreementChange={(key, value) => {
            setAgreements((current) => ({ ...current, [key]: value }));
            setSubmitError("");
          }}
          onBack={backToBusiness}
          onSubmit={() => void submit()}
          submitting={submitting}
        />
      )}

      {step === 1 && submitError ? (
        <p className="field-error" role="alert">
          {submitError}
        </p>
      ) : null}
      {step === 2 && submitError ? (
        <p className="field-error" role="alert">
          {submitError}
        </p>
      ) : null}
      {tierError ? (
        <p className="field-error" role="alert">
          {tierError}
        </p>
      ) : null}
    </div>
  );
}
