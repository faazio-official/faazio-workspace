import React, { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import { neutral } from '@/theme/brandTokens';
import { SEARCH_FIELD, SHADOW_COLOR } from '@/theme/tokens';
import { View, StyleSheet, Pressable, Image, ScrollView, Platform, KeyboardAvoidingView, Animated, Linking, ActivityIndicator } from 'react-native';
import { hs, vs, ms, wp, hp } from '@/utils/responsive';
import { SPACE } from '@/theme/spacing';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Screen } from '@/components/shared';
import { NativeStackScreenProps } from '@react-navigation/native-stack';
import { RootStackParamList } from '@/navigation/AppNavigator';
import {
  ChevronLeft,
  ArrowRight,
  Navigation as NavigationIcon,
  Search,
  X,
} from 'lucide-react-native';
import MapView, { PROVIDER_GOOGLE } from 'react-native-maps';
import locationAccessPageImg from '@/assets/location_access_page.webp';
import AppTextInput from '@/components/AppTextInput';
import AppText from '@/components/AppText';
import {
  resolvePlaceLocation,
  usePlaceAutocomplete,
  type PlaceSuggestion,
} from '@/hooks/usePlaceAutocomplete';
import { requestAndRefreshLocation, useLiveOrigin } from '@/hooks/useLiveLocation';
import PreciseLocationSheet from '@/components/shared/PreciseLocationSheet';
import { isLocationServicesEnabled, reverseGeocode } from '@/services/location';
import { selectOrigin, useLocationStore } from '@/state/locationStore';
import { useServiceabilityStore } from '@/state/serviceabilityStore';
import { useAuthStore } from '@/state/authStore';
import { useAuthFunnelStore } from '@/state/authFunnelStore';
import { parentRamp } from '@/theme/brandTokens';
import { semantic } from '@/theme/brandTokens';
import { DeliveryBalloon } from '@/components/shared/PinLocationPicker';

type Props = NativeStackScreenProps<RootStackParamList, 'Location'>;

/**
 * The real map behind the onboarding loader instead of a hand-drawn street art or a flat static
 * snapshot.
 *
 * Cost and call discipline:
 * - No `googleMapId` is passed, so Android serves the load from the unlimited Maps SDK SKU rather
 *   than the billed Dynamic Maps SKU (which only triggers when a cloud map ID is used).
 * - A tight street-level camera with a `pitch` gives the tilted 3D view and street names, so the
 *   confirmed point lands on the actual street/building rather than a featureless bitmap.
 * - iOS uses MapKit (the default provider), which is not a Google request at all.
 * - Every interactive prop is off, so the preview cannot be panned/tilted away from the point.
 * - A null origin mounts nothing, so there is no map load at all.
 */
function LoaderMapPreview({ origin }: { origin: { latitude: number; longitude: number } | null }) {
  if (!origin) return null;
  const isAndroid = Platform.OS === 'android';
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <MapView
        style={StyleSheet.absoluteFill}
        provider={isAndroid ? PROVIDER_GOOGLE : undefined}
        mapType="standard"
        initialCamera={{
          center: origin,
          pitch: 45,
          heading: 0,
          zoom: 17,
          altitude: 900,
        }}
        scrollEnabled={false}
        zoomEnabled={false}
        rotateEnabled={false}
        toolbarEnabled={false}
        showsCompass={false}
        showsBuildings
        showsIndoors={false}
        showsTraffic={false}
        showsUserLocation={false}
        showsMyLocationButton={false}
        showsPointsOfInterests
      />
    </View>
  );
}

