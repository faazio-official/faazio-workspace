"use client";
// Super Admin / district admin alert bell. Polls `GET /admin/alerts` (30 s) — the same rows
// admins.order_alerts holds, written by the gateway scanner — and rings until they are
// acknowledged: one browser notification per new alert, plus a looping chime that only starts
// after a user gesture, because browsers block audio until then. Nothing here asks for
// notification permission: the console header's alert status control (and the top-strip banner) is
// the only place that prompts.
//
// 0249: the bell also carries the rider applications waiting on review. A submission enqueues one
// in-app inbox row per admin (`RIDER_APPLICATION_SUBMITTED`, read from `GET /notifications`) and
// the bell links straight to `/admin/super/delivery-boys?riderId=…`, which opens that rider's
// review dialog on arrival.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { BellRing, Check } from "lucide-react";
import { remote } from "@/lib/api/http";
import { remoteConfigured } from "@/lib/config";
import { useLiveJson } from "@/lib/api/live";
import { markNotificationRead, type PortalNotification } from "@/lib/api";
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

/** The rider-application inbox kind the delivery handler enqueues on submit (0249). */
const RIDER_APPLICATION = "RIDER_APPLICATION_SUBMITTED";

/** One row the bell renders: an ops alert or a rider application waiting on review. */
type BellItem = {
  id: string;
  title: string;
  detail: string;
  href: string;
  /** Persists the acknowledgement; a failure brings the row back on the next poll. */
  ack: () => Promise<void>;
};

/** The rider id the delivery handler put in the payload, when it put one. */
function riderIdOf(row: PortalNotification): string | null {
  const raw = row.data?.["riderId"];
  return typeof raw === "string" && raw.length > 0 ? raw : null;
}

export function AdminAlertBell() {
  const [acknowledged, setAcknowledged] = useState<string[]>([]);
  const { data } = useLiveJson<OrderAlert[]>(remoteConfigured() ? "/admin/alerts" : null, {
    intervalMs: 30_000,
    idleIntervalMs: 60_000,
  });
  const inbox = useLiveJson<PortalNotification[]>(
    remoteConfigured() ? "/notifications" : null,
    { intervalMs: 30_000, idleIntervalMs: 60_000 },
  );
  const refreshInbox = inbox.refresh;
  // The rider applications: unread inbox rows of that kind that name a rider.
  const riderRows = useMemo(
    () =>
      (inbox.data ?? []).filter(
        (row) => row.kind === RIDER_APPLICATION && !row.readAt && riderIdOf(row) !== null,
      ),
    [inbox.data],
  );

  const items = useMemo<BellItem[]>(() => {
    const orders: BellItem[] = (data ?? [])
      .filter((alert) => !acknowledged.includes(alert.alertId))
      .map((alert) => ({
        id: alert.alertId,
        title: TITLES[alert.kind] ?? "Order needs attention",
        detail: alert.detail || alert.customerOrderId,
        href: `/admin/super/orders/${encodeURIComponent(alert.customerOrderId)}`,
        ack: async () => {
          setAcknowledged((prev) => [...prev, alert.alertId]);
          await remote.post(`/admin/alerts/${alert.alertId}/ack`, {}).catch(() => {
            // A failed ack keeps the row on the server; the next poll brings it back.
            setAcknowledged((prev) => prev.filter((id) => id !== alert.alertId));
          });
        },
      }));
    const riders: BellItem[] = riderRows
      .filter((row) => !acknowledged.includes(row.id))
      .map((row) => {
        const riderId = riderIdOf(row) as string;
        return {
          id: row.id,
          title: row.title || "New rider application",
          detail: row.body,
          href: `/admin/super/delivery-boys?riderId=${encodeURIComponent(riderId)}`,
          ack: async () => {
            setAcknowledged((prev) => [...prev, row.id]);
            await markNotificationRead(row.id)
              .then(() => refreshInbox())
              .catch(() => {
                // An unread row stays unread on the server; the next poll brings it back.
                setAcknowledged((prev) => prev.filter((id) => id !== row.id));
              });
          },
        };
      });
    return [...riders, ...orders];
  }, [acknowledged, data, refreshInbox, riderRows]);

  const seen = useRef<Set<string>>(new Set());
  const ctx = useRef<AudioContext | null>(null);
  const loop = useRef<ReturnType<typeof setInterval> | null>(null);

  const [soundReady, setSoundReady] = useState(false);
  // Audio unlock: browsers keep an AudioContext suspended until a user gesture. Unlock on the
  // first pointerdown AND expose an explicit button, so a blocked alarm is visible, not silent.
  const unlockAudio = useCallback(() => {
    if (!ctx.current) {
      const Ctor = window.AudioContext;
      if (Ctor) ctx.current = new Ctor();
    }
    const resume = ctx.current?.resume();
    void Promise.resolve(resume).then(() => {
      setSoundReady(ctx.current?.state === "running");
    });
  }, []);
  useEffect(() => {
    window.addEventListener("pointerdown", unlockAudio, { once: true });
    return () => window.removeEventListener("pointerdown", unlockAudio);
  }, [unlockAudio]);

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
    if (items.length === 0) {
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
  }, [items.length, chime]);

  // One browser notification per item we have not announced yet. Nothing is asked for here: the
  // header's "Enable desktop alerts" button owns the permission prompt, so merely opening a
  // console never trips Chrome's quieter notification UI. An item stays unannounced until then.
  useEffect(() => {
    for (const item of items) {
      if (seen.current.has(item.id)) continue;
      const shown = showDesktopAlert(item.title, item.detail);
      if (shown) seen.current.add(item.id);
    }
  }, [items]);

  if (items.length === 0) return null;

  const riderCount = items.filter((item) => item.href.includes("riderId=")).length;
  const orderCount = items.length - riderCount;
  const headline =
    riderCount > 0 && orderCount > 0
      ? `${riderCount} rider application${riderCount === 1 ? "" : "s"} · ${orderCount} order${orderCount === 1 ? "" : "s"}`
      : riderCount > 0
        ? `${riderCount} rider application${riderCount === 1 ? "" : "s"} to review`
        : `${orderCount} order${orderCount === 1 ? "" : "s"} need${orderCount === 1 ? "s" : ""} attention`;

  return (
    <div className="rounded-lg border border-amber-300/70 bg-amber-50 p-3 text-sm dark:border-amber-500/40 dark:bg-amber-950/40">
      <div className="mb-2 flex items-center gap-2 font-medium">
        <BellRing className="h-4 w-4" aria-hidden />
        {headline}
        {!soundReady ? (
          <button
            type="button"
            onClick={unlockAudio}
            className="ml-auto inline-flex min-h-[44px] items-center rounded bg-amber-200/70 px-2 py-0.5 text-xs font-medium sm:min-h-0"
          >
            Enable alert sound
          </button>
        ) : null}
      </div>
      <ul className="space-y-1">
        {items.slice(0, 5).map((item) => (
          <li key={item.id} className="flex items-start justify-between gap-2">
            <Link className="inline-flex min-h-[44px] items-center underline-offset-2 hover:underline sm:min-h-0" href={item.href}>
              {item.title}
              {item.detail ? (
                <span className="text-muted-foreground"> · {item.detail.slice(0, 48)}</span>
              ) : null}
            </Link>
            <button
              type="button"
              className="inline-flex h-[44px] w-[44px] shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-amber-200/60 sm:h-auto sm:w-auto sm:p-1 dark:hover:bg-amber-900/40"
              aria-label="Acknowledge alert"
              onClick={() => void item.ack()}
            >
              <Check className="h-4 w-4" aria-hidden />
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
