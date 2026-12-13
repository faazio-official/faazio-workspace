"use client";
// One-line shop status for the Orders tab: is the shop taking orders, the Food rush window, and the
// two queues that are not order statuses (return requests, pharmacy prescriptions). Absorbs the
// standalone /seller/restaurant-status and /seller/rush-hour screens into the page the seller is
// already on, so pausing for a shift costs no navigation.
import Link from "next/link";
import { useEffect, useState } from "react";
import { Clock, FileText, RotateCcw, Zap } from "lucide-react";
import { RadioRow, Sheet, Toggle } from "@/components/sellers/kit";
import { shopStatus, shopStatusLabel } from "@/components/sellers/shells";
import { setStoreAvailability } from "@/lib/api";
import { useActiveStore } from "@/lib/api/hooks";
import { usePortalStore } from "@/lib/api/store";
import { useSellerMutation } from "@/lib/api/useSellerMutation";
import { cn } from "@/lib/utils";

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

const RUSH_PRESETS = [30, 60, 90, 120] as const;

function clock(iso: string): string {
  return new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });
}

export function ShopStatusStrip() {
  const { activeStore } = useActiveStore();
  // The gateway row is the origin; the switch flips on the shared store slice the moment it is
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
  const rush = activeStore?.rushUntil ? new Date(activeStore.rushUntil) : null;
  const rushLive = rush ? rush.getTime() > Date.now() : false;

  const [closeOpen, setCloseOpen] = useState(false);
  const [reason, setReason] = useState(reasons[0]!);
  const [rushOpen, setRushOpen] = useState(false);
  const [minutes, setMinutes] = useState<number>(60);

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

  /** Flip the switch now, write behind it, and put it back with an inline error if refused. */
  async function setStatus(wantOpen: boolean, why?: string) {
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
    patchSellerStore(
      storeId,
      wantOpen
        ? { manualClosed: false, manualCloseReason: "" }
        : { manualClosed: true, manualCloseReason: why ?? "Closed by seller" },
    );
    const result = await save.run(
      storeId,
      wantOpen
        ? { manualClosed: false, reason: "" }
        : { manualClosed: true, reason: why ?? "Closed by seller" },
    );
    if (result === undefined) {
      // Refused (scope, network, a 5xx, a timeout): restore what the gateway last told us and say
      // so on the strip itself, so the switch never looks like it silently reverted.
      patchSellerStore(storeId, before);
      setError(
        wantOpen
          ? "Could not open the shop. It is still closed — check your connection and try again."
          : "Could not close the shop. It is still taking orders — check your connection and try again.",
      );
    }
  }

  const statusLabel = shopStatusLabel(activeStore);

  return (
    <>
      <div className="no-scrollbar flex items-center gap-3 overflow-x-auto rounded-xl border border-border bg-card px-3 py-2">
        <div className="flex shrink-0 items-center gap-2">
          <Toggle
            label="Accepting orders"
            checked={open}
            disabled={!storeId || save.pending}
            onChange={(v) => {
              if (!storeId) return;
              if (!v) {
                setCloseOpen(true);
                return;
              }
              // Turning it on outside the scheduled hours cannot open the shop — the gateway keeps the
              // window authoritative — so offer the rush window instead of a write that changes nothing.
              if (offHours) setRushOpen(true);
              else void setStatus(true);
            }}
          />
          <span
            className={cn("text-[11px] font-semibold", open ? "text-success" : "text-brand")}
          >
            {statusLabel}
          </span>
        </div>

        {offHours || notLive ? (
          <Link
            href="/seller/stores"
            className="flex shrink-0 items-center gap-1 rounded-full border border-border px-2 py-1 text-[11px] font-semibold text-muted-foreground"
          >
            <Clock className="h-3 w-3" />
            Hours
          </Link>
        ) : null}

        {isFood ? (
          <button
            onClick={() => setRushOpen(true)}
            className={cn(
              "flex shrink-0 items-center gap-1 rounded-full border px-2 py-1 text-[11px] font-semibold",
              rushLive ? "border-brand/40 bg-brand-soft text-brand" : "border-border text-muted-foreground",
            )}
          >
            <Zap className={cn("h-3 w-3", rushLive && "fill-brand")} />
            {rushLive && rush
              ? `Rush till ${clock(rush.toISOString())}`
              : offHours
                ? "Open temporarily"
                : "Rush"}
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
                if (!storeId) return;
                void setStatus(false, reason);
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
      </Sheet>

      <Sheet
        open={rushOpen}
        onClose={() => setRushOpen(false)}
        title="Rush hour"
        footer={
          <div className="flex gap-2">
            {rushLive ? (
              <button
                disabled={!storeId || save.pending}
                onClick={() => {
                  if (!storeId) return;
                  // Ending a rush must not unpause a shop the seller closed on purpose: the manual
                  // flag is echoed back as it stands, only the rush window is cleared.
                  void save.run(storeId, {
                    manualClosed: activeStore?.manualClosed === true,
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
                if (!storeId) return;
                void save.run(storeId, { manualClosed: false, rushMinutes: minutes });
                setRushOpen(false);
              }}
              className="min-h-11 flex-1 rounded-xl bg-foreground px-4 text-sm font-semibold text-background disabled:opacity-40"
            >
              {save.pending ? "Starting…" : rushLive ? `Extend by ${minutes} min` : `Start ${minutes} min`}
            </button>
          </div>
        }
      >
        <p className="pb-2 text-xs text-muted-foreground">
          {rushLive && rush
            ? `Rush mode is on until ${clock(rush.toISOString())} — you take orders outside your hours.`
            : "Take orders outside your normal hours while you can handle the extra load."}
        </p>
        <div className="grid grid-cols-4 gap-2">
          {RUSH_PRESETS.map((m) => (
            <button
              key={m}
              onClick={() => setMinutes(m)}
              className={cn(
                "min-h-11 rounded-xl border text-sm font-semibold tabular-nums",
                minutes === m ? "border-foreground bg-foreground text-background" : "border-border bg-card",
              )}
            >
              {m < 60 ? `${m}m` : `${m / 60}h`}
            </button>
          ))}
        </div>
      </Sheet>
    </>
  );
}
