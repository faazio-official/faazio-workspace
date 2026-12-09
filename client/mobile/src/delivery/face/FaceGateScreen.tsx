import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Linking, Pressable, StyleSheet, View } from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import Svg, { Ellipse } from 'react-native-svg';
import {
  Camera,
  useCameraDevice,
  useCameraPermission,
  useFrameProcessor,
} from 'react-native-vision-camera';
import {
  useFaceDetector,
  type FrameFaceDetectionOptions,
} from 'react-native-vision-camera-face-detector';
import { useRunOnJS, useSharedValue } from 'react-native-worklets-core';
import AppText from '@/components/AppText';
import { COCKPIT } from '@/delivery/theme/tokens';
import { gateway, GatewayHttpError } from '@/services/api/GatewayClient';
import type { DeliveryPartnerStackParamList } from '@/features/delivery-partner/navigation';
import { leaveFaceGate, openFaceGate } from './faceGate';
import { embeddingFromTensor, frameToTensor } from './embedding';
import { simulationEmbedding } from './simulation';

type Props = NativeStackScreenProps<DeliveryPartnerStackParamList, 'FaceGate'>;

type Stage = 'guide' | 'scanning' | 'checking' | 'blocked';

const DETECTOR_OPTIONS: FrameFaceDetectionOptions = {
  performanceMode: 'fast',
  landmarkMode: 'none',
  contourMode: 'none',
  classificationMode: 'all',
  trackingEnabled: false,
  cameraFacing: 'front',
  autoMode: false,
};

/** Blink liveness thresholds: eyes clearly shut, then clearly open again. */
const EYE_SHUT = 0.25;
const EYE_OPEN = 0.7;

function isPreviewBuild(): boolean {
  return Boolean((globalThis as { __FAZIO_DELIVERY_PREVIEW__?: unknown }).__FAZIO_DELIVERY_PREVIEW__);
}

/**
 * The rider face gate.
 *
 * REGISTER enrolls the rider's first reference embedding and is the only way into the cockpit when
 * none exists. VERIFY re-checks the enrolled rider on every session, and again after an offer is
 * accepted, before the trip opens. Both modes end in `POST /delivery/face/(register|verify)` with a
 * 192-float MobileFaceNet embedding computed on the device from the live camera frame.
 */
