import React, { memo } from 'react';
import { StyleSheet, TouchableOpacity, View } from 'react-native';
import { ChevronRight, Clock, MapPin, Star } from 'lucide-react-native';
import AppText from '@/components/AppText';
import { localizedName } from '@/lib/localizedText';
import { useLanguageStore } from '@/state/languageStore';
import { hs, ms, vs } from '@/utils/responsive';
import type { StoreProfile } from '@data/types';
import { PHARMA_TEAL } from '@/theme/pharmaTokens';
import PharmaImage from './PharmaImage';
import { isStoreOpenNow, storeHoursLabel } from '@/utils/storeHours';
import { formatRating } from '@/components/shared/format';

interface LocalMedicalCardProps {
  store: StoreProfile;
  onPress?: (store: StoreProfile) => void;
  /** When given the card renders as a three-column grid tile instead of a full-width row. */
  width?: number;
}

const LocalMedicalCard = memo(function LocalMedicalCard({
  store,
  onPress,
  width,
}: LocalMedicalCardProps) {
  const language = useLanguageStore((s) => s.language);
  const storeName = localizedName(store, language);
  const closed = !isStoreOpenNow(store);
  const hoursLabel = storeHoursLabel(store);
  const compact = width !== undefined;

  return (
    <TouchableOpacity
      style={compact ? [styles.card, styles.cardCompact, { width }] : styles.card}
      onPress={() => onPress?.(store)}
      activeOpacity={0.94}
      accessibilityRole="button"
      accessibilityLabel={`${storeName}, ${store.distance}${closed ? ', closed' : ''}`}
    >
      <View style={compact ? [styles.imageWrap, styles.imageWrapCompact] : styles.imageWrap}>
        <PharmaImage
          uri={store.coverImage}
          style={closed ? [styles.image, styles.imageClosed] : styles.image}
          contentFit="cover"
        />
        <View style={styles.distanceBadge}>
          <MapPin size={ms(8)} color="#FFFFFF" strokeWidth={2.4} />
          <AppText style={styles.distanceText}>{store.distance}</AppText>
        </View>
        {closed ? (
          <View style={styles.closedBadge}>
            <AppText style={styles.closedBadgeText}>Closed</AppText>
          </View>
        ) : null}
      </View>

      <View style={compact ? [styles.body, styles.bodyCompact] : styles.body}>
        <AppText
          style={[styles.name, compact ? styles.nameCompact : null, closed ? styles.textClosed : null]}
          numberOfLines={compact ? 2 : 1}
        >
          {storeName}
        </AppText>
        <View style={styles.metaRow}>
          <View style={styles.ratingBadge}>
            <Star size={ms(9)} color="#FFFFFF" fill="#FFFFFF" strokeWidth={1.5} />
            <AppText style={styles.ratingText}>{formatRating(store.rating)}</AppText>
          </View>
          <View style={styles.timeRow}>
            <Clock size={ms(9)} color="#64748B" strokeWidth={1.8} />
            <AppText style={styles.timeText} numberOfLines={1}>
              {store.deliveryTime}
            </AppText>
          </View>
        </View>
        {store.offerTag ? (
          <AppText style={styles.offerText} numberOfLines={1}>
            {store.offerTag}
          </AppText>
        ) : null}
        <View style={styles.ctaRow}>
          {closed ? (
            <AppText style={styles.closedNote} numberOfLines={compact ? 2 : 1}>
              {hoursLabel ? `Closed · ${hoursLabel}` : 'Closed now'}
            </AppText>
          ) : (
            <>
              <AppText style={styles.ctaText}>Visit Store</AppText>
              <ChevronRight size={ms(13)} color={PHARMA_TEAL} strokeWidth={2.6} />
            </>
          )}
        </View>
      </View>
    </TouchableOpacity>
  );
});

export default LocalMedicalCard;

const styles = StyleSheet.create({
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: hs(10),
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E6F2F1',
    borderRadius: ms(12),
  },
  cardCompact: {
    flexDirection: 'column',
    alignItems: 'stretch',
    marginHorizontal: 0,
    padding: 0,
    overflow: 'hidden',
  },
  imageWrap: {
    width: 96,
    height: 96,
    borderRadius: ms(10),
    backgroundColor: '#F1FAF9',
    overflow: 'hidden',
    position: 'relative',
  },
  imageWrapCompact: {
    width: '100%',
    height: undefined,
    aspectRatio: 1.15,
    borderRadius: 0,
  },
  image: { width: '100%', height: '100%' },
  /** Closed outlet: true greyscale (RN `filter`, New Architecture) plus a dim for older devices. */
  imageClosed: {
    filter: [{ grayscale: 1 }],
    opacity: 0.6,
  },
  closedBadge: {
    position: 'absolute',
    top: vs(6),
    right: hs(6),
    backgroundColor: 'rgba(0,0,0,0.72)',
    borderRadius: ms(6),
    paddingHorizontal: hs(6),
    paddingVertical: vs(2),
  },
  closedBadgeText: { fontSize: ms(9), fontWeight: '700', color: '#FFFFFF', letterSpacing: 0.3 },
  closedNote: { fontSize: ms(9), fontWeight: '600', color: '#8A8A8A', lineHeight: ms(12) },
  textClosed: { color: '#8A8A8A' },
  distanceBadge: {
    position: 'absolute',
    bottom: vs(6),
    left: hs(6),
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(2),
    paddingHorizontal: hs(6),
    paddingVertical: vs(2),
    borderRadius: ms(6),
    backgroundColor: 'rgba(0,0,0,0.6)',
  },
  distanceText: { fontSize: ms(9), fontWeight: '700', color: '#FFFFFF' },
  body: { flex: 1, marginLeft: hs(12), gap: vs(6) },
  bodyCompact: {
    marginLeft: 0,
    padding: ms(8),
    gap: vs(5),
  },
  name: { fontSize: ms(14), fontWeight: '800', color: '#12312F' },
  nameCompact: { fontSize: ms(10.5), lineHeight: ms(13) },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: hs(10) },
  ratingBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(3),
    paddingHorizontal: hs(6),
    paddingVertical: vs(2),
    borderRadius: ms(4),
    backgroundColor: PHARMA_TEAL,
  },
  ratingText: { fontSize: ms(10), fontWeight: '800', color: '#FFFFFF' },
  timeRow: { flexDirection: 'row', alignItems: 'center', gap: hs(3), flexShrink: 1 },
  timeText: { fontSize: ms(10), fontWeight: '600', color: '#64748B' },
  offerText: { fontSize: ms(10), fontWeight: '700', color: PHARMA_TEAL },
  ctaRow: { flexDirection: 'row', alignItems: 'center', gap: hs(2) },
  ctaText: { fontSize: ms(10), fontWeight: '900', color: PHARMA_TEAL },
});
