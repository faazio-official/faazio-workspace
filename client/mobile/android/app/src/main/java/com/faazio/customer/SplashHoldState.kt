package com.faazio.customer

/**
 * Shared hold flag between [MainActivity]'s keep-on-screen condition and the JS-facing
 * [SplashModule].
 *
 * The native launch splash (layer 1) must stay up over the empty React root until the JS
 * `SplashFallback` (layer 2) has committed its first branded frame. `true` holds it, so the
 * neutral `postSplashScreenTheme` background is never exposed during the JS bundle boot. JS clears
 * it via `SplashModule.hideNativeSplash()`, with a fixed timeout in [MainActivity] as the crash
 * fail-safe.
 */
object SplashHoldState {
  @Volatile
  var keepOnScreen: Boolean = true
}
