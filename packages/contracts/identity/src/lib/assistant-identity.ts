/**
 * Tên và ảnh đại diện của Trợ lý AI theo từng công ty (tenant). Mặc định "ERP AI" và icon `header.assistant`; chỉ quản trị công ty
 * đổi (Giao diện → Trợ lý AI), super admin đổi hộ ở trang tenant; nhân viên chỉ xem.
 *
 * Lưu ở DB tenant (`core_schema.assistant_identity`, migration core 0084), ảnh ở kho S3 của tenant. Web, mobile và trợ lý máy tính
 * cùng đọc `GET /api/platform/v1/assistant-identity`.
 */

import { isTenantAdmin } from './tenant-authorization.js';

export const ASSISTANT_DEFAULT_NAME = 'ERP AI';
export const ASSISTANT_NAME_MAX_LENGTH = 30;

/** Người dùng doanh nghiệp: đọc (mọi người), đổi tên `PUT` (quản trị), ảnh `PUT|DELETE …/avatar` (multipart `file`), xem ảnh `GET …/avatar?v=`. */
export const ASSISTANT_IDENTITY_ENDPOINT = '/api/platform/v1/assistant-identity';

/** Super admin: cùng các route như trên, cho công ty `tenantId`. */
export function assistantIdentityAdminEndpoint(tenantId: string): string {
  return `/api/platform/v1/tenants/${encodeURIComponent(tenantId)}/assistant-identity`;
}

export interface AssistantIdentity {
  /** Tên hiển thị (đã ghép mặc định). */
  readonly name: string;
  /** Công ty đã tự đặt tên chưa (false: đang dùng `ASSISTANT_DEFAULT_NAME`). */
  readonly customName: boolean;
  /** Đường dẫn ảnh (cùng gốc, kèm `?v=` để cache lâu); null khi chưa tải ảnh, nơi hiển thị dùng icon mặc định. */
  readonly avatarUrl: string | null;
  readonly avatarVersion: number | null;
  readonly updatedAt: string | null;
}

/** Chuẩn hoá tên: gộp khoảng trắng, 1–30 ký tự, không ký tự điều khiển hay `<` `>`. Rỗng / null là về mặc định. */
export function sanitizeAssistantName(raw: unknown): { readonly value: string | null; readonly error: string | null } {
  if (raw === null || raw === undefined) return { value: null, error: null };
  if (typeof raw !== 'string') return { value: null, error: 'Tên trợ lý không hợp lệ.' };
  const clean = raw.replace(/\s+/g, ' ').trim();
  if (clean.length === 0) return { value: null, error: null };
  if ([...clean].length > ASSISTANT_NAME_MAX_LENGTH) {
    return { value: null, error: `Tên trợ lý tối đa ${ASSISTANT_NAME_MAX_LENGTH} ký tự.` };
  }
  const hasControl = [...clean].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127);
  if (hasControl || /[<>]/.test(clean)) return { value: null, error: 'Tên trợ lý có ký tự không hợp lệ.' };
  return { value: clean, error: null };
}

/** Ghép phản hồi API từ dòng đã lưu; `avatarBase` là đường dẫn ảnh không kèm `?v=`. */
export function buildAssistantIdentity(
  stored: { readonly name: string | null; readonly avatarVersion: number | null; readonly updatedAt: string | null } | null,
  avatarBase: string,
): AssistantIdentity {
  const name = sanitizeAssistantName(stored?.name ?? null).value;
  const version = stored?.avatarVersion ?? null;
  return {
    name: name ?? ASSISTANT_DEFAULT_NAME,
    customName: name !== null,
    avatarUrl: version === null ? null : `${avatarBase}?v=${version}`,
    avatarVersion: version,
    updatedAt: stored?.updatedAt ?? null,
  };
}

/** Chỉ quản trị công ty (vai trò quản trị tenant hoặc `tenant.manage`) được đổi; nhân viên chỉ xem. */
export function canManageAssistantIdentity(principal: { readonly roles?: readonly string[]; readonly permissions?: readonly string[] }): boolean {
  return isTenantAdmin(principal.roles) || (principal.permissions ?? []).includes('tenant.manage');
}
