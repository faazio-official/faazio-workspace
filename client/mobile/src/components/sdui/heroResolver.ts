import type { SduiWidget } from '@/services/api/sduiLayout';

const MAX_FALLBACK_HOPS = 4;

type WindowState = 'live' | 'scheduled' | 'expired';

function windowState(widget: SduiWidget, now: number): WindowState {
  const s = widget.schedule;
  if (!s) return 'live';
  const start = Date.parse(s.starts_at_utc);
  const end = Date.parse(s.expires_at_utc);
  if (!Number.isNaN(start) && now < start) return 'scheduled';
  if (!Number.isNaN(end) && now >= end) return 'expired';
  return 'live';
}

/** Follow a SWAP_TO_FALLBACK chain to the first widget that can render now. */
function followFallback(byId: Map<string, SduiWidget>, id: string, now: number): SduiWidget | null {
  let current = byId.get(id);
  for (let hop = 0; current && hop < MAX_FALLBACK_HOPS; hop += 1) {
    if (windowState(current, now) === 'live') return current;
    const nextId =
      current.schedule?.on_expire_action === 'SWAP_TO_FALLBACK'
        ? current.schedule.fallback_widget_id
        : undefined;
    if (!nextId) return null;
    current = byId.get(nextId);
  }
  return null;
}

/**
 * Pick the hero the surface renders right now, judged against the server clock.
 *
 * Priority wins among open windows. An expired hero either swaps to its
 * pre-delivered fallback widget or keeps rendering so the card can state that the
 * offer ended. A not-yet-open hero never blocks a live one. `null` means the slot is
 * empty for this screen — the band collapses (there is no house-banner fallback).
 */
export function selectHeroWidget(widgets: SduiWidget[], now: number): SduiWidget | null {
  // Priority decides, as the contract above states. Sorting (rather than trusting array order) means a
  // payload whose widgets are ordered differently from their priorities still resolves deterministically.
  const heroes = widgets
    .filter((w) => w.type === 'HERO_PROMO_BANNER')
    .sort((a, b) => a.priority - b.priority);
  if (heroes.length === 0) return null;
  const byId = new Map(heroes.map((w) => [w.widget_id, w]));

  for (const widget of heroes) {
    const state = windowState(widget, now);
    if (state === 'live') return widget;
    if (state === 'expired') {
      if (widget.schedule?.on_expire_action === 'LOCK_OVERLAY') return widget;
      const fallbackId = widget.schedule?.fallback_widget_id;
      if (fallbackId) {
        const resolved = followFallback(byId, fallbackId, now);
        if (resolved) return resolved;
        continue;
      }
      return widget;
    }
  }
  return null;
}

/** True while the widget's window has closed but it is asked to stay on screen. */
export function heroExpired(widget: SduiWidget, now: number): boolean {
  return windowState(widget, now) === 'expired';
}

/** Where a hero tap goes. Every route the app can honour is listed here, nothing more. */
export type SduiHeroTarget =
  | { kind: 'coupon'; code: string }
  | { kind: 'product'; id: string }
  | { kind: 'store'; id: string }
  | { kind: 'venue'; id: string };

const ROUTES: ReadonlyArray<{ re: RegExp; kind: 'coupon' | 'product' | 'store' | 'venue' }> = [
  { re: /^faazio:\/\/food\/offers\/([^/?#]+)/i, kind: 'coupon' },
  { re: /^faazio:\/\/product\/([^/?#]+)/i, kind: 'product' },
  { re: /^faazio:\/\/store\/([^/?#]+)/i, kind: 'store' },
  { re: /^faazio:\/\/venue\/([^/?#]+)/i, kind: 'venue' },
];

/**
 * Resolve a hero's deep link. Unknown or `NONE` actions return null, and the card then
 * renders without a CTA instead of promising a navigation that does not exist.
 */
export function resolveHeroTarget(widget: SduiWidget): SduiHeroTarget | null {
  const action = widget.action;
  if (!action || action.type !== 'DEEP_LINK' || !action.route) return null;
  for (const { re, kind } of ROUTES) {
    const match = re.exec(action.route);
    if (!match?.[1]) continue;
    const value = decodeURIComponent(match[1]);
    if (kind === 'coupon') return { kind: 'coupon', code: value.toUpperCase() };
    return { kind, id: value };
  }
  return null;
}
