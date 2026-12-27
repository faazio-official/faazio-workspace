package com.faazio.customer

import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.media.AudioManager
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.modules.core.DeviceEventManagerModule

/**
 * Seller-only JS bridge for the native order alarm and the Alert Health check. The WebView portal
 * and the seller JS entry call it through `services/sellerAlarmNative.ts`; the FCM handler calls
 * into the same service path so the one-tap test ring exercises the real alarm.
 */
class SellerAlertModule(reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  init {
    contextRef = reactContext
  }

  override fun getName(): String = MODULE_NAME

  @ReactMethod
  fun startAlarm(orderId: String?, burstMs: Double, promise: Promise) {
    try {
      val id = orderId.orEmpty()
      val ms = if (burstMs.isFinite() && burstMs > 0) burstMs.toLong() else SellerAlarmService.DEFAULT_BURST_MS
      SellerAlarmService.start(reactApplicationContext, id, ms)
      promise.resolve(true)
    } catch (e: Exception) {
      promise.reject("alarm_start_failed", e)
    }
  }

  @ReactMethod
  fun stopAlarm(orderId: String?, promise: Promise) {
    try {
      SellerAlarmService.stop(reactApplicationContext, orderId)
      promise.resolve(true)
    } catch (e: Exception) {
      promise.reject("alarm_stop_failed", e)
    }
  }

  @ReactMethod
  fun ringTest(promise: Promise) {
    try {
      SellerAlarmService.start(reactApplicationContext, "test-ring", 5_000L)
      promise.resolve(true)
    } catch (e: Exception) {
      promise.reject("alarm_test_failed", e)
    }
  }

  @ReactMethod
  fun getAlertHealth(promise: Promise) {
    try {
      val context = reactApplicationContext
      val map = Arguments.createMap()
      val notifications = context.getSystemService(NotificationManager::class.java)
      val audio = context.getSystemService(AudioManager::class.java)
      val power = context.getSystemService(PowerManager::class.java)
      map.putInt("sdkInt", Build.VERSION.SDK_INT)
      map.putBoolean("notificationsEnabled", notifications?.areNotificationsEnabled() ?: false)
      val fsiAllowed = if (Build.VERSION.SDK_INT >= 34) {
        notifications?.canUseFullScreenIntent() ?: false
      } else {
        true
      }
      map.putBoolean("fullScreenIntentAllowed", fsiAllowed)
      map.putInt("alarmVolume", audio?.getStreamVolume(AudioManager.STREAM_ALARM) ?: 0)
      map.putInt("alarmMaxVolume", audio?.getStreamMaxVolume(AudioManager.STREAM_ALARM) ?: 0)
      val dnd = notifications?.currentInterruptionFilter != null &&
        notifications.currentInterruptionFilter != NotificationManager.INTERRUPTION_FILTER_ALL
      map.putBoolean("dndActive", dnd)
      map.putInt("ringerMode", audio?.ringerMode ?: AudioManager.RINGER_MODE_NORMAL)
      map.putBoolean(
        "ignoringBatteryOptimizations",
        power?.isIgnoringBatteryOptimizations(context.packageName) ?: false,
      )
      map.putBoolean("alarmRunning", SellerAlarmService.activeOrderId != null)
      promise.resolve(map)
    } catch (e: Exception) {
      promise.reject("alert_health_failed", e)
    }
  }

  @ReactMethod
  fun openFullScreenIntentSettings(promise: Promise) {
    runCatching {
      if (Build.VERSION.SDK_INT >= 34) {
        val intent = Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT).apply {
          data = Uri.parse("package:${reactApplicationContext.packageName}")
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        reactApplicationContext.startActivity(intent)
      } else {
        openAppDetails()
      }
    }.onFailure { openAppDetails() }
    promise.resolve(true)
  }

  @ReactMethod
  fun openSoundSettings(promise: Promise) {
    openSettings(Settings.ACTION_SOUND_SETTINGS)
    promise.resolve(true)
  }

  @ReactMethod
  fun openNotificationSettings(promise: Promise) {
    try {
      val intent = Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
        putExtra(Settings.EXTRA_APP_PACKAGE, reactApplicationContext.packageName)
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      reactApplicationContext.startActivity(intent)
    } catch (_: Exception) {
      openAppDetails()
    }
    promise.resolve(true)
  }

  @ReactMethod
  fun openBatteryOptimizationSettings(promise: Promise) {
    openSettings(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)
    promise.resolve(true)
  }

  @ReactMethod
  fun openDndSettings(promise: Promise) {
    openSettings(Settings.ACTION_NOTIFICATION_POLICY_ACCESS_SETTINGS)
    promise.resolve(true)
  }

  // NativeEventEmitter requires these on the module even though no JS listeners are registered.
  @ReactMethod fun addListener(eventName: String) {}
  @ReactMethod fun removeListeners(count: Double) {}

  private fun openSettings(action: String) {
    try {
      val intent = Intent(action).apply { addFlags(Intent.FLAG_ACTIVITY_NEW_TASK) }
      reactApplicationContext.startActivity(intent)
    } catch (_: Exception) {
      openAppDetails()
    }
  }

  private fun openAppDetails() {
    try {
      val intent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
        data = Uri.parse("package:${reactApplicationContext.packageName}")
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      reactApplicationContext.startActivity(intent)
    } catch (_: Exception) {
      // No settings surface available on this ROM.
    }
  }

  companion object {
    const val MODULE_NAME = "SellerAlertModule"
    const val EVENT_NAME = "FaazioSellerAlert"

    @Volatile
    private var contextRef: ReactApplicationContext? = null

    /** Forward a native FCM event to the seller JS layer when React is attached. */
    fun emit(event: String, orderId: String?, kind: String?, vertical: String?, expiresAt: String?) {
      val ctx = contextRef ?: return
      try {
        val map = Arguments.createMap()
        map.putString("orderId", orderId)
        map.putString("kind", kind)
        map.putString("vertical", vertical)
        map.putString("expiresAt", expiresAt)
        ctx.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
          .emit(EVENT_NAME, map)
      } catch (_: Exception) {
        // JS not attached: the alarm service and notification already ran natively.
      }
    }
  }
}
