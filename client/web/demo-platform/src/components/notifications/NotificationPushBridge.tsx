"use client";
import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { useSession } from "@/lib/hooks/useSession";
import { useAlertPermissionStore } from "@/lib/notifications/alertStore";
import {
  armAlertChime,
  listenForegroundAlerts,
  playAlertChime,
  pushDeepLink,
} from "@/lib/notifications/alertManager";

/**
 * Mounted once in each signed-in console (admin + seller): starts the shared permission store
 * (passive read, live change listeners, token registration) and, only once alerts are granted,
 * subscribes to foreground FCM pushes as an in-app toast with a chime and an Open action.
 * Background pushes are shown and click-routed by `/firebase-messaging-sw.js`; the Android seller
 * shell handles its own native pushes and this bridge stays a no-op for them.
 */
export function NotificationPushBridge({ scope }: { scope: "admin" | "seller" }) {
  const session = useSession();
  const status = useAlertPermissionStore((s) => s.status);
  const router = useRouter();

  useEffect(() => {
    if (!session) return;
    const stopStore = useAlertPermissionStore.getState().start();
    armAlertChime();
    return stopStore;
  }, [session]);

  useEffect(() => {
    if (!session || status !== "granted") return;
    let alive = true;
    let stopPush: (() => void) | undefined;
    void listenForegroundAlerts((payload) => {
      playAlertChime();
      const link = pushDeepLink(payload.data, scope);
      const title = payload.title || "Faazio";
      const body = payload.body || "";
      if (link) {
        toast.message(title, {
          description: body,
          action: {
            label: "Open",
            onClick: () => {
              router.push(link);
            },
          },
        });
      } else {
        toast.message(title, body ? { description: body } : undefined);
      }
    }).then((dispose) => {
      if (alive) stopPush = dispose;
      else dispose();
    });
    return () => {
      alive = false;
      stopPush?.();
    };
  }, [session, status, router, scope]);

  return null;
}
