"use client";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { ChevronRight, Clock, Info, Zap } from "lucide-react";
import { SellerPageFrame } from "@/components/sellers/frame";
import { Card, RadioRow, SectionTitle, Sheet, Toggle } from "@/components/sellers/kit";
import { ShopScopeState } from "@/components/sellers/ShopStatusStrip";
import { StoreSwitcher } from "@/components/sellers/StoreSwitcher";
import { NOT_LIVE_PENDING_COPY, shopStatus, shopStatusLabel } from "@/components/sellers/shells";
import { setStoreAvailability } from "@/lib/api";
import { useSellerScope } from "@/lib/api/hooks";
import { usePortalStore } from "@/lib/api/store";
import { useSellerMutation } from "@/lib/api/useSellerMutation";
import { cn } from "@/lib/utils";

const FOOD_REASONS = ["Kitchen is full", "Staff shortage", "Closing early today", "Technical issue", "Other"];
const OTHER_REASONS = ["Staff shortage", "Closing early today", "Inventory unavailable", "Technical issue", "Other"];

/**
 * The three availability statements this page writes (0213), each with its own presets:
 * - a temporary hours override (MART · FOOD · PHARMA) — open early or stay open late;
 * - a Food-only Kitchen Rush window, which adds prep time while the shop is open;
 * - a pause, which can now lift itself after a set time.
 */
const HOURS_PRESETS = [30, 60, 90, 120] as const;
const RUSH_PRESETS = [30, 45, 60] as const;
const RUSH_PREP_PRESETS = [10, 15, 20] as const;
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

