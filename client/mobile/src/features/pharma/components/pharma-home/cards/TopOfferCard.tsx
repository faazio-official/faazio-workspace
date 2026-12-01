import React, { memo } from 'react';
import { View, TouchableOpacity, StyleSheet } from 'react-native';
import { Percent, Truck, Wallet } from 'lucide-react-native';
import AppText from '@/components/AppText';
import { hs, ms, vs } from '@/utils/responsive';
import type { PharmaTopOffer } from '../../../types';
import { PHARMA_GREY, PHARMA_INK, PHARMA_PALE, PHARMA_TEAL, PHARMA_TEAL_DARK } from '@/theme/pharmaTokens';

interface TopOfferCardProps {
  item: PharmaTopOffer;
  width: number;
  onPress?: () => void;
}

const ICONS: Record<PharmaTopOffer['iconName'], typeof Percent> = {
  percent: Percent,
  truck: Truck,
  wallet: Wallet,
};

const TopOfferCard = memo(function TopOfferCard({ item, width, onPress }: TopOfferCardProps) {
  const Icon = ICONS[item.iconName];
  return (
    <TouchableOpacity
      style={[styles.card, { width }]}
      onPress={onPress}
      activeOpacity={0.9}
    >
      <View style={styles.iconWrap}>
        <Icon size={ms(18)} color={PHARMA_TEAL_DARK} strokeWidth={2.2} />
      </View>
      <AppText style={styles.title} numberOfLines={2}>
        {item.title}
      </AppText>
      <AppText style={styles.subtitle} numberOfLines={2}>
        {item.subtitle}
      </AppText>
      <View style={styles.codePill}>
        <AppText style={styles.codeText} numberOfLines={1}>
          Use code: {item.code}
        </AppText>
      </View>
    </TouchableOpacity>
  );
});

export default TopOfferCard;

const styles = StyleSheet.create({
  card: {
    backgroundColor: PHARMA_PALE,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: '#A9D6CF',
    borderRadius: ms(12),
    padding: ms(10),
    justifyContent: 'flex-start',
  },
  iconWrap: {
    width: ms(30),
    height: ms(30),
    borderRadius: ms(15),
    backgroundColor: 'rgba(255,255,255,0.75)',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: vs(8),
  },
  title: {
    fontSize: ms(11.5),
    fontWeight: '900',
    color: PHARMA_INK,
    lineHeight: ms(15),
  },
  subtitle: {
    fontSize: ms(9),
    fontWeight: '500',
    color: PHARMA_GREY,
    marginTop: vs(2),
    lineHeight: ms(12),
  },
  codePill: {
    alignSelf: 'flex-start',
    maxWidth: '100%',
    backgroundColor: PHARMA_TEAL,
    borderRadius: ms(5),
    paddingHorizontal: hs(6),
    paddingVertical: vs(2),
    marginTop: vs(6),
  },
  codeText: {
    fontSize: ms(8),
    fontWeight: '800',
    color: '#FFFFFF',
  },
});
