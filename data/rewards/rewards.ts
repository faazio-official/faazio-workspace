/**
 * @static Rewards program rules — enterprise-controlled tunable constants.
 * These drive the local FaazioCoins + streak logic in `client/mobile` until the
 * Go Chi backend (server/) issues server-side balances. See data/DATA_CONTROL.md.
 */

/** Rupees spent on a paid order to earn a single FaazioCoin (legacy default when no app is known). */
export const COIN_EARN_RATE = 1000;
/**
 * Rupees spent per FaazioCoin earned, per app_brand. @static defaults only: the gateway's
 * superadmin-editable rate rows are authoritative and arrive in GET /rewards.
 */
export const COIN_EARN_RATES = {
  MART: 100,
  FOOD: 50,
  PHARMA: 50,
} as const;
/** The one app_brand on which coins may be spent (the gateway rejects every other checkout). */
export const COIN_REDEEM_APP = 'FOOD';
/** Coins required per ₹1 of redemption value (redemption is in whole rupees). */
export const COIN_REDEEM_RATE = 100;
/** Consecutive order-days required to grant the 10% discount card. */
export const STREAK_TARGET_DAYS = 7;
/** Percent discount granted by the completed-streak Faazio discount card. */
export const DISCOUNT_CARD_PERCENT = 10;
/**
 * Streak milestones, ascending by day: a run of `day` consecutive order-days grants `percent` off.
 * The last milestone is the completed-streak card (`DISCOUNT_CARD_PERCENT`).
 */
export const STREAK_MILESTONES: { day: number; percent: number }[] = [
  { day: 6, percent: 5 },
  { day: STREAK_TARGET_DAYS, percent: DISCOUNT_CARD_PERCENT },
];
/** How long a granted discount card stays valid (days from grant). */
export const DISCOUNT_CARD_VALIDITY_DAYS = 5;
/** Smallest redemption unit in coins (keeps redemptions to whole rupees). */
export const COIN_REDEEM_MIN = COIN_REDEEM_RATE;

/** A granted streak-reward discount card. */
export interface FaazioDiscountCard {
  id: string;
  percent: number;
  /** ISO timestamp when the card was granted. */
  grantedAt: string;
  /** ISO timestamp after which the card is no longer valid. */
  expiresAt: string;
}
