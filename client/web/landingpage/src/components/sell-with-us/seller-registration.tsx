import { useEffect, useState } from "react";
import { HiOutlineCheckCircle } from "react-icons/hi2";
import { PhoneGate, type VerifiedPhone } from "./phone-gate";
import { StepAccount } from "./step-account";
import { StepShop } from "./step-shop";
import type { PickedLocation } from "./map-location-picker";
import {
  GatewayError,
  fetchContractTiers,
  fetchDistricts,
  fetchMyApplication,
  fetchStates,
  submitSellerApplication,
  type SellerApplication,
} from "@/lib/gateway-client";
import {
  buildApplication,
  newAccountDraft,
  newShopDraft,
  validateAccount,
  validateShop,
  type AccountDraft,
  type GeoMatch,
  type ShopDraft,
} from "@/lib/seller-registration";

type Stage = "verify" | "account" | "shop" | "sent";

/**
 * The public "Sell with us" application: verify your phone, complete step 1 (account) and step 2
 * (shop), then post one application to the gateway — the same two pages, fields, validation and
 * endpoints as the mobile app, tagged `source: "web"`.
 *
 * Nothing is faked: the OTP is Firebase's, the documents and photos go to R2 through the gateway's
 * presign→PUT→confirm flow, and the final call is `POST /sellers` with the applicant's ID token.
 */
