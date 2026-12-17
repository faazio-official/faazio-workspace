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
  LAPLACIAN_BLUR_FLOOR,
  LIVENESS_THRESHOLD,
  MAX_LUMINANCE,
  meanLuminance,
  MIN_LUMINANCE,
} from '../face/embedding';
import { allowsNewOffers } from '../face/faceGate';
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
