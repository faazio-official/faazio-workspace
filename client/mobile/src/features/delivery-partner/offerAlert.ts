/**
 * Offer alert sound for the delivery partner app. A new `ASSIGNED` offer on the dashboard plays the
 * bundled beep (same asset as the seller portal alert) so a rider with the phone in a pocket hears
 * the offer, not just the buzz. Best-effort, like the seller player: a missing native module (unit
 * tests) must never break the dashboard, and the caller owns the vibration preference.
 */

let chime: { play: (done?: (success: boolean) => void) => void; release: () => void } | null = null;

/** Play the offer chime once. Never throws. */
export function playOfferChime(): void {
  try {
    if (!chime) {
      const Sound = require('react-native-sound');
      Sound.setCategory('Playback', false);
      chime = new Sound(require('../../assets/orderBeep.wav'), () => undefined);
    }
    chime?.play(() => undefined);
  } catch {
    // Native module unavailable (e.g. unit test) — the offer card is still on screen.
  }
}
