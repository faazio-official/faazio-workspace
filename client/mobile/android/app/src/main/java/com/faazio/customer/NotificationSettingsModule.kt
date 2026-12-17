package com.faazio.customer

import android.app.NotificationManager
import android.content.Intent
import android.net.Uri
import android.provider.Settings
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

/**
 * JS bridge for the Android "App notifications" settings screen. The seller WebView portal asks
 * for notification permission through `window.FaazioShell`; when Android has already blocked the
 * permission, the portal opens this exact screen instead of a dead-end message. Uses the runtime
 * package name so the same module works for every flavor (customer / delivery / seller).
 */
class NotificationSettingsModule(reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  override fun getName(): String = MODULE_NAME

  @ReactMethod
  fun areNotificationsEnabled(promise: Promise) {
    try {
      val manager = reactApplicationContext.getSystemService(NotificationManager::class.java)
      promise.resolve(manager?.areNotificationsEnabled() ?: true)
    } catch (e: Exception) {
      promise.resolve(true)
    }
  }

  @ReactMethod
  fun openNotificationSettings(promise: Promise) {
    val context = reactApplicationContext
    try {
      val intent = Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
        putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      context.startActivity(intent)
      promise.resolve(true)
    } catch (first: Exception) {
      // Some OEM ROMs do not expose the per-app notification screen: fall back to app details.
      try {
        val fallback = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
          data = Uri.parse("package:${context.packageName}")
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        context.startActivity(fallback)
        promise.resolve(true)
      } catch (second: Exception) {
        promise.reject("open_settings_failed", second)
      }
    }
  }

  companion object {
    const val MODULE_NAME = "NotificationSettingsModule"
  }
}
