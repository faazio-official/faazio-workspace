import React, { useCallback, useEffect, useRef, useState } from 'react';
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
import {
  alignedFaceTensor,
  embeddingFromTensor,
  frameQualityHint,
  LIVENESS_THRESHOLD,
  runLivenessCheck,
  type FaceBox,
} from './embedding';
import { simulationAllowed, simulationEmbedding } from './simulation';

type Props = NativeStackScreenProps<DeliveryPartnerStackParamList, 'FaceGate'>;

type Stage = 'guide' | 'scanning' | 'checking' | 'blocked';
type Pose = 'FRONT' | 'LEFT' | 'RIGHT';
type ChallengeType = 'BLINK' | 'TURN_LEFT' | 'TURN_RIGHT';

/**
 * 0241: occlusion checks and the landmark/classification modes the detector runs, so the crop can
 * be aligned on the real eye line and a turned head can be recognised as the challenge instead of
 * being rejected as "not one face".
 */
const DETECTOR_OPTIONS: FrameFaceDetectionOptions = {
  performanceMode: 'accurate',
  landmarkMode: 'all',
  contourMode: 'none',
  classificationMode: 'all',
  trackingEnabled: false,
  cameraFacing: 'front',
  autoMode: false,
};

/** Blink liveness thresholds: eyes clearly shut, then clearly open again. */
const EYE_SHUT = 0.25;
const EYE_OPEN = 0.7;
/** Head-turn yaw thresholds (radians) that satisfy TURN_LEFT / TURN_RIGHT. */
const YAW_TURN = 0.35;

const POSES: Pose[] = ['FRONT', 'LEFT', 'RIGHT'];
const POSE_HINT: Record<Pose, string> = {
  FRONT: 'Look straight at the camera',
  LEFT: 'Turn your head slightly left',
  RIGHT: 'Turn your head slightly right',
};

function challengeCopy(challenge: ChallengeType): string {
  if (challenge === 'TURN_LEFT') return 'Turn your head slightly left';
  if (challenge === 'TURN_RIGHT') return 'Turn your head slightly right';
  return 'Blink once';
}

/**
 * The rider face gate.
 *
 * REGISTER enrolls the rider's 3-pose reference (front anchor, then left, then right) and is the
 * only way into the cockpit when none exists. VERIFY re-checks the enrolled rider before a shift
 * and again whenever the server arms a between-order check. Every attempt is bound to a
 * single-use server challenge nonce (60 s TTL), a local anti-spoofing liveness score and a
 * pre-capture quality gate, so no frame is uploaded while the frame is unusable (0 penalty).
 */
