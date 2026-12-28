import { CONNECT_DEFAULT_CALL_DEVICE_PREFS, normalizeCallDevicePrefs, type ConnectCallDevicePrefs } from '@enterprise-platform/contracts-connect';

/**
 * "Cuộc gọi & họp online" của cổng khách: tuỳ chọn THEO MÁY (micro/camera khi vào, chuông cuộc gọi đến), lưu localStorage, không gửi lên máy chủ.
 * Phần gọi/họp (màn cuộc gọi, chuông) đọc bằng `readCustomerCallPrefs()`; đổi thì phát sự kiện `connect:call-prefs` trên `window`.
 */
const KEY = 'connect.call-prefs';
export const CUSTOMER_CALL_PREFS_EVENT = 'connect:call-prefs';

export function readCustomerCallPrefs(): ConnectCallDevicePrefs {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? normalizeCallDevicePrefs(JSON.parse(raw)) : CONNECT_DEFAULT_CALL_DEVICE_PREFS;
  } catch {
    return CONNECT_DEFAULT_CALL_DEVICE_PREFS;
  }
}

export function saveCustomerCallPrefs(patch: Partial<ConnectCallDevicePrefs>): ConnectCallDevicePrefs {
  const next = normalizeCallDevicePrefs({ ...readCustomerCallPrefs(), ...patch });
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    /* trình duyệt chặn lưu trữ: chỉ áp trong lần mở này */
  }
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(CUSTOMER_CALL_PREFS_EVENT, { detail: next }));
  return next;
}
