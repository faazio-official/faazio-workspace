"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, PhoneCall, RefreshCw, XCircle } from "lucide-react";
import { toast } from "sonner";
import { Card, PageHeader, PrimaryButton, SectionTitle } from "@/components/sellers/kit";

type Health = {
  sdkInt: number;
  notificationsEnabled: boolean;
  fullScreenIntentAllowed: boolean;
  alarmVolume: number;
  alarmMaxVolume: number;
  dndActive: boolean;
  ringerMode: number;
  ignoringBatteryOptimizations: boolean;
  alarmRunning: boolean;
};

type ShellBridge = {
  getAlertHealth?: () => Promise<Health | null>;
  ringTestAlarm?: () => Promise<boolean | null>;
  openFullScreenIntentSettings?: () => Promise<unknown>;
  openSoundSettings?: () => Promise<unknown>;
  openAppNotificationSettings?: () => Promise<unknown>;
  openBatteryOptimizationSettings?: () => Promise<unknown>;
  openDndSettings?: () => Promise<unknown>;
};

function bridge(): ShellBridge | null {
  if (typeof window === "undefined") return null;
  const shell = (window as unknown as { FaazioShell?: ShellBridge }).FaazioShell;
  return shell && typeof shell.getAlertHealth === "function" ? shell : null;
}

type CheckRow = {
  key: string;
  label: string;
  ok: boolean | null;
  detail: string;
  action?: { label: string; run: () => void } | undefined;
};

const OEM_STEPS: Array<{ brand: string; steps: string }> = [
  { brand: "Xiaomi / HyperOS", steps: "Settings → Apps → Faazio Seller → Autostart: allow; Battery saver: No restrictions." },
  { brand: "Vivo / iQOO", steps: "Settings → Battery → Background power consumption → allow Faazio Seller; Autostart: allow." },
  { brand: "Oppo / ColorOS / Realme", steps: "Settings → Battery → App battery management → allow background and auto-launch." },
  { brand: "Samsung", steps: "Settings → Battery → Background usage limits → remove Faazio Seller from Sleeping apps." },
];

