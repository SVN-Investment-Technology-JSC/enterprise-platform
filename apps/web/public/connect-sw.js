/* Service worker của cổng khách SVN Connect: nhận Web Push tin mới và mở đúng hội thoại khi bấm. Không lưu dữ liệu chat. */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let data = null;
  try {
    data = event.data ? event.data.json() : null;
  } catch {
    data = null;
  }
  if (!data || data.type !== 'connect.message') return;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      // Khách đang xem đúng trang thì không cần báo thêm.
      if (clients.some((client) => client.visibilityState === 'visible' && client.focused)) return undefined;
      return self.registration.showNotification(String(data.title || 'Tin nhắn mới'), {
        body: String(data.body || ''),
        tag: String(data.tag || 'connect'),
        icon: String(data.icon || '/brand-icon-192.png'),
        renotify: true,
        data: { url: typeof data.url === 'string' && data.url.startsWith('/') ? data.url : '/', tenantCode: data.tenantCode, conversationId: data.conversationId },
      });
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = new URL((event.notification.data && event.notification.data.url) || '/', self.location.origin).href;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      const same = clients.find((client) => client.url.startsWith(self.location.origin));
      if (same && 'navigate' in same) return same.navigate(target).then((c) => (c || same).focus());
      return self.clients.openWindow(target);
    }),
  );
});
