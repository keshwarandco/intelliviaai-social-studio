self.addEventListener('push', (event) => {
  let payload = { title: 'IntelliviaAI Update', body: 'You have a new update.', url: '/' };
  if (event.data) {
    try {
      const parsed = event.data.json();
      if (parsed && typeof parsed === 'object') {
        if (typeof parsed.title === 'string' && parsed.title.trim()) payload.title = parsed.title.trim();
        if (typeof parsed.body === 'string' && parsed.body.trim()) payload.body = parsed.body.trim();
        if (typeof parsed.url === 'string' && parsed.url.trim()) payload.url = parsed.url.trim();
      }
    } catch {
      const text = event.data.text();
      if (text && text.trim()) payload.body = text.trim();
    }
  }
  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      data: { url: payload.url },
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const rawUrl = (event.notification.data && event.notification.data.url) || '/';
  let targetUrl = '/';
  try {
    const resolved = new URL(rawUrl, self.location.origin);
    if (resolved.protocol === 'https:' || resolved.origin === self.location.origin) {
      targetUrl = resolved.href;
    }
  } catch {
    targetUrl = '/';
  }
  event.waitUntil(self.clients.openWindow(targetUrl));
});
