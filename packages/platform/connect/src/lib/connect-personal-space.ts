import {
  CONNECT_DEFAULT_PERSONAL_SPACE_SETTINGS,
  CONNECT_PERSONAL_SETTING_RANGES,
  type ConnectPersonalSpaceSettings,
} from '@enterprise-platform/contracts-connect';
import type { Pool, PoolClient } from 'pg';
import type { ConnectLimits } from './connect-deps.js';

type Queryable = Pick<Pool, 'query'> | Pick<PoolClient, 'query'>;

/** Đánh dấu tenant hệ thống của vùng cá nhân ở `tenancy_schema.tenants.system_kind` (platform 0037). */
export const PERSONAL_SYSTEM_KIND = 'connect_personal';

const missing = (error: unknown): boolean => {
  const code = typeof error === 'object' && error !== null ? (error as { code?: string }).code : undefined;
  return code === '42P01' || code === '42703';
};

/** Thông số đã lưu (jsonb, có thể thiếu khoá / sai kiểu) → đủ khoá, trong khoảng cho phép. */
/** Các khoá bật/tắt (boolean) của vùng cá nhân; phần còn lại là số có khoảng trong {@link CONNECT_PERSONAL_SETTING_RANGES}. */
const PERSONAL_BOOLEAN_KEYS = ['enabled', 'callsEnabled'] as const;

export function personalSettingsOf(stored: unknown): ConnectPersonalSpaceSettings {
  const value = stored && typeof stored === 'object' && !Array.isArray(stored) ? (stored as Record<string, unknown>) : {};
  const out: Record<string, unknown> = { ...CONNECT_DEFAULT_PERSONAL_SPACE_SETTINGS };
  for (const key of PERSONAL_BOOLEAN_KEYS) if (typeof value[key] === 'boolean') out[key] = value[key];
  for (const [key, [min, max]] of Object.entries(CONNECT_PERSONAL_SETTING_RANGES)) {
    const n = Number(value[key]);
    if (value[key] !== undefined && value[key] !== null && Number.isInteger(n) && n >= min && n <= max) out[key] = n;
  }
  return out as unknown as ConnectPersonalSpaceSettings;
}

/** Bản vá của Super admin: khoá lạ bị bỏ, số ngoài khoảng → lỗi rõ ràng (tên khoá + khoảng). */
export function patchPersonalSettings(current: ConnectPersonalSpaceSettings, patch: unknown): { settings: ConnectPersonalSpaceSettings; problem: string | null } {
  const value = patch && typeof patch === 'object' && !Array.isArray(patch) ? (patch as Record<string, unknown>) : {};
  const next: Record<string, unknown> = { ...current };
  for (const key of PERSONAL_BOOLEAN_KEYS) {
    if (value[key] === undefined) continue;
    if (typeof value[key] !== 'boolean') return { settings: current, problem: `${key} phải là true/false.` };
    next[key] = value[key];
  }
  for (const [key, [min, max]] of Object.entries(CONNECT_PERSONAL_SETTING_RANGES)) {
    if (value[key] === undefined) continue;
    const n = Number(value[key]);
    if (!Number.isInteger(n) || n < min || n > max) return { settings: current, problem: `${key} phải là số nguyên từ ${min} đến ${max}.` };
    next[key] = n;
  }
  return { settings: next as unknown as ConnectPersonalSpaceSettings, problem: null };
}

export interface PersonalSpaceInfo {
  /** null: chưa dựng tenant hệ thống (chưa chạy script) hoặc DB chưa chạy 0037. */
  readonly tenantId: string | null;
  readonly settings: ConnectPersonalSpaceSettings;
  readonly updatedAt: Date | null;
}

/**
 * Nơi biết "tenant nào là vùng cá nhân" (DB nền tảng, platform 0037). Đọc có đệm ngắn (30 giây) vì được hỏi ở MỌI request của khách (thẻ của vùng cá nhân chỉ được
 * dùng route cá nhân; thẻ doanh nghiệp không vào được route cá nhân). DB chưa chạy 0037 → coi như chưa có vùng cá nhân (mọi luồng cũ không đổi).
 */
