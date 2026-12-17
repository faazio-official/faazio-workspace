-- 0244: allow the Android/iOS seller shell platform labels on push tokens.
--
-- The seller app is a WebView shell: its FCM token is obtained natively and registered through the
-- portal's authenticated /notifications/register call tagged `platform = 'android_shell'` (or
-- `ios_shell`), so the notifications board can tell a native shell token from a browser web token.
-- The original check constraint only allowed ios/android/web, which silently dropped the label.
-- Idempotent: a re-run drops the same constraint before recreating it.
alter table notifications.push_tokens
  drop constraint if exists push_tokens_platform_check;
alter table notifications.push_tokens
  add constraint push_tokens_platform_check
  check (platform in ('ios', 'android', 'web', 'android_shell', 'ios_shell'));
