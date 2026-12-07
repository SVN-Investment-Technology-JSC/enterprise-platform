import {
  type CreateTenantLimitAddonRequest,
  type LimitEnforcementPolicy,
  type LimitMode,
  type AssignPlanRequest,
  type ClonePlanRequest,
  type SavePlanRequest,
  type SetPlatformLimitDefaultsRequest,
  type SetTenantLimitSettingsRequest,
  type TrialExpiredPolicy,
  type SetTenantFeatureOverrideRequest,
  type SetTenantLimitOverrideRequest,
  type SetPlatformSupportContactRequest,
  type SetTenantSubscriptionRequest,
  limitFeature,
  limitResource,
} from '@enterprise-platform/contracts-tenancy';
import { BadRequestException } from '@nestjs/common';
import { vietnamDate } from './tenant-limits.js';

/** Giới hạn của cột `integer` trong Postgres. */
const MAX_INT = 2_147_483_647;
/** `numeric(14,2)` chứa tối đa 999.999.999.999,99. */
const MAX_PRICE = 999_999_999_999;
const MAX_NOTE = 500;
const MODES: readonly LimitMode[] = ['limited', 'unlimited', 'blocked'];
const ENFORCEMENTS: readonly LimitEnforcementPolicy[] = ['hard', 'soft'];
const PLAN_KEY = /^[a-z0-9][a-z0-9_-]{1,59}$/;
const MODULE_KEY = /^[a-z0-9][a-z0-9-]{0,99}$/;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

function bad(message: string): never {
  throw new BadRequestException({ code: 'INVALID_INPUT', message });
}

function record(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) bad(`${what} không hợp lệ.`);
  return value as Record<string, unknown>;
}

export function requireResourceKey(key: unknown): string {
  if (typeof key !== 'string' || !limitResource(key)) bad('Tài nguyên không có trong danh mục hạn mức.');
  return key as string;
}

export function requireFeatureKey(key: unknown): string {
  if (typeof key !== 'string' || !limitFeature(key)) bad('Tính năng không có trong danh mục.');
  return key as string;
}

function parseMode(value: unknown): LimitMode {
  if (typeof value !== 'string' || !MODES.includes(value as LimitMode)) bad('Chế độ phải là limited, unlimited hoặc blocked.');
  return value as LimitMode;
}

function parseEnforcement(value: unknown): LimitEnforcementPolicy {
  if (value === undefined || value === null) return 'hard';
  if (typeof value !== 'string' || !ENFORCEMENTS.includes(value as LimitEnforcementPolicy)) bad('Cách xử lý khi vượt phải là hard hoặc soft.');
  return value as LimitEnforcementPolicy;
}

/** Số nguyên không âm; `limited` bắt buộc có, chế độ khác bỏ qua và lưu 0. */
function parseLimitValue(mode: LimitMode, value: unknown): number {
  if (mode !== 'limited') return 0;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > MAX_INT) {
    bad('Hạn mức phải là số nguyên từ 0 trở lên.');
  }
  return value as number;
}

function parsePrice(value: unknown, what: string): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > MAX_PRICE) bad(`${what} phải là số từ 0 trở lên.`);
  return Math.round((value as number) * 100) / 100;
}

function parseNote(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') bad('Ghi chú không hợp lệ.');
  const text = (value as string).trim();
  if (text.length > MAX_NOTE) bad(`Ghi chú tối đa ${MAX_NOTE} ký tự.`);
  return text || null;
}

/** Thời điểm hết hạn: ISO hoặc YYYY-MM-DD (hết ngày đó theo giờ Việt Nam). Phải ở tương lai. */
function parseExpiry(value: unknown, now: Date, what: string): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') bad(`${what} không hợp lệ.`);
  const text = (value as string).trim();
  const date = DATE_ONLY.test(text) ? new Date(`${text}T23:59:59.999+07:00`) : new Date(text);
  if (Number.isNaN(date.getTime())) bad(`${what} không hợp lệ.`);
  if (date.getTime() <= now.getTime()) bad(`${what} phải ở tương lai.`);
  return date.toISOString();
}

