import React, {
  memo,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  View,
  Pressable,
  StyleSheet,
  Animated,
  PanResponder,
  ScrollView,
  BackHandler,
  useWindowDimensions,
} from 'react-native';
import { NavigationContext, NavigationRouteContext } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { hs, ms, vs } from '@/utils/responsive';
import { DURATION, EASE_ENTRANCE } from '@/theme/motion';
import { neutral } from '@/theme/brandTokens';
import { SHADOW_COLOR } from '@/theme/tokens';
import { useReducedMotion } from '@/hooks/useReducedMotion';
import { useOverlayMount } from './overlayHostContext';

interface SlideUpSheetProps {
  visible: boolean;
  onRequestClose: () => void;
  /** Optional fixed content rendered above the sheet children (e.g. a grab bar). */
  sheetTop?: ReactNode;
  /**
   * Drop the sheet's horizontal padding and stretch the body edge-to-edge, so
   * full-width list rows can own their own insets. Defaults to `true`.
   */
  padded?: boolean;
  children: ReactNode;
}

/**
 * Bottom sheet with a fading backdrop and a card that slides up from the
 * bottom. Enters on the entrance curve and leaves ~20% faster, with the
 * backdrop and card animating together (docs/UI_DESIGN_SYSTEM.md §3 Pass 9).
 * Drag the grab handle down to dismiss; the translation clamps at the resting
 * position and rubber-bands below it, so it respects its bounds.
 *
 * Renders through the root `OverlayHost` instead of RN `<Modal>`. A `<Modal>` mounts on its own
 * Fabric surface, and creating/tearing that surface down on every open/close was crashing the app
 * natively (`completeSurface` SIGSEGV on `mqt_v_js`, RN 0.86.3 — see docs/RUNBOOKS/TROUBLESHOOTING.md).
 * The overlay adds no surface: it paints into the existing root, so the crash path is never entered.
 */
