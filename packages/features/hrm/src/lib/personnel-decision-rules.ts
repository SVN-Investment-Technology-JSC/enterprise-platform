import type {
  CreateHrmPersonnelDecisionPayload,
  HrmPersonnelDecision,
  HrmPersonnelDecisionMode,
  HrmPersonnelDecisionStatus,
  HrmPersonnelDecisionType,
} from '@enterprise-platform/contracts-hrm';

/** Nhãn đủ mọi loại, kể cả `CHANGE_MANAGER` của dữ liệu cũ (không còn chọn được khi tạo mới). */
export const DECISION_TYPE_LABELS: Record<HrmPersonnelDecisionType, string> = {
  APPOINT: 'Bổ nhiệm',
  PROMOTE: 'Thăng chức',
  TRANSFER: 'Điều chuyển',
  CONCURRENT: 'Kiêm nhiệm',
  DISMISS: 'Miễn nhiệm',
  REVOKE: 'Bãi nhiệm',
  CHANGE_MANAGER: 'Đổi quản lý trực tiếp',
};

export const DECISION_STATUS_LABELS: Record<
  HrmPersonnelDecisionStatus,
  string
> = {
  DRAFT: 'Nháp',
  APPROVED: 'Đã duyệt',
  APPLY_PENDING: 'Chờ áp dụng',
  APPLIED: 'Đã áp dụng',
  REJECTED: 'Từ chối',
  CANCELLED: 'Đã hủy',
  RECORDED: 'Đã ghi nhận',
};

export const DECISION_STATUS_TONES: Record<
  HrmPersonnelDecisionStatus,
  string
> = {
  DRAFT: 'bg-slate-100 text-slate-700 border-slate-200',
  APPROVED: 'bg-blue-50 text-blue-700 border-blue-200',
  APPLY_PENDING: 'bg-amber-50 text-amber-700 border-amber-200',
  APPLIED: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  REJECTED: 'bg-red-50 text-red-700 border-red-200',
  CANCELLED: 'bg-slate-100 text-slate-500 border-slate-200',
  RECORDED: 'bg-teal-50 text-teal-700 border-teal-200',
};

/**
 * Các bước áp dụng của một quyết định. Quyết định không còn gán quản lý hay chuyển cấp dưới; hai bước đó chỉ hiện
 * với quyết định cũ còn mang chúng.
 */
export function applyStepLabels(
  d: Pick<HrmPersonnelDecision, 'managerMode' | 'subordinateMode'>,
): [string, string][] {
  const steps: [string, string][] = [['core', 'Chức danh (Core)']];
  if (d.managerMode !== 'KEEP') steps.push(['manager', 'Quản lý trực tiếp (cũ)']);
  if (d.subordinateMode === 'REASSIGN') steps.push(['subordinates', 'Cấp dưới (cũ)']);
  steps.push(['salary', 'Lương']);
  return steps;
}

/** Loại quyết định chọn được khi tạo mới. */
export const DECISION_TYPES: HrmPersonnelDecisionType[] = [
  'APPOINT',
  'PROMOTE',
  'TRANSFER',
  'CONCURRENT',
  'DISMISS',
  'REVOKE',
];
export const DECISION_STATUSES = Object.keys(
  DECISION_STATUS_LABELS,
) as HrmPersonnelDecisionStatus[];

const POSITION_TYPES: readonly HrmPersonnelDecisionType[] = [
  'APPOINT',
  'PROMOTE',
  'TRANSFER',
  'CONCURRENT',
];
/** Loại quyết định có đổi chức danh (cần chức danh mới và tài khoản liên kết). */
export function isPositionChanging(type: HrmPersonnelDecisionType): boolean {
  return POSITION_TYPES.includes(type);
}

/** Có chọn một chức danh làm đối tượng: giao chức danh mới hoặc bãi nhiệm chức danh kiêm nhiệm. */
export function showsTargetPosition(type: HrmPersonnelDecisionType): boolean {
  return isPositionChanging(type) || type === 'REVOKE';
}

