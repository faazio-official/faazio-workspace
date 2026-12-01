import React, { memo, useCallback } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';
import { BellRing } from 'lucide-react-native';
import AppText from '@/components/AppText';
import SlideUpSheet from '@/components/shared/SlideUpSheet';
import { ms, hs, vs } from '@/utils/responsive';
import { neutral, parentRamp } from '@/theme/brandTokens';
import { useNotificationPermissionStore } from '@/state/notificationPermissionStore';

/**
 * The way back once the OS has permanently blocked notifications. The native OS prompt always
 * comes first; this sheet is only mounted for the blocked result, never as a pre-prompt.
 */
const NotificationPermissionSheet = memo(function NotificationPermissionSheet() {
  const visible = useNotificationPermissionStore((s) => s.visible);
  const busy = useNotificationPermissionStore((s) => s.busy);
  const openSettings = useNotificationPermissionStore((s) => s.openSettings);
  const dismiss = useNotificationPermissionStore((s) => s.dismiss);

  const onRequestClose = useCallback(() => {
    void dismiss();
  }, [dismiss]);

  return (
    <SlideUpSheet visible={visible} onRequestClose={onRequestClose}>
      <View style={styles.header}>
        <View style={styles.iconWrap}>
          <BellRing size={ms(22)} color={parentRamp.base} strokeWidth={2} />
        </View>
        <AppText style={styles.title}>Notifications are off</AppText>
        <AppText style={styles.body}>
          Your phone is blocking Faazio alerts, so order updates and medicine-ready messages will not
          reach you. Turn them back on in Settings.
        </AppText>
      </View>

      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Open notification settings"
        disabled={busy}
        onPress={() => {
          void openSettings();
        }}
        style={({ pressed }) => [styles.primary, (pressed || busy) && styles.pressed]}
      >
        {busy ? (
          <ActivityIndicator color={neutral.card} />
        ) : (
          <AppText style={styles.primaryLabel}>Open settings</AppText>
        )}
      </Pressable>

      <Pressable
        accessibilityRole="button"
        onPress={onRequestClose}
        style={({ pressed }) => [styles.secondary, pressed && styles.pressed]}
      >
        <AppText style={styles.secondaryLabel}>Not now</AppText>
      </Pressable>
    </SlideUpSheet>
  );
});

const styles = StyleSheet.create({
  header: {
    alignItems: 'center',
    gap: vs(8),
    paddingTop: vs(4),
  },
  iconWrap: {
    width: ms(52),
    height: ms(52),
    borderRadius: ms(26),
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: neutral.surfaceAlt,
  },
  title: {
    fontSize: ms(17),
    fontWeight: '700',
    color: neutral.ink,
    textAlign: 'center',
  },
  body: {
    fontSize: ms(13),
    lineHeight: ms(19),
    color: neutral.inkMuted,
    textAlign: 'center',
  },
  primary: {
    marginTop: vs(18),
    minHeight: vs(48),
    borderRadius: ms(14),
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: parentRamp.base,
  },
  primaryLabel: {
    fontSize: ms(15),
    fontWeight: '700',
    color: neutral.card,
  },
  secondary: {
    marginTop: vs(6),
    minHeight: vs(44),
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryLabel: {
    fontSize: ms(14),
    fontWeight: '600',
    color: neutral.inkMuted,
  },
  pressed: {
    opacity: 0.75,
  },
});

export default NotificationPermissionSheet;
