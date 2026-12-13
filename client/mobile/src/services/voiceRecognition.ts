/**
 * Voice capture for search. Wraps the native speech recognizer, returning up to
 * three alternative transcriptions so the gateway can fuzzy-match the dish the
 * shopper meant (the same candidates the `/search/voice` endpoint accepts).
 *
 * This is a bare React Native app, so the Expo-only `expo-speech-recognition`
 * module is intentionally not used. The native module is imported lazily so a
 * JS-only test/build without it still type-checks and the screen degrades to a
 * clear "voice unavailable" state instead of crashing at import time.
 */

type VoiceModule = typeof import('@react-native-voice/voice').default;

let cached: VoiceModule | null | undefined;

function voiceModule(): VoiceModule | null {
  if (cached !== undefined) return cached;
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    cached = require('@react-native-voice/voice').default as VoiceModule;
  } catch {
    cached = null;
  }
  return cached;
}

/**
 * Speech locale for a Faazio language id. Falls back to Indian English.
 *
 * One `*-IN` locale per shipped language, so a shopper who reads Kannada can speak Kannada. A device
 * with no offline voice pack for that locale fires `onError` and the caller retries the phrase in
 * English — that fallback is why this stays a plain map rather than probing the device first.
 */
export function speechLocaleForLanguage(language: string | undefined): string {
  switch ((language ?? 'en').toLowerCase()) {
    case 'ta':
      return 'ta-IN';
    case 'kn':
      return 'kn-IN';
    case 'ml':
      return 'ml-IN';
    case 'te':
      return 'te-IN';
    case 'hi':
      return 'hi-IN';
    default:
      return 'en-IN';
  }
}

export interface VoiceHandlers {
  onPartial?: (text: string) => void;
  /** Final, best-first alternatives (up to three). */
  onFinal: (candidates: string[]) => void;
  onError: (message: string) => void;
}

let collected: string[] = [];
let finalised = false;
let settleTimer: ReturnType<typeof setTimeout> | null = null;

function reset() {
  collected = [];
  finalised = false;
  if (settleTimer) {
    clearTimeout(settleTimer);
    settleTimer = null;
  }
}

function push(values: string[] | undefined) {
  for (const v of values ?? []) {
    const text = v.trim();
    if (text && !collected.includes(text)) collected.push(text);
  }
  return collected.slice(0, 3);
}

/**
 * Starts listening. Returns a stop function; call `cancelVoiceCapture` instead to
 * discard the utterance. Safe to call when the native module is missing — the
 * promise rejects and the caller shows an inline error.
 */
export async function startVoiceCapture(
  locale: string,
  handlers: VoiceHandlers,
): Promise<() => void> {
  const Voice = voiceModule();
  if (!Voice) {
    throw new Error('Voice search is not available on this build.');
  }
  reset();

  const finish = () => {
    if (settleTimer) {
      clearTimeout(settleTimer);
      settleTimer = null;
    }
    if (finalised) return;
    finalised = true;
    if (collected.length === 0) {
      handlers.onError('Didn’t catch that. Try again.');
      return;
    }
    handlers.onFinal(collected.slice(0, 3));
  };
  // Android delivers the alternatives in one final event; iOS sends the best
  // transcription in onSpeechResults and the full alternatives in
  // onSpeechPartialResults immediately after. Debouncing lets both land before
  // we commit, so iOS keeps its alternatives too.
  const schedule = () => {
    if (settleTimer) clearTimeout(settleTimer);
    settleTimer = setTimeout(finish, 700);
  };
  const absorb = (values: string[] | undefined, partial: boolean) => {
    const top = push(values);
    if (partial && top[0]) handlers.onPartial?.(top[0]);
    schedule();
  };

  Voice.onSpeechPartialResults = (e) => absorb(e.value, true);
  Voice.onSpeechResults = (e) => absorb(e.value, false);
  Voice.onSpeechRecognized = (e) => {
    if (e.isFinal) finish();
  };
  Voice.onSpeechEnd = () => finish();
  Voice.onSpeechError = (e) => {
    if (finalised) return;
    finalised = true;
    const code = e.error?.code ?? '';
    // 7/"no-speech" is a normal silent tap, not a failure worth alarming the user about.
    if (code === '7' || /no.?speech/i.test(e.error?.message ?? '')) {
      handlers.onError('Didn’t catch that. Try again.');
    } else {
      handlers.onError(e.error?.message ?? 'Voice search failed. Try again.');
    }
  };

  const options = {
    EXTRA_PARTIAL_RESULTS: true,
    EXTRA_MAX_RESULTS: 3,
    EXTRA_LANGUAGE_MODEL: 'LANGUAGE_MODEL_FREE_FORM',
  };
  try {
    await Voice.start(locale, options);
  } catch {
    // Some iOS versions do not ship a ta-IN recognizer. Retrying in Indian
    // English still captures the phonetic English dish name ("masala dosa"),
    // which the server matches against the same alias index.
    if (locale !== 'en-IN') {
      try {
        await Voice.start('en-IN', options);
        return stopVoiceCapture;
      } catch {
        // fall through to the error below
      }
    }
    handlers.onError('Voice search is not available for this language on this device.');
  }

  return stopVoiceCapture;
}

export async function stopVoiceCapture(): Promise<void> {
  const Voice = voiceModule();
  if (!Voice) return;
  try {
    await Voice.stop();
  } catch {
    // already stopped — nothing to do
  }
}

export async function cancelVoiceCapture(): Promise<void> {
  const Voice = voiceModule();
  if (!Voice) return;
  try {
    await Voice.cancel();
  } catch {
    // ignore
  }
}

export async function isVoiceAvailable(): Promise<boolean> {
  const Voice = voiceModule();
  if (!Voice) return false;
  try {
    return (await Voice.isAvailable()) === 1;
  } catch {
    return false;
  }
}
