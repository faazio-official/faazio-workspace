import React, { memo } from 'react';
import { View, TouchableOpacity, StyleSheet } from 'react-native';
import { AppImage } from './AppImage';
import { Star, Heart, Zap, Package } from 'lucide-react-native';
import AddToCartControl from './AddToCartControl';
import { hs, vs, ms, SCREEN_W } from '@/utils/responsive';
import { PRODUCT_CARD_WIDTH } from '@/theme/cards';
import { brandTokens, neutral, parentRamp, PRICE_COLOR, semanticTint } from '@/theme/brandTokens';
import { categorical } from '@/theme/categorical';
import { resolveBadgeBg, formatRating } from './format';
import AdLabelBadge from './AdLabelBadge';
import type { Product, AppBrand } from '@data/types';
import type { CardVariant } from '@data/schema';
import AppText from '@/components/AppText';
import { localizedDesc, localizedName } from '@/lib/localizedText';
import { useLanguageStore } from '@/state/languageStore';
import { useStoreClosed } from '@/state/storeHoursStore';

interface ProductCardBaseProps {
  product: Product;
  appBrand: AppBrand;
  variant?: Extract<CardVariant, 'grid2' | 'rail' | 'stack' | 'tile' | 'detail-row' | 'flash'>;
  quantity?: number;
  isFavorite?: boolean;
  isAdded?: boolean;
  onPress?: (product: Product) => void;
  onAdd?: (product: Product) => void;
  onIncrement?: () => void;
  onDecrement?: () => void;
  onFavorite?: () => void;
  width?: number;
  showRating?: boolean;
  showDescription?: boolean;
  showHeart?: boolean;
  showBadge?: boolean;
  showAdLabel?: boolean;
  /** Hide the price row (name-only compact cards). */
  showPrice?: boolean;
  /** Hide the add-to-cart / stepper control. */
  showAddButton?: boolean;
  originalPrice?: number;
  roundedImageBottom?: boolean;
  /** Image aspect ratio for grid2/rail/flash variants. Default 3/4 portrait. */
  imageAspect?: number;
  /** Product name lines before truncating. Default 2. */
  nameLines?: number;
  /** Render the rating pill over the image (bottom-left) instead of in the body. */
  ratingOnImage?: boolean;
  /** Home feed cards: smaller, ink-black price (no brand price colour). */
  compactPrice?: boolean;
  /** Render this instead of the numeric price (e.g. Pharma's "Price on prescription"). */
  priceLabel?: string;
  /** Delivery promise line under the title (e.g. "14 mins"). Omitted when not supplied. */
  etaText?: string;
  /** Secondary one-line label under the title (e.g. the restaurant a dish belongs to). */
  subtitle?: string;
}

