/**
 * Email đăng nhập của người dùng trong tenant có dạng `<tên>@<slug>.<đuôi>`: nhãn ngay sau `@` là slug của tenant,
 * phần đuôi là đuôi tên miền bất kỳ (`com`, `vn`, `com.vn`, `net`, `io`, `local`...). Máy chủ phân giải tenant theo
 * slug; người dùng vẫn được tìm theo email ĐẦY ĐỦ, nên `a@posotec.com` và `a@posotec.vn` là hai tài khoản khác nhau.
 *
 * Đuôi hợp lệ: một nhãn chữ cái (`vn`, `com`, `local`), hoặc hai nhãn mà nhãn đầu là tên miền cấp hai quen thuộc
 * (`com.vn`, `edu.vn`, `co.uk`...). Không nhận đuôi hai nhãn tuỳ ý để `a@phong.tenant.com` không bị hiểu là tenant
 * `phong`. Đuôi `invalid` (RFC 2606, dùng cho tài khoản đã khoá kiểu `x@inactive.invalid`) không bao giờ là tenant.
 */

export const TENANT_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Đuôi mặc định khi tenant chưa có người dùng nào để suy ra. */
export const DEFAULT_TENANT_EMAIL_SUFFIX = 'com';

const SECOND_LEVEL_LABELS = new Set(['com', 'net', 'org', 'edu', 'gov', 'ac', 'co', 'int', 'info', 'biz', 'name', 'pro', 'health']);
const RESERVED_TOP_LEVEL = new Set(['invalid']);
const TOP_LEVEL_LABEL = /^[a-z]{2,24}$/;
const LOCAL_PART = /^[^\s@]+$/;

export interface ParsedTenantEmail {
  readonly local: string;
  readonly slug: string;
  /** Không có dấu chấm đầu: `com`, `vn`, `com.vn`. */
  readonly suffix: string;
}

/** Đuôi tên miền (không có dấu chấm đầu, chữ thường) có hợp lệ cho email tenant không. */
export function isValidTenantEmailSuffix(suffix: string): boolean {
  const labels = suffix.split('.');
  const topLevel = labels[labels.length - 1] ?? '';
  if (!TOP_LEVEL_LABEL.test(topLevel) || RESERVED_TOP_LEVEL.has(topLevel)) return false;
  if (labels.length === 1) return true;
  return labels.length === 2 && SECOND_LEVEL_LABELS.has(labels[0] ?? '');
}

/** Chuẩn hoá đuôi người dùng gõ: bỏ khoảng trắng và dấu chấm đầu/cuối, chữ thường. Không kiểm hợp lệ. */
export function normalizeTenantEmailSuffix(value: string): string {
  return value.replace(/\s/g, '').toLowerCase().replace(/^\.+|\.+$/g, '');
}

/** Tách email tenant; `undefined` khi sai định dạng, slug sai, hoặc đuôi không hợp lệ. */
export function parseTenantEmail(email: string | undefined | null): ParsedTenantEmail | undefined {
  const value = email?.trim().toLowerCase();
  if (!value) return undefined;
  const at = value.lastIndexOf('@');
  if (at <= 0) return undefined;
  const local = value.slice(0, at);
  const domain = value.slice(at + 1);
  if (!LOCAL_PART.test(local)) return undefined;
  const dot = domain.indexOf('.');
  if (dot <= 0) return undefined;
  const slug = domain.slice(0, dot);
  const suffix = domain.slice(dot + 1);
  if (!TENANT_SLUG_PATTERN.test(slug) || !isValidTenantEmailSuffix(suffix)) return undefined;
  return { local, slug, suffix };
}

/** Slug tenant lấy từ email đăng nhập (nhãn ngay sau `@`); `undefined` khi email không phải email tenant hợp lệ. */
export function tenantSlugFromEmail(email: string | undefined | null): string | undefined {
  return parseTenantEmail(email)?.slug;
}

/** Đuôi email của `email` nếu email đó thuộc tenant `slug`; ngược lại `undefined`. */
export function tenantEmailSuffixOf(email: string | undefined | null, slug: string): string | undefined {
  const parsed = parseTenantEmail(email);
  return parsed && parsed.slug === slug.toLowerCase() ? parsed.suffix : undefined;
}

/**
 * Đuôi mặc định cho người dùng mới của tenant: đuôi dùng nhiều nhất trong các email hiện có thuộc tenant (hoà thì lấy
 * đuôi gặp trước), không có thì `fallback`. Nhờ vậy công ty đã dùng `.vn` tự được gợi ý `.vn`, không cần cấu hình riêng.
 */
export function dominantTenantEmailSuffix(
  emails: Iterable<string | null | undefined>,
  slug: string,
  fallback: string = DEFAULT_TENANT_EMAIL_SUFFIX,
): string {
  const counts = new Map<string, number>();
  for (const email of emails) {
    const suffix = tenantEmailSuffixOf(email, slug);
    if (suffix) counts.set(suffix, (counts.get(suffix) ?? 0) + 1);
  }
  let best = fallback;
  let bestCount = 0;
  for (const [suffix, count] of counts) {
    if (count > bestCount) {
      best = suffix;
      bestCount = count;
    }
  }
  return best;
}

/** Ghép email tenant `<local>@<slug>.<suffix>`; đuôi rỗng thì dùng đuôi mặc định. */
export function composeTenantEmail(local: string, slug: string, suffix: string): string {
  const cleanSuffix = normalizeTenantEmailSuffix(suffix) || DEFAULT_TENANT_EMAIL_SUFFIX;
  return `${local}@${slug}.${cleanSuffix}`;
}
