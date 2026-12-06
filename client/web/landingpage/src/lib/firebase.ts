import { getApp, getApps, initializeApp, type FirebaseApp } from "firebase/app";
import { getAuth, type Auth } from "firebase/auth";
import { firebaseConfig } from "./config";

let cached: FirebaseApp | null = null;

/**
 * Firebase Auth for the browser, or null when the build has no Firebase Web config.
 *
 * Initialised once per tab; the landing page is server-rendered, so callers must only use this
 * inside an effect/event handler (never during SSR).
 */
export function firebaseAuth(): Auth | null {
  if (typeof window === "undefined") return null;
  const config = firebaseConfig();
  if (!config) return null;
  if (!cached) {
    cached = getApps().length > 0 ? getApp() : initializeApp(config);
  }
  return getAuth(cached);
}
