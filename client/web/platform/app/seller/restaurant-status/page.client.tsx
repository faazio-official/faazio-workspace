"use client";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { ChevronRight, Info, Zap } from "lucide-react";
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

/** Rush windows the seller can pick — the same presets the Orders strip offers. */
const RUSH_PRESETS = [30, 60, 90, 120] as const;

function clock(iso: string): string {
  return new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });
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
  // The same reading as the Orders strip: `isOpen` is the gateway's orderable flag, so the badge,
  // the switch and the copy never claim orders during the shop's scheduled closed hours.
  const status = shopStatus(row);
  const open = status === "OPEN";
  const closed = status === "PAUSED";
  const offHours = status === "OFF_HOURS";
  const notLive = status === "NOT_LIVE";
  const rush = row?.rushUntil;
  const rushLive = rush ? new Date(rush).getTime() > Date.now() : false;

  const [sheet, setSheet] = useState(false);
  const [reason, setReason] = useState(reasons[0]!);
  const [rushOpen, setRushOpen] = useState(false);
  const [minutes, setMinutes] = useState<number>(60);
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

  /** Flip now, write behind it, and restore the previous snapshot when the write is refused. */
  async function setStatus(wantOpen: boolean, why?: string) {
    if (!storeId || !activeStore) return;
    // A duplicate tap is dropped by the single-flight wrapper, not refused — leave the row alone.
    if (save.pending) return;
    const before = {
      manualClosed: activeStore.manualClosed,
      manualCloseReason: activeStore.manualCloseReason ?? "",
      isOpen: activeStore.isOpen,
    };
    setError(null);
    // Only the seller's own flag is written here. `isOpen` belongs to the gateway (it folds in the
    // schedule and the approval verdict), so it is mirrored from the written row, never guessed.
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
      patchSellerStore(storeId, before);
      setError(
        wantOpen
          ? "Could not open the shop. It is still closed — check your connection and try again."
          : "Could not close the shop. It is still taking orders — check your connection and try again.",
      );
    }
  }

  /** Start (or extend) a rush window: the way to take orders outside the scheduled hours. */
  function startRush(mins: number) {
    if (!storeId) return;
    setError(null);
    void save.run(storeId, { manualClosed: false, rushMinutes: mins });
    setRushOpen(false);
  }

  return (
    <SellerPageFrame
      title={activeStore?.sector === "FOOD" ? "Restaurant status" : "Store status"}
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
                      ? row.manualCloseReason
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
                // scheduled hours it stays off until a rush window opens the shop.
                disabled={!storeId || save.pending || notLive}
                onChange={(v) => {
                  if (!v) {
                    setSheet(true);
                    return;
                  }
                  // Outside the scheduled hours a switch cannot open the shop: offer the rush window
                  // ("open early / take orders now") instead of dead-end text — the same prompt the
                  // Orders strip opens.
                  if (offHours) {
                    setRushOpen(true);
                    return;
                  }
                  void setStatus(true);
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

            {/* Rush mode is not a Food-only idea: a Mart or a Pharma shop also opens early or
                stays open late with it, so it is offered on every sector. */}
            <button
              type="button"
              onClick={() => setRushOpen(true)}
              disabled={!storeId || save.pending || notLive}
              className="flex w-full items-center justify-between gap-3 border-t border-border p-4 text-left disabled:opacity-40"
            >
              <span className="min-w-0">
                <span className="flex items-center gap-1.5 text-sm font-semibold">
                  <Zap className={cn("h-3.5 w-3.5", rushLive && "fill-brand text-brand")} />
                  Rush mode
                </span>
                <span className="block text-xs text-muted-foreground">
                  {rushLive && rush
                    ? `On until ${clock(rush)}`
                    : offHours
                      ? "Closed now — open early and take orders"
                      : "Off — takes orders within your hours only"}
                </span>
              </span>
              <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
            </button>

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
                  ? `Customers can order again when your hours open at ${row.openTime}. Rush mode takes orders before then.`
                  : NOT_LIVE_PENDING_COPY}
            </p>
          ) : null}
        </>
      )}

      <SectionTitle>Delivery</SectionTitle>
      <Card className="text-xs leading-relaxed text-muted-foreground">
        Radius and rider fee are set per order by the Faazio delivery network, so they are not editable
        here. Your menu prices are.
        <Link href="/seller/pricing" className="mt-2 flex items-center gap-1 text-xs font-semibold text-info">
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
                void setStatus(false, reason);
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
      </Sheet>

      <Sheet
        open={rushOpen}
        onClose={() => setRushOpen(false)}
        title="Open early / take orders now"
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
              onClick={() => startRush(minutes)}
              className="min-h-11 flex-1 rounded-xl bg-foreground px-4 text-sm font-semibold text-background disabled:opacity-40"
            >
              {save.pending ? "Starting…" : `Start ${minutes} min`}
            </button>
          </div>
        }
      >
        <p className="pb-2 text-xs text-muted-foreground">
          {rushLive && rush
            ? `Rush mode is on until ${clock(rush)} — you take orders outside your hours.`
            : `Take orders now, outside your scheduled hours${
                row ? ` (${row.openTime} – ${row.closeTime})` : ""
              }. The window ends by itself, so nothing has to be switched back.`}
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
        {rushLive ? (
          <button
            type="button"
            disabled={!storeId || save.pending}
            onClick={() => {
              if (!storeId) return;
              // Ending a rush must not unpause a shop the seller closed on purpose: the manual flag
              // is echoed as it stands, only the rush window is cleared.
              void save.run(storeId, {
                manualClosed: row?.manualClosed === true,
                rushMinutes: 0,
              });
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
