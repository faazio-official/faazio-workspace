import React, { memo, useCallback } from 'react';
import { StyleSheet, View } from 'react-native';
import type { StyleProp, ViewStyle } from 'react-native';
import { gateway } from '@/services/api/GatewayClient';
import type { StoreProfile } from '@data/types';
import type { SduiScreenLayout, SduiWidget } from '@/services/api/sduiLayout';
import { useSduiScreenLayout } from './useSduiScreenLayout';
import { resolveHeroTarget, selectHeroWidget } from './heroResolver';
import SduiHeroCard from './SduiHeroCard';

export interface SduiHeroHandlers {
  /** A coupon hero hands its code to the cart, the only surface that settles one. */
  onCoupon?: (code: string) => void;
  onProduct?: (product: unknown) => void;
  onStore?: (store: StoreProfile) => void;
}

interface Props extends SduiHeroHandlers {
  /** Control-plane scope. Every banner surface renders the `home` screen. */
  vertical: 'home' | 'mart' | 'food' | 'pharma';
  districtId?: string | undefined;
  /**
   * A layout the host already fetched (Food reads it for the header tint too). When given,
   * the band does not poll the same scope a second time.
   */
  layout?: SduiScreenLayout | null | undefined;
  clockOffset?: number | undefined;
  style?: StyleProp<ViewStyle>;
  /**
   * Remove the poster's built-in top gap so it sits flush against whatever is above it (the Home
   * header). Default keeps the `vs(8)` breathing room.
   */
  flushTop?: boolean;
  /**
   * Optional surface painted behind the hero card (e.g. the Home blue→white fade). It renders only
   * when a hero is actually present, so an empty slot never shows a coloured band.
   */
  backdrop?: React.ReactNode;
}

/**
 * The single hero slot for every banner surface. Only a published `HERO_PROMO_BANNER` renders it;
 * with no live promo the band is absent rather than an empty box or an editorial stand-in. All four
 * hosts mount this, so a banner cannot exist on one surface and be unreachable on another.
 */
const SduiHeroBand = memo(function SduiHeroBand({
  vertical,
  districtId,
  layout: hostLayout,
  clockOffset: hostOffset,
  onCoupon,
  onProduct,
  onStore,
  style,
  flushTop,
  backdrop,
}: Props) {
  const owns = hostLayout === undefined;
  const own = useSduiScreenLayout(owns ? vertical : null, 'home', districtId);
  const layout = owns ? own.layout : hostLayout;
  const clockOffset = hostOffset ?? own.clockOffset;
  const now = Date.now() + clockOffset;

  const handlePress = useCallback(
    (widget: SduiWidget) => {
      const target = resolveHeroTarget(widget);
      if (!target) return;
      if (target.kind === 'coupon') {
        onCoupon?.(target.code);
        return;
      }
      void (async () => {
        try {
          if (target.kind === 'product') {
            const res = await gateway.getProduct(target.id);
            if (res?.product) onProduct?.(res.product);
            return;
          }
          if (target.kind === 'store' || target.kind === 'venue') {
            // A `venue` route is a Food restaurant, and every Food restaurant is a FOOD store
            // (0206): both kinds resolve through the store read and hand over the store row.
            const store = await gateway.getStore(target.id);
            if (store) onStore?.(store);
            return;
          }
        } catch {
          // best-effort: an unresolvable target is a no-op, never a broken screen
        }
      })();
    },
    [onCoupon, onProduct, onStore],
  );

  const hero = layout ? selectHeroWidget(layout.widgets, now) : null;

  if (!hero) return null;
  return (
    <View style={style}>
      {backdrop ? (
        <View style={StyleSheet.absoluteFill} pointerEvents="none">
          {backdrop}
        </View>
      ) : null}
      <SduiHeroCard widget={hero} now={now} onPress={handlePress} flushTop={flushTop} />
    </View>
  );
});

export default SduiHeroBand;
