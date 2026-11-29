import { useContext } from 'react';
import { BottomTabBarHeightContext } from '@react-navigation/bottom-tabs';
import { useChromeStore } from '@/state/chromeStore';

/**
 * Height a tab screen must reserve at the bottom so its last row is not hidden
 * under the floating hub tab capsule (`navigation/MainTabs` `HubTabBar`).
 *
 * The dock is an absolute transparent overlay so screen content scrolls behind
 * it; every tab screen therefore insets its own scroll tail / fixed footer.
 * Pushed screens have no tab navigator ancestor, so this returns `0` there and
 * the same presentational component can be reused from both places. A step that
 * hides the capsule (the bag, delivery-or-pickup) also gets `0` here, so it does
 * not reserve space for a bar that is not drawn.
 */
export function useTabBarClearance(): number {
  const height = useContext(BottomTabBarHeightContext) ?? 0;
  const bottomNavHidden = useChromeStore((s) => s.bottomNavHidden);
  return bottomNavHidden ? 0 : height;
}
