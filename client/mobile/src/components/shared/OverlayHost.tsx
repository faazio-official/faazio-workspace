import React, { memo } from 'react';
import { StyleSheet, View } from 'react-native';
import { NavigationContext, NavigationRouteContext } from '@react-navigation/native';
import { useOverlayStore } from '@/state/overlayStore';
import { OverlayHostContext } from './overlayHostContext';

/**
 * Root overlay host — the single mount point for every sheet that would otherwise be a `<Modal>`.
 *
 * Rendered once, above the navigator, inside `SafeAreaProvider` (see `App.tsx`,
 * `src/DeliveryPartnerApp.tsx`, `src/SellerPartnerApp.tsx`). Each entry re-provides the navigation +
 * route context captured where the surface was opened, so portalled children that call
 * `useNavigation()` still resolve their own navigator instead of the root.
 *
 * Every entry is wrapped in its own absolute-fill layer, so two open surfaces stack (the later one on
 * top) instead of splitting the screen between them.
 */
const OverlayHost = memo(function OverlayHost() {
  const entries = useOverlayStore((s) => s.entries);
  const setEntry = useOverlayStore((s) => s.setEntry);

  return (
    <OverlayHostContext.Provider value={setEntry}>
      {entries.length === 0 ? null : (
        <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
          {entries.map((entry) => (
            <View key={entry.id} style={StyleSheet.absoluteFill} pointerEvents="box-none">
              <NavigationContext.Provider value={entry.navigation as never}>
                <NavigationRouteContext.Provider value={entry.route as never}>
                  {entry.node}
                </NavigationRouteContext.Provider>
              </NavigationContext.Provider>
            </View>
          ))}
        </View>
      )}
    </OverlayHostContext.Provider>
  );
});

export default OverlayHost;