export function SellerRegistration() {
  const [session, setSession] = useState<VerifiedPhone | null>(null);
  const [stage, setStage] = useState<Stage>("verify");
  const [account, setAccount] = useState<AccountDraft>(newAccountDraft);
  const [shop, setShop] = useState<ShopDraft>(newShopDraft);
  const [tierCode, setTierCode] = useState("");
  const [pin, setPin] = useState<PickedLocation | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [sent, setSent] = useState<SellerApplication | null>(null);
  const [existing, setExisting] = useState<SellerApplication | null>(null);

  // The rate card loads in the background; the application still stands if it is slow.
  useEffect(() => {
    fetchContractTiers()
      .then((tiers) => {
        if (tiers.length === 0) return;
        const lowest = [...tiers].sort((a, b) => a.commissionPct - b.commissionPct)[0];
        if (lowest) setTierCode(lowest.tierCode);
      })
      .catch(() => {
        /* the tier is resolved again on submit */
      });
  }, []);

  // An account that already applied (app or web) sees its status instead of a second form.
  useEffect(() => {
    if (!session) return;
    let cancelled = false;
    session.user
      .getIdToken()
      .then((token) => fetchMyApplication(token))
      .then((application) => {
        if (!cancelled) setExisting(application);
      })
      .catch(() => {
        /* /sellers/me is advisory here; submit re-checks and reports honestly */
      });
    return () => {
      cancelled = true;
    };
  }, [session]);

  async function token(): Promise<string> {
    if (!session) throw new Error("not signed in");
    return session.user.getIdToken();
  }

  /** Match the pinned location to a Faazio state and district — no match means we cannot file it. */
  async function resolveGeo(place: PickedLocation | null): Promise<GeoMatch | null> {
    if (!place) return null;
    const stateName = place.stateName.trim().toLowerCase();
    const districtName = place.districtName.trim().toLowerCase();
    if (!stateName || !districtName) return null;
    const states = await fetchStates();
    const state = states.find((row) => row.name.trim().toLowerCase() === stateName);
    if (!state) return null;
    const districts = await fetchDistricts(state.stateCode);
    const district = districts.find((row) => row.name.trim().toLowerCase() === districtName);
    if (!district) return null;
    return { stateCode: state.stateCode, districtCode: district.districtCode };
  }

  async function submit() {
    const accountProblem = validateAccount(account);
    if (accountProblem) {
      setSubmitError(accountProblem);
      setStage("account");
      return;
    }
    setSubmitting(true);
    setSubmitError("");
    try {
      const geo = await resolveGeo(pin);
      const shopProblem = validateShop(shop, geo);
      if (shopProblem || !geo) {
        setSubmitError(shopProblem ?? "Pin the shop inside a Faazio district, then submit again.");
        return;
      }
      let code = tierCode;
      if (!code) {
        const tiers = await fetchContractTiers();
        const lowest = tiers.sort((a, b) => a.commissionPct - b.commissionPct)[0];
        if (!lowest) {
          setSubmitError("The commission rate card could not be loaded. Reload and try again.");
          return;
        }
        code = lowest.tierCode;
        setTierCode(code);
      }
      const application = await submitSellerApplication(
        await token(),
        buildApplication({ account, shop, geo, tierCode: code }),
      );
      setSent(application);
      setStage("sent");
    } catch (err) {
      if (err instanceof GatewayError) {
        if (err.status === 401 || err.status === 403 || err.code === "otp_unverified") {
          setSubmitError(
            "Your phone verification expired. Verify your number again and resubmit — your answers are kept.",
          );
          setSession(null);
          setStage("verify");
          return;
        }
        if (err.status === 409) {
          setExisting({
            sellerId: "",
            status: "PENDING_REVIEW",
            ownerName: account.ownerName,
            shopName: shop.name,
          });
          setSubmitError("This account already has an application — its status is shown above.");
          return;
        }
      }
      setSubmitError(
        err instanceof GatewayError
          ? err.message
          : "We could not send your application. Check your connection and try again.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  // Media owner tag for KYC uploads: the seller account when one exists, otherwise the same
  // "pending" tag the mobile flow uses before the first application is created.
  const assetOwnerId = existing?.sellerId ? `seller-${existing.sellerId}` : "seller-pending";

  if (stage === "sent" && sent) {
    return (
      <div className="sell-done" role="status">
        <HiOutlineCheckCircle className="sell-done-icon" aria-hidden="true" />
        <h2>Application received</h2>
        <p>
          {sent.shopName ? `${sent.shopName} is` : "Your shop is"} now in review. The partner team
          checks the documents, then calls the owner number you gave.
        </p>
        <p className="sell-done-ref">Reference: {sent.sellerId}</p>
      </div>
    );
  }

  const alreadyApplied =
    existing && existing.status !== "REJECTED" && existing.status !== "DRAFT";

  return (
    <>
      <ol className="sell-progress" aria-label="Application progress">
        {(
          [
            ["verify", "Verify number"],
            ["account", "Account details"],
            ["shop", "Shop details"],
          ] as const
        ).map(([key, label], index) => {
          const order = ["verify", "account", "shop"];
          const current = order.indexOf(stage === "sent" ? "shop" : stage);
          const state =
            order.indexOf(key) < current
              ? "done"
              : order.indexOf(key) === current
                ? "current"
                : "todo";
          return (
            <li key={key} className={`sell-progress-step sell-progress-${state}`}>
              <span className="sell-progress-index" aria-hidden="true">
                {state === "done" ? "✓" : index + 1}
              </span>
              <span>{label}</span>
            </li>
          );
        })}
      </ol>

      {existing ? (
        <div className="sell-existing" role="status">
          <strong>
            {existing.shopName || "Your shop"} — {existing.status.replace(/_/g, " ").toLowerCase()}
          </strong>
          <p>
            {alreadyApplied
              ? "This account already has an application in review. You can add a shop from the seller app once it is approved."
              : "Your previous application was not approved. Send a corrected application below."}
          </p>
        </div>
      ) : null}

      {alreadyApplied ? null : stage === "verify" || !session ? (
        <PhoneGate
          onVerified={(verified) => {
            setSession(verified);
            setStage("account");
            setSubmitError("");
          }}
        />
      ) : stage === "account" ? (
        <StepAccount
          form={account}
          onChange={(patch) => setAccount((current) => ({ ...current, ...patch }))}
          onNext={() => {
            setSubmitError("");
            setStage("shop");
          }}
          getToken={token}
          ownerId={assetOwnerId}
        />
      ) : (
        <StepShop
          form={shop}
          pin={pin}
          onChange={(patch) => setShop((current) => ({ ...current, ...patch }))}
          onPin={(place) => {
            if (place.latitude == null || place.longitude == null) return;
            const { latitude, longitude } = place;
            setPin(place);
            setShop((current) => ({
              ...current,
              latitude,
              longitude,
              address: place.address || current.address,
            }));
          }}
          onSubmit={() => void submit()}
          submitting={submitting}
          error={submitError}
          getToken={token}
          ownerId={assetOwnerId}
        />
      )}

      {stage !== "shop" && submitError ? (
        <p className="field-error" role="alert">
          {submitError}
        </p>
      ) : null}

      {stage !== "verify" && session ? (
        <button
          type="button"
          className="sell-link-button"
          onClick={() => {
            setSession(null);
            setStage("verify");
          }}
        >
          Sign out of this application
        </button>
      ) : null}
    </>
  );
}