export interface DecisionFormState {
  decisionType: HrmPersonnelDecisionType;
  employeeId: string;
  /** Ngày ban hành (ký); để trống được. */
  issueDate: string;
  /** Hiệu lực từ. */
  effectiveDate: string;
  /** Hiệu lực đến (tuỳ chọn). */
  effectiveTo: string;
  reason: string;
  toPositionNodeId: string;
  /** Kiêm nhiệm / Bãi nhiệm: kiêm nhiệm được nối tiếp (thay thế hoặc chấm dứt). */
  replacesDecisionId: string;
  salaryChanged: boolean;
  toSalaryGradeId: string;
  toSalaryStepId: string;
  toSalaryType: 'GROSS' | 'NET';
  toBaseSalary: string;
  /** Ngày áp dụng lương mới; trống = bằng hiệu lực từ. */
  salaryEffectiveDate: string;
  /** Cách lưu: chỉ ghi nhận lịch sử (mặc định) hoặc áp dụng khi đến ngày hiệu lực (cần duyệt). */
  mode: HrmPersonnelDecisionMode;
}

/** `issueDate`: ngày ban hành điền sẵn (thường là hôm nay). */
export function emptyDecisionForm(employeeId = '', issueDate = ''): DecisionFormState {
  return {
    decisionType: 'TRANSFER',
    employeeId,
    issueDate,
    effectiveDate: '',
    effectiveTo: '',
    reason: '',
    toPositionNodeId: '',
    replacesDecisionId: '',
    salaryChanged: false,
    toSalaryGradeId: '',
    toSalaryStepId: '',
    toSalaryType: 'GROSS',
    toBaseSalary: '',
    salaryEffectiveDate: '',
    mode: 'RECORD',
  };
}

export function decisionToForm(d: HrmPersonnelDecision): DecisionFormState {
  return {
    decisionType: d.decisionType,
    employeeId: d.employeeId,
    issueDate: d.issueDate?.slice(0, 10) ?? '',
    effectiveDate: d.effectiveDate.slice(0, 10),
    effectiveTo: d.effectiveTo?.slice(0, 10) ?? '',
    reason: d.reason,
    toPositionNodeId: d.toPositionNodeId ?? '',
    replacesDecisionId: d.replacesDecisionId ?? '',
    salaryChanged: d.salaryChanged,
    toSalaryGradeId: d.toSalaryGradeId ?? '',
    toSalaryStepId: d.toSalaryStepId ?? '',
    toSalaryType: d.toSalaryType ?? 'GROSS',
    toBaseSalary: d.toBaseSalary != null ? String(d.toBaseSalary) : '',
    salaryEffectiveDate: d.salaryEffectiveDate?.slice(0, 10) ?? '',
    mode: d.status === 'RECORDED' ? 'RECORD' : 'APPLY',
  };
}

/** Ngày áp dụng lương đang hiệu lực trên form: ngày riêng nếu có, không thì hiệu lực từ. */
export function formSalaryStartDate(form: Pick<DecisionFormState, 'salaryEffectiveDate' | 'effectiveDate'>): string {
  return form.salaryEffectiveDate || form.effectiveDate;
}

export interface DecisionValidationContext {
  hasAccount?: boolean;
}

/** Trả về danh sách lỗi (rỗng nếu hợp lệ). */
export function validateDecisionForm(
  form: DecisionFormState,
  ctx: DecisionValidationContext = {},
): string[] {
  const errors: string[] = [];
  if (!form.employeeId) errors.push('Chọn nhân viên.');
  if (!form.effectiveDate) errors.push('Nhập ngày hiệu lực.');
  if (form.effectiveDate && form.effectiveTo && form.effectiveTo < form.effectiveDate)
    errors.push('Hiệu lực đến không được trước hiệu lực từ.');
  if (!form.reason.trim()) errors.push('Nhập lý do / căn cứ.');
  if (form.decisionType === 'REVOKE') {
    if (!form.replacesDecisionId) errors.push('Chọn kiêm nhiệm cần bãi nhiệm.');
  } else if (showsTargetPosition(form.decisionType) && !form.toPositionNodeId) {
    errors.push('Chọn chức danh mới.');
  }
  if (isPositionChanging(form.decisionType) && ctx.hasAccount === false) {
    errors.push(
      'Nhân viên chưa liên kết tài khoản, không thể bổ nhiệm vào chức danh ở Core.',
    );
  }
  if (form.mode === 'APPLY' && form.decisionType === 'REVOKE')
    errors.push('Bãi nhiệm chỉ ghi nhận vào lịch sử công tác.');
  if (form.salaryChanged) {
    // Ngạch, bậc là tuỳ chọn (thu gọn); chọn bậc thì phải có ngạch.
    if (form.toSalaryStepId && !form.toSalaryGradeId) errors.push('Chọn ngạch lương.');
    if (!form.toSalaryType) errors.push('Chọn loại lương.');
    const base = Number(form.toBaseSalary);
    if (!form.toBaseSalary || !Number.isFinite(base) || base <= 0)
      errors.push('Nhập lương cơ bản hợp lệ.');
    const salaryStart = formSalaryStartDate(form);
    if (form.effectiveDate && salaryStart < form.effectiveDate)
      errors.push('Ngày áp dụng lương không được trước hiệu lực từ.');
  }
  return errors;
}

