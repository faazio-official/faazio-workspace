"use client";
// One-line shop status for the Orders tab: is the shop taking orders, its temporary hours override
// (every sector) and its Food-only Kitchen Rush window, plus the two queues that are not order statuses
// (return requests, pharmacy prescriptions). Mirrors the standalone /seller/restaurant-status screen on
// the page the seller is already on, so pausing for a shift costs no navigation.
//
// Three statements, three sheets — never one "rush" word for all of them (0213):
//   Pause  → why, and an optional auto-resume timer.
//   Hours  → open early / stay open late, MART · FOOD · PHARMA.
//   Rush   → extra prep time during a peak, FOOD only, and only while the shop is open.
import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import { ChevronRight, Clock, FileText, RotateCcw, Zap } from "lucide-react";
import { RadioRow, Sheet, Toggle } from "@/components/sellers/kit";
import { shopStatus, shopStatusLabel, NOT_LIVE_PENDING_COPY } from "@/components/sellers/shells";
import { setStoreAvailability } from "@/lib/api";
import { useSellerMe, useSellerScope } from "@/lib/api/hooks";
import { usePortalStore } from "@/lib/api/store";
import { useSellerMutation } from "@/lib/api/useSellerMutation";
import { cn } from "@/lib/utils";
import type { SellerReadiness } from "@/data/types";

/** Human label per readiness field key — the same words the setup page and settings use. */
const REMINDER_FIELD_LABELS: Record<string, string> = {
  ownerName: "Owner name",
  gstin: "GSTIN (15 characters)",
  pan: "PAN (e.g. ABCDE1234F)",
  businessAddress: "Registered business address",
  bank_name: "Bank name",
  bank_account: "Bank account number",
  bank_ifsc: "IFSC (e.g. HDFC0001234)",
  bank_beneficiary: "Account holder name",
  shop_address: "Shop address",
  shop_pin: "Shop map pin",
  fssai_number: "FSSAI licence number (14 digits)",
  drug_license_number: "Drug licence number",
};

/** Human label per readiness document type. */
const REMINDER_DOC_LABELS: Record<string, string> = {
  GSTIN: "GSTIN certificate",
  PAN: "PAN card",
  BANK_PROOF: "Bank proof",
  PASSBOOK: "Passbook or cancelled cheque",
  FSSAI: "FSSAI certificate",
  DRUG_LICENSE: "Drug licence certificate",
  SHOP_PHOTO: "Shop-front photo",
  SHOP_LICENSE: "Shop registration certificate",
};

/**
 * What is still missing from the shop setup, listed only — no link, no button, no navigation.
 * The Notifications page is the only surface that carries it: the setup page and the Orders tab no
 * longer ask for missing details, and it disappears the moment readiness reports setup complete.
 */
