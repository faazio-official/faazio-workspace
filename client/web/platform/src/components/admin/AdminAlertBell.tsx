"use client";
// Super Admin / district admin stale-order bell. Polls `GET /admin/alerts` (30 s) — the same rows
// admins.order_alerts holds, written by the gateway scanner — and rings until they are acknowledged:
// one browser notification per new alert, plus a looping chime that only starts after a user
// gesture, because browsers block audio until then. Nothing here asks for notification permission:
// the console header's alert status control (and the top-strip banner) is the only place that prompts.
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { BellRing, Check } from "lucide-react";
import { remote } from "@/lib/api/http";
import { remoteConfigured } from "@/lib/config";
import { useLiveJson } from "@/lib/api/live";
import { showDesktopAlert } from "@/lib/notifications/desktopAlerts";

export type OrderAlert = {
  alertId: string;
  customerOrderId: string;
  kind: string;
  district?: string;
  detail?: string;
  firstSeen: string;
};

const TITLES: Record<string, string> = {
  STALE_SELLER_ACCEPT: "Store has not accepted an order",
  STALE_NO_RIDER: "Accepted order has no rider",
  STALE_PICKUP: "Rider waiting too long at store",
  RIDER_UNREACHABLE: "Assigned rider went offline",
};

export function AdminAlertBell() {
  const [acknowledged, setAcknowledged] = useState<string[]>([]);
  const { data } = useLiveJson<OrderAlert[]>(remoteConfigured() ? "/admin/alerts" : null, {
    intervalMs: 30_000,
    idleIntervalMs: 60_000,
  });
  const alerts = (data ?? []).filter((a) => !acknowledged.includes(a.alertId));
  const seen = useRef<Set<string>>(new Set());
  const ctx = useRef<AudioContext | null>(null);
  const loop = useRef<ReturnType<typeof setInterval> | null>(null);

  // Audio unlock: create the context on the first gesture so a later alarm can sound.
  useEffect(() => {
    const unlock = () => {
      if (!ctx.current) {
        const Ctor = window.AudioContext;
        if (Ctor) ctx.current = new Ctor();
      }
      void ctx.current?.resume();
    };
    window.addEventListener("pointerdown", unlock, { once: true });
    return () => window.removeEventListener("pointerdown", unlock);
  }, []);

  const chime = useCallback(() => {
    const audio = ctx.current;
    if (!audio || audio.state !== "running") return;
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.frequency.value = 880;
    gain.gain.setValueAtTime(0.0001, audio.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.2, audio.currentTime + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + 0.45);
    osc.connect(gain).connect(audio.destination);
    osc.start();
    osc.stop(audio.currentTime + 0.5);
  }, []);

  useEffect(() => {
    if (alerts.length === 0) {
      if (loop.current) clearInterval(loop.current);
      loop.current = null;
      return;
    }
    chime();
    if (!loop.current) loop.current = setInterval(chime, 8_000);
    return () => {
      if (loop.current) clearInterval(loop.current);
      loop.current = null;
    };
  }, [alerts.length, chime]);

  // One browser notification per alert we have not announced yet. Nothing is asked for here: the
  // header's "Enable desktop alerts" button owns the permission prompt, so merely opening a console
  // never trips Chrome's quieter notification UI. An alert stays unannounced until then.
  useEffect(() => {
    for (const alert of alerts) {
      if (seen.current.has(alert.alertId)) continue;
      const shown = showDesktopAlert(
        TITLES[alert.kind] ?? "Order needs attention",
        alert.detail || alert.customerOrderId,
      );
      if (shown) seen.current.add(alert.alertId);
    }
  }, [alerts]);

  const ack = useCallback(async (alertId: string) => {
    setAcknowledged((prev) => [...prev, alertId]);
    await remote.post(`/admin/alerts/${alertId}/ack`, {}).catch(() => {
      // A failed ack keeps the row on the server; the next poll brings it back.
      setAcknowledged((prev) => prev.filter((id) => id !== alertId));
    });
  }, []);

  if (alerts.length === 0) return null;

  return (
    <div className="rounded-lg border border-amber-300/70 bg-amber-50 p-3 text-sm dark:border-amber-500/40 dark:bg-amber-950/40">
      <div className="mb-2 flex items-center gap-2 font-medium">
        <BellRing className="h-4 w-4" aria-hidden />
        {alerts.length} order{alerts.length === 1 ? "" : "s"} need attention
      </div>
      <ul className="space-y-1">
        {alerts.slice(0, 5).map((alert) => (
          <li key={alert.alertId} className="flex items-start justify-between gap-2">
            <Link
              className="underline-offset-2 hover:underline"
              href={`/admin/super/orders/${encodeURIComponent(alert.customerOrderId)}`}
            >
              {TITLES[alert.kind] ?? alert.kind}
              <span className="text-muted-foreground"> · {alert.customerOrderId.slice(0, 8)}</span>
            </Link>
            <button
              type="button"
              className="rounded p-1 text-muted-foreground hover:bg-amber-200/60 dark:hover:bg-amber-900/40"
              aria-label="Acknowledge alert"
              onClick={() => void ack(alert.alertId)}
            >
              <Check className="h-4 w-4" aria-hidden />
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
