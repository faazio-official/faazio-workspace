import React from 'react';
import { Check } from 'lucide-react-native';
import { DPListRow, DPSectionCard } from '@/components/shared/dp';
import { LANGUAGES } from '@/lib/languages';
import { DELIVERY } from '@/theme/deliveryTokens';
import { ms } from '@/utils/responsive';
import { useRiderLanguageStore } from '@/state/riderLanguageStore';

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
  const language = useRiderLanguageStore((s) => s.language);
  const setLanguage = useRiderLanguageStore((s) => s.setLanguage);

  return (
    <DPSectionCard title="Language">
      {LANGUAGES.map((option) => {
        const selected = option.id === language;
        return (
          <DPListRow
            key={option.id}
            title={option.id === 'en' ? option.native : `${option.native} (${option.english})`}
            subtitle={selected ? 'Selected' : undefined}
            right={
              selected ? <Check size={ms(16)} color={DELIVERY.brand} strokeWidth={2.6} /> : undefined
            }
            onPress={() => setLanguage(option.id)}
            accessibilityLabel={`Rider app language: ${option.english}`}
          />
        );
      })}
    </DPSectionCard>
  );
}

export default RiderLanguagePicker;
