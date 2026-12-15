"use client";
// Firebase phone-OTP for the seller's setup screen (0232), over Firebase Auth's Identity Toolkit REST
// API with reCAPTCHA Enterprise — no SDK bundle in the portal. The flow is the same one the Firebase
// Web SDK performs: request a verification code for the registered number, read the 6-digit code the
// seller types, and exchange the session for a Firebase ID token. The gateway verifies that token
// with its own Firebase project id before it records `otp_verified`, so nothing here is trusted on
// its own. Configure the project with NEXT_PUBLIC_FIREBASE_* (see .env.example); without them the
// setup screen says so instead of offering an OTP field that can never be sent.

const IDENTITY_TOOLKIT = "https://identitytoolkit.googleapis.com/v1";
const RECAPTCHA_SCRIPT = "https://www.google.com/recaptcha/enterprise.js";

function config() {
  return {
    apiKey: process.env["NEXT_PUBLIC_FIREBASE_API_KEY"] ?? "",
    projectId: process.env["NEXT_PUBLIC_FIREBASE_PROJECT_ID"] ?? "",
    appId: process.env["NEXT_PUBLIC_FIREBASE_APP_ID"] ?? "",
    recaptchaSiteKey: process.env["NEXT_PUBLIC_FIREBASE_RECAPTCHA_SITE_KEY"] ?? "",
  };
}

/** True when the Firebase web project and its reCAPTCHA site key are configured for phone sign-in. */
export function firebaseConfigured(): boolean {
  const c = config();
  return Boolean(c.apiKey && c.projectId && c.appId && c.recaptchaSiteKey);
}

interface RecaptchaEnterprise {
  execute(siteKey: string, options: { action: string }): Promise<string>;
}

let recaptchaLoading: Promise<void> | null = null;

/** Loads Google's reCAPTCHA Enterprise script once, for the configured site key. */
function loadRecaptcha(siteKey: string): Promise<void> {
  if (recaptchaLoading) return recaptchaLoading;
  recaptchaLoading = new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>("script[data-faazio-recaptcha]");
    if (existing) {
      resolve();
      return;
    }
    const script = document.createElement("script");
    script.src = `${RECAPTCHA_SCRIPT}?render=${encodeURIComponent(siteKey)}`;
    script.async = true;
    script.dataset["faazioRecaptcha"] = "1";
    script.onload = () => resolve();
    script.onerror = () => reject(new Error("Could not load Google reCAPTCHA"));
    document.head.appendChild(script);
  });
  return recaptchaLoading;
}

function enterpriseRecaptcha(): RecaptchaEnterprise | null {
  const w = window as unknown as { grecaptcha?: { enterprise?: RecaptchaEnterprise } };
  return w.grecaptcha?.enterprise ?? null;
}

async function readError(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { error?: { message?: string } };
    const message = body.error?.message;
    if (message) return message;
  } catch {
    // A non-JSON body keeps the status as the message.
  }
  return `Request failed (${res.status})`;
}

/**
 * Sends the one-time code to `phoneNumber` (E.164, the account's registered number) and returns the
 * Firebase `sessionInfo` the confirmation step needs.
 */
export async function sendPhoneOtp(phoneNumber: string): Promise<string> {
  const { apiKey, recaptchaSiteKey } = config();
  if (!apiKey || !recaptchaSiteKey) {
    throw new Error("Phone verification is not configured for this portal build");
  }
  await loadRecaptcha(recaptchaSiteKey);
  const recaptcha = enterpriseRecaptcha();
  if (!recaptcha) throw new Error("Google reCAPTCHA did not load — try again");
  const recaptchaToken = await recaptcha.execute(recaptchaSiteKey, {
    action: "signInWithPhoneNumber",
  });
  const res = await fetch(
    `${IDENTITY_TOOLKIT}/accounts:sendVerificationCode?key=${encodeURIComponent(apiKey)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phoneNumber, recaptchaToken }),
    },
  );
  if (!res.ok) throw new Error(await readError(res));
  const body = (await res.json()) as { sessionInfo?: string };
  if (!body.sessionInfo) throw new Error("Firebase returned no verification session");
  return body.sessionInfo;
}

/** Exchanges the 6-digit code for a Firebase ID token, which the gateway verifies. */
export async function confirmPhoneOtp(sessionInfo: string, code: string): Promise<string> {
  const { apiKey } = config();
  if (!apiKey) throw new Error("Phone verification is not configured for this portal build");
  const res = await fetch(
    `${IDENTITY_TOOLKIT}/accounts:signInWithPhoneNumber?key=${encodeURIComponent(apiKey)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionInfo, code }),
    },
  );
  if (!res.ok) throw new Error(await readError(res));
  const body = (await res.json()) as { idToken?: string };
  if (!body.idToken) throw new Error("Firebase returned no ID token");
  return body.idToken;
}