export function FaceGateScreen({ navigation, route }: Props) {
  const { mode, origin, orderId } = route.params;
  const [stage, setStage] = useState<Stage>('guide');
  const [faceVisible, setFaceVisible] = useState(false);
  const [guide, setGuide] = useState('Centre your face inside the oval');
  const [error, setError] = useState<string | null>(null);
  const [blockedUntil, setBlockedUntil] = useState<string | null>(null);
  const [locked, setLocked] = useState(false);

  // Enrollment walks FRONT -> LEFT -> RIGHT; verification captures one frame.
  const [pose, setPose] = useState<Pose>('FRONT');
  const [poses, setPoses] = useState<Partial<Record<Pose, number[]>>>({});
  // The server-issued challenge for the frame about to be captured.
  const [challenge, setChallenge] = useState<{ nonce: string; type: ChallengeType } | null>(
    null,
  );

  const device = useCameraDevice('front');
  const { hasPermission, requestPermission } = useCameraPermission();
  const detector = useFaceDetector(DETECTOR_OPTIONS);

  const closedSeen = useRef(false);
  const submitting = useRef(false);
  const eyesShut = useSharedValue(false);
  const capture = useSharedValue(false);
  const preview = simulationAllowed();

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

  /** Mint a fresh single-use challenge. Called on mount and after every failed attempt. */
  const refreshChallenge = useCallback(async () => {
    try {
      const ch = await gateway.getDeliveryFaceChallenge();
      setChallenge({ nonce: ch.nonce, type: ch.challengeType });
      return ch;
    } catch (err) {
      setChallenge(null);
      setError(
        err instanceof Error
          ? 'Connection required to verify — check your signal and try again.'
          : 'Could not start the face check.',
      );
      return null;
    }
  }, []);

  useEffect(() => {
    if (stage === 'guide') return;
    if (challenge) return;
    void refreshChallenge();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stage, refreshChallenge]);

  const finish = useCallback(
    (message: string) => {
      setStage('checking');
      setGuide(message);
      setLocked(true);
      setTimeout(() => leaveFaceGate(navigation, origin, orderId), 700);
    },
    [navigation, orderId, origin],
  );

  const startGate = useCallback(async () => {
    setError(null);
    setLocked(false);
    submitting.current = false;
    closedSeen.current = false;
    await refreshChallenge();
    setStage('scanning');
    setGuide(mode === 'REGISTER' ? POSE_HINT[pose] : 'Blink once to confirm you are here');
  }, [mode, pose, refreshChallenge]);

  /** One captured frame: quality gate -> liveness -> embedding -> server verdict. */
  const handleFrame = useCallback(
    async (buffer: ArrayBuffer, width: number, height: number, face: FaceBox | null) => {
      if (submitting.current) return;
      // Pre-capture quality gates (0 penalty): no request is made while the frame is unusable.
      const hint = frameQualityHint({
        buffer,
        width,
        height,
        faceCount: face ? 1 : 0,
        face,
      });
      if (hint) {
        setLocked(false);
        setGuide(hint);
        closedSeen.current = false;
        return;
      }
      if (!face) return;
      submitting.current = true;
      setLocked(true);
      setStage('checking');
      setGuide('Hold still — checking');
      try {
        const livenessScore = await runLivenessCheck(buffer, width, height, face);
        if (livenessScore < LIVENESS_THRESHOLD) {
          setError('Hold your phone steady in real light — this looks like a photo.');
          setLocked(false);
          setStage('scanning');
          submitting.current = false;
          closedSeen.current = false;
          return;
        }
        const embedding = await embeddingFromTensor(alignedFaceTensor(buffer, width, height, face));
        if (mode === 'REGISTER') {
          const nextPositions = { ...poses, [pose]: embedding };
          setPoses(nextPositions);
          const nextPose = POSES.find((p) => !nextPositions[p]);
          if (nextPose) {
            setPose(nextPose);
            setGuide(POSE_HINT[nextPose]);
            setLocked(false);
            setStage('scanning');
            submitting.current = false;
            closedSeen.current = false;
            setError(null);
            void refreshChallenge();
            return;
          }
          const ch = challenge ? { nonce: challenge.nonce } : await refreshChallenge();
          if (!ch) {
            submitting.current = false;
            setLocked(false);
            setStage('scanning');
            return;
          }
          await gateway.registerDeliveryFace(nextPositions.FRONT as number[], {
            left: nextPositions.LEFT,
            right: nextPositions.RIGHT,
            livenessScore,
            nonce: ch.nonce,
          });
          finish('Face enrolled — unlocking Faazio');
          return;
        }
        const ch = challenge ? { nonce: challenge.nonce } : await refreshChallenge();
        if (!ch) {
          submitting.current = false;
          setLocked(false);
          setStage('scanning');
          return;
        }
        const result = await gateway.verifyDeliveryFace(embedding, {
          livenessScore,
          nonce: ch.nonce,
          pose,
        });
        if (result.ok === false) {
          // The server never sends the raw score on a failure: the code tells the rider what
          // happened and whether a free retry is left.
          if (result.blockedUntil) setBlockedUntil(result.blockedUntil);
          if (result.code === 'RETRY_SOFT_FAIL') {
            setError(
              `That did not match. ${
                Math.max(0, result.retriesRemaining ?? 0) > 0
                  ? `${result.retriesRemaining} ${result.retriesRemaining === 1 ? 'try' : 'tries'} left.`
                  : 'Next miss blocks new orders.'
              }`,
            );
            setLocked(false);
            setStage('scanning');
            submitting.current = false;
            closedSeen.current = false;
            void refreshChallenge();
            return;
          }
          setError(
            result.code === 'SPOOF_DETECTED'
              ? 'Liveness check failed — use your real face, not a photo or screen.'
              : result.code === 'HARD_FAIL_PENALTY'
                ? 'Face did not match. New orders are blocked for 24h; a blackmark was added.'
                : 'Face did not match the enrolled rider.',
          );
          setLocked(false);
          setStage('scanning');
          submitting.current = false;
          closedSeen.current = false;
          void refreshChallenge();
          return;
        }
        finish('Verified — unlocking Faazio');
      } catch (err) {
        submitting.current = false;
        setLocked(false);
        setStage('scanning');
        if (err instanceof GatewayHttpError && err.status === 403) {
          setError('This does not match the face enrolled on your account.');
          void refreshChallenge();
        } else if (err instanceof GatewayHttpError && err.status === 409) {
          // Already enrolled elsewhere (another device): fall through to verification.
          openFaceGate(navigation, 'VERIFY', origin, orderId);
        } else if (err instanceof GatewayHttpError && err.status === 429) {
          setError('Too many face attempts — wait a few minutes and try again.');
        } else if (err instanceof GatewayHttpError && err.code === 'NONCE_INVALID') {
          setError('This check expired — try again.');
          void refreshChallenge();
        } else {
          setError(
            err instanceof Error ? err.message : 'Could not check your face. Try again.',
          );
        }
      }
    },
    [challenge, finish, mode, navigation, orderId, origin, pose, poses, refreshChallenge],
  );

  const onFaceSignal = useRunOnJS(
    (single: boolean, eyesOpen: boolean, yaw: number) => {
      setFaceVisible(single);
      if (!single) {
        setGuide('Show one face, straight on');
        closedSeen.current = false;
        return;
      }
      if (locked || submitting.current) return;
      if (mode === 'REGISTER') {
        // Enrollment needs no gesture: the pose prompt alone decides which template is captured.
        if (!capture.value) {
          setGuide(POSE_HINT[pose]);
          capture.value = true;
        }
        return;
      }
      const needsTurn = challenge?.type === 'TURN_LEFT' || challenge?.type === 'TURN_RIGHT';
      if (needsTurn) {
        const want = challenge!.type === 'TURN_LEFT' ? -YAW_TURN : YAW_TURN;
        if (yaw * want > YAW_TURN * YAW_TURN) {
          setGuide('Hold still — checking');
          capture.value = true;
        } else {
          setGuide(challenge!.type === 'TURN_LEFT' ? 'Turn slightly left' : 'Turn slightly right');
        }
        return;
      }
      if (!eyesOpen) {
        closedSeen.current = true;
        eyesShut.value = true;
        setGuide('Now open your eyes');
        return;
      }
      if (closedSeen.current) {
        setGuide('Hold still — checking');
        capture.value = true;
      } else {
        setGuide('Blink once to confirm you are here');
      }
    },
    [capture, challenge, eyesShut, locked, mode, pose],
  );

  const onFrame = useRunOnJS(
    (buffer: ArrayBuffer, width: number, height: number, face: FaceBox | null) => {
      void handleFrame(buffer, width, height, face);
    },
    [handleFrame],
  );

  const frameProcessor = useFrameProcessor(
    (frame) => {
      'worklet';
      const faces = detector.detectFaces(frame);
      if (faces.length !== 1) {
        onFaceSignal(false, true, 0);
        return;
      }
      const face = faces[0];
      const eye = Math.min(
        face.leftEyeOpenProbability ?? 1,
        face.rightEyeOpenProbability ?? 1,
      );
      const yaw = face.yawAngle ?? 0;
      onFaceSignal(true, eye > (eyesShut.value ? EYE_OPEN : 0.5), yaw);
      if (capture.value) {
        capture.value = false;
        onFrame(
          frame.toArrayBuffer(),
          frame.width,
          frame.height,
          {
            x: face.bounds.x,
            y: face.bounds.y,
            width: face.bounds.width,
            height: face.bounds.height,
            leftEye: face.landmarks?.LEFT_EYE,
            rightEye: face.landmarks?.RIGHT_EYE,
          },
        );
      }
    },
    [detector, onFaceSignal, onFrame, capture, eyesShut],
  );

  const startPreviewSimulation = useCallback(() => {
    if (!preview) return;
    setLocked(true);
    setStage('checking');
    setGuide(mode === 'REGISTER' ? 'Preview: enrolling reference face' : 'Preview: matching identity');
    void (async () => {
      const embedding = simulationEmbedding('match');
      try {
        if (mode === 'REGISTER') {
          const ch = await refreshChallenge();
          await gateway.registerDeliveryFace(embedding, {
            left: embedding,
            right: embedding,
            livenessScore: 0.95,
            nonce: ch?.nonce ?? '',
          });
          finish('Face enrolled — unlocking Faazio');
          return;
        }
        const ch = await refreshChallenge();
        const result = await gateway.verifyDeliveryFace(embedding, {
          livenessScore: 0.95,
          nonce: ch?.nonce ?? '',
          pose,
        });
        if (result.ok === false) {
          setError(`Preview: ${result.code ?? 'FACE_MISMATCH'}`);
          setLocked(false);
          setStage('scanning');
          return;
        }
        finish('Verified — unlocking Faazio');
      } catch (err) {
        setLocked(false);
        setStage('scanning');
        setError(err instanceof Error ? err.message : 'Preview check failed');
      }
    })();
  }, [finish, mode, pose, preview, refreshChallenge]);

  const startPreviewMismatch = useCallback(() => {
    if (!preview) return;
    setLocked(true);
    setStage('checking');
    setGuide('Preview: mismatched identity');
    void (async () => {
      try {
        const ch = await refreshChallenge();
        await gateway.verifyDeliveryFace(simulationEmbedding('mismatch'), {
          livenessScore: 0.95,
          nonce: ch?.nonce ?? '',
          pose,
        });
        finish('Verified — unlocking Faazio');
      } catch {
        setLocked(false);
        setStage('scanning');
        setError('Preview: mismatched identity');
      }
    })();
  }, [finish, pose, preview, refreshChallenge]);

  const ringColor = locked ? COCKPIT.success : COCKPIT.brand;
  const title = mode === 'REGISTER' ? 'Enroll your face' : 'Verify it is you';
  const subtitle =
    mode === 'REGISTER'
      ? `Three quick poses — ${POSES.indexOf(pose) + 1} of 3 (${pose.toLowerCase()}). Only you can run deliveries on this account.`
      : origin === 'ORDER_ACCEPT'
        ? 'One quick check before this trip unlocks.'
        : 'Every shift starts with a quick check.';

  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <AppText style={styles.eyebrow}>FACE GATE</AppText>
        <AppText style={styles.title}>{title}</AppText>
        <AppText style={styles.subtitle}>{subtitle}</AppText>
      </View>

      {stage === 'guide' ? (
        <GuidanceCard
          onStart={() => void startGate()}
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

          {challenge && mode === 'VERIFY' ? (
            <AppText style={styles.challengeHint}>{challengeCopy(challenge.type)}</AppText>
          ) : null}
          {blockedUntil ? (
            <AppText style={styles.error}>
              New orders blocked until {new Date(blockedUntil).toLocaleString()}
            </AppText>
          ) : null}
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
                In-memory preview gateway only — dev builds with the preview controller installed.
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
          'Blink or turn your head when asked',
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
  title: { fontSize: 26, fontWeight: '600', color: COCKPIT.ink, marginTop: 6 },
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
  guideHeading: { fontSize: 12, fontWeight: '600', letterSpacing: 1.2 },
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
  primaryCtaText: { color: '#FFFFFF', fontSize: 16, fontWeight: '600' },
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
  cameraOfflineTitle: { color: '#FFFFFF', fontSize: 16, fontWeight: '600' },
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
  challengeHint: { fontSize: 13, fontWeight: '700', color: COCKPIT.brand, textAlign: 'center' },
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
  simLabel: { fontSize: 11, letterSpacing: 1.2, fontWeight: '600', color: COCKPIT.inkMuted },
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
  simButtonPrimaryText: { color: '#FFFFFF', fontSize: 13, fontWeight: '600' },
  simHint: { fontSize: 11, color: COCKPIT.inkMuted, lineHeight: 16 },
});
