"use client";
import { useState } from "react";
import { Zap } from "lucide-react";
import { SellerPageFrame } from "@/components/sellers/frame";
import { Card, SectionTitle } from "@/components/sellers/kit";
import { ShopScopeState } from "@/components/sellers/ShopStatusStrip";
import { StoreSwitcher } from "@/components/sellers/StoreSwitcher";
import { setStoreAvailability } from "@/lib/api";
import type { SellerStoreSummary } from "@/lib/api";
import { useSellerScope } from "@/lib/api/hooks";
import { usePortalStore } from "@/lib/api/store";
import { useSellerMutation } from "@/lib/api/useSellerMutation";

const PRESETS = [30, 60, 90, 120] as const;

function clock(iso: string): string {
  return new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });
}

export function RushHour() {
  const { activeStore, loading, sellerStoresError, reloadStores } = useSellerScope();
  const patchSellerStore = usePortalStore((s) => s.patchSellerStore);
  // The shared store slice is the mirror: this page, the Orders strip and the header chip all read
  // the same row, so a rush window started here shows everywhere at once.
  const row = activeStore;

  const storeId = row?.storeId ?? "";
  const [minutes, setMinutes] = useState<number>(60);
  const rush = row?.rushUntil ? new Date(row.rushUntil) : null;
  const live = rush ? rush.getTime() > Date.now() : false;

  const save = useSellerMutation(setStoreAvailability, {
    success: (result: SellerStoreSummary) =>
      result.rushUntil && new Date(result.rushUntil).getTime() > Date.now()
        ? `Rush on until ${clock(result.rushUntil)}`
        : "Rush mode off",
    errorTitle: "Could not change rush mode",
    // The written row is the truth: mirror the window and the re-derived open flag as the gateway
    // stored them (the row is mapped like a list read, so no field goes `undefined`).
    onSuccess: (result: SellerStoreSummary) => patchSellerStore(result.storeId, result),
  });

  function start(mins: number) {
    if (!storeId) return;
    void save.run(storeId, { manualClosed: false, rushMinutes: mins });
  }

  return (
    <SellerPageFrame
      title="Rush hour"
      back
      // The same mobile switcher as the status page: a rush window belongs to ONE shop, so the shop
      // it applies to is switchable right here instead of being an invisible choice.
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
          <Card
            className={`flex items-center gap-4 ${live ? "border-brand/40 bg-brand-soft" : ""}`}
          >
            <span
              className={`grid h-12 w-12 shrink-0 place-items-center rounded-2xl ${
                live ? "bg-brand text-white" : "bg-muted text-muted-foreground"
              }`}
            >
              <Zap className="h-6 w-6" />
            </span>
            <div className="min-w-0">
              <p className="text-sm font-bold">
                {live && rush ? `Rush mode on until ${clock(rush.toISOString())}` : "Rush mode is off"}
              </p>
              <p className="text-xs text-muted-foreground">
                {live
                  ? "You take orders outside your normal hours until it ends."
                  : `Turn it on when you can handle extra orders outside your hours (${row.openTime} – ${row.closeTime}).`}
              </p>
            </div>
          </Card>

          <SectionTitle>Start a rush window</SectionTitle>
          <div className="grid grid-cols-4 gap-2">
            {PRESETS.map((m) => (
              <button
                key={m}
                onClick={() => setMinutes(m)}
                className={`min-h-11 rounded-xl border text-sm font-semibold tabular-nums transition-colors ${
                  minutes === m
                    ? "border-foreground bg-foreground text-background"
                    : "border-border bg-card"
                }`}
              >
                {m < 60 ? `${m}m` : `${m / 60}h`}
              </button>
            ))}
          </div>

          <button
            disabled={!storeId || save.pending}
            onClick={() => start(minutes)}
            className="mt-3 min-h-12 w-full rounded-xl bg-brand px-4 text-sm font-semibold text-white disabled:opacity-40"
          >
            {save.pending ? "Starting…" : live ? `Extend rush by ${minutes} min` : `Start ${minutes} min rush`}
          </button>

          {live && (
            <button
              disabled={!storeId || save.pending}
              onClick={() => start(0)}
              className="mt-2 min-h-11 w-full rounded-xl border border-border bg-card px-4 text-sm font-semibold disabled:opacity-40"
            >
              End rush now
            </button>
          )}
        </>
      )}

      <p className="mt-6 text-xs leading-relaxed text-muted-foreground">
        The window is stored on the shop, so the customer app starts and stops accepting orders at the
        same moment the console does. It ends by itself — nothing has to be switched back.
      </p>
    </SellerPageFrame>
  );
}

export default RushHour;
