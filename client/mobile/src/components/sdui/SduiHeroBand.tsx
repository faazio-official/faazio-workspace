import React, { memo, useCallback } from 'react';
import { View } from 'react-native';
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
  onVenue?: (venue: unknown) => void;
}

interface Props extends SduiHeroHandlers {
  /** Control-plane scope. Every banner surface renders the `home` screen. */
  vertical: 'home' | 'mart' | 'food' | 'pharma';
  districtId?: string | undefined;
  /**
   * A layout the host already fetched (Food reads it for the header tint too). When given,
   * the band does not poll the same scope a second time.
   */
  layout?: SduiScreenLayout | null;
  clockOffset?: number;
  style?: StyleProp<ViewStyle>;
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
  onVenue,
  style,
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
          if (target.kind === 'store') {
            const store = await gateway.getStore(target.id);
            if (store) onStore?.(store);
            return;
          }
          const venue = await gateway.getVenue(target.id);
          if (venue) onVenue?.(venue);
        } catch {
          // best-effort: an unresolvable target is a no-op, never a broken screen
        }
      })();
    },
    [onCoupon, onProduct, onStore, onVenue],
  );

  const hero = layout ? selectHeroWidget(layout.widgets, now) : null;

  if (!hero) return null;
  return (
    <View style={style}>
      <SduiHeroCard widget={hero} now={now} onPress={handlePress} />
    </View>
  );
});

export default SduiHeroBand;
