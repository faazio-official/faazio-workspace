import React, { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { View, StyleSheet } from 'react-native';
import { FlashList } from '@shopify/flash-list';
import { hs, ms } from '@/utils/responsive';
import { GUTTER, SPACE } from '@/theme/spacing';
import { gateway, type ActiveDiscount, type SponsoredProduct } from '@/services/api/GatewayClient';
import { setLastClickedSlotId } from '@/services/adsAttribution';
import {
  alreadyViewed,
  claimDone,
  deviceId as getDeviceId,
  istDay,
  markClaimDone,
  markViewed,
} from '@/services/adsLedger';
import { applyActiveDiscounts, useActiveDiscounts } from '@/services/pricing';
import { neutral } from '@/theme/brandTokens';
import { useGridItemWidth, useRailCardWidth } from '@/theme/cards';
import AppText from '@/components/AppText';

/** Per-card wiring handed to the caller's `renderCard` so the paid shelf stays card-agnostic. */
export interface SponsoredCardHandlers {
  quantity: number;
  isAdded: boolean;
  /** Rail card width (~3.15 cards visible); peers the next card in from the right edge. */
  cardWidth: number;
  onPress: () => void;
  onAdd: () => void;
  onIncrement?: () => void;
  onDecrement?: () => void;
}

interface SponsoredRailProps {
  /** Ad placement served by the ad-server (`GET /ads/live?slot=…`). */
  placement: string;
  /** Header label. Defaults to "Sponsored picks". */
  title?: string;
  /** Render the caller's own product card (each sub-app uses its canonical card). */
  renderCard: (product: SponsoredProduct, handlers: SponsoredCardHandlers) => ReactNode;
  onProductClick?: (product: any) => void;
  addToCart?: (id: string, name: string, price: number, emoji: string) => void;
  /** Fired after a paid card is added — lets the host open the product's store page. */
  onAdded?: (product: SponsoredProduct) => void;
  /** Live cart quantity for a paid card (host-owned; absent on read-only Home shelves). */
  quantityOf?: (id: string) => number;
  onIncrement?: (id: string) => void;
  onDecrement?: (id: string) => void;
  /**
   * Optional shopper-discount map owned by the host. When provided, the rail shares the screen's
   * single `useActiveDiscounts` batch (one `GET /promo/active-discounts`) instead of firing its own,
   * so the shopper sees the same price with no post-paint flicker.
   */
  discounts?: Record<string, ActiveDiscount>;
  /** Render as a horizontal rail (default) or a wrapped 4-up grid. */
  layout?: 'rail' | 'grid';
}

/**
 * Paid, separately-labelled shelf fed by the ad-server (`GET /ads/live` → catalog join). Lives in
 * `components/shared` so Home and the Mart surfaces share one closed-loop pipeline (impression/click
 * events + last-click attribution) without cross-sub-app imports. Fill-rate contract
 * (Flipkart/Amazon): no LIVE ads, offline, or error → render `null` so the feed collapses
 * seamlessly — never an empty shelf. Every card carries the shared AD disclosure. Editing and paid
 * never share a ranked shelf.
 */
function SponsoredRail({
  placement,
  title = 'Sponsored picks',
  renderCard,
  onProductClick,
  addToCart,
  onAdded,
  quantityOf,
  onIncrement,
  onDecrement,
  discounts,
  layout = 'rail',
}: SponsoredRailProps) {
  const [products, setProducts] = useState<SponsoredProduct[]>([]);
  const [addedId, setAddedId] = useState<string | null>(null);
  // The shopper pays the same price everywhere: overlay any live festival discount on the paid shelf.
  // When the host already owns the batch (`discounts` prop) the rail skips its own fetch (empty id
  // set = no request); otherwise it self-serves — the standalone Home/Deals-landing usage.
  const ownDiscounts = useActiveDiscounts(discounts ? [] : products.map((p) => p.id));
  const priceMap = discounts ?? ownDiscounts;
  const priced = useMemo(() => applyActiveDiscounts(products, priceMap), [products, priceMap]);
  // One card width per layout so the paid shelf keeps the same rhythm as the feed around it.
  const railWidth = useRailCardWidth();
  const gridWidth = useGridItemWidth();
  const cardWidth = layout === 'grid' ? gridWidth : railWidth;

  useEffect(() => {
    let active = true;
    gateway
      .getSponsoredProducts(placement)
      .then((rows) => {
        if (active) setProducts(rows);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [placement]);

  // The anonymous device id powers guest measurement and the same-day sign-in merge.
  const deviceRef = useRef<string | null>(null);
  useEffect(() => {
    let active = true;
    void (async () => {
      const device = await getDeviceId();
      if (!active) return;
      deviceRef.current = device;
      // Claim this device's IST-day view/click keys onto the account once the shopper is signed in,
      // so a guest→login switch never records a duplicate view or double-bills a click.
      if (typeof gateway.authStatus === 'function') {
        const status = await gateway.authStatus();
        if (!active || (status !== 'enterprise' && status !== 'dev-bypass')) return;
        const day = istDay();
        if (await claimDone(device, day)) return;
        const claimed = await gateway.claimAdEvents?.(device);
        if (claimed) await markClaimDone(device, day);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  // Closed-loop ads: report one impression per rendered slot per IST day, guarded locally so a
  // re-render never re-POSTs (the server additionally de-dupes per user/device + slot + day). A slot
  // is only marked as reported once the ad-server confirms it, so a failed send can retry on remount.
  const reported = useRef<Set<string>>(new Set());
  useEffect(() => {
    let active = true;
    void (async () => {
      const device = await getDeviceId();
      const day = istDay();
      for (const p of products) {
        if (!active) return;
        if (!p.slotId || reported.current.has(p.slotId)) continue;
        if (await alreadyViewed(p.slotId, day)) {
          reported.current.add(p.slotId);
          continue;
        }
        const sent = await gateway.recordAdEvent(p.slotId, 'impression', device);
        if (!active) return;
        if (sent) {
          reported.current.add(p.slotId);
          await markViewed(p.slotId, day);
        }
      }
    })();
    return () => {
      active = false;
    };
  }, [products]);

  const addTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (addTimer.current) clearTimeout(addTimer.current);
    },
    [],
  );

  const handleAdd = useCallback(
    (product: SponsoredProduct) => {
      addToCart?.(product.id, product.name, product.price, product.emoji);
      setAddedId(product.id);
      if (addTimer.current) clearTimeout(addTimer.current);
      addTimer.current = setTimeout(
        () => setAddedId((cur) => (cur === product.id ? null : cur)),
        1500,
      );
      onAdded?.(product);
    },
    [addToCart, onAdded],
  );

  // A tap records the (billable, deduped) click and remembers the slot so checkout can attribute
  // the conversion. The device id lets a signed-out tap still be measured and billed exactly once.
  const handlePress = useCallback(
    (product: SponsoredProduct) => {
      void (async () => {
        const device = deviceRef.current ?? (await getDeviceId());
        await gateway.recordAdEvent(product.slotId, 'click', device);
      })();
      setLastClickedSlotId(product.slotId);
      onProductClick?.(product);
    },
    [onProductClick],
  );

  const renderItem = useCallback(
    ({ item }: { item: SponsoredProduct }) => {
      const quantity = quantityOf?.(item.id) ?? 0;
      return (
        <>
          {renderCard(item, {
            quantity,
            isAdded: quantity > 0 || addedId === item.id,
            cardWidth,
            onPress: () => handlePress(item),
            onAdd: () => handleAdd(item),
            onIncrement: onIncrement ? () => onIncrement(item.id) : undefined,
            onDecrement: onDecrement ? () => onDecrement(item.id) : undefined,
          })}
        </>
      );
    },
    [addedId, cardWidth, handleAdd, handlePress, onDecrement, onIncrement, quantityOf, renderCard],
  );

  if (priced.length === 0) return null;

  return (
    <>
      <View style={styles.header}>
        <AppText style={styles.title}>{title}</AppText>
      </View>

      {layout === 'grid' ? (
        <View style={styles.grid}>
          {priced.map((item) => (
            <View key={item.id}>{renderItem({ item } as { item: SponsoredProduct })}</View>
          ))}
        </View>
      ) : (
        <FlashList
          data={priced}
          keyExtractor={(item) => item.id}
          renderItem={renderItem}
          extraData={quantityOf}
          horizontal
          showsHorizontalScrollIndicator={false}
          bounces={false}
          contentContainerStyle={styles.scroll}
        />
      )}

    </>
  );
}

export default memo(SponsoredRail);

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: GUTTER,
    marginTop: SPACE.BLOCK,
    marginBottom: SPACE.BLOCK,
  },
  title: {
    fontSize: ms(17),
    fontWeight: '800',
    color: neutral.ink,
    letterSpacing: 0.3,
  },
  scroll: {
    paddingLeft: GUTTER,
    paddingRight: hs(4),
    paddingBottom: SPACE.BLOCK,
  },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    paddingHorizontal: GUTTER,
    columnGap: hs(8),
    rowGap: SPACE.BLOCK,
  },
});