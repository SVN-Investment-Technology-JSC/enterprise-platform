/**
 * Cấu hình tab Danh sách dự án của MỘT người dùng: bộ tab có sẵn bật / tắt, thứ tự, tab tự tạo kèm bộ lọc điều kiện (như
 * "Thêm mới tab" của 1Office). Dùng chung cho:
 *  - web (`project-list-tabs`, `project-tab-conditions` của feature Workspace): ghép với bộ tab có sẵn, khớp dự án, đếm;
 *  - server (kho tuỳ chọn riêng của người dùng trong Workspace): đọc / chuẩn hoá và kiểm cỡ trước khi lưu;
 *  - mobile: đọc đúng dạng JSON này từ `GET /api/workspace/v1/me/settings/project-tabs`.
 *
 * Ở đây chỉ có kiểu, hằng và hàm đọc dữ liệu lưu thuần (không DOM, không Node), để server và trình duyệt chuẩn hoá cùng một
 * cách. Luật khớp dự án với tab nằm ở web.
 */

/* ------------------------------------------------------------------ Vai trò, trạng thái */

/**
 * Vai trò của người xem trong dự án: `any` không xét; `manage` Bạn quản trị; `do` Bạn thực hiện; `follow` Bạn theo dõi;
 * `dept` Phòng ban bạn; `pending` Chờ bạn thực hiện.
 */
export const PROJECT_TAB_ROLES = ['any', 'manage', 'do', 'follow', 'dept', 'pending'] as const;
export type ProjectTabRole = (typeof PROJECT_TAB_ROLES)[number];

/**
 * Nhóm trạng thái: `any` mọi dự án; `open` (Đang làm) dự án chưa lưu trữ; `archived` (Lưu trữ) dự án đã lưu trữ; còn lại là
 * đúng một trạng thái của dự án.
 */
export const PROJECT_TAB_STATUSES = ['any', 'open', 'archived', 'planning', 'active', 'on_hold', 'completed', 'cancelled'] as const;
export type ProjectTabStatus = (typeof PROJECT_TAB_STATUSES)[number];

export const isProjectTabRole = (value: unknown): value is ProjectTabRole => PROJECT_TAB_ROLES.includes(value as ProjectTabRole);
export const isProjectTabStatus = (value: unknown): value is ProjectTabStatus =>
  PROJECT_TAB_STATUSES.includes(value as ProjectTabStatus);

/* ------------------------------------------------------------------ Bộ lọc điều kiện */

export type ProjectTabFieldKind = 'text' | 'multi' | 'date' | 'number';

/** Nguồn lựa chọn của trường kiểu `multi` (nơi gọi đưa danh sách vào). */
export type ProjectTabOptionSource = 'status' | 'type' | 'tag' | 'customer' | 'unit' | 'person';

export interface ProjectTabFieldDef {
  readonly key: ProjectTabField;
  readonly label: string;
  readonly kind: ProjectTabFieldKind;
  readonly source?: ProjectTabOptionSource;
  /** Chữ toán tử hiện cạnh tên trường, như 1Office ("chứa", "thuộc", "trong khoảng"). */
  readonly op: string;
}

export const PROJECT_TAB_FIELDS = [
  { key: 'name', label: 'Tên dự án', kind: 'text', op: 'chứa' },
  { key: 'code', label: 'Mã dự án', kind: 'text', op: 'chứa' },
  { key: 'status', label: 'Trạng thái', kind: 'multi', source: 'status', op: 'thuộc' },
  { key: 'projectType', label: 'Nhóm dự án', kind: 'multi', source: 'type', op: 'thuộc' },
  { key: 'tag', label: 'Nhãn', kind: 'multi', source: 'tag', op: 'có một trong' },
  { key: 'customer', label: 'Khách hàng', kind: 'multi', source: 'customer', op: 'thuộc' },
  { key: 'orgUnit', label: 'Phòng ban phụ trách', kind: 'multi', source: 'unit', op: 'thuộc' },
  { key: 'owner', label: 'Chủ nhiệm', kind: 'multi', source: 'person', op: 'thuộc' },
  { key: 'createdBy', label: 'Người tạo', kind: 'multi', source: 'person', op: 'thuộc' },
  { key: 'startDate', label: 'Bắt đầu', kind: 'date', op: 'trong khoảng' },
  { key: 'endDate', label: 'Kết thúc', kind: 'date', op: 'trong khoảng' },
  { key: 'createdAt', label: 'Ngày tạo', kind: 'date', op: 'trong khoảng' },
  { key: 'updatedAt', label: 'Ngày cập nhật', kind: 'date', op: 'trong khoảng' },
  { key: 'progress', label: 'Tiến độ (%)', kind: 'number', op: 'trong khoảng' },
  { key: 'contractValue', label: 'Giá trị hợp đồng', kind: 'number', op: 'trong khoảng' },
  { key: 'totalItems', label: 'Số công việc', kind: 'number', op: 'trong khoảng' },
  { key: 'overdueItems', label: 'Việc quá hạn', kind: 'number', op: 'trong khoảng' },
] as const satisfies readonly { key: string; label: string; kind: ProjectTabFieldKind; source?: ProjectTabOptionSource; op: string }[];