export class PersonalSpaceRegistry {
  private cached: { readonly value: PersonalSpaceInfo; readonly at: number } | null = null;

  constructor(
    private readonly pool: Queryable,
    private readonly ttlMs = 30_000,
    private readonly now: () => number = Date.now,
  ) {}

  invalidate(): void {
    this.cached = null;
  }

  async info(): Promise<PersonalSpaceInfo> {
    if (this.cached && this.now() - this.cached.at < this.ttlMs) return this.cached.value;
    let value: PersonalSpaceInfo = { tenantId: null, settings: personalSettingsOf({}), updatedAt: null };
    try {
      const row = (await this.pool.query<{ tenant_id: string | null; settings: unknown; updated_at: Date; active: boolean | null }>(
        `SELECT p.tenant_id::text AS tenant_id, p.settings, p.updated_at, (t.status = 'active') AS active
           FROM connect_platform_schema.personal_space p LEFT JOIN tenancy_schema.tenants t ON t.id = p.tenant_id WHERE p.id = 1`,
      )).rows[0];
      if (row) value = { tenantId: row.tenant_id && row.active ? row.tenant_id.toLowerCase() : null, settings: personalSettingsOf(row.settings), updatedAt: row.updated_at };
    } catch (error) {
      if (!missing(error)) throw error;
    }
    this.cached = { value, at: this.now() };
    return value;
  }

  async tenantId(): Promise<string | null> {
    return (await this.info()).tenantId;
  }

  /** Tenant này có phải vùng cá nhân không (so mã, không phân biệt hoa thường). */
  async isPersonal(tenantId: string | null | undefined): Promise<boolean> {
    if (!tenantId) return false;
    const id = await this.tenantId();
    return id !== null && id === tenantId.toLowerCase();
  }

