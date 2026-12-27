import React, { useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import { Check } from 'lucide-react-native';
import AppText from '@/components/AppText';
import { type CockpitPalette, CT_TYPE } from '../theme/tokens';
import { useCockpitColors } from '../theme/themeStore';
import { STAGE_STEPS, stageIndex, type DeliveryStage } from '../stage';
import { hs, ms, vs } from '@/utils/responsive';

interface Props {
  stage: DeliveryStage;
}

/** Five-step visual progress: Assigned → At Store → Picked Up → At Drop-off → Delivered. */
export function ProgressStepper({ stage }: Props) {
  const C = useCockpitColors();
  const styles = useMemo(() => makeStyles(C), [C]);
  const active = stageIndex(stage);
  return (
    <View style={styles.wrap}>
      {STAGE_STEPS.map((step, index) => {
        const done = index < active || (stage === 'delivered' && index <= active);
        const current = index === active && stage !== 'delivered';
        return (
          <View key={step.key} style={styles.step}>
            {index > 0 ? (
              <View style={[styles.connector, done || current ? styles.connectorOn : null]} />
            ) : (
              <View style={styles.connectorSpacer} />
            )}
            <View
              style={[
                styles.node,
                done ? styles.nodeDone : current ? styles.nodeCurrent : styles.nodeIdle,
              ]}
            >
              {done ? (
                <Check size={ms(12)} color={C.onBrand} strokeWidth={3} />
              ) : (
                <AppText style={[styles.num, current ? styles.numCurrent : null]}>{index + 1}</AppText>
              )}
            </View>
            <AppText
              style={[styles.label, done || current ? styles.labelOn : null]}
              numberOfLines={1}
            >
              {step.label}
            </AppText>
          </View>
        );
      })}
    </View>
  );
}

const makeStyles = (C: CockpitPalette) => StyleSheet.create({
  wrap: { flexDirection: 'row', alignItems: 'flex-start', paddingVertical: vs(4) },
  step: { flex: 1, alignItems: 'center', gap: vs(6) },
  connector: {
    position: 'absolute',
    top: ms(11),
    right: '50%',
    width: '100%',
    height: ms(2),
    backgroundColor: C.border,
  },
  connectorOn: { backgroundColor: C.success },
  connectorSpacer: { height: ms(2), marginTop: ms(10) },
  node: {
    width: ms(22),
    height: ms(22),
    borderRadius: ms(11),
    alignItems: 'center',
    justifyContent: 'center',
  },
  nodeDone: { backgroundColor: C.success },
  nodeCurrent: { backgroundColor: C.brand },
  nodeIdle: { backgroundColor: C.canvas },
  num: { ...CT_TYPE.micro, color: C.inkSubtle },
  numCurrent: { color: C.onBrand },
  label: { ...CT_TYPE.micro, color: C.inkSubtle, textAlign: 'center', paddingHorizontal: hs(2) },
  labelOn: { color: C.ink },
});
