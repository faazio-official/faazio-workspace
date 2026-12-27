/**
 * 0241 face-hardening unit tests (client/mobile).
 *
 * These exercise the modules the gate actually runs on, with no render mocks: the vector
 * guards, the pre-capture quality gates, the preview sentinel gating and the offer-accept
 * decision. The server-side attack simulations live in the gateway e2e suite
 * (server/gateway/internal/delivery/e2e_face_kyc_hardening_test.go).
 *
 * Run: npx jest src/delivery/__tests__/faceHardening.test.ts --runInBand
 */

import {
  assertPlausibleEmbedding,
  blurScore,
  cosineSimilarity,
  FACE_EMBEDDING_DIM,
  frameQualityHint,
  l2Normalize,
  lumaPlaneToRgb,
  LAPLACIAN_BLUR_FLOOR,
  LIVENESS_THRESHOLD,
  MAX_LUMINANCE,
  meanLuminance,
  MIN_LUMINANCE,
} from '../face/embedding';
import { decodeBase64, encodeBase64 } from '../face/frameCodec';
import { buildLivenessTensor, liveProbabilityFromOutput } from '../face/embedding';
const mockGetDeliveryFaceStatus = jest.fn();
jest.mock('@/services/api/GatewayClient', () => ({
  gateway: { getDeliveryFaceStatus: (...args: unknown[]) => mockGetDeliveryFaceStatus(...args) },
}));

import { allowsNewOffers, resolveFaceGateMode } from '../face/faceGate';
import {
  readSimulationEmbedding,
  simulationAllowed,
  simulationEmbedding,
} from '../face/simulation';

/** A plausible, normalized 192-float embedding (spread across every component). */
function plausibleVector(seed = 1): number[] {
  const v = new Array<number>(FACE_EMBEDDING_DIM);
  for (let i = 0; i < v.length; i += 1) {
    v[i] = Math.sin((i + 1) * 1.7 + seed) + 0.6 * Math.cos((i + 1) * 0.37 + seed * 2.1);
  }
  return l2Normalize(v);
}

/** A solid-grey RGB frame of the given size (mean luminance = level). */
function solidFrame(level: number, width = 64, height = 64): ArrayBuffer {
  const bytes = new Uint8Array(width * height * 3);
  bytes.fill(level);
  return bytes.buffer;
}

/** A high-contrast, sharp frame: alternating bars on a 3-pixel period (never aliased at the
 * 1:4 focus sample), so the Laplacian variance is well above the blur floor. */
function sharpFrame(width = 64, height = 64): ArrayBuffer {
  const bytes = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const value = (x + y) % 3 === 0 ? 240 : 15;
      const i = (y * width + x) * 3;
      bytes[i] = value;
      bytes[i + 1] = value;
      bytes[i + 2] = value;
    }
  }
  return bytes.buffer;
}

describe('0241 face hardening — vector guards', () => {
  it('L2-normalizes a real embedding to unit length', () => {
    const unit = plausibleVector();
    const norm = Math.sqrt(unit.reduce((sum, x) => sum + x * x, 0));
    expect(norm).toBeCloseTo(1, 5);
  });

  it('refuses an all-zero vector instead of coercing a zero norm to 1', () => {
    expect(() => l2Normalize(new Array<number>(FACE_EMBEDDING_DIM).fill(0))).toThrow(/all-zero/);
  });

  it('refuses a NaN or Inf component before anything is sent', () => {
    const withNaN = plausibleVector();
    withNaN[7] = Number.NaN;
    expect(() => l2Normalize(withNaN)).toThrow(/non-finite/);
    const withInf = plausibleVector();
    withInf[3] = Number.POSITIVE_INFINITY;
    expect(() => l2Normalize(withInf)).toThrow(/non-finite/);
  });

  it('rejects the [1,0,...,0] fake-vector sentinel as synthetic', () => {
    const oneHot = new Array<number>(FACE_EMBEDDING_DIM).fill(0);
    oneHot[0] = 1;
    expect(() => assertPlausibleEmbedding(oneHot)).toThrow(/synthetic/);
  });

  it('rejects a flat constant vector', () => {
    const flat = new Array<number>(FACE_EMBEDDING_DIM).fill(1 / Math.sqrt(FACE_EMBEDDING_DIM));
    expect(() => assertPlausibleEmbedding(flat)).toThrow(/flat/);
  });

  it('rejects a vector where one component dominates', () => {
    const spiky = plausibleVector();
    spiky[0] = 0.9;
    expect(() => assertPlausibleEmbedding(l2Normalize(spiky))).toThrow(/dominant/);
  });

  it('accepts a real-looking embedding', () => {
    expect(() => assertPlausibleEmbedding(plausibleVector(3))).not.toThrow();
  });

  it('two different seeds are far below the 0.72 gate', () => {
    expect(cosineSimilarity(plausibleVector(1), plausibleVector(9))).toBeLessThan(0.72);
  });
});

