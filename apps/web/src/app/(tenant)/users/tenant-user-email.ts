import {
  composeTenantEmail,
  isValidTenantEmailSuffix,
  normalizeTenantEmailSuffix,
  tenantEmailSuffixOf,
} from '@enterprise-platform/contracts-identity';

export function sanitizeTenantEmailLocal(value: string) {
  return value.replace(/\s/g, '').split('@', 1)[0];
}

/** Ô đuôi khi đang gõ: chỉ giữ chữ cái và dấu chấm, bỏ chấm đầu; giữ chấm cuối để gõ tiếp được `com.` → `com.vn`. */
export function sanitizeTenantEmailSuffix(value: string) {
  return value.toLowerCase().replace(/[^a-z.]/g, '').replace(/^\.+/, '').replace(/\.{2,}/g, '.');
}

/**
 * Người dùng dán cả email đầy đủ vào ô tên: giữ phần trước `@`, và nếu email thuộc đúng tenant thì lấy luôn đuôi
 * (`an@posotec.vn` → `an` + `vn`). Email tenant khác thì chỉ lấy phần trước `@`, giữ nguyên đuôi đang chọn.
 */
export function splitTenantEmailInput(value: string, tenantSlug: string): { local: string; suffix?: string } {
  const local = sanitizeTenantEmailLocal(value);
  const suffix = value.includes('@') ? tenantEmailSuffixOf(value.replace(/\s/g, ''), tenantSlug) : undefined;
  return suffix ? { local, suffix } : { local };
}

/** Lỗi của ô đuôi, `undefined` khi hợp lệ. */
export function tenantEmailSuffixError(suffix: string): string | undefined {
  return isValidTenantEmailSuffix(normalizeTenantEmailSuffix(suffix))
    ? undefined
    : 'Đuôi tên miền không hợp lệ (ví dụ com, vn, com.vn).';
}

export function buildTenantEmail(localPart: string, tenantSlug: string, suffix: string) {
  return composeTenantEmail(sanitizeTenantEmailLocal(localPart), tenantSlug, suffix);
}
