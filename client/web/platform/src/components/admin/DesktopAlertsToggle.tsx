"use client";
// Console header control for browser notifications. The permission prompt fires only from this
// button's own click; once the user has blocked the site the control turns into a status hint
// pointing at the address-bar site controls, because a second `requestPermission()` cannot reopen
// a denied prompt.
import { useEffect, useState } from "react";
import { BellOff, BellRing } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
  desktopAlertState,
  requestDesktopAlerts,
  type DesktopAlertState,
} from "@/lib/notifications/desktopAlerts";

/** Renders nothing once alerts are available (or the browser has no such API). */
export function DesktopAlertsToggle() {
  // Read after mount: the browser's answer is unknown during SSR, so the first paint must not
  // guess at it and hydration stays identical on both sides.
  const [state, setState] = useState<DesktopAlertState | null>(null);
  const [hintOpen, setHintOpen] = useState(false);

  useEffect(() => setState(desktopAlertState()), []);

  if (state === null || state === "unsupported" || state === "granted") return null;

  if (state === "denied") {
    return (
      <Tooltip open={hintOpen} onOpenChange={setHintOpen}>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            className="gap-2 text-muted-foreground"
            aria-label="Desktop alerts are blocked — how to re-enable them"
            onClick={() => setHintOpen(true)}
          >
            <BellOff className="size-4" aria-hidden />
            <span className="hidden text-[12px] sm:inline">Alerts blocked</span>
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom" align="end" className="max-w-xs">
          Desktop alerts are blocked for this site. Click the site icon in your browser&apos;s address
          bar, then allow notifications. Asking again from here cannot reopen the prompt.
        </TooltipContent>
      </Tooltip>
    );
  }

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className="gap-2 text-muted-foreground"
          aria-label="Enable desktop alerts"
          onClick={() => void requestDesktopAlerts().then(setState)}
        >
          <BellRing className="size-4" aria-hidden />
          <span className="hidden text-[12px] sm:inline">Enable desktop alerts</span>
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" align="end" className="max-w-xs">
        Ring this console when an order needs attention, even in a background tab.
      </TooltipContent>
    </Tooltip>
  );
}
