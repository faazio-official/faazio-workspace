import React from 'react';
import { StyleSheet, View } from 'react-native';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import type { DeliveryTabParamList } from '@/features/delivery-partner/navigation';
import { CockpitTabBar } from './Shell';
import { IncomingOfferHost } from './IncomingOfferHost';
import { FeedScreen } from './screens/FeedScreen';
import { PocketScreen } from './screens/PocketScreen';
import { GigsScreen } from './screens/GigsScreen';

const Tab = createBottomTabNavigator<DeliveryTabParamList>();

/**
 * The rider cockpit shell: three persistent destinations (Feed · Pocket · Gigs) behind one flat
 * bottom bar that also carries the live active-order HUD. It is hosted by the `Main` stack
 * screen so the bar stays mounted across tab switches, while trip, zone and account surfaces push
 * above it without the bar.
 */
export function CockpitTabs() {
  return (
    <View style={styles.root}>
      <Tab.Navigator
        tabBar={(props) => <CockpitTabBar {...props} />}
        screenOptions={{ headerShown: false, lazy: true }}
      >
        <Tab.Screen name="Feed" component={FeedScreen} />
        <Tab.Screen name="Pocket" component={PocketScreen} />
        <Tab.Screen name="Gigs" component={GigsScreen} />
      </Tab.Navigator>
      {/* Dispatch offers arrive anywhere in the tab shell; the sheet is the only global overlay. */}
      <IncomingOfferHost />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
});
