/**
 * Component tests for the delivery face gate screen: DPDP consent gating, camera-error recovery,
 * retry/rate-limit states, live face hints and the non-blocking Support/Back escapes.
 * Native camera/ML modules are mocked; the gateway client is mocked per test.
 */

import React from 'react';
import { BackHandler } from 'react-native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

const mockFaceStatus = jest.fn();
const mockFaceChallenge = jest.fn();
const mockRegisterFace = jest.fn();
const mockVerifyFace = jest.fn();
const mockOpenUrl = jest.fn();
const mockDetectFaces = jest.fn();
const mockRequestPermission = jest.fn();
const mockEmbeddingVector = () => new Array(192).fill(1 / 16);

jest.mock('@/services/api/GatewayClient', () => {
  class GatewayHttpError extends Error {
    status: number;
    code?: string;
    constructor(status: number, code?: string, message?: string) {
      super(message ?? `gateway ${status}`);
      this.name = 'GatewayHttpError';
      this.status = status;
      this.code = code;
    }
  }
  return {
    gateway: {
      getDeliveryFaceStatus: (...a: unknown[]) => mockFaceStatus(...a),
      getDeliveryFaceChallenge: (...a: unknown[]) => mockFaceChallenge(...a),
      registerDeliveryFace: (...a: unknown[]) => mockRegisterFace(...a),
      verifyDeliveryFace: (...a: unknown[]) => mockVerifyFace(...a),
    },
    GatewayHttpError,
  };
});

jest.mock('@/lib/externalLinks', () => ({
  openTrustedUrl: (...a: unknown[]) => mockOpenUrl(...a),
}));

jest.mock('react-native-vision-camera', () => {
  const React = require('react');
  return {
    Camera: (props: Record<string, unknown>) => {
      (globalThis as { __mockCameraProps?: unknown }).__mockCameraProps = props;
      return React.createElement('Camera', props);
    },
    useCameraDevice: () => ({ id: 'front' }),
    useCameraFormat: () => ({ videoWidth: 640, videoHeight: 480 }),
    useCameraPermission: () => ({
      hasPermission: (globalThis as { __mockHasPermission?: boolean }).__mockHasPermission ?? true,
      requestPermission: mockRequestPermission,
    }),
    useFrameProcessor: (fn: unknown) => {
      (globalThis as { __mockFrameProcessor?: unknown }).__mockFrameProcessor = fn;
      return fn;
    },
  };
});

jest.mock('react-native-vision-camera-face-detector', () => ({
  useFaceDetector: () => ({ detectFaces: mockDetectFaces }),
}));

jest.mock('react-native-worklets-core', () => ({
  useRunOnJS: (fn: unknown) => fn,
  useSharedValue: (init: unknown) => ({ value: init }),
}));

jest.mock('react-native-svg', () => {
  const React = require('react');
  return {
    __esModule: true,
    default: (props: Record<string, unknown>) => React.createElement('Svg', props, props.children),
    Ellipse: (props: Record<string, unknown>) => React.createElement('Ellipse', props),
  };
});

// The on-device ML pipeline is native-only; stub the pure frame pipeline so the screen's
// submit path (gateway call + error mapping) runs unchanged in the test.
jest.mock('../embedding', () => ({
  alignedFaceTensor: () => ({}),
  embeddingFromTensor: async () => mockEmbeddingVector(),
  frameQualityHint: () => null,
  LIVENESS_THRESHOLD: 0.8,
  lumaPlaneToRgb: (buffer: ArrayBuffer) => buffer,
  runLivenessCheck: async () => 0.95,
}));

import { FaceGateScreen } from '../FaceGateScreen';

type G = {
  __mockCameraProps?: { onError?: (e: unknown) => void } | null;
  __mockFrameProcessor?: (frame: unknown) => void;
  __mockHasPermission?: boolean;
  __FAZIO_DELIVERY_PREVIEW__?: boolean;
};

const g = globalThis as G;

