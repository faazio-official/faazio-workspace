package com.faazio.customer

import android.app.Application
import android.app.NotificationChannel
import android.app.NotificationManager
import android.media.AudioAttributes
import android.net.Uri
import com.facebook.react.PackageList
import com.facebook.react.ReactApplication
import com.facebook.react.ReactHost
import com.facebook.react.ReactNativeApplicationEntryPoint.loadReactNative
import com.facebook.react.defaults.DefaultReactHost
import com.facebook.react.internal.featureflags.ReactNativeFeatureFlags
import com.facebook.react.internal.featureflags.ReactNativeFeatureFlagsDefaults
import com.facebook.react.soloader.OpenSourceMergedSoMapping
import com.facebook.soloader.SoLoader

class MainApplication : Application(), ReactApplication {

  override val reactHost: ReactHost by lazy {
    DefaultReactHost.getDefaultReactHost(
      context = applicationContext,
      packageList =
        PackageList(this).packages.apply {
          // Packages that cannot be autolinked yet can be added manually here.
          add(FaazioGeocoderPackage())
          add(IncomingCallPackage())
          if (BuildConfig.FLAVOR == "delivery") add(DeliveryTrackingPackage())
        },
      // Debug shells load JS from Metro; release shells use the embedded bundle. Each partner
      // flavor points Metro at its own entry so customer code is never requested/bundled.
      jsMainModulePath = when (BuildConfig.FLAVOR) {
        "delivery" -> "index.delivery"
        "seller" -> "index.seller"
        else -> "index"
      },
      useDevSupport = BuildConfig.DEBUG,
    )
  }

  override fun onCreate() {
    super.onCreate()
    // SoLoader must be initialised before any React Native C++ interop is touched.
    // `ReactNativeFeatureFlags.override(...)` binds the JNI feature-flag bridge
    // (`react_featureflagsjni`), and calling it before `loadReactNative` (which inits
    // SoLoader internally) crashes with `SoLoader.init() not yet called`. Init it here.
    SoLoader.init(this, OpenSourceMergedSoMapping)
    // Reanimated-recommended fix for a `useAnimatedScrollHandler`-driven collapsing Home header on
    // the New Architecture: without it the shadow tree re-commits every scroll frame and the header
    // jitters/steps instead of tracking the finger. Must be set before `loadReactNative`.
    ReactNativeFeatureFlags.override(
      object : ReactNativeFeatureFlagsDefaults() {
        override fun preventShadowTreeCommitExhaustion(): Boolean = true
      },
    )
    createSellerOrderChannel()
    IncomingCallModule.prepare(this)
    loadReactNative(this)
  }

  /** Seller builds: a heads-up channel with the bundled order beep for FCM notifications. */
  private fun createSellerOrderChannel() {
    if (BuildConfig.FLAVOR != "seller") return
    val manager = getSystemService(NotificationManager::class.java) ?: return
    val channel = NotificationChannel(
      "seller_orders",
      "New orders",
      NotificationManager.IMPORTANCE_HIGH,
    ).apply {
      description = "New seller orders awaiting accept or reject"
      enableVibration(true)
      setSound(
        Uri.parse("android.resource://$packageName/raw/order_beep"),
        AudioAttributes.Builder()
          .setUsage(AudioAttributes.USAGE_NOTIFICATION)
          .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
          .build(),
      )
    }
    manager.createNotificationChannel(channel)
  }
}
