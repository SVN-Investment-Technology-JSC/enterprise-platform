'use client';

import { Bell } from 'lucide-react';
import { useEffect, useState } from 'react';
import { customerApi } from './connect-api';
import styles from './connect.module.css';

const urlBase64ToUint8Array = (value: string): Uint8Array<ArrayBuffer> => {
  const padded = (value + '='.repeat((4 - (value.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(padded);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i);
  return out;
};

const supported = () => typeof window !== 'undefined' && 'Notification' in window && 'serviceWorker' in navigator && 'PushManager' in window;
const dismissedKey = (tenantCode: string) => `connect.notify-dismissed.${tenantCode}`;

/** Đăng ký Web Push cho khách: CHỈ gọi khi khách bấm (trình duyệt không cho xin quyền thông báo mà không có thao tác của người dùng). */
export async function enableBrowserNotifications(): Promise<'granted' | 'denied' | 'unsupported'> {
  if (!supported()) return 'unsupported';
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') return 'denied';
  const registration = await navigator.serviceWorker.register('/connect-sw.js');
  await navigator.serviceWorker.ready;
  const { vapidPublicKey } = await customerApi.pushConfig();
  const existing = await registration.pushManager.getSubscription();
  const subscription = existing ?? (await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(vapidPublicKey) }));
  const json = subscription.toJSON();
  if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) return 'denied';
  await customerApi.registerDevice({ kind: 'webpush', token: json.endpoint, keys: { p256dh: json.keys.p256dh, auth: json.keys.auth }, platform: 'web' });
  await customerApi.setNotifications({ browser: true });
  return 'granted';
}

/** Đã cho phép thông báo thì tự làm mới đăng ký đẩy (không hiện hộp xin quyền). */
export async function refreshBrowserSubscription(): Promise<void> {
  if (!supported() || Notification.permission !== 'granted') return;
  await enableBrowserNotifications();
}

/** Đăng xuất: huỷ đăng ký của trình duyệt này ở máy chủ (thiết bị không còn nhận thông báo của khách này). */
export async function unsubscribeBrowserNotifications(): Promise<void> {
  if (!supported()) return;
  const registration = await navigator.serviceWorker.getRegistration('/connect-sw.js');
  const subscription = await registration?.pushManager.getSubscription();
  if (!subscription) return;
  await customerApi.removeDevice({ kind: 'webpush', token: subscription.endpoint }).catch(() => undefined);
  await subscription.unsubscribe().catch(() => undefined);
}

/** Mở hội thoại thì đóng các thông báo cùng thẻ còn trên máy (đã đọc). */
export async function closeConversationNotifications(conversationId: string): Promise<void> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  const registration = await navigator.serviceWorker.getRegistration('/connect-sw.js');
  for (const notification of (await registration?.getNotifications()) ?? []) {
    if ((notification.data as { conversationId?: string } | null)?.conversationId === conversationId) notification.close();
  }
}

/** Thanh mời bật thông báo ở lần vào đầu tiên: một dòng, hai nút. Bấm "Bật" mới hiện hộp xin quyền của trình duyệt. */
export function NotifyPrompt({ tenantName, tenantCode }: { tenantName: string; tenantCode: string }) {
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!supported() || Notification.permission !== 'default') return;
    try {
      if (localStorage.getItem(dismissedKey(tenantCode))) return;
    } catch {
      /* trình duyệt chặn lưu trữ: vẫn hiện */
    }
    setShow(true);
  }, [tenantCode]);
  if (!show) return null;
  const hide = (remember: boolean) => {
    if (remember) {
      try {
        localStorage.setItem(dismissedKey(tenantCode), '1');
      } catch {
        /* bỏ qua */
      }
    }
    setShow(false);
  };
  return (
    <div className={styles.bar} role="status" style={{ margin: 8, padding: '8px 12px', justifyContent: 'space-between' }}>
      <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}><Bell size={16} /> Bật thông báo để nhận tin từ {tenantName || 'doanh nghiệp'}</span>
      <span className={styles.reactions}>
        <button
          type="button"
          className={`${styles.btn} ${styles.btnPrimary}`}
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void enableBrowserNotifications()
              .then((result) => (result === 'granted' ? hide(true) : (setFailed(true), hide(true))))
              .catch(() => setFailed(true))
              .finally(() => setBusy(false));
          }}
        >
          Bật
        </button>
        <button type="button" className={styles.btn} onClick={() => hide(true)}>Để sau</button>
      </span>
      {failed ? <span className={styles.err} role="alert">Chưa bật được</span> : null}
    </div>
  );
}

/** Tuỳ chọn kênh nhận thông báo của khách (Trình duyệt / Ứng dụng / Zalo), mặc định bật. */
export function NotifyPrefs({ zaloAvailable }: { zaloAvailable: boolean }) {
  const [prefs, setPrefs] = useState<{ browser: boolean; app: boolean; zalo: boolean; preview: boolean }>();
  useEffect(() => {
    customerApi.notifications().then(setPrefs).catch(() => undefined);
  }, []);
  if (!prefs) return null;
  const toggle = (key: 'browser' | 'app' | 'zalo' | 'preview') => customerApi.setNotifications({ [key]: !prefs[key] }).then(setPrefs).catch(() => undefined);
  return (
    <div className={styles.card}>
      <strong>Thông báo</strong>
      <label className={styles.reactions}><input type="checkbox" checked={prefs.browser} onChange={() => void toggle('browser')} /> Trình duyệt</label>
      <label className={styles.reactions}><input type="checkbox" checked={prefs.app} onChange={() => void toggle('app')} /> Ứng dụng</label>
      <label className={styles.reactions}><input type="checkbox" checked={prefs.preview} onChange={() => void toggle('preview')} /> Hiện nội dung tin</label>
      {zaloAvailable ? <label className={styles.reactions}><input type="checkbox" checked={prefs.zalo} onChange={() => void toggle('zalo')} /> Zalo</label> : null}
    </div>
  );
}
