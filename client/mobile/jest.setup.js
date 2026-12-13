// Shared Jest setup (intentionally minimal).
//
// No fixtures are presented as live data and no fake latency is introduced: tests mock the
// GatewayClient network seam explicitly per-file, per AGENTS.md "No mocked setup".
//
// Only platform glue that has no JS implementation under Jest is mocked here (safe-area insets and
// icon components). Business logic and screens are rendered for real.

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  SafeAreaProvider: ({ children }) => children,
  SafeAreaView: ({ children }) => children,
}));

// react-native-maps is a native TurboModule with no JS fallback under Jest. A minimal stub keeps
// the map-first screens (Dashboard, Route, offer sheet) renderable in unit tests.
jest.mock('react-native-maps', () => {
  const React = require('react');
  const MapView = (props) => React.createElement('MapView', props, props.children);
  MapView.Animated = MapView;
  MapView.UrlTile = (props) => React.createElement('UrlTile', props);
  MapView.Marker = (props) => React.createElement('Marker', props, props.children);
  MapView.Circle = (props) => React.createElement('Circle', props);
  MapView.Polyline = (props) => React.createElement('Polyline', props);
  MapView.ProviderPropType = 'string';
  return { __esModule: true, default: MapView, MapView, Animated: MapView };
});


jest.mock('lucide-react-native', () => new Proxy({}, { get: () => () => null }));

// AsyncStorage is a native module with no JS fallback under Jest. Its own official mock keeps the
// stores (language, theme, location, onboarding) renderable in unit tests.
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);


// Firebase's native SDK ships ESM-only builds that Jest's CommonJS runtime cannot `require` (the
// suites that import it through GatewayClient fail with "Must use import to load ES Module"), and it
// has no JS implementation under Jest. Only the native seam is stubbed here: OTP, session and push
// logic still runs for real, and a suite that needs different Firebase behaviour re-mocks these two
// itself (see src/services/__tests__/firebaseAuth.timeout.test.ts).
jest.mock('@react-native-firebase/app', () => ({
  getApps: () => [],
  getApp: () => ({ options: {} }),
  initializeApp: () => ({ options: {} }),
  deleteApp: () => Promise.resolve(),
  getUtils: () => ({}),
}));

jest.mock('@react-native-firebase/auth', () => {
  const auth = { currentUser: null, settings: {}, onAuthStateChanged: () => () => {} };
  return {
    getAuth: () => auth,
    signInWithPhoneNumber: () => Promise.reject(new Error('firebase auth is stubbed under Jest')),
    signOut: () => Promise.resolve(),
  };
});
