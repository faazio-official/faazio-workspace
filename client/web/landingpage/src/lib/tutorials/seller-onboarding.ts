/**
 * Seller onboarding walkthrough script.
 *
 * This is the single source of truth for chapter 1 of the `/help-centre` page.
 * The steps illustrate the customer-app application; the landing-page form is
 * documented separately in `docs/user-interaction-workflow/seller/onboarding/`.
 * The mobile screen is ONE scrolling form (Part 1 business account, Part 2 your
 * shops), not a set of separate screens, so the walkthrough keeps the same
 * screen mounted and moves through its real sections in document order:
 * My Account → business identity → KYC + payout → contract → shops → submit →
 * Pending review.
 *
 * Labels are copied (not imported) because the landing page is a separate
 * deploy and must not depend on `@data/*`.
 *
 * The walkthrough is illustrative: it never submits anything. Keep it in step
 * with the docs; if the mobile flow changes, change this file in the same PR.
 */

export type SellerTourScreen = "account" | "registration" | "review";

export type SellerTourAction = "tap" | "type";

export type SellerTourStep = {
  /** Stable anchor id, also used as the React key (`#step-entry`). */
  id: string;
  screen: SellerTourScreen;
  /** Must match a `data-tour-target` in the matching screen. */
  target: string;
  action: SellerTourAction;
  /** The exact visible label the step presses, named on the stage. */
  control: string;
  title: string;
  detail: string;
  /** Dwell time in Watch mode, after the tap. */
  holdMs: number;
};

/**
 * One status line shared with `/partners` so the two pages cannot disagree.
 */
export const SELLER_ONBOARDING_STATUS =
  "Apply on this page in two steps. The partner team reviews your application.";

/**
 * The mobile application walkthrough in document order: entry → business identity
 * → payout → contract and signature → shops → submit → Pending review.
 */
export const SELLER_TOUR_STEPS: readonly SellerTourStep[] = [
  {
    id: "entry",
    screen: "account",
    target: "sell-with-us",
    action: "tap",
    control: "Sell with us",
    title: "Open My Account and tap Sell with us",
    detail:
      "In the Faazio app, Sell with us sits under Earn with us in your account menu, below the FaazioCoins streak card.",
    holdMs: 1500,
  },
  {
    id: "business",
    screen: "registration",
    target: "owner-name",
    action: "type",
    control: "Owner name",
    title: "Add your business identity",
    detail:
      "Your owner name and PAN (GSTIN is optional), plus the address, phone and email the review team contacts.",
    holdMs: 1900,
  },
  {
    id: "payout",
    screen: "registration",
    target: "payout-account",
    action: "type",
    control: "Account number",
    title: "Add the payout account and passbook",
    detail:
      "Bank name, account number, IFSC and beneficiary, with the passbook photo. The full account number goes to the payment provider, never stored by Faazio.",
    holdMs: 1900,
  },
  {
    id: "contract",
    screen: "registration",
    target: "contract-tier",
    action: "tap",
    control: "Contract tier",
    title: "Pick the contract tier and accept the agreements",
    detail:
      "Faazio's rate card sets the commission and payout days. You then accept the Terms, the Seller / Partner Agreement and the content licence.",
    holdMs: 2200,
  },
  {
    id: "signature",
    screen: "registration",
    target: "otp",
    action: "type",
    control: "Send OTP",
    title: "Verify your phone — the digital signature",
    detail:
      "A one-time code sent by Firebase verifies the mobile applicant before the application is submitted.",
    holdMs: 2200,
  },
  {
    id: "shops",
    screen: "registration",
    target: "shop-app",
    action: "tap",
    control: "App",
    title: "Add each shop you sell from",
    detail:
      "Every shop picks its app, category, platform fee, licence, map pin and at least one photo of the shop front. The first pin sets your state and district.",
    holdMs: 2200,
  },
  {
    id: "submit",
    screen: "registration",
    target: "submit-for-review",
    action: "tap",
    control: "Submit for review",
    title: "Submit for review",
    detail:
      "Submit follows phone verification once the passbook, tier, agreements and each shop's details and photos are complete.",
    holdMs: 2000,
  },
  {
    id: "review",
    screen: "review",
    target: "review-done",
    action: "tap",
    control: "Done",
    title: "Pending review",
    detail:
      "The application reaches Faazio as Pending review with its application ID, shops, contract and compliance status. Nothing is approved automatically.",
    holdMs: 2400,
  },
];
