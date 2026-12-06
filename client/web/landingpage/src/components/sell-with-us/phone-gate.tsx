import { useEffect, useRef, useState } from "react";
import type { User } from "firebase/auth";
import { RecaptchaVerifier, signInWithPhoneNumber, type ConfirmationResult } from "firebase/auth";
import { HiOutlineShieldCheck } from "react-icons/hi2";
import { firebaseAuth } from "@/lib/firebase";
import { isValidPhone, toE164 } from "@/lib/phone";

export interface VerifiedPhone {
  user: User;
  /** E.164 number Firebase verified. */
  phone: string;
}

/**
 * Step 0 — verify the owner's phone with a real Firebase OTP.
 *
 * The gateway will not accept an application whose token is not phone-verified, so this is the gate,
 * not decoration: no code is ever generated here and there is no bypass. When the build has no
 * Firebase Web config the gate says so plainly instead of pretending to send an SMS.
 */
export function PhoneGate({ onVerified }: { onVerified: (session: VerifiedPhone) => void }) {
  const recaptchaEl = useRef<HTMLDivElement | null>(null);
  const verifierRef = useRef<RecaptchaVerifier | null>(null);
  const [authAvailable, setAuthAvailable] = useState(true);
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [confirmation, setConfirmation] = useState<ConfirmationResult | null>(null);
  const [stage, setStage] = useState<"phone" | "code">("phone");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    setAuthAvailable(firebaseAuth() !== null);
  }, []);

  /** One verifier per page: Firebase ties it to the widget it rendered. */
  function verifier(): RecaptchaVerifier | null {
    const auth = firebaseAuth();
    if (!auth || !recaptchaEl.current) return null;
    if (!verifierRef.current) {
      verifierRef.current = new RecaptchaVerifier(auth, recaptchaEl.current, {
        size: "invisible",
      });
    }
    return verifierRef.current;
  }

  async function sendCode() {
    setError("");
    const auth = firebaseAuth();
    if (!auth) {
      setAuthAvailable(false);
      return;
    }
    const e164 = toE164(phone);
    if (!e164) {
      setError("Enter a valid 10-digit mobile number.");
      return;
    }
    const widget = verifier();
    if (!widget) {
      setAuthAvailable(false);
      return;
    }
    setBusy(true);
    try {
      const result = await signInWithPhoneNumber(auth, e164, widget);
      setConfirmation(result);
      setStage("code");
    } catch (err) {
      setError(
        describeAuthError(err) ??
          "We could not send the code. Check the number and try again in a minute.",
      );
      // A failed attempt invalidates the widget; a fresh one is built on the next try.
      verifierRef.current?.clear();
      verifierRef.current = null;
    } finally {
      setBusy(false);
    }
  }

  async function verifyCode() {
    setError("");
    if (!confirmation) return;
    if (!/^\d{6}$/.test(code.trim())) {
      setError("Enter the 6-digit code we sent.");
      return;
    }
    setBusy(true);
    try {
      const result = await confirmation.confirm(code.trim());
      const user = result.user;
      if (!user.phoneNumber) {
        setError("That number is not verified. Start again with your mobile number.");
        return;
      }
      onVerified({ user, phone: user.phoneNumber });
    } catch (err) {
      setError(describeAuthError(err) ?? "That code did not match. Check it and try again.");
    } finally {
      setBusy(false);
    }
  }

  if (!authAvailable) {
    return (
      <div className="sell-done sell-gate" role="status">
        <HiOutlineShieldCheck className="sell-done-icon" aria-hidden="true" />
        <h2>Phone verification is unavailable right now</h2>
        <p>
          This build has no Firebase Web configuration, so we cannot send the SMS code that proves
          your number. Nothing was submitted. Reach the partner team by phone and we will take the
          application with you.
        </p>
      </div>
    );
  }

  return (
    <div className="sell-gate">
      <div className="field">
        <label htmlFor="sell-otp-phone">Your mobile number</label>
        <div className="sell-phone-row">
          <span className="sell-phone-prefix" aria-hidden="true">
            +91
          </span>
          <input
            id="sell-otp-phone"
            type="tel"
            inputMode="numeric"
            autoComplete="tel-national"
            placeholder="98765 43210"
            value={phone}
            readOnly={stage === "code"}
            aria-invalid={error ? "true" : undefined}
            onChange={(event) => {
              setPhone(event.target.value.replace(/\D/g, "").slice(0, 10));
              setError("");
            }}
          />
        </div>
        <p className="field-hint">
          We text a one-time code. It proves the number is yours and is required before an
          application can be sent.
        </p>
      </div>

      {stage === "phone" ? (
        <button
          type="button"
          className="btn btn-primary sell-submit"
          disabled={busy || !isValidPhone(phone)}
          onClick={() => void sendCode()}
        >
          {busy ? "Sending…" : "Send me the code"}
        </button>
      ) : (
        <>
          <div className="field">
            <label htmlFor="sell-otp-code">6-digit code</label>
            <input
              id="sell-otp-code"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              placeholder="123456"
              value={code}
              aria-invalid={error ? "true" : undefined}
              onChange={(event) => {
                setCode(event.target.value.replace(/\D/g, "").slice(0, 6));
                setError("");
              }}
            />
          </div>
          <button
            type="button"
            className="btn btn-primary sell-submit"
            disabled={busy || code.length !== 6}
            onClick={() => void verifyCode()}
          >
            {busy ? "Checking…" : "Verify and continue"}
          </button>
          <button
            type="button"
            className="sell-link-button"
            disabled={busy}
            onClick={() => {
              setStage("phone");
              setCode("");
              setConfirmation(null);
              setError("");
            }}
          >
            Change number
          </button>
        </>
      )}

      {error ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : null}

      {/* reCAPTCHA mounts here (invisible); Firebase needs the container in the DOM. */}
      <div ref={recaptchaEl} />
    </div>
  );
}

/** Firebase error codes worth their own copy; everything else falls back to the generic line. */
function describeAuthError(err: unknown): string | null {
  const code = (err as { code?: string })?.code ?? "";
  switch (code) {
    case "auth/invalid-phone-number":
      return "That does not look like a valid mobile number.";
    case "auth/too-many-requests":
      return "Too many attempts on this number. Wait a few minutes, then try again.";
    case "auth/invalid-verification-code":
      return "That code did not match. Check it and try again.";
    case "auth/code-expired":
      return "That code has expired. Send a new one.";
    case "auth/quota-exceeded":
      return "The SMS quota for this site is used up right now. Try again later.";
    case "auth/captcha-check-failed":
      return "The browser check failed. Reload the page and try once more.";
    default:
      return null;
  }
}
