"use client";
import { useState } from "react";
import { BellRing, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { AlertUnblockDialog } from "@/components/notifications/AlertUnblockDialog";
import { useAlertPermissionStore } from "@/lib/notifications/alertStore";
import { cn } from "@/lib/utils";

/**
 * Non-blocking top-strip reminder for the two non-granted permissions. It never asks on mount:
 * the browser prompt fires only from the button's own click, and a blocked site gets the exact
 * browser/Android unblock guide instead of a dead-end "Notifications are blocked" sentence.
 */
export function AlertPermissionBanner({ className }: { className?: string | undefined }) {
  const status = useAlertPermissionStore((s) => s.status);
  const dismissed = useAlertPermissionStore((s) => s.dismissed);
  const busy = useAlertPermissionStore((s) => s.busy);
  const enable = useAlertPermissionStore((s) => s.enable);
  const dismissBanner = useAlertPermissionStore((s) => s.dismissBanner);
  const [guideOpen, setGuideOpen] = useState(false);

  if (
    status === null ||
    status === "unsupported" ||
    status === "granted" ||
    dismissed
  ) {
    return null;
  }

  const neverAsked = status === "default";
  return (
    <>
      <div
        role="status"
        className={cn(
          "mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-warning/40 bg-warning-soft px-3 py-2.5 text-warning",
          className ?? "mx-4",
        )}
      >
        <BellRing className="size-4 shrink-0" aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="text-[12px] font-bold">
            {neverAsked ? "Turn on Order & Review Alerts" : "Alerts are blocked"}
          </p>
          <p className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">
            {neverAsked
              ? "Get new orders, approvals and review decisions even when this tab is in the background."
              : "Your browser is blocking Faazio alerts. Re-enable them to hear about orders and reviews."}
          </p>
        </div>
        {neverAsked ? (
          <Button
            size="sm"
            variant="default"
            disabled={busy}
            onClick={() => void enable()}
          >
            {busy ? "Turning on…" : "Turn on"}
          </Button>
        ) : (
          <Button size="sm" variant="outline" onClick={() => setGuideOpen(true)}>
            Unblock Alerts
          </Button>
        )}
        <button
          type="button"
          aria-label="Dismiss alert reminder for 24 hours"
          onClick={dismissBanner}
          className="inline-flex h-[44px] w-[44px] shrink-0 items-center justify-center rounded-md text-muted-foreground transition hover:bg-card/70 hover:text-foreground sm:h-auto sm:w-auto sm:p-1"
        >
          <X className="size-3.5" aria-hidden />
        </button>
      </div>
      <AlertUnblockDialog open={guideOpen} onOpenChange={setGuideOpen} />
    </>
  );
}
