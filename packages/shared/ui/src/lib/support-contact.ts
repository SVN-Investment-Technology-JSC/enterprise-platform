/**
 * Thông tin "Liên hệ quản trị" do super admin cấu hình (một bộ chung cho mọi công ty) và các hàm thuần để dựng danh sách
 * liên hệ bấm được. Hình dạng khớp `PlatformSupportContact` trong `@enterprise-platform/contracts-tenancy`; khai báo lại
 * ở đây để thư viện UI dùng chung không phụ thuộc gói hợp đồng.
 */
import { authFetch } from './auth-fetch';

export interface SupportContactInfo {
  readonly displayName?: string | null;
  readonly phone?: string | null;
  readonly email?: string | null;
  readonly zalo?: string | null;
  readonly website?: string | null;
  readonly workingHours?: string | null;
  readonly message?: string | null;
  readonly updatedAt?: string | null;
}

export type SupportContext = 'limit' | 'feature' | 'trial_expired' | 'general';

export const SUPPORT_CONTACT_URL = '/api/platform/v1/tenant/support-contact';
export const SUPPORT_CONTACT_TTL_MS = 60_000;
export const SUPPORT_CONTACT_OPEN_EVENT = 'ep-support-contact:open';
export const NO_CONTACT_TEXT = 'Vui lòng liên hệ quản trị hệ thống.';

export interface SupportContactOpenDetail {
  readonly context: SupportContext;
  /** Lời giải thích hiện ở đầu hộp thoại (thường là `message` của máy chủ). */
  readonly message?: string | null;
  /** Đã có sẵn thông tin liên hệ (ví dụ từ API hạn mức) thì không phải tải lại. */
  readonly contact?: SupportContactInfo | null;
}

export type ContactItemKind = 'phone' | 'email' | 'zalo' | 'website' | 'hours';

export interface ContactItem {
  readonly kind: ContactItemKind;
  readonly label: string;
  readonly value: string;
  /** Liên kết bấm được; `null` khi giá trị không đủ chắc chắn để tạo liên kết (vẫn hiện chữ). */
  readonly href: string | null;
  readonly copyable: boolean;
}

function clean(value: string | null | undefined): string | null {
  const text = value?.trim();
  return text ? text : null;
}

function phoneDigits(value: string): string {
  const compact = value.replace(/[^\d+]/g, '');
  return compact.startsWith('+') ? `+${compact.slice(1).replace(/\+/g, '')}` : compact.replace(/\+/g, '');
}

/** `tel:` chỉ khi có từ 6 chữ số; còn lại chỉ hiện chữ. */
export function phoneHref(value: string): string | null {
  const compact = phoneDigits(value);
  return compact.replace(/\D/g, '').length >= 6 ? `tel:${compact}` : null;
}

export function emailHref(value: string): string | null {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) ? `mailto:${value}` : null;
}

/** Chỉ nhận http/https (loại `javascript:` và các lược đồ khác); thiếu lược đồ thì thêm `https://`. */
export function webHref(value: string): string | null {
  const candidate = /^[a-z][a-z0-9+.-]*:/i.test(value) ? value : `https://${value}`;
  try {
    const url = new URL(candidate);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : null;
  } catch {
    return null;
  }
}

/** Zalo là số điện thoại (mở zalo.me/số) hoặc đường dẫn zalo; giá trị khác chỉ hiện chữ và cho sao chép. */
export function zaloHref(value: string): string | null {
  if (/^\+?[\d\s.\-()]+$/.test(value)) {
    const digits = phoneDigits(value).replace(/\D/g, '');
    return digits.length >= 6 ? `https://zalo.me/${digits}` : null;
  }
  if (/^(https?:\/\/)?(www\.)?(zalo\.me|chat\.zalo\.me)\//i.test(value)) return webHref(value);
  return null;
}

/** Danh sách liên hệ theo thứ tự cố định: điện thoại, email, Zalo, website, giờ làm việc. Trường trống bị bỏ. */
export function buildContactItems(contact: SupportContactInfo | null | undefined): ContactItem[] {
  if (!contact) return [];
  const items: ContactItem[] = [];
  const phone = clean(contact.phone);
  if (phone) items.push({ kind: 'phone', label: 'Điện thoại', value: phone, href: phoneHref(phone), copyable: true });
  const email = clean(contact.email);
  if (email) items.push({ kind: 'email', label: 'Email', value: email, href: emailHref(email), copyable: true });
  const zalo = clean(contact.zalo);
  if (zalo) items.push({ kind: 'zalo', label: 'Zalo', value: zalo, href: zaloHref(zalo), copyable: true });
  const website = clean(contact.website);
  if (website) items.push({ kind: 'website', label: 'Website', value: website, href: webHref(website), copyable: true });
  const hours = clean(contact.workingHours);
  if (hours) items.push({ kind: 'hours', label: 'Giờ làm việc', value: hours, href: null, copyable: false });
  return items;
}

/** Super admin đã nhập gì đó chưa (tên, lời nhắn hoặc ít nhất một cách liên hệ). */
export function hasContactInfo(contact: SupportContactInfo | null | undefined): boolean {
  if (!contact) return false;
  return buildContactItems(contact).length > 0 || clean(contact.message) !== null || clean(contact.displayName) !== null;
}

export function supportContextTitle(context: SupportContext): string {
  switch (context) {
    case 'limit':
      return 'Đã hết hạn mức của gói';
    case 'feature':
      return 'Tính năng chưa được bật cho công ty';
    case 'trial_expired':
      return 'Đã hết thời gian dùng thử';
    default:
      return 'Liên hệ quản trị';
  }
}

let cached: { readonly at: number; readonly promise: Promise<SupportContactInfo | null> } | undefined;

/** Tải lười thông tin liên hệ (mọi người dùng đăng nhập của công ty gọi được), cache ngắn; lỗi trả `null`, không giữ cache. */
export function loadSupportContact(options: { now?: number } = {}): Promise<SupportContactInfo | null> {
  const now = options.now ?? Date.now();
  if (cached && now - cached.at < SUPPORT_CONTACT_TTL_MS) return cached.promise;
  const promise = authFetch(SUPPORT_CONTACT_URL, { cache: 'no-store' })
    .then(async (response) => (response.ok ? ((await response.json()) as SupportContactInfo) : null))
    .catch(() => null);
  cached = { at: now, promise };
  void promise.then((value) => {
    if (value === null && cached?.promise === promise) cached = undefined;
  });
  return promise;
}

export function resetSupportContactCache(): void {
  cached = undefined;
}

/** Mở hộp thoại "Liên hệ quản trị" (do `Toaster` đảm nhiệm); nhiều lần liên tiếp chỉ có một hộp thoại. */
export function openSupportContactDialog(detail: SupportContactOpenDetail): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<SupportContactOpenDetail>(SUPPORT_CONTACT_OPEN_EVENT, { detail }));
}
