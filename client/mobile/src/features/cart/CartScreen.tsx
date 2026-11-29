import React, { useCallback, useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import CartView from '@/features/cart/CartView';
import { useCartStore, type CartItem } from '@/state/cartStore';
import { inScope, scopeItems, type CartScope } from '@/utils/cartScope';
import type { RootStackParamList } from '@/navigation/types';

type Props = NativeStackScreenProps<RootStackParamList, 'Cart'>;

/**
 * Central "Your Cart" checkout page. Pushed on the root stack from any sub-app
 * or tab so the back arrow (`onBack`) naturally returns to the previous screen.
 * Renders the shared CartView (BAG -> ADDRESS -> PAYMENT -> RECEIPT wizard).
 *
 * Every entry is scoped: the main-app pill opens the common cart, a sector pill
 * opens that vertical's lines, and a vendor-page pill opens that vendor's lines
 * only. `restaurantId` is the older food-restaurant scope and stays supported.
 */
export function CartScreen({ navigation, route }: Props) {
  const { restaurantId, restaurantName, couponCode, app, storeId } = route.params ?? {};
  const allItems = useCartStore((s) => s.cart);
  const storeUpdateQuantity = useCartStore((s) => s.updateQuantity);
  const replaceCart = useCartStore((s) => s.replaceCart);
  const clearScope = useCartStore((s) => s.clearScope);
  const removeFromCart = useCartStore((s) => s.removeFromCart);
  const insets = useSafeAreaInsets();

  const scope = useMemo<CartScope>(
    () => ({ app, storeId: storeId ?? restaurantId }),
    [app, storeId, restaurantId],
  );
  const scoped = Boolean(scope.app || scope.storeId);

  // Scoped mode shows only that vertical's / vendor's lines; the common cart
  // (no params) shows every line.
  const cartItems = useMemo(
    () => (scoped ? scopeItems(allItems, scope) : allItems),
    [allItems, scope, scoped],
  );

  // Scope-aware write-back: in scoped mode only the scoped slice is replaced,
  // so checkout/clear can never wipe other vendors' or other apps' items.
  const setCartItems = useCallback(
    (action: CartItem[] | ((prev: CartItem[]) => CartItem[])) => {
      const prevAll = useCartStore.getState().cart;
      if (!scoped) {
        const next = typeof action === 'function' ? action(prevAll) : action;
        replaceCart(next);
        return;
      }
      const prevScoped = prevAll.filter((i) => inScope(i, scope));
      const nextScoped = typeof action === 'function' ? action(prevScoped) : action;
      const others = prevAll.filter((i) => !inScope(i, scope));
      replaceCart([...others, ...nextScoped]);
    },
    [replaceCart, scope, scoped],
  );

  const handleClearScoped = useCallback(() => {
    if (scoped) void clearScope(scope);
  }, [clearScope, scope, scoped]);

  const handleGoToHub = useCallback(() => {
    navigation.navigate('MainTabs', { screen: 'Home' });
  }, [navigation]);

  const handleTrackOrder = useCallback(
    (orderId: string) => {
      navigation.navigate('MyOrders', { highlightOrderId: orderId });
    },
    [navigation],
  );

  return (
    <View style={styles.container}>
      <CartView
        contentInset={insets.top}
        cartItems={cartItems}
        setCartItems={setCartItems}
        updateCartQuantity={storeUpdateQuantity}
        setActiveTab={() => {}}
        onBack={() => navigation.goBack()}
        onGoToHub={handleGoToHub}
        onTrackOrder={handleTrackOrder}
        restaurantName={restaurantName}
        initialCouponCode={couponCode}
        onClearItems={
          scoped ? handleClearScoped : () => { void useCartStore.getState().clearCart(); }
        }
        onDeleteItem={removeFromCart}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#FFFFFF' },
});
