# Add project specific ProGuard rules here.
# By default, the flags in this file are appended to flags specified
# in /usr/local/Cellar/android-sdk/24.3.3/tools/proguard/proguard-android.txt
# You can edit the include path and order by changing the proguardFiles
# directive in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# react-native-reanimated
-keep class com.swmansion.reanimated.** { *; }
-keep class com.facebook.react.turbomodule.** { *; }

# Native modules whose classes and methods are reached from C++/JNI by name, never through a Java
# reference R8 can follow. Neither library ships consumer ProGuard rules (no `consumerProguardFiles`
# in its android/build.gradle), so without these the release APK dies on launch instead of failing
# the build.
#   - react-native-worklets-core: com.worklets.WorkletsCorePackage / WorkletsModule (face gate)
#   - react-native-fast-tflite:    com.tflite.TflitePackage / TfliteModule (MobileFaceNet)
-keep class com.worklets.** { *; }
-keep class com.tflite.** { *; }

# This app's own bridge: the packages added in MainApplication and the manifest-declared services
# and receivers (splash hold, geocoder, delivery tracking, incoming-call ringing and call audio). The
# `@ReactMethod` registry is built by reflection at runtime, so a renamed method is a missing one.
-keep class com.faazio.customer.** { *; }

# Add any project specific keep options here:
