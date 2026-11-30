import React, { memo, useCallback } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';
import { BellRing } from 'lucide-react-native';
import AppText from '@/components/AppText';
import SlideUpSheet from '@/components/shared/SlideUpSheet';
import { ms, hs, vs } from '@/utils/responsive';
import { neutral, parentRamp } from '@/theme/brandTokens';
import { useNotificationPermissionStore } from '@/state/notificationPermissionStore';

/**
 * The only place the app explains notifications before the OS dialog appears, and the way back
 * once the OS has stopped asking. Mounted once at the app root so every trigger (sign-in, order
 * confirmed, prescription submitted) funnels through the same sheet.
 */
const NotificationPermissionSheet = memo(function NotificationPermissionSheet() {
  const visible = useNotificationPermissionStore((s) => s.visible);
  const status = useNotificationPermissionStore((s) => s.status);
  const busy = useNotificationPermissionStore((s) => s.busy);
  const grant = useNotificationPermissionStore((s) => s.grant);
  const openSettings = useNotificationPermissionStore((s) => s.openSettings);
  const dismiss = useNotificationPermissionStore((s) => s.dismiss);

  const blocked = status === 'denied';
  const onRequestClose = useCallback(() => {
    void dismiss();
  }, [dismiss]);

  return (
    <SlideUpSheet visible={visible} onRequestClose={onRequestClose}>
      <View style={styles.header}>
        <View style={styles.iconWrap}>
          <BellRing size={ms(22)} color={parentRamp.base} strokeWidth={2} />
        </View>
        <AppText style={styles.title}>
          {blocked ? 'Notifications are off' : 'Turn on notifications'}
        </AppText>
        <AppText style={styles.body}>
          {blocked
            ? 'Your phone is blocking Faazio alerts, so order updates and medicine-ready messages will not reach you. Turn them back on in Settings.'
            : 'Get order updates, delivery OTPs and medicine-ready alerts the moment they happen. You can turn them off any time.'}
        </AppText>
      </View>

      <Pressable
        accessibilityRole="button"
        accessibilityLabel={blocked ? 'Open notification settings' : 'Allow notifications'}
        disabled={busy}
        onPress={() => {
          void (blocked ? openSettings() : grant());
        }}
        style={({ pressed }) => [styles.primary, (pressed || busy) && styles.pressed]}
      >
        {busy ? (
          <ActivityIndicator color={neutral.card} />
        ) : (
          <AppText style={styles.primaryLabel}>
            {blocked ? 'Open settings' : 'Allow notifications'}
          </AppText>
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
