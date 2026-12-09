/**
 * Preview-only face simulation sentinels.
 *
 * The preview controller (which only `index.delivery.preview.js` installs) recognises these unit
 * vectors and answers match/mismatch accordingly, so the whole gate can be exercised on an emulator
 * with no camera. A production gateway sees an ordinary 192-float embedding that does not match any
 * enrolled face — the sentinel grants no bypass.
 */
export const SIMULATION_OUTCOME = 'preview';

export type SimulationOutcome = 'match' | 'mismatch';

const DIM = 192;

export function simulationEmbedding(outcome: SimulationOutcome): number[] {
  const vector = new Array<number>(DIM).fill(0);
  vector[0] = outcome === 'match' ? 1 : -1;
  return vector;
}

/** Read a sentinel back; `null` for a real embedding. */
export function readSimulationEmbedding(embedding: readonly number[]): SimulationOutcome | null {
  if (embedding.length !== DIM || Math.abs(Math.abs(embedding[0]) - 1) > 1e-6) return null;
  for (let i = 1; i < embedding.length; i += 1) {
    if (Math.abs(embedding[i]) > 1e-6) return null;
  }
  return embedding[0] > 0 ? 'match' : 'mismatch';
}
