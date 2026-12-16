"use client";

import type { ReactNode } from "react";

import type { SellerDraftDetails, SellerDraftRecord } from "@/data/types";

/**
 * The in-progress "Sell with us" application as the merchant's own form, section for section: the
 * printed-application surface (`--statement`), the same block order and wording as the customer app,
 * and an attachment stamp per captured slot. Support reads it back over the phone and continues
 * exactly where the merchant stopped, so empty answers stay visible instead of being hidden.
 */

/** Every question the app asks, in form order — used for the "answered" meter. */
function answeredCount(d: SellerDraftDetails): { answered: number; total: number } {
  const photos = d.photos ?? {};
  const answers = [
    d.ownerName,
    d.ownerPhone,
    d.shopName,
    d.shopPhone,
    d.contactEmail,
    d.shopAddress,
    d.businessAddress,
    d.category,
    d.pinned ? "pinned" : "",
    photos.shop === "captured" ? "captured" : "",
    d.pan,
    d.licenceLabel,
    d.licenceNumber,
    photos.licence === "captured" ? "captured" : "",
    d.bankBeneficiary,
    d.bankName,
    d.bankAccount,
    d.bankIfsc,
    photos.passbook === "captured" ? "captured" : "",
  ];
  return { answered: answers.filter(Boolean).length, total: answers.length };
}

function stepLabel(step: number): string {
  if (step <= 1) return "Stopped at step 1 of 2 — business account";
  return "Reached step 2 of 2 — licence & payout";
}

/** The Food diet the merchant picked (0211), as the same words the app showed them. */
const DIET_LABELS: Record<string, string> = {
  VEG: "Pure Veg",
  NON_VEG: "Non-Veg",
  BOTH: "Veg & Non-Veg",
};

/** The sub-categories a draft carries: the labels it mirrored, else the ids it stored (0211). */
function subCategoryPills(d: SellerDraftDetails): string[] {
  if (d.subCategoryLabels && d.subCategoryLabels.length > 0) return d.subCategoryLabels;
  return d.subCategoryIds ?? [];
}

/** The restaurant types a Food draft carries: the labels it mirrored, else the ids (0229). */
function categoryPills(d: SellerDraftDetails): string[] {
  if (d.categoryLabels && d.categoryLabels.length > 0) return d.categoryLabels;
  return d.categoryIds ?? [];
}

function savedLabel(iso: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "Last saved —";
  return `Last typed ${at.toLocaleString(undefined, {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  })}`;
}

function Field({
  label,
  value,
  wide,
  mono,
}: {
  label: string;
  value?: string | undefined;
  wide?: boolean;
  mono?: boolean;
}) {
  const filled = Boolean(value && value.trim());
  return (
    <div className={wide ? "sm:col-span-2" : undefined}>
      <dt className="text-[10px] font-medium uppercase tracking-[0.09em] text-statement-muted">
        {label}
      </dt>
      <dd
        className={`mt-0.5 border-b border-statement-rule pb-1.5 text-[13px] leading-5 ${
          filled
            ? `text-statement-foreground ${mono ? "font-medium tabular-nums tracking-wide" : ""}`
            : "italic text-statement-muted"
        }`}
      >
        {filled ? value : "Not answered"}
      </dd>
    </div>
  );
}