  async saveSettings(settings: ConnectPersonalSpaceSettings, adminId: string | null): Promise<void> {
    await this.pool.query(
      `INSERT INTO connect_platform_schema.personal_space (id, settings, updated_by, updated_at) VALUES (1, $1::jsonb, $2, now())
       ON CONFLICT (id) DO UPDATE SET settings = EXCLUDED.settings, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [JSON.stringify(settings), adminId],
    );
    this.invalidate();
  }
}

let registry: PersonalSpaceRegistry | null = null;

/** Đăng ký nơi tra vùng cá nhân (module Nest khi khởi động; kiểm thử tích hợp tự đặt). Chưa đăng ký = không có vùng cá nhân. */
export function setPersonalSpaceRegistry(value: PersonalSpaceRegistry | null): void {
  registry = value;
}

export function currentPersonalSpace(): PersonalSpaceRegistry | null {
  return registry;
}

/** Tenant có phải vùng cá nhân không (không có nơi tra → không). */
export async function isPersonalTenant(tenantId: string | null | undefined): Promise<boolean> {
  return registry ? registry.isPersonal(tenantId) : false;
}

/**
 * Route `/api/connect/v1/...` mà THẺ CỦA VÙNG CÁ NHÂN được dùng: chat (dùng lại toàn bộ lõi chat), route riêng `personal/*`, hồ sơ/phiên/thiết bị nhận đẩy, làm mới
 * và đăng xuất thẻ. Mọi route khác (mời đồng nghiệp, nhóm công ty, đơn hàng/hoá đơn CRM, gọi doanh nghiệp, nâng cấp OTP...) là của DOANH NGHIỆP: thẻ cá nhân bị từ chối.
 * `path` là đường dẫn sau `/connect/v1/` (không có chuỗi truy vấn).
 */
const PERSONAL_ALLOWED = [/^chat\//, /^personal(\/|$)/, /^me(\/notifications)?$/, /^me\/call-prefs$/, /^sessions(\/[^/]+)?$/, /^devices(\/remove)?$/, /^push\/config$/, /^auth\/(refresh|logout)$/];
/** Trong lõi chat: các hậu tố thuộc nghiệp vụ doanh nghiệp (thẻ ERP, đơn hàng, gọi doanh nghiệp) — vùng cá nhân không có. */
const PERSONAL_CHAT_DENIED = [/\/erp-card/, /\/call-target$/, /\/linked-order/, /\/orders?(\/|$)/];

export function personalRouteAllowed(path: string): boolean {
  const clean = path.replace(/^\/+/, '').split('?')[0];
  if (!PERSONAL_ALLOWED.some((pattern) => pattern.test(clean))) return false;
  return !(clean.startsWith('chat/') && PERSONAL_CHAT_DENIED.some((pattern) => pattern.test(clean)));
}

/** Đường dẫn sau `/connect/v1/` của một request Express (`originalUrl` có tiền tố toàn cục `/api`). */
export function connectRoutePath(originalUrl: string | undefined): string {
  const url = (originalUrl ?? '').split('?')[0];
  const index = url.indexOf('/connect/v1/');
  return index >= 0 ? url.slice(index + '/connect/v1/'.length) : url.replace(/^\/+/, '');
}

/**
 * Hạn mức/tính năng hiểu vùng cá nhân: vùng cá nhân KHÔNG có gói, hạn mức hay cờ tính năng của doanh nghiệp (không tính tiền, Super admin không thấy trong danh sách
 * công ty); "bật Connect" của nó = công tắc `enabled` của vùng cá nhân, giới hạn riêng nằm ở `ConnectPersonalSpaceSettings`. Tenant khác đi thẳng vào hạn mức thật.
 */
export class PersonalAwareLimits implements ConnectLimits {
  constructor(
    private readonly inner: ConnectLimits,
    private readonly space: () => PersonalSpaceRegistry | null = currentPersonalSpace,
  ) {}

  private async personal(tenantId: string): Promise<{ enabled: boolean } | null> {
    const space = this.space();
    if (!space || !(await space.isPersonal(tenantId))) return null;
    return { enabled: (await space.info()).settings.enabled };
  }

  async assertFeature(tenantId: string, featureKey: string): Promise<void> {
    const personal = await this.personal(tenantId);
    if (!personal) return this.inner.assertFeature(tenantId, featureKey);
    // Vùng cá nhân chỉ có "kênh chat" (feature.connect) và chỉ khi đang bật; mọi tính năng doanh nghiệp khác (gọi video ERP, CRM...) đều tắt.
    if (!personal.enabled || featureKey !== 'feature.connect') throw Object.assign(new Error('Vùng cá nhân không có tính năng này.'), { status: 403, code: 'TENANT_FEATURE_DISABLED' });
  }

  async assertWithin(tenantId: string, resourceKey: string, adding?: number): Promise<void> {
    if (await this.personal(tenantId)) return;
    return this.inner.assertWithin(tenantId, resourceKey, adding);
  }
}

/**
 * Hạn mức cho PHÍA NHÂN VIÊN: vùng cá nhân luôn "chưa bật" (không có Khách hàng/ERP Connect), nên mọi route nhân viên (`requireAccess`, `chatFor`, `capabilities`)
 * từ chối tenant này dù ai đó có được thẻ nhân viên của nó. Lớp phòng thủ thứ hai sau "tenant hệ thống không có người dùng ERP".
 */
export class PersonalDeniedLimits implements ConnectLimits {
  constructor(
    private readonly inner: ConnectLimits,
    private readonly space: () => PersonalSpaceRegistry | null = currentPersonalSpace,
  ) {}

  private async denied(tenantId: string): Promise<boolean> {
    const space = this.space();
    return Boolean(space && (await space.isPersonal(tenantId)));
  }

  async assertFeature(tenantId: string, featureKey: string): Promise<void> {
    if (await this.denied(tenantId)) throw Object.assign(new Error('Vùng cá nhân không có phía nhân viên.'), { status: 403, code: 'TENANT_FEATURE_DISABLED' });
    return this.inner.assertFeature(tenantId, featureKey);
  }

  async assertWithin(tenantId: string, resourceKey: string, adding?: number): Promise<void> {
    if (await this.denied(tenantId)) throw Object.assign(new Error('Vùng cá nhân không có phía nhân viên.'), { status: 403, code: 'TENANT_FEATURE_DISABLED' });
    return this.inner.assertWithin(tenantId, resourceKey, adding);
  }
}
