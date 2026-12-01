package com.faazio.customer

import android.os.Handler
import android.os.Looper
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

/**
 * JS bridge for the native splash hold. The JS `SplashFallback` calls
 * `NativeModules.SplashModule.hideNativeSplash()` once its first branded frame is committed, which
 * releases [MainActivity]'s keep-on-screen condition.
 *
 * iOS has no equivalent module; the only iOS launch surface is the storyboard handoff, so the call
 * is simply absent there.
 */
class SplashModule(reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  override fun getName(): String = MODULE_NAME

  /** Release the native splash hold. Always hops to the UI thread, where the condition is read. */
  @ReactMethod
  fun hideNativeSplash() {
    val release = Runnable { SplashHoldState.keepOnScreen = false }
    val activity = reactApplicationContext.currentActivity
    if (activity != null) {
      activity.runOnUiThread(release)
    } else {
      // No attached activity (e.g. a headless moment): still release on the main thread.
      Handler(Looper.getMainLooper()).post(release)
    }
  }

  companion object {
    const val MODULE_NAME = "SplashModule"
  }
}
