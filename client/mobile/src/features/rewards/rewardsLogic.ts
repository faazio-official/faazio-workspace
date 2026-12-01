import {
  COIN_EARN_RATES,
  COIN_REDEEM_APP,
  COIN_EARN_RATE,
  COIN_REDEEM_RATE,
  DISCOUNT_CARD_PERCENT,
  DISCOUNT_CARD_VALIDITY_DAYS,
  STREAK_MILESTONES,
  STREAK_TARGET_DAYS,
} from '@data/rewards/rewards';
import type { FaazioDiscountCard } from '@data/rewards/rewards';
import type { AppBrand } from '@data/types';

/** Local calendar date as 'YYYY-MM-DD' (machine-format, offset-corrected). */
export function toDateKey(date: Date): string {
  const y = date.getFullYear();
  const m = `${date.getMonth() + 1}`.padStart(2, '0');
  const d = `${date.getDate()}`.padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** Number of whole calendar days from `a` to `b` (b - a), signed. */
export function daysBetween(aKey: string, bKey: string): number {
  const a = new Date(`${aKey}T00:00:00`);
  const b = new Date(`${bKey}T00:00:00`);
  return Math.round((b.getTime() - a.getTime()) / 86_400_000);
}

/**
 * Computes the new streak count after an order lands on `today`.
 * - Same day as last order → unchanged (one streak day per calendar day).
 * - Exactly yesterday → +1 (consecutive days maintained).
 * - Any longer gap (or no previous day) → reset to 1 (a missed day kills the cycle).
 */
export function evaluateStreak(lastOrderDay: string | null, today: string): number {
  if (lastOrderDay === null) return 1;
  const gap = daysBetween(lastOrderDay, today);
  if (gap === 0) return 0; // no change — caller keeps the existing count
  if (gap === 1) return 1; // +1 — caller adds to the existing count
  return -1; // hard reset — caller sets streak to 1
}

/** Rupees of redemption value a coin balance can cover (floored to whole rupees). */
export function computeRedeemableRupees(coins: number): number {
  return Math.floor(coins / COIN_REDEEM_RATE);
}

/** True when the card exists and has not expired yet. */
export function isCardActive(card: FaazioDiscountCard | null, now: Date): boolean {
  if (!card) return false;
  return new Date(card.expiresAt).getTime() > now.getTime();
}

/** Coins earned for a given paid order total (floor of total / earn rate). */
export function coinsEarnedFor(orderTotal: number, rupeesPerCoin: number = COIN_EARN_RATE): number {
  if (rupeesPerCoin <= 0) return 0;
  return Math.floor(orderTotal / rupeesPerCoin);
}

/** Server-sent earn rates: rupees spent per coin per app_brand + the app coins may be spent on. */
export interface EarnRates {
  mart: number;
  food: number;
  pharma: number;
  redeemApp: string;
}

/**
 * Resolves the rates for an app_brand: server values first, `@data` defaults otherwise. A missing or
 * non-positive server rate falls back per-vertical so a config gap can never zero out earnings.
 */
export function resolveEarnRates(server: EarnRates | null | undefined): EarnRates {
  const pick = (value: number | undefined, fallback: number) =>
    typeof value === 'number' && value > 0 ? value : fallback;
  return {
    mart: pick(server?.mart, COIN_EARN_RATES.MART),
    food: pick(server?.food, COIN_EARN_RATES.FOOD),
    pharma: pick(server?.pharma, COIN_EARN_RATES.PHARMA),
    redeemApp: server?.redeemApp || COIN_REDEEM_APP,
  };
}

/** Rupees a customer must spend on `app` to earn one coin. */
export function rupeesPerCoinFor(app: AppBrand, rates: EarnRates | null | undefined): number {
  const resolved = resolveEarnRates(rates);
  if (app === 'FOOD') return resolved.food;
  if (app === 'PHARMA') return resolved.pharma;
  return resolved.mart;
}

/** True when coins may be spent on an order from `app` (earn everywhere, spend on one app only). */
export function canRedeemCoins(app: AppBrand | undefined, rates: EarnRates | null | undefined): boolean {
  return Boolean(app) && app === resolveEarnRates(rates).redeemApp;
}

/** Coins needed to redeem a whole-rupee amount. */
export function coinsForRedemption(rupees: number): number {
  return rupees * COIN_REDEEM_RATE;
}

/** Helper to build an expiry timestamp for a freshly granted card. */
export function cardExpiryFrom(grantedAt: Date): Date {
  const expiry = new Date(grantedAt);
  expiry.setDate(expiry.getDate() + DISCOUNT_CARD_VALIDITY_DAYS);
  return expiry;
}

/** Percent off a streak of `days` has already unlocked (0 below the first milestone). */
export function unlockedStreakPercent(
  days: number,
  milestones: { day: number; percent: number }[] = STREAK_MILESTONES,
): number {
  return milestones.reduce((percent, m) => (days >= m.day ? m.percent : percent), 0);
}

/** Percent off the milestone a streak of `days` is still working towards (the last one once all are met). */
export function nextStreakPercent(
  days: number,
  milestones: { day: number; percent: number }[] = STREAK_MILESTONES,
): number {
  const ahead = milestones.find((m) => days < m.day);
  return ahead ? ahead.percent : DISCOUNT_CARD_PERCENT;
}

/**
 * Superadmin-editable milestone percents as served by the gateway (`GET /rewards.milestones`).
 * The client falls back to the frozen `@data` constants only while offline.
 */
export interface RewardMilestones {
  day6Percent: number;
  day7Percent: number;
  targetDays: number;
}

/** Resolved streak milestones (day → percent), server values first, `@data` fallback. */
export function resolveMilestones(
  server: RewardMilestones | null | undefined,
  targetDays = STREAK_TARGET_DAYS,
): { day: number; percent: number }[] {
  if (!server) return STREAK_MILESTONES;
  const target = Math.max(1, Math.round(server.targetDays || targetDays));
  return [
    { day: Math.max(1, target - 1), percent: Math.max(0, Math.round(server.day6Percent)) },
    { day: target, percent: Math.max(0, Math.round(server.day7Percent)) },
  ];
}

/**
 * The streak the customer can still act on today. A missed calendar day kills the run (the server
 * resets it on the next order); until then the stored count would overstate it, so the display
 * reads 0. Same day or the next day keeps the server count.
 */
export function effectiveStreakDays(
  streakCount: number,
  lastOrderDay: string | null,
  today: string = toDateKey(new Date()),
  targetDays: number = STREAK_TARGET_DAYS,
): number {
  if (!lastOrderDay) return Math.max(0, streakCount);
  const gap = daysBetween(lastOrderDay, today);
  if (gap >= 2) return 0;
  return Math.max(0, Math.min(streakCount, targetDays));
}
