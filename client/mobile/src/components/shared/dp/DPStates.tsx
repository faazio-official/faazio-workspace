import React, { useEffect, useMemo, useRef } from 'react';
import {
  AccessibilityInfo,
  Animated,
  StyleSheet,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { Inbox } from 'lucide-react-native';
import AppText from '@/components/AppText';
import { DP_TYPE, type DpTone } from '@/theme/deliveryTokens';
import { type CockpitPalette } from '@/delivery/theme/tokens';
import { useCockpitColors } from '@/delivery/theme/themeStore';
import { toneBg, toneFg } from '@/delivery/theme/dpTone';
import { hs, ms, vs } from '@/utils/responsive';
import { DPButton } from './DPButton';

interface DPEmptyStateProps {
  icon?: React.ReactNode;
  title: string;
  description?: string;
  actionLabel?: string;
  onAction?: () => void;
  tone?: DpTone;
  compact?: boolean;
}

export function DPEmptyState({
  icon,
  title,
  description,
  actionLabel,
  onAction,
  tone = 'brand',
  compact = false,
}: DPEmptyStateProps) {
  const C = useCockpitColors();
  const styles = useMemo(() => makeStyles(C), [C]);
  return (
    <View style={[styles.state, compact && styles.stateCompact]}>
      <View
        style={[
          styles.stateIcon,
          compact && styles.stateIconCompact,
          { backgroundColor: toneBg(C, tone) },
        ]}
      >
        {icon ?? (
          <Inbox
            size={compact ? ms(20) : ms(26)}
            color={toneFg(C, tone)}
            strokeWidth={1.8}
          />
        )}
      </View>
      <AppText style={styles.stateTitle}>{title}</AppText>
      {description ? <AppText style={styles.stateDescription}>{description}</AppText> : null}
      {actionLabel && onAction ? (
        <View style={styles.stateAction}>
          <DPButton label={actionLabel} onPress={onAction} variant="outline" size="sm" fullWidth={false} />
        </View>
      ) : null}
    </View>
  );
}

interface DPErrorStateProps {
  title?: string;
  description?: string;
  retryLabel?: string;
  onRetry: () => void;
}

export function DPErrorState({
  title = 'Something went wrong',
  description,
  retryLabel = 'Try again',
  onRetry,
}: DPErrorStateProps) {
  return (
    <DPEmptyState
      tone="danger"
      title={title}
      description={description}
      actionLabel={retryLabel}
      onAction={onRetry}
    />
  );
}

interface DPSkeletonProps {
  lines?: number;
  style?: StyleProp<ViewStyle>;
}

export function DPSkeleton({ lines = 3, style }: DPSkeletonProps) {
  const C = useCockpitColors();
  const styles = useMemo(() => makeStyles(C), [C]);
  const opacity = useRef(new Animated.Value(0.4)).current;

  useEffect(() => {
    let mounted = true;
    let animation: Animated.CompositeAnimation | undefined;
    void AccessibilityInfo.isReduceMotionEnabled().then((reduced) => {
      if (!mounted || reduced) {
        opacity.setValue(0.75);
        return;
      }
      animation = Animated.timing(opacity, {
        toValue: 0.75,
        duration: 480,
        useNativeDriver: true,
      });
      animation.start();
    });
    return () => {
      mounted = false;
      animation?.stop();
    };
  }, [opacity]);

  return (
    <View style={style}>
      {Array.from({ length: lines }).map((_, index) => (
        <Animated.View
          key={index}
          style={[styles.skeletonRow, { opacity, width: index === lines - 1 ? '62%' : '100%' }]}
        />
      ))}
    </View>
  );
}

const makeStyles = (C: CockpitPalette) =>
  StyleSheet.create({
    state: { alignItems: 'center', paddingVertical: vs(40), paddingHorizontal: hs(24) },
    stateCompact: { paddingVertical: vs(20), paddingHorizontal: hs(12) },
    stateIcon: {
      width: ms(64),
      height: ms(64),
      borderRadius: ms(32),
      alignItems: 'center',
      justifyContent: 'center',
      marginBottom: vs(16),
    },
    stateIconCompact: { width: ms(44), height: ms(44), borderRadius: ms(22), marginBottom: vs(8) },
    stateTitle: { ...DP_TYPE.label, color: C.ink, fontWeight: '500', textAlign: 'center' },
    stateDescription: {
      ...DP_TYPE.body,
      color: C.inkMuted,
      textAlign: 'center',
      marginTop: vs(8),
    },
    stateAction: { marginTop: vs(16) },
    skeletonRow: {
      height: vs(16),
      borderRadius: ms(8),
      backgroundColor: C.hudSoft,
      marginBottom: vs(8),
    },
  });
