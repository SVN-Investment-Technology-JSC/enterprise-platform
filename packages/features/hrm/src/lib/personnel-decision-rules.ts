import {
  HRM_DISCIPLINE_FORM_LABELS,
  HRM_REWARD_FORM_LABELS,
  HRM_TERMINATION_KIND_LABELS,
  type CreateHrmPersonnelDecisionPayload,
  type HrmDecisionAllowanceInput,
  type HrmDecisionCurrentAllowance,
  type HrmDecisionPayrollMode,
  type HrmPersonnelDecision,
  type HrmPersonnelDecisionMode,
  type HrmPersonnelDecisionStatus,
  type HrmPersonnelDecisionType,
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
  SALARY_ADJUST: 'Điều chỉnh lương',
  REWARD: 'Khen thưởng',
  DISCIPLINE: 'Kỷ luật',
  RECEPTION: 'Tiếp nhận',
  TERMINATION: 'Chấm dứt HĐLĐ',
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
  d: Pick<HrmPersonnelDecision, 'managerMode' | 'subordinateMode'> &
    Partial<Pick<HrmPersonnelDecision, 'decisionType' | 'payrollMode' | 'allowanceChanges' | 'salaryChanged' | 'contractAmendment'>>,
): [string, string][] {
  if (d.decisionType && isMemberType(d.decisionType))
    return d.payrollMode === 'PAYROLL' ? [['payroll', 'Đưa tiền vào kỳ lương']] : [];
  if (d.decisionType === 'TERMINATION')
    return [
      ['core', 'Kết thúc chức danh (Core)'],
      ['contract', 'Kết thúc hợp đồng'],
      ['employee', 'Chuyển nghỉ việc'],
    ];
  const steps: [string, string][] = d.decisionType === 'SALARY_ADJUST' ? [] : [['core', 'Chức danh (Core)']];
  if (d.managerMode !== 'KEEP') steps.push(['manager', 'Quản lý trực tiếp (cũ)']);
  if (d.subordinateMode === 'REASSIGN') steps.push(['subordinates', 'Cấp dưới (cũ)']);
  if (d.salaryChanged !== false) steps.push(['salary', 'Lương']);
  if (d.allowanceChanges?.length) steps.push(['allowance', 'Phụ cấp']);
  if (d.contractAmendment) steps.push(['amendment', 'Phụ lục hợp đồng']);
  return steps;
}

/** Loại quyết định tự sinh được phụ lục hợp đồng khi áp dụng; loại đổi được loại hợp đồng. */
export function createsAmendment(type: HrmPersonnelDecisionType): boolean {
  return ['SALARY_ADJUST', 'APPOINT', 'PROMOTE', 'TRANSFER'].includes(type);
}
export function changesContractType(type: HrmPersonnelDecisionType): boolean {
  return type === 'APPOINT' || type === 'PROMOTE';
}

/** Loại quyết định chọn được khi tạo mới. */
export const DECISION_TYPES: HrmPersonnelDecisionType[] = [
  'APPOINT',
  'PROMOTE',
  'TRANSFER',
  'CONCURRENT',
  'DISMISS',
  'REVOKE',
  'SALARY_ADJUST',
  'REWARD',
  'DISCIPLINE',
  'RECEPTION',
  'TERMINATION',
];
export const DECISION_STATUSES = Object.keys(
  DECISION_STATUS_LABELS,
) as HrmPersonnelDecisionStatus[];

const POSITION_TYPES: readonly HrmPersonnelDecisionType[] = [
  'APPOINT',
  'PROMOTE',
  'TRANSFER',
  'CONCURRENT',
  'RECEPTION',
];

/** Khen thưởng / kỷ luật: chọn nhiều người một lần, mỗi người một số tiền (mặc định cùng mức). */
export function isMemberType(type: HrmPersonnelDecisionType): boolean {
  return type === 'REWARD' || type === 'DISCIPLINE';
}

