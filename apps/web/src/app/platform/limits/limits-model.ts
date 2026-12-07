/**
 * Hàm thuần cho màn super admin "Hạn mức và tính năng" (trang tenant và trang gói dịch vụ): định dạng, gộp dữ liệu,
 * kiểm đầu vào, dựng thân yêu cầu theo hợp đồng `tenant-limits-catalog.ts`. Không đụng React, không gọi mạng.
 */
import {
  LIMIT_CATALOG_DEFAULTS,
  LIMIT_RESOURCES,
  limitFeature,
  limitResource,
  type EffectiveLimit,
  type FeatureDefinition,
  type LimitEnforcementPolicy,
  type LimitMode,
  type LimitResourceDefinition,
  type LimitSource,
  type PlanDetail,
  type SavePlanRequest,
  type SetTenantFeatureOverrideRequest,
  type SetTenantLimitOverrideRequest,
  type SetTenantSubscriptionRequest,
  type CreateTenantLimitAddonRequest,
  type TenantBillingEstimate,
  type TenantFeatureRow,
  type TenantLimitRow,
  type TenantLimitUsage,
} from '@enterprise-platform/contracts-tenancy';

/* ------------------------------------------------------------------ nhãn */

export const RESOURCE_GROUP_LABELS: Readonly<Record<LimitResourceDefinition['group'], string>> = {
  people: 'Người dùng',
  procedure: 'Quy trình',
  workspace: 'Dự án',
  storage: 'Dung lượng',
  communication: 'Gọi và họp',
  other: 'Khác',
};

export const FEATURE_GROUP_LABELS: Readonly<Record<FeatureDefinition['group'], string>> = {
  communication: 'Gọi và họp',
  data: 'Dữ liệu',
  branding: 'Thương hiệu',
  integration: 'Tích hợp',
  ai: 'Trợ lý AI',
  other: 'Khác',
};

const RESOURCE_GROUP_ORDER = Object.keys(RESOURCE_GROUP_LABELS);
const FEATURE_GROUP_ORDER = Object.keys(FEATURE_GROUP_LABELS);

export const SOURCE_LABELS: Readonly<Record<LimitSource, string>> = {
  override: 'Ghi đè',
  plan: 'Gói',
  default: 'Mặc định',
};

export const MODE_LABELS: Readonly<Record<LimitMode, string>> = {
  limited: 'Giới hạn',
  unlimited: 'Không giới hạn',
  blocked: 'Chặn',
};

export const ENFORCEMENT_LABELS: Readonly<Record<LimitEnforcementPolicy, string>> = {
  hard: 'Chặn khi vượt',
  soft: 'Cho vượt và tính phí',
};

/* ------------------------------------------------------------ định dạng */

const numberFormat = new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 2 });

export function formatNumber(value: number): string {
  return numberFormat.format(value);
}

export function formatMoney(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return `${numberFormat.format(value)} đ`;
}

/** "50 người dùng", "Không giới hạn", "Chặn". */
export function describeLimit(
  limit: Pick<EffectiveLimit, 'mode' | 'limitValue'>,
  unit: string,
): string {
  if (limit.mode === 'unlimited' || limit.limitValue === null) return 'Không giới hạn';
  if (limit.mode === 'blocked') return 'Chặn';
  return `${formatNumber(limit.limitValue)} ${unit}`;
}

/** Phần mua thêm đã cộng vào hạn mức hiệu lực: "gồm +5 mua thêm"; rỗng nếu không có. */
export function describeAddOn(limit: Pick<EffectiveLimit, 'mode' | 'addOnValue'>, unit: string): string {
  if (limit.mode !== 'limited' || limit.addOnValue <= 0) return '';
  return `gồm +${formatNumber(limit.addOnValue)} ${unit} mua thêm`;
}

