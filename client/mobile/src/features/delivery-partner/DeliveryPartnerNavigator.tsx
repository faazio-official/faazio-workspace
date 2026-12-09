import React, { useEffect, useRef } from 'react';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { useAuthStore } from '@/state/authStore';
import { deliveryNavigationRef } from './navigationRef';
import { CockpitTabs } from '@/delivery/CockpitTabs';
import { OrderDetailsScreen } from '@/delivery/screens/OrderDetailsScreen';
import { ZoneMapScreen } from '@/delivery/screens/ZoneMapScreen';
import { PaymentQrScreen } from '@/delivery/screens/PaymentQrScreen';
import { PayoutScreen } from './screens/PayoutScreen';
import { NotificationsScreen } from './screens/NotificationsScreen';
import { PhoneEntryScreen } from './screens/PhoneEntryScreen';
import { OtpVerifyScreen } from './screens/OtpVerifyScreen';
import { RegistrationFormScreen } from './screens/RegistrationFormScreen';
import { SubmissionSuccessScreen } from './screens/SubmissionSuccessScreen';
import { AcceptRejectScreen } from './screens/AcceptRejectScreen';
import { RouteScreen } from './screens/RouteScreen';
import { ActiveCallScreen } from './screens/ActiveCallScreen';
import { EarningsDetailScreen } from './screens/EarningsDetailScreen';
import { EditProfileScreen } from './screens/EditProfileScreen';
import { SettingsScreen } from './screens/SettingsScreen';
import { SupportScreen } from './screens/SupportScreen';
import { FaceGateScreen } from '@/delivery/face/FaceGateScreen';
import { ShiftSlotsScreen } from '@/delivery/screens/ShiftSlotsScreen';
import { type DeliveryPartnerStackParamList } from './navigation';

const Stack = createNativeStackNavigator<DeliveryPartnerStackParamList>();

/** Isolated partner stack — never mounts a customer-app screen. */
export function DeliveryPartnerNavigator() {
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const hydrated = useAuthStore((s) => s.hydrated);
  const wasAuthenticated = useRef(isAuthenticated);

  // GatewayClient.recoverSession clears the Keychain + authStore when a rider's token is dead.
  // Return the partner app to phone entry instead of leaving it on a dashboard with no session.
  useEffect(() => {
    if (!hydrated) return;
    if (wasAuthenticated.current && !isAuthenticated) {
      if (deliveryNavigationRef.isReady()) {
        deliveryNavigationRef.reset({ index: 0, routes: [{ name: 'PhoneEntry' }] });
      }
      wasAuthenticated.current = false;
    } else {
      wasAuthenticated.current = isAuthenticated;
    }
  }, [hydrated, isAuthenticated]);

  return (
    <Stack.Navigator
      screenOptions={{ headerShown: false }}
      initialRouteName="PhoneEntry"
    >
      <Stack.Screen name="PhoneEntry" component={PhoneEntryScreen} />
      <Stack.Screen name="OtpVerify" component={OtpVerifyScreen} />
      <Stack.Screen name="Register" component={RegistrationFormScreen} />
      <Stack.Screen name="SubmissionSuccess" component={SubmissionSuccessScreen} />
      <Stack.Screen name="AcceptReject" component={AcceptRejectScreen} options={{ presentation: 'modal' }} />
      {/* Persistent rider cockpit (Feed · Pocket · More) with the live active-order HUD */}
      <Stack.Screen name="Main" component={CockpitTabs} />
      <Stack.Screen name="OrderDetails" component={OrderDetailsScreen} options={{ animation: 'slide_from_right' }} />
      <Stack.Screen name="Payouts" component={PayoutScreen} options={{ animation: 'slide_from_right' }} />
      <Stack.Screen name="ZoneMap" component={ZoneMapScreen} options={{ presentation: 'modal' }} />
      <Stack.Screen name="PaymentQr" component={PaymentQrScreen} options={{ animation: 'slide_from_bottom' }} />
      <Stack.Screen name="Notifications" component={NotificationsScreen} options={{ animation: 'slide_from_right' }} />
      <Stack.Screen name="Route" component={RouteScreen} options={{ animation: 'slide_from_right' }} />
      <Stack.Screen
        name="ActiveCall"
        component={ActiveCallScreen}
        options={{ animation: 'fade', gestureEnabled: false, presentation: 'fullScreenModal' }}
      />
      <Stack.Screen name="EarningsDetail" component={EarningsDetailScreen} options={{ animation: 'slide_from_right' }} />
      <Stack.Screen name="EditProfile" component={EditProfileScreen} options={{ animation: 'slide_from_right' }} />
      <Stack.Screen name="Settings" component={SettingsScreen} options={{ animation: 'slide_from_right' }} />
      <Stack.Screen name="Support" component={SupportScreen} options={{ animation: 'slide_from_right' }} />
      {/* Face gate: enrollment before the first cockpit, verification on every session and after
          an accepted offer. No gesture dismiss — the rider completes or retries the check. */}
      <Stack.Screen
        name="FaceGate"
        component={FaceGateScreen}
        options={{ animation: 'fade', gestureEnabled: false, contentStyle: { backgroundColor: '#F8F9FC' } }}
      />
      {/* Two-day hourly slot booking, reached from Feed and More in one tap. */}
      <Stack.Screen name="ShiftSlots" component={ShiftSlotsScreen} options={{ animation: 'slide_from_right' }} />
    </Stack.Navigator>
  );
}