import {
  MAX_TAB_CONDITIONS,
  MAX_TAB_GROUPS,
  PROJECT_TAB_FIELDS,
  compactGroups,
  conditionIsEmpty,
  parseConditionGroups,
  projectTabField,
  type ProjectSummary,
  type ProjectTabCondition,
  type ProjectTabConditionGroups,
  type ProjectTabField,
  type ProjectTabFieldDef,
  type ProjectTabFieldKind,
  type ProjectTabOptionSource,
} from '@enterprise-platform/contracts-workspace';

/**
 * Bộ lọc điều kiện của tab Dự án tự tạo, theo logic "Thêm mới tab" của 1Office: các điều kiện trong một nhóm phải thoả CÙNG LÚC
 * (và), nhiều nhóm thì thoả MỘT nhóm là đủ (hoặc). Chỉ có trường mà danh sách dự án đã tải sẵn có dữ liệu, nên lọc ngay ở trình
 * duyệt, không gọi thêm API.
 */

// Kiểu, danh sách trường và cách đọc dữ liệu lưu nằm ở hợp đồng chung (server kiểm cùng một cách trước khi lưu); xuất lại ở
// đây để các nơi đang dùng giữ nguyên đường import.
export {
  MAX_TAB_CONDITIONS,
  MAX_TAB_GROUPS,
  PROJECT_TAB_FIELDS,
  compactGroups,
  conditionIsEmpty,
  parseConditionGroups,
  projectTabField,
};
export type {
  ProjectTabCondition,
  ProjectTabConditionGroups,
  ProjectTabField,
  ProjectTabFieldDef,
  ProjectTabFieldKind,
  ProjectTabOptionSource,
};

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

/** Không có nhóm nào thì mọi dự án đều thoả. */
export function matchesGroups(project: ProjectSummary, groups: ProjectTabConditionGroups | undefined, context: ProjectTabConditionContext = {}): boolean {
  const active = compactGroups(groups);
  if (!active.length) return true;
  return active.some((group) => group.every((condition) => matchesCondition(project, condition, context)));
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