export function FaceGateScreen({ navigation, route }: Props) {
  const { mode, origin, orderId } = route.params;
  const [stage, setStage] = useState<Stage>('guide');
  const [faceVisible, setFaceVisible] = useState(false);
  const [guide, setGuide] = useState(`Centre your face inside the oval`);
  const [error, setError] = useState<string | null>(null);
  const [locked, setLocked] = useState(false);

  const device = useCameraDevice('front');
  const { hasPermission, requestPermission } = useCameraPermission();
  const detector = useFaceDetector(DETECTOR_OPTIONS);

  const closedSeen = useRef(false);
  const submitting = useRef(false);
  const eyesShut = useSharedValue(false);
  const capture = useSharedValue(false);
  const preview = isPreviewBuild();

  useEffect(() => {
    if (hasPermission) return;
    void requestPermission();
  }, [hasPermission, requestPermission]);

  // The server owns device-of-record state: a rider who already enrolled never sees REGISTER
  // again, and a rider without a reference is never asked to verify nothing.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const status = await gateway.getDeliveryFaceStatus();
        if (cancelled) return;
        if (status.registered !== (mode === 'VERIFY')) {
          navigation.setParams({ mode: status.registered ? 'VERIFY' : 'REGISTER' });
        }
      } catch {
        // The gate falls back to the mode the caller asked for; the submit still decides.
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const finish = useCallback(
    (message: string) => {
      setStage('checking');
      setGuide(message);
      setLocked(true);
      setTimeout(() => leaveFaceGate(navigation, origin, orderId), 700);
    },
    [navigation, orderId, origin],
  );

  const submitEmbedding = useCallback(
    async (embedding: number[]) => {
      if (submitting.current) return;
      submitting.current = true;
      setStage('checking');
      try {
        if (mode === 'REGISTER') {
          await gateway.registerDeliveryFace(embedding);
          finish('Face enrolled — unlocking Faazio');
        } else {
          const result = await gateway.verifyDeliveryFace(embedding);
          if (!result.verified) {
            setError(
              `This does not match the face enrolled on your account (match ${Math.round(
                result.similarity * 100,
              )}%). Try again in better light.`,
            );
            setLocked(false);
            setStage('scanning');
            submitting.current = false;
            closedSeen.current = false;
            return;
          }
          finish('Verified — unlocking Faazio');
        }
      } catch (err) {
        submitting.current = false;
        setLocked(false);
        setStage('scanning');
        if (err instanceof GatewayHttpError && err.status === 403) {
          setError('This does not match the face enrolled on your account.');
        } else if (err instanceof GatewayHttpError && err.status === 409) {
          // Already enrolled elsewhere (e.g. another device): fall through to verification.
          openFaceGate(navigation, 'VERIFY', origin, orderId);
        } else {
          setError(err instanceof Error ? err.message : 'Could not check your face. Try again.');
        }
      }
    },
    [finish, mode, navigation, orderId, origin],
  );

  const runInference = useCallback(
    async (buffer: ArrayBuffer, width: number, height: number) => {
      try {
        const tensor = frameToTensor(buffer, width, height);
        await submitEmbedding(await embeddingFromTensor(tensor));
      } catch (err) {
        submitting.current = false;
        setLocked(false);
        setStage('scanning');
        setError(err instanceof Error ? err.message : 'Could not read the camera frame.');
      }
    },
    [submitEmbedding],
  );

  const onFaceSignal = useRunOnJS(
    (single: boolean, eyesOpen: boolean) => {
      setFaceVisible(single);
      if (!single) {
        setGuide('Show one face, straight on');
        closedSeen.current = false;
        return;
      }
      if (!eyesOpen) {
        closedSeen.current = true;
        eyesShut.value = true;
        setGuide('Now open your eyes');
        return;
      }
      if (closedSeen.current && !locked && !submitting.current) {
        setLocked(true);
        setGuide('Hold still — checking');
        capture.value = true;
      } else if (!locked) {
        setGuide('Blink once to confirm you are here');
      }
    },
    [capture, eyesShut, locked],
  );

  const onFrame = useRunOnJS(
    (buffer: ArrayBuffer, width: number, height: number) => {
      void runInference(buffer, width, height);
    },
    [runInference],
  );

  const frameProcessor = useFrameProcessor(
    (frame) => {
      'worklet';
      const faces = detector.detectFaces(frame);
      if (faces.length !== 1) {
        onFaceSignal(false, false);
        return;
      }
      const face = faces[0];
      const eye = Math.min(
        face.leftEyeOpenProbability ?? 1,
        face.rightEyeOpenProbability ?? 1,
      );
      onFaceSignal(true, eye > (eyesShut.value ? EYE_OPEN : 0.5));
      if (capture.value) {
        capture.value = false;
        onFrame(frame.toArrayBuffer(), frame.width, frame.height);
      }
    },
    [detector, onFaceSignal, onFrame, capture, eyesShut],
  );

  const startPreviewSimulation = useCallback(() => {
    setLocked(true);
    setStage('checking');
    setGuide(mode === 'REGISTER' ? 'Preview: enrolling reference face' : 'Preview: matching identity');
    void submitEmbedding(simulationEmbedding('match'));
  }, [mode, submitEmbedding]);

  const startPreviewMismatch = useCallback(() => {
    setLocked(true);
    setStage('checking');
    setGuide('Preview: mismatched identity');
    void submitEmbedding(simulationEmbedding('mismatch'));
  }, [submitEmbedding]);

  const ringColor = locked ? COCKPIT.success : COCKPIT.brand;
  const title = mode === 'REGISTER' ? 'Enroll your face' : 'Verify it is you';
  const subtitle =
    mode === 'REGISTER'
      ? 'One-time enrollment so only you can run deliveries on this account.'
      : origin === 'ORDER_ACCEPT'
        ? 'One quick check before this trip unlocks.'
        : 'Every session starts with a quick check.';

  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <AppText style={styles.eyebrow}>FACE GATE</AppText>
        <AppText style={styles.title}>{title}</AppText>
        <AppText style={styles.subtitle}>{subtitle}</AppText>
      </View>

      {stage === 'guide' ? (
        <GuidanceCard
          onStart={() => {
            setError(null);
            setStage('scanning');
          }}
          preview={preview}
          onSimulate={startPreviewSimulation}
        />
      ) : (
        <View style={styles.scanArea}>
          <View style={styles.cameraFrame}>
            {hasPermission && device ? (
              <Camera
                style={StyleSheet.absoluteFill}
                device={device}
                isActive={stage === 'scanning'}
                frameProcessor={frameProcessor}
                pixelFormat="rgb"
                fps={30}
              />
            ) : (
              <View style={styles.cameraOffline}>
                <AppText style={styles.cameraOfflineTitle}>Camera unavailable</AppText>
                <AppText style={styles.cameraOfflineBody}>
                  {hasPermission
                    ? 'This device has no front camera that Faazio can open.'
                    : 'Faazio needs camera access to check your face.'}
                </AppText>
                {!hasPermission ? (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => {
                      void requestPermission();
                      if (!hasPermission) void Linking.openSettings();
                    }}
                    style={styles.secondaryCta}
                  >
                    <AppText style={styles.secondaryCtaText}>Open settings</AppText>
                  </Pressable>
                ) : null}
              </View>
            )}
            <Svg pointerEvents="none" style={StyleSheet.absoluteFill} viewBox="0 0 300 400">
              <Ellipse
                cx={150}
                cy={200}
                rx={104}
                ry={138}
                stroke={ringColor}
                strokeWidth={4}
                strokeDasharray={locked ? undefined : '14 10'}
                fill="none"
              />
            </Svg>
          </View>

          <View style={[styles.statusPill, locked && styles.statusPillLocked]}>
            {stage === 'checking' ? (
              <ActivityIndicator size="small" color={COCKPIT.success} />
            ) : (
              <View
                style={[
                  styles.statusDot,
                  { backgroundColor: faceVisible ? COCKPIT.brand : COCKPIT.inkMuted },
                ]}
              />
            )}
            <AppText style={[styles.statusText, locked && styles.statusTextLocked]}>{guide}</AppText>
          </View>

          {error ? <AppText style={styles.error}>{error}</AppText> : null}

          {preview ? (
            <View style={styles.simBar}>
              <AppText style={styles.simLabel}>PREVIEW CONTROLS</AppText>
              <View style={styles.simRow}>
                <Pressable
                  accessibilityRole="button"
                  onPress={startPreviewSimulation}
                  style={[styles.simButton, styles.simButtonPrimary]}
                >
                  <AppText style={styles.simButtonPrimaryText}>
                    {mode === 'REGISTER' ? 'Preview: Simulate Enroll' : 'Preview: Simulate Match'}
                  </AppText>
                </Pressable>
                {mode === 'VERIFY' ? (
                  <Pressable
                    accessibilityRole="button"
                    onPress={startPreviewMismatch}
                    style={styles.simButton}
                  >
                    <AppText style={styles.simButtonText}>Simulate Mismatch (403)</AppText>
                  </Pressable>
                ) : null}
              </View>
              <AppText style={styles.simHint}>
                In-memory preview gateway only — answer decided locally, no server call.
              </AppText>
            </View>
          ) : null}
        </View>
      )}
    </View>
  );
}

