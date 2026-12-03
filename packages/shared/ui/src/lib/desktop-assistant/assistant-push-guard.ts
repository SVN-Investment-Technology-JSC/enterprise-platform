'use client';

/**
 * Tránh báo trùng: trên máy đã có trợ lý của CHÍNH người đang đăng nhập (dấu máy + trạng thái `mine`), trợ lý đã báo tin chat bằng
 * thông báo Windows của nó; nếu trình duyệt cũng nhận Web Push chat (chat-sw.js) thì mỗi tin báo hai lần. Khi đó trình duyệt này thôi
 * Web Push (huỷ đăng ký sẵn có, ghi cờ để không tự đăng ký lại). Khi máy đó thành `other`/`gone` (đổi tài khoản, gỡ trợ lý) hoặc
 * trình duyệt không còn dấu máy thì bỏ cờ: lần mở trang sau chat đăng ký Web Push lại như cũ. Không đụng app mobile (FCM).
 *
 * Cờ theo từng người dùng: người khác đăng nhập cùng trình duyệt (trợ lý không phải của họ) vẫn nhận Web Push như thường.
 */

const PUSH_OFF_PREFIX = 'ep-desktop-assistant-push-off:';
/** Cùng khoá với `push-client` của chat: trình duyệt đang nhận push cho ai. */
const PUSH_OWNER_KEY = 'ep-push-owner';
const PUSH_SUBSCRIPTION_PATH = '/api/platform/v1/push/subscription';

/** Trợ lý trên máy này đang báo tin cho người dùng này: chat KHÔNG đăng ký Web Push. */
export function isWebPushHandledByAssistant(userId: string): boolean {
  try {
    return window.localStorage.getItem(PUSH_OFF_PREFIX + userId) === '1';
  } catch {
    return false;
  }
}

function setFlag(userId: string, on: boolean): void {
  try {
    if (on) window.localStorage.setItem(PUSH_OFF_PREFIX + userId, '1');
    else window.localStorage.removeItem(PUSH_OFF_PREFIX + userId);
  } catch {
    // Bộ nhớ bị chặn: chỉ mất phần tránh báo trùng, không hỏng gì.
  }
}

function csrf(): string | undefined {
  const encoded = document.cookie
    .split('; ')
    .find((entry) => entry.startsWith('ep_csrf='))
    ?.slice('ep_csrf='.length);
  if (!encoded) return undefined;
  try {
    return decodeURIComponent(encoded);
  } catch {
    return encoded;
  }
}

/** Huỷ đăng ký Web Push của trình duyệt này (báo máy chủ xoá rồi huỷ ở trình duyệt). Cố gắng tốt nhất, không ném lỗi. */
export async function stopBrowserWebPush(): Promise<void> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  try {
    const registration = await navigator.serviceWorker.getRegistration('/');
    const subscription = await registration?.pushManager?.getSubscription();
    if (!subscription) return;
    const token = csrf();
    await fetch(PUSH_SUBSCRIPTION_PATH, {
      method: 'DELETE',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', ...(token ? { 'x-csrf-token': token } : {}) },
      body: JSON.stringify({ endpoint: subscription.endpoint }),
    }).catch(() => undefined);
    await subscription.unsubscribe();
  } catch {
    // Cố gắng tốt nhất.
  } finally {
    try {
      window.localStorage.removeItem(PUSH_OWNER_KEY);
    } catch {
      // Bỏ qua.
    }
  }
}

/**
 * Áp kết quả kiểm máy này cho người dùng: `mine` → thôi Web Push (ghi cờ, huỷ đăng ký sẵn có); `other`/`gone`/`none` (không có dấu
 * máy) → bỏ cờ để Web Push đăng ký lại ở lần mở trang sau. Kiểm lỗi thì để nguyên.
 */
export function applyAssistantPushRule(userId: string, status: 'mine' | 'other' | 'gone' | 'none'): Promise<void> {
  if (status === 'mine') {
    setFlag(userId, true);
    return stopBrowserWebPush();
  }
  setFlag(userId, false);
  return Promise.resolve();
}
