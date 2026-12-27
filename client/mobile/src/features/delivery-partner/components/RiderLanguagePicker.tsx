import React from 'react';
import { StyleSheet, View } from 'react-native';
import { Check } from 'lucide-react-native';
import { LANGUAGES } from '@/lib/languages';
import { ms } from '@/utils/responsive';
import { useRiderLanguageStore } from '@/state/riderLanguageStore';
import { useCockpitColors } from '@/delivery/theme/themeStore';
import { Hairline, PRIMITIVE_LAYOUT, Tappable } from '@/delivery/theme/primitives';
import { CT_GRID, CT_KEYLINE, CT_TYPE } from '@/delivery/theme/tokens';
import AppText from '@/components/AppText';

/**
 * The delivery partner's own language picker: English, தமிழ், ಕನ್ನಡ, हिन्दी and മലയാളം.
 *
 * A rider often installs the delivery app on the phone they shop with, so this writes
 * `faazio:riderLanguage` (never the shopper's `faazio:selectedLanguage`) — the cockpit switches
 * language without switching the storefront, and the reverse. The value is also the language the
 * cockpit's own copy and the rider's spoken search are read in, so it sits in Settings and is
 * reachable from More rather than hidden in the shopper's Account screen.
 */
export function RiderLanguagePicker() {
  const C = useCockpitColors();
  const language = useRiderLanguageStore((s) => s.language);
  const setLanguage = useRiderLanguageStore((s) => s.setLanguage);

  return (
    <View>
      {LANGUAGES.map((option, index) => {
        const selected = option.id === language;
        return (
          <View key={option.id}>
            <Tappable
              onPress={() => setLanguage(option.id)}
              accessibilityLabel={`Rider app language: ${option.english}`}
              style={styles.row}
            >
              <View style={styles.text}>
                <AppText style={[styles.label, { color: C.ink }]} numberOfLines={1}>
                  {option.id === 'en' ? option.native : `${option.native} (${option.english})`}
                </AppText>
                {selected ? (
                  <AppText style={[styles.selected, { color: C.brand }]}>Selected</AppText>
                ) : null}
              </View>
              {selected ? <Check size={ms(16)} color={C.brand} strokeWidth={2.6} /> : null}
            </Tappable>
            {index < LANGUAGES.length - 1 ? <Hairline inset={CT_KEYLINE} /> : null}
          </View>
        );
      })}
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
  text: { flex: 1, gap: CT_GRID[4] },
  label: { ...CT_TYPE.body },
  selected: { ...CT_TYPE.caption },
});

export default RiderLanguagePicker;
