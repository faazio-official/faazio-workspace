import React, {
  memo,
  useContext,
  useEffect,
  useId,
  useRef,
  type ReactNode,
} from 'react';
import { Animated, BackHandler, StyleSheet, View } from 'react-native';
import { NavigationContext, NavigationRouteContext } from '@react-navigation/native';
import { DURATION, EASE_ENTRANCE } from '@/theme/motion';
import { useReducedMotion } from '@/hooks/useReducedMotion';
import { useOverlayMount } from './overlayHostContext';

interface OverlaySurfaceProps {
  /** Mounts (and keeps) the content while true. */
  visible: boolean;
  /** Android hardware back. When omitted, back is not intercepted. */
  onRequestClose?: () => void;
  /** Fade the surface in on mount (popovers / dialogs). Off for sheets that animate themselves. */
  fade?: boolean;
  /** Wrapper layout. Defaults to covering the root exactly. */
  style?: View['props']['style'];
  children: ReactNode;
}

/**
 * Generic in-tree overlay surface — the replacement for RN `<Modal>` wherever a component only needs
 * "paint above everything, in the same root".
 *
 * A `<Modal>` mounts its own Fabric surface; creating and tearing that surface down repeatedly
 * crashes RN 0.86.3 natively (`completeSurface` SIGSEGV on `mqt_v_js` — see
 * docs/RUNBOOKS/TROUBLESHOOTING.md). This renders into the single root `OverlayHost` instead, so no
 * surface is created and the crash path is never entered.
 *
 * The navigation/route context of the opening screen is captured and re-provided, so a portalled
 * child that calls `useNavigation()` still resolves its own navigator rather than throwing.
 *
 * With no `OverlayHost` in the tree (unit tests), the surface renders inline rather than vanishing.
 */
const OverlaySurface = memo(function OverlaySurface({
  visible,
  onRequestClose,
  fade = true,
  style,
  children,
}: OverlaySurfaceProps) {
  const navigation = useContext(NavigationContext);
  const route = useContext(NavigationRouteContext);
  const navigationRef = useRef(navigation);
  navigationRef.current = navigation;
  const routeRef = useRef(route);
  routeRef.current = route;
  const closeRef = useRef(onRequestClose);
  closeRef.current = onRequestClose;

  const reduceMotion = useReducedMotion();
  const opacity = useRef(new Animated.Value(fade ? 0 : 1)).current;
  const mount = useOverlayMount();
  const overlayId = useId();

  useEffect(() => {
    if (!visible || !fade) return;
    Animated.timing(opacity, {
      toValue: 1,
      duration: reduceMotion ? 0 : DURATION.menu,
      useNativeDriver: true,
      easing: EASE_ENTRANCE,
    }).start();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, fade]);

  // Android hardware back dismisses the surface, as the `<Modal>` used to.
  useEffect(() => {
    if (!visible || !onRequestClose) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      closeRef.current?.();
      return true;
    });
    return () => sub.remove();
  }, [visible, onRequestClose]);

  const node = visible ? (
    <Animated.View style={[style ?? StyleSheet.absoluteFill, { opacity }]}>{children}</Animated.View>
  ) : null;

  // Hand the content to the root host. Without a host, render it right here.
  useEffect(() => {
    if (!mount) return;
    mount(overlayId, node, {
      navigation: navigationRef.current,
      route: routeRef.current,
    });
  }, [mount, overlayId, node]);

  // Drop the entry when this surface goes away, so a stale node can never linger on screen.
  useEffect(() => {
    if (!mount) return;
    return () => mount(overlayId, null);
  }, [mount, overlayId]);

  return mount ? null : node;
});

export default OverlaySurface;
