"use client";
import { cn } from "@/lib/utils";
import { useAlertPermissionStore } from "@/lib/notifications/alertStore";

/**
 * Compact always-available status dot for the portal notification bell: green = active, amber = off
 * (never asked), red = blocked. It renders nothing until the passive permission read lands, so the
 * server render and first client paint stay identical.
 */
export function AlertStatusDot({ className }: { className?: string }) {
  const status = useAlertPermissionStore((s) => s.status);
  if (status === null || status === "unsupported") return null;
  const label =
    status === "granted" ? "Alerts active" : status === "denied" ? "Alerts blocked" : "Alerts off";
  const tone =
    status === "granted" ? "bg-success" : status === "denied" ? "bg-destructive" : "bg-warning";
  return (
    <span
      aria-label={label}
      title={label}
      className={cn(
        "pointer-events-none absolute -bottom-0.5 -left-0.5 size-2.5 rounded-full border border-card",
        tone,
        className,
      )}
    />
  );
}
