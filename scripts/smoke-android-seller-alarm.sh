#!/usr/bin/env bash
# Wave 1 Android seller alarm smoke test (adb only, no secrets).
# Usage: scripts/smoke-android-seller-alarm.sh [--pkg com.faazio.sellerpartner]
set -uo pipefail

PKG="com.faazio.sellerpartner"
CHANNEL_HINT="${SELLER_ORDER_CHANNEL:-orders}"
while [[ $# -gt 0 ]]; do
  case "$1" in
    --pkg) PKG="$2"; shift 2 ;;
    *) echo "usage: $0 [--pkg <package>]" >&2; exit 2 ;;
  esac
done

pass() { printf 'PASS      %s\n' "$1"; }
skip() { printf 'SKIPPED   %s\n' "$1"; }
bad()  { printf 'FAIL      %s\n' "$1"; fail=1; }
fail=0

if ! command -v adb >/dev/null 2>&1; then
  skip "adb not installed"
  echo "One-line command once a phone/emulator is connected: scripts/smoke-android-seller-alarm.sh"
  exit 0
fi

devices="$(adb devices | awk 'NR>1 && $2=="device" {print $1}')"
if [[ -z "$devices" ]]; then
  skip "no adb device/emulator connected — connect a phone with USB debugging and re-run: scripts/smoke-android-seller-alarm.sh"
  exit 0
fi
run_adb() { if [[ -n "${ADB_SERIAL:-}" ]]; then adb -s "$ADB_SERIAL" "$@"; else adb "$@"; fi; }

# 1. APK manifest facts via dumpsys package (installed app)
if ! run_adb shell pm path "$PKG" >/dev/null 2>&1 || [[ -z "$(run_adb shell pm path "$PKG" 2>/dev/null)" ]]; then
  bad "package $PKG is not installed"
else
  pass "package $PKG installed"
  perms="$(run_adb shell dumpsys package "$PKG" 2>/dev/null)"
  if printf '%s' "$perms" | grep -q 'android.permission.POST_NOTIFICATIONS'; then
    pass "POST_NOTIFICATIONS declared"
  else
    bad "POST_NOTIFICATIONS not declared in installed package"
  fi
  if printf '%s' "$perms" | grep -q 'android.permission.POST_NOTIFICATIONS: granted=true'; then
    pass "POST_NOTIFICATIONS granted"
  else
    bad "POST_NOTIFICATIONS not granted — enable it in system settings (adb shell cmd notification allow_listener is not applicable; grant via Settings)"
  fi
  # Foreground service declaration (seller alarm service, if any)
  if run_adb shell dumpsys activity services "$PKG" 2>/dev/null | grep -qi 'foregroundServiceType\|isForeground=true'; then
    pass "foreground service running with a foregroundServiceType"
  else
    skip "no running foreground service found for $PKG (app may not be open / no FGS exists)"
  fi
fi

# 2. Notification channel created by the app
channels="$(run_adb shell dumpsys notification --noredact 2>/dev/null | grep -i "NotificationChannel{" || true)"
if printf '%s' "$channels" | grep -q "$PKG"; then
  pass "notification channel(s) created for $PKG"
  if printf '%s' "$channels" | grep -qi "$CHANNEL_HINT"; then
    pass "channel matching '$CHANNEL_HINT' present"
  else
    skip "no channel name containing '$CHANNEL_HINT' — check channel id in sellerPush.ts"
  fi
else
  bad "no notification channel found for $PKG — open the seller app once to register channels"
fi

# 3. Force Doze + App Standby to reproduce OEM battery killers
run_adb shell dumpsys battery unplug >/dev/null 2>&1 || true
run_adb shell dumpsys deviceidle force-idle >/dev/null 2>&1 && pass "Doze forced (force-idle)" || skip "could not force Doze"
run_adb shell am set-inactive "$PKG" true >/dev/null 2>&1 && pass "App Standby applied (set-inactive true)" || skip "could not set inactive"

# 4. Baseline logcat marker so the caller can confirm the alarm path after triggering an order
run_adb logcat -c 2>/dev/null || true
echo "NEXT: place a COD order for one of the seller's stores (gateway must be reachable by the phone),"
echo "      then watch: adb logcat | grep -iE 'FCM|faazio|order|notif'"
echo "      Expected: data-only FCM wake, notification on channel '$CHANNEL_HINT', ringtone/beep audible."
echo "After the test restore: adb shell dumpsys battery reset; adb shell am set-inactive $PKG false; adb shell dumpsys deviceidle unforce"
exit "$fail"
