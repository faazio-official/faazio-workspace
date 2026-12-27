import type { TensorflowModel } from 'react-native-fast-tflite';

/**
 * On-device face embedding: MobileFaceNet, 112×112×3 float input, 192-float output, plus the
 * Silent-Face-Anti-Spoofing (MiniFASNetV2) liveness model.
 *
 * Everything here is real inference over the camera frame. There is no synthetic vector: when the
 * model or a usable frame is missing the caller surfaces an error. The quality gates below reject
 * a frame BEFORE any upload (0 server penalty): a too-far face, two faces, a dark frame, a
 * blown-out frame or a motion-blurred frame is a hint to the rider, not a failure.
 */
export const FACE_INPUT_SIZE = 112;
export const FACE_EMBEDDING_DIM = 192;

/**
 * Spoof-model input: MiniFASNetV2 takes an 80×80 crop in NCHW BGR raw 0..255. The crop side is
 * 1.4× the face box: calibrated on-device against a real face, where 1.1–1.4× scored live ≈0.99
 * and the old 2.7× framing (face too small in the 80×80 tile) scored live ≈0.0002.
 */
export const LIVENESS_INPUT_SIZE = 80;
export const LIVENESS_CROP_SCALE = 1.4;
/** Below this score the frame is a printed photo or a replayed screen. Server floor: 0.80. */
export const LIVENESS_THRESHOLD = 0.8;
/** Mean luminance window (0..255) the capture must stay inside. */
export const MIN_LUMINANCE = 35;
export const MAX_LUMINANCE = 235;
/** Laplacian-variance floor (1:4 sampled luminance) — a proxy for focus. */
export const LAPLACIAN_BLUR_FLOOR = 18;

/**
 * The native TFLite TurboModule and the bundled model assets are resolved lazily: the pure
 * vector guards and frame-quality gates never touch them, so they stay importable (and
 * unit-testable) where no native binary exists. Only a real inference call loads them.
 */
function loadTfliteModel(asset: number): Promise<TensorflowModel> {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const tflite = require('react-native-fast-tflite') as {
    loadTensorflowModel: (model: number) => Promise<TensorflowModel>;
  };
  return tflite.loadTensorflowModel(asset);
}

function embeddingModelModule(): number {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  return require('./assets/mobilefacenet.tflite') as number;
}

// The anti-spoofing model is resolved lazily: a build that has not bundled
// assets/silentface.tflite must fail at liveness time (a clear error the rider sees), not crash
// the app at module load. There is no fallback score: a missing model is never a silent 1.0.
function spoofModelModule(): number {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    return require('./assets/silentface.tflite') as number;
  } catch {
    throw new Error(
      'Liveness model missing (assets/silentface.tflite) — reinstall the app to restore it.',
    );
  }
}

let modelPromise: Promise<TensorflowModel> | null = null;
let spoofPromise: Promise<TensorflowModel> | null = null;

/** Load (once) the bundled embedding model on the CPU delegate; GPU/NNAPI vary by device. */
export function loadFaceModel(): Promise<TensorflowModel> {
  if (!modelPromise) {
    modelPromise = loadTfliteModel(embeddingModelModule()).catch((err: unknown) => {
      modelPromise = null;
      throw err;
    });
  }
  return modelPromise;
}

/** Load (once) the bundled anti-spoofing model. */
export function loadSpoofModel(): Promise<TensorflowModel> {
  if (!spoofPromise) {
    spoofPromise = loadTfliteModel(spoofModelModule()).catch((err: unknown) => {
      spoofPromise = null;
      throw err;
    });
  }
  return spoofPromise;
}

/** A face box in frame pixels, as VisionCamera's face detector reports it. */
export interface FaceBox {
  x: number;
  y: number;
  width: number;
  height: number;
  leftEye?: { x: number; y: number } | undefined;
  rightEye?: { x: number; y: number } | undefined;
}

/**
 * L2-normalize. A zero-norm vector is an error, never a silent `|| 1` (which turned a dead frame
 * into a unit vector of zeros), and any NaN/Inf is refused before it can be sent.
 */
export function l2Normalize(values: ArrayLike<number>): number[] {
  let sum = 0;
  for (let i = 0; i < values.length; i += 1) {
    const x = values[i]!;
    if (!Number.isFinite(x)) throw new Error('Face model returned a non-finite value');
    sum += x * x;
  }
  const norm = Math.sqrt(sum);
  if (!Number.isFinite(norm) || norm < 1e-6) {
    throw new Error('Face model returned an all-zero embedding');
  }
  const out = new Array<number>(values.length);
  for (let i = 0; i < values.length; i += 1) out[i] = values[i]! / norm;
  return out;
}

