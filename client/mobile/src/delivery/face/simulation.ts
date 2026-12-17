/**
 * Preview-only face simulation sentinels.
 *
 * The preview controller (which only `index.delivery.preview.js` installs) recognises these unit
 * vectors and answers match/mismatch accordingly, so the whole gate can be exercised on an
 * emulator with no camera.
 *
 * 0241: the sentinel is strictly gated behind `__DEV__ && __FAZIO_DELIVERY_PREVIEW__`. A release
 * bundle has `__FAZIO_DELIVERY_PREVIEW__` removed by the build, so no production path can mint
 * or read the sentinel — and the server's plausibility guard rejects it anyway (a one-hot
 * vector has 1 non-zero component, below the 160-component floor).
 */
export const SIMULATION_OUTCOME = 'preview';

export type SimulationOutcome = 'match' | 'mismatch';

const DIM = 192;

/** True only in a dev build with the preview controller installed. */
export function simulationAllowed(): boolean {
  const g = globalThis as {
    __DEV__?: unknown;
    __FAZIO_DELIVERY_PREVIEW__?: unknown;
  };
  return Boolean(g.__DEV__) && Boolean(g.__FAZIO_DELIVERY_PREVIEW__);
}

export function simulationEmbedding(outcome: SimulationOutcome): number[] {
  if (!simulationAllowed()) {
    throw new Error('Face simulation is a preview-only path and cannot run in a production build');
  }
  const vector = new Array<number>(DIM).fill(0);
  vector[0] = outcome === 'match' ? 1 : -1;
  return vector;
}

/** Read a sentinel back; `null` for a real embedding, and `null` outside a dev preview build. */
export function readSimulationEmbedding(embedding: readonly number[]): SimulationOutcome | null {
  if (!simulationAllowed()) return null;
  if (embedding.length !== DIM || Math.abs(Math.abs(embedding[0]!) - 1) > 1e-6) return null;
  for (let i = 1; i < embedding.length; i += 1) {
    if (Math.abs(embedding[i]!) > 1e-6) return null;
  }
  return embedding[0]! > 0 ? 'match' : 'mismatch';
}
