import type { CustomerPrincipal } from './connect-deps.js';

/**
 * Đánh dấu request của CẦU NỐI "nhân viên ERP là khách của doanh nghiệp khác" (`/api/platform/v1/connect/partner/<mã-dn>/...`): bộ định tuyến cầu nối
 * (`ConnectPartnerRouter`) đã xác thực thẻ NHÂN VIÊN, kiểm liên kết, dựng `CustomerPrincipal` của doanh nghiệp đó ở máy chủ rồi chuyển request sang route khách
 * (`/api/connect/v1/...`). `ConnectAuthService.principal` đọc principal đã dựng ở đây thay vì đọc thẻ khách.
 * Dùng WeakMap (không gắn thuộc tính lên request) nên không trường nào của client đặt được principal này.
 */
const bridged = new WeakMap<object, CustomerPrincipal>();

export function markPartnerRequest(request: object, principal: CustomerPrincipal): void {
  bridged.set(request, principal);
}

export function partnerPrincipalOf(request: object): CustomerPrincipal | null {
  return bridged.get(request) ?? null;
}

const PARTNER_PATH = /^(.*?\/)platform\/v1\/connect\/partner\/([^/?#]+)\/([^?#]+?)\/?(\?[^#]*)?$/;

/** Đường dẫn (gốc) là của cầu nối khách: `/api/platform/v1/connect/partner/<mã-dn>/<đường>`. */
export function isPartnerUrl(originalUrl: string | undefined): boolean {
  return Boolean(originalUrl && /\/platform\/v1\/connect\/partner\/[^/?#]+\/[^?#]/.test(originalUrl));
}

/**
 * Tách `/api/platform/v1/connect/partner/<mã-dn>/<đường>?<truy vấn>` → mã doanh nghiệp, đường sau mã, và đường khách tương ứng (`/api/connect/v1/<đường>?<truy vấn>`).
 * `partner/join`, `partner/tenants`... (không có đường sau mã) → null: các route riêng của cầu nối.
 */
export function splitPartnerPath(originalUrl: string | undefined): { readonly tenantCode: string; readonly rest: string; readonly rewritten: string } | null {
  const match = PARTNER_PATH.exec(originalUrl ?? '');
  if (!match) return null;
  const [, prefix, rawCode, rest, query] = match;
  let tenantCode: string;
  try {
    tenantCode = decodeURIComponent(rawCode).toLowerCase();
  } catch {
    return null;
  }
  return { tenantCode, rest, rewritten: `${prefix}connect/v1/${rest}${query ?? ''}` };
}