function parseDateOnly(value: unknown, what: string): string {
  if (typeof value !== 'string' || !DATE_ONLY.test(value)) bad(`${what} phải có dạng YYYY-MM-DD.`);
  const text = value as string;
  const parsed = new Date(`${text}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== text) bad(`${what} không hợp lệ.`);
  return text;
}

export interface LimitOverrideInput {
  readonly mode: LimitMode;
  readonly limitValue: number;
  readonly enforcement: LimitEnforcementPolicy;
  readonly overageUnitPrice: number | null;
  readonly expiresAt: string | null;
  readonly note: string | null;
}

export function parseLimitOverride(body: unknown, now: Date): LimitOverrideInput {
  const input = record(body, 'Yêu cầu') as Partial<Record<keyof SetTenantLimitOverrideRequest, unknown>>;
  const mode = parseMode(input.mode);
  return {
    mode,
    limitValue: parseLimitValue(mode, input.limitValue),
    enforcement: parseEnforcement(input.enforcement),
    overageUnitPrice: parsePrice(input.overageUnitPrice, 'Đơn giá phần vượt'),
    expiresAt: parseExpiry(input.expiresAt, now, 'Hạn áp dụng'),
    note: parseNote(input.note),
  };
}

export interface FeatureOverrideInput {
  readonly enabled: boolean;
  readonly expiresAt: string | null;
  readonly note: string | null;
}

export function parseFeatureOverride(body: unknown, now: Date): FeatureOverrideInput {
  const input = record(body, 'Yêu cầu') as Partial<Record<keyof SetTenantFeatureOverrideRequest, unknown>>;
  if (typeof input.enabled !== 'boolean') bad('Trạng thái bật/tắt phải là true hoặc false.');
  return {
    enabled: input.enabled as boolean,
    expiresAt: parseExpiry(input.expiresAt, now, 'Hạn áp dụng'),
    note: parseNote(input.note),
  };
}

export interface AddonInput {
  readonly resourceKey: string;
  readonly amount: number;
  readonly startsOn: string;
  readonly endsOn: string | null;
  readonly unitPrice: number | null;
  readonly pricePeriod: 'monthly' | 'once';
  readonly note: string | null;
}

export function parseAddon(body: unknown, now: Date): AddonInput {
  const input = record(body, 'Yêu cầu') as Partial<Record<keyof CreateTenantLimitAddonRequest, unknown>>;
  const resourceKey = requireResourceKey(input.resourceKey);
  if (typeof input.amount !== 'number' || !Number.isInteger(input.amount) || input.amount <= 0 || input.amount > MAX_INT) {
    bad('Số lượng mua thêm phải là số nguyên lớn hơn 0.');
  }
  const startsOn = input.startsOn === undefined || input.startsOn === null ? vietnamDate(now) : parseDateOnly(input.startsOn, 'Ngày bắt đầu');
  const endsOn = input.endsOn === undefined || input.endsOn === null ? null : parseDateOnly(input.endsOn, 'Ngày kết thúc');
  if (endsOn !== null && endsOn < startsOn) bad('Ngày kết thúc phải từ ngày bắt đầu trở đi.');
  const period = input.pricePeriod ?? 'monthly';
  if (period !== 'monthly' && period !== 'once') bad('Kỳ tính giá phải là monthly hoặc once.');
  return {
    resourceKey,
    amount: input.amount as number,
    startsOn,
    endsOn,
    unitPrice: parsePrice(input.unitPrice, 'Đơn giá'),
    pricePeriod: period as 'monthly' | 'once',
    note: parseNote(input.note),
  };
}

export interface SubscriptionInput {
  readonly planKey: string | null;
  readonly trialEndsAt: string | null;
  readonly enableModules: boolean;
}

export function parseSubscription(body: unknown, now: Date): SubscriptionInput {
  const input = record(body, 'Yêu cầu') as Partial<Record<keyof SetTenantSubscriptionRequest, unknown>>;
  let planKey: string | null = null;
  if (input.planKey !== null && input.planKey !== undefined) {
    if (typeof input.planKey !== 'string' || !PLAN_KEY.test(input.planKey)) bad('Mã gói không hợp lệ.');
    planKey = input.planKey as string;
  }
  if (input.enableModules !== undefined && typeof input.enableModules !== 'boolean') bad('enableModules phải là true hoặc false.');
  return {
    planKey,
    trialEndsAt: parseExpiry(input.trialEndsAt, now, 'Ngày hết dùng thử'),
    enableModules: input.enableModules === true,
  };
}

export interface PlanInput {
  readonly key: string | null;
  /** Key phân hệ; `undefined` = không gửi (giữ nguyên khi sửa, rỗng khi tạo). */
  readonly modules?: readonly string[];
  /** `undefined` = không gửi (giữ nguyên khi sửa; `false` khi tạo). */
  readonly unlimitedByDefault?: boolean;
  readonly name: string;
  readonly description: string | null;
  readonly status: 'active' | 'archived';
  readonly limits: readonly {
    readonly resourceKey: string;
    readonly mode: LimitMode;
    readonly limitValue: number;
    readonly enforcement: LimitEnforcementPolicy;
    readonly overageUnitPrice: number | null;
  }[];
  readonly features: readonly { readonly featureKey: string; readonly enabled: boolean }[];
}

export function parsePlan(body: unknown): PlanInput {
  const input = record(body, 'Yêu cầu') as Partial<Record<keyof SavePlanRequest, unknown>>;
  let key: string | null = null;
  if (input.key !== undefined && input.key !== null) {
    if (typeof input.key !== 'string' || !PLAN_KEY.test(input.key)) {
      bad('Mã gói gồm chữ thường, số, gạch ngang hoặc gạch dưới (2 đến 60 ký tự).');
    }
    key = input.key as string;
  }
  if (typeof input.name !== 'string' || !(input.name as string).trim() || (input.name as string).trim().length > 180) {
    bad('Tên gói bắt buộc, tối đa 180 ký tự.');
  }
  let description: string | null = null;
  if (input.description !== undefined && input.description !== null) {
    if (typeof input.description !== 'string' || (input.description as string).length > 2000) bad('Mô tả tối đa 2000 ký tự.');
    description = (input.description as string).trim() || null;
  }
  const status = input.status ?? 'active';
  if (status !== 'active' && status !== 'archived') bad('Trạng thái gói phải là active hoặc archived.');
  if (!Array.isArray(input.limits)) bad('Danh sách hạn mức không hợp lệ.');
  if (!Array.isArray(input.features)) bad('Danh sách tính năng không hợp lệ.');

  const seenLimits = new Set<string>();
  const limits = (input.limits as unknown[]).map((raw) => {
    const row = record(raw, 'Hạn mức') as Record<string, unknown>;
    const resourceKey = requireResourceKey(row.resourceKey);
    if (seenLimits.has(resourceKey)) bad(`Hạn mức "${resourceKey}" bị khai báo hai lần.`);
    seenLimits.add(resourceKey);
    const mode = parseMode(row.mode);
    return {
      resourceKey,
      mode,
      limitValue: parseLimitValue(mode, row.limitValue),
      enforcement: parseEnforcement(row.enforcement),
      overageUnitPrice: parsePrice(row.overageUnitPrice, 'Đơn giá phần vượt'),
    };
  });
  const seenFeatures = new Set<string>();
  const features = (input.features as unknown[]).map((raw) => {
    const row = record(raw, 'Tính năng') as Record<string, unknown>;
    const featureKey = requireFeatureKey(row.featureKey);
    if (seenFeatures.has(featureKey)) bad(`Tính năng "${featureKey}" bị khai báo hai lần.`);
    seenFeatures.add(featureKey);
    if (typeof row.enabled !== 'boolean') bad('Trạng thái bật/tắt của tính năng phải là true hoặc false.');
    return { featureKey, enabled: row.enabled as boolean };
  });
  if (input.unlimitedByDefault !== undefined && typeof input.unlimitedByDefault !== 'boolean') {
    bad('Cờ không giới hạn mặc định phải là true hoặc false.');
  }
  let modules: string[] | undefined;
  if (input.modules !== undefined) {
    if (!Array.isArray(input.modules)) bad('Danh sách phân hệ không hợp lệ.');
    modules = [...new Set(input.modules as unknown[])].map((item) => {
      if (typeof item !== 'string' || !MODULE_KEY.test(item)) bad('Key phân hệ không hợp lệ.');
      return item as string;
    });
  }
  return {
    key,
    ...(modules === undefined ? {} : { modules }),
    ...(input.unlimitedByDefault === undefined ? {} : { unlimitedByDefault: input.unlimitedByDefault as boolean }),
    name: (input.name as string).trim(),
    description,
    status: status as 'active' | 'archived',
    limits,
    features,
  };
}

export interface SupportContactInput {
  readonly displayName: string | null;
  readonly phone: string | null;
  readonly email: string | null;
  readonly zalo: string | null;
  readonly website: string | null;
  readonly workingHours: string | null;
  readonly message: string | null;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE = /^[0-9+\-.\s]+$/;

function optionalText(value: unknown, what: string, max: number): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') bad(`${what} không hợp lệ.`);
  const text = (value as string).trim();
  if (text.length > max) bad(`${what} tối đa ${max} ký tự.`);
  return text || null;
}

/** Thay toàn bộ thông tin liên hệ: trường vắng, `null` hoặc chuỗi rỗng đều thành `null`. */
export function parseSupportContact(body: unknown): SupportContactInput {
  const input = record(body, 'Yêu cầu') as Record<keyof SetPlatformSupportContactRequest, unknown>;
  const phone = optionalText(input.phone, 'Số điện thoại', 40);
  if (phone !== null && (!PHONE.test(phone) || phone.replace(/\D/g, '').length < 6)) {
    bad('Số điện thoại chỉ gồm chữ số, dấu +, khoảng trắng, dấu - và dấu chấm (tối thiểu 6 chữ số).');
  }
  const email = optionalText(input.email, 'Email', 255);
  if (email !== null && !EMAIL.test(email)) bad('Email không hợp lệ.');
  const website = optionalText(input.website, 'Website', 255);
  if (website !== null) {
    let url: URL | null = null;
    try {
      url = new URL(website);
    } catch {
      url = null;
    }
    if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:')) bad('Website phải bắt đầu bằng http:// hoặc https://.');
  }
  return {
    displayName: optionalText(input.displayName, 'Tên hiển thị', 160),
    phone,
    email,
    zalo: optionalText(input.zalo, 'Zalo', 80),
    website,
    workingHours: optionalText(input.workingHours, 'Giờ làm việc', 200),
    message: optionalText(input.message, 'Lời nhắn', 1000),
  };
}

const POLICIES: readonly TrialExpiredPolicy[] = ['warn', 'block_create', 'fallback_plan'];

function parseWarnPercent(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 100) {
    bad('Ngưỡng cảnh báo phải là số nguyên từ 1 đến 100 (%).');
  }
  return value as number;
}

function parsePolicy(value: unknown): TrialExpiredPolicy {
  if (typeof value !== 'string' || !POLICIES.includes(value as TrialExpiredPolicy)) {
    bad('Việc làm khi hết dùng thử phải là warn, block_create hoặc fallback_plan.');
  }
  return value as TrialExpiredPolicy;
}

function parsePlanKeyValue(value: unknown): string {
  if (typeof value !== 'string' || !PLAN_KEY.test(value)) bad('Mã gói không hợp lệ.');
  return value as string;
}

/** Trường vắng = giữ nguyên (`undefined`); `null` = theo mặc định hệ thống. */
export interface TenantSettingsInput {
  readonly warnPercent?: number | null;
  readonly onTrialExpired?: TrialExpiredPolicy | null;
  readonly fallbackPlanKey?: string | null;
  readonly customLimitMessage?: string | null;
}

export function parseTenantSettings(body: unknown): TenantSettingsInput {
  const input = record(body, 'Yêu cầu') as Partial<Record<keyof SetTenantLimitSettingsRequest, unknown>>;
  const out: { -readonly [K in keyof TenantSettingsInput]: TenantSettingsInput[K] } = {};
  if (input.warnPercent !== undefined) out.warnPercent = input.warnPercent === null ? null : parseWarnPercent(input.warnPercent);
  if (input.onTrialExpired !== undefined) out.onTrialExpired = input.onTrialExpired === null ? null : parsePolicy(input.onTrialExpired);
  if (input.fallbackPlanKey !== undefined) out.fallbackPlanKey = input.fallbackPlanKey === null ? null : parsePlanKeyValue(input.fallbackPlanKey);
  if (input.customLimitMessage !== undefined) out.customLimitMessage = optionalText(input.customLimitMessage, 'Thông báo riêng', 500);
  return out;
}

export interface DefaultsInput {
  readonly resources: readonly (
    | { readonly resourceKey: string; readonly reset: true }
    | {
        readonly resourceKey: string;
        readonly reset: false;
        readonly mode: LimitMode;
        readonly limitValue: number;
        readonly enforcement: LimitEnforcementPolicy;
        readonly overageUnitPrice: number | null;
      }
  )[];
  readonly features: readonly (
    | { readonly featureKey: string; readonly reset: true }
    | { readonly featureKey: string; readonly reset: false; readonly enabled: boolean }
  )[];
  readonly settings: { readonly warnPercent?: number; readonly onTrialExpired?: TrialExpiredPolicy; readonly fallbackPlanKey?: string | null };
}

export function parseDefaults(body: unknown): DefaultsInput {
  const input = record(body, 'Yêu cầu') as Partial<Record<keyof SetPlatformLimitDefaultsRequest, unknown>>;
  const list = (value: unknown, what: string): unknown[] => {
    if (value === undefined) return [];
    if (!Array.isArray(value)) bad(`${what} không hợp lệ.`);
    return value as unknown[];
  };
  const seenResources = new Set<string>();
  const resources = list(input.resources, 'Danh sách hạn mức').map((raw) => {
    const row = record(raw, 'Hạn mức') as Record<string, unknown>;
    const resourceKey = requireResourceKey(row.resourceKey);
    if (seenResources.has(resourceKey)) bad(`Hạn mức "${resourceKey}" bị khai báo hai lần.`);
    seenResources.add(resourceKey);
    if (row.reset === true) return { resourceKey, reset: true as const };
    const mode = parseMode(row.mode);
    return {
      resourceKey,
      reset: false as const,
      mode,
      limitValue: parseLimitValue(mode, row.limitValue),
      enforcement: parseEnforcement(row.enforcement),
      overageUnitPrice: parsePrice(row.overageUnitPrice, 'Đơn giá phần vượt'),
    };
  });
  const seenFeatures = new Set<string>();
  const features = list(input.features, 'Danh sách tính năng').map((raw) => {
    const row = record(raw, 'Tính năng') as Record<string, unknown>;
    const featureKey = requireFeatureKey(row.featureKey);
    if (seenFeatures.has(featureKey)) bad(`Tính năng "${featureKey}" bị khai báo hai lần.`);
    seenFeatures.add(featureKey);
    if (row.reset === true) return { featureKey, reset: true as const };
    if (typeof row.enabled !== 'boolean') bad('Trạng thái bật/tắt của tính năng phải là true hoặc false.');
    return { featureKey, reset: false as const, enabled: row.enabled as boolean };
  });
  const settingsRaw = input.settings === undefined ? {} : (record(input.settings, 'Cấu hình') as Record<string, unknown>);
  const settings: { warnPercent?: number; onTrialExpired?: TrialExpiredPolicy; fallbackPlanKey?: string | null } = {};
  if (settingsRaw.warnPercent !== undefined) settings.warnPercent = parseWarnPercent(settingsRaw.warnPercent);
  if (settingsRaw.onTrialExpired !== undefined) settings.onTrialExpired = parsePolicy(settingsRaw.onTrialExpired);
  if (settingsRaw.fallbackPlanKey !== undefined) {
    settings.fallbackPlanKey = settingsRaw.fallbackPlanKey === null ? null : parsePlanKeyValue(settingsRaw.fallbackPlanKey);
  }
  return { resources, features, settings };
}

export function parseClonePlan(body: unknown): { key: string; name: string | null } {
  const input = record(body, 'Yêu cầu') as Partial<Record<keyof ClonePlanRequest, unknown>>;
  const key = parsePlanKeyValue(input.key);
  let name: string | null = null;
  if (input.name !== undefined && input.name !== null) {
    if (typeof input.name !== 'string' || !(input.name as string).trim() || (input.name as string).trim().length > 180) bad('Tên gói bắt buộc, tối đa 180 ký tự.');
    name = (input.name as string).trim();
  }
  return { key, name };
}

const MAX_ASSIGN = 200;

export function parseAssign(body: unknown, now: Date): { tenantIds: string[]; trialEndsAt: string | null; enableModules: boolean } {
  const input = record(body, 'Yêu cầu') as Partial<Record<keyof AssignPlanRequest, unknown>>;
  if (!Array.isArray(input.tenantIds) || input.tenantIds.length === 0) bad('Chọn ít nhất một công ty.');
  const ids = [...new Set(input.tenantIds as unknown[])];
  if (ids.length > MAX_ASSIGN) bad(`Gán tối đa ${MAX_ASSIGN} công ty một lần.`);
  if (ids.some((id) => typeof id !== 'string')) bad('Mã công ty không hợp lệ.');
  if (input.enableModules !== undefined && typeof input.enableModules !== 'boolean') bad('enableModules phải là true hoặc false.');
  return {
    tenantIds: ids as string[],
    trialEndsAt: parseExpiry(input.trialEndsAt, now, 'Ngày hết dùng thử'),
    enableModules: input.enableModules === true,
  };
}
