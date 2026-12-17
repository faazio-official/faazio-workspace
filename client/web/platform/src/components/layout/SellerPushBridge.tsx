"use client";
import { useEffect } from "react";
import { useSession } from "@/lib/hooks/useSession";
import { registerShellPushDevice } from "@/lib/notifications/alertManager";

/**
 * Bridges the native Android seller shell's FCM token into the portal session. The native shell owns
 * Firebase (the WebView cannot receive FCM) and injects `window.__faazioPushToken`; this component
 * registers that token through the authenticated same-origin gateway proxy tagged
 * `platform: "android_shell"`. Permission checks/asks live in `useAlertPermissionStore` through the
 * `window.FaazioShell` bridge, so a signed-in shell only registers once the seller granted alerts.
 */
export function SellerPushBridge() {
  const session = useSession();

  useEffect(() => {
    if (!session) return;
    const register = () => {
      void registerShellPushDevice();
    };
    register();
    window.addEventListener("faazio-push-token", register);
    return () => window.removeEventListener("faazio-push-token", register);
  }, [session]);

  return null;
}
