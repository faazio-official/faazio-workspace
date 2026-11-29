/**
 * Short springy "toing" played when a surface reloads.
 *
 * Pull-to-refresh is a gesture-only action, so the sound is its confirmation. The clip is loaded
 * once and replayed from memory; native audio is best-effort, so a missing sound module must never
 * break the refresh itself — every entry point is guarded and the caller keeps its own logic.
 */
interface SoundHandle {
  play: (done?: (success: boolean) => void) => void;
  stop: (done?: (success: boolean) => void) => void;
  release: () => void;
  setNumberOfLoops: (loops: number) => void;
  setVolume: (volume: number) => void;
}

/** Smallest gap between two plays, so a fast double pull does not clip into a buzz. */
const MIN_GAP_MS = 120;

let sound: SoundHandle | null = null;
let loading = false;
let lastPlayedAt = 0;

function fire(current: SoundHandle): void {
  try {
    current.stop(() => {
      try {
        current.play(() => undefined);
      } catch {
        // Audio focus was lost (another app or an active call) — the refresh still runs.
      }
    });
  } catch {
    // Already stopped or released.
  }
}

function createSound(playWhenReady: boolean): void {
  if (sound || loading) return;
  loading = true;
  try {
    // Lazy require keeps the native module out of Jest/unit environments.
    const Sound = require('react-native-sound');
    try {
      Sound.setCategory('Playback', false);
    } catch {
      // Category is unavailable on some platforms; play() still works.
    }
    sound = new Sound(require('../assets/refreshToing.wav'), (error: unknown) => {
      loading = false;
      const current = sound;
      if (!current) return;
      if (error) {
        try {
          current.release();
        } catch {
          // Already released.
        }
        sound = null;
        return;
      }
      try {
        current.setNumberOfLoops(0);
        current.setVolume(0.55);
      } catch {
        // Volume is optional; the default level is still audible.
      }
      // The pull that triggered the load still gets its confirmation, not a silent first refresh.
      if (playWhenReady) fire(current);
    });
  } catch {
    loading = false;
    sound = null;
  }
}

/** Play the reload "toing". Safe to call from any surface, at any time. */
export function playRefreshToing(): void {
  const now = Date.now();
  if (now - lastPlayedAt < MIN_GAP_MS) return;
  lastPlayedAt = now;
  if (!sound) {
    createSound(true);
    return;
  }
  fire(sound);
}

/**
 * Wrap a refresh callback so it plays the "toing" and then runs unchanged. Used by surfaces that
 * still build a raw `RefreshControl` instead of `AppRefreshControl`.
 */
export function withRefreshToing(fn: () => void): () => void {
  return () => {
    playRefreshToing();
    fn();
  };
}
