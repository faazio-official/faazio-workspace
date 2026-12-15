"use client";
// Firebase phone-OTP for the seller's setup screen (0232), over Firebase Auth's Identity Toolkit REST
// API — no SDK bundle in the portal. The flow is the same one the Firebase Web SDK performs: request
// a verification code for the registered number, read the 6-digit code the seller types, and exchange
// the session for a Firebase ID token. The gateway verifies that token with its own Firebase project
// id before it records `otp_verified`, so nothing here is trusted on its own. Configure the project
// with NEXT_PUBLIC_FIREBASE_API_KEY / _PROJECT_ID / _APP_ID (see .env.example); without them the
// setup screen says so instead of offering an OTP field that can never be sent.
//
// reCAPTCHA: Identity Toolkit's sendVerificationCode always requires a recaptchaToken. When
// NEXT_PUBLIC_FIREBASE_RECAPTCHA_SITE_KEY is set, the enterprise flow (enterprise.js, action
// "signInWithPhoneNumber") is kept for Firebase projects that have reCAPTCHA Enterprise enabled.
// By default — key unset — the standard invisible reCAPTCHA is used with Firebase's own project
// site key, fetched from /recaptchaParams with the web API key, exactly as the Firebase Web SDK
// does under the hood: a hidden widget is rendered once and executed per send.

const IDENTITY_TOOLKIT = "https://identitytoolkit.googleapis.com/v1";
const RECAPTCHA_ENTERPRISE_SCRIPT = "https://www.google.com/recaptcha/enterprise.js";
const RECAPTCHA_V2_SCRIPT = "https://www.google.com/recaptcha/api.js?render=explicit";
const RECAPTCHA_SLOT_ID = "faazio-recaptcha-slot";

function config() {
  return {
    apiKey: process.env["NEXT_PUBLIC_FIREBASE_API_KEY"] ?? "",
    projectId: process.env["NEXT_PUBLIC_FIREBASE_PROJECT_ID"] ?? "",
    appId: process.env["NEXT_PUBLIC_FIREBASE_APP_ID"] ?? "",
    recaptchaSiteKey: process.env["NEXT_PUBLIC_FIREBASE_RECAPTCHA_SITE_KEY"] ?? "",
  };
}

/** True when the Firebase web project is configured for phone sign-in. The reCAPTCHA site key is
 * optional: unset, the standard invisible reCAPTCHA with Firebase's own project site key is used. */
export function firebaseConfigured(): boolean {
  const c = config();
  return Boolean(c.apiKey && c.projectId && c.appId);
}

interface RecaptchaEnterprise {
  execute(siteKey: string, options: { action: string }): Promise<string>;
}

// Standard reCAPTCHA v2, the subset of window.grecaptcha this flow needs.
interface GrecaptchaV2 {
  ready(callback: () => void): void;
  render(
    element: HTMLElement,
    params: {
      sitekey: string;
      size?: string;
      callback?: (token: string) => void;
      "error-callback"?: () => boolean | void;
      "expired-callback"?: () => void;
    },
  ): number;
  reset(widgetId?: number): void;
  execute(widgetId?: number): Promise<string>;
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
    script.src = `${RECAPTCHA_ENTERPRISE_SCRIPT}?render=${encodeURIComponent(siteKey)}`;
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

/** Enterprise path: a token from the explicitly configured reCAPTCHA Enterprise site key. */
async function enterpriseRecaptchaToken(siteKey: string): Promise<string> {
  await loadRecaptcha(siteKey);
  const recaptcha = enterpriseRecaptcha();
  if (!recaptcha) throw new Error("Google reCAPTCHA Enterprise did not load — try again");
  return recaptcha.execute(siteKey, { action: "signInWithPhoneNumber" });
}

let recaptchaV2Loading: Promise<void> | null = null;
let v2WidgetId: number | null = null;
let v2SiteKey: string | null = null;

/** Loads Google's standard reCAPTCHA v2 script once, in explicit-render mode. */
function loadRecaptchaV2(): Promise<void> {
  if (recaptchaV2Loading) return recaptchaV2Loading;
  recaptchaV2Loading = new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>("script[data-faazio-recaptcha-v2]");
    if (existing) {
      resolve();
      return;
    }
    const script = document.createElement("script");
    script.src = RECAPTCHA_V2_SCRIPT;
    script.async = true;
    script.dataset["faazioRecaptchaV2"] = "1";
    script.onload = () => resolve();
    script.onerror = () => reject(new Error("Could not load Google reCAPTCHA"));
    document.head.appendChild(script);
  });
  return recaptchaV2Loading;
}

function grecaptchaV2(): GrecaptchaV2 | null {
  const w = window as unknown as { grecaptcha?: GrecaptchaV2 };
  return w.grecaptcha ?? null;
}

/**
 * Standard path: a token from the project's own reCAPTCHA site key, fetched from Identity Toolkit's
 * /recaptchaParams with the web API key, then executed through a hidden invisible widget on body.
 * Tokens are single-use, so the widget is reset before every execute; a changed site key re-renders
 * the widget from scratch.
 */
async function standardRecaptchaToken(apiKey: string): Promise<string> {
  const res = await fetch(
    `${IDENTITY_TOOLKIT}/recaptchaParams?key=${encodeURIComponent(apiKey)}`,
  );
  if (!res.ok) throw new Error(await readError(res));
  const body = (await res.json()) as { recaptchaSiteKey?: string };
  const siteKey = body.recaptchaSiteKey;
  if (!siteKey) throw new Error("Firebase returned no reCAPTCHA site key");

  await loadRecaptchaV2();
  const g = grecaptchaV2();
  if (!g) throw new Error("Google reCAPTCHA did not load — try again");
  return new Promise<string>((resolve, reject) => {
    g.ready(() => {
      try {
        let settled = false;
        const finish = (run: () => void) => {
          if (!settled) {
            settled = true;
            run();
          }
        };
        if (v2SiteKey !== siteKey) {
          // (Re)create the slot so the widget is always bound to the current site key.
          document.getElementById(RECAPTCHA_SLOT_ID)?.remove();
          const slot = document.createElement("div");
          slot.id = RECAPTCHA_SLOT_ID;
          slot.style.display = "none";
          document.body.appendChild(slot);
          v2WidgetId = g.render(slot, {
            sitekey: siteKey,
            size: "invisible",
            callback: (token: string) => finish(() => resolve(token)),
            "error-callback": () => {
              finish(() => reject(new Error("Google reCAPTCHA rejected the request — try again")));
              return true;
            },
          });
          v2SiteKey = siteKey;
        } else if (v2WidgetId !== null) {
          g.reset(v2WidgetId);
        }
        if (v2WidgetId === null) {
          throw new Error("Google reCAPTCHA widget is not ready — try again");
        }
        g.execute(v2WidgetId)
          .then((token) => finish(() => resolve(token)))
          .catch((err: unknown) =>
            finish(() => reject(err instanceof Error ? err : new Error(String(err)))),
          );
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  });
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
  if (!apiKey) {
    throw new Error("Phone verification is not configured for this portal build");
  }
  const recaptchaToken = recaptchaSiteKey
    ? await enterpriseRecaptchaToken(recaptchaSiteKey)
    : await standardRecaptchaToken(apiKey);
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
