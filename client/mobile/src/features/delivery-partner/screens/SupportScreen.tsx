import React, { useCallback, useMemo } from 'react';
import { Linking, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import AppText from '@/components/AppText';
import { SUPPORT_EMAIL, TERMS_URL, PRIVACY_URL } from '@/lib/site';
import { openTrustedUrl } from '@/lib/externalLinks';
import type { DeliveryPartnerStackParamList } from '../navigation';
import { DeliveryHeader } from '../components/DeliveryHeader';
import { useCockpitColors } from '@/delivery/theme/themeStore';
import {
  CockpitButton,
  Hairline,
  PRIMITIVE_LAYOUT,
  SectionLabel,
  Tappable,
} from '@/delivery/theme/primitives';
import { CT_GRID, CT_KEYLINE, CT_TYPE, type CockpitPalette } from '@/delivery/theme/tokens';

type Props = NativeStackScreenProps<DeliveryPartnerStackParamList, 'Support'>;

const FAQ: { q: string; a: string }[] = [
  { q: 'When do I get paid?', a: 'Payouts are settled by Faazio admin per order; your Earnings tab shows pending and paid amounts.' },
  { q: 'A document was rejected', a: 'Contact support and the admin team will request a replacement for that specific document.' },
  { q: 'I cannot go online', a: 'Check that location permission is granted and that your account status is Active.' },
];

function SupportRow({
  title,
  subtitle,
  onPress,
}: {
  title: string;
  subtitle?: string;
  onPress: () => void;
}) {
  const C = useCockpitColors();
  return (
    <Tappable onPress={onPress} accessibilityLabel={title} style={styles.row}>
      <View style={styles.rowText}>
        <AppText style={[styles.rowTitle, { color: C.ink }]}>{title}</AppText>
        {subtitle ? (
          <AppText style={[styles.rowSub, { color: C.inkMuted }]} numberOfLines={1}>
            {subtitle}
          </AppText>
        ) : null}
      </View>
      <AppText style={[styles.chevron, { color: C.inkSubtle }]}>›</AppText>
    </Tappable>
  );
}

export function SupportScreen({ navigation }: Props) {
  const C = useCockpitColors();
  const insets = useSafeAreaInsets();
  const styles_ = useMemo(() => makeStyles(C), [C]);
  const emailSupport = useCallback((subject: string) => {
    const url = `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(subject)}`;
    void Linking.openURL(url).catch(() => undefined);
  }, []);

  return (
    <View style={[styles_.page, { backgroundColor: C.canvas, paddingTop: insets.top }]}>
      <DeliveryHeader />
      <ScrollView
        contentContainerStyle={styles_.content}
        showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={false} />}
      >
        <Tappable onPress={() => navigation.goBack()} accessibilityLabel="Back" style={styles.back}>
          <AppText style={[styles.backLabel, { color: C.inkMuted }]}>← Back</AppText>
        </Tappable>
        <AppText style={[styles_.title, { color: C.ink }]}>Partner support</AppText>
        <AppText style={[styles_.lead, { color: C.inkMuted }]}>
          Reach the Faazio delivery partner team. For an immediate emergency call 112.
        </AppText>

        <View style={styles_.section}>
          <SectionLabel>Contact us</SectionLabel>
          <SupportRow
            title="Email support"
            subtitle={SUPPORT_EMAIL}
            onPress={() => emailSupport('Delivery partner support')}
          />
          <Hairline inset={CT_KEYLINE} />
          <SupportRow
            title="Report an order or payment issue"
            subtitle="Include the order number in your message"
            onPress={() => emailSupport('Order issue — delivery partner')}
          />
        </View>

        <View style={styles_.section}>
          <SectionLabel>Frequently asked</SectionLabel>
          {FAQ.map((item, index) => (
            <View key={item.q}>
              <View style={styles.faq}>
                <AppText style={[styles.faqQ, { color: C.ink }]}>{item.q}</AppText>
                <AppText style={[styles.faqA, { color: C.inkMuted }]}>{item.a}</AppText>
              </View>
              {index < FAQ.length - 1 ? <Hairline inset={CT_KEYLINE} /> : null}
            </View>
          ))}
        </View>

        <View style={styles_.section}>
          <SectionLabel>Legal</SectionLabel>
          <SupportRow title="Terms of service" onPress={() => void openTrustedUrl(TERMS_URL)} />
          <Hairline inset={CT_KEYLINE} />
          <SupportRow title="Privacy policy" onPress={() => void openTrustedUrl(PRIVACY_URL)} />
        </View>

        <CockpitButton
          label="Email support"
          onPress={() => emailSupport('Delivery partner support')}
          style={styles_.action}
        />
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: CT_GRID[12],
    minHeight: PRIMITIVE_LAYOUT.touch,
    paddingRight: CT_GRID[4],
  },
  rowText: { flex: 1, gap: CT_GRID[4] },
  rowTitle: { ...CT_TYPE.body },
  rowSub: { ...CT_TYPE.caption },
  chevron: { ...CT_TYPE.title },
  back: { alignSelf: 'flex-start', paddingRight: CT_GRID[12] },
  backLabel: { ...CT_TYPE.caption },
  faq: { paddingVertical: CT_GRID[12], gap: CT_GRID[4] },
  faqQ: { ...CT_TYPE.strong },
  faqA: { ...CT_TYPE.caption },
});

const makeStyles = (C: CockpitPalette) =>
  StyleSheet.create({
    page: { flex: 1 },
    content: { paddingHorizontal: PRIMITIVE_LAYOUT.keyline, paddingBottom: CT_GRID[32] },
    title: { ...CT_TYPE.title, marginBottom: CT_GRID[4] },
    lead: { ...CT_TYPE.caption, marginBottom: CT_GRID[24] },
    section: { marginBottom: CT_GRID[24] },
    action: { marginTop: CT_GRID[8], backgroundColor: C.brand },
  });
