package com.faazio.customer

import android.content.pm.ActivityInfo
import android.content.res.Configuration
import android.os.Bundle
import android.os.Handler
import android.os.Looper

import com.facebook.react.ReactActivity
import com.facebook.react.ReactActivityDelegate
import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint.fabricEnabled
import com.facebook.react.defaults.DefaultReactActivityDelegate
import androidx.core.splashscreen.SplashScreen.Companion.installSplashScreen

class MainActivity : ReactActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    // Hold the native launch splash (layer 1) over the empty React root until the JS
    // SplashFallback (layer 2) has committed its first branded frame — released via
    // SplashModule.hideNativeSplash(). Without this the system dismisses the splash on the
    // first empty React pre-draw, exposing the neutral post-splash window for the whole JS boot.
    val splashScreen = installSplashScreen()
    splashScreen.setKeepOnScreenCondition { SplashHoldState.keepOnScreen }
    super.onCreate(null)
    // Fail-safe: never strand the app if the JS bundle crashes or hangs before handing off.
    Handler(Looper.getMainLooper()).postDelayed({
      SplashHoldState.keepOnScreen = false
    }, SPLASH_HOLD_TIMEOUT_MS)
    applyOrientationPolicy(resources.configuration.smallestScreenWidthDp)
  }

  override fun onConfigurationChanged(newConfig: Configuration) {
    super.onConfigurationChanged(newConfig)
    applyOrientationPolicy(newConfig.smallestScreenWidthDp)
  }

  /**
   * Large-screen policy, shared by all three Android products (customer / delivery / seller use
   * this single shell): stay portrait on handsets, leave tablets and foldables (>= 600dp smallest
   * width) free to rotate and resize. Mirrors iOS, where the customer Info.plist locks the iPhone
   * to portrait but lets the iPad rotate.
   *
   * The manifest deliberately sets no `android:screenOrientation` — that attribute is exactly what
   * Google Play flags as a large-screen restriction — so the OS default (free) stands and portrait
   * is pinned at runtime only below the 600dp threshold, keeping the Play pre-launch large-screen
   * check green. Calling this from `onConfigurationChanged` keeps fold/unfold (which the activity
   * handles itself via `configChanges`) in sync without an activity recreation.
   */
  private fun applyOrientationPolicy(smallestWidthDp: Int) {
    val desired = if (smallestWidthDp >= 600) {
      ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
    } else {
      ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
    }
    if (requestedOrientation != desired) {
      requestedOrientation = desired
    }
  }

  /**
   * Returns the name of the main component registered from JavaScript. This is used to schedule
   * rendering of the component.
   */
  override fun getMainComponentName(): String = "main"

  override fun createReactActivityDelegate(): ReactActivityDelegate {
    return DefaultReactActivityDelegate(this, mainComponentName, fabricEnabled)
  }

  /**
   * Align the back button behavior with Android S where moving root activities to background
   * instead of finishing activities.
   */
  override fun invokeDefaultOnBackPressed() {
    if (android.os.Build.VERSION.SDK_INT <= android.os.Build.VERSION_CODES.R) {
      if (!moveTaskToBack(false)) {
        super.invokeDefaultOnBackPressed()
      }
      return
    }
    super.invokeDefaultOnBackPressed()
  }

  companion object {
    /** Upper bound on the native splash hold; the JS handoff normally clears it first. */
    private const val SPLASH_HOLD_TIMEOUT_MS = 4000L
  }
}
