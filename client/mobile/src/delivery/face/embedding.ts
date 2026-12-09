import { loadTensorflowModel, type TensorflowModel } from 'react-native-fast-tflite';

/**
 * On-device face embedding: MobileFaceNet, 112×112×3 float input, 192-float output.
 *
 * Everything here is real inference over the camera frame. There is no synthetic vector: when the
 * model or a usable frame is missing the caller surfaces an error (and, in the preview build only,
 * the labelled simulation controls).
 */
export const FACE_INPUT_SIZE = 112;
export const FACE_EMBEDDING_DIM = 192;

const MODEL: number = require('./assets/mobilefacenet.tflite');

let modelPromise: Promise<TensorflowModel> | null = null;

/** Load (once) the bundled model on the CPU delegate; GPU/NNAPI delegates vary by device. */
export function loadFaceModel(): Promise<TensorflowModel> {
  if (!modelPromise) {
    modelPromise = loadTensorflowModel(MODEL).catch((err: unknown) => {
      modelPromise = null;
      throw err;
    });
  }
  return modelPromise;
}

/**
 * Center-crop the frame to a square, resize to 112×112 with nearest-neighbour sampling and emit the
 * model's normalized float32 RGB tensor.
 *
 * VisionCamera hands us the pixel buffer as bytes. RGBA and RGB are both accepted (the channel
 * count comes from the buffer length), so the caller does not have to normalize the platform's
 * pixel format for us.
 */
export function frameToTensor(buffer: ArrayBuffer, width: number, height: number): Float32Array {
  const bytes = new Uint8Array(buffer);
  if (width <= 0 || height <= 0) throw new Error('Frame has no size');
  const channels = bytes.length / (width * height);
  if (channels !== 3 && channels !== 4) {
    throw new Error(`Unsupported frame format (${channels.toFixed(2)} bytes per pixel)`);
  }

  const side = Math.min(width, height);
  const originX = Math.floor((width - side) / 2);
  const originY = Math.floor((height - side) / 2);
  const scale = side / FACE_INPUT_SIZE;
  const tensor = new Float32Array(FACE_INPUT_SIZE * FACE_INPUT_SIZE * 3);

  for (let y = 0; y < FACE_INPUT_SIZE; y += 1) {
    const srcY = originY + Math.min(side - 1, Math.floor((y + 0.5) * scale));
    for (let x = 0; x < FACE_INPUT_SIZE; x += 1) {
      const srcX = originX + Math.min(side - 1, Math.floor((x + 0.5) * scale));
      const src = (srcY * width + srcX) * channels;
      const dst = (y * FACE_INPUT_SIZE + x) * 3;
      tensor[dst] = (bytes[src] - 127.5) / 128;
      tensor[dst + 1] = (bytes[src + 1] - 127.5) / 128;
      tensor[dst + 2] = (bytes[src + 2] - 127.5) / 128;
    }
  }
  return tensor;
}

/** L2-normalize so distance is cosine similarity regardless of model calibration. */
export function l2Normalize(values: ArrayLike<number>): number[] {
  let sum = 0;
  for (let i = 0; i < values.length; i += 1) sum += values[i] * values[i];
  const norm = Math.sqrt(sum) || 1;
  const out = new Array<number>(values.length);
  for (let i = 0; i < values.length; i += 1) out[i] = values[i] / norm;
  return out;
}

/** Run the model over one prepared tensor and return the normalized embedding. */
export async function embeddingFromTensor(tensor: Float32Array): Promise<number[]> {
  const model = await loadFaceModel();
  const outputs = await model.run([tensor]);
  const raw = outputs[0];
  if (!raw || raw.length !== FACE_EMBEDDING_DIM || typeof raw[0] === 'bigint') {
    throw new Error('Face model returned an unexpected embedding');
  }
  return l2Normalize(Float32Array.from(raw as ArrayLike<number>));
}

/** Cosine similarity in [-1, 1]; both inputs are already L2-normalized. */
export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  const length = Math.min(a.length, b.length);
  let sum = 0;
  for (let i = 0; i < length; i += 1) sum += a[i] * b[i];
  return sum;
}
