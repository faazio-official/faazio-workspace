import { useState } from "react";
import { HiOutlineArrowPath } from "react-icons/hi2";
import { DocumentField, type UploadState } from "./document-field";
import type { ContractTier } from "@/lib/gateway-client";
import {
  licenceFor,
  validatePayout,
  type PayoutDraft,
  type VendorDraft,
} from "@/lib/seller-registration";
import type { TierState } from "./seller-registration";

export function StepPayout({
  vendor,
  onVendorChange,
  payout,
  onPayoutChange,
  tier,
  defaultTier,
  tierCode,
  onRetryTiers,
  onBack,
  onSubmit,
  submitting,
  documentsBlocked,
  onDocumentState,
}: {
  vendor: VendorDraft;
  onVendorChange: (patch: Partial<VendorDraft>) => void;
  payout: PayoutDraft;
  onPayoutChange: (patch: Partial<PayoutDraft>) => void;
  tier: TierState;
  defaultTier: ContractTier | null;
  tierCode: string;
  onRetryTiers: () => void;
  onBack: () => void;
  onSubmit: () => void;
  submitting: boolean;
  /** A document upload is in flight or failed: submission waits until every document is stored. */
  documentsBlocked: boolean;
  onDocumentState: (id: "licence" | "passbook", state: UploadState) => void;
}) {
  const [error, setError] = useState("");
  const licence = licenceFor(vendor);
  const tierUsable = tier.status === "ready" && (defaultTier !== null || tier.tiers.length > 0);

  function submit() {
    if (documentsBlocked) {
      setError("Finish or retry the document upload below before submitting the application.");
      return;
    }
    const problem = validatePayout(payout, vendor, tierCode);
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
            onStateChange={(state) => onDocumentState("licence", state)}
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
          onStateChange={(state) => onDocumentState("passbook", state)}
        />
      </div>

      {!tierUsable ? (
        <div className="field-retry-row" role="alert">
          <span className="field-error">
            {tier.status === "loading"
              ? "Checking the current rate card…"
              : tier.error ||
                "No contract tiers are available right now, so the application cannot be submitted."}
          </span>
          {tier.status !== "loading" ? (
            <button type="button" className="field-retry" onClick={onRetryTiers}>
              <HiOutlineArrowPath aria-hidden="true" />
              Retry
            </button>
          ) : null}
        </div>
      ) : null}

      {error ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : null}
      {documentsBlocked ? (
        <p className="field-hint" role="status">
          Submitting stays disabled until every document below finishes uploading.
        </p>
      ) : null}
      <div className="sell-step-actions sell-step-actions-between">
        <button type="button" className="btn btn-outline" onClick={onBack}>
          Back to business details
        </button>
        <button
          type="submit"
          className="btn btn-primary sell-submit"
          disabled={submitting || !tierUsable || documentsBlocked}
        >
          {submitting ? "Submitting application…" : "Submit application"}
        </button>
      </div>
    </form>
  );
}
