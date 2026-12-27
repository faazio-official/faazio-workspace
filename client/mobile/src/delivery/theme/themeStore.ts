import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';
import { gateway } from '@/services/api/GatewayClient';
import { DELIVERY } from '@/theme/deliveryTokens';
import { COCKPIT, DARK_COCKPIT, type CockpitPalette } from './tokens';

const STORAGE_KEY = 'faazio.delivery.theme';

interface ThemeState {
  dark: boolean;
  hydrated: boolean;
  setDark: (dark: boolean, opts?: { persistRemote?: boolean }) => void;
  hydrate: (dark?: boolean) => Promise<void>;
}

export const useCockpitTheme = create<ThemeState>()((set, get) => ({
  dark: false,
  hydrated: false,
  setDark: (dark, opts) => {
    set({ dark, hydrated: true });
    void AsyncStorage.setItem(STORAGE_KEY, dark ? 'dark' : 'light').catch(() => undefined);
    if (opts?.persistRemote !== false) {
      // Best-effort sync: the local toggle always wins immediately; a failed write is retried on
      // the next Settings visit rather than reverting the UI.
      void gateway.updateDeliveryPreferences({ darkTheme: dark }).catch(() => undefined);
    }
  },
  hydrate: async (remoteDark) => {
    if (get().hydrated) return;
    let dark = remoteDark;
    if (dark === undefined) {
      const stored = await AsyncStorage.getItem(STORAGE_KEY).catch(() => null);
      dark = stored === 'dark';
    }
    set({ dark: Boolean(dark), hydrated: true });
  },
}));

/**
 * Theme palette plus the shared delivery geometry and tonal aliases, so every delivery screen
 * reads colours from the live palette (`C.ink`, `C.surface`, ...) and flips with the Settings
 * dark-theme toggle. Static imports of `DELIVERY` colours must never appear in screens.
 */
export type DeliveryTheme = CockpitPalette & {
  surface: string;
  surfaceAlt: string;
  brandTint: string;
  brandDark: string;
  successTint: string;
  warningTint: string;
  dangerTint: string;
  info: string;
  infoTint: string;
  neutral: string;
  neutralTint: string;
  space: typeof DELIVERY.space;
  radius: typeof DELIVERY.radius;
  touch: typeof DELIVERY.touch;
};

const buildTheme = (palette: CockpitPalette): DeliveryTheme =>
  Object.assign({}, palette, {
    surface: palette.canvas,
    surfaceAlt: palette.hudSoft,
    brandTint: palette.brandSoft,
    brandDark: palette.brandDeep,
    successTint: palette.successSoft,
    warningTint: palette.warningSoft,
    dangerTint: palette.dangerSoft,
    info: palette.brand,
    infoTint: palette.brandSoft,
    neutral: palette.inkMuted,
    neutralTint: palette.hudSoft,
    space: DELIVERY.space,
    radius: DELIVERY.radius,
    touch: DELIVERY.touch,
  });

const LIGHT_THEME = buildTheme(COCKPIT as CockpitPalette);
const DARK_THEME = buildTheme(DARK_COCKPIT);

/** Palette for the current theme. Screens must read colours from here, never raw hex. */
export function useCockpitColors(): DeliveryTheme {
  const dark = useCockpitTheme((s) => s.dark);
  return dark ? DARK_THEME : LIGHT_THEME;
}
