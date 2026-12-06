import { useState } from "react";
import { DocumentField } from "./document-field";
import { validateAccount, type AccountDraft } from "@/lib/seller-registration";

/**
 * Step 1 — the account behind the shops: identity, contact and payout details.
 *
 * Same fields, same order and same copy as the mobile step 1; the passbook photo is uploaded to R2 the
 * moment it is picked and only its key travels with the application.
 */
export function StepAccount({
  form,
  onChange,
  onNext,
  getToken,
  ownerId,
}: {
  form: AccountDraft;
  onChange: (patch: Partial<AccountDraft>) => void;
  onNext: () => void;
  getToken: () => Promise<string>;
  ownerId: string;
}) {
  const [error, setError] = useState("");

  function next() {
    const problem = validateAccount(form);
    if (problem) {
      setError(problem);
      return;
    }
    setError("");
    onNext();
  }

  const field = (key: keyof AccountDraft) => ({
    value: form[key] as string,
    onChange: (event: { target: { value: string } }) => {
      onChange({ [key]: event.target.value } as Partial<AccountDraft>);
      setError("");
    },
  });

  return (
    <form
      className="sell-form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        next();
      }}
    >
      <div className="sell-form-grid">
        <div className="field">
          <label htmlFor="sell-owner-name">Owner name</label>
          <input
            id="sell-owner-name"
            type="text"
            autoComplete="name"
            placeholder="As printed on your PAN"
            {...field("ownerName")}
          />
        </div>
        <div className="field">
          <label htmlFor="sell-owner-phone">Owner mobile number</label>
          <input
            id="sell-owner-phone"
            type="tel"
            inputMode="numeric"
            autoComplete="tel-national"
            placeholder="98765 43210"
            {...field("contactPhone")}
          />
          <p className="field-hint">The number a customer or the partner team would call.</p>
        </div>
        <div className="field">
          <label htmlFor="sell-owner-email">Contact email</label>
          <input
            id="sell-owner-email"
            type="email"
            autoComplete="email"
            placeholder="you@yourshop.in"
            {...field("contactEmail")}
          />
        </div>
        <div className="field">
          <label htmlFor="sell-pan">Owner PAN</label>
          <input
            id="sell-pan"
            type="text"
            autoCapitalize="characters"
            maxLength={10}
            placeholder="ABCDE1234F"
            {...field("pan")}
          />
          <p className="field-hint">Required for payouts.</p>
        </div>
        <div className="field">
          <label htmlFor="sell-gstin">GSTIN (optional)</label>
          <input
            id="sell-gstin"
            type="text"
            autoCapitalize="characters"
            maxLength={15}
            placeholder="33ABCDE1234F1Z5"
            {...field("gstin")}
          />
          <p className="field-hint">Leave blank if the shop is not GST-registered.</p>
        </div>
      </div>

      <h3 className="sell-form-heading">Payouts</h3>
      <div className="sell-form-grid">
        <div className="field">
          <label htmlFor="sell-bank-beneficiary">Beneficiary name</label>
          <input
            id="sell-bank-beneficiary"
            type="text"
            autoComplete="name"
            placeholder="Name on the bank account"
            {...field("bankBeneficiary")}
          />
        </div>
        <div className="field">
          <label htmlFor="sell-bank-name">Bank name</label>
          <input
            id="sell-bank-name"
            type="text"
            placeholder="HDFC Bank"
            {...field("bankName")}
          />
        </div>
        <div className="field">
          <label htmlFor="sell-bank-account">Account number</label>
          <input
            id="sell-bank-account"
            type="text"
            inputMode="numeric"
            autoComplete="off"
            placeholder="Digits only"
            {...field("bankAccountNumber")}
          />
        </div>
        <div className="field">
          <label htmlFor="sell-bank-ifsc">IFSC code</label>
          <input
            id="sell-bank-ifsc"
            type="text"
            autoCapitalize="characters"
            maxLength={11}
            placeholder="HDFC0001234"
            {...field("bankIfsc")}
          />
        </div>
      </div>

      <DocumentField
        id="sell-passbook"
        label="Bank passbook photo"
        hint="A photo of the passbook page with the account number and IFSC visible."
        value={form.passbook}
        onChange={(next) => onChange({ passbook: next })}
        getToken={getToken}
        ownerId={ownerId}
      />

      {error ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : null}

      <div className="sell-step-actions">
        <button type="submit" className="btn btn-primary sell-submit">
          Continue to shop details
        </button>
      </div>
    </form>
  );
}