function makeProps(overrides?: { mode?: 'REGISTER' | 'VERIFY'; origin?: 'LOGIN' | 'SHIFT' | 'ORDER_ACCEPT' }) {
  const navigation = {
    navigate: jest.fn(),
    goBack: jest.fn(),
    canGoBack: jest.fn(() => false),
    setParams: jest.fn(),
    reset: jest.fn(),
  };
  const props = {
    navigation,
    route: {
      key: 'FaceGate-test',
      name: 'FaceGate' as const,
      params: { mode: overrides?.mode ?? 'REGISTER', origin: overrides?.origin ?? 'LOGIN' },
    },
  };
  return { navigation, props: props as any };
}

async function renderScreen(overrides?: Parameters<typeof makeProps>[0]) {
  const { navigation, props } = makeProps(overrides);
  await render(<FaceGateScreen {...props} />);
  return navigation;
}

const consentBox = () => screen.getByLabelText('I agree to on-device face verification');

function fakeFrame() {
  return {
    width: 64,
    height: 64,
    bytesPerRow: 192,
    pixelFormat: 'yuv',
    toArrayBuffer: () => new ArrayBuffer(64 * 64 * 3),
  };
}

function faceWithYaw(yaw: number) {
  return {
    bounds: { x: 1, y: 1, width: 30, height: 30 },
    yawAngle: yaw,
    leftEyeOpenProbability: 1,
    rightEyeOpenProbability: 1,
  };
}

