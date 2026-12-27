/* Faazio web push service worker (FCM compat SDK).
 *
 * Registered by src/lib/notifications/alertManager.ts with the Firebase project config in the
 * registration query string, so no secret or build-time config is baked into this static file.
 * Background pushes are shown here and a click routes to the payload's deepLink/url/orderId; the
 * foreground path is the portal's `NotificationPushBridge` (in-app toast + chime).
 */
importScripts("https://www.gstatic.com/firebasejs/10.12.2/firebase-app-compat.js");
importScripts("https://www.gstatic.com/firebasejs/10.12.2/firebase-messaging-compat.js");

const params = new URLSearchParams(self.location.search);
const appId = params.get("appId") || "";
const senderId = params.get("messagingSenderId") || (appId.split(":")[1] || "");
const firebaseConfig = {
  apiKey: params.get("apiKey") || "",
  authDomain: params.get("authDomain") || "",
  projectId: params.get("projectId") || "",
  appId: appId,
  messagingSenderId: senderId,
  storageBucket: params.get("storageBucket") || "",
};

function firstString() {
  for (let i = 0; i < arguments.length; i += 1) {
    if (typeof arguments[i] === "string" && arguments[i]) return arguments[i];
  }
  return "";
}

function absoluteUrl(path) {
  try {
    return new URL(path, self.location.origin).href;
  } catch (e) {
    return self.location.origin + "/";
  }
}

function linkFor(data) {
  const candidate = firstString(data.deepLink, data.url, data.link, data.click_action);
  if (candidate) {
    if (candidate.charAt(0) === "/") return absoluteUrl(candidate);
    if (/^https?:\/\//.test(candidate)) return candidate;
  }
  const kind = firstString(data.kind);
  const orderId = firstString(data.orderId, data.order_id);
  if (orderId) return absoluteUrl("/seller/orders/" + encodeURIComponent(orderId));
  if (kind === "DISH_SUBMITTED") {
    const dishId = firstString(data.dishId);
    return absoluteUrl(
      dishId ? "/admin/super/menus?dishId=" + encodeURIComponent(dishId) : "/admin/super/menus",
    );
  }
  const productId = firstString(data.productId);
  if (kind.indexOf("PRODUCT_") === 0) {
    return absoluteUrl(
      productId
        ? "/admin/super/products?productId=" + encodeURIComponent(productId)
        : "/admin/super/products",
    );
  }
  if (productId) return absoluteUrl("/seller/products/" + encodeURIComponent(productId) + "/edit");
  return "";
}

function messageData(payload) {
  const raw = (payload && payload.data) || {};
  const out = {};
  for (const key of Object.keys(raw)) {
    const value = raw[key];
    if (typeof value === "string") out[key] = value;
    else if (typeof value === "number" || typeof value === "boolean") out[key] = String(value);
  }
  return out;
}

function notificationData(notification) {
  const raw = (notification && notification.data) || {};
  const fcm = raw.FCM_MSG && typeof raw.FCM_MSG === "object" ? raw.FCM_MSG : null;
  if (fcm && fcm.data && typeof fcm.data === "object") {
    const out = {};
    for (const key of Object.keys(fcm.data)) {
      const value = fcm.data[key];
      if (typeof value === "string") out[key] = value;
      else if (typeof value === "number" || typeof value === "boolean") out[key] = String(value);
    }
    return out;
  }
  const out = {};
  for (const key of Object.keys(raw)) {
    if (key === "FCM_MSG") continue;
    const value = raw[key];
    if (typeof value === "string") out[key] = value;
  }
  return out;
}

async function fallbackPath() {
  try {
    const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of clients) {
      if (client.url && client.url.indexOf("/admin/") !== -1) return "/admin/super/notifications";
    }
  } catch (e) {
    // No client list available: the seller inbox is the safe fallback.
  }
  return "/seller/notifications";
}

async function openLink(link, data) {
  const target = link || absoluteUrl(await fallbackPath());
  try {
    const clientList = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of clientList) {
      const url = new URL(client.url);
      const wanted = new URL(target);
      if (url.origin === wanted.origin) {
        if (client.url !== target && "navigate" in client) {
          try {
            await client.navigate(target);
          } catch (e) {
            // Navigation can reject for a window that is still loading; focus it below.
          }
        }
        if ("focus" in client) await client.focus();
        return;
      }
    }
    await self.clients.openWindow(target);
  } catch (e) {
    await self.clients.openWindow(target);
  }
}

self.addEventListener("notificationclick", (event) => {
  const data = notificationData(event.notification);
  const link = linkFor(data);
  // Our handler is registered before the FCM compat SDK's own click handler: stop it so the
  // notification opens the deep link once, never a second bare origin window.
  event.stopImmediatePropagation();
  event.notification.close();
  event.waitUntil(openLink(link, data));
});

if (firebaseConfig.apiKey && firebaseConfig.projectId && firebaseConfig.appId) {
  firebase.initializeApp(firebaseConfig);
  const messaging = firebase.messaging();
  messaging.onBackgroundMessage((payload) => {
    // A notification payload is displayed by FCM itself; show data-only pushes here so the same
    // message never appears twice. Clicks for both paths land in `notificationclick` above.
    if (payload && payload.notification && (payload.notification.title || payload.notification.body)) {
      return;
    }
    const data = messageData(payload);
    const title = firstString(data.title, "Faazio");
    const body = firstString(data.body, data.message);
    if (!title && !body) return;
    const link = linkFor(data);
    const tag = firstString(data.notificationId, data.orderId, data.order_id) || undefined;
    self.registration.showNotification(title || "Faazio", {
      body: body,
      icon: "/android-chrome-192x192.png",
      badge: "/favicon-32x32.png",
      tag: tag,
      data: Object.assign({}, data, { url: link || absoluteUrl("/") }),
    });
  });
}
