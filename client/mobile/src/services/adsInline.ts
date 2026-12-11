/**
 * Inline sponsored-ad measurement (0208). The server injects a bought item into an organic rail and
 * flags it, so there is no ad shelf to read: the card itself carries the slot it was bought through
 * (`slotId`) and the HMAC impression token the gateway signed when it served it (`impressionToken`).
 *
 * An impression is reported only when the card actually scrolls into view (deduped locally once per slot
 * per IST day; the server dedupes too). A click is reported on the tap or the quick-add and carries the
 * token — the only way the server will bill the seller's sales payout, so a card without one is never
 * billed. Nothing here invents an ad row: an organic card is a no-op.
 */
import { gateway } from '@/services/api/GatewayClient';
import { setLastClickedSlotId } from '@/services/adsAttribution';
import {
  alreadyViewed,
  deviceId as getDeviceId,
  istDay,
  markViewed,
} from '@/services/adsLedger';

/** The fields a sponsored card needs to be measurable (absent on every organic row). */
export interface MeasurableAd {
  slotId?: string;
  impressionToken?: string;
}

/** Report one viewability-gated impression; a no-op for an organic row, a repeat, or a failed send. */
export async function reportInlineAdImpression(product: MeasurableAd): Promise<void> {
  const slotId = product.slotId;
  if (!slotId) return;
  const day = istDay();
  if (await alreadyViewed(slotId, day)) return;
  const device = await getDeviceId();
  // Marked as viewed only once the ad server confirmed the write, so a failed send can retry.
  if (await gateway.recordAdEvent(slotId, 'impression', device)) {
    await markViewed(slotId, day);
  }
}

/** Report a click with the token the card was served with, and remember the slot for attribution. */
export function reportInlineAdClick(product: MeasurableAd): void {
  const slotId = product.slotId;
  if (!slotId) return;
  void (async () => {
    const device = await getDeviceId();
    await gateway.recordAdEvent(slotId, 'click', device, product.impressionToken);
  })();
  // Last-click attribution: checkout reads it once so the credited order lands on this campaign.
  setLastClickedSlotId(slotId);
}