/**
 * The server-side plausibility guard, mirrored locally so a degenerate frame never costs a round
 * trip: at least 160 non-zero components, std-dev >= 0.02 and no component above 0.65. Thresholds
 * match delivery/face.go; a mismatch here only costs an extra server round trip.
 */
export function assertPlausibleEmbedding(v: readonly number[]): void {
  if (v.length !== FACE_EMBEDDING_DIM) {
    throw new Error(`Face embedding has ${v.length} components, expected ${FACE_EMBEDDING_DIM}`);
  }
  let nonZero = 0;
  let sum = 0;
  let sumSquares = 0;
  let maxAbs = 0;
  for (const x of v) {
    if (!Number.isFinite(x)) throw new Error('Face embedding contains a non-finite value');
    const abs = Math.abs(x);
    if (abs > 1e-6) nonZero += 1;
    if (abs > maxAbs) maxAbs = abs;
    sum += x;
    sumSquares += x * x;
  }
  if (nonZero < 160) throw new Error('Face embedding looks synthetic (too many zero components)');
  const n = v.length;
  const mean = sum / n;
  const variance = Math.max(0, sumSquares / n - mean * mean);
  if (Math.sqrt(variance) < 0.02) throw new Error('Face embedding looks flat');
  if (maxAbs > 0.65) throw new Error('Face embedding has one dominant component');
}

/**
 * ML Kit face detection on Android only accepts YUV frames, so the camera captures in `yuv`
 * mode and VisionCamera's `toArrayBuffer()` hands over the luma plane (1 byte per pixel, with
 * `bytesPerRow` row padding). Expand that plane into a 3-channel grey RGB buffer so the quality
 * gates and the RGB embedding model consume one uniform 3-byte-per-pixel layout. Enrollment and
 * verification both go through this path, so the templates stay comparable.
 */
export function lumaPlaneToRgb(
  buffer: ArrayBuffer,
  width: number,
  height: number,
  bytesPerRow: number,
): ArrayBuffer {
  if (width <= 0 || height <= 0) throw new Error('Frame has no size');
  const stride = bytesPerRow > 0 ? bytesPerRow : width;
  const src = new Uint8Array(buffer);
  if (stride < width || src.length < stride * height) {
    throw new Error(`Luma frame is too small for ${width}x${height} (row ${stride})`);
  }
  const out = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    const row = y * stride;
    for (let x = 0; x < width; x += 1) {
      const v = src[row + x]!;
      const dst = (y * width + x) * 3;
      out[dst] = v;
      out[dst + 1] = v;
      out[dst + 2] = v;
    }
  }
  return out.buffer;
}

function channelsOf(bytes: Uint8Array, width: number, height: number): number {
  if (width <= 0 || height <= 0) throw new Error('Frame has no size');
  const channels = bytes.length / (width * height);
  if (channels !== 3 && channels !== 4) {
    throw new Error(`Unsupported frame format (${channels.toFixed(2)} bytes per pixel)`);
  }
  return channels;
}

/** Center-crop the frame to a square and emit the 112×112 normalized float32 RGB tensor. */
export function frameToTensor(buffer: ArrayBuffer, width: number, height: number): Float32Array {
  const bytes = new Uint8Array(buffer);
  const channels = channelsOf(bytes, width, height);
  const side = Math.min(width, height);
  const originX = Math.floor((width - side) / 2);
  const originY = Math.floor((height - side) / 2);
  return sampleSquare(bytes, channels, width, height, originX, originY, side, 0);
}

/**
 * Landmark-aligned crop: the square is centred on the midpoint of the two eyes and rotated so the
 * eye line is horizontal, then resampled to 112×112. An off-centre or tilted capture (a rider
 * leaning over a handlebar) is therefore normalized before the model sees it. Without eye
 * landmarks the crop falls back to the centered square.
 */