describe('0241 face hardening — pre-capture quality gates (0 penalty)', () => {
  it('asks the rider to move closer when the face box is under 25% of the frame width', () => {
    const hint = frameQualityHint({
      buffer: sharpFrame(),
      width: 640,
      height: 480,
      faceCount: 1,
      face: { x: 10, y: 10, width: 100, height: 100 },
    });
    expect(hint).toBe('Move closer');
  });

  it('rejects zero faces and two faces without spending an attempt', () => {
    const none = frameQualityHint({
      buffer: sharpFrame(),
      width: 640,
      height: 480,
      faceCount: 0,
      face: null,
    });
    expect(none).toMatch(/Show your face/);
    const two = frameQualityHint({
      buffer: sharpFrame(),
      width: 640,
      height: 480,
      faceCount: 2,
      face: { x: 100, y: 100, width: 300, height: 300 },
    });
    expect(two).toBe('Only one person in the frame');
  });

  it('rejects a dark frame and a blown-out frame', () => {
    const dark = frameQualityHint({
      buffer: solidFrame(10),
      width: 64,
      height: 64,
      faceCount: 1,
      face: { x: 8, y: 8, width: 40, height: 40 },
    });
    expect(dark).toBe('Move under light');
    const bright = frameQualityHint({
      buffer: solidFrame(250),
      width: 64,
      height: 64,
      faceCount: 1,
      face: { x: 8, y: 8, width: 40, height: 40 },
    });
    expect(bright).toMatch(/Too bright/);
  });

  it('rejects a blurred frame', () => {
    // A solid grey frame has no edges at all: Laplacian variance is 0.
    expect(blurScore(solidFrame(120), 64, 64)).toBeLessThan(LAPLACIAN_BLUR_FLOOR);
    const hint = frameQualityHint({
      buffer: solidFrame(120),
      width: 64,
      height: 64,
      faceCount: 1,
      face: { x: 8, y: 8, width: 40, height: 40 },
    });
    expect(hint).toBe('Hold still');
  });

  it('passes a sharp, well-lit frame', () => {
    const frame = sharpFrame();
    const luma = meanLuminance(frame, 64, 64);
    expect(luma).toBeGreaterThan(MIN_LUMINANCE);
    expect(luma).toBeLessThan(MAX_LUMINANCE);
    const hint = frameQualityHint({
      buffer: frame,
      width: 64,
      height: 64,
      faceCount: 1,
      face: { x: 8, y: 8, width: 40, height: 40 },
    });
    expect(hint).toBeNull();
  });

  it('keeps the server liveness floor pinned at 0.80', () => {
    expect(LIVENESS_THRESHOLD).toBe(0.8);
  });
});

describe('0241 face hardening — preview sentinel cannot leak into production', () => {
  const g = globalThis as { __DEV__?: unknown; __FAZIO_DELIVERY_PREVIEW__?: unknown };
  const savedDev = g.__DEV__;
  const savedPreview = g.__FAZIO_DELIVERY_PREVIEW__;

  afterEach(() => {
    g.__DEV__ = savedDev;
    g.__FAZIO_DELIVERY_PREVIEW__ = savedPreview;
  });

  it('refuses the sentinel when __DEV__ is false (production bundle)', () => {
    g.__DEV__ = false;
    g.__FAZIO_DELIVERY_PREVIEW__ = true;
    expect(simulationAllowed()).toBe(false);
    expect(() => simulationEmbedding('match')).toThrow(/preview-only/);
    expect(readSimulationEmbedding([1, ...new Array<number>(191).fill(0)])).toBeNull();
  });

  it('refuses the sentinel when the preview controller is not installed', () => {
    g.__DEV__ = true;
    g.__FAZIO_DELIVERY_PREVIEW__ = undefined;
    expect(simulationAllowed()).toBe(false);
  });

  it('allows the sentinel in a dev preview build and reads it back', () => {
    g.__DEV__ = true;
    g.__FAZIO_DELIVERY_PREVIEW__ = true;
    expect(simulationAllowed()).toBe(true);
    expect(readSimulationEmbedding(simulationEmbedding('match'))).toBe('match');
    expect(readSimulationEmbedding(simulationEmbedding('mismatch'))).toBe('mismatch');
    expect(readSimulationEmbedding(plausibleVector())).toBeNull();
  });
});

describe('0241 face hardening — offer accept gate', () => {
  it('blocks new offers while the server gate is up', () => {
    expect(allowsNewOffers({ registered: true, faceCheckRequired: true })).toBe(false);
  });

  it('blocks new offers when the status could not be read (no fail-open)', () => {
    expect(allowsNewOffers(null)).toBe(false);
  });

  it('blocks new offers for a rider with no enrolled face', () => {
    expect(allowsNewOffers({ registered: false, faceCheckRequired: false })).toBe(false);
  });

  it('allows new offers for an enrolled, verified rider', () => {
    expect(allowsNewOffers({ registered: true, faceCheckRequired: false })).toBe(true);
  });
});

