"use client";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { ChevronRight, Info } from "lucide-react";
import { SellerPageFrame } from "@/components/sellers/frame";
import { Card, RadioRow, SectionTitle, Sheet, Toggle } from "@/components/sellers/kit";
import { setStoreAvailability } from "@/lib/api";
import type { SellerStoreSummary } from "@/lib/api";
import { useSellerScope } from "@/lib/api/hooks";
import { useSellerMutation } from "@/lib/api/useSellerMutation";

const FOOD_REASONS = ["Kitchen is full", "Staff shortage", "Closing early today", "Technical issue", "Other"];
const OTHER_REASONS = ["Staff shortage", "Closing early today", "Inventory unavailable", "Technical issue", "Other"];

function clock(iso: string): string {
  return new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });
}

export function RestaurantStatus() {
  const { activeStore } = useSellerScope();
  const reasons = useMemo(
    () => (activeStore?.sector === "FOOD" ? FOOD_REASONS : OTHER_REASONS),
    [activeStore?.sector],
  );

  // The gateway row is the origin; the mirror flips only after a written response comes back.
  const [row, setRow] = useState<SellerStoreSummary | null>(activeStore);
  useEffect(() => setRow(activeStore), [activeStore]);

  const storeId = row?.storeId ?? "";
  const closed = row?.manualClosed === true;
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
    onSuccess: setRow,
  });

  function setStatus(open: boolean, why?: string) {
    if (!storeId) return;
    void save.run(
      storeId,
      open ? { manualClosed: false, reason: "" } : { manualClosed: true, reason: why ?? "Closed by seller" },
    );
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
              closed ? "bg-brand-soft text-brand" : "bg-success-soft text-success"
            }`}
          >
            {closed ? "Closed" : "Open"}
          </span>
        </div>

        <div className="flex items-center justify-between gap-3 border-t border-border p-4">
          <div className="min-w-0">
            <p className="text-sm font-semibold">Accepting orders</p>
            <p className={`text-xs ${closed ? "text-brand" : "text-success"}`}>
              {closed
                ? row?.manualCloseReason
                  ? `Closed — ${row.manualCloseReason}`
                  : "Closed by you"
                : "Online — receiving orders now"}
            </p>
          </div>
          <Toggle
            label="Accepting orders"
            checked={!closed}
            onChange={(v) => (v ? setStatus(true) : setSheet(true))}
          />
        </div>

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

      {closed && (
        <p className="mt-3 flex gap-2 rounded-xl bg-brand-soft p-3 text-xs text-brand">
          <Info className="h-4 w-4 shrink-0" />
          Customers cannot order from this shop until you switch it back on.
        </p>
      )}

      {!storeId && !closed && (
        <p className="mt-3 text-xs text-muted-foreground">
          Pick a shop in the header to change its status.
        </p>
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
                setStatus(false, reason);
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