function GuidanceCard({
  onStart,
  preview,
  onSimulate,
}: {
  onStart: () => void;
  preview: boolean;
  onSimulate: () => void;
}) {
  return (
    <View style={styles.guideWrap}>
      <View style={[styles.guideCard, styles.guideCardDo]}>
        <AppText style={[styles.guideHeading, { color: COCKPIT.success }]}>DO</AppText>
        {[
          'Remove helmet, cap, mask & sunglasses',
          'Centre your face inside the oval in clear light',
          'Blink naturally once when prompted',
        ].map((line) => (
          <View key={line} style={styles.guideRow}>
            <View style={[styles.guideBullet, { backgroundColor: COCKPIT.success }]} />
            <AppText style={styles.guideText}>{line}</AppText>
          </View>
        ))}
      </View>

      <View style={[styles.guideCard, styles.guideCardDont]}>
        <AppText style={[styles.guideHeading, { color: COCKPIT.danger }]}>DON&apos;T</AppText>
        {[
          'Do not scan in dark areas or bright backlight',
          'Do not hold up a photo or phone screen',
          'Do not share your account or device with another rider',
        ].map((line) => (
          <View key={line} style={styles.guideRow}>
            <View style={[styles.guideBullet, { backgroundColor: COCKPIT.danger }]} />
            <AppText style={styles.guideText}>{line}</AppText>
          </View>
        ))}
      </View>

      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Start face scan"
        onPress={onStart}
        style={styles.primaryCta}
      >
        <AppText style={styles.primaryCtaText}>Start Face Scan</AppText>
      </Pressable>

      {preview ? (
        <Pressable accessibilityRole="button" onPress={onSimulate} style={styles.previewLink}>
          <AppText style={styles.previewLinkText}>Preview: simulate a scan</AppText>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: COCKPIT.canvas, paddingTop: 56, paddingHorizontal: 20 },
  header: { marginBottom: 18 },
  eyebrow: { fontSize: 11, letterSpacing: 1.4, color: COCKPIT.inkMuted, fontWeight: '600' },
  title: { fontSize: 26, fontWeight: '700', color: COCKPIT.ink, marginTop: 6 },
  subtitle: { fontSize: 14, color: COCKPIT.inkMuted, marginTop: 6, lineHeight: 20 },
  guideWrap: { gap: 14 },
  guideCard: {
    backgroundColor: COCKPIT.card,
    borderRadius: 18,
    padding: 16,
    borderWidth: 1,
    gap: 10,
  },
  guideCardDo: { borderColor: 'rgba(22,163,74,0.28)' },
  guideCardDont: { borderColor: 'rgba(220,38,38,0.22)' },
  guideHeading: { fontSize: 12, fontWeight: '800', letterSpacing: 1.2 },
  guideRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  guideBullet: { width: 6, height: 6, borderRadius: 3, marginTop: 7 },
  guideText: { flex: 1, fontSize: 14, lineHeight: 20, color: COCKPIT.ink },
  primaryCta: {
    marginTop: 6,
    backgroundColor: COCKPIT.brand,
    borderRadius: 16,
    paddingVertical: 16,
    alignItems: 'center',
  },
  primaryCtaText: { color: '#FFFFFF', fontSize: 16, fontWeight: '700' },
  previewLink: { alignItems: 'center', paddingVertical: 10 },
  previewLinkText: { color: COCKPIT.inkMuted, fontSize: 13, fontWeight: '600' },
  scanArea: { flex: 1, gap: 14 },
  cameraFrame: {
    flex: 1,
    borderRadius: 24,
    overflow: 'hidden',
    backgroundColor: '#0B1220',
  },
  cameraOffline: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 28,
    gap: 8,
  },
  cameraOfflineTitle: { color: '#FFFFFF', fontSize: 16, fontWeight: '700' },
  cameraOfflineBody: { color: 'rgba(255,255,255,0.72)', fontSize: 13, textAlign: 'center', lineHeight: 19 },
  secondaryCta: {
    marginTop: 10,
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.4)',
  },
  secondaryCtaText: { color: '#FFFFFF', fontSize: 14, fontWeight: '600' },
  statusPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    alignSelf: 'center',
    backgroundColor: COCKPIT.card,
    borderRadius: 999,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderWidth: 1,
    borderColor: COCKPIT.border,
  },
  statusPillLocked: { borderColor: 'rgba(22,163,74,0.4)', backgroundColor: 'rgba(22,163,74,0.08)' },
  statusDot: { width: 8, height: 8, borderRadius: 4 },
  statusText: { fontSize: 13, fontWeight: '600', color: COCKPIT.inkMuted },
  statusTextLocked: { color: COCKPIT.success },
  error: { color: COCKPIT.danger, fontSize: 13, textAlign: 'center', lineHeight: 19 },
  simBar: {
    backgroundColor: COCKPIT.card,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: COCKPIT.border,
    padding: 12,
    gap: 10,
    marginBottom: 18,
  },
  simLabel: { fontSize: 10, letterSpacing: 1.2, fontWeight: '700', color: COCKPIT.inkMuted },
  simRow: { flexDirection: 'row', gap: 8 },
  simButton: {
    flex: 1,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COCKPIT.border,
    paddingVertical: 11,
    alignItems: 'center',
  },
  simButtonPrimary: { backgroundColor: COCKPIT.brand, borderColor: COCKPIT.brand },
  simButtonText: { color: COCKPIT.ink, fontSize: 13, fontWeight: '600' },
  simButtonPrimaryText: { color: '#FFFFFF', fontSize: 13, fontWeight: '700' },
  simHint: { fontSize: 11, color: COCKPIT.inkMuted, lineHeight: 16 },
});