/** `withSalary = false`: người lập không xem được lương, không gửi phần lương để máy chủ giữ nguyên. */
export function buildDecisionPayload(
  form: DecisionFormState,
  withSalary = true,
): CreateHrmPersonnelDecisionPayload {
  const salaryStart = formSalaryStartDate(form);
  return {
    decisionType: form.decisionType,
    employeeId: form.employeeId,
    issueDate: form.issueDate || null,
    effectiveDate: form.effectiveDate,
    effectiveTo: form.effectiveTo || null,
    reason: form.reason.trim(),
    mode: form.mode,
    toPositionNodeId:
      showsTargetPosition(form.decisionType) && form.decisionType !== 'REVOKE'
        ? form.toPositionNodeId || null
        : null,
    replacesDecisionId:
      form.decisionType === 'CONCURRENT' || form.decisionType === 'REVOKE'
        ? form.replacesDecisionId || null
        : null,
    ...(withSalary && {
      salaryChanged: form.salaryChanged,
      toSalaryGradeId: form.salaryChanged ? form.toSalaryGradeId : null,
      toSalaryStepId: form.salaryChanged ? form.toSalaryStepId : null,
      toSalaryType: form.salaryChanged ? form.toSalaryType : null,
      toBaseSalary: form.salaryChanged ? Number(form.toBaseSalary) : null,
      // Chỉ gửi khi khác hiệu lực từ; trống nghĩa là lương mới áp dụng cùng ngày hiệu lực.
      salaryEffectiveDate:
        form.salaryChanged && salaryStart !== form.effectiveDate ? salaryStart : null,
    }),
  };
}

/**
 * Nhãn hiệu lực theo thời gian, ghép cạnh trạng thái: "Đã hết hiệu lực" khi quá hiệu lực đến (không tự khôi phục
 * chức vụ cũ), "Chờ hiệu lực" khi đã duyệt mà chưa đến ngày áp dụng.
 */
export function decisionValidityLabel(
  d: Pick<HrmPersonnelDecision, 'status' | 'expired'>,
): string | null {
  if (d.status === 'APPROVED') return 'Chờ hiệu lực';
  if (d.expired && (d.status === 'APPLIED' || d.status === 'RECORDED')) return 'Đã hết hiệu lực';
  return null;
}

/** Chức vụ và đơn vị mới để hiện trong danh sách (miễn nhiệm: chức vụ bị miễn). */
export function decisionTargetText(
  d: Pick<HrmPersonnelDecision, 'decisionType' | 'toPositionName' | 'toUnitName' | 'fromPositionName'>,
): string {
  if (d.decisionType === 'DISMISS') return `Miễn nhiệm: ${d.fromPositionName ?? '----'}`;
  const position = d.toPositionName ?? '----';
  return d.toUnitName ? `${position} · ${d.toUnitName}` : position;
}

export interface DecisionRowActions {
  edit: boolean;
  cancel: boolean;
  approve: boolean;
  reject: boolean;
  retry: boolean;
}

export function decisionRowActions(
  status: HrmPersonnelDecisionStatus,
  perms: { manage: boolean; approve: boolean },
): DecisionRowActions {
  const draft = status === 'DRAFT';
  const editable = draft || status === 'RECORDED';
  return {
    edit: editable && perms.manage,
    cancel: editable && perms.manage,
    approve: draft && perms.approve,
    reject: draft && perms.approve,
    retry: status === 'APPLY_PENDING' && perms.approve,
  };
}