const ProductCardBase = memo(function ProductCardBase({
  product, appBrand, variant = 'grid2',
  quantity = 0, isFavorite, onPress, onAdd,
  onIncrement, onDecrement, onFavorite,
  width, showRating = true, showDescription = false,
  showHeart = false, showBadge = true, showAdLabel = false, originalPrice,
  roundedImageBottom = false, imageAspect = 3 / 4, nameLines = 2,
  showPrice = true, showAddButton = true, ratingOnImage = false, compactPrice = false,
  priceLabel, etaText, subtitle,
}: ProductCardBaseProps) {
  const tokens = brandTokens[appBrand];
  const language = useLanguageStore((s) => s.language);
  // Closed shop (0155): grey the item image and render the Add as a black, disabled pill; the
  // windows come from the store reads and from the hours mirrored on each product row
  // (storeHoursStore).
  const closed = useStoreClosed(product.storeId);
  const displayName = localizedName(product, language);
  const displayDesc = localizedDesc(product, language);
  const isRail = variant === 'rail' || variant === 'flash';
  const isGrid2 = variant === 'grid2';
  // Item cards share one body order: unit pill + Add over the image bottom edge, then price, name.
  const usesUnderImageBody = isGrid2 || isRail;
  const unitText =
    product.unit?.trim() ||
    (product.netQty !== undefined && product.netUnit ? `${product.netQty} ${product.netUnit}` : '');
  const hasOriginalPrice = originalPrice !== undefined && originalPrice > product.price;
  const discountPct = hasOriginalPrice
    ? Math.round(((originalPrice - product.price) / originalPrice) * 100)
    : null;

  const cardStyle = {
    width: width || (isRail ? PRODUCT_CARD_WIDTH : ((SCREEN_W - hs(32) - hs(12)) / 2) as any),
    borderRadius: ms(16),
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#ffffff',
    marginBottom: isRail ? 0 : vs(12),
    overflow: 'hidden' as const,
  };

  const imageH = isRail ? vs(100) : vs(120);

  return (
    <TouchableOpacity
      style={cardStyle}
      onPress={() => onPress?.(product)}
      activeOpacity={0.9}
      accessibilityRole="button"
      accessibilityLabel={
        showPrice ? `${displayName}, ${priceLabel ?? `₹${product.price}`}` : displayName
      }
      accessibilityHint={onPress ? 'Opens product details' : undefined}
    >
      <View style={styles.imageWrap}>
        {product.image ? (
          <AppImage
            source={{ uri: product.image }}
            contentFit="cover"
            cachePolicy="memory-disk"
            transition={120}
            style={[
              styles.image,
              closed ? styles.imageClosed : null,
              isGrid2 || isRail ? { aspectRatio: imageAspect } : { height: imageH },
              roundedImageBottom && { borderBottomLeftRadius: ms(16), borderBottomRightRadius: ms(16) },
            ]}
          />
        ) : (
          <View
            style={[
              styles.image,
              styles.imageFallback,
              isGrid2 || isRail ? { aspectRatio: imageAspect } : { height: imageH },
              roundedImageBottom && { borderBottomLeftRadius: ms(16), borderBottomRightRadius: ms(16) },
            ]}
          >
            <Package size={ms(22)} color={neutral.inkSubtle} strokeWidth={1.5} />
          </View>
        )}
        {showBadge && product.badge && (
          <View style={[styles.badge, { backgroundColor: resolveBadgeBg(product.badgeBg) }]}>
            <AppText style={styles.badgeText}>{product.badge}</AppText>
          </View>
        )}
        {closed && (
          <View style={styles.closedBadge}>
            <AppText style={styles.closedBadgeText}>Closed</AppText>
          </View>
        )}
        {showHeart && (
          <TouchableOpacity
            style={styles.heartBtn}
            onPress={onFavorite}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            accessibilityRole="button"
            accessibilityLabel={isFavorite ? `Remove ${displayName} from favourites` : `Add ${displayName} to favourites`}
            accessibilityState={{ selected: Boolean(isFavorite) }}
          >
            <View style={styles.heartCircle}>
              <Heart
                size={ms(15)}
                color={isFavorite ? '#e11d48' : '#64748b'}
                fill={isFavorite ? '#e11d48' : 'transparent'}
                strokeWidth={2}
              />
            </View>
          </TouchableOpacity>
        )}
        {variant === 'flash' && (
          <View style={styles.flashBadge}>
            <Zap size={ms(10)} color="#ffffff" fill="#ffffff" strokeWidth={2} />
            <AppText style={styles.flashText}>FLASH</AppText>
          </View>
        )}
        {showAdLabel && (
          <View
            style={[
              styles.adLabelWrap,
              usesUnderImageBody ? styles.adLabelWrapOverlay : null,
              usesUnderImageBody && showHeart ? styles.adLabelWrapOverlayHeart : null,
            ]}
          >
            <AdLabelBadge />
          </View>
        )}
        {ratingOnImage && showRating && product.rating !== undefined ? (
          <View style={styles.imageRating}>
            <Star size={ms(10)} color={categorical.amber} fill={categorical.amber} />
            <AppText style={styles.imageRatingText}>{formatRating(product.rating)}</AppText>
          </View>
        ) : null}
        {usesUnderImageBody && unitText.length > 0 ? (
          <View style={[styles.imageUnitPill, ratingOnImage ? styles.imageUnitPillLifted : null]}>
            <AppText style={styles.imageUnitText} numberOfLines={1}>{unitText}</AppText>
          </View>
        ) : null}
        {usesUnderImageBody && showAddButton && !closed ? (
          <View style={styles.imageAdd}>
            <AddToCartControl
              quantity={quantity}
              onAdd={() => onAdd?.(product)}
              onIncrement={onIncrement}
              onDecrement={onDecrement}
              accent={parentRamp.base}
              onAccent={parentRamp.onBase}
              variant="solid"
              addedAccent={parentRamp.base}
              compact
              elevated
              hasOptions={Boolean(product.variants?.length || product.hasVariants)}
              label={displayName}
            />
          </View>
        ) : null}
      </View>
      <View style={[styles.body, usesUnderImageBody ? styles.bodyOverlay : null]}>
        {usesUnderImageBody ? (
          <>
            {showPrice && (
              <View style={styles.gridPriceRow}>
                {priceLabel ? (
                  <AppText numberOfLines={1} style={[styles.price, compactPrice ? styles.priceCompact : { color: tokens.priceColor }]}>{priceLabel}</AppText>
                ) : (
                  <>
                    <AppText numberOfLines={1} style={[styles.price, compactPrice ? styles.priceCompact : { color: tokens.priceColor }]}>₹{product.price}</AppText>
                    {hasOriginalPrice && (
                      <AppText numberOfLines={1} style={styles.originalPrice}>₹{originalPrice}</AppText>
                    )}
                    {discountPct !== null && (
                      <View style={styles.discountBadge}>
                        <AppText style={styles.discountBadgeText}>{discountPct}% off</AppText>
                      </View>
                    )}
                  </>
                )}
              </View>
            )}
            <AppText
              style={[styles.name, nameLines === 1 && styles.nameSingleLine]}
              numberOfLines={nameLines}
            >
              {displayName}
            </AppText>
            {subtitle ? (
              <AppText style={styles.subtitle} numberOfLines={1}>{subtitle}</AppText>
            ) : null}
            {etaText ? (
              <View style={styles.etaRow}>
                <Zap size={ms(10)} color={neutral.inkMuted} strokeWidth={2.5} />
                <AppText style={styles.etaText} numberOfLines={1}>{etaText}</AppText>
              </View>
            ) : null}
            {showDescription && displayDesc ? (
              <AppText style={styles.desc} numberOfLines={1}>{displayDesc}</AppText>
            ) : null}
            {!ratingOnImage && product.rating !== undefined && showRating && (
              <View style={styles.gridRatingRow}>
                <Star size={ms(11)} color="#f59e0b" fill="#f59e0b" />
                <AppText style={styles.ratingText}>{formatRating(product.rating)}</AppText>
              </View>
            )}
          </>
        ) : (
          <>
            {!ratingOnImage && product.rating !== undefined && showRating && (
              <View style={styles.ratingRow}>
                <Star size={ms(11)} color="#f59e0b" fill="#f59e0b" />
                <AppText style={styles.ratingText}>{formatRating(product.rating)}</AppText>
              </View>
            )}
            <AppText
              style={[styles.name, nameLines === 1 && styles.nameSingleLine]}
              numberOfLines={nameLines}
            >
              {displayName}
            </AppText>
            {subtitle ? (
              <AppText style={styles.subtitle} numberOfLines={1}>{subtitle}</AppText>
            ) : null}
            {showDescription && displayDesc ? (
              <AppText style={styles.desc} numberOfLines={1}>{displayDesc}</AppText>
            ) : null}
            {(showPrice || showAddButton) && (
              <View style={styles.priceRow}>
                {showPrice && (
                  <>
                    {priceLabel ? (
                      <AppText numberOfLines={1} style={[styles.price, compactPrice ? styles.priceCompact : { color: tokens.priceColor }]}>{priceLabel}</AppText>
                    ) : (
                      <>
                        <AppText numberOfLines={1} style={[styles.price, compactPrice ? styles.priceCompact : { color: tokens.priceColor }]}>₹{product.price}</AppText>
                        {originalPrice !== undefined && originalPrice > product.price && (
                          <AppText numberOfLines={1} style={styles.originalPrice}>₹{originalPrice}</AppText>
                        )}
                      </>
                    )}
                  </>
                )}
                {showAddButton && <View style={{ flex: 1 }} />}
                {showAddButton && (
                  <AddToCartControl
                    quantity={quantity}
                    onAdd={() => onAdd?.(product)}
                    onIncrement={onIncrement}
                    onDecrement={onDecrement}
                    accent={parentRamp.base}
                    onAccent={parentRamp.onBase}
                    variant="solid"
                    addedAccent={parentRamp.base}
                    compact
                    closed={closed}
                    hasOptions={Boolean(product.variants?.length || product.hasVariants)}
                    label={displayName}
                  />
                )}
              </View>
            )}
          </>
        )}
      </View>
    </TouchableOpacity>
  );
});