export type ProjectTabField = (typeof PROJECT_TAB_FIELDS)[number]['key'];

const FIELD_BY_KEY: ReadonlyMap<string, ProjectTabFieldDef> = new Map(
  (PROJECT_TAB_FIELDS as readonly ProjectTabFieldDef[]).map((field) => [field.key, field]),
);

export function projectTabField(key: string): ProjectTabFieldDef | undefined {
  return FIELD_BY_KEY.get(key);
}

/**
 * Một điều kiện. Theo kiểu trường:
 *  - `text`: `text` (chứa, không phân biệt hoa thường, bỏ dấu);
 *  - `multi`: `values` (thuộc một trong các giá trị);
 *  - `date`: `from` / `to` dạng YYYY-MM-DD (gồm cả hai đầu, bỏ trống một đầu là không chặn đầu đó);
 *  - `number`: `min` / `max` (gồm cả hai đầu).
 */
export interface ProjectTabCondition {
  readonly field: ProjectTabField;
  readonly text?: string;
  readonly values?: readonly string[];
  readonly from?: string;
  readonly to?: string;
  readonly min?: number;
  readonly max?: number;
}

/** Các nhóm điều kiện: thoả một nhóm là đủ; trong nhóm phải thoả mọi điều kiện. */
export type ProjectTabConditionGroups = readonly (readonly ProjectTabCondition[])[];

export const MAX_TAB_GROUPS = 5;
export const MAX_TAB_CONDITIONS = 10;
const MAX_VALUES = 200;
const MAX_TEXT = 100;

/** Điều kiện chưa nhập gì (không giá trị) thì coi như không lọc. */
export function conditionIsEmpty(condition: ProjectTabCondition): boolean {
  const kind = projectTabField(condition.field)?.kind;
  if (kind === 'text') return !condition.text?.trim();
  if (kind === 'multi') return !condition.values?.length;
  if (kind === 'date') return !condition.from && !condition.to;
  if (kind === 'number') return condition.min === undefined && condition.max === undefined;
  return true;
}

/** Bỏ điều kiện trống và nhóm trống. */
export function compactGroups(groups: ProjectTabConditionGroups | undefined): ProjectTabCondition[][] {
  return (groups ?? []).map((group) => group.filter((condition) => !conditionIsEmpty(condition))).filter((group) => group.length > 0);
}

const isDay = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/** Đọc nhóm điều kiện từ dữ liệu lưu (JSON bất kỳ): bỏ phần hỏng, giới hạn số lượng. */
export function parseConditionGroups(raw: unknown): ProjectTabCondition[][] {
  if (!Array.isArray(raw)) return [];
  const groups: ProjectTabCondition[][] = [];
  for (const rawGroup of raw.slice(0, MAX_TAB_GROUPS)) {
    if (!Array.isArray(rawGroup)) continue;
    const group: ProjectTabCondition[] = [];
    for (const rawCondition of rawGroup.slice(0, MAX_TAB_CONDITIONS)) {
      if (!rawCondition || typeof rawCondition !== 'object') continue;
      const item = rawCondition as Record<string, unknown>;
      const field = typeof item['field'] === 'string' ? projectTabField(item['field']) : undefined;
      if (!field) continue;
      const condition: ProjectTabCondition = {
        field: field.key,
        ...(field.kind === 'text' && typeof item['text'] === 'string' ? { text: item['text'].slice(0, MAX_TEXT) } : {}),
        ...(field.kind === 'multi' && Array.isArray(item['values'])
          ? { values: item['values'].filter((value): value is string => typeof value === 'string').slice(0, MAX_VALUES) }
          : {}),
        ...(field.kind === 'date' && isDay(item['from']) ? { from: item['from'] } : {}),
        ...(field.kind === 'date' && isDay(item['to']) ? { to: item['to'] } : {}),
        ...(field.kind === 'number' && finite(item['min']) ? { min: item['min'] } : {}),
        ...(field.kind === 'number' && finite(item['max']) ? { max: item['max'] } : {}),
      };
      group.push(condition);
    }
    if (group.length) groups.push(group);
  }
  return compactGroups(groups);
}