async function pumpFrame(yaw: number) {
  mockDetectFaces.mockReturnValue([faceWithYaw(yaw)]);
  await act(async () => {
    g.__mockFrameProcessor?.(fakeFrame());
    await Promise.resolve();
  });
  await act(async () => {
    g.__mockFrameProcessor?.(fakeFrame());
    await Promise.resolve();
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  g.__mockCameraProps = null;
  g.__mockFrameProcessor = undefined;
  g.__mockHasPermission = true;
  delete g.__FAZIO_DELIVERY_PREVIEW__;
  mockFaceStatus.mockResolvedValue({ registered: false, faceCheckRequired: false });
  mockFaceChallenge.mockResolvedValue({
    nonce: 'nonce-1',
    challengeType: 'BLINK',
    prompt: 'Blink once',
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  });
  mockRegisterFace.mockResolvedValue({ ok: true });
  mockVerifyFace.mockResolvedValue({ ok: true });
  mockDetectFaces.mockReturnValue([]);
  jest.spyOn(BackHandler, 'addEventListener').mockImplementation(() => ({ remove: jest.fn() }) as never);
});

describe('FaceGateScreen — consent and guide', () => {
  it('keeps Start disabled and the camera closed until consent is checked', async () => {
    await renderScreen({ mode: 'REGISTER' });
    expect(g.__mockCameraProps).toBeNull();

    const start = screen.getByLabelText('Start face scan');
    expect(start.props.accessibilityState?.disabled).toBe(true);
    expect(mockFaceChallenge).not.toHaveBeenCalled();

    await fireEvent.press(consentBox());

    await waitFor(() => expect(mockFaceChallenge).toHaveBeenCalled());
    await waitFor(() => expect(g.__mockCameraProps).not.toBeNull());
  });

  it('opens the privacy policy from the consent card', async () => {
    await renderScreen({ mode: 'REGISTER' });
    await fireEvent.press(screen.getByText('Privacy Policy'));
    expect(mockOpenUrl).toHaveBeenCalledWith('https://faazio.com/privacy');
  });
});

describe('FaceGateScreen — camera error recovery', () => {
  it('shows a recoverable camera error and restarts the scan on Retry camera', async () => {
    await renderScreen({ mode: 'REGISTER' });
    await fireEvent.press(consentBox());
    await waitFor(() => expect(g.__mockCameraProps).not.toBeNull());

    await act(async () => {
      g.__mockCameraProps?.onError?.(new Error('format/format-required'));
    });
    expect(screen.getByText(/Camera could not start/)).toBeTruthy();

    const before = mockFaceChallenge.mock.calls.length;
    await fireEvent.press(screen.getByLabelText('Retry camera'));
    await waitFor(() => expect(mockFaceChallenge.mock.calls.length).toBeGreaterThan(before));
    expect(screen.queryByText(/Camera could not start/)).toBeNull();
    expect(g.__mockCameraProps).not.toBeNull();
  });
});

describe('FaceGateScreen — challenge, retry and rate limit', () => {
  it('shows an error with Try again when the challenge fetch fails, and recovers', async () => {
    mockFaceChallenge.mockRejectedValue(new Error('Network request failed'));
    await renderScreen({ mode: 'REGISTER' });
    await fireEvent.press(consentBox());

    await waitFor(() => expect(screen.getByLabelText('Retry face check')).toBeTruthy());
    const before = mockFaceChallenge.mock.calls.length;

    mockFaceChallenge.mockResolvedValue({
      nonce: 'nonce-2',
      challengeType: 'BLINK',
      prompt: 'Blink once',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    await fireEvent.press(screen.getByLabelText('Retry face check'));
    await waitFor(() => expect(mockFaceChallenge.mock.calls.length).toBeGreaterThan(before));
    await waitFor(() => expect(screen.queryByLabelText('Retry face check')).toBeNull());
  });

  it('maps a 429 from the enroll call to the wait-a-few-minutes message and offers Try again', async () => {
    const TestHttpError = jest.requireMock('@/services/api/GatewayClient').GatewayHttpError;
    mockRegisterFace.mockRejectedValue(new TestHttpError(429, 'RATE_LIMITED'));
    await renderScreen({ mode: 'REGISTER' });
    await fireEvent.press(consentBox());
    await waitFor(() => expect(mockFaceChallenge).toHaveBeenCalled());
    await waitFor(() => expect(g.__mockFrameProcessor).toBeDefined());

    await pumpFrame(0);
    await pumpFrame(0.5);
    await pumpFrame(-0.5);

    await waitFor(() => expect(mockRegisterFace).toHaveBeenCalled());
    await waitFor(() =>
      expect(screen.getByText('Too many face attempts — wait a few minutes and try again.')).toBeTruthy(),
    );
    expect(screen.getByLabelText('Retry face check')).toBeTruthy();
  });
});

describe('FaceGateScreen — live face hints', () => {
  it('asks for exactly one face when none or several are detected', async () => {
    await renderScreen({ mode: 'VERIFY' });
    await fireEvent.press(consentBox());
    await waitFor(() => expect(mockFaceChallenge).toHaveBeenCalled());
    expect(typeof g.__mockFrameProcessor).toBe('function');

    mockDetectFaces.mockReturnValue([]);
    await act(async () => g.__mockFrameProcessor?.(fakeFrame()));
    expect(screen.getByText('Show one face, straight on')).toBeTruthy();

    mockDetectFaces.mockReturnValue([faceWithYaw(0), faceWithYaw(0)]);
    await act(async () => g.__mockFrameProcessor?.(fakeFrame()));
    expect(screen.getByText('Show one face, straight on')).toBeTruthy();
  });

  it('prompts for a blink during a BLINK verify challenge when one face is visible', async () => {
    await renderScreen({ mode: 'VERIFY' });
    await fireEvent.press(consentBox());
    await waitFor(() => expect(mockFaceChallenge).toHaveBeenCalled());

    mockDetectFaces.mockReturnValue([faceWithYaw(0)]);
    await act(async () => g.__mockFrameProcessor?.(fakeFrame()));
    expect(screen.getByText('Blink once to confirm you are here')).toBeTruthy();
  });
});

describe('FaceGateScreen — non-blocking escape', () => {
  it('lets the rider contact support or go back without being locked in', async () => {
    const navigation = await renderScreen({ mode: 'REGISTER' });
    await fireEvent.press(screen.getByLabelText('Contact support'));
    expect(navigation.navigate).toHaveBeenCalledWith('Support');

    await fireEvent.press(screen.getByLabelText('Back to sign in'));
    expect(navigation.navigate).toHaveBeenCalledWith('PhoneEntry');
    expect(navigation.goBack).not.toHaveBeenCalled();
  });

  it('uses goBack when there is a screen to return to', async () => {
    const { navigation, props } = makeProps({ mode: 'VERIFY' });
    navigation.canGoBack.mockReturnValue(true);
    await render(<FaceGateScreen {...props} />);
    await fireEvent.press(screen.getByLabelText('Back to sign in'));
    expect(navigation.goBack).toHaveBeenCalled();
  });
});
