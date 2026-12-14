import type { DataScopeSource, DataScopeSpec } from '@enterprise-platform/contracts-identity';

/** Bản nháp phạm vi trên giao diện: các ô chọn tách rời, đổi qua lại với `DataScopeSpec` khi lưu. */
export interface ScopeDraft {
  readonly all: boolean;
  /** Phòng ban của mình và các đơn vị con. */
  readonly ownUnitTree: boolean;
  /** Cấp dưới theo "Báo cáo cho". */
  readonly reports: boolean;
  /** Đơn vị chọn đích danh (gồm đơn vị con). */
  readonly unitIds: readonly string[];
  /** Cấp dưới của những người này (trợ lý xem theo sếp). */
  readonly reportsOfUserIds: readonly string[];
}

export const EMPTY_SCOPE_DRAFT: ScopeDraft = {
  all: false,
  ownUnitTree: false,
  reports: false,
  unitIds: [],
  reportsOfUserIds: [],
};

const uniqueSorted = (values: readonly string[]) => [...new Set(values)].sort();

export function specToDraft(spec: DataScopeSpec | null | undefined): ScopeDraft {
  if (!spec || spec.mode === 'module_default') return EMPTY_SCOPE_DRAFT;
  if (spec.mode === 'all') return { ...EMPTY_SCOPE_DRAFT, all: true };
  const sources: readonly DataScopeSource[] = spec.sources;
  return {
    all: false,
    ownUnitTree: sources.some((s) => s.kind === 'own_unit_tree' || s.kind === 'own_unit'),
    reports: sources.some((s) => s.kind === 'reports'),
    unitIds: uniqueSorted(sources.flatMap((s) => (s.kind === 'units' ? s.unitIds : []))),
    reportsOfUserIds: uniqueSorted(sources.flatMap((s) => (s.kind === 'reports_of' ? [s.userId] : []))),
  };
}

/** Không chọn gì nghĩa là theo quy tắc hiện tại của phân hệ, không bao giờ là "toàn công ty". */
export function draftToSpec(draft: ScopeDraft): DataScopeSpec {
  if (draft.all) return { mode: 'all' };
  const sources: DataScopeSource[] = [];
  if (draft.ownUnitTree) sources.push({ kind: 'own_unit_tree' });
  if (draft.reports) sources.push({ kind: 'reports' });
  const unitIds = uniqueSorted(draft.unitIds);
  if (unitIds.length > 0) sources.push({ kind: 'units', unitIds });
  for (const userId of uniqueSorted(draft.reportsOfUserIds)) sources.push({ kind: 'reports_of', userId });
  return sources.length > 0 ? { mode: 'sources', sources } : { mode: 'module_default' };
}

export function sameScope(a: DataScopeSpec | null | undefined, b: DataScopeSpec | null | undefined): boolean {
  return JSON.stringify(draftToSpec(specToDraft(a))) === JSON.stringify(draftToSpec(specToDraft(b)));
}

/** Câu mô tả ngắn hiện cạnh quyền, ví dụ "Phạm vi: Phòng ban của mình; VP Tây Nguyên". */
export function describeScope(
  spec: DataScopeSpec | null | undefined,
  unitName: (id: string) => string,
  userName: (id: string) => string,
): string {
  const draft = specToDraft(spec);
  if (draft.all) return 'Phạm vi: toàn công ty';
  const parts: string[] = [];
  if (draft.ownUnitTree) parts.push('phòng ban của mình');
  if (draft.reports) parts.push('cấp dưới trực tiếp');
  if (draft.unitIds.length > 0) parts.push(draft.unitIds.map(unitName).join(', '));
  if (draft.reportsOfUserIds.length > 0) parts.push(`cấp dưới của ${draft.reportsOfUserIds.map(userName).join(', ')}`);
  return parts.length > 0 ? `Phạm vi: ${parts.join('; ')}` : 'Chưa chọn phạm vi: chỉ dự án mình tham gia';
}

/** Phương án chọn sẵn khi tích một quyền có phạm vi: phòng ban của mình (gồm đơn vị con). */
export const DEFAULT_SCOPE: DataScopeSpec = { mode: 'sources', sources: [{ kind: 'own_unit_tree' }] };

/** Chưa chọn phương án nào (theo quy tắc cũ của module, không xem thêm được gì). */
export function isEmptyScope(spec: DataScopeSpec | null | undefined): boolean {
  return draftToSpec(specToDraft(spec)).mode === 'module_default';
}
