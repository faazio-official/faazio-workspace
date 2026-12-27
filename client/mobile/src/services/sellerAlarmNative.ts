import { DeviceEventEmitter, NativeModules, Platform } from 'react-native';

/**
 * Seller-only native alarm bridge (`SellerAlertModule`, Android seller flavor). Every method is a
 * safe no-op when the native module is absent (iOS build, unit tests) so the WebView shell never
 * crashes; the JS beep fallback still runs in that case.
 */

export interface SellerAlertHealth {
  sdkInt: number;
  notificationsEnabled: boolean;
  fullScreenIntentAllowed: boolean;
  alarmVolume: number;
  alarmMaxVolume: number;
  dndActive: boolean;
  ringerMode: number;
  ignoringBatteryOptimizations: boolean;
  alarmRunning: boolean;
}

export interface SellerNativeAlertEvent {
  orderId: string | null;
  kind: string | null;
  vertical: string | null;
  expiresAt: string | null;
}

interface SellerAlertNativeModule {
  startAlarm(orderId: string, burstMs: number): Promise<boolean>;
  stopAlarm(orderId: string | null): Promise<boolean>;
  ringTest(): Promise<boolean>;
  getAlertHealth(): Promise<SellerAlertHealth>;
  openFullScreenIntentSettings(): Promise<boolean>;
  openSoundSettings(): Promise<boolean>;
  openNotificationSettings(): Promise<boolean>;
  openBatteryOptimizationSettings(): Promise<boolean>;
  openDndSettings(): Promise<boolean>;
}

const NATIVE_EVENT = 'FaazioSellerAlert';

function nativeModule(): SellerAlertNativeModule | null {
  if (Platform.OS !== 'android') return null;
  const mod = (NativeModules as Record<string, unknown>).SellerAlertModule as
    | SellerAlertNativeModule
    | undefined;
  return mod ?? null;
}

export function hasNativeSellerAlarm(): boolean {
  return nativeModule() !== null;
}

export function startNativeSellerAlarm(orderId: string, burstMs: number): void {
  const mod = nativeModule();
  if (!mod) return;
  const bounded = Math.max(30_000, Math.min(45_000, Number.isFinite(burstMs) ? burstMs : 45_000));
  void mod.startAlarm(orderId, bounded).catch(() => undefined);
}

export function stopNativeSellerAlarm(orderId?: string | null): void {
  const mod = nativeModule();
  if (!mod) return;
  void mod.stopAlarm(orderId ?? null).catch(() => undefined);
}

export const sellerAlertNative = {
  available: hasNativeSellerAlarm,
  startAlarm: startNativeSellerAlarm,
  stopAlarm: stopNativeSellerAlarm,
  async ringTest(): Promise<boolean> {
    const mod = nativeModule();
    if (!mod) return false;
    try {
      return await mod.ringTest();
    } catch {
      return false;
    }
  },
  async getAlertHealth(): Promise<SellerAlertHealth | null> {
    const mod = nativeModule();
    if (!mod) return null;
    try {
      return await mod.getAlertHealth();
    } catch {
      return null;
    }
  },
  openFullScreenIntentSettings(): void {
    void nativeModule()?.openFullScreenIntentSettings().catch(() => undefined);
  },
  openSoundSettings(): void {
    void nativeModule()?.openSoundSettings().catch(() => undefined);
  },
  openNotificationSettings(): void {
    void nativeModule()?.openNotificationSettings().catch(() => undefined);
  },
  openBatteryOptimizationSettings(): void {
    void nativeModule()?.openBatteryOptimizationSettings().catch(() => undefined);
  },
  openDndSettings(): void {
    void nativeModule()?.openDndSettings().catch(() => undefined);
  },
  subscribe(listener: (event: SellerNativeAlertEvent) => void): () => void {
    const sub = DeviceEventEmitter.addListener(
      NATIVE_EVENT,
      (raw: Partial<SellerNativeAlertEvent> | undefined) => {
        listener({
          orderId: typeof raw?.orderId === 'string' ? raw.orderId : null,
          kind: typeof raw?.kind === 'string' ? raw.kind : null,
          vertical: typeof raw?.vertical === 'string' ? raw.vertical : null,
          expiresAt: typeof raw?.expiresAt === 'string' ? raw.expiresAt : null,
        });
      },
    );
    return () => sub.remove();
  },
};
