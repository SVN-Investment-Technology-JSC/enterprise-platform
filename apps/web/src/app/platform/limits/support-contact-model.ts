/**
 * Thông tin liên hệ quản trị nền tảng (một bộ chung cho mọi tenant) và trạng thái gói dùng thử. Hình dạng khớp với
 * `PlatformSupportContact` và `SubscriptionState` backend đang thêm vào `tenant-limits-catalog.ts`; khai báo tại đây tới
 * khi nhánh backend được gộp, lúc đó đổi sang import từ `@enterprise-platform/contracts-tenancy`.
 */

export interface PlatformSupportContact {
  readonly displayName: string | null;
  readonly phone: string | null;
  readonly email: string | null;
  readonly zalo: string | null;
  readonly website: string | null;
  readonly workingHours: string | null;
  readonly message: string | null;
  readonly updatedAt: string | null;
}

export type SetPlatformSupportContactRequest = Partial<Omit<PlatformSupportContact, 'updatedAt'>>;

export type SubscriptionState = 'none' | 'active' | 'trial' | 'trial_expired';

export const CONTACT_FIELDS = ['displayName', 'phone', 'email', 'zalo', 'website', 'workingHours', 'message'] as const;
export type ContactField = (typeof CONTACT_FIELDS)[number];

/** Nháp của form: mọi trường là chuỗi, rỗng nghĩa là không có. */
export type SupportContactDraft = Readonly<Record<ContactField, string>>;

export const EMPTY_CONTACT_DRAFT: SupportContactDraft = {
  displayName: '',
  phone: '',
  email: '',
  zalo: '',
  website: '',
  workingHours: '',
  message: '',
};

export const CONTACT_MAX_LENGTH: Readonly<Record<ContactField, number>> = {
  displayName: 120,
  phone: 30,
  email: 160,
  zalo: 120,
  website: 200,
  workingHours: 160,
  message: 500,
};

export function contactDraftFrom(contact: Partial<PlatformSupportContact> | null | undefined): SupportContactDraft {
  const draft: Record<ContactField, string> = { ...EMPTY_CONTACT_DRAFT };
  for (const field of CONTACT_FIELDS) draft[field] = contact?.[field] ?? '';
  return draft;
}

