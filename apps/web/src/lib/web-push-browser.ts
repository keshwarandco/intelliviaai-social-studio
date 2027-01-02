export interface BrowserWebPushPayload {
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
  expirationTime?: number | null;
}

export function resolveVapidPublicKey(override?: string): string {
  return (override ?? process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY ?? '').trim();
}

export function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export function isBrowserWebPushAvailable(vapidOverride?: string): {
  available: boolean;
  reason?: string;
} {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return { available: false, reason: 'Browser push notifications require a browser environment.' };
  }
  if (!('Notification' in window) || !('serviceWorker' in navigator) || !('PushManager' in window)) {
    return {
      available: false,
      reason: 'Browser push notifications are unavailable in this browser or non-HTTPS context.',
    };
  }
  if (!resolveVapidPublicKey(vapidOverride)) {
    return {
      available: false,
      reason: 'Browser push notifications are unavailable until VAPID public key is configured.',
    };
  }
  return { available: true };
}

export async function subscribeBrowserWebPush(
  vapidOverride?: string
): Promise<BrowserWebPushPayload> {
  const check = isBrowserWebPushAvailable(vapidOverride);
  if (!check.available) {
    throw new Error(check.reason ?? 'Browser push notifications are unavailable.');
  }

  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    throw new Error('Notification permission was not granted.');
  }

  const vapidKey = resolveVapidPublicKey(vapidOverride);
  const existingReg = await navigator.serviceWorker.getRegistration();
  const registration = existingReg ?? (await navigator.serviceWorker.register('/sw.js'));
  const subscription = await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: urlBase64ToUint8Array(vapidKey) as BufferSource,
  });

  const json = subscription.toJSON();
  const endpoint = json.endpoint?.trim();
  const p256dh = json.keys?.p256dh?.trim();
  const auth = json.keys?.auth?.trim();
  if (!endpoint || !p256dh || !auth) {
    throw new Error('Browser push subscription did not return valid VAPID keys.');
  }

  return {
    endpoint,
    keys: { p256dh, auth },
    expirationTime: json.expirationTime ?? null,
  };
}