function Attachment({
  label,
  status,
}: {
  label: string;
  status?: string | undefined;
}) {
  const captured = status === "captured";
  return (
    <div className="flex items-center justify-between gap-3 border-b border-dashed border-statement-rule py-1.5">
      <span className="text-[13px] leading-5 text-statement-foreground">{label}</span>
      <span
        className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.08em] ${
          captured
            ? "border-transparent bg-success-soft text-success"
            : "border-statement-rule text-statement-muted"
        }`}
      >
        {captured ? "Captured" : "Missing"}
      </span>
    </div>
  );
}

function FormSection({
  index,
  title,
  children,
}: {
  index: string;
  title: string;
  children: ReactNode;
}) {
  return (
    <section className="border-t border-statement-rule px-5 py-4 first:border-t-0">
      <h3 className="flex items-baseline gap-2 text-[13px] font-semibold text-statement-foreground">
        <span className="text-[10px] font-medium tabular-nums text-statement-muted">{index}</span>
        {title}
      </h3>
      {children}
    </section>
  );
}

export function DraftFormView({ draft }: { draft: SellerDraftRecord }) {
  const stored: SellerDraftDetails = draft.details ?? {};
  // Rows written before migration 0184 carry the three identity answers in their own columns and an
  // empty `details`; read them through so the form never claims the merchant left those blank.
  const d: SellerDraftDetails = {
    ...stored,
    ownerName: stored.ownerName || draft.ownerName,
    ownerPhone: stored.ownerPhone || draft.contactPhone,
    shopName: stored.shopName || draft.shopName,
  };
  const { answered, total } = answeredCount(d);
  const photos = d.photos ?? {};
  const pct = Math.round((answered / total) * 100);
  const categoryName = d.categoryLabel || d.category || "";
  const pills = subCategoryPills(d);
  const rootPills = categoryPills(d);
  const pin =
    d.pinned && typeof d.latitude === "number" && typeof d.longitude === "number"
      ? `${d.latitude.toFixed(5)}, ${d.longitude.toFixed(5)}`
      : "";

  return (
    <article
      className="overflow-hidden rounded-[18px] border border-statement-rule bg-statement text-statement-foreground"
      aria-label="Sell with us application as last typed"
    >
      <header className="px-5 pb-4 pt-5">
        <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-statement-muted">
          Faazio · Sell with us
        </p>
        <h2 className="mt-1 text-[19px] font-bold tracking-[-0.01em]">
          {d.shopName?.trim() || draft.shopName || "Untitled shop"}
        </h2>
        <p className="mt-0.5 text-[12px] text-statement-muted">
          {categoryName ? `${categoryName} · ` : ""}
          {stepLabel(draft.step)} · {savedLabel(draft.updatedAt)}
        </p>

        <div className="mt-3 flex items-center gap-3" aria-label={`${answered} of ${total} questions answered`}>
          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-statement-rule/70">
            <div
              className="h-full rounded-full bg-statement-foreground/80 transition-[width] duration-300"
              style={{ width: `${pct}%` }}
            />
          </div>
          <span className="text-[11px] font-medium tabular-nums text-statement-muted">
            {answered}/{total} answered
          </span>
        </div>
      </header>

      <FormSection index="01" title="Business account">
        <dl className="mt-3 grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-2">
          <Field label="Owner name" value={d.ownerName} />
          <Field
            label="Owner number"
            value={[d.ownerPhoneCountry, d.ownerPhone].filter(Boolean).join(" ")}
            mono
          />
          <Field label="Shop name" value={d.shopName} />
          <div>
            <dt className="flex items-center gap-1.5 text-[10px] font-medium uppercase tracking-[0.09em] text-statement-muted">
              Shop number
              {d.shopPhoneSameAsOwner ? (
                <span className="rounded-full border border-statement-rule px-1.5 py-0.5 text-[9px] normal-case tracking-normal text-statement-foreground">
                  Same as owner
                </span>
              ) : null}
            </dt>
            <dd
              className={`mt-0.5 border-b border-statement-rule pb-1.5 text-[13px] leading-5 ${
                d.shopPhone?.trim() ? "font-medium tabular-nums tracking-wide text-statement-foreground" : "italic text-statement-muted"
              }`}
            >
              {d.shopPhone?.trim() || "Not answered"}
            </dd>
          </div>
          <Field label="Contact email" value={d.contactEmail} />
          <Field
            label="Category"
            value={[categoryName, d.categoryPath].filter(Boolean).join(" · ")}
          />
          {rootPills.length > 0 ? (
            <div className="sm:col-span-2">
              <dt className="text-[10px] font-medium uppercase tracking-[0.09em] text-statement-muted">
                Restaurant types
              </dt>
              <dd className="mt-1 flex flex-wrap gap-1.5">
                {rootPills.map((label) => (
                  <span
                    key={label}
                    className="rounded-full border border-statement-rule px-2 py-0.5 text-[12px] text-statement-foreground"
                  >
                    {label}
                  </span>
                ))}
              </dd>
            </div>
          ) : null}
          {pills.length > 0 ? (
            <div className="sm:col-span-2">
              <dt className="text-[10px] font-medium uppercase tracking-[0.09em] text-statement-muted">
                Sub-categories
              </dt>
              <dd className="mt-1 flex flex-wrap gap-1.5">
                {pills.map((label) => (
                  <span
                    key={label}
                    className="rounded-full border border-statement-rule px-2 py-0.5 text-[12px] text-statement-foreground"
                  >
                    {label}
                  </span>
                ))}
              </dd>
            </div>
          ) : null}
          {d.dietaryMode ? (
            <Field
              label="Diet"
              value={DIET_LABELS[d.dietaryMode] ?? d.dietaryMode}
            />
          ) : null}
          <Field label="Shop address" value={d.shopAddress} wide />
          <Field label="Business address" value={d.businessAddress} wide />
        </dl>

        <div className="mt-3 space-y-1">
          <Attachment label="Shop photo" status={photos.shop} />
          <div className="flex items-center justify-between gap-3 border-b border-dashed border-statement-rule py-1.5">
            <span className="text-[13px] leading-5">
              Shop location
              {d.pinAddress ? (
                <span className="block text-[11px] text-statement-muted">{d.pinAddress}</span>
              ) : null}
            </span>
            <span
              className={`shrink-0 text-[10px] font-semibold uppercase tracking-[0.08em] ${
                pin ? "text-statement-foreground tabular-nums" : "text-statement-muted"
              }`}
            >
              {pin || "Not pinned"}
            </span>
          </div>
        </div>
      </FormSection>

      <FormSection index="02" title="Owner PAN & licence">
        <dl className="mt-3 grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-2">
          <Field label="Owner PAN number" value={d.pan} mono />
          <Field label="GSTIN (if any)" value={d.gstin} mono />
          <Field label={d.licenceLabel || "Licence / certificate"} value={d.licenceNumber} mono wide />
        </dl>
        <div className="mt-3 space-y-1">
          <Attachment
            label={`${d.licenceLabel || "Licence"} document`}
            status={photos.licence}
          />
        </div>
      </FormSection>

      <FormSection index="03" title="Payout account">
        <dl className="mt-3 grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-2">
          <Field label="Beneficiary name" value={d.bankBeneficiary} />
          <Field label="Bank name" value={d.bankName} />
          <Field label="Bank account number" value={d.bankAccount} mono />
          <Field label="IFSC code" value={d.bankIfsc} mono />
        </dl>
        <div className="mt-3 space-y-1">
          <Attachment label="Passbook page with account number and IFSC" status={photos.passbook} />
        </div>
      </FormSection>

      <FormSection index="04" title="Rate card">
        <dl className="mt-3 grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-2">
          <Field label="Contract tier" value={d.tierCode} mono />
          <Field
            label="Platform fee"
            value={d.platformFee ? `${d.platformFee}%` : ""}
            mono
          />
          {d.stateCode ? (
            <Field
              label="Shop district"
              value={[d.stateCode, d.districtCode].filter(Boolean).join(" · ")}
              mono
            />
          ) : null}
        </dl>
      </FormSection>
    </article>
  );
}