/** Loại mang được thay đổi phụ cấp kèm quyết định. */
export function carriesAllowances(type: HrmPersonnelDecisionType): boolean {
  return ['SALARY_ADJUST', 'TRANSFER', 'APPOINT', 'PROMOTE', 'DISMISS'].includes(type);
}

/** Loại phải lập để duyệt và áp dụng (không có kiểu chỉ ghi nhận). */
export function requiresApply(type: HrmPersonnelDecisionType): boolean {
  return type === 'SALARY_ADJUST' || type === 'TERMINATION';
}

/** Hình thức chọn được theo loại (khen thưởng, kỷ luật, kiểu chấm dứt HĐLĐ). */
export function decisionFormOptions(type: HrmPersonnelDecisionType): { value: string; label: string }[] {
  const labels: Readonly<Record<string, string>> =
    type === 'REWARD' ? HRM_REWARD_FORM_LABELS
    : type === 'DISCIPLINE' ? HRM_DISCIPLINE_FORM_LABELS
    : type === 'TERMINATION' ? HRM_TERMINATION_KIND_LABELS
    : {};
  return Object.entries(labels).map(([value, label]) => ({ value, label }));
}

/** Hình thức có tiền: tiền thưởng (khen thưởng tiền mặt) hoặc tiền phạt / bồi thường. */
export function formHasMoney(type: HrmPersonnelDecisionType, form: string): boolean {
  return (type === 'REWARD' && form === 'CASH') || (type === 'DISCIPLINE' && form === 'FINE');
}

export function decisionFormLabel(type: HrmPersonnelDecisionType, form?: string | null): string | null {
  if (!form) return null;
  return decisionFormOptions(type).find((o) => o.value === form)?.label ?? form;
}

export function payrollModeLabel(type: HrmPersonnelDecisionType, mode?: HrmDecisionPayrollMode | null): string | null {
  if (!mode) return null;
  if (mode === 'PAYROLL') return type === 'DISCIPLINE' ? 'Trừ vào kỳ lương' : 'Cộng vào kỳ lương';
  return type === 'DISCIPLINE' ? 'Đã thu ngoài lương' : 'Đã chi ngoài lương';
}
/** Loại quyết định có đổi chức danh (cần chức danh mới và tài khoản liên kết). */
export function isPositionChanging(type: HrmPersonnelDecisionType): boolean {
  return POSITION_TYPES.includes(type);
}

/** Điều chỉnh lương: chỉ đổi mức lương, luôn phải duyệt để áp dụng. */
export function isSalaryOnly(type: HrmPersonnelDecisionType): boolean {
  return type === 'SALARY_ADJUST';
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
  toBaseSalary: string;
  /** Ngày áp dụng lương mới; trống = bằng hiệu lực từ. */
  salaryEffectiveDate: string;
  /** Cách lưu: chỉ ghi nhận lịch sử (mặc định) hoặc áp dụng khi đến ngày hiệu lực (cần duyệt). */
  mode: HrmPersonnelDecisionMode;
  /** Khen thưởng / kỷ luật: người được chọn; `amount` trống = theo mức chung. */
  members: { employeeId: string; amount: string }[];
  /** Mức chung cho mọi người (sửa riêng từng người nếu cần). */
  commonAmount: string;
  /** Hình thức khen thưởng / kỷ luật, kiểu chấm dứt HĐLĐ. */
  decisionForm: string;
  /** Tiền khen thưởng / kỷ luật: vào kỳ lương hoặc đã thanh toán. */
  payrollMode: HrmDecisionPayrollMode;
  /**
   * Phụ cấp sửa trên form, theo khoản: `amount` mức mới (trống = giữ nguyên), `remove` bỏ khoản. Khoản không có trong đây
   * giữ nguyên.
   */
  allowanceEdits: Record<string, { amount: string; remove: boolean }>;
  /** Tạo phụ lục hợp đồng khi áp dụng: '' = không, DRAFT = nháp, SIGNED = ký luôn. */
  contractAmendment: '' | 'DRAFT' | 'SIGNED';
  /** Bổ nhiệm / thăng chức: loại hợp đồng mới ('' = giữ loại). */
  amendmentContractType: string;
  amendmentEffectiveTo: string;
}

