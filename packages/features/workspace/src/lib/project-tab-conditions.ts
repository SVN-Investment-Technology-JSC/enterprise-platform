import type { ProjectSummary } from '@enterprise-platform/contracts-workspace';

/**
 * Bộ lọc điều kiện của tab Dự án tự tạo, theo logic "Thêm mới tab" của 1Office: các điều kiện trong một nhóm phải thoả CÙNG LÚC
 * (và), nhiều nhóm thì thoả MỘT nhóm là đủ (hoặc). Chỉ có trường mà danh sách dự án đã tải sẵn có dữ liệu, nên lọc ngay ở trình
 * duyệt, không gọi thêm API.
 */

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

/** Dữ liệu ngoài dự án để xét điều kiện: đơn vị con của phòng ban đã chọn. */
export interface ProjectTabConditionContext {
  /** Các đơn vị đã chọn kèm đơn vị con; vắng thì chỉ so đúng đơn vị đã chọn. */
  readonly expandUnits?: (ids: readonly string[]) => ReadonlySet<string>;
}

export function foldText(value: string | null | undefined): string {
  return (value ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** Ngày (YYYY-MM-DD theo giờ máy) của một mốc ISO hoặc chuỗi ngày. */
function dayOf(value: string | null | undefined): string | undefined {
  if (!value) return undefined;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return undefined;
  const pad = (number: number) => String(number).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function numberOf(project: ProjectSummary, field: ProjectTabField): number | undefined {
  switch (field) {
    case 'progress':
      return project.progressPercent;
    case 'contractValue':
      return typeof project.contractValue === 'number' ? project.contractValue : undefined;
    case 'totalItems':
      return project.totalItems;
    case 'overdueItems':
      return project.overdueItems;
    default:
      return undefined;
  }
}

function dateOf(project: ProjectSummary, field: ProjectTabField): string | undefined {
  switch (field) {
    case 'startDate':
      return dayOf(project.startDate);
    case 'endDate':
      return dayOf(project.endDate);
    case 'createdAt':
      return dayOf(project.createdAt);
    case 'updatedAt':
      return dayOf(project.updatedAt);
    default:
      return undefined;
  }
}

function valuesOf(project: ProjectSummary, field: ProjectTabField): readonly string[] {
  switch (field) {
    case 'status':
      return [project.status];
    case 'projectType':
      return project.projectType ? [project.projectType] : [];
    case 'tag':
      return project.tagIds ?? [];
    case 'customer':
      return project.customerId ? [project.customerId] : [];
    case 'orgUnit':
      return project.orgUnitId ? [project.orgUnitId] : [];
    case 'owner':
      return project.ownerUserId ? [project.ownerUserId] : [];
    case 'createdBy':
      return project.createdBy ? [project.createdBy] : [];
    default:
      return [];
  }
}

/** Điều kiện chưa nhập gì (không giá trị) thì coi như không lọc. */
export function conditionIsEmpty(condition: ProjectTabCondition): boolean {
  const kind = projectTabField(condition.field)?.kind;
  if (kind === 'text') return !condition.text?.trim();
  if (kind === 'multi') return !condition.values?.length;
  if (kind === 'date') return !condition.from && !condition.to;
  if (kind === 'number') return condition.min === undefined && condition.max === undefined;
  return true;
}

export function matchesCondition(project: ProjectSummary, condition: ProjectTabCondition, context: ProjectTabConditionContext = {}): boolean {
  const field = projectTabField(condition.field);
  if (!field || conditionIsEmpty(condition)) return true;
  switch (field.kind) {
    case 'text': {
      const haystack = foldText(condition.field === 'code' ? project.code : project.name);
      return haystack.includes(foldText(condition.text));
    }
    case 'multi': {
      const wanted =
        condition.field === 'orgUnit' && context.expandUnits ? context.expandUnits(condition.values ?? []) : new Set(condition.values ?? []);
      return valuesOf(project, condition.field).some((value) => wanted.has(value));
    }
    case 'date': {
      const day = dateOf(project, condition.field);
      if (!day) return false;
      if (condition.from && day < condition.from) return false;
      if (condition.to && day > condition.to) return false;
      return true;
    }
    case 'number': {
      const value = numberOf(project, condition.field);
      if (value === undefined) return false;
      if (condition.min !== undefined && value < condition.min) return false;
      if (condition.max !== undefined && value > condition.max) return false;
      return true;
    }
  }
}

/** Bỏ điều kiện trống và nhóm trống. */
export function compactGroups(groups: ProjectTabConditionGroups | undefined): ProjectTabCondition[][] {
  return (groups ?? []).map((group) => group.filter((condition) => !conditionIsEmpty(condition))).filter((group) => group.length > 0);
}

/** Không có nhóm nào thì mọi dự án đều thoả. */
export function matchesGroups(project: ProjectSummary, groups: ProjectTabConditionGroups | undefined, context: ProjectTabConditionContext = {}): boolean {
  const active = compactGroups(groups);
  if (!active.length) return true;
  return active.some((group) => group.every((condition) => matchesCondition(project, condition, context)));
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

/** Lỗi (tiếng Việt) của bộ điều kiện, hoặc `undefined` nếu hợp lệ. */
export function validateConditionGroups(groups: ProjectTabConditionGroups | undefined): string | undefined {
  const list = groups ?? [];
  if (list.length > MAX_TAB_GROUPS) return `Tối đa ${MAX_TAB_GROUPS} nhóm điều kiện.`;
  for (const group of list) {
    if (group.length > MAX_TAB_CONDITIONS) return `Mỗi nhóm tối đa ${MAX_TAB_CONDITIONS} điều kiện.`;
    for (const condition of group) {
      const field = projectTabField(condition.field);
      if (!field) return 'Có điều kiện không hợp lệ.';
      if (field.kind === 'date' && condition.from && condition.to && condition.from > condition.to) {
        return `${field.label}: ngày bắt đầu khoảng phải trước ngày kết thúc.`;
      }
      if (field.kind === 'number' && condition.min !== undefined && condition.max !== undefined && condition.min > condition.max) {
        return `${field.label}: giá trị nhỏ nhất phải không lớn hơn giá trị lớn nhất.`;
      }
    }
  }
  return undefined;
}

export function sameGroups(left: ProjectTabConditionGroups | undefined, right: ProjectTabConditionGroups | undefined): boolean {
  return JSON.stringify(compactGroups(left)) === JSON.stringify(compactGroups(right));
}

/** Số điều kiện đang có hiệu lực (để hiện "3 điều kiện" ở dòng tab). */
export function conditionCount(groups: ProjectTabConditionGroups | undefined): number {
  return compactGroups(groups).reduce((sum, group) => sum + group.length, 0);
}