describe('face gate resolution before cockpit entry', () => {
  beforeEach(() => {
    mockGetDeliveryFaceStatus.mockReset();
  });

  it('lets an enrolled rider with no armed check straight into the cockpit', async () => {
    mockGetDeliveryFaceStatus.mockResolvedValue({ registered: true, faceCheckRequired: false });
    await expect(resolveFaceGateMode()).resolves.toEqual({ kind: 'clear' });
  });

  it('gates an enrolled rider to VERIFY when the server arms a check', async () => {
    mockGetDeliveryFaceStatus.mockResolvedValue({ registered: true, faceCheckRequired: true });
    await expect(resolveFaceGateMode()).resolves.toEqual({ kind: 'gate', mode: 'VERIFY' });
  });

  it('gates an unenrolled rider to REGISTER whether or not a check is armed', async () => {
    mockGetDeliveryFaceStatus.mockResolvedValue({ registered: false, faceCheckRequired: false });
    await expect(resolveFaceGateMode()).resolves.toEqual({ kind: 'gate', mode: 'REGISTER' });
    mockGetDeliveryFaceStatus.mockResolvedValue({ registered: false, faceCheckRequired: true });
    await expect(resolveFaceGateMode()).resolves.toEqual({ kind: 'gate', mode: 'REGISTER' });
  });

  it('reports unreachable when the status read fails', async () => {
    mockGetDeliveryFaceStatus.mockRejectedValue(new Error('offline'));
    await expect(resolveFaceGateMode()).resolves.toEqual({ kind: 'unreachable' });
  });
});

describe('luma plane to RGB frame conversion (YUV camera path)', () => {
  it('expands a padded luma plane into 3 channels, dropping row padding', () => {
    // 3x2 luma plane with a 5-byte row stride (2 padding bytes per row).
    const stride = 5;
    const src = new Uint8Array(stride * 2);
    const rows = [
      [10, 20, 30],
      [40, 50, 60],
    ];
    rows.forEach((row, y) => row.forEach((v, x) => (src[y * stride + x] = v)));
    const rgb = new Uint8Array(lumaPlaneToRgb(src.buffer, 3, 2, stride));
    expect(rgb.length).toBe(3 * 2 * 3);
    expect(Array.from(rgb)).toEqual([10, 10, 10, 20, 20, 20, 30, 30, 30, 40, 40, 40, 50, 50, 50, 60, 60, 60]);
  });

  it('defaults the row stride to the width', () => {
    const src = new Uint8Array([7, 8, 9, 10]);
    const rgb = new Uint8Array(lumaPlaneToRgb(src.buffer, 2, 2, 0));
    expect(Array.from(rgb.slice(0, 6))).toEqual([7, 7, 7, 8, 8, 8]);
  });

  it('rejects a buffer too small for the declared size', () => {
    const src = new Uint8Array(10);
    expect(() => lumaPlaneToRgb(src.buffer, 4, 3, 4)).toThrow(/too small/);
  });
});

describe('liveness model I/O', () => {
  it('packs the crop as NCHW BGR raw 0..255', () => {
    const width = 4;
    const height = 4;
    const rgb = new Uint8Array(width * height * 3);
    for (let i = 0; i < width * height; i += 1) {
      rgb[i * 3] = 255; // R
      rgb[i * 3 + 1] = 0; // G
      rgb[i * 3 + 2] = 51; // B
    }
    const tensor = buildLivenessTensor(rgb.buffer, width, height, {
      x: 1,
      y: 1,
      width: 2,
      height: 2,
    });
    expect(tensor.length).toBe(80 * 80 * 3);
    const plane = 80 * 80;
    // Plane 0 = blue, plane 1 = green, plane 2 = red.
    expect(tensor[0]).toBe(51);
    expect(tensor[plane]).toBe(0);
    expect(tensor[plane * 2]).toBe(255);
  });

  it('reads already-softmax output directly and softmaxes logits otherwise', () => {
    expect(liveProbabilityFromOutput([0.1, 0.8, 0.1])).toBeCloseTo(0.8, 5);
    expect(liveProbabilityFromOutput([0, 2, 0])).toBeCloseTo(
      Math.exp(2) / (2 + Math.exp(2)),
      5,
    );
  });

  it('rejects a short output', () => {
    expect(() => liveProbabilityFromOutput([0.9])).toThrow(/unexpected output/);
  });
});

describe('frame base64 transfer', () => {
  it('round-trips every byte across chunk boundaries and remainder lengths', () => {
    for (const len of [0, 1, 2, 3, 4, 5, 6, 6143, 6144, 6145, 6147, 12289]) {
      const src = new Uint8Array(len);
      for (let i = 0; i < len; i += 1) src[i] = (i * 37 + 11) & 0xff;
      const decoded = new Uint8Array(decodeBase64(encodeBase64(src)));
      expect(decoded.length).toBe(len);
      expect(Array.from(decoded)).toEqual(Array.from(src));
    }
  });

  it('matches standard base64 encoding', () => {
    const bytes = new Uint8Array([77, 97, 110, 77, 97, 110]);
    expect(encodeBase64(bytes)).toBe('TWFuTWFu');
    expect(encodeBase64(new Uint8Array([102]))).toBe('Zg==');
    expect(encodeBase64(new Uint8Array([102, 111]))).toBe('Zm8=');
  });
});