/** `issueDate`: ngày ban hành điền sẵn (thường là hôm nay). */
export function emptyDecisionForm(employeeId = '', issueDate = ''): DecisionFormState {
  return {
    decisionType: 'TRANSFER',
    employeeId,
    issueDate,
    // Hiệu lực mặc định cùng ngày ban hành (thường là hôm nay); sửa khi cần.
    effectiveDate: issueDate,
    effectiveTo: '',
    reason: '',
    toPositionNodeId: '',
    replacesDecisionId: '',
    salaryChanged: false,
    toBaseSalary: '',
    salaryEffectiveDate: '',
    mode: 'RECORD',
    members: employeeId ? [{ employeeId, amount: '' }] : [],
    commonAmount: '',
    decisionForm: '',
    payrollMode: 'PAYROLL',
    allowanceEdits: {},
    contractAmendment: '',
    amendmentContractType: '',
    amendmentEffectiveTo: '',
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
    toBaseSalary: d.toBaseSalary != null ? String(d.toBaseSalary) : '',
    salaryEffectiveDate: d.salaryEffectiveDate?.slice(0, 10) ?? '',
    mode: d.status === 'RECORDED' ? 'RECORD' : 'APPLY',
    members: (d.members ?? []).map((m) => ({ employeeId: m.employeeId, amount: m.amount != null ? String(m.amount) : '' })),
    commonAmount: '',
    decisionForm: d.decisionForm ?? '',
    payrollMode: d.payrollMode ?? 'PAYROLL',
    allowanceEdits: Object.fromEntries(
      (d.allowanceChanges ?? []).map((c) => [
        c.payItemId,
        { amount: c.toAmount != null ? String(c.toAmount) : '', remove: c.toAmount == null },
      ]),
    ),
    contractAmendment: d.contractAmendment ?? '',
    amendmentContractType: d.amendmentContractType ?? '',
    amendmentEffectiveTo: d.amendmentEffectiveTo?.slice(0, 10) ?? '',
  };
}

/** Số tiền của một người: số riêng nếu có, không thì mức chung; null khi không có tiền. */
export function memberAmount(form: Pick<DecisionFormState, 'commonAmount'>, member: { amount: string }): number | null {
  const raw = member.amount.trim() || form.commonAmount.trim();
  if (!raw) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : NaN;
}

/** Tổng tiền khen thưởng / kỷ luật trên form. */
export function membersTotal(form: Pick<DecisionFormState, 'commonAmount' | 'members'>): number {
  return form.members.reduce((sum, m) => sum + (memberAmount(form, m) || 0), 0);
}

/**
 * Thay đổi phụ cấp gửi lên máy chủ: chỉ khoản bị bỏ hoặc có mức mới khác mức hiện tại. `current`: phụ cấp đang áp.
 */
export function allowanceChangesOf(
  form: Pick<DecisionFormState, 'allowanceEdits'>,
  current: readonly HrmDecisionCurrentAllowance[] = [],
): HrmDecisionAllowanceInput[] {
  const out: HrmDecisionAllowanceInput[] = [];
  for (const [payItemId, edit] of Object.entries(form.allowanceEdits)) {
    const now = current.find((a) => a.payItemId === payItemId);
    if (edit.remove) {
      if (now) out.push({ payItemId, amount: null });
      continue;
    }
    if (!edit.amount.trim()) continue;
    const amount = Number(edit.amount);
    if (now && now.amount === amount) continue;
    out.push({ payItemId, amount });
  }
  return out;
}

/** Ngày áp dụng lương đang hiệu lực trên form: ngày riêng nếu có, không thì hiệu lực từ. */
export function formSalaryStartDate(form: Pick<DecisionFormState, 'salaryEffectiveDate' | 'effectiveDate'>): string {
  return form.salaryEffectiveDate || form.effectiveDate;
}