export function sameContactDraft(a: SupportContactDraft, b: SupportContactDraft): boolean {
  return CONTACT_FIELDS.every((field) => a[field].trim() === b[field].trim());
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** Số điện thoại Việt Nam hoặc quốc tế: cho phép +, khoảng trắng, dấu chấm, gạch ngang, ngoặc; 8 đến 15 chữ số. */
export function isValidPhone(value: string): boolean {
  if (!/^\+?[\d\s().-]+$/.test(value)) return false;
  const digits = value.replace(/\D/g, '');
  return digits.length >= 8 && digits.length <= 15;
}

export function isValidEmail(value: string): boolean {
  return EMAIL.test(value);
}

/** Chỉ nhận địa chỉ http hoặc https có tên miền. */
export function isValidWebsite(value: string): boolean {
  try {
    const url = new URL(value);
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.hostname.includes('.');
  } catch {
    return false;
  }
}

/** Lỗi theo từng trường (chỉ trường có lỗi); rỗng nghĩa là hợp lệ. Trường để trống thì bỏ qua. */
export function validateContactDraft(draft: SupportContactDraft): Partial<Record<ContactField, string>> {
  const errors: Partial<Record<ContactField, string>> = {};
  const phone = draft.phone.trim();
  const email = draft.email.trim();
  const website = draft.website.trim();
  if (phone && !isValidPhone(phone)) errors.phone = 'Số điện thoại không hợp lệ (8 đến 15 chữ số, có thể có + ở đầu).';
  if (email && !isValidEmail(email)) errors.email = 'Email không hợp lệ.';
  if (website && !isValidWebsite(website)) errors.website = 'Website phải bắt đầu bằng http:// hoặc https://.';
  for (const field of CONTACT_FIELDS) {
    if (draft[field].trim().length > CONTACT_MAX_LENGTH[field]) {
      errors[field] ??= `Tối đa ${CONTACT_MAX_LENGTH[field]} ký tự.`;
    }
  }
  return errors;
}

/** Thân `PUT`: chuỗi đã cắt khoảng trắng, rỗng thành `null` (xoá trường). */
export function contactDraftToRequest(draft: SupportContactDraft): SetPlatformSupportContactRequest {
  const body: Record<ContactField, string | null> = {} as Record<ContactField, string | null>;
  for (const field of CONTACT_FIELDS) body[field] = draft[field].trim() === '' ? null : draft[field].trim();
  return body;
}

/** Chưa nhập thông tin nào thì coi như chưa cấu hình (hiện lời nhắc cho super admin). */
export function isContactConfigured(contact: Partial<PlatformSupportContact> | null | undefined): boolean {
  if (!contact) return false;
  return (['phone', 'email', 'zalo', 'website'] as const).some((field) => (contact[field] ?? '').trim() !== '');
}

/** Các dòng của bảng "Liên hệ quản trị" tenant sẽ thấy, theo đúng thứ tự hiển thị. */
export function contactPreviewLines(draft: SupportContactDraft): { label: string; value: string }[] {
  const lines: { label: string; value: string }[] = [];
  const add = (label: string, value: string) => {
    if (value.trim() !== '') lines.push({ label, value: value.trim() });
  };
  add('Điện thoại', draft.phone);
  add('Email', draft.email);
  add('Zalo', draft.zalo);
  add('Website', draft.website);
  add('Giờ làm việc', draft.workingHours);
  return lines;
}

/* ------------------------------------------------------ trạng thái gói */

const DAY_MS = 24 * 60 * 60 * 1000;

/** Số ngày dùng thử còn lại (làm tròn lên, tối thiểu 0); `null` khi không có hạn. */
export function trialDaysLeft(trialEndsAt: string | null | undefined, now: Date = new Date()): number | null {
  if (!trialEndsAt) return null;
  const end = new Date(trialEndsAt).getTime();
  if (Number.isNaN(end)) return null;
  return Math.max(0, Math.ceil((end - now.getTime()) / DAY_MS));
}

/**
 * Trạng thái gói của tenant: ưu tiên `subscriptionState` do máy chủ trả; thiếu thì suy từ gói và hạn dùng thử.
 */
export function resolveSubscriptionState(
  subscription: { planKey: string | null; trialEndsAt: string | null; subscriptionState?: SubscriptionState },
  now: Date = new Date(),
): SubscriptionState {
  if (subscription.subscriptionState) return subscription.subscriptionState;
  const left = trialDaysLeft(subscription.trialEndsAt, now);
  if (left !== null) return new Date(subscription.trialEndsAt as string).getTime() > now.getTime() ? 'trial' : 'trial_expired';
  return subscription.planKey ? 'active' : 'none';
}

export interface SubscriptionStateLabel {
  readonly label: string;
  readonly tone: 'slate' | 'blue' | 'emerald' | 'amber' | 'red';
  /** Câu giải thích thêm, nếu có. */
  readonly note?: string;
}

export function describeSubscriptionState(
  state: SubscriptionState,
  trialEndsAt: string | null | undefined,
  now: Date = new Date(),
): SubscriptionStateLabel {
  switch (state) {
    case 'trial': {
      const left = trialDaysLeft(trialEndsAt, now);
      return { label: left === null ? 'Đang dùng thử' : `Dùng thử còn ${left} ngày`, tone: left !== null && left <= 3 ? 'amber' : 'blue' };
    }
    case 'trial_expired':
      return {
        label: 'Hết hạn dùng thử',
        tone: 'red',
        note: 'Chỉ để cảnh báo, hệ thống không tự chặn tenant. Hãy đặt hạn mức, chuyển gói hoặc gia hạn dùng thử.',
      };
    case 'active':
      return { label: 'Đang hoạt động', tone: 'emerald' };
    default:
      return { label: 'Chưa gắn gói', tone: 'slate' };
  }
}