export function SetupReminderCard({ readiness }: { readiness?: SellerReadiness | undefined }) {
  if (!readiness || readiness.setupComplete) return null;
  const pending = readiness.pendingAgreementSlugs.length;
  const items: string[] = [
    ...readiness.missingFields.map((f) => REMINDER_FIELD_LABELS[f] ?? f),
    ...readiness.missingDocuments.map((d) => REMINDER_DOC_LABELS[d] ?? d),
    ...(readiness.phoneVerified ? [] : ["Verify phone OTP"]),
    ...(readiness.agreementsSigned
      ? []
      : [pending > 0 ? `Sign legal agreements (${pending})` : "Sign legal agreements"]),
  ];
  if (items.length === 0) return null;
  return (
    <div className="mb-3 rounded-2xl border border-warning/40 bg-warning-soft p-4">
      <p className="text-sm font-bold text-warning">Still missing from your shop setup</p>
      <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
        These details are still to be completed from your shop settings.
      </p>
      <ul className="mt-2 flex flex-wrap gap-1.5">
        {items.map((item) => (
          <li
            key={item}
            className="rounded-full border border-warning/40 bg-card px-2 py-0.5 text-[11px] font-semibold text-warning"
          >
            {item}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** True when the seller may create a product or dish: phone verified and agreements signed. */
function creationAllowed(readiness: SellerReadiness): boolean {
  // `creationReady` is the relaxed gate; the fallback keeps an older gateway payload that only
  // carries `setupComplete` from unlocking nothing.
  return readiness.creationReady ?? readiness.setupComplete;
}

/** The blocker a product/dish creation screen shows while the phone or agreements are pending. */
export function ShopSetupBlocked({ readiness, kind }: { readiness: SellerReadiness; kind: "product" | "dish" }) {
  const what = kind === "dish" ? "dishes" : "products";
  return (
    <div className="px-4 pt-4">
      <div className="rounded-2xl border border-warning/40 bg-warning-soft p-4">
        <p className="text-sm font-bold text-warning">
          Verify your phone and sign the agreements before adding {what}
        </p>
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
          New {what} need nothing else — missing shop details and documents are only a reminder on
          your Notifications page.
        </p>
        <ul className="mt-2 space-y-1 text-[11px] font-semibold text-warning">
          {!readiness.phoneVerified ? <li>Phone OTP not verified</li> : null}
          {!readiness.agreementsSigned ? <li>Legal agreements not signed</li> : null}
        </ul>
        <Link
          href="/seller/setup"
          className="mt-3 inline-flex min-h-10 items-center gap-1 rounded-xl bg-foreground px-4 text-sm font-semibold text-background"
        >
          Go to Set up your shop <ChevronRight className="h-4 w-4" />
        </Link>
      </div>
    </div>
  );
}

/**
 * Wraps a creation screen: renders the page as usual once the phone is verified and the
 * agreements are signed (or when readiness could not be read, so a gateway blip never locks the
 * screen), and the blocker while either is still pending.
 */
export function ShopSetupGate({ children, kind }: { children: ReactNode; kind: "product" | "dish" }) {
  const { me } = useSellerMe();
  const readiness = me?.readiness;
  if (readiness && !creationAllowed(readiness)) {
    return <ShopSetupBlocked readiness={readiness} kind={kind} />;
  }
  return <>{children}</>;
}

export const FOOD_CLOSE_REASONS = [
  "Kitchen is full",
  "Staff shortage",
  "Closing early today",
  "Technical issue",
  "Other",
];
export const SHOP_CLOSE_REASONS = [
  "Staff shortage",
  "Closing early today",
  "Inventory unavailable",
  "Technical issue",
  "Other",
];

/** Temporary hours override (0213) — every sector. Open early or stay open late. */
const HOURS_PRESETS = [30, 60, 90, 120] as const;
/** Kitchen Rush Mode (0213) — Food only: how long the extra prep applies. */
const RUSH_PRESETS = [30, 45, 60] as const;
/** Kitchen Rush Mode (0213) — Food only: how much extra prep new orders take. */
const RUSH_PREP_PRESETS = [10, 15, 20] as const;
/**
 * Pause auto-resume (0213): a timed pause lifts itself, so a seller who steps out for 30 minutes does
 * not leave the shop closed all evening. `0` is "until I turn it back on".
 */
const PAUSE_PRESETS = [
  { minutes: 30, label: "30 min" },
  { minutes: 60, label: "1 hour" },
  { minutes: 120, label: "2 hours" },
] as const;

function clock(iso: string): string {
  return new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });
}

/** True while an ISO instant is still in the future (an absent instant is never running). */
function liveUntil(iso?: string): boolean {
  if (!iso) return false;
  const at = new Date(iso).getTime();
  return Number.isFinite(at) && at > Date.now();
}

/**
 * What a shop-scoped page shows when there is no shop row to describe: the list read is still in the
 * air (a skeleton — never "Not live yet", which was a lie about a shop nobody had read yet), it
 * failed (an inline error with a retry, so a transient 5xx is not a dead end), or the account really
 * has no shop (a link to the place that creates or links one).
 *
 * `/seller/restaurant-status`, `/seller/rush-hour` and this strip all use it, so no two surfaces can
 * describe the same account differently — and a loading or missing store can never render as
 * "Your shop / Pending Super Admin verification".
 */
export function ShopScopeState({
  loading,
  error,
  onRetry,
}: {
  loading: boolean;
  error: string | null;
  onRetry: () => void;
}) {
  if (loading) {
    return (
      <div aria-busy="true" className="flex flex-col gap-2">
        <p className="px-1 text-xs text-muted-foreground">Loading your shop details…</p>
        {[0, 1, 2].map((i) => (
          <div key={i} className="h-16 animate-pulse rounded-xl bg-muted" />
        ))}
      </div>
    );
  }
  if (error) {
    return (
      <div
        role="alert"
        className="flex flex-col gap-2 rounded-xl border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive"
      >
        <p className="font-semibold">Your shop details could not be loaded.</p>
        <p className="leading-relaxed">{error}</p>
        <button
          type="button"
          onClick={onRetry}
          className="min-h-9 self-start rounded-md border border-destructive/50 px-2.5 text-xs font-semibold text-destructive"
        >
          Retry
        </button>
      </div>
    );
  }
  return (
    <div className="rounded-xl border border-border bg-card p-4 text-xs leading-relaxed text-muted-foreground">
      <p className="text-sm font-semibold text-foreground">No shop linked to this account yet</p>
      <p className="mt-1">
        A status, an hours override and a rush window all belong to a shop, so nothing can be shown
        until this account owns one.
      </p>
      <Link
        href="/seller/stores"
        className="mt-2 inline-flex items-center gap-1 text-xs font-semibold text-info"
      >
        Set up your shop <ChevronRight className="h-3.5 w-3.5" />
      </Link>
    </div>
  );
}

export function ShopStatusStrip() {
  // The scope hook, not a bare active store: it is the only read that knows whether the list is
  // still loading or failed, which is what stops an empty row becoming a false status.
  const { activeStore, loading, sellerStoresError, reloadStores } = useSellerScope();
  // The gateway row is the origin; each switch flips on the shared store slice the moment it is
  // tapped, and rolls back to the previous snapshot if the write is refused.
  const patchSellerStore = usePortalStore((s) => s.patchSellerStore);
  const [error, setError] = useState<string | null>(null);

  const storeId = activeStore?.storeId ?? "";
  const sector = activeStore?.sector;
  const isFood = sector === "FOOD";
  const reasons = isFood ? FOOD_CLOSE_REASONS : SHOP_CLOSE_REASONS;
  // The ONE status reading shared with the header and the status page: the switch is ON only when
  // the shop is actually orderable, so scheduled closed hours never show "Accepting orders".
  const status = shopStatus(activeStore);
  const open = status === "OPEN";
  const offHours = status === "OFF_HOURS";
  const notLive = status === "NOT_LIVE";
  const hoursUntil = activeStore?.openOverrideUntil;
  const hoursLive = liveUntil(hoursUntil);
  const rushUntil = activeStore?.rushUntil;
  const rushLive = liveUntil(rushUntil);
  const rushPrep = activeStore?.rushPrepBufferMins ?? 0;

  const [closeOpen, setCloseOpen] = useState(false);
  const [reason, setReason] = useState(reasons[0]!);
  const [pauseMinutes, setPauseMinutes] = useState<number>(0);
  const [hoursOpen, setHoursOpen] = useState(false);
  const [hoursMinutes, setHoursMinutes] = useState<number>(60);
  const [rushOpen, setRushOpen] = useState(false);
  const [rushMinutes, setRushMinutes] = useState<number>(45);
  const [rushPrepMins, setRushPrepMins] = useState<number>(15);

  useEffect(() => {
    setReason((cur) => (reasons.includes(cur) ? cur : reasons[0]!));
  }, [reasons]);

  const save = useSellerMutation(setStoreAvailability, {
    success: "Shop status saved",
    errorTitle: "Could not change the shop status",
    // The written row is the whole truth: mirror it as the gateway stored it. The mapper never
    // emits an explicit `undefined`, so this patch is safe under `exactOptionalPropertyTypes`.
    onSuccess: (written) => patchSellerStore(written.storeId, written),
  });

  /**
   * Write one statement, keeping the other two exactly as they stand. Every request names all three
   * fields (`-1` = keep) so a pause can never clear a running hours override, and an hours override
   * can never unpause a shop the seller closed on purpose.
   */
  async function write(next: {
    manualClosed: boolean;
    reason?: string;
    pauseMinutes?: number;
    overrideMinutes?: number;
    rushMinutes?: number;
    rushPrepBufferMins?: number;
  }) {
    if (!storeId || !activeStore) return;
    // A second tap while the first write is still in the air is dropped by the single-flight
    // wrapper (it answers `undefined` without calling the gateway). That is not a refusal, so the
    // switch is left alone instead of snapping back with a failure message.
    if (save.pending) return;
    const before = {
      manualClosed: activeStore.manualClosed,
      manualCloseReason: activeStore.manualCloseReason ?? "",
      isOpen: activeStore.isOpen,
    };
    setError(null);
    if (next.manualClosed !== activeStore.manualClosed) {
      patchSellerStore(
        storeId,
        next.manualClosed
          ? { manualClosed: true, manualCloseReason: next.reason ?? "Closed by seller" }
          : { manualClosed: false, manualCloseReason: "" },
      );
    }
    const result = await save.run(storeId, {
      overrideMinutes: -1,
      rushMinutes: -1,
      ...next,
    });
    if (result === undefined) {
      // Refused (scope, network, a 5xx, a timeout): restore what the gateway last told us and say so
      // on the strip itself, so a switch never looks like it silently reverted.
      patchSellerStore(storeId, before);
      setError(
        next.manualClosed
          ? "Could not close the shop. It is still taking orders — check your connection and try again."
          : "Could not save the shop status. Check your connection and try again.",
      );
    }
  }

  /** Flip the pause switch. Turning OFF opens the question; turning ON writes immediately. */
  async function setAccepting(wantOpen: boolean) {
    if (!storeId) return;
    if (!wantOpen) {
      setPauseMinutes(0);
      setCloseOpen(true);
      return;
    }
    // Opening is a pause write only: a running hours override or rush window is left alone.
    await write({ manualClosed: false, reason: "", pauseMinutes: 0 });
  }

  const statusLabel = shopStatusLabel(activeStore);

  if (!activeStore) {
    return <ShopScopeState loading={loading} error={sellerStoresError} onRetry={reloadStores} />;
  }

  return (
    <>
      <div className="no-scrollbar flex items-center gap-3 overflow-x-auto rounded-xl border border-border bg-card px-3 py-2">
        <div className="flex shrink-0 items-center gap-2">
          <Toggle
            label="Accepting orders"
            checked={open}
            // A shop waiting on the Super Admin verdict cannot be opened from here at all: the
            // switch stays visible but locked, so a tap never promises orders checkout refuses.
            disabled={!storeId || save.pending || notLive}
            onChange={(v) => void setAccepting(v)}
          />
          <span
            className={cn("text-[11px] font-semibold", open ? "text-success" : "text-brand")}
          >
            {statusLabel}
          </span>
        </div>

        {/* Temporary hours override — every sector. MART and PHARMA open early or stay open late
            exactly like FOOD; this is the control 0199 wrongly called "rush". */}
        <button
          type="button"
          disabled={!storeId || notLive || save.pending}
          onClick={() => setHoursOpen(true)}
          className={cn(
            "flex shrink-0 items-center gap-1 rounded-full border px-2 py-1 text-[11px] font-semibold disabled:opacity-40",
            hoursLive ? "border-brand/40 bg-brand-soft text-brand" : "border-border text-muted-foreground",
          )}
        >
          <Clock className="h-3 w-3" />
          {hoursLive && hoursUntil
            ? `Open till ${clock(hoursUntil)}`
            : offHours
              ? "Open outside hours"
              : "Hours"}
        </button>

        {/* Kitchen Rush Mode — Food only, and only while the shop is open: it adds prep time to
            orders it will actually receive. */}
        {isFood && open ? (
          <button
            type="button"
            disabled={!storeId || save.pending}
            onClick={() => setRushOpen(true)}
            className={cn(
              "flex shrink-0 items-center gap-1 rounded-full border px-2 py-1 text-[11px] font-semibold disabled:opacity-40",
              rushLive ? "border-brand/40 bg-brand-soft text-brand" : "border-border text-muted-foreground",
            )}
          >
            <Zap className={cn("h-3 w-3", rushLive && "fill-brand")} />
            {rushLive ? `Rush · +${rushPrep}m` : "Rush · +Prep"}
          </button>
        ) : null}

        <Link
          href="/seller/returns"
          className="flex shrink-0 items-center gap-1 rounded-full border border-border px-2 py-1 text-[11px] font-semibold text-muted-foreground"
        >
          <RotateCcw className="h-3 w-3" />
          Returns
        </Link>

        {sector === "PHARMA" ? (
          <Link
            href="/seller/prescriptions"
            className="flex shrink-0 items-center gap-1 rounded-full border border-border px-2 py-1 text-[11px] font-semibold text-muted-foreground"
          >
            <FileText className="h-3 w-3" />
            Prescriptions
          </Link>
        ) : null}
      </div>

      {notLive ? (
        <p className="mt-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-[11px] font-semibold text-warning">
          {NOT_LIVE_PENDING_COPY}
        </p>
      ) : null}

      {error ? (
        <p
          role="alert"
          className="mt-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-[11px] font-semibold text-destructive"
        >
          {error}
        </p>
      ) : null}

      <Sheet
        open={closeOpen}
        onClose={() => setCloseOpen(false)}
        title="Why are you closing?"
        footer={
          <div className="flex gap-2">
            <button
              onClick={() => setCloseOpen(false)}
              className="min-h-11 flex-1 rounded-xl border border-border bg-card px-4 text-sm font-semibold"
            >
              Keep open
            </button>
            <button
              disabled={save.pending || !storeId}
              onClick={() => {
                void write({ manualClosed: true, reason, pauseMinutes });
                setCloseOpen(false);
              }}
              className="min-h-11 flex-1 rounded-xl bg-foreground px-4 text-sm font-semibold text-background disabled:opacity-40"
            >
              {save.pending ? "Closing…" : "Close shop"}
            </button>
          </div>
        }
      >
        {reasons.map((r) => (
          <RadioRow key={r} label={r} checked={reason === r} onClick={() => setReason(r)} />
        ))}
        {/* The auto-resume timer (0213): a pause can lift itself, so a 30-minute break does not
            close the shop for the rest of the day. */}
        <p className="px-1 pb-1 pt-3 text-xs font-semibold text-muted-foreground">
          Reopen automatically
        </p>
        <div className="grid grid-cols-3 gap-2">
          {PAUSE_PRESETS.map((p) => (
            <button
              key={p.minutes}
              onClick={() => setPauseMinutes(p.minutes)}
              className={cn(
                "min-h-11 rounded-xl border text-sm font-semibold",
                pauseMinutes === p.minutes
                  ? "border-foreground bg-foreground text-background"
                  : "border-border bg-card",
              )}
            >
              {p.label}
            </button>
          ))}
        </div>
        <button
          onClick={() => setPauseMinutes(0)}
          className={cn(
            "mt-2 min-h-11 w-full rounded-xl border text-sm font-semibold",
            pauseMinutes === 0
              ? "border-foreground bg-foreground text-background"
              : "border-border bg-card",
          )}
        >
          Until I turn it back on
        </button>
      </Sheet>

      <Sheet
        open={hoursOpen}
        onClose={() => setHoursOpen(false)}
        title="Hours"
        footer={
          <div className="flex gap-2">
            {hoursLive ? (
              <button
                disabled={!storeId || save.pending}
                onClick={() => {
                  // Clearing the override is its own write: the pause flag is echoed back as it
                  // stands, so ending an override never reopens a shop the seller paused.
                  void write({
                    manualClosed: activeStore.manualClosed === true,
                    overrideMinutes: 0,
                  });
                  setHoursOpen(false);
                }}
                className="min-h-11 flex-1 rounded-xl border border-border bg-card px-4 text-sm font-semibold disabled:opacity-40"
              >
                End now
              </button>
            ) : null}
            <button
              disabled={!storeId || save.pending}
              onClick={() => {
                void write({
                  manualClosed: activeStore.manualClosed === true,
                  overrideMinutes: hoursMinutes,
                });
                setHoursOpen(false);
              }}
              className="min-h-11 flex-1 rounded-xl bg-foreground px-4 text-sm font-semibold text-background disabled:opacity-40"
            >
              {save.pending
                ? "Saving…"
                : hoursLive
                  ? `Extend by ${hoursMinutes} min`
                  : `Open for ${hoursMinutes} min`}
            </button>
          </div>
        }
      >
        <p className="pb-2 text-xs text-muted-foreground">
          {hoursLive && hoursUntil
            ? `You are open until ${clock(hoursUntil)}, outside your scheduled hours (${activeStore.openTime} – ${activeStore.closeTime}).`
            : `Take orders outside your normal hours (${activeStore.openTime} – ${activeStore.closeTime}). Your scheduled hours are unchanged.`}
        </p>
        <div className="grid grid-cols-4 gap-2">
          {HOURS_PRESETS.map((m) => (
            <button
              key={m}
              onClick={() => setHoursMinutes(m)}
              className={cn(
                "min-h-11 rounded-xl border text-sm font-semibold tabular-nums",
                hoursMinutes === m ? "border-foreground bg-foreground text-background" : "border-border bg-card",
              )}
            >
              {m < 60 ? `${m}m` : `${m / 60}h`}
            </button>
          ))}
        </div>
      </Sheet>

      <Sheet
        open={rushOpen}
        onClose={() => setRushOpen(false)}
        title="Kitchen Rush"
        footer={
          <div className="flex gap-2">
            {rushLive ? (
              <button
                disabled={!storeId || save.pending}
                onClick={() => {
                  // Ending a rush clears the window AND the buffer in one write, and leaves the
                  // pause flag exactly as it stands.
                  void write({
                    manualClosed: activeStore.manualClosed === true,
                    rushMinutes: 0,
                  });
                  setRushOpen(false);
                }}
                className="min-h-11 flex-1 rounded-xl border border-border bg-card px-4 text-sm font-semibold disabled:opacity-40"
              >
                End rush now
              </button>
            ) : null}
            <button
              disabled={!storeId || save.pending}
              onClick={() => {
                void write({
                  manualClosed: activeStore.manualClosed === true,
                  rushMinutes,
                  rushPrepBufferMins: rushPrepMins,
                });
                setRushOpen(false);
              }}
              className="min-h-11 flex-1 rounded-xl bg-foreground px-4 text-sm font-semibold text-background disabled:opacity-40"
            >
              {save.pending ? "Saving…" : rushLive ? `Extend by ${rushMinutes} min` : `Start ${rushMinutes} min`}
            </button>
          </div>
        }
      >
        <p className="pb-2 text-xs text-muted-foreground">
          Add prep time to the orders coming in during a surge. New orders from customers are told
          about it, and it ends by itself at closing time — your shop never opens earlier or stays
          open later because of it.
        </p>
        <p className="px-1 pb-1 text-xs font-semibold text-muted-foreground">Extra prep time</p>
        <div className="grid grid-cols-3 gap-2">
          {RUSH_PREP_PRESETS.map((m) => (
            <button
              key={m}
              onClick={() => setRushPrepMins(m)}
              className={cn(
                "min-h-11 rounded-xl border text-sm font-semibold tabular-nums",
                rushPrepMins === m ? "border-foreground bg-foreground text-background" : "border-border bg-card",
              )}
            >
              +{m} min
            </button>
          ))}
        </div>
        <p className="px-1 pb-1 pt-3 text-xs font-semibold text-muted-foreground">For how long</p>
        <div className="grid grid-cols-3 gap-2">
          {RUSH_PRESETS.map((m) => (
            <button
              key={m}
              onClick={() => setRushMinutes(m)}
              className={cn(
                "min-h-11 rounded-xl border text-sm font-semibold tabular-nums",
                rushMinutes === m ? "border-foreground bg-foreground text-background" : "border-border bg-card",
              )}
            >
              {m}m
            </button>
          ))}
        </div>
      </Sheet>
    </>
  );
}