export function formatMoney(v?: number | null): string {
  return v == null ? '----' : `${Number(v).toLocaleString('vi-VN')} đ`;
}

export function formatDateVn(v?: string | null): string {
  if (!v) return '----';
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : v;
}

/** Tóm tắt "từ → đến" cho bảng danh sách. */
export function decisionSummary(d: HrmPersonnelDecision): string {
  const parts: string[] = [];
  if (isPositionChanging(d.decisionType) || d.toPositionName) {
    parts.push(
      `${d.fromPositionName ?? '----'} → ${d.toPositionName ?? '----'}`,
    );
  }
  if (d.managerMode !== 'KEEP') {
    parts.push(
      `QL: ${d.fromManagerName ?? '----'} → ${
        d.managerMode === 'CLEAR' ? 'Không có' : (d.toManagerName ?? '----')
      }`,
    );
  }
  if (d.salaryChanged) {
    parts.push(
      `Lương: ${formatMoney(d.fromBaseSalary)} → ${formatMoney(d.toBaseSalary)}`,
    );
  }
  return parts.join(' | ') || '----';
}

// ---------------------------------------------------------------------------
// Nhóm quyết định theo phòng ban
// ---------------------------------------------------------------------------

export const NO_UNIT_LABEL = 'Chưa xác định đơn vị';

/** Đơn vị của một quyết định: đơn vị sau khi áp dụng, không có thì đơn vị trước đó. */
export function decisionUnitOf(d: Pick<HrmPersonnelDecision, 'toUnitName' | 'fromUnitName'>): string {
  return (d.toUnitName ?? '').trim() || (d.fromUnitName ?? '').trim() || NO_UNIT_LABEL;
}

/** Quyết định còn dở dang: nháp, đã duyệt chưa áp dụng, đang chờ áp dụng. */
export const isOpenDecision = (status: HrmPersonnelDecisionStatus): boolean =>
  status === 'DRAFT' || status === 'APPROVED' || status === 'APPLY_PENDING';

export interface DecisionUnitGroup {
  readonly unit: string;
  readonly rows: readonly HrmPersonnelDecision[];
  readonly open: number;
  readonly applied: number;
}

/**
 * Nhóm quyết định theo đơn vị (phòng ban): các nhóm sắp theo tên tiếng Việt, nhóm "Chưa xác định" ở cuối;
 * trong nhóm, quyết định mới (ngày hiệu lực lớn hơn) lên trước.
 */
export function groupDecisionsByUnit(rows: readonly HrmPersonnelDecision[]): DecisionUnitGroup[] {
  const map = new Map<string, HrmPersonnelDecision[]>();
  for (const row of rows) {
    const unit = decisionUnitOf(row);
    const list = map.get(unit);
    if (list) list.push(row);
    else map.set(unit, [row]);
  }
  return [...map.entries()]
    .sort(([a], [b]) =>
      a === NO_UNIT_LABEL ? 1 : b === NO_UNIT_LABEL ? -1 : a.localeCompare(b, 'vi'),
    )
    .map(([unit, list]) => {
      const sorted = [...list].sort(
        (x, y) => y.effectiveDate.localeCompare(x.effectiveDate) || y.decisionNo.localeCompare(x.decisionNo),
      );
      return {
        unit,
        rows: sorted,
        open: sorted.filter((d) => isOpenDecision(d.status)).length,
        applied: sorted.filter((d) => d.status === 'APPLIED').length,
      };
    });
}

export interface DecisionStats {
  readonly total: number;
  readonly open: number;
  readonly applied: number;
  readonly closed: number;
  readonly units: number;
}

/** Số liệu tổng quan: tổng, đang xử lý, đã áp dụng, đã từ chối hoặc hủy, số đơn vị có quyết định. */
export function decisionStats(rows: readonly HrmPersonnelDecision[]): DecisionStats {
  return {
    total: rows.length,
    open: rows.filter((d) => isOpenDecision(d.status)).length,
    applied: rows.filter((d) => d.status === 'APPLIED').length,
    closed: rows.filter((d) => d.status === 'REJECTED' || d.status === 'CANCELLED').length,
    units: new Set(rows.map(decisionUnitOf)).size,
  };
}
