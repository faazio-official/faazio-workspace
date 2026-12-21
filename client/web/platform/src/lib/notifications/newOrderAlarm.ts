"use client";

/**
 * Seller-console new-order alerts on the web. Audio only plays after a real user gesture resumes
 * an AudioContext (browser autoplay policy), so the seller shell shows an explicit "Enable" banner
 * instead of pretending the alarm sounded. Desktop notifications use the same opt-in click.
 */
const SOUND_KEY = "faazio:sellerSoundOptIn";

let ctx: AudioContext | null = null;

export function soundOptIn(): boolean {
  try {
    return window.localStorage.getItem(SOUND_KEY) === "1";
  } catch {
    return false;
  }
}

function ensureContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  if (!ctx) {
    const legacy = window as unknown as { webkitAudioContext?: typeof AudioContext };
    const Ctor = window.AudioContext ?? legacy.webkitAudioContext;
    if (!Ctor) return null;
    ctx = new Ctor();
  }
  return ctx;
}

export function soundReady(): boolean {
  return ctx?.state === "running";
}

/** Call from a click: resumes audio and asks for desktop notification permission. */
export async function enableOrderAlerts(): Promise<NotificationPermission | "unsupported"> {
  const audio = ensureContext();
  if (audio) {
    try {
      await audio.resume();
    } catch {
      return typeof Notification === "undefined" ? "unsupported" : Notification.permission;
    }
    if (audio.state === "running") {
      try {
        window.localStorage.setItem(SOUND_KEY, "1");
      } catch {
        // Storage disabled (private mode): the alarm still works for this page session.
      }
    }
  }
  if (typeof Notification === "undefined") return "unsupported";
  if (Notification.permission === "default") return Notification.requestPermission();
  return Notification.permission;
}

export function playNewOrderChime(): void {
  const audio = ctx;
  if (!audio || audio.state !== "running") return;
  const start = audio.currentTime;
  for (const offset of [0, 0.28, 0.56]) {
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.type = "sine";
    osc.frequency.value = 880;
    gain.gain.setValueAtTime(0.0001, start + offset);
    gain.gain.exponentialRampToValueAtTime(0.25, start + offset + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + offset + 0.22);
    osc.connect(gain).connect(audio.destination);
    osc.start(start + offset);
    osc.stop(start + offset + 0.25);
  }
}

export function showNewOrderNotification(orderId: string): void {
  if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
  try {
    new Notification("New order received", {
      body: `Order ${orderId} is waiting to be accepted.`,
      tag: "faazio-new-order",
    });
  } catch {
    // Some browsers (older Android WebView) refuse the constructor: the chime still ran.
  }
}