export function LocationScreen({ navigation }: Props) {
  const insets = useSafeAreaInsets();
  const storedAddress = useLocationStore((s) => s.activeLocation?.address ?? '');
  // A returning user with a saved address goes straight to the picker; a first-time user sees the
  // pre-permission primer, and only an explicit tap on its CTA spends the one OS dialog.
  const [step, setStep] = useState<'request' | 'manual' | 'loader'>(
    storedAddress ? 'manual' : 'request',
  );
  const [requested, setRequested] = useState(false);
  const [selectedLocation, setSelectedLocation] = useState(storedAddress);
  const [searchQuery, setSearchQuery] = useState('');
  const [isSearchFocused, setIsSearchFocused] = useState(false);
  const [permissionError, setPermissionError] = useState('');
  const [manualError, setManualError] = useState('');
  const [placesRetry, setPlacesRetry] = useState(0);
  // Shown when the user kept the OS "Approximate" option: the coarse fix is accepted, the sheet
  // offers the precise upgrade, and onboarding continues either way when it closes.
  const [accuracySheetVisible, setAccuracySheetVisible] = useState(false);
  const checkServiceability = useServiceabilityStore((s) => s.check);
  const liveOrigin = useLiveOrigin();
  const {
    suggestions,
    loading: suggestionsLoading,
    enabled: placesEnabled,
    error: placesError,
  } = usePlaceAutocomplete(searchQuery, liveOrigin, placesRetry);

  const useMyLocation = useCallback(
    async () => {
      setPermissionError('');
      setManualError('');

      // iOS's global Location Services switch has no in-app prompt; show the inline Settings hint
      // (its "Open settings" link is rendered under the error).
      if (Platform.OS === 'ios' && !(await isLocationServicesEnabled())) {
        setPermissionError(
          'Turn on Location Services in Settings → Privacy & Security → Location Services, then tap “Allow location access” again.',
        );
        return;
      }

      setRequested(true);
      let result: Awaited<ReturnType<typeof requestAndRefreshLocation>>;
      try {
        result = await requestAndRefreshLocation();
      } finally {
        setRequested(false);
      }
      if (result === 'services-off') {
        // The native "Turn on location" dialog ran and the user dismissed it. Keep a short inline
        // hint only — never a custom turn-on sheet.
        setPermissionError(
          'Device location is off. Turn it on to show nearby stores, or enter your area manually.',
        );
        return;
      }
      if (result === 'blocked') {
        setPermissionError(
          'Location access is off for Faazio. Enable it in Settings → Privacy & Security → Location Services, then tap “Use my current location” again.',
        );
        // iOS (and Android "don't ask again") will not show the system dialog a second time.
        // Taking the user straight to Settings is the only recovery.
        void Linking.openSettings();
        return;
      }
      if (result === 'denied') {
        setPermissionError(
          'Location permission is required to show nearby stores. You can still enter an area manually.',
        );
        return;
      }
      if (result === 'failed') {
        setPermissionError(
          'We could not get your location right now. Try again, or enter an area manually.',
        );
        return;
      }
      if (result === 'approximate') {
        const state = useLocationStore.getState();
        const active = state.activeLocation;
        if (state.status !== 'ready' || !active) {
          setPermissionError(
            'We could not get your location right now. Try again, or enter an area manually.',
          );
          return;
        }
        setSelectedLocation(
          active.address || `${active.latitude.toFixed(4)}, ${active.longitude.toFixed(4)}`,
        );
        setAccuracySheetVisible(true);
        return;
      }
      if (result !== 'ready') {
        setPermissionError(
          'Location permission is required to show nearby stores. You can still enter an area manually.',
        );
        return;
      }
      const state = useLocationStore.getState();
      const active = state.activeLocation;
      if (state.status !== 'ready' || !active) {
        setPermissionError('We could not get your location. Try again, or enter an area manually.');
        return;
      }
      setSelectedLocation(
        active.address || `${active.latitude.toFixed(4)}, ${active.longitude.toFixed(4)}`,
      );
      setStep('loader');
    },
    [],
  );

  /** Primer opt-out: skip the OS dialog entirely and go straight to manual entry. */
  const skipToManual = () => {
    setPermissionError('');
    setStep('manual');
  };

  const pickSuggestion = async (suggestion: PlaceSuggestion) => {
    setManualError('');
    const resolved = await resolvePlaceLocation(suggestion.placeId);
    if (!resolved) {
      setManualError('Could not find that place. Try another area or use your current location.');
      return;
    }
    useLocationStore.getState().setActiveLocation({
      coordinates: resolved.coordinates,
      address: resolved.address,
      // A Places result carries only a formatted address; reverse-geocode once so the origin also
      // carries its pincode/district for the customer-location sync (PUT /profile/location).
      place: await reverseGeocode(
        resolved.coordinates.latitude,
        resolved.coordinates.longitude,
      ),
      source: 'pinned',
    });
    setSelectedLocation(
      resolved.address ||
        [suggestion.title, suggestion.subtitle].filter(Boolean).join(', '),
    );
    setStep('loader');
  };

  // Animation refs
  const fadeAnim = useRef(new Animated.Value(0)).current;
  const illustScale = useRef(new Animated.Value(0.95)).current;
  const illustTranslateY = useRef(new Animated.Value(10)).current;
  const slideAnim = useRef(new Animated.Value(0)).current;
  const loaderFade = useRef(new Animated.Value(0)).current;
  const cardAnim = useRef(new Animated.Value(0)).current;
  const storedActive = useLocationStore((s) => s.activeLocation);
  // The loader map is centred on the confirmed point; a missing or (0, 0) origin mounts no map at all.
  const loaderOrigin = useMemo(() => {
    if (!storedActive) return null;
    if (storedActive.latitude === 0 && storedActive.longitude === 0) return null;
    return { latitude: storedActive.latitude, longitude: storedActive.longitude };
  }, [storedActive]);

  useEffect(() => {
    if (step !== 'loader') return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void (async () => {
        const state = useLocationStore.getState();
        // A valid origin needs both axes; (0, 0) is the "no fix yet" sentinel, while a single
        // legitimate zero (equator/prime meridian) must not be rejected.
        const confirmed = selectOrigin(state) != null;
        if (!confirmed) {
          if (cancelled) return;
          // Never advance on a location we could not confirm — send the user back to pick one.
          setStep('manual');
          setManualError('We could not confirm that location. Try another area or use your current location.');
          return;
        }

        // A guest who picked an origin has finished the funnel: the location is stored, so a
        // cold start opens the catalogue instead of asking for it again.
        if (!useAuthStore.getState().isAuthenticated) {
          useAuthFunnelStore.getState().setStage('home');
          navigation.navigate('MainTabs');
          return;
        }

        // The same enabled-district check the app-level hard gate uses. Forced so a district the
        // super admin has just enabled is seen even when the origin has not changed since the last
        // (stale) verdict. A result of `unserviceable` is not navigated around: the gate replaces
        // the navigator with the coverage page. Only a network/verification failure returns to the
        // picker here.
        const result = await checkServiceability(true);
        if (cancelled || result === 'unserviceable') return;
        if (result !== 'serviceable') {
          setStep('manual');
          setManualError(
            'We could not verify delivery coverage right now. Check your connection and try again.',
          );
          return;
        }
        navigation.navigate('MainTabs');
      })();
    }, 5000);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [step, navigation, checkServiceability]);

  // Request step entry animations
  useEffect(() => {
    if (step === 'request') {
      fadeAnim.setValue(0);
      illustScale.setValue(0.95);
      illustTranslateY.setValue(10);
      Animated.parallel([
        Animated.timing(fadeAnim, {
          toValue: 1,
          duration: 400,
          useNativeDriver: true,
        }),
        Animated.parallel([
          Animated.spring(illustScale, {
            toValue: 1,
            friction: 8,
            tension: 40,
            useNativeDriver: true,
          }),
          Animated.timing(illustTranslateY, {
            toValue: 0,
            duration: 400,
            useNativeDriver: true,
          }),
        ]),
      ]).start();
    }
  }, [step, fadeAnim, illustScale, illustTranslateY]);

  // Manual step slide-in animation
  useEffect(() => {
    if (step === 'manual') {
      slideAnim.setValue(0);
      Animated.timing(slideAnim, {
        toValue: 1,
        duration: 300,
        useNativeDriver: true,
      }).start();
    }
  }, [step, slideAnim]);

  // Loader step fade + card entry animations
  useEffect(() => {
    if (step === 'loader') {
      loaderFade.setValue(0);
      cardAnim.setValue(0);
      Animated.parallel([
        Animated.timing(loaderFade, {
          toValue: 1,
          duration: 300,
          useNativeDriver: true,
        }),
        Animated.timing(cardAnim, {
          toValue: 1,
          duration: 400,
          delay: 100,
          useNativeDriver: true,
        }),
      ]).start();
    }
  }, [step, loaderFade, cardAnim]);

  const slideOpacity = slideAnim;
  const slideTranslateX = slideAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [20, 0],
  });
  const cardOpacity = cardAnim;
  const cardTranslateY = cardAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [20, 0],
  });

  return (
    <Screen>
      {step === 'request' && (
        <Animated.View style={[styles.requestContainer, { opacity: fadeAnim }]}>

          <View style={styles.topTextContent}>
            <View style={styles.titleWrapper}>
              <AppText style={styles.titleText}>
                What is{' '}
                <AppText style={styles.titleTextAccent}>your</AppText> location?
              </AppText>
            </View>
          </View>

          <Animated.View
            style={[
              styles.graphicContainer,
              {
                transform: [{ scale: illustScale }, { translateY: illustTranslateY }],
              },
            ]}
          >
            <Image
              source={locationAccessPageImg}
              style={styles.graphicImage}
              resizeMode="contain"
            />
          </Animated.View>

          <View style={styles.bottomCTAs}>
            {/* Pre-permission primer: explain the benefit before spending the one OS dialog. */}
            <View style={styles.primerCard}>
              <AppText style={styles.primerTitle}>Find stores delivering near you</AppText>
              <AppText style={styles.primerBody}>
                Faazio uses your device location to show nearby stores, accurate delivery
                times and fees. Your coordinates stay on this device.
              </AppText>
            </View>

            <Pressable
              style={({ pressed }) => [
                styles.allowBtn,
                { transform: [{ scale: pressed ? 0.95 : 1 }] },
                requested && styles.allowBtnDisabled,
              ]}
              onPress={() => void useMyLocation()}
              disabled={requested}
              accessibilityRole="button"
              accessibilityLabel="Allow location access"
              accessibilityState={{ disabled: requested, busy: requested }}
            >
              {requested ? (
                <ActivityIndicator color={neutral.card} size="small" />
              ) : (
                <AppText style={styles.allowBtnText}>Allow location access</AppText>
              )}
            </Pressable>
            <AppText style={styles.primerFinePrint}>
              You can change this any time in Settings.
            </AppText>
            {permissionError ? (
              <View style={styles.permissionErrorBlock}>
                <AppText style={styles.permissionError}>{permissionError}</AppText>
                <Pressable
                  onPress={() => void Linking.openSettings()}
                  accessibilityRole="button"
                  accessibilityLabel="Open device settings"
                  style={styles.settingsLink}
                >
                  <AppText style={styles.settingsLinkText}>Open settings</AppText>
                </Pressable>
              </View>
            ) : null}

            <Pressable
              style={({ pressed }) => [
                styles.manualBtn,
                pressed && { opacity: 0.7 },
              ]}
              onPress={skipToManual}
              accessibilityRole="button"
              accessibilityLabel="Enter location manually"
            >
              <AppText style={styles.manualBtnText}>
                Enter location manually
              </AppText>
              <ArrowRight size={ms(11)} color={neutral.ink} />
            </Pressable>
          </View>
        </Animated.View>
      )}

      {step === 'manual' && (
        <Animated.View
          style={[
            styles.manualContainer,
            { opacity: slideOpacity, transform: [{ translateX: slideTranslateX }] },
          ]}
        >
          <KeyboardAvoidingView
            behavior={Platform.OS === 'ios' ? 'padding' : undefined}
            style={{ flex: 1 }}
          >
            <View style={[styles.manualHeader, { paddingTop: insets.top + vs(8) }]}>
              <Pressable
                style={({ pressed }) => [
                  styles.backBtn,
                  pressed && { transform: [{ scale: 0.95 }] },
                ]}
                onPress={() => setStep('request')}
                accessibilityRole="button"
                accessibilityLabel="Go back"
              >
                <ChevronLeft size={ms(20)} color={neutral.inkMuted} />
              </Pressable>
              <AppText style={styles.manualHeaderTitle}>
                Enter your area or apartment name
              </AppText>
            </View>

            <View style={styles.searchSection}>
              <View
                style={[
                  styles.searchInputContainer,
                  isSearchFocused && styles.searchInputContainerFocused,
                ]}
              >
                <Search size={ms(19)} color={neutral.inkSubtle} style={styles.searchIcon} />
                <AppTextInput
                  style={styles.searchInput}
                  placeholder="Try Golden Nagar, Church Street, etc."
                  placeholderTextColor={neutral.inkSubtle}
                  value={searchQuery}
                  onChangeText={setSearchQuery}
                  onFocus={() => setIsSearchFocused(true)}
                  onBlur={() => setIsSearchFocused(false)}
                />
                {searchQuery.length > 0 && (
                  <Pressable
                    style={({ pressed }) => [
                      styles.clearBtn,
                      pressed && { backgroundColor: neutral.border },
                    ]}
                    onPress={() => setSearchQuery('')}
                    accessibilityRole="button"
                    accessibilityLabel="Clear search"
                    hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
                  >
                    <X size={ms(10)} color={neutral.inkMuted} />
                  </Pressable>
                )}
              </View>

              <Pressable
                style={({ pressed }) => [
                  styles.currentLocationBtn,
                  pressed && { opacity: 0.7 },
                ]}
                onPress={() => void useMyLocation()}
                accessibilityRole="button"
                accessibilityLabel="Use my current location"
              >
                <View style={styles.currentLocationLeft}>
                  <View style={styles.currentLocationIconBg}>
                    <NavigationIcon
                      size={ms(14)}
                      color={parentRamp.base}
                      style={{ transform: [{ rotate: '135deg' }] }}
                    />
                  </View>
                  <AppText style={styles.currentLocationText}>
                    Use my current location
                  </AppText>
                </View>
                <ChevronLeft size={ms(14)} color={parentRamp.base} style={{ transform: [{ rotate: '180deg' }] }} />
              </Pressable>
              {permissionError ? (
                <View style={styles.permissionErrorBlock}>
                  <AppText style={styles.permissionError}>{permissionError}</AppText>
                  <Pressable
                    onPress={() => void Linking.openSettings()}
                    accessibilityRole="button"
                    accessibilityLabel="Open device settings"
                    style={styles.settingsLink}
                  >
                    <AppText style={styles.settingsLinkText}>Open settings</AppText>
                  </Pressable>
                </View>
              ) : null}
            </View>

            <View style={styles.separator} />

<ScrollView style={styles.resultsList}>
              <AppText style={styles.resultsHeader}>
                {suggestionsLoading ? 'Searching…' : 'Search results'}
              </AppText>
              {manualError ? (
                <AppText style={styles.permissionError}>{manualError}</AppText>
              ) : null}
              {placesEnabled && suggestions.length > 0 ? (
                suggestions.map((item) => (
                  <Pressable
                    key={item.placeId}
                    style={({ pressed }) => [
                      styles.resultItem,
                      { backgroundColor: pressed ? neutral.surfaceAlt : 'transparent' },
                    ]}
                    onPress={() => void pickSuggestion(item)}
                  >
                    <View style={styles.resultIconBg}>
                      <NavigationIcon
                        size={ms(13)}
                        color={neutral.inkSubtle}
                        style={{ transform: [{ rotate: '135deg' }] }}
                      />
                    </View>
                    <View style={styles.resultTextContainer}>
                      <AppText style={styles.resultTitle}>{item.title}</AppText>
                      {item.subtitle ? (
                        <AppText style={styles.resultSubtitle}>
                          {item.subtitle}
                        </AppText>
                      ) : null}
                    </View>
                  </Pressable>
                ))
              ) : suggestionsLoading ? null : (
                <View style={styles.noResultsContainer}>
                  <AppText style={styles.noResultsText}>
                    {placesError && searchQuery.trim()
                      ? 'Search is unavailable right now. Check your connection and try again.'
                      : !placesEnabled
                        ? 'Search is unavailable right now. Use your current location or try again later.'
                        : searchQuery.trim()
                          ? 'No locations found. Try a different area.'
                          : 'Type an area or apartment name to search.'}
                  </AppText>
                  {placesError && searchQuery.trim() ? (
                    <Pressable
                      onPress={() => setPlacesRetry((n) => n + 1)}
                      accessibilityRole="button"
                      accessibilityLabel="Retry location search"
                      style={styles.settingsLink}
                    >
                      <AppText style={styles.settingsLinkText}>Try again</AppText>
                    </Pressable>
                  ) : null}
                </View>
              )}
            </ScrollView>
          </KeyboardAvoidingView>
        </Animated.View>
      )}

      {step === 'loader' && (
        <Animated.View style={[styles.loaderContainer, { opacity: loaderFade }]}>
          <LoaderMapPreview origin={loaderOrigin} />

          {/* Red balloon fixed at the map centre — the confirmed point — matching the pin-drop page. */}
          <View pointerEvents="none" style={styles.centrePin}>
            <View style={styles.pinLift}>
              <DeliveryBalloon />
            </View>
          </View>

          <View style={styles.loaderCardArea}>
            <Animated.View
              style={[
                styles.deliveringCard,
                {
                  opacity: cardOpacity,
                  transform: [{ translateY: cardTranslateY }],
                },
              ]}
            >
              <AppText style={styles.deliveringLabel}>Delivering to</AppText>
              <View style={styles.deliveringLocationRow}>
                <View style={styles.greenDot} />
                <AppText style={styles.deliveringTitle} numberOfLines={1}>
                  {selectedLocation.split(',')[0]}
                </AppText>
              </View>
              <AppText
                style={styles.deliveringAddress}
                numberOfLines={1}
                ellipsizeMode="tail"
              >
                {selectedLocation}
              </AppText>
            </Animated.View>
          </View>
        </Animated.View>
      )}

      <PreciseLocationSheet
        visible={accuracySheetVisible}
        onClose={() => {
          setAccuracySheetVisible(false);
          // Continue with the coarse fix — onboarding must not dead-end on "Approximate".
          setStep('loader');
        }}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  requestContainer: {
    flex: 1,
    paddingHorizontal: hs(24),
    paddingVertical: SPACE.SECTION,
    justifyContent: 'space-between',
    alignItems: 'center',
    position: 'relative',
  },
  topTextContent: { alignItems: 'center', zIndex: 10 },
  titleWrapper: { alignItems: 'center' },
  titleText: {
    fontWeight: '600',
    color: neutral.ink,
    fontSize: ms(24),
    textAlign: 'center',
    letterSpacing: -0.5,
    marginTop: SPACE.BLOCK,
  },
  titleTextAccent: {
    color: parentRamp.base,
  },
  graphicContainer: {
    flex: 1,
    width: '100%',
    maxWidth: hs(340),
    aspectRatio: 1,
    alignItems: 'center',
    justifyContent: 'center',
    marginVertical: vs(16),
  },
  graphicImage: { width: '100%', height: '100%' },
  bottomCTAs: { width: '100%', paddingBottom: vs(24), zIndex: 10 },
  allowBtn: {
    width: '100%',
    height: Math.max(44, vs(44)),
    borderRadius: ms(12),
    backgroundColor: parentRamp.base,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: parentRamp.base,
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.3,
    shadowRadius: 20,
    elevation: 6,
  },
  allowBtnText: {
    color: neutral.card,
    fontWeight: '600',
    fontSize: ms(14),
  },
  allowBtnDisabled: {
    opacity: 0.7,
  },
  primerCard: {
    backgroundColor: neutral.surface,
    borderWidth: 1,
    borderColor: neutral.border,
    borderRadius: ms(14),
    paddingHorizontal: hs(16),
    paddingVertical: vs(14),
    marginBottom: vs(16),
  },
  primerTitle: {
    fontSize: ms(13),
    fontWeight: '600',
    color: neutral.ink,
    marginBottom: vs(6),
  },
  primerBody: {
    fontSize: ms(11),
    lineHeight: ms(16),
    color: neutral.inkMuted,
  },
  primerFinePrint: {
    fontSize: ms(10),
    color: neutral.inkSubtle,
    textAlign: 'center',
    marginTop: vs(10),
  },
  manualBtn: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: hs(6),
    marginTop: vs(18),
  },
  manualBtnText: { fontSize: ms(12), fontWeight: '600', color: neutral.ink },
  permissionErrorBlock: {
    alignItems: 'center',
    marginTop: vs(8),
  },
  permissionError: {
    fontSize: ms(12),
    lineHeight: ms(17),
    color: semantic.danger,
    textAlign: 'center',
    paddingHorizontal: hs(8),
  },
  settingsLink: {
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: hs(12),
    marginTop: vs(4),
  },
  settingsLinkText: {
    fontSize: ms(13),
    fontWeight: '600',
    color: parentRamp.base,
    textDecorationLine: 'underline',
  },
  manualContainer: { flex: 1, backgroundColor: neutral.card },
  manualHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: hs(16),
    paddingBottom: vs(12),
    borderBottomWidth: 1,
    borderColor: neutral.border,
    gap: hs(12),
  },
  backBtn: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  manualHeaderTitle: { fontWeight: '600', fontSize: ms(14), color: neutral.ink },
  searchSection: { paddingHorizontal: hs(16), paddingVertical: vs(16) },
  searchInputContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: neutral.surface,
    borderWidth: 1,
    borderColor: neutral.border,
    borderRadius: ms(12),
    height: Math.max(44, vs(44)),
    paddingHorizontal: hs(14),
  },
  searchInputContainerFocused: {
    borderColor: parentRamp.base,
    backgroundColor: neutral.card,
  },
  searchIcon: { marginRight: hs(10) },
  searchInput: { ...SEARCH_FIELD, flex: 1, fontSize: ms(12), fontWeight: '600', color: neutral.ink },
  clearBtn: {
    width: ms(20),
    height: ms(20),
    borderRadius: ms(10),
    backgroundColor: neutral.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  currentLocationBtn: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: vs(14),
    marginTop: vs(8),
  },
  currentLocationLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(12),
  },
  currentLocationIconBg: {
    width: ms(32),
    height: ms(32),
    borderRadius: ms(16),
    backgroundColor: parentRamp.tint,
    alignItems: 'center',
    justifyContent: 'center',
  },
  currentLocationText: { fontSize: ms(13), fontWeight: '600', color: parentRamp.base },
  separator: {
    height: vs(8),
    backgroundColor: neutral.surface,
    borderTopWidth: 1,
    borderBottomWidth: 1,
    borderColor: neutral.border,
  },
  resultsList: {
    flex: 1,
    paddingHorizontal: hs(16),
    paddingTop: SPACE.BLOCK,
  },
