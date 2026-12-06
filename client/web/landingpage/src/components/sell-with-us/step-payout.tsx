import { useState, type ReactNode } from "react";
import { HiOutlineArrowPath } from "react-icons/hi2";
import { DocumentField } from "./document-field";
import type { ContractTier } from "@/lib/gateway-client";
import {
  licenceFor,
  validatePayout,
  type PayoutDraft,
  type VendorDraft,
} from "@/lib/seller-registration";
import type { ShopArea } from "@/lib/seller-geo";
import type { TierState } from "./seller-registration";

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
  area,
  tier,
  defaultTier,
  tierCode,
  onRetryTiers,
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
  area: ShopArea | null;
  tier: TierState;
  defaultTier: ContractTier | null;
  tierCode: string;
  onRetryTiers: () => void;
  agreements: Agreements;
  onAgreementChange: (key: keyof Agreements, value: boolean) => void;
  onBack: () => void;
  onSubmit: () => void;
  submitting: boolean;
}) {
  const [error, setError] = useState("");
  const licence = licenceFor(vendor);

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

  const selectedTier =
    tier.tiers.find((row) => row.tierCode === tierCode) ?? (defaultTier ? defaultTier : null);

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
        <h2 className="sell-form-title">Owner PAN &amp; licence</h2>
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
        </div>

        <div className="sell-form-grid sell-licence-fields">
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
        <h2 className="sell-form-title">Rate card and agreement</h2>
        <div className="sell-tier" aria-live="polite">
          <span className="sell-tier-label">Contract tier</span>
          {tier.status === "loading" ? (
            <p className="sell-tier-note">
              <span className="sell-skeleton" aria-hidden="true" />
              Loading the rate card…
            </p>
          ) : tier.status === "error" ? (
            <div className="field-retry-row">
              <span className="field-error" role="alert">
                {tier.error || "Contract tiers could not be loaded."}
              </span>
              <button type="button" className="field-retry" onClick={onRetryTiers}>
                <HiOutlineArrowPath aria-hidden="true" />
                Retry
              </button>
            </div>
          ) : selectedTier ? (
            <>
              <p className="sell-tier-value">
                <strong>{selectedTier.name}</strong>
                <span>
                  {selectedTier.commissionPct}% commission · paid out every{" "}
                  {selectedTier.settlementDays} days
                </span>
              </p>
              <span className="field-hint">
                Faazio puts your shop on the lowest-commission tier it publishes.{" "}
                {selectedTier.description}
              </span>
            </>
          ) : (
            <div className="field-retry-row">
              <span className="field-error" role="alert">
                No contract tiers are available right now, so the application cannot be submitted.
              </span>
              <button type="button" className="field-retry" onClick={onRetryTiers}>
                <HiOutlineArrowPath aria-hidden="true" />
                Retry
              </button>
            </div>
          )}
          {area ? (
            <span className="field-hint">
              Serviceable area: {area.stateName} · {area.districtName}
            </span>
          ) : null}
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
        <button
          type="submit"
          className="btn btn-primary sell-submit"
          disabled={submitting || tier.status !== "ready" || !selectedTier}
        >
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