export default function AlertHealthClient() {
  const [health, setHealth] = useState<Health | null>(null);
  const [supported, setSupported] = useState<boolean | null>(null);
  const [loading, setLoading] = useState(false);
  const [ringing, setRinging] = useState(false);

  const refresh = useCallback(async () => {
    const shell = bridge();
    if (!shell?.getAlertHealth) {
      setSupported(false);
      setHealth(null);
      return;
    }
    setSupported(true);
    setLoading(true);
    try {
      setHealth(await shell.getAlertHealth());
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const ring = useCallback(async () => {
    const shell = bridge();
    if (!shell?.ringTestAlarm) return;
    setRinging(true);
    try {
      const ok = await shell.ringTestAlarm();
      if (ok === false) toast.error("The test ring could not start on this device.");
      else toast.success("Test ring started — it runs 5 seconds through the real alarm service.");
      setTimeout(() => setRinging(false), 5_500);
    } catch {
      setRinging(false);
      toast.error("The test ring could not start on this device.");
    }
  }, []);

  if (supported === false) {
    return (
      <div>
        <PageHeader title="Alert health check" sub="Order alert readiness" />
        <div className="px-4 pt-4">
          <Card className="p-5">
            <p className="text-sm font-semibold">Open this screen in the Faazio Seller Android app</p>
            <p className="mt-1 text-sm text-muted-foreground">
              The checks read the phone&apos;s notification permission, alarm volume, full-screen
              intent and battery settings, so they only work inside the native seller app. In a
              browser tab the console still plays the in-page alarm.
            </p>
          </Card>
        </div>
      </div>
    );
  }

  const alarmVolumeOk = health ? health.alarmVolume > 0 : null;
  const notificationOk = health ? health.notificationsEnabled : null;
  const fsiOk = health ? health.fullScreenIntentAllowed : null;
  const dndOk = health ? !health.dndActive : null;
  const batteryOk = health ? health.ignoringBatteryOptimizations : null;
  const silentMode = health ? health.ringerMode !== 2 : null;

  const shell = bridge();
  const rows: CheckRow[] = health
    ? [
        {
          key: "notifications",
          label: "Notification permission",
          ok: notificationOk,
          detail: notificationOk
            ? "Faazio Seller can post order alerts."
            : "Alerts are blocked by the system. Allow notifications for Faazio Seller.",
          action: shell?.openAppNotificationSettings
            ? { label: "Open notification settings", run: () => void shell.openAppNotificationSettings?.() }
            : undefined,
        },
        {
          key: "fsi",
          label: "Full-screen intent",
          ok: fsiOk,
          detail: fsiOk
            ? "Locked-screen order alerts can open full screen."
            : "Android blocks full-screen alerts (API 34+ needs this allowed). A loud heads-up notification is still shown.",
          action: shell?.openFullScreenIntentSettings
            ? { label: "Allow full-screen alerts", run: () => void shell.openFullScreenIntentSettings?.() }
            : undefined,
        },
        {
          key: "alarm-volume",
          label: "Alarm volume above zero",
          ok: alarmVolumeOk,
          detail: health
            ? `Alarm stream is at ${health.alarmVolume} of ${health.alarmMaxVolume}.`
            : "",
          action: shell?.openSoundSettings
            ? { label: "Open sound settings", run: () => void shell.openSoundSettings?.() }
            : undefined,
        },
        {
          key: "dnd",
          label: "Do Not Disturb is off",
          ok: dndOk,
          detail: health?.dndActive
            ? "Do Not Disturb is on, so the alarm may be silenced. Allow Faazio Seller as an exception or turn DND off."
            : "Do Not Disturb is not blocking alerts.",
          action: shell?.openDndSettings
            ? { label: "Open DND settings", run: () => void shell.openDndSettings?.() }
            : undefined,
        },
        {
          key: "ringer",
          label: "Phone is not on silent or vibrate",
          ok: silentMode,
          detail: silentMode ? "Ringer mode is normal." : "Phone is on silent or vibrate — the alarm still rings unless alarm volume is zero.",
        },
        {
          key: "battery",
          label: "Battery optimization off for Faazio Seller",
          ok: batteryOk,
          detail: batteryOk
            ? "Faazio Seller runs unrestricted in the background."
            : "Set Battery usage to Unrestricted so the alarm service starts when the app is swiped away.",
          action: shell?.openBatteryOptimizationSettings
            ? { label: "Open battery settings", run: () => void shell.openBatteryOptimizationSettings?.() }
            : undefined,
        },
      ]
    : [];

  const allOk = rows.length > 0 && rows.every((r) => r.ok === true);

  return (
    <div>
      <PageHeader
        title="Alert health check"
        sub="Order alert readiness"
        right={
          <button
            type="button"
            aria-label="Re-check"
            onClick={() => void refresh()}
            className="rounded-full p-2 hover:bg-muted"
          >
            <RefreshCw className={loading ? "h-4 w-4 animate-spin" : "h-4 w-4"} />
          </button>
        }
      />
      <div className="space-y-3 px-4 pb-24 pt-4">
        <Card className="p-4">
          <div className="flex items-start gap-3">
            {allOk ? (
              <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-success" aria-hidden />
            ) : (
              <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-warning" aria-hidden />
            )}
            <div className="min-w-0">
              <p className="text-sm font-semibold">
                {health === null
                  ? loading
                    ? "Reading phone alert settings…"
                    : "Could not read phone alert settings"
                  : allOk
                    ? "Order alerts are fully armed"
                    : "Some checks need attention"}
              </p>
              <p className="mt-1 text-sm text-muted-foreground">
                {health === null
                  ? "Tap re-check if this stays on screen."
                  : "New-order alarms ring for 30–45 seconds even when the app is in the background or swiped away, as long as these checks pass."}
              </p>
            </div>
          </div>
          <PrimaryButton
            className="mt-4 inline-flex w-full items-center justify-center gap-2"
            onClick={() => void ring()}
            disabled={ringing || loading}
          >
            <PhoneCall className="h-4 w-4" aria-hidden />
            {ringing ? "Ringing…" : "Ring test alarm (5 s)"}
          </PrimaryButton>
        </Card>

        <SectionTitle>Checks</SectionTitle>
        <div className="space-y-2">
          {rows.map((row) => (
            <Card key={row.key} className="p-4">
              <div className="flex items-start gap-3">
                {row.ok ? (
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden />
                ) : (
                  <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" aria-hidden />
                )}
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold">{row.label}</p>
                  <p className="mt-0.5 text-sm text-muted-foreground">{row.detail}</p>
                  {!row.ok && row.action ? (
                    <PrimaryButton variant="outline" className="mt-3" onClick={row.action.run}>
                      {row.action.label}
                    </PrimaryButton>
                  ) : null}
                </div>
              </div>
            </Card>
          ))}
        </div>

        <SectionTitle>OEM autostart checklist</SectionTitle>
        <Card className="divide-y divide-border p-0">
          {OEM_STEPS.map((oem) => (
            <div key={oem.brand} className="p-4">
              <p className="text-sm font-semibold">{oem.brand}</p>
              <p className="mt-0.5 text-sm text-muted-foreground">{oem.steps}</p>
            </div>
          ))}
        </Card>
        <p className="px-1 text-xs text-muted-foreground">
          These phone settings cannot be read or changed by the app; follow the steps for your phone
          brand once.
        </p>
      </div>
    </div>
  );
}
