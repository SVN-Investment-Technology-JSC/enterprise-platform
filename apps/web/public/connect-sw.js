/* Service worker của cổng khách SVN Connect: nhận Web Push tin mới và mở đúng hội thoại khi bấm. Không lưu dữ liệu chat. */
const SHELL_CACHE = 'connect-shell-v1';
const OFFLINE_URL = '/connect-offline.html';

self.addEventListener('install', (event) => {
  // Chỉ lưu trang "Mất kết nối" nhỏ; KHÔNG lưu trang hay dữ liệu chat (nội dung khách không nằm trong bộ nhớ đệm của trình duyệt).
  event.waitUntil(caches.open(SHELL_CACHE).then((cache) => cache.add(OFFLINE_URL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (event) =>
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((key) => key !== SHELL_CACHE && key.startsWith('connect-')).map((key) => caches.delete(key)))).then(() => self.clients.claim()),
  ),
);

// Mở trang khi mất mạng: hiện trang "Mất kết nối" thay vì lỗi của trình duyệt. Mọi yêu cầu khác (API, tệp) đi thẳng ra mạng.
self.addEventListener('fetch', (event) => {
  if (event.request.mode !== 'navigate') return;
  event.respondWith(fetch(event.request).catch(() => caches.match(OFFLINE_URL).then((cached) => cached || Response.error())));
});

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
  // Chỉ đường dẫn tương đối của chính cổng (`/<mã-dn>/chat/<id>`); mọi địa chỉ khác (kể cả //host) về trang chủ cổng.
  const raw = event.notification.data && event.notification.data.url;
  const path = typeof raw === 'string' && raw.startsWith('/') && !raw.startsWith('//') ? raw : '/';
  const target = new URL(path, self.location.origin).href;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      const same = clients.find((client) => client.url.startsWith(self.location.origin));
      if (same && 'navigate' in same) return same.navigate(target).then((c) => (c || same).focus());
      return self.clients.openWindow(target);
    }),
  );
});
