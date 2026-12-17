"use client";
import { useEffect } from "react";
import { BellRing, ExternalLink } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { useAlertPermissionStore } from "@/lib/notifications/alertStore";
import { alertUnblockGuide, shellUnblockGuide } from "@/lib/notifications/alertManager";

/**
 * The one recovery dialog for blocked alerts. The browser's own prompt cannot be reopened once the
 * user chose Block, so this shows the exact two-step browser/Android instructions and re-checks live
 * while the user is away; the banner closes itself the moment the permission flips to granted.
 */
export function AlertUnblockDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const status = useAlertPermissionStore((s) => s.status);
  const transport = useAlertPermissionStore((s) => s.transport);
  const busy = useAlertPermissionStore((s) => s.busy);
  const enable = useAlertPermissionStore((s) => s.enable);
  const checkAgain = useAlertPermissionStore((s) => s.checkAgain);

  const guide = transport === "seller-shell" ? shellUnblockGuide() : alertUnblockGuide();

  useEffect(() => {
    if (open && status === "granted") onOpenChange(false);
  }, [open, status, onOpenChange]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-[16px]">
            <BellRing className="size-4 text-brand" aria-hidden />
            {status === "default" ? "Turn on alerts" : "Unblock alerts"}
          </DialogTitle>
          <DialogDescription className="text-[12px] leading-relaxed">
            {status === "default"
              ? "Allow Faazio to show order and review alerts on this device."
              : `Your ${guide.browser} settings are blocking Faazio alerts. Re-enable them here, then come back — this page detects the change by itself.`}
          </DialogDescription>
        </DialogHeader>

        {status === "default" ? (
          <div className="rounded-xl border border-border bg-muted/40 p-3 text-[12px] leading-relaxed text-muted-foreground">
            The browser shows its notification prompt once. Choosing Allow registers this device for
            order, approval and review alerts.
          </div>
        ) : (
          <ol className="space-y-2 rounded-xl border border-border bg-muted/40 p-3 text-[12px] leading-relaxed text-foreground">
            {guide.steps.map((step, index) => (
              <li key={step} className="flex gap-2">
                <span className="num flex size-5 shrink-0 items-center justify-center rounded-full bg-card text-[11px] font-bold text-muted-foreground">
                  {index + 1}
                </span>
                <span className="min-w-0 flex-1">{step}</span>
              </li>
            ))}
          </ol>
        )}

        <DialogFooter className="gap-2 sm:gap-2">
          {transport === "seller-shell" && status !== "granted" ? (
            <Button
              variant="default"
              size="sm"
              disabled={busy}
              onClick={() => void enable()}
              className="gap-1.5"
            >
              <ExternalLink className="size-3.5" aria-hidden />
              {status === "default" ? "Turn on alerts" : busy ? "Opening…" : "Open Settings"}
            </Button>
          ) : null}
          {transport !== "seller-shell" && status === "default" ? (
            <Button
              variant="default"
              size="sm"
              disabled={busy}
              onClick={() => void enable()}
              className="gap-1.5"
            >
              {busy ? "Turning on…" : "Turn on alerts"}
            </Button>
          ) : null}
          {status === "denied" ? (
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => void checkAgain()}
            >
              {busy ? "Checking…" : "Check Again"}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