/** Ngày dạng YYYY-MM-DD hoặc ISO bất kỳ thành dd/mm/yyyy; không hợp lệ thì trả `fallback`. */
export function formatDay(value: string | null | undefined, fallback = '—'): string {
  if (!value) return fallback;
  const plain = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (plain && value.length === 10) return `${plain[3]}/${plain[2]}/${plain[1]}`;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return fallback;
  const vn = new Date(date.getTime() + VN_OFFSET_MS);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(vn.getUTCDate())}/${pad(vn.getUTCMonth() + 1)}/${vn.getUTCFullYear()}`;
}

/* ----------------------------------------------------------- ngày hết hạn */

const VN_OFFSET_MS = 7 * 60 * 60 * 1000;
const PLAIN_DAY = /^\d{4}-\d{2}-\d{2}$/;

function isValidDay(value: string): boolean {
  if (!PLAIN_DAY.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** Ngày hết hiệu lực (YYYY-MM-DD, giờ Việt Nam) thành mốc ISO cuối ngày hôm đó. Rỗng thì `null`. */
export function dayToExpiresAt(day: string): string | null {
  if (!day || !isValidDay(day)) return null;
  return `${day}T23:59:59+07:00`;
}

/** Mốc ISO thành ngày YYYY-MM-DD theo giờ Việt Nam; rỗng thì chuỗi rỗng. */
export function expiresAtToDay(iso: string | null | undefined): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return new Date(date.getTime() + VN_OFFSET_MS).toISOString().slice(0, 10);
}

export function todayDay(now: Date = new Date()): string {
  return new Date(now.getTime() + VN_OFFSET_MS).toISOString().slice(0, 10);
}

/* --------------------------------------------------------------- mức dùng */

export type UsageTone = 'ok' | 'warning' | 'exceeded' | 'unlimited';

/** Tỉ lệ dùng 0..1 (chặn ở 1) cho thanh; `null` khi không giới hạn. */
export function usageRatio(used: number, limit: Pick<EffectiveLimit, 'mode' | 'limitValue'>): number | null {
  if (limit.mode === 'unlimited' || limit.limitValue === null) return null;
  if (limit.limitValue <= 0) return used > 0 || limit.mode === 'blocked' ? 1 : 0;
  return Math.min(1, Math.max(0, used / limit.limitValue));
}

export const USAGE_TONE_CLASS: Readonly<Record<UsageTone, { bar: string; text: string }>> = {
  ok: { bar: 'bg-emerald-500', text: 'text-slate-700' },
  warning: { bar: 'bg-amber-500', text: 'text-amber-700' },
  exceeded: { bar: 'bg-red-500', text: 'text-red-700' },
  unlimited: { bar: 'bg-slate-300', text: 'text-slate-500' },
};

export function usageTone(usage: Pick<TenantLimitUsage, 'state'>): UsageTone {
  return usage.state;
}

/* --------------------------------------------------- cảnh báo chặn ngay */

/** Hạn mức hiệu lực sau khi bỏ ghi đè: theo gói nếu gói có khai báo, không thì mặc định danh mục. */
function inheritedLimit(row: TenantLimitRow): {
  mode: LimitMode;
  limitValue: number | null;
  enforcement: LimitEnforcementPolicy;
} {
  if (row.planValue) return row.planValue;
  const fallback = LIMIT_CATALOG_DEFAULTS[row.definition.key];
  if (fallback) return fallback;
  return { mode: 'unlimited', limitValue: null, enforcement: 'hard' };
}

/**
 * Nếu lưu thay đổi này mà tenant bị chặn tạo mới ngay (mức dùng đã chạm hoặc vượt hạn mức mới, chế độ chặn cứng) thì trả
 * câu cảnh báo tiếng Việt để hỏi xác nhận; không thì `null`.
 */
export function blockingWarning(row: TenantLimitRow, draft: LimitDraft): string | null {
  const next =
    draft.mode === 'inherit'
      ? inheritedLimit(row)
      : {
          mode: draft.mode,
          limitValue: draft.mode === 'limited' ? parseWhole(draft.limitValue) : draft.mode === 'blocked' ? 0 : null,
          enforcement: draft.mode === 'limited' ? draft.enforcement : ('hard' as const),
        };
  if (next.mode === 'unlimited' || next.limitValue === null) return null;
  if (next.enforcement === 'soft') return null;
  const total = next.limitValue + (next.mode === 'limited' ? row.effective.addOnValue : 0);
  const used = row.usage.used;
  const unit = row.definition.unit;
  const scope = row.definition.period === 'monthly' ? ' trong tháng này' : '';
  if (next.mode === 'blocked') {
    return `Chế độ Chặn không cho tạo thêm ${row.definition.label.toLocaleLowerCase('vi')} nào. Tenant đang dùng ${formatNumber(used)} ${unit}${scope}, các thao tác tạo mới sẽ bị chặn.`;
  }
  if (used >= total) {
    const state = used > total ? 'vượt hạn mức' : 'đã chạm hạn mức';
    return `Tenant đang dùng ${formatNumber(used)} ${unit}${scope}, ${state} mới (${formatNumber(total)}), các thao tác tạo mới sẽ bị chặn.`;
  }
  return null;
}

/** Tắt một tính năng đã được chặn thật trong code: cảnh báo trước khi lưu. */
export function featureDisableWarning(row: TenantFeatureRow, draft: FeatureDraft): string | null {
  if (!row.definition.enforced) return null;
  const nextEnabled = draft.mode === 'inherit' ? row.planEnabled ?? true : draft.mode === 'on';
  if (nextEnabled || !row.enabled) return null;
  return `Tính năng "${row.definition.label}" đang bật, sau khi lưu người dùng của tenant sẽ không dùng được ngay.`;
}

/* ------------------------------------------------------------ nháp hạn mức */

export type LimitDraftMode = 'inherit' | LimitMode;

export interface LimitDraft {
  readonly mode: LimitDraftMode;
  /** Số nguyên dạng chuẩn ("1000"), rỗng nếu chưa nhập. */
  readonly limitValue: string;
  readonly enforcement: LimitEnforcementPolicy;
  /** Đơn giá vượt (VND), dạng chuẩn "50000.5", rỗng nếu không tính phí. */
  readonly overageUnitPrice: string;
  /** YYYY-MM-DD hoặc rỗng. */
  readonly expiresOn: string;
  readonly note: string;
}

export const EMPTY_LIMIT_DRAFT: LimitDraft = {
  mode: 'inherit',
  limitValue: '',
  enforcement: 'hard',
  overageUnitPrice: '',
  expiresOn: '',
  note: '',
};

function numberToText(value: number | null | undefined): string {
  return value === null || value === undefined ? '' : String(value);
}

/** Nháp lấy từ dòng hạn mức: có ghi đè thì mở theo ghi đè, không thì "Theo gói/mặc định". */
export function limitDraftFromRow(row: TenantLimitRow): LimitDraft {
  const override = row.override;
  if (!override) {
    const inherited = inheritedLimit(row);
    return {
      ...EMPTY_LIMIT_DRAFT,
      limitValue: numberToText(inherited.mode === 'limited' ? inherited.limitValue : null),
      enforcement: inherited.enforcement,
    };
  }
  return {
    mode: override.mode,
    limitValue: numberToText(override.mode === 'limited' ? override.limitValue : null),
    enforcement: override.enforcement,
    overageUnitPrice: numberToText(override.overageUnitPrice),
    expiresOn: expiresAtToDay(override.expiresAt),
    note: override.note ?? '',
  };
}

export function sameLimitDraft(a: LimitDraft, b: LimitDraft): boolean {
  return (
    a.mode === b.mode &&
    a.limitValue === b.limitValue &&
    a.enforcement === b.enforcement &&
    a.overageUnitPrice === b.overageUnitPrice &&
    a.expiresOn === b.expiresOn &&
    a.note.trim() === b.note.trim()
  );
}

/** Số nguyên không âm từ chuỗi chuẩn; không hợp lệ thì `null`. */
export function parseWhole(text: string): number | null {
  if (!/^\d+$/.test(text.trim())) return null;
  const value = Number(text.trim());
  return Number.isSafeInteger(value) ? value : null;
}

/** Số không âm (cho phép phần thập phân) từ chuỗi chuẩn; rỗng hoặc sai thì `null`. */
export function parseAmount(text: string): number | null {
  const trimmed = text.trim();
  if (!/^\d+(\.\d+)?$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return Number.isFinite(value) ? value : null;
}

/** Lỗi nhập của hộp sửa hạn mức, `null` nếu hợp lệ. */
export function validateLimitDraft(draft: LimitDraft, today: string = todayDay()): string | null {
  if (draft.mode === 'inherit') return null;
  if (draft.mode === 'limited') {
    if (draft.limitValue.trim() === '') return 'Nhập số lượng giới hạn.';
    if (parseWhole(draft.limitValue) === null) return 'Số lượng giới hạn phải là số nguyên từ 0 trở lên.';
    if (draft.enforcement === 'soft' && draft.overageUnitPrice.trim() !== '' && parseAmount(draft.overageUnitPrice) === null) {
      return 'Đơn giá vượt không hợp lệ.';
    }
  }
  if (draft.expiresOn) {
    if (!isValidDay(draft.expiresOn)) return 'Ngày hết hiệu lực không hợp lệ.';
    if (draft.expiresOn < today) return 'Ngày hết hiệu lực phải từ hôm nay trở đi.';
  }
  return null;
}

/**
 * Thân yêu cầu `PUT /tenants/:id/limits/:resourceKey`, hoặc `null` khi chọn "Theo gói/mặc định" (gọi DELETE).
 * Chỉ gửi số lượng và đơn giá khi chế độ có nghĩa.
 */
export function limitDraftToRequest(draft: LimitDraft): SetTenantLimitOverrideRequest | null {
  if (draft.mode === 'inherit') return null;
  const common = {
    expiresAt: dayToExpiresAt(draft.expiresOn),
    note: draft.note.trim() === '' ? null : draft.note.trim(),
  };
  if (draft.mode === 'limited') {
    const soft = draft.enforcement === 'soft';
    return {
      mode: 'limited',
      limitValue: parseWhole(draft.limitValue) ?? 0,
      enforcement: draft.enforcement,
      overageUnitPrice: soft ? parseAmount(draft.overageUnitPrice) : null,
      ...common,
    };
  }
  return { mode: draft.mode, limitValue: draft.mode === 'blocked' ? 0 : null, enforcement: 'hard', overageUnitPrice: null, ...common };
}

/* --------------------------------------------------------- nháp tính năng */

export type FeatureDraftMode = 'inherit' | 'on' | 'off';

export interface FeatureDraft {
  readonly mode: FeatureDraftMode;
  readonly expiresOn: string;
  readonly note: string;
}

export function featureDraftFromRow(row: TenantFeatureRow): FeatureDraft {
  if (!row.override) return { mode: 'inherit', expiresOn: '', note: '' };
  return {
    mode: row.override.enabled ? 'on' : 'off',
    expiresOn: expiresAtToDay(row.override.expiresAt),
    note: row.override.note ?? '',
  };
}

export function sameFeatureDraft(a: FeatureDraft, b: FeatureDraft): boolean {
  return a.mode === b.mode && a.expiresOn === b.expiresOn && a.note.trim() === b.note.trim();
}

export function validateFeatureDraft(draft: FeatureDraft, today: string = todayDay()): string | null {
  if (draft.mode === 'inherit' || !draft.expiresOn) return null;
  if (!isValidDay(draft.expiresOn)) return 'Ngày hết hiệu lực không hợp lệ.';
  return draft.expiresOn < today ? 'Ngày hết hiệu lực phải từ hôm nay trở đi.' : null;
}

export function featureDraftToRequest(draft: FeatureDraft): SetTenantFeatureOverrideRequest | null {
  if (draft.mode === 'inherit') return null;
  return {
    enabled: draft.mode === 'on',
    expiresAt: dayToExpiresAt(draft.expiresOn),
    note: draft.note.trim() === '' ? null : draft.note.trim(),
  };
}

/* ------------------------------------------------------- gói mua thêm */

export interface AddonDraft {
  readonly resourceKey: string;
  readonly amount: string;
  readonly startsOn: string;
  readonly endsOn: string;
  readonly unitPrice: string;
  readonly pricePeriod: 'monthly' | 'once';
  readonly note: string;
}

export function emptyAddonDraft(resourceKey = '', today: string = todayDay()): AddonDraft {
  return { resourceKey, amount: '', startsOn: today, endsOn: '', unitPrice: '', pricePeriod: 'monthly', note: '' };
}

export function validateAddonDraft(draft: AddonDraft): string | null {
  if (!draft.resourceKey) return 'Chọn tài nguyên cần mua thêm.';
  const amount = parseWhole(draft.amount);
  if (amount === null || amount <= 0) return 'Số lượng mua thêm phải là số nguyên lớn hơn 0.';
  if (draft.startsOn && !isValidDay(draft.startsOn)) return 'Ngày bắt đầu không hợp lệ.';
  if (draft.endsOn && !isValidDay(draft.endsOn)) return 'Ngày kết thúc không hợp lệ.';
  if (draft.startsOn && draft.endsOn && draft.endsOn < draft.startsOn) return 'Ngày kết thúc phải sau hoặc bằng ngày bắt đầu.';
  if (draft.unitPrice.trim() !== '' && parseAmount(draft.unitPrice) === null) return 'Đơn giá không hợp lệ.';
  return null;
}

export function addonDraftToRequest(draft: AddonDraft): CreateTenantLimitAddonRequest {
  const price = draft.unitPrice.trim() === '' ? null : parseAmount(draft.unitPrice);
  return {
    resourceKey: draft.resourceKey,
    amount: parseWhole(draft.amount) ?? 0,
    startsOn: draft.startsOn || undefined,
    endsOn: draft.endsOn || null,
    unitPrice: price,
    pricePeriod: draft.pricePeriod,
    note: draft.note.trim() === '' ? null : draft.note.trim(),
  };
}

export const PRICE_PERIOD_LABELS = { monthly: 'Theo tháng', once: 'Một lần' } as const;

/* ------------------------------------------------------------- gói dịch vụ */

export type SetTenantSubscriptionWithModules = SetTenantSubscriptionRequest & { readonly enablePlanModules?: boolean };

/** `enablePlanModules` chỉ gửi khi chọn gói và tích chọn; không bao giờ thu hồi phân hệ đang chạy của tenant. */
export function subscriptionToRequest(planKey: string, trialEndsOn: string, enablePlanModules = false): SetTenantSubscriptionWithModules {
  return {
    planKey: planKey === '' ? null : planKey,
    trialEndsAt: dayToExpiresAt(trialEndsOn),
    ...(planKey !== '' && enablePlanModules ? { enablePlanModules: true } : {}),
  };
}

/** Phân hệ của gói mà tenant chưa được cấp: những phân hệ sẽ được bật thêm khi tích chọn. */
export function modulesToEnable(planModules: readonly string[], enabled: ReadonlySet<string>): string[] {
  return planModules.filter((key) => !enabled.has(key));
}

export function validateSubscription(trialEndsOn: string): string | null {
  if (trialEndsOn && !isValidDay(trialEndsOn)) return 'Ngày hết dùng thử không hợp lệ.';
  return null;
}

/* --------------------------------------------------------------- nhóm dòng */

export interface Grouped<T> {
  readonly key: string;
  readonly label: string;
  readonly items: readonly T[];
}

function groupRows<T>(
  rows: readonly T[],
  groupOf: (row: T) => string,
  labels: Readonly<Record<string, string>>,
  order: readonly string[],
): Grouped<T>[] {
  const buckets = new Map<string, T[]>();
  for (const row of rows) {
    const key = groupOf(row);
    const list = buckets.get(key);
    if (list) list.push(row);
    else buckets.set(key, [row]);
  }
  return [...buckets.entries()]
    .sort(([a], [b]) => (order.indexOf(a) + 1 || 99) - (order.indexOf(b) + 1 || 99))
    .map(([key, items]) => ({ key, label: labels[key] ?? key, items }));
}

export function groupResourceRows(rows: readonly TenantLimitRow[]): Grouped<TenantLimitRow>[] {
  return groupRows(rows, (row) => row.definition.group, RESOURCE_GROUP_LABELS, RESOURCE_GROUP_ORDER);
}

export function groupFeatureRows(rows: readonly TenantFeatureRow[]): Grouped<TenantFeatureRow>[] {
  return groupRows(rows, (row) => row.definition.group, FEATURE_GROUP_LABELS, FEATURE_GROUP_ORDER);
}

export function groupDefinitions<T extends { readonly group: string }>(
  items: readonly T[],
  kind: 'resource' | 'feature',
): Grouped<T>[] {
  return groupRows(
    items,
    (item) => item.group,
    kind === 'resource' ? RESOURCE_GROUP_LABELS : FEATURE_GROUP_LABELS,
    kind === 'resource' ? RESOURCE_GROUP_ORDER : FEATURE_GROUP_ORDER,
  );
}

/* ------------------------------------------------------------- sắp xếp */

export type SortDirection = 'asc' | 'desc';

export interface SortState {
  readonly key: string;
  readonly direction: SortDirection;
}

/** Bấm tiêu đề cột: chưa sắp xếp thì tăng dần, rồi giảm dần, rồi bỏ sắp xếp. */
export function nextSort(current: SortState | undefined, key: string): SortState | undefined {
  if (!current || current.key !== key) return { key, direction: 'asc' };
  if (current.direction === 'asc') return { key, direction: 'desc' };
  return undefined;
}

type SortValue = string | number | null | undefined;

function compareValues(a: SortValue, b: SortValue): number {
  const aEmpty = a === null || a === undefined || a === '';
  const bEmpty = b === null || b === undefined || b === '';
  if (aEmpty && bEmpty) return 0;
  if (aEmpty) return 1;
  if (bEmpty) return -1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a).localeCompare(String(b), 'vi', { numeric: true, sensitivity: 'base' });
}

/** Sắp xếp ổn định; ô trống luôn xuống cuối dù tăng hay giảm. Không có `sort` thì giữ nguyên thứ tự. */
export function sortRows<T>(
  rows: readonly T[],
  sort: SortState | undefined,
  valueOf: (row: T, key: string) => SortValue,
): T[] {
  if (!sort) return [...rows];
  const sign = sort.direction === 'asc' ? 1 : -1;
  return rows
    .map((row, index) => ({ row, index }))
    .sort((x, y) => {
      const a = valueOf(x.row, sort.key);
      const b = valueOf(y.row, sort.key);
      const aEmpty = a === null || a === undefined || a === '';
      const bEmpty = b === null || b === undefined || b === '';
      if (aEmpty !== bEmpty) return aEmpty ? 1 : -1;
      return compareValues(a, b) * sign || x.index - y.index;
    })
    .map(({ row }) => row);
}

/** Giá trị sắp xếp của dòng hạn mức theo khoá cột. */
export function limitRowSortValue(row: TenantLimitRow, key: string): SortValue {
  switch (key) {
    case 'resource':
      return row.definition.label;
    case 'usage':
      return usageRatio(row.usage.used, row.effective) ?? -1;
    case 'effective':
      return row.effective.mode === 'unlimited' || row.effective.limitValue === null ? Number.MAX_SAFE_INTEGER : row.effective.limitValue;
    case 'source':
      return SOURCE_LABELS[row.effective.source];
    default:
      return null;
  }
}

export function featureRowSortValue(row: TenantFeatureRow, key: string): SortValue {
  switch (key) {
    case 'feature':
      return row.definition.label;
    case 'state':
      return row.enabled ? 1 : 0;
    case 'source':
      return SOURCE_LABELS[row.source];
    case 'expires':
      return row.override?.expiresAt ?? null;
    default:
      return null;
  }
}

/* ------------------------------------------------------------- ước tính phí */

/** Nhãn tài nguyên cho dòng ước tính; khoá lạ thì trả lại chính khoá. */
export function resourceLabel(resourceKey: string): string {
  return limitResource(resourceKey)?.label ?? resourceKey;
}

export function featureLabel(featureKey: string): string {
  return limitFeature(featureKey)?.label ?? featureKey;
}

export const ESTIMATE_KIND_LABELS = { addon: 'Mua thêm', overage: 'Vượt hạn mức' } as const;

export function estimateLineSortValue(line: TenantBillingEstimate['lines'][number], key: string): SortValue {
  switch (key) {
    case 'kind':
      return ESTIMATE_KIND_LABELS[line.kind];
    case 'resource':
      return resourceLabel(line.resourceKey);
    case 'quantity':
      return line.quantity;
    case 'unitPrice':
      return line.unitPrice;
    case 'amount':
      return line.amount;
    case 'note':
      return line.note;
    default:
      return null;
  }
}

/** "2026-12" thành "12/2026". */
export function formatPeriodKey(periodKey: string): string {
  const match = /^(\d{4})-(\d{2})$/.exec(periodKey);
  return match ? `${match[2]}/${match[1]}` : periodKey;
}

/* ------------------------------------------------------------- nháp gói */

export type PlanLimitDraftMode = 'unset' | LimitMode;

export interface PlanLimitDraft {
  readonly mode: PlanLimitDraftMode;
  readonly limitValue: string;
  readonly enforcement: LimitEnforcementPolicy;
  readonly overageUnitPrice: string;
}

export type PlanFeatureDraft = 'unset' | 'on' | 'off';

/** Gói kèm danh sách phân hệ cho phép (backend: bảng `plan_modules`; hợp đồng chưa có trường này nên khai báo thêm tại đây). */
export type PlanWithModules = PlanDetail & { readonly modules?: readonly string[] };
export type SavePlanRequestWithModules = SavePlanRequest & { readonly modules?: readonly string[] };

export interface PlanDraft {
  /** Mã gói (khoá `key`). Gói mới: gợi ý từ tên; gói đã có tenant dùng: khoá không đổi. */
  readonly key: string;
  /** Phân hệ gói cho phép (khoá module). */
  readonly modules: readonly string[];
  readonly name: string;
  readonly description: string;
  readonly status: 'active' | 'archived';
  readonly limits: Readonly<Record<string, PlanLimitDraft>>;
  readonly features: Readonly<Record<string, PlanFeatureDraft>>;
}

export const EMPTY_PLAN_LIMIT_DRAFT: PlanLimitDraft = { mode: 'unset', limitValue: '', enforcement: 'hard', overageUnitPrice: '' };

export function emptyPlanDraft(): PlanDraft {
  return { key: '', modules: [], name: '', description: '', status: 'active', limits: {}, features: {} };
}

export function planDraftFromDetail(plan: PlanWithModules): PlanDraft {
  const limits: Record<string, PlanLimitDraft> = {};
  for (const limit of plan.limits) {
    limits[limit.resourceKey] = {
      mode: limit.mode,
      limitValue: numberToText(limit.mode === 'limited' ? limit.limitValue : null),
      enforcement: limit.enforcement,
      overageUnitPrice: numberToText(limit.overageUnitPrice),
    };
  }
  const features: Record<string, PlanFeatureDraft> = {};
  for (const feature of plan.features) features[feature.featureKey] = feature.enabled ? 'on' : 'off';
  return { key: plan.key, modules: [...(plan.modules ?? [])], name: plan.name, description: plan.description ?? '', status: plan.status, limits, features };
}

export function planLimitDraft(draft: PlanDraft, resourceKey: string): PlanLimitDraft {
  return draft.limits[resourceKey] ?? EMPTY_PLAN_LIMIT_DRAFT;
}

export function planFeatureDraft(draft: PlanDraft, featureKey: string): PlanFeatureDraft {
  return draft.features[featureKey] ?? 'unset';
}

export function samePlanDraft(a: PlanDraft, b: PlanDraft): boolean {
  if (a.name.trim() !== b.name.trim() || a.description.trim() !== b.description.trim() || a.status !== b.status) return false;
  if (a.key.trim() !== b.key.trim() || [...a.modules].sort().join() !== [...b.modules].sort().join()) return false;
  const limitKeys = new Set([...Object.keys(a.limits), ...Object.keys(b.limits)]);
  for (const key of limitKeys) {
    const x = planLimitDraft(a, key);
    const y = planLimitDraft(b, key);
    if (x.mode !== y.mode) return false;
    if (x.mode === 'unset') continue;
    if (x.mode === 'limited' && (x.limitValue !== y.limitValue || x.enforcement !== y.enforcement)) return false;
    if (x.mode === 'limited' && x.enforcement === 'soft' && x.overageUnitPrice !== y.overageUnitPrice) return false;
  }
  const featureKeys = new Set([...Object.keys(a.features), ...Object.keys(b.features)]);
  for (const key of featureKeys) {
    if (planFeatureDraft(a, key) !== planFeatureDraft(b, key)) return false;
  }
  return true;
}

const PLAN_KEY = /^[a-z0-9][a-z0-9-]{1,47}$/;

/** Lỗi mã gói: sai định dạng hoặc trùng gói khác; `null` nếu hợp lệ. */
export function validatePlanKey(key: string, existingKeys: readonly string[], ownKey?: string): string | null {
  const value = key.trim();
  if (value === '') return 'Nhập mã gói.';
  if (!PLAN_KEY.test(value)) return 'Mã gói chỉ gồm chữ thường không dấu, số và dấu gạch ngang (2 đến 48 ký tự).';
  if (value !== ownKey && existingKeys.includes(value)) return 'Mã gói này đã được dùng cho gói khác.';
  return null;
}

export function validatePlanDraft(draft: PlanDraft, existingKeys: readonly string[] = [], ownKey?: string): string | null {
  if (draft.name.trim() === '') return 'Nhập tên gói.';
  const keyError = validatePlanKey(draft.key, existingKeys, ownKey);
  if (keyError) return keyError;
  for (const [key, limit] of Object.entries(draft.limits)) {
    if (limit.mode !== 'limited') continue;
    const label = resourceLabel(key);
    if (limit.limitValue.trim() === '') return `Nhập số lượng cho "${label}".`;
    if (parseWhole(limit.limitValue) === null) return `Số lượng của "${label}" phải là số nguyên từ 0 trở lên.`;
    if (limit.enforcement === 'soft' && limit.overageUnitPrice.trim() !== '' && parseAmount(limit.overageUnitPrice) === null) {
      return `Đơn giá vượt của "${label}" không hợp lệ.`;
    }
  }
  return null;
}

/** Mã gói không dấu từ tên ("Gói Khởi nghiệp" thành "goi-khoi-nghiep"). */
export function planKeyFromName(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

/** `key` chỉ gửi khi truyền vào (tạo mới, hoặc đổi mã của gói chưa có tenant dùng). `modules` luôn gửi theo nháp. */
export function planDraftToRequest(draft: PlanDraft, key?: string): SavePlanRequestWithModules {
  const limits: SavePlanRequest['limits'][number][] = [];
  for (const [resourceKey, limit] of Object.entries(draft.limits)) {
    if (limit.mode === 'unset') continue;
    if (limit.mode === 'limited') {
      const soft = limit.enforcement === 'soft';
      limits.push({
        resourceKey,
        mode: 'limited',
        limitValue: parseWhole(limit.limitValue) ?? 0,
        enforcement: limit.enforcement,
        overageUnitPrice: soft ? parseAmount(limit.overageUnitPrice) : null,
      });
    } else {
      limits.push({
        resourceKey,
        mode: limit.mode,
        limitValue: limit.mode === 'blocked' ? 0 : null,
        enforcement: 'hard',
        overageUnitPrice: null,
      });
    }
  }
  const features: SavePlanRequest['features'][number][] = [];
  for (const [featureKey, value] of Object.entries(draft.features)) {
    if (value !== 'unset') features.push({ featureKey, enabled: value === 'on' });
  }
  return {
    ...(key ? { key } : {}),
    name: draft.name.trim(),
    description: draft.description.trim() === '' ? null : draft.description.trim(),
    status: draft.status,
    modules: [...draft.modules],
    limits,
    features,
  };
}

/** Tóm tắt hạn mức của gói trong danh sách: "Người dùng đang hoạt động: 10". */
export function planLimitSummary(plan: PlanDetail, resourceKey: string): string {
  const limit = plan.limits.find((item) => item.resourceKey === resourceKey);
  const unit = limitResource(resourceKey)?.unit ?? '';
  if (!limit) return 'Mặc định';
  return describeLimit({ mode: limit.mode, limitValue: limit.limitValue }, unit);
}

/** Số tính năng đang bật trong gói. */
export function enabledFeatureCount(plan: PlanDetail): number {
  return plan.features.filter((item) => item.enabled).length;
}

/* ------------------------------------------------- ghi đè khác với gói */

/** Ghi đè hạn mức có khác giá trị của gói không (không có ghi đè thì không khác). */
export function limitOverrideDiffers(row: TenantLimitRow): boolean {
  const override = row.override;
  if (!override) return false;
  const plan = row.planValue;
  if (!plan) return true;
  return (
    override.mode !== plan.mode ||
    (override.mode === 'limited' && (override.limitValue !== plan.limitValue || override.enforcement !== plan.enforcement))
  );
}

export function featureOverrideDiffers(row: TenantFeatureRow): boolean {
  return row.override !== null && row.override.enabled !== (row.planEnabled ?? true);
}

/** Câu mô tả giá trị của gói để đặt cạnh ghi đè: "Gói đặt 10 người dùng". */
export function planValueText(row: TenantLimitRow): string {
  return row.planValue ? `Gói đặt ${describeLimit(row.planValue, row.definition.unit)}` : 'Gói không khai báo mục này';
}

/** Danh sách ghi đè của tenant sẽ mất khi "Đặt lại theo gói". */
export function listTenantOverrides(
  resources: readonly TenantLimitRow[],
  features: readonly TenantFeatureRow[],
): { kind: 'limit' | 'feature'; key: string; text: string }[] {
  const items: { kind: 'limit' | 'feature'; key: string; text: string }[] = [];
  for (const row of resources) {
    if (!row.override) continue;
    const value = describeLimit({ mode: row.override.mode, limitValue: row.override.limitValue }, row.definition.unit);
    items.push({ kind: 'limit', key: row.definition.key, text: `${row.definition.label}: ${value} (${planValueText(row).toLocaleLowerCase('vi')})` });
  }
  for (const row of features) {
    if (!row.override) continue;
    items.push({
      kind: 'feature',
      key: row.definition.key,
      text: `${row.definition.label}: ${row.override.enabled ? 'Bật' : 'Tắt'} (gói ${row.planEnabled === null ? 'không khai báo' : row.planEnabled ? 'bật' : 'tắt'})`,
    });
  }
  return items;
}

/* ------------------------------------------------------------- mẫu gói */

export interface PlanTemplate {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly draft: PlanDraft;
}

function limited(value: number, enforcement: LimitEnforcementPolicy = 'hard', price = ''): PlanLimitDraft {
  return { mode: 'limited', limitValue: String(value), enforcement, overageUnitPrice: price };
}
const UNLIMITED: PlanLimitDraft = { mode: 'unlimited', limitValue: '', enforcement: 'hard', overageUnitPrice: '' };

const ALL_FEATURES_ON: Record<string, PlanFeatureDraft> = {
  'feature.video_call': 'on',
  'feature.meeting_link': 'on',
  'feature.call_recording': 'on',
  'feature.data_export': 'on',
  'feature.data_import': 'on',
  'feature.custom_branding': 'on',
  'feature.api_access': 'on',
  'feature.ai_assistant': 'on',
};

/**
 * Mẫu điền nhanh khi tạo gói. Chỉ có ở giao diện (không gieo vào DB): người dùng chọn mẫu rồi sửa số thoải mái.
 */
export const PLAN_TEMPLATES: readonly PlanTemplate[] = [
  {
    id: 'startup',
    label: 'Khởi nghiệp (miễn phí có khung)',
    description: 'Khung nhỏ cho doanh nghiệp mới: 5 người dùng, 5 GB, tắt ghi cuộc gọi, thương hiệu, API và AI.',
    draft: {
      key: '',
      modules: [],
      name: 'Gói Khởi nghiệp',
      description: 'Dùng miễn phí trong một khung giới hạn; lớn lên thì nâng gói hoặc mua thêm.',
      status: 'active',
      limits: {
        active_users: limited(5),
        procedure_definitions: limited(10),
        procedure_instances_month: limited(100),
        projects_total: limited(5),
        projects_month: limited(5),
        storage_gb: limited(5),
        call_participants_max: limited(4),
      },
      features: {
        ...ALL_FEATURES_ON,
        'feature.call_recording': 'off',
        'feature.custom_branding': 'off',
        'feature.api_access': 'off',
        'feature.ai_assistant': 'off',
      },
    },
  },
  {
    id: 'standard',
    label: 'Tiêu chuẩn',
    description: 'Doanh nghiệp nhỏ đang vận hành: 30 người dùng, 50 GB, bật ghi cuộc gọi, tắt API và AI.',
    draft: {
      key: '',
      modules: [],
      name: 'Gói Tiêu chuẩn',
      description: 'Gói vận hành cơ bản cho doanh nghiệp vừa và nhỏ.',
      status: 'active',
      limits: {
        active_users: limited(30),
        procedure_definitions: limited(50),
        procedure_instances_month: limited(500),
        projects_total: limited(30),
        projects_month: limited(10),
        storage_gb: limited(50),
        call_participants_max: limited(10),
      },
      features: { ...ALL_FEATURES_ON, 'feature.api_access': 'off', 'feature.ai_assistant': 'off' },
    },
  },
  {
    id: 'enterprise',
    label: 'Doanh nghiệp',
    description: 'Quy mô lớn: 200 người dùng (cho vượt, tính phí), 500 GB, bật mọi tính năng.',
    draft: {
      key: '',
      modules: [],
      name: 'Gói Doanh nghiệp',
      description: 'Gói toàn diện cho doanh nghiệp quy mô lớn.',
      status: 'active',
      limits: {
        active_users: limited(200, 'soft'),
        procedure_definitions: limited(500),
        procedure_instances_month: UNLIMITED,
        projects_total: UNLIMITED,
        projects_month: UNLIMITED,
        storage_gb: limited(500),
        call_participants_max: limited(50),
      },
      features: { ...ALL_FEATURES_ON },
    },
  },
  {
    id: 'full',
    label: 'Đầy đủ (không giới hạn)',
    description: 'Mọi hạn mức không giới hạn, mọi tính năng bật.',
    draft: {
      key: '',
      modules: [],
      name: 'Gói Đầy đủ',
      description: 'Không giới hạn, đầy đủ tính năng.',
      status: 'active',
      limits: Object.fromEntries(LIMIT_RESOURCES_KEYS().map((key) => [key, UNLIMITED])),
      features: { ...ALL_FEATURES_ON },
    },
  },
];

function LIMIT_RESOURCES_KEYS(): string[] {
  return LIMIT_RESOURCES.map((item) => item.key);
}

/** Áp mẫu vào nháp: thay hạn mức và tính năng; tên và mô tả chỉ điền khi người dùng chưa nhập. */
export function applyPlanTemplate(current: PlanDraft, template: PlanTemplate, allModuleKeys: readonly string[] = []): PlanDraft {
  return {
    ...current,
    modules: template.id === 'full' ? [...allModuleKeys] : current.modules,
    name: current.name.trim() === '' ? template.draft.name : current.name,
    description: current.description.trim() === '' ? template.draft.description : current.description,
    limits: { ...template.draft.limits },
    features: { ...template.draft.features },
  };
}

/** Nháp để nhân bản gói: giữ hạn mức và tính năng, đổi tên "(bản sao)", luôn là gói đang dùng. */
export function duplicatePlanDraft(plan: PlanWithModules): PlanDraft {
  return { ...planDraftFromDetail(plan), key: '', name: `${plan.name} (bản sao)`, status: 'active' };
}

/* --------------------------------------------------- ảnh hưởng khi sửa gói */

export interface PlanImpactTenant {
  readonly id: string;
  readonly name: string;
  readonly resources: readonly TenantLimitRow[];
  readonly features: readonly TenantFeatureRow[];
}

export interface PlanImpactLine {
  /** Khoá ổn định của (tenant, mục) để so sánh trước và sau khi sửa. */
  readonly key: string;
  readonly tenantId: string;
  readonly tenantName: string;
  readonly text: string;
}

/**
 * Tính phía giao diện: với từng tenant đang dùng gói (và chưa ghi đè mục đó), hạn mức mới có làm tenant bị chặn tạo mới ngay
 * không (mức dùng đã chạm hoặc vượt hạn mức mới, chặn cứng), hoặc tính năng đang bật bị tắt.
 */
export function planImpact(draft: PlanDraft, tenants: readonly PlanImpactTenant[]): PlanImpactLine[] {
  const lines: PlanImpactLine[] = [];
  for (const tenant of tenants) {
    for (const row of tenant.resources) {
      if (row.override) continue;
      const next = planLimitDraft(draft, row.definition.key);
      const fallback = LIMIT_CATALOG_DEFAULTS[row.definition.key];
      const mode: LimitMode = next.mode === 'unset' ? fallback?.mode ?? 'unlimited' : next.mode;
      const enforcement = next.mode === 'unset' ? fallback?.enforcement ?? 'hard' : next.enforcement;
      const value = next.mode === 'unset' ? fallback?.limitValue ?? null : mode === 'limited' ? parseWhole(next.limitValue) : mode === 'blocked' ? 0 : null;
      if (mode === 'unlimited' || value === null || enforcement === 'soft') continue;
      const total = value + (mode === 'limited' ? row.effective.addOnValue : 0);
      const used = row.usage.used;
      const unit = row.definition.unit;
      if (mode === 'blocked') {
        lines.push({ key: `${tenant.id}:limit:${row.definition.key}`, tenantId: tenant.id, tenantName: tenant.name, text: `${row.definition.label}: bị chặn hoàn toàn (đang dùng ${formatNumber(used)} ${unit})` });
      } else if (used >= total) {
        lines.push({
          key: `${tenant.id}:limit:${row.definition.key}`,
          tenantId: tenant.id,
          tenantName: tenant.name,
          text: `${row.definition.label}: đang dùng ${formatNumber(used)} ${unit}, ${used > total ? 'vượt' : 'chạm'} hạn mức mới ${formatNumber(total)}`,
        });
      }
    }
    for (const row of tenant.features) {
      if (row.override || !row.enabled) continue;
      if (planFeatureDraft(draft, row.definition.key) === 'off') {
        lines.push({ key: `${tenant.id}:feature:${row.definition.key}`, tenantId: tenant.id, tenantName: tenant.name, text: `${row.definition.label}: bị tắt` });
      }
    }
  }
  return lines;
}

/** Chỉ phần ảnh hưởng do thay đổi này gây ra: bỏ các mục tenant đã bị chặn sẵn với nháp ban đầu. */
export function planImpactChange(
  initial: PlanDraft,
  draft: PlanDraft,
  tenants: readonly PlanImpactTenant[],
): PlanImpactLine[] {
  const before = new Set(planImpact(initial, tenants).map((line) => line.key));
  return planImpact(draft, tenants).filter((line) => !before.has(line.key));
}