export interface DecisionValidationContext {
  hasAccount?: boolean;
  /** Phụ cấp đang áp của nhân viên (để biết form có đổi phụ cấp không). */
  allowances?: readonly HrmDecisionCurrentAllowance[];
}

/** Trả về danh sách lỗi (rỗng nếu hợp lệ). */
export function validateDecisionForm(
  form: DecisionFormState,
  ctx: DecisionValidationContext = {},
): string[] {
  const errors: string[] = [];
  const members = isMemberType(form.decisionType);
  if (members) {
    if (!form.members.length) errors.push(form.decisionType === 'REWARD' ? 'Chọn người được khen thưởng.' : 'Chọn người bị kỷ luật.');
    if (!form.decisionForm) errors.push('Chọn hình thức.');
    if (formHasMoney(form.decisionType, form.decisionForm)) {
      const amounts = form.members.map((m) => memberAmount(form, m));
      if (amounts.some((a) => a !== null && (!Number.isFinite(a) || a < 0))) errors.push('Số tiền không hợp lệ.');
      if (form.payrollMode === 'PAYROLL' && amounts.some((a) => !a || a <= 0))
        errors.push('Nhập số tiền cho từng người (hoặc mức chung).');
      if (form.payrollMode === 'PAYROLL' && form.mode !== 'APPLY')
        errors.push('Tiền vào kỳ lương phải lập để duyệt và áp dụng.');
    }
  } else if (!form.employeeId) errors.push('Chọn nhân viên.');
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
  if (isSalaryOnly(form.decisionType) && form.mode !== 'APPLY')
    errors.push('Điều chỉnh lương phải lập để duyệt và áp dụng.');
  if (form.decisionType === 'TERMINATION' && form.mode !== 'APPLY')
    errors.push('Chấm dứt HĐLĐ phải lập để duyệt và áp dụng.');
  const allowanceChanges = carriesAllowances(form.decisionType) ? allowanceChangesOf(form, ctx.allowances) : [];
  if (Object.values(form.allowanceEdits).some((e) => !e.remove && e.amount.trim() && !(Number(e.amount) >= 0)))
    errors.push('Mức phụ cấp mới không hợp lệ.');
  if (isSalaryOnly(form.decisionType) && !form.salaryChanged && !allowanceChanges.length)
    errors.push('Nhập mức lương hoặc phụ cấp mới.');
  if (form.contractAmendment && createsAmendment(form.decisionType)) {
    if (form.mode !== 'APPLY') errors.push('Tạo phụ lục hợp đồng cần lập để duyệt và áp dụng.');
    if (changesContractType(form.decisionType) && form.amendmentContractType) {
      if (form.amendmentContractType !== 'INDEFINITE' && !form.amendmentEffectiveTo)
        errors.push('Nhập ngày hết hạn của hợp đồng mới.');
      if (form.amendmentEffectiveTo && form.effectiveDate && form.amendmentEffectiveTo < form.effectiveDate)
        errors.push('Ngày hết hạn hợp đồng mới không được trước ngày hiệu lực.');
    }
  }
  if (form.salaryChanged) {
    const base = Number(form.toBaseSalary);
    if (!form.toBaseSalary || !Number.isFinite(base) || base <= 0)
      errors.push('Nhập lương cơ bản hợp lệ.');
    const salaryStart = formSalaryStartDate(form);
    if (form.effectiveDate && salaryStart < form.effectiveDate)
      errors.push('Ngày áp dụng lương không được trước hiệu lực từ.');
  }
  return errors;
}

/**
 * `withSalary = false`: người lập không xem được lương, không gửi phần lương, phụ cấp, tiền thưởng / phạt để máy chủ giữ
 * nguyên. `allowances`: phụ cấp đang áp (chỉ gửi khoản thật sự đổi).
 */