const SlideUpSheet = memo(function SlideUpSheet({
  visible,
  onRequestClose,
  sheetTop,
  padded = true,
  children,
}: SlideUpSheetProps) {
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();
  const [rendered, setRendered] = useState(visible);
  const progress = useRef(new Animated.Value(0)).current;
  const panY = useRef(new Animated.Value(0)).current;
  const reduceMotion = useReducedMotion();
  const onRequestCloseRef = useRef(onRequestClose);
  onRequestCloseRef.current = onRequestClose;

  // The screen's own contexts, so portalled children keep resolving their navigator. Read straight
  // from the contexts (not `useNavigation`) so a sheet rendered outside a navigator cannot throw.
  const navigation = useContext(NavigationContext);
  const route = useContext(NavigationRouteContext);
  const navigationRef = useRef(navigation);
  navigationRef.current = navigation;
  const routeRef = useRef(route);
  routeRef.current = route;

  const overlayId = useId();
  const mount = useOverlayMount();

  const snapBack = () => {
    Animated.timing(panY, {
      toValue: 0,
      duration: reduceMotion ? 0 : DURATION.press,
      useNativeDriver: true,
      easing: EASE_ENTRANCE,
    }).start();
  };

  const panResponder = useRef(
    PanResponder.create({
      onMoveShouldSetPanResponder: (_, gesture) =>
        Math.abs(gesture.dy) > 6 && Math.abs(gesture.dy) > Math.abs(gesture.dx),
      onPanResponderMove: (_, gesture) => {
        // Never pull above the resting position; rubber-band upward past it.
        const dy = gesture.dy > 0 ? gesture.dy : gesture.dy * 0.15;
        panY.setValue(Math.max(0, dy));
      },
      onPanResponderRelease: (_, gesture) => {
        if (gesture.dy > 120 || gesture.vy > 1.2) {
          onRequestCloseRef.current();
        } else {
          snapBack();
        }
      },
      onPanResponderTerminate: snapBack,
    }),
  ).current;

  useEffect(() => {
    if (visible) {
      panY.setValue(0);
      setRendered(true);
    } else if (rendered) {
      Animated.timing(progress, {
        toValue: 0,
        duration: reduceMotion ? 0 : DURATION.exit,
        useNativeDriver: true,
        easing: EASE_ENTRANCE,
      }).start(() => setRendered(false));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  useEffect(() => {
    if (rendered) {
      Animated.timing(progress, {
        toValue: 1,
        duration: reduceMotion ? 0 : DURATION.enter,
        useNativeDriver: true,
        easing: EASE_ENTRANCE,
      }).start();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rendered]);

  // Android hardware back dismisses the sheet, as the `<Modal>` used to.
  useEffect(() => {
    if (!rendered) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      onRequestCloseRef.current();
      return true;
    });
    return () => sub.remove();
  }, [rendered]);

  const backdropOpacity = progress.interpolate({ inputRange: [0, 1], outputRange: [0, 1] });
  const cardTranslateY = progress.interpolate({ inputRange: [0, 1], outputRange: [320, 0] });

  const node = rendered ? (
    <View style={styles.root}>
      <Animated.View style={[StyleSheet.absoluteFill, styles.backdrop, { opacity: backdropOpacity }]}>
        <Pressable
          style={styles.backdropPress}
          onPress={onRequestClose}
          accessibilityRole="button"
          accessibilityLabel="Dismiss"
        />
      </Animated.View>

      <Animated.View
        style={[
          styles.sheet,
          padded ? null : styles.sheetFlush,
          {
            transform: [{ translateY: Animated.add(cardTranslateY, panY) }],
            paddingBottom: Math.max(insets.bottom, vs(16)),
            maxHeight: windowHeight * 0.85,
          },
        ]}
      >
        <View style={styles.handleArea} {...panResponder.panHandlers}>
          <View style={styles.grabber} />
        </View>
        {sheetTop}
        <ScrollView
          style={styles.body}
          contentContainerStyle={padded ? styles.bodyContent : styles.bodyContentFlush}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
        >
          {children}
        </ScrollView>
      </Animated.View>
    </View>
  ) : null;

  // Hand the sheet to the root host. Without a host (unit tests), render it right here.
  useEffect(() => {
    if (!mount) return;
    mount(overlayId, node, {
      navigation: navigationRef.current,
      route: routeRef.current,
    });
  }, [mount, overlayId, node]);

  // Drop the entry when this sheet goes away, so a stale node can never linger on screen.
  useEffect(() => {
    if (!mount) return;
    return () => mount(overlayId, null);
  }, [mount, overlayId]);

  return mount ? null : node;
});

export default SlideUpSheet;

const styles = StyleSheet.create({
  root: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  backdrop: {
    backgroundColor: 'rgba(15, 23, 42, 0.45)',
  },
  backdropPress: {
    flex: 1,
  },
  sheet: {
    backgroundColor: neutral.card,
    borderTopLeftRadius: ms(28),
    borderTopRightRadius: ms(28),
    paddingHorizontal: hs(24),
    paddingTop: vs(10),
    alignItems: 'center',
    shadowColor: SHADOW_COLOR,
    shadowOffset: { width: 0, height: -12 },
    shadowOpacity: 0.15,
    shadowRadius: 24,
    elevation: 8,
  },
  /** Edge-to-edge variant: rows own their horizontal inset. */
  sheetFlush: {
    paddingHorizontal: 0,
  },
  handleArea: {
    alignSelf: 'stretch',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: vs(8),
  },
  grabber: {
    width: 40,
    height: 4,
    borderRadius: 2,
    backgroundColor: neutral.border,
  },
  body: {
    alignSelf: 'stretch',
  },
  bodyContent: {
    alignItems: 'center',
    paddingBottom: vs(8),
  },
  bodyContentFlush: {
    alignItems: 'stretch',
    paddingBottom: vs(8),
  },
});