export function RestaurantStatus() {
  const { activeStore, loading, sellerStoresError, reloadStores } = useSellerScope();
  const patchSellerStore = usePortalStore((s) => s.patchSellerStore);
  const [error, setError] = useState<string | null>(null);
  const reasons = useMemo(
    () => (activeStore?.sector === "FOOD" ? FOOD_REASONS : OTHER_REASONS),
    [activeStore?.sector],
  );

  // The gateway row is the origin; the mirror is the shared store slice, so this page, the Orders
  // strip and the header chip can never show two different states for the same shop.
  const row = activeStore;

  const storeId = row?.storeId ?? "";
  const isFood = row?.sector === "FOOD";
  // The same reading as the Orders strip: `isOpen` is the gateway's orderable flag (live, approved,
  // unpaused, inside the hours or a running hours override), so the badge, the switch and the copy
  // never claim orders during the shop's scheduled closed hours.
  const status = shopStatus(row);
  const open = status === "OPEN";
  const closed = status === "PAUSED";
  const offHours = status === "OFF_HOURS";
  const notLive = status === "NOT_LIVE";
  const hours = row?.openOverrideUntil;
  const hoursLive = liveUntil(hours);
  const rush = row?.rushUntil;
  const rushLive = liveUntil(rush);
  const rushPrep = row?.rushPrepBufferMins ?? 0;

  const [sheet, setSheet] = useState(false);
  const [reason, setReason] = useState(reasons[0]!);
  const [pauseMinutes, setPauseMinutes] = useState<number>(0);
  const [hoursOpen, setHoursOpen] = useState(false);
  const [hoursMinutes, setHoursMinutes] = useState<number>(60);
  const [rushOpen, setRushOpen] = useState(false);
  const [minutes, setMinutes] = useState<number>(45);
  const [prepMins, setPrepMins] = useState<number>(15);
  useEffect(() => {
    setReason((cur) => (reasons.includes(cur) ? cur : reasons[0]!));
  }, [reasons]);

  const save = useSellerMutation(setStoreAvailability, {
    success: "Status saved",
    errorTitle: "Could not change status",
    // The written row is the whole truth: mirror what the gateway stored, in the same shape
    // `GET /seller/stores` maps it to, so this page and the Orders strip cannot disagree.
    onSuccess: (written) => patchSellerStore(written.storeId, written),
  });

  /**
   * Write ONE statement, keeping the other two exactly as they stand: every request names all three
   * fields (`-1` = keep), so a pause can never clear a running hours override and an override can
   * never unpause a shop the seller closed on purpose.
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
    // A duplicate tap is dropped by the single-flight wrapper, not refused — leave the row alone.
    if (save.pending) return;
    const before = {
      manualClosed: activeStore.manualClosed,
      manualCloseReason: activeStore.manualCloseReason ?? "",
      isOpen: activeStore.isOpen,
    };
    setError(null);
    // Only the seller's own flag is flipped optimistically. `isOpen` belongs to the gateway (it
    // folds in the schedule and the approval verdict), so it is mirrored from the written row.
    if (next.manualClosed !== activeStore.manualClosed) {
      patchSellerStore(
        storeId,
        next.manualClosed
          ? { manualClosed: true, manualCloseReason: next.reason ?? "Closed by seller" }
          : { manualClosed: false, manualCloseReason: "" },
      );
    }
    const result = await save.run(storeId, { overrideMinutes: -1, rushMinutes: -1, ...next });
    if (result === undefined) {
      patchSellerStore(storeId, before);
      setError(
        next.manualClosed
          ? "Could not close the shop. It is still taking orders — check your connection and try again."
          : "Could not save the shop status. Check your connection and try again.",
      );
    }
  }

  /** Flip the pause switch. Turning it off asks why and for how long; turning it on writes now. */
  async function setAccepting(wantOpen: boolean) {
    if (!wantOpen) {
      setPauseMinutes(0);
      setSheet(true);
      return;
    }
    // Opening is a pause write only: a running hours override or rush window is left alone.
    await write({ manualClosed: false, reason: "", pauseMinutes: 0 });
  }

  return (
    <SellerPageFrame
      title={isFood ? "Restaurant status" : "Store status"}
      back
      // The shop is switched right here on phones (desktop keeps the sidebar's switcher), so a
      // seller who is told to change shops on this page can actually do it on this page.
      right={
        <div className="md:hidden">
          <StoreSwitcher>
            <span className="block max-w-[8.5rem] truncate text-[13px] font-semibold">
              {activeStore?.name ?? "Your shop"}
            </span>
          </StoreSwitcher>
        </div>
      }
    >
      {!row ? (
        <ShopScopeState loading={loading} error={sellerStoresError} onRetry={reloadStores} />
      ) : (
        <>
          <Card className="space-y-0 p-0">
            <div className="flex items-start justify-between gap-3 p-4">
              <div className="min-w-0">
                <p className="truncate text-sm font-bold">{row.name}</p>
                <p className="truncate text-xs text-muted-foreground">
                  {row.address || `${row.openTime} – ${row.closeTime}`}
                </p>
              </div>
              <span
                className={`shrink-0 rounded-full px-2.5 py-1 text-[11px] font-semibold ${
                  open ? "bg-success-soft text-success" : "bg-brand-soft text-brand"
                }`}
              >
                {/* The pill is a badge, not the sentence: the switch below states the reason in
                    full (`shopStatusLabel`), and a scheduled-hours line here would not fit. */}
                {open ? "Accepting orders" : closed ? "Paused" : offHours ? "Closed" : "Not live yet"}
              </span>
            </div>

            <div className="flex items-center justify-between gap-3 border-t border-border p-4">
              <div className="min-w-0">
                <p className="text-sm font-semibold">Accepting orders</p>
                <p className={`text-xs ${open ? "text-success" : "text-brand"}`}>
                  {open
                    ? "Receiving orders now"
                    : closed
                      ? row.pausedUntil && liveUntil(row.pausedUntil)
                        ? `Closed — reopens by itself at ${clock(row.pausedUntil)}`
                        : row.manualCloseReason
                          ? `Closed — ${row.manualCloseReason}`
                          : "Closed by you"
                      : offHours
                        ? shopStatusLabel(row)
                        : NOT_LIVE_PENDING_COPY}
                </p>
              </div>
              <Toggle
                label="Accepting orders"
                checked={open}
                // A shop the Super Admin has not approved cannot be opened here at all, so the
                // switch is locked instead of accepting a tap that writes nothing. Outside the
                // scheduled hours a switch alone cannot open the shop either: an hours override does.
                disabled={!storeId || save.pending || notLive}
                onChange={(v) => {
                  if (!v) {
                    setSheet(true);
                    return;
                  }
                  // Outside the scheduled hours the switch offers the hours override instead of a
                  // write that changes nothing — the same prompt the Orders strip opens.
                  if (offHours) {
                    setHoursOpen(true);
                    return;
                  }
                  void setAccepting(true);
                }}
              />
            </div>

            {error ? (
              <p
                role="alert"
                className="border-t border-destructive/40 bg-destructive/10 p-3 text-[11px] font-semibold text-destructive"
              >
                {error}
              </p>
            ) : null}

            {/* Temporary hours override — every sector. A MART or a PHARMA shop opens early and
                stays open late exactly like a FOOD one; 0199 wrongly called all of this "rush". */}
            <button
              type="button"
              onClick={() => setHoursOpen(true)}
              disabled={!storeId || save.pending || notLive}
              className="flex w-full items-center justify-between gap-3 border-t border-border p-4 text-left disabled:opacity-40"
            >
              <span className="min-w-0">
                <span className="flex items-center gap-1.5 text-sm font-semibold">
                  <Clock className={cn("h-3.5 w-3.5", hoursLive && "text-brand")} />
                  Hours
                </span>
                <span className="block text-xs text-muted-foreground">
                  {hoursLive && hours
                    ? `Open outside your hours until ${clock(hours)}`
                    : offHours
                      ? "Closed now — open early and take orders"
                      : "Open early or stay open later today"}
                </span>
              </span>
              <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
            </button>

            {/* Kitchen Rush Mode — Food only, and only while the shop is open: it adds prep time to
                orders the kitchen will actually receive. */}
            {isFood ? (
              <button
                type="button"
                onClick={() => setRushOpen(true)}
                disabled={!storeId || save.pending || notLive || !open}
                className="flex w-full items-center justify-between gap-3 border-t border-border p-4 text-left disabled:opacity-40"
              >
                <span className="min-w-0">
                  <span className="flex items-center gap-1.5 text-sm font-semibold">
                    <Zap className={cn("h-3.5 w-3.5", rushLive && "fill-brand text-brand")} />
                    Kitchen Rush · +Prep
                  </span>
                  <span className="block text-xs text-muted-foreground">
                    {!open
                      ? "Available while the kitchen is open"
                      : rushLive && rush
                        ? `On until ${clock(rush)} · new orders take +${rushPrep} min`
                        : "Add prep time to new orders during a surge"}
                  </span>
                </span>
                <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
              </button>
            ) : null}

            <Link href="/seller/stores" className="flex items-center justify-between border-t border-border p-4">
              <div>
                <p className="text-sm font-semibold">Edit store hours</p>
                <p className="text-xs tabular-nums text-muted-foreground">
                  {row.openTime} – {row.closeTime}
                </p>
              </div>
              <ChevronRight className="h-4 w-4 text-muted-foreground" />
            </Link>
          </Card>

          {!open ? (
            <p className="mt-3 flex gap-2 rounded-xl bg-brand-soft p-3 text-xs text-brand">
              <Info className="h-4 w-4 shrink-0" />
              {closed
                ? "Customers cannot order from this shop until you switch it back on."
                : offHours
                  ? `Customers can order again when your hours open at ${row.openTime}. An hours override takes orders before then.`
                  : NOT_LIVE_PENDING_COPY}
            </p>
          ) : null}
        </>
      )}

      <SectionTitle>Delivery</SectionTitle>
      <Card className="text-xs leading-relaxed text-muted-foreground">
        Radius and rider fee are set per order by the Faazio delivery network, so they are not editable
        here. Your menu prices are.
        <Link href="/seller/pricing" className="mt-2 flex min-h-[44px] items-center gap-1 text-xs font-semibold text-info sm:min-h-0">
          Menu pricing <ChevronRight className="h-3.5 w-3.5" />
        </Link>
      </Card>

      <Sheet
        open={sheet}
        onClose={() => setSheet(false)}
        title="Why are you closing?"
        footer={
          <div className="flex gap-2">
            <button
              onClick={() => setSheet(false)}
              className="min-h-11 flex-1 rounded-xl border border-border bg-card px-4 text-sm font-semibold"
            >
              Keep open
            </button>
            <button
              disabled={save.pending || !storeId}
              onClick={() => {
                void write({ manualClosed: true, reason, pauseMinutes });
                setSheet(false);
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
        {/* The auto-resume timer (0213): a pause can lift itself, so a short break does not leave
            the shop dark for the rest of the day. */}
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
            <button
              onClick={() => setHoursOpen(false)}
              className="min-h-11 flex-1 rounded-xl border border-border bg-card px-4 text-sm font-semibold"
            >
              Cancel
            </button>
            <button
              disabled={!storeId || save.pending}
              onClick={() => {
                void write({
                  manualClosed: row?.manualClosed === true,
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
          {hoursLive && hours
            ? `You are open until ${clock(hours)}, outside your scheduled hours.`
            : `Take orders outside your scheduled hours${
                row ? ` (${row.openTime} – ${row.closeTime})` : ""
              }. It ends by itself, and your scheduled hours are unchanged.`}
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
        {hoursLive ? (
          <button
            type="button"
            disabled={!storeId || save.pending}
            onClick={() => {
              // Ending an override must not unpause a shop the seller closed on purpose: the manual
              // flag is echoed as it stands, only the override is cleared.
              void write({ manualClosed: row?.manualClosed === true, overrideMinutes: 0 });
              setHoursOpen(false);
            }}
            className="mt-2 min-h-11 w-full rounded-xl border border-border bg-card px-4 text-sm font-semibold disabled:opacity-40"
          >
            End now
          </button>
        ) : null}
      </Sheet>

      <Sheet
        open={rushOpen}
        onClose={() => setRushOpen(false)}
        title="Kitchen Rush"
        footer={
          <div className="flex gap-2">
            <button
              onClick={() => setRushOpen(false)}
              className="min-h-11 flex-1 rounded-xl border border-border bg-card px-4 text-sm font-semibold"
            >
              Cancel
            </button>
            <button
              disabled={!storeId || save.pending}
              onClick={() => {
                void write({
                  manualClosed: row?.manualClosed === true,
                  rushMinutes: minutes,
                  rushPrepBufferMins: prepMins,
                });
                setRushOpen(false);
              }}
              className="min-h-11 flex-1 rounded-xl bg-foreground px-4 text-sm font-semibold text-background disabled:opacity-40"
            >
              {save.pending ? "Saving…" : rushLive ? `Extend by ${minutes} min` : `Start ${minutes} min`}
            </button>
          </div>
        }
      >
        <p className="pb-2 text-xs text-muted-foreground">
          {rushLive && rush
            ? `Rush mode is on until ${clock(rush)} — new orders take +${rushPrep} min of prep.`
            : "Add prep time to the orders coming in during a surge. Customers are told about it, and it ends by itself at closing time."}
        </p>
        <p className="px-1 pb-1 text-xs font-semibold text-muted-foreground">Extra prep time</p>
        <div className="grid grid-cols-3 gap-2">
          {RUSH_PREP_PRESETS.map((m) => (
            <button
              key={m}
              onClick={() => setPrepMins(m)}
              className={cn(
                "min-h-11 rounded-xl border text-sm font-semibold tabular-nums",
                prepMins === m ? "border-foreground bg-foreground text-background" : "border-border bg-card",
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
              onClick={() => setMinutes(m)}
              className={cn(
                "min-h-11 rounded-xl border text-sm font-semibold tabular-nums",
                minutes === m ? "border-foreground bg-foreground text-background" : "border-border bg-card",
              )}
            >
              {m}m
            </button>
          ))}
        </div>
        {rushLive ? (
          <button
            type="button"
            disabled={!storeId || save.pending}
            onClick={() => {
              // Clearing a rush clears the window AND the buffer, and leaves the pause flag as it
              // stands so the kitchen is never silently reopened.
              void write({ manualClosed: row?.manualClosed === true, rushMinutes: 0 });
              setRushOpen(false);
            }}
            className="mt-2 min-h-11 w-full rounded-xl border border-border bg-card px-4 text-sm font-semibold disabled:opacity-40"
          >
            End rush now
          </button>
        ) : null}
      </Sheet>
    </SellerPageFrame>
  );
}

export default RestaurantStatus;
