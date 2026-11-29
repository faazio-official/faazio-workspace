import React, { useCallback } from 'react';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import type { RootStackParamList } from '@/navigation/types';
import { PinLocationBody, type PinSelection } from '@/components/shared/PinLocationPicker';
import { useLocationStore } from '@/state/locationStore';

type Props = NativeStackScreenProps<RootStackParamList, 'PinLocation'>;

/**
 * Standalone delivery-point map, pushed from the Home header location chip. Rendering it as its own
 * screen (rather than an overlay over the feed) gives it a real back affordance and keeps the Home
 * tab's scroll/header state untouched while the user drops a pin.
 */
export function PinLocationScreen({ navigation }: Props) {
  const handleCancel = useCallback(() => navigation.goBack(), [navigation]);

  const handlePick = useCallback(
    ({ coordinates, address, place }: PinSelection) => {
      useLocationStore.getState().setActiveLocation({
        coordinates,
        address,
        place,
        source: 'pinned',
      });
      navigation.goBack();
    },
    [navigation],
  );

  return (
    <PinLocationBody
      initial={null}
      title="Pin your delivery point"
      onCancel={handleCancel}
      onPick={handlePick}
      variant="screen"
    />
  );
}

export default PinLocationScreen;