export default ProductCardBase;

const styles = StyleSheet.create({
  imageWrap: { position: 'relative' },
  image: { width: '100%', backgroundColor: '#e2e8f0' },
  /** Closed shop (0155): true greyscale (RN `filter`, New Architecture) plus a dim fallback. */
  imageClosed: { filter: [{ grayscale: 1 }], opacity: 0.6 },
  closedBadge: {
    position: 'absolute',
    top: vs(6),
    right: hs(6),
    backgroundColor: 'rgba(0,0,0,0.72)',
    borderRadius: ms(6),
    paddingHorizontal: hs(6),
    paddingVertical: vs(2),
  },
  closedBadgeText: { fontSize: ms(10), fontWeight: '700', color: '#ffffff' },
  imageFallback: { alignItems: 'center', justifyContent: 'center' },
  badge: { position: 'absolute', top: vs(6), left: hs(6), paddingHorizontal: hs(6), paddingVertical: vs(2), borderRadius: ms(4) },
  badgeText: { fontSize: ms(11), fontWeight: '600', color: '#ffffff' },
  flashBadge: { position: 'absolute', top: vs(6), right: hs(6), backgroundColor: '#ef4444', paddingHorizontal: hs(6), paddingVertical: vs(2), borderRadius: ms(4), flexDirection: 'row', alignItems: 'center', gap: 2 },
  flashText: { fontSize: ms(11), fontWeight: '600', color: '#ffffff' },
  adLabelWrap: { position: 'absolute', bottom: vs(4), right: hs(4) },
  adLabelWrapOverlay: { bottom: undefined, top: vs(6) },
  adLabelWrapOverlayHeart: { right: hs(34) },
  /** Unit/pack pill sitting on the image's bottom-left corner. */
  imageUnitPill: {
    position: 'absolute',
    left: hs(6),
    bottom: vs(6),
    maxWidth: '62%',
    backgroundColor: 'rgba(255,255,255,0.92)',
    borderRadius: ms(6),
    paddingHorizontal: hs(6),
    paddingVertical: vs(2),
  },
  imageUnitPillLifted: { bottom: vs(26) },
  imageUnitText: { fontSize: ms(10), fontWeight: '600', color: neutral.inkMuted },
  /**
   * Add/stepper straddling the image's bottom-right edge. Positioning only: the control paints the
   * blue fill edge to edge, so any backing plate here would show as a pale rim around the pill.
   */
  imageAdd: {
    position: 'absolute',
    right: hs(6),
    bottom: -ms(6),
  },
  imageRating: {
    position: 'absolute',
    bottom: vs(6),
    left: hs(6),
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(3),
    backgroundColor: 'rgba(255,255,255,0.92)',
    borderRadius: ms(6),
    paddingHorizontal: hs(6),
    paddingVertical: vs(2),
  },
  imageRatingText: { fontSize: ms(11), fontWeight: '600', color: neutral.ink },
  heartBtn: { position: 'absolute', top: vs(2), right: hs(2), width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  heartCircle: { width: ms(28), height: ms(28), borderRadius: ms(14), backgroundColor: '#ffffff', alignItems: 'center', justifyContent: 'center' },
  body: { paddingHorizontal: hs(8), paddingTop: hs(4), paddingBottom: hs(8) },
  /** Image-overlay cards start their body below the Add control's lower edge. */
  bodyOverlay: { paddingTop: ms(12) },
  gridPriceRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'nowrap', marginBottom: vs(2) },
  discountBadge: {
    marginLeft: hs(4),
    backgroundColor: semanticTint.success,
    borderRadius: ms(4),
    paddingHorizontal: hs(4),
    paddingVertical: vs(1),
  },
  discountBadgeText: { fontSize: ms(9.5), fontWeight: '700', color: PRICE_COLOR },
  etaRow: { flexDirection: 'row', alignItems: 'center', gap: hs(3), marginTop: vs(3) },
  etaText: { fontSize: ms(10), fontWeight: '500', color: neutral.inkMuted },
  gridRatingRow: { flexDirection: 'row', alignItems: 'center', marginTop: vs(2) },
  ratingRow: { flexDirection: 'row', alignItems: 'center', marginBottom: vs(2) },
  ratingText: { fontSize: ms(11), fontWeight: '500', color: '#64748b', marginLeft: hs(3) },
  name: { fontSize: ms(12), fontWeight: '700', color: neutral.ink, lineHeight: ms(16), minHeight: ms(32) },
  nameSingleLine: { minHeight: 0 },
  desc: { fontSize: ms(11), fontWeight: '400', color: '#94a3b8', marginTop: vs(2) },
  subtitle: { fontSize: ms(11), fontWeight: '400', color: neutral.inkMuted, marginTop: vs(1) },
  priceRow: { flexDirection: 'row', alignItems: 'center', marginTop: vs(4) },
  price: { fontSize: ms(13), fontWeight: '600', flexShrink: 1 },
  priceCompact: { fontSize: ms(12), fontWeight: '600', color: PRICE_COLOR },
  originalPrice: { fontSize: ms(11), fontWeight: '400', color: '#94a3b8', textDecorationLine: 'line-through', marginLeft: hs(4), flexShrink: 1 },
});