/* ------------------------------------------------------------------ Cấu hình của người dùng */

/** Tab người dùng tự tạo: tên, vai trò, trạng thái, bộ lọc điều kiện. */
export interface ProjectTabCustom {
  readonly id: string;
  readonly name: string;
  readonly role: ProjectTabRole;
  readonly status: ProjectTabStatus;
  readonly groups?: ProjectTabConditionGroups;
}

/**
 * Cấu hình tab của một người dùng:
 *  - `order`: thứ tự mọi tab (cả đang tắt), để bật lại tab nằm đúng chỗ cũ;
 *  - `enabled`: các tab đang hiện (ghim trên thanh tab);
 *  - `known`: các tab có sẵn tại thời điểm lưu. Tab có sẵn mới thêm sau này (không có trong `known`) được tự thêm vào cuối
 *    theo mặc định của nó, không đè lên lựa chọn đã có của người dùng với các tab cũ;
 *  - `custom`: tab tự tạo.
 */
export interface ProjectTabConfig {
  readonly order: readonly string[];
  readonly enabled: readonly string[];
  readonly known: readonly string[];
  readonly custom: readonly ProjectTabCustom[];
}

export const MAX_CUSTOM_PROJECT_TABS = 20;
export const MAX_CUSTOM_TAB_NAME = 40;
/** Số id tối đa giữ lại trong mỗi danh sách (`order`, `enabled`, `known`): bộ có sẵn khoảng 35 tab + 20 tab tự tạo. */
const MAX_TAB_IDS = 120;
/** Độ dài tối đa của một id tab. */
const MAX_TAB_ID = 64;

/** Khoá của tuỳ chọn trong kho tuỳ chọn riêng của người dùng (`/me/settings/:key`). */
export const PROJECT_TABS_SETTING_KEY = 'project-tabs';
/** Cỡ tối đa (byte, JSON đã chuẩn hoá) server nhận cho cấu hình tab. */
export const PROJECT_TAB_CONFIG_MAX_BYTES = 64 * 1024;

/** Phản hồi của `GET` / `PUT /me/settings/:key`: `value` rỗng khi người dùng chưa lưu lần nào. */
export interface WorkspaceUserSettingResponse<TValue = unknown> {
  readonly key: string;
  readonly value: TValue | null;
  /** ISO; rỗng khi chưa lưu. */
  readonly updatedAt: string | null;
}

/** Đọc cấu hình từ dữ liệu lưu (JSON bất kỳ); hỏng hoặc không đúng dạng thì `undefined` (dùng mặc định). */
export function parseProjectTabConfig(raw: unknown): ProjectTabConfig | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const value = raw as Record<string, unknown>;
  const ids = (input: unknown): string[] =>
    Array.isArray(input)
      ? input
          .filter((entry): entry is string => typeof entry === 'string' && entry.length > 0 && entry.length <= MAX_TAB_ID)
          .slice(0, MAX_TAB_IDS)
      : [];
  if (!Array.isArray(value['order']) || !Array.isArray(value['enabled'])) return undefined;
  const custom: ProjectTabCustom[] = [];
  if (Array.isArray(value['custom'])) {
    for (const entry of value['custom']) {
      if (!entry || typeof entry !== 'object') continue;
      const item = entry as Record<string, unknown>;
      if (
        typeof item['id'] === 'string' &&
        item['id'].length > 0 &&
        item['id'].length <= MAX_TAB_ID &&
        typeof item['name'] === 'string' &&
        isProjectTabRole(item['role']) &&
        isProjectTabStatus(item['status'])
      ) {
        const groups = parseConditionGroups(item['groups']);
        custom.push({
          id: item['id'],
          name: item['name'].slice(0, MAX_CUSTOM_TAB_NAME),
          role: item['role'],
          status: item['status'],
          ...(groups.length ? { groups } : {}),
        });
      }
    }
  }
  return {
    order: ids(value['order']),
    enabled: ids(value['enabled']),
    known: ids(value['known']),
    custom: custom.slice(0, MAX_CUSTOM_PROJECT_TABS),
  };
}

/** Cỡ (byte UTF-8) của cấu hình khi lưu dạng JSON, để server và web cùng chặn một ngưỡng. */
export function projectTabConfigBytes(config: ProjectTabConfig): number {
  // Đếm tay theo điểm mã (không dùng TextEncoder / Buffer) để chạy được ở mọi môi trường.
  let bytes = 0;
  for (const char of JSON.stringify(config)) {
    const code = char.codePointAt(0) ?? 0;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return bytes;
}
