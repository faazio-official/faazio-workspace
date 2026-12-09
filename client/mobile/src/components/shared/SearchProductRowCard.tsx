import React, { memo } from 'react';
import { View, Image, TouchableOpacity, StyleSheet } from 'react-native';
import { Heart, Store } from 'lucide-react-native';
import { hs, vs, ms } from '@/utils/responsive';
import AppText from '@/components/AppText';
import AddToCartControl from './AddToCartControl';
import { ADD_CONTROL } from '@/theme/tokens';
import type { Product, AppBrand } from '@data/types';
import { localizedDesc, localizedName } from '@/lib/localizedText';
import { useLanguageStore } from '@/state/languageStore';
import { useStoreClosed } from '@/state/storeHoursStore';
import { PRICE_COLOR } from '@/theme/brandTokens';
import { availabilityLabel, isOutsideWindow } from '@/lib/availability';

const TEXT_DARK = '#111827';
const TEXT_MUTED = '#6B7280';

interface SearchProductRowCardProps {
  /** Show price row; default true */
  showPrice?: boolean;
  product: Product;
  appBrand: AppBrand;
  showFavorite?: boolean;
  isFavorite?: boolean;
  quantity?: number;
  onPress?: () => void;
  onAdd?: () => void;
  onIncrement?: () => void;
  onDecrement?: () => void;
  onFavorite?: () => void;
  /** Show a slim one-line vendor header above the row. Default true. */
  showStoreHeader?: boolean;
  /** Product title lines before truncating. Default 1. */
  nameLines?: number;
}

/**
 * Resolve a human-readable seller name for a product. Server-owned only: the product's own `shop`
 * field when the catalog carries it, else the category label. No bundled store directory or default
 * outlet is consulted.
 */
function resolveStoreName(product: Product): string {
  if (product.shop) return product.shop;
  return product.category;
}

/**
 * Dense, one-per-row search result card. No outer horizontal padding/margin
 * (cards sit flush edge-to-edge); 3:4 portrait image on the left; title +
 * description; and a price line (offered price + strike-through list price +
 * discount) on its own row. A slim one-line vendor header (small bold name with
 * a tiny Store icon, hairline bottom divider) sits above the row when
 * `showStoreHeader` is on; the inline store name is otherwise removed from the
 * body. The favourite heart sits at the right end of the card, not over the
 * image. The action is the shared "Add" pill → `− qty +` stepper; without an
 * `onAdd` handler the card stays a view-only tap target.
 */