resultsHeader: {
    fontSize: ms(12),
    color: neutral.inkSubtle,
    fontWeight: '600',
    marginBottom: SPACE.BLOCK,
    paddingHorizontal: hs(4),
  },
  resultItem: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: hs(14),
    paddingVertical: vs(12),
    paddingHorizontal: hs(8),
    borderRadius: ms(12),
  },
  resultIconBg: {
    width: ms(32),
    height: ms(32),
    borderRadius: ms(16),
    backgroundColor: neutral.surfaceAlt,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: vs(2),
  },
  resultTextContainer: { flex: 1 },
  resultTitle: {
    fontSize: ms(12),
    fontWeight: '600',
    color: neutral.ink,
    marginBottom: vs(2),
  },
  resultSubtitle: { fontSize: ms(10), color: neutral.inkSubtle, fontWeight: '600' },
  noResultsContainer: { alignItems: 'center', paddingVertical: vs(32) },
  noResultsText: { fontSize: ms(12), fontWeight: '600', color: neutral.inkSubtle },
  loaderContainer: {
    flex: 1,
    backgroundColor: neutral.surface,
    position: 'relative',
  },
  centrePin: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 5,
  },
  // Half the balloon height lifts the box so its bottom edge (the tip) sits on the map centre.
  pinLift: {
    width: ms(60),
    height: (ms(60) * 120) / 100,
    transform: [{ translateY: -((ms(60) * 120) / 100) / 2 }],
  },
  loaderCardArea: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    width: '100%',
    paddingHorizontal: hs(20),
    paddingBottom: SPACE.LIST_BOTTOM,
    zIndex: 10,
  },
  deliveringCard: {
    backgroundColor: neutral.card,
    paddingHorizontal: hs(20),
    paddingVertical: vs(20),
    borderRadius: ms(16),
    borderWidth: 1,
    borderColor: neutral.border,
    alignItems: 'center',
    maxWidth: hs(340),
    alignSelf: 'center',
    width: '100%',
    shadowColor: SHADOW_COLOR,
    shadowOffset: { width: 0, height: 12 },
    shadowOpacity: 0.08,
    shadowRadius: 36,
    elevation: 12,
  },
  deliveringLabel: {
    fontSize: ms(11),
    fontWeight: '600',
    color: neutral.inkSubtle,
  },
  deliveringLocationRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(6),
    marginTop: vs(10),
  },
  greenDot: {
    width: ms(8),
    height: ms(8),
    borderRadius: ms(4),
    backgroundColor: semantic.success,
  },
  deliveringTitle: {
    fontSize: ms(14),
    fontWeight: '600',
    color: neutral.ink,
    maxWidth: hs(240),
  },
  deliveringAddress: {
    fontSize: ms(10),
    fontWeight: '600',
    color: neutral.inkSubtle,
    marginTop: vs(4),
  },
});
