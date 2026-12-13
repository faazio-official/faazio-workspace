"use client";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { ChevronRight, Info } from "lucide-react";
import { SellerPageFrame } from "@/components/sellers/frame";
import { Card, RadioRow, SectionTitle, Sheet, Toggle } from "@/components/sellers/kit";
import { shopStatus, shopStatusLabel } from "@/components/sellers/shells";
import { setStoreAvailability } from "@/lib/api";
import { useSellerScope } from "@/lib/api/hooks";
import { usePortalStore } from "@/lib/api/store";
import { useSellerMutation } from "@/lib/api/useSellerMutation";

const FOOD_REASONS = ["Kitchen is full", "Staff shortage", "Closing early today", "Technical issue", "Other"];
const OTHER_REASONS = ["Staff shortage", "Closing early today", "Inventory unavailable", "Technical issue", "Other"];

function clock(iso: string): string {
  return new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });
}

export function RestaurantStatus() {
  const { activeStore } = useSellerScope();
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
  const rush = row?.rushUntil;
  const rushLive = rush ? new Date(rush).getTime() > Date.now() : false;

  const [sheet, setSheet] = useState(false);
  const [reason, setReason] = useState(reasons[0]!);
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

  return (
    <SellerPageFrame title={activeStore?.sector === "FOOD" ? "Restaurant status" : "Store status"} back>
      <Card className="space-y-0 p-0">
        <div className="flex items-start justify-between gap-3 p-4">
          <div className="min-w-0">
            <p className="truncate text-sm font-bold">{row?.name ?? "Your shop"}</p>
            <p className="truncate text-xs text-muted-foreground">
              {row?.address || (row ? `${row.openTime} – ${row.closeTime}` : "Loading shop…")}
            </p>
          </div>
          <span
            className={`shrink-0 rounded-full px-2.5 py-1 text-[11px] font-semibold ${
              open ? "bg-success-soft text-success" : "bg-brand-soft text-brand"
            }`}
          >
            {shopStatusLabel(row)}
          </span>
        </div>

        <div className="flex items-center justify-between gap-3 border-t border-border p-4">
          <div className="min-w-0">
            <p className="text-sm font-semibold">Accepting orders</p>
            <p className={`text-xs ${open ? "text-success" : "text-brand"}`}>
              {open
                ? "Receiving orders now"
                : closed
                  ? row?.manualCloseReason
                    ? `Closed — ${row.manualCloseReason}`
                    : "Closed by you"
                  : offHours
                    ? `Outside your hours — opens at ${row?.openTime || "your set time"}`
                    : "Not live yet — customers cannot find this shop"}
            </p>
          </div>
          <Toggle
            label="Accepting orders"
            checked={open}
            disabled={!storeId || save.pending}
            onChange={(v) => {
              if (!v) {
                setSheet(true);
                return;
              }
              // Outside the scheduled hours a switch cannot open the shop: say what actually opens it.
              if (offHours || status === "NOT_LIVE") {
                setError(
                  status === "NOT_LIVE"
                    ? "This shop is not live yet, so it cannot take orders. Turn it on under Store hours & info."
                    : `Your shop opens at ${row?.openTime || "its set time"}. Use rush mode to take orders early.`,
                );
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

        {activeStore?.sector === "FOOD" && (
          <Link href="/seller/rush-hour" className="flex items-center justify-between border-t border-border p-4">
            <div>
              <p className="text-sm font-semibold">Rush mode</p>
              <p className="text-xs text-muted-foreground">
                {rushLive && rush ? `On until ${clock(rush)}` : "Off — takes orders within your hours only"}
              </p>
            </div>
            <ChevronRight className="h-4 w-4 text-muted-foreground" />
          </Link>
        )}

        <Link href="/seller/stores" className="flex items-center justify-between border-t border-border p-4">
          <div>
            <p className="text-sm font-semibold">Store hours</p>
            <p className="text-xs tabular-nums text-muted-foreground">
              {row ? `${row.openTime} – ${row.closeTime}` : "Set them on the store profile"}
            </p>
          </div>
          <ChevronRight className="h-4 w-4 text-muted-foreground" />
        </Link>
      </Card>

      {!open && storeId !== "" ? (
        <p className="mt-3 flex gap-2 rounded-xl bg-brand-soft p-3 text-xs text-brand">
          <Info className="h-4 w-4 shrink-0" />
          {closed
            ? "Customers cannot order from this shop until you switch it back on."
            : offHours
              ? `Customers can order again when your hours open${row?.openTime ? ` at ${row.openTime}` : ""}. Rush mode takes orders before then.`
              : "This shop is not live yet, so customers cannot find or order from it."}
        </p>
      ) : null}

      {!storeId ? (
        <p className="mt-3 text-xs text-muted-foreground">
          Pick a shop in the header to change its status.
        </p>
      ) : null}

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
    </SellerPageFrame>
  );
}

export default RestaurantStatus;