export function buildDecisionPayload(
  form: DecisionFormState,
  withSalary = true,
  allowances: readonly HrmDecisionCurrentAllowance[] = [],
): CreateHrmPersonnelDecisionPayload {
  const salaryStart = formSalaryStartDate(form);
  const members = isMemberType(form.decisionType);
  const money = members && formHasMoney(form.decisionType, form.decisionForm);
  return {
    decisionType: form.decisionType,
    employeeId: members ? (form.members[0]?.employeeId ?? '') : form.employeeId,
    ...(members && {
      members: form.members.map((m) => ({ employeeId: m.employeeId, amount: money ? memberAmount(form, m) : null })),
    }),
    ...((members || form.decisionType === 'TERMINATION') && { decisionForm: form.decisionForm || null }),
    ...(members && withSalary && { payrollMode: money ? form.payrollMode : null }),
    ...(withSalary &&
      carriesAllowances(form.decisionType) && { allowanceChanges: allowanceChangesOf(form, allowances) }),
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
    ...(createsAmendment(form.decisionType) && {
      contractAmendment: form.contractAmendment || null,
      amendmentContractType:
        form.contractAmendment && changesContractType(form.decisionType) ? form.amendmentContractType || null : null,
      amendmentEffectiveTo:
        form.contractAmendment && changesContractType(form.decisionType) && form.amendmentContractType && form.amendmentContractType !== 'INDEFINITE'
          ? form.amendmentEffectiveTo || null
          : null,
    }),
    ...(withSalary && !members && form.decisionType !== 'TERMINATION' && {
      salaryChanged: form.salaryChanged,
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
  d: Pick<HrmPersonnelDecision, 'decisionType' | 'toPositionName' | 'toUnitName' | 'fromPositionName'> &
    Partial<Pick<HrmPersonnelDecision, 'decisionForm' | 'totalAmount' | 'payrollMode'>>,
): string {
  if (d.decisionType === 'DISMISS') return `Miễn nhiệm: ${d.fromPositionName ?? '----'}`;
  if (d.decisionType === 'SALARY_ADJUST') return 'Điều chỉnh lương';
  if (d.decisionType === 'TERMINATION')
    return `Chấm dứt HĐLĐ${d.decisionForm ? `: ${decisionFormLabel('TERMINATION', d.decisionForm)}` : ''}`;
  if (isMemberType(d.decisionType)) {
    const parts = [decisionFormLabel(d.decisionType, d.decisionForm) ?? DECISION_TYPE_LABELS[d.decisionType]];
    if (d.totalAmount != null) parts.push(formatMoney(d.totalAmount));
    if (d.payrollMode) parts.push(payrollModeLabel(d.decisionType, d.payrollMode) ?? '');
    return parts.join(' · ');
  }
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
  type?: HrmPersonnelDecisionType,
): DecisionRowActions {
  const draft = status === 'DRAFT';
  const editable = draft || status === 'RECORDED';
  // Khen thưởng / kỷ luật đã áp dụng hủy được (gỡ tiền khỏi kỳ lương chưa chốt); cần quyền duyệt.
  const appliedMember = status === 'APPLIED' && type !== undefined && isMemberType(type);
  return {
    edit: editable && perms.manage,
    cancel: (editable && perms.manage) || (appliedMember && perms.approve),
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

/** Tên người trong danh sách: một người thì tên, nhiều người thì "A và N người khác". */
export function decisionPeopleText(
  d: Pick<HrmPersonnelDecision, 'employeeName' | 'employeeId'> & Partial<Pick<HrmPersonnelDecision, 'members'>>,
): string {
  const members = d.members ?? [];
  const first = members[0]?.employeeName ?? d.employeeName ?? '----';
  return members.length > 1 ? `${first} và ${members.length - 1} người khác` : first;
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
export function decisionUnitOf(
  d: Pick<HrmPersonnelDecision, 'toUnitName' | 'fromUnitName'> & Partial<Pick<HrmPersonnelDecision, 'members'>>,
): string {
  return (
    (d.toUnitName ?? '').trim() || (d.fromUnitName ?? '').trim() || (d.members?.[0]?.unitName ?? '').trim() || NO_UNIT_LABEL
  );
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
