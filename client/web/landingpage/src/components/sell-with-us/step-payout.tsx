import { useMemo, useState, type ReactNode } from "react";
import { DocumentField } from "./document-field";
import type { ContractTier, DistrictRow, StateRow } from "@/lib/gateway-client";
import {
  licenceFor,
  validatePayout,
  type PayoutDraft,
  type VendorDraft,
} from "@/lib/seller-registration";

export interface Agreements {
  terms: boolean;
  partner: boolean;
  content: boolean;
}

export function StepPayout({
  vendor,
  onVendorChange,
  payout,
  onPayoutChange,
  states,
  districts,
  tiers,
  tierCode,
  onTierChange,
  agreements,
  onAgreementChange,
  onBack,
  onSubmit,
  submitting,
}: {
  vendor: VendorDraft;
  onVendorChange: (patch: Partial<VendorDraft>) => void;
  payout: PayoutDraft;
  onPayoutChange: (patch: Partial<PayoutDraft>) => void;
  states: StateRow[];
  districts: DistrictRow[];
  tiers: ContractTier[];
  tierCode: string;
  onTierChange: (code: string) => void;
  agreements: Agreements;
  onAgreementChange: (key: keyof Agreements, value: boolean) => void;
  onBack: () => void;
  onSubmit: () => void;
  submitting: boolean;
}) {
  const [error, setError] = useState("");
  const licence = licenceFor(vendor);
  const districtOptions = useMemo(
    () =>
      districts.filter((district) => !payout.stateCode || district.stateCode === payout.stateCode),
    [districts, payout.stateCode],
  );

  function submit() {
    const problem = validatePayout(payout, vendor, tierCode);
    if (!agreements.terms || !agreements.partner || !agreements.content) {
      setError(
        "Accept the Terms of Service, Partner Agreement and content licence before submitting.",
      );
      return;
    }
    if (problem) {
      setError(problem);
      return;
    }
    setError("");
    onSubmit();
  }

  return (
    <form
      className="sell-form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <div className="sell-form-section">
        <h2 className="sell-form-title">KYC details</h2>
        <div className="sell-form-grid">
          <div className="field">
            <label htmlFor="sell-pan">Owner PAN</label>
            <input
              id="sell-pan"
              type="text"
              autoCapitalize="characters"
              maxLength={10}
              value={payout.pan}
              onChange={(event) => {
                onPayoutChange({ pan: event.target.value.toUpperCase() });
                setError("");
              }}
            />
          </div>
          <div className="field">
            <label htmlFor="sell-gstin">GSTIN (optional)</label>
            <input
              id="sell-gstin"
              type="text"
              autoCapitalize="characters"
              maxLength={15}
              value={payout.gstin}
              onChange={(event) => {
                onPayoutChange({ gstin: event.target.value.toUpperCase() });
                setError("");
              }}
            />
          </div>
          <div className="field">
            <label htmlFor="sell-state">State</label>
            <select
              id="sell-state"
              value={payout.stateCode}
              onChange={(event) => {
                onPayoutChange({ stateCode: event.target.value, districtCode: "" });
                setError("");
              }}
            >
              <option value="">{states.length ? "Choose a state" : "Loading states…"}</option>
              {states.map((state) => (
                <option key={state.stateCode} value={state.stateCode}>
                  {state.name}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="sell-district">District</label>
            <select
              id="sell-district"
              value={payout.districtCode}
              disabled={!payout.stateCode || districtOptions.length === 0}
              onChange={(event) => {
                onPayoutChange({ districtCode: event.target.value });
                setError("");
              }}
            >
              <option value="">
                {!payout.stateCode
                  ? "Choose a state first"
                  : districtOptions.length
                    ? "Choose a district"
                    : "No districts in this state"}
              </option>
              {districtOptions.map((district) => (
                <option key={district.districtCode} value={district.districtCode}>
                  {district.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="sell-form-grid sell-licence-fields">
          <div className="field">
            <label htmlFor="sell-licence-number">
              {licence.name} number{licence.required ? "" : " (optional)"}
            </label>
            <input
              id="sell-licence-number"
              type="text"
              value={vendor.licenceNumber}
              onChange={(event) => {
                onVendorChange({ licenceNumber: event.target.value.toUpperCase() });
                setError("");
              }}
            />
          </div>
          <DocumentField
            id="sell-licence-document"
            label={`${licence.name} document${licence.required ? "" : " (optional)"}`}
            hint="A clear image of the current licence."
            value={vendor.licenceDocument}
            onChange={(licenceDocument) => {
              onVendorChange({ licenceDocument });
              setError("");
            }}
          />
        </div>
      </div>

      <div className="sell-form-section">
        <h2 className="sell-form-title">Payout account</h2>
        <div className="sell-form-grid">
          <div className="field">
            <label htmlFor="sell-bank-beneficiary">Beneficiary name</label>
            <input
              id="sell-bank-beneficiary"
              type="text"
              autoComplete="name"
              value={payout.bankBeneficiary}
              onChange={(event) => {
                onPayoutChange({ bankBeneficiary: event.target.value });
                setError("");
              }}
            />
          </div>
          <div className="field">
            <label htmlFor="sell-bank-name">Bank name</label>
            <input
              id="sell-bank-name"
              type="text"
              value={payout.bankName}
              onChange={(event) => {
                onPayoutChange({ bankName: event.target.value });
                setError("");
              }}
            />
          </div>
          <div className="field">
            <label htmlFor="sell-bank-account">Account number</label>
            <input
              id="sell-bank-account"
              type="text"
              inputMode="numeric"
              autoComplete="off"
              value={payout.bankAccountNumber}
              onChange={(event) => {
                onPayoutChange({
                  bankAccountNumber: event.target.value.replace(/\D/g, "").slice(0, 20),
                });
                setError("");
              }}
            />
          </div>
          <div className="field">
            <label htmlFor="sell-bank-ifsc">IFSC code</label>
            <input
              id="sell-bank-ifsc"
              type="text"
              autoCapitalize="characters"
              maxLength={11}
              value={payout.bankIfsc}
              onChange={(event) => {
                onPayoutChange({ bankIfsc: event.target.value.toUpperCase() });
                setError("");
              }}
            />
          </div>
        </div>
        <DocumentField
          id="sell-passbook"
          label="Bank passbook photo"
          hint="Upload the page showing the account holder, account number and IFSC."
          value={payout.passbook}
          onChange={(passbook) => {
            onPayoutChange({ passbook });
            setError("");
          }}
        />
      </div>

      <div className="sell-form-section">
        <h2 className="sell-form-title">Contract and agreement</h2>
        <div className="field sell-contract-tier">
          <label htmlFor="sell-contract-tier">Contract tier</label>
          <select
            id="sell-contract-tier"
            value={tierCode}
            disabled={tiers.length === 0}
            onChange={(event) => {
              onTierChange(event.target.value);
              setError("");
            }}
          >
            <option value="">{tiers.length ? "Choose a contract tier" : "Loading tiers…"}</option>
            {tiers.map((tier) => (
              <option key={tier.tierCode} value={tier.tierCode}>
                {tier.name} · {tier.commissionPct}% commission
              </option>
            ))}
          </select>
        </div>

        <fieldset className="sell-agreements">
          <legend>Agreements</legend>
          <AgreementCheckbox
            id="sell-terms-agreement"
            checked={agreements.terms}
            onChange={(checked) => onAgreementChange("terms", checked)}
          >
            I accept the{" "}
            <a href="/terms" target="_blank" rel="noreferrer">
              Terms of Service
            </a>
          </AgreementCheckbox>
          <AgreementCheckbox
            id="sell-partner-agreement"
            checked={agreements.partner}
            onChange={(checked) => onAgreementChange("partner", checked)}
          >
            I accept the{" "}
            <a href="/seller-terms" target="_blank" rel="noreferrer">
              Seller / Partner Agreement
            </a>
          </AgreementCheckbox>
          <AgreementCheckbox
            id="sell-content-agreement"
            checked={agreements.content}
            onChange={(checked) => onAgreementChange("content", checked)}
          >
            I grant Faazio permission to use my shop name, photos and listing content to present the
            shop
          </AgreementCheckbox>
        </fieldset>
      </div>

      {error ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="sell-step-actions sell-step-actions-between">
        <button type="button" className="btn btn-outline" onClick={onBack}>
          Back to business details
        </button>
        <button type="submit" className="btn btn-primary sell-submit" disabled={submitting}>
          {submitting ? "Submitting application…" : "Submit application"}
        </button>
      </div>
    </form>
  );
}

function AgreementCheckbox({
  id,
  checked,
  onChange,
  children,
}: {
  id: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  children: ReactNode;
}) {
  return (
    <label className="sell-agreement" htmlFor={id}>
      <input
        id={id}
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span>{children}</span>
    </label>
  );
}
