"use client";
// Always-available alert status/control for the console header. It never prompts on mount: a
// "default" click asks through the manager's click-only handler, a "denied" click reopens the
// browser/Android unblock instructions, and a granted click re-checks the permission. The compact
// dot keeps Active / Off / Blocked visible in the header at all times.
import { useState } from "react";
import { Bell, BellOff, BellRing } from "lucide-react";
import { Button } from "@/components/ui/button";
import { AlertUnblockDialog } from "@/components/notifications/AlertUnblockDialog";
import { useAlertPermissionStore } from "@/lib/notifications/alertStore";
import { cn } from "@/lib/utils";

export function DesktopAlertsToggle() {
  const status = useAlertPermissionStore((s) => s.status);
  const busy = useAlertPermissionStore((s) => s.busy);
  const enable = useAlertPermissionStore((s) => s.enable);
  const checkAgain = useAlertPermissionStore((s) => s.checkAgain);
  const [open, setOpen] = useState(false);

  if (status === null || status === "unsupported") return null;

  const active = status === "granted";
  const blocked = status === "denied";
  const label = active ? "Alerts active" : blocked ? "Alerts blocked" : "Alerts off";
  const Icon = active ? BellRing : blocked ? BellOff : Bell;
  const dot = active ? "bg-success" : blocked ? "bg-destructive" : "bg-warning";

  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        className="gap-2 text-muted-foreground"
        aria-label={label}
        disabled={busy}
        onClick={() => {
          if (status === "default") void enable();
          else if (status === "denied") setOpen(true);
          else void checkAgain();
        }}
      >
        <span className="relative inline-flex">
          <Icon className="size-4" aria-hidden />
          <span
            className={cn("absolute -right-0.5 -top-0.5 size-2 rounded-full border border-card", dot)}
            aria-hidden
          />
        </span>
        <span className="hidden text-[12px] sm:inline">{label}</span>
      </Button>
      <AlertUnblockDialog open={open} onOpenChange={setOpen} />
    </>
  );
}