export function alignedFaceTensor(
  buffer: ArrayBuffer,
  width: number,
  height: number,
  face: FaceBox | null,
): Float32Array {
  const bytes = new Uint8Array(buffer);
  const channels = channelsOf(bytes, width, height);
  if (!face || !face.leftEye || !face.rightEye) {
    return frameToTensor(buffer, width, height);
  }
  const dx = face.rightEye.x - face.leftEye.x;
  const dy = face.rightEye.y - face.leftEye.y;
  const angle = Math.atan2(dy, dx);
  const eyeMidX = (face.leftEye.x + face.rightEye.x) / 2;
  const eyeMidY = (face.leftEye.y + face.rightEye.y) / 2;
  // The face square is centred slightly BELOW the eye line (eyes sit in the upper third).
  const cx = eyeMidX;
  const cy = eyeMidY + face.height * 0.18;
  const side = Math.max(face.width, face.height) * 1.35;
  return sampleSquare(bytes, channels, width, height, cx - side / 2, cy - side / 2, side, angle);
}

function sampleSquare(
  bytes: Uint8Array,
  channels: number,
  width: number,
  height: number,
  originX: number,
  originY: number,
  side: number,
  angle: number,
): Float32Array {
  const scale = side / FACE_INPUT_SIZE;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const tensor = new Float32Array(FACE_INPUT_SIZE * FACE_INPUT_SIZE * 3);
  const half = side / 2;
  const midX = originX + half;
  const midY = originY + half;
  for (let y = 0; y < FACE_INPUT_SIZE; y += 1) {
    const dy = (y + 0.5) * scale - half;
    for (let x = 0; x < FACE_INPUT_SIZE; x += 1) {
      const dx = (x + 0.5) * scale - half;
      // Rotate the sampling point back into frame space.
      const srcX = Math.min(width - 1, Math.max(0, Math.round(midX + dx * cos - dy * sin)));
      const srcY = Math.min(height - 1, Math.max(0, Math.round(midY + dx * sin + dy * cos)));
      const src = (srcY * width + srcX) * channels;
      const dst = (y * FACE_INPUT_SIZE + x) * 3;
      tensor[dst] = (bytes[src]! - 127.5) / 128;
      tensor[dst + 1] = (bytes[src + 1]! - 127.5) / 128;
      tensor[dst + 2] = (bytes[src + 2]! - 127.5) / 128;
    }
  }
  return tensor;
}

/** Mean luminance (0..255) over a sampled grid: the "too dark / too bright" gate. */
export function meanLuminance(buffer: ArrayBuffer, width: number, height: number): number {
  const bytes = new Uint8Array(buffer);
  const channels = channelsOf(bytes, width, height);
  let total = 0;
  let count = 0;
  for (let i = 0; i + 2 < bytes.length; i += channels * 7) {
    total += 0.299 * bytes[i]! + 0.587 * bytes[i + 1]! + 0.114 * bytes[i + 2]!;
    count += 1;
  }
  return count === 0 ? 0 : total / count;
}

/** Laplacian variance over a 1:4 sampled luminance grid — a proxy for focus. */
export function blurScore(buffer: ArrayBuffer, width: number, height: number): number {
  const bytes = new Uint8Array(buffer);
  const channels = channelsOf(bytes, width, height);
  const w = Math.floor(width / 4);
  const h = Math.floor(height / 4);
  if (w < 4 || h < 4) return 0;
  const luma = new Float32Array(w * h);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const src = ((y * 4) * width + x * 4) * channels;
      luma[y * w + x] = 0.299 * bytes[src]! + 0.587 * bytes[src + 1]! + 0.114 * bytes[src + 2]!;
    }
  }
  let sum = 0;
  let sumSquares = 0;
  let n = 0;
  for (let y = 1; y < h - 1; y += 1) {
    for (let x = 1; x < w - 1; x += 1) {
      const i = y * w + x;
      const lap = 4 * luma[i]! - luma[i - 1]! - luma[i + 1]! - luma[i - w]! - luma[i + w]!;
      sum += lap;
      sumSquares += lap * lap;
      n += 1;
    }
  }
  if (n === 0) return 0;
  const mean = sum / n;
  return Math.max(0, sumSquares / n - mean * mean);
}

/**
 * Pre-capture quality gates (0 server penalty). Returns a rider-facing hint, or null when the
 * frame is good enough to spend an attempt on. Nothing is uploaded while a hint is showing.
 */
