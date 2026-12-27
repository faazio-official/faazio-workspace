import React, { useEffect, useMemo } from 'react';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useCallStore } from '@/state/callStore';
import { useCockpitColors } from '@/delivery/theme/themeStore';
import { CallSurface, type CallSurfaceColors } from '@/features/call/CallSurface';
import type { DeliveryPartnerStackParamList } from '../navigation';
import {
  acceptIncomingCall,
  currentCallId,
  declineIncomingCall,
  dismissCall,
  endActiveCall,
  routeToBluetooth,
  switchCallToPstn,
  toggleMute,
  toggleSpeaker,
} from '../calling/callController';

const OPEN_PHASES = new Set(['connecting', 'ringing', 'active', 'ending']);

type Props = NativeStackScreenProps<DeliveryPartnerStackParamList, 'ActiveCall'>;

/**
 * Delivery full-screen call surface. All call logic is shared with the customer app; this screen
 * only supplies the delivery theme and navigation.
 */
export function ActiveCallScreen({ navigation }: Props) {
  const C = useCockpitColors();
  const colors = useMemo<CallSurfaceColors>(
    () => ({
      surface: C.surface,
      card: C.card,
      border: C.border,
      ink: C.ink,
      inkMuted: C.inkMuted,
      brand: C.brand,
      brandTint: C.brandTint,
      onBrand: C.onBrand,
      danger: C.danger,
      warning: C.warning,
      warningTint: C.warningTint,
      radius: C.radius,
      touchMin: C.touch.min,
    }),
    [C],
  );
  const phase = useCallStore((s) => s.phase);
  const call = useCallStore((s) => s.call);
  const orderId = useCallStore((s) => s.orderId);
  const peerLabel = useCallStore((s) => s.peerLabel);
  const connectedAt = useCallStore((s) => s.connectedAt);
  const muted = useCallStore((s) => s.muted);
  const speaker = useCallStore((s) => s.speaker);
  const audioRoute = useCallStore((s) => s.audioRoute);
  const bluetoothAvailable = useCallStore((s) => s.bluetoothAvailable);
  const incoming = useCallStore((s) => s.incoming);
  const reconnecting = useCallStore((s) => s.reconnecting);
  const fallbackPrompt = useCallStore((s) => s.fallbackPrompt);
  const notice = useCallStore((s) => s.notice);
  const error = useCallStore((s) => s.error);

  // Hardware back (or a swipe that slips through) must end the call, not abandon it with no UI.
  useEffect(
    () =>
      navigation.addListener('beforeRemove', (event) => {
        if (!OPEN_PHASES.has(useCallStore.getState().phase)) return;
        event.preventDefault();
        void dismissCall('back').finally(() => {
          navigation.dispatch(event.data.action);
        });
      }),
    [navigation],
  );

  const finish = () => {
    void dismissCall('done').finally(() => navigation.goBack());
  };

  const onEnd = () => {
    const callId = currentCallId();
    if (!callId) {
      finish();
      return;
    }
    if (incoming && (phase === 'ringing' || phase === 'connecting')) {
      void declineIncomingCall(callId);
    } else {
      void endActiveCall('ended');
    }
  };

  const onAccept = () => {
    const callId = currentCallId();
    if (callId) void acceptIncomingCall(callId);
  };

  return (
    <CallSurface
      colors={colors}
      peerLabel={peerLabel}
      orderId={orderId}
      subtitle="Delivery call"
      phase={phase}
      mode={call?.mode}
      connectedAt={connectedAt}
      muted={muted}
      speaker={speaker}
      audioRoute={audioRoute}
      bluetoothAvailable={bluetoothAvailable}
      incoming={incoming}
      reconnecting={reconnecting}
      fallbackPrompt={fallbackPrompt}
      notice={notice}
      error={error}
      onAccept={onAccept}
      onDecline={onEnd}
      onEnd={onEnd}
      onDone={finish}
      onToggleMute={() => void toggleMute()}
      onToggleSpeaker={() => void toggleSpeaker()}
      onBluetooth={() => void routeToBluetooth()}
      onPhoneLine={() => void switchCallToPstn()}
    />
  );
}