const SearchProductRowCard = memo(function SearchProductRowCard({
  product,
  appBrand,
  showFavorite = false,
  isFavorite = false,
  quantity = 0,
  onPress,
  onAdd,
  onIncrement,
  onDecrement,
  onFavorite,
  showStoreHeader = true,
  showPrice = true,
  nameLines = 1,
}: SearchProductRowCardProps) {
  const language = useLanguageStore((s) => s.language);
  const displayName = localizedName(product, language);
  const displayDesc = localizedDesc(product, language);
  const originalPrice = product.originalPrice;
  const storeName = resolveStoreName(product);
  // Active hours (0155): a result from a closed shop greys its photo; its Add reads black + disabled.
  const closed = useStoreClosed(product.storeId);
  // Item window (0195): the server decided this on the read; the row never evaluates a slot itself.
  const outsideWindow = isOutsideWindow(product);


  return (
    <TouchableOpacity
      style={styles.card}
      onPress={onPress}
      activeOpacity={0.9}
      accessibilityRole="button"
      accessibilityLabel={`${displayName}, ${storeName}, ₹${product.price}`}
    >
      {showStoreHeader && (
        <View style={styles.headerRow}>
          <Store size={ms(11)} color={TEXT_MUTED} strokeWidth={2} />
          <AppText style={styles.headerText} numberOfLines={1} ellipsizeMode="tail">
            {storeName}
          </AppText>
        </View>
      )}

      <View style={styles.row}>
        <View style={styles.imageWrap}>
          <Image
            source={{ uri: product.image || undefined }}
            style={[styles.image, closed ? styles.imageClosed : null]}
            resizeMode="cover"
          />
        </View>

        <View style={styles.details}>
          <AppText style={styles.name} numberOfLines={nameLines} ellipsizeMode="tail">
            {displayName}
          </AppText>

          <AppText style={styles.desc} numberOfLines={1} ellipsizeMode="tail">
            {displayDesc}
          </AppText>

          {outsideWindow && (
            <AppText style={styles.windowPill} numberOfLines={1}>
              {availabilityLabel(product.nextAvailableAt)}
            </AppText>
          )}

          <View style={styles.priceRow}>
            {showPrice && (
              <View style={styles.priceStack}>
                {originalPrice !== undefined && originalPrice > product.price && (
                  <AppText style={styles.originalPrice}>₹{originalPrice.toLocaleString('en-IN')}</AppText>
                )}
                <AppText style={styles.price}>
                  ₹{product.price.toLocaleString('en-IN')}
                </AppText>
              </View>
            )}
            <View style={{ flex: 1 }} />
            {onAdd ? (
              <AddToCartControl
                quantity={quantity}
                onAdd={() => onAdd?.()}
                onIncrement={onIncrement}
                onDecrement={onDecrement}
                accent={ADD_CONTROL.border}
                onAccent={ADD_CONTROL.text}
                variant="solid"
                compact
                closed={closed}
                unavailable={outsideWindow}
                unavailableAt={product.nextAvailableAt}
                hasOptions={Boolean(product.hasVariants)}
                label={displayName}
              />
            ) : null}
          </View>
        </View>
      </View>

      {showFavorite && (
        <TouchableOpacity
          style={styles.heartBtn}
          onPress={onFavorite}
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          accessibilityRole="button"
          accessibilityLabel={`Toggle favourite for ${displayName}`}
          accessibilityState={{ selected: isFavorite }}
        >
          <Heart
            size={ms(15)}
            color={isFavorite ? '#ef4444' : '#9CA3AF'}
            fill={isFavorite ? '#ef4444' : 'none'}
            strokeWidth={2}
          />
        </TouchableOpacity>
      )}
    </TouchableOpacity>
  );
});

export default SearchProductRowCard;

const styles = StyleSheet.create({
  card: {
    backgroundColor: '#FFFFFF',
    marginBottom: vs(12),
    paddingRight: hs(8),
    paddingVertical: vs(4),
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(5),
    paddingLeft: hs(12),
    paddingRight: hs(32),
    paddingBottom: vs(6),
    marginBottom: vs(4),
    borderBottomWidth: 1,
    borderBottomColor: '#F0F0F0',
  },
  headerText: {
    flex: 1,
    fontSize: ms(12),
    fontWeight: '700',
    color: TEXT_MUTED,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: hs(12),
  },
  imageWrap: {
    width: ms(90),
    height: ms(90),
    aspectRatio: 1,
    backgroundColor: '#FFFFFF',
  },
  image: {
    width: '100%',
    height: '100%',
  },
  imageClosed: { filter: [{ grayscale: 1 }], opacity: 0.6 },
  heartBtn: {
    position: 'absolute',
    top: vs(8),
    right: hs(8),
    zIndex: 2,
  },
  details: {
    flex: 1,
    paddingLeft: hs(10),
    paddingRight: hs(20),
    gap: vs(3),
  },
  name: {
    fontSize: ms(14),
    fontWeight: '600',
    color: TEXT_DARK,
    lineHeight: ms(19),
  },
  desc: {
    fontSize: ms(11.5),
    fontWeight: '400',
    color: TEXT_MUTED,
  },
  windowPill: {
    alignSelf: 'flex-start',
    marginTop: vs(3),
    paddingHorizontal: hs(6),
    paddingVertical: vs(1),
    borderRadius: ms(5),
    backgroundColor: 'rgba(17,24,39,0.08)',
    fontSize: ms(10),
    fontWeight: '700',
    color: '#374151',
  },
  priceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(6),
  },
  priceStack: {
    flexShrink: 1,
    alignItems: 'flex-start',
  },
  price: {
    fontSize: ms(13),
    fontWeight: '700',
    color: PRICE_COLOR,
  },
  originalPrice: {
    fontSize: ms(10.5),
    fontWeight: '400',
    color: TEXT_MUTED,
    textDecorationLine: 'line-through',
  },
});