export function frameQualityHint(input: {
  buffer: ArrayBuffer;
  width: number;
  height: number;
  faceCount: number;
  face: FaceBox | null;
}): string | null {
  const { buffer, width, height, faceCount, face } = input;
  if (faceCount === 0) return 'Show your face — move into the light';
  if (faceCount > 1) return 'Only one person in the frame';
  if (!face) return 'Show your face — move into the light';
  if (face.width < width * 0.25) return 'Move closer';
  const luma = meanLuminance(buffer, width, height);
  if (luma < MIN_LUMINANCE) return 'Move under light';
  if (luma > MAX_LUMINANCE) return 'Too bright — step out of the glare';
  if (blurScore(buffer, width, height) < LAPLACIAN_BLUR_FLOOR) return 'Hold still';
  return null;
}

/** Run the embedding model over one prepared tensor and return the normalized embedding. */
export async function embeddingFromTensor(tensor: Float32Array): Promise<number[]> {
  const model = await loadFaceModel();
  const outputs = await model.run([tensor]);
  const raw = outputs[0];
  if (!raw || raw.length !== FACE_EMBEDDING_DIM || typeof raw[0] === 'bigint') {
    throw new Error('Face model returned an unexpected embedding');
  }
  const embedding = l2Normalize(Float32Array.from(raw as ArrayLike<number>));
  assertPlausibleEmbedding(embedding);
  return embedding;
}

/**
 * Passive anti-spoofing: run MiniFASNetV2 over a 1.4× face crop and return the live probability
 * (0..1). A frame scoring below LIVENESS_THRESHOLD is a printed photo or a replayed screen and is
 * refused locally, so no attempt is spent. The model is required: a missing asset is an error,
 * never a silent 1.0 that would let every spoof through.
 */
export function buildLivenessTensor(
  buffer: ArrayBuffer,
  width: number,
  height: number,
  face: FaceBox,
): Float32Array {
  const bytes = new Uint8Array(buffer);
  const channels = channelsOf(bytes, width, height);
  const side = Math.max(face.width, face.height) * LIVENESS_CROP_SCALE;
  const originX = face.x + face.width / 2 - side / 2;
  const originY = face.y + face.height / 2 - side / 2;
  const scale = side / LIVENESS_INPUT_SIZE;
  const plane = LIVENESS_INPUT_SIZE * LIVENESS_INPUT_SIZE;
  // Model input is [1, 3, 80, 80] NCHW, BGR, raw 0..255 (litert-community Silent-Face-Anti-Spoofing).
  const tensor = new Float32Array(plane * 3);
  for (let y = 0; y < LIVENESS_INPUT_SIZE; y += 1) {
    const srcY = Math.min(height - 1, Math.max(0, Math.round(originY + y * scale)));
    for (let x = 0; x < LIVENESS_INPUT_SIZE; x += 1) {
      const srcX = Math.min(width - 1, Math.max(0, Math.round(originX + x * scale)));
      const src = (srcY * width + srcX) * channels;
      const dst = y * LIVENESS_INPUT_SIZE + x;
      tensor[dst] = bytes[src + 2]!;
      tensor[plane + dst] = bytes[src + 1]!;
      tensor[plane * 2 + dst] = bytes[src]!;
    }
  }
  return tensor;
}

/** Index 1 is the "real face" class in MiniFASNetV2's 3-class output (fake / real / fake-2.7). */
export function liveProbabilityFromOutput(values: readonly number[]): number {
  if (values.length < 2) throw new Error('Liveness model returned an unexpected output');
  const sum = values.reduce((a, b) => a + b, 0);
  const alreadySoftmax =
    values.every((v) => v >= 0 && v <= 1) && Math.abs(sum - 1) < 1e-2;
  if (alreadySoftmax) return values[1]!;
  const max = Math.max(...values);
  const exps = values.map((v) => Math.exp(v - max));
  const total = exps.reduce((a, b) => a + b, 0);
  return total === 0 ? 0 : exps[1]! / total;
}

export async function runLivenessCheck(
  buffer: ArrayBuffer,
  width: number,
  height: number,
  face: FaceBox,
): Promise<number> {
  const model = await loadSpoofModel();
  const outputs = await model.run([buildLivenessTensor(buffer, width, height, face)]);
  const raw = outputs[0];
  if (!raw || raw.length < 2) throw new Error('Liveness model returned an unexpected output');
  return liveProbabilityFromOutput(Array.from(Float32Array.from(raw as ArrayLike<number>)));
}

/** Cosine similarity in [-1, 1]; both inputs are already L2-normalized. */
export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  const length = Math.min(a.length, b.length);
  let sum = 0;
  for (let i = 0; i < length; i += 1) sum += a[i]! * b[i]!;
  return sum;
}
