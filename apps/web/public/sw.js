function resolveSafeNotificationUrl(rawUrl, fallback) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return fallback;
  try {
    const resolved = new URL(rawUrl.trim(), self.location.origin);
    if (resolved.protocol === 'https:' || resolved.origin === self.location.origin) {
      return resolved.href;
    }
  } catch {
    return fallback;
  }
  return fallback;
}

self.addEventListener('push', (event) => {
  const payload = {
    title: 'IntelliviaAI Update',
    body: 'You have a new update.',
    url: '/',
    icon: '',
    tag: '',
  };

  if (event.data) {
    try {
      const parsed = event.data.json();
      if (parsed && typeof parsed === 'object') {
        if (typeof parsed.title === 'string' && parsed.title.trim()) {
          payload.title = parsed.title.trim();
        }
        if (typeof parsed.body === 'string' && parsed.body.trim()) {
          payload.body = parsed.body.trim();
        }
        const rawClickUrl =
          (typeof parsed.clickUrl === 'string' && parsed.clickUrl.trim()) ||
          (typeof parsed.url === 'string' && parsed.url.trim()) ||
          '/';
        payload.url = resolveSafeNotificationUrl(rawClickUrl, '/');
        if (typeof parsed.iconUrl === 'string' && parsed.iconUrl.trim()) {
          payload.icon = resolveSafeNotificationUrl(parsed.iconUrl, '');
        }
        if (typeof parsed.tag === 'string' && parsed.tag.trim()) {
          payload.tag = parsed.tag.trim();
        }
      }
    } catch {
      const text = event.data.text();
      if (text && text.trim()) payload.body = text.trim();
    }
  }

  const options = {
    body: payload.body,
    data: { url: payload.url },
  };
  if (payload.icon) options.icon = payload.icon;
  if (payload.tag) options.tag = payload.tag;

  event.waitUntil(self.registration.showNotification(payload.title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  const targetUrl = resolveSafeNotificationUrl(data.clickUrl || data.url || '/', '/');
  event.waitUntil(self.clients.openWindow(targetUrl));
});
