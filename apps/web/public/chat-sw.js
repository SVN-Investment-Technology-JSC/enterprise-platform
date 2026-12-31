/*
 * Service worker của chat nội bộ: nhận thông báo đẩy (Web Push) và hiện thông báo của Windows/hệ điều hành, kể cả khi
 * người dùng đã đóng hết tab ERP (trình duyệt vẫn chạy nền).
 *
 * Đặt ở gốc trang nên phạm vi là cả hệ thống (kể cả các phân hệ dưới /modules). Không có trình xử lý `fetch`: service
 * worker này không chặn hay lưu đệm bất kỳ request nào của trang.
 */
const NOTICE_ICON = '/brand-icon-192.png';
/** Thông báo "đã thu hồi" thay thông báo cũ thì để người dùng kịp thấy rồi tự đóng. */
const RECALL_LINGER_MS = 3000;

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

function isLooking(client) {
  return client.focused === true && client.visibilityState === 'visible';
}

self.addEventListener('push', (event) => {
  event.waitUntil(
    (async () => {
      let message;
      try {
        message = event.data ? event.data.json() : null;
      } catch {
        return;
      }
      if (message && message.type === 'chat.recalled') {
        await replaceRecalled(message);
        return;
      }
      if (!message || message.type !== 'chat.message' || typeof message.title !== 'string') return;
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      // Người dùng đang nhìn một trang ERP: trang tự báo (toast trong trang), không hiện thêm thông báo hệ điều hành.
      if (windows.some(isLooking)) return;
      await self.registration.showNotification(message.title, {
        body: typeof message.body === 'string' ? message.body : '',
        icon: typeof message.icon === 'string' ? message.icon : NOTICE_ICON,
        badge: NOTICE_ICON,
        // Cùng thẻ với thông báo trang tự tạo (nếu tab còn mở ở nền): thông báo sau thay thông báo trước, không trùng.
        tag: typeof message.tag === 'string' ? message.tag : undefined,
        // Một thông báo cho mỗi cuộc (thẻ theo cuộc): tin mới thay thông báo cũ nhưng vẫn rung/kêu để người dùng biết có tin mới.
        renotify: typeof message.tag === 'string',
        // `external`: hội thoại khách (ERP Connect) chen trong danh sách chat, không phải cuộc của chat nội bộ.
        data: { url: message.url, conversationId: message.conversationId, workId: message.workId, external: message.external === true },
      });
    })(),
  );
});

/**
 * Tin bị thu hồi: thông báo của tin đó (cùng `tag`) còn trên máy thì thay bằng thông báo trung tính, để vài giây rồi
 * đóng. Không còn thông báo nào cùng thẻ thì vẫn phải hiện một thông báo cho mỗi lần đẩy (trình duyệt bắt buộc khi không
 * có trang ERP nào đang hiển thị, nếu không sẽ tự hiện thông báo mặc định), nên hiện rồi đóng ngay để không để lại gì.
 * Người dùng đang nhìn trang ERP thì trình duyệt không bắt hiện, bỏ qua như tin thường. Thông báo đã đọc hoặc chụp lại
 * thì không rút lại được.
 */
async function replaceRecalled(message) {
  if (typeof message.tag !== 'string' || !(message.tag.startsWith('ep-chat:') || message.tag.startsWith('ep-chat-c:') || message.tag.startsWith('ep-chat-w:'))) return;
  const tag = message.tag;
  const existing = await self.registration.getNotifications({ tag });
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  if (existing.length === 0 && windows.some(isLooking)) return;
  await self.registration.showNotification(typeof message.title === 'string' ? message.title : 'Tin nhắn đã được thu hồi', {
    body: typeof message.body === 'string' ? message.body : '',
    icon: typeof message.icon === 'string' ? message.icon : NOTICE_ICON,
    badge: NOTICE_ICON,
    tag,
    renotify: false,
    silent: true,
    data: { url: message.url, conversationId: message.conversationId },
  });
  if (existing.length > 0) await new Promise((resolve) => setTimeout(resolve, RECALL_LINGER_MS));
  for (const notification of await self.registration.getNotifications({ tag })) notification.close();
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  const conversationId = typeof data.conversationId === 'string' ? data.conversationId : '';
  // Chat công việc / trao đổi chung dự án: `workId` là id công việc hoặc dự án (tab "Dự án & Công việc"), `conversationId` là id kênh.
  const workId = typeof data.workId === 'string' ? data.workId : '';
  const url = typeof data.url === 'string' && data.url.startsWith('/') ? data.url : '/dashboard';
  const external = data.external === true;
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      // Còn tab ERP đang mở: đưa tab đó lên và bảo nó mở đúng cuộc trò chuyện; không thì mở tab mới.
      const target = windows.find(isLooking) || windows[0];
      if (target) {
        await target.focus();
        // Hội thoại khách: trang mở trong khung chat nếu có trong danh sách của mình, không thì tự chuyển tới `url`.
        target.postMessage(external ? { type: 'ep-chat:open', conversationId, external: true, url } : { type: 'ep-chat:open', conversationId, workId });
        return;
      }
      await self.clients.openWindow(url);
    })(),
  );
});
