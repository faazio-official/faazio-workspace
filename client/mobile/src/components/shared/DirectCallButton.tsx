import React, { useCallback, useState } from 'react';
import {
  Alert,
  Clipboard,
  Linking,
  StyleSheet,
  TouchableOpacity,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { Copy, Phone } from 'lucide-react-native';
import AppText from '@/components/AppText';
import type { ContactView } from '@/services/api/GatewayClient';
import { ms, vs } from '@/utils/responsive';

interface Props {
  contact?: ContactView | null;
  /** Raw phone fallback when an older payload has no structured ContactView. */
  phone?: string;
  peerLabel: string;
  name?: string;
  accentColor?: string;
  onAccentColor?: string;
  style?: StyleProp<ViewStyle>;
}

function normalizeTel(raw?: string): string {
  if (!raw) return '';
  return raw.replace(/[^\d+]/g, '');
}

/** Group an unformatted number into readable chunks without assuming a country shape. */
function prettyPhone(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed !== raw || /[^\d+]/.test(raw)) return raw;
  const groups = trimmed.match(/.{1,5}/g) ?? [trimmed];
  return groups.join(' ');
}

/**
 * Shared direct-call control: native tel: dialer + copy-to-clipboard (for desktop Seller web and
 * no-dialer devices) + an honest muted state when the gateway withholds/unavailable the number.
 */
export function DirectCallButton({
  contact,
  phone,
  peerLabel,
  name,
  accentColor = '#0F766E',
  onAccentColor = '#FFFFFF',
  style,
}: Props) {
  const [copied, setCopied] = useState(false);
  const rawPhone = contact?.available ? contact.phone_e164 ?? contact.phone_display : phone;
  const tel = normalizeTel(rawPhone);
  const display = contact?.available
    ? contact.phone_display ?? (tel ? prettyPhone(tel) : '')
    : tel
      ? prettyPhone(tel)
      : '';

  const dial = useCallback(() => {
    if (!tel) return;
    void Linking.openURL(`tel:${tel}`).catch(() => {
      Clipboard.setString(tel);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
      Alert.alert('Dialer unavailable', `${display} copied to clipboard.`);
    });
  }, [display, tel]);

  const copy = useCallback(() => {
    if (!tel) return;
    Clipboard.setString(tel);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  }, [tel]);

  if (!tel) {
    if (!contact) return null;
    return (
      <View style={style}>
        <AppText style={styles.unavailable}>{peerLabel} phone unavailable</AppText>
      </View>
    );
  }

  const callLabel = name ? `Call ${name}` : `Call ${peerLabel}`;
  return (
    <View style={[styles.wrap, style]}>
      <View style={styles.row}>
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel={`${callLabel} at ${display}`}
          activeOpacity={0.9}
          onPress={dial}
          style={[styles.primary, { backgroundColor: accentColor }]}
        >
          <Phone size={ms(16)} color={onAccentColor} strokeWidth={1.8} />
          <AppText style={[styles.primaryLabel, { color: onAccentColor }]}>{callLabel}</AppText>
        </TouchableOpacity>
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel={`Copy ${peerLabel} number`}
          activeOpacity={0.9}
          onPress={copy}
          style={[styles.copy, { borderColor: accentColor }]}
        >
          <Copy size={ms(15)} color={accentColor} strokeWidth={1.8} />
          <AppText style={[styles.copyLabel, { color: accentColor }]}>
            {copied ? 'Copied' : 'Copy'}
          </AppText>
        </TouchableOpacity>
      </View>
      <AppText style={[styles.number, { color: accentColor }]}>{display}</AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: vs(6) },
  row: { flexDirection: 'row', alignItems: 'stretch', gap: 8 },
  primary: {
    flex: 1,
    minHeight: vs(46),
    borderRadius: ms(10),
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  primaryLabel: { fontSize: ms(14), fontWeight: '600' },
  copy: {
    minHeight: vs(46),
    paddingHorizontal: 12,
    borderRadius: ms(10),
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  copyLabel: { fontSize: ms(13), fontWeight: '600' },
  number: { fontSize: ms(13), fontWeight: '600', textAlign: 'center' },
  unavailable: { fontSize: ms(13), opacity: 0.65, textAlign: 'center' },
});
