'use client';
import { useEffect, useMemo, useState } from 'react';
import { Info, Loader2, Undo2, X } from 'lucide-react';
import type {
  HrmJobDescriptionItem,
  HrmPersonnelDecision,
  HrmPersonnelDecisionMode,
  HrmPersonnelDecisionType,
} from '@enterprise-platform/contracts-hrm';
import {
  SearchableSelect,
  VnNumberInput,
  type SearchableSelectOption,
} from '@enterprise-platform/shared-ui';
import { hrmEmployeeOptions, hrmFetch } from '../hrm-api';
import { todayVn } from '../hrm-timesheet-format';
import {
  createPersonnelDecision,
  updatePersonnelDecision,
  useAppointmentContext,
  useOpenConcurrent,
} from '../hrm-personnel-decisions-api';
import { useHrmPermissions } from '../hrm-permissions';
import {
  DECISION_TYPES,
  DECISION_TYPE_LABELS,
  buildDecisionPayload,
  carriesAllowances,
  changesContractType,
  createsAmendment,
  decisionFormOptions,
  decisionToForm,
  emptyDecisionForm,
  formHasMoney,
  formSalaryStartDate,
  formatMoney,
  isMemberType,
  isPositionChanging,
  isSalaryOnly,
  membersTotal,
  payrollModeLabel,
  requiresApply,
  showsTargetPosition,
  validateDecisionForm,
  type DecisionFormState,
} from '../personnel-decision-rules';
import { MultiPicker } from './reports/multi-picker';
import { Button } from './button';
import { SalaryRaiseFields, useSalaryRaise } from './salary-raise-fields';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from './dialog';
import { DatePickerInput } from './date-picker-input';
import { toast } from './toast';
import { useCloseGuard } from './use-close-guard';

/** Giá trị đại diện cho "Giữ loại hiện tại" (ô chọn không nhận chuỗi rỗng làm lựa chọn). */
const KEEP_AMENDMENT_TYPE = '__KEEP__';

const typeOptions: SearchableSelectOption[] = DECISION_TYPES.map((t) => ({
  value: t,
  label: DECISION_TYPE_LABELS[t],
}));

const labelCls = 'block text-xs font-semibold text-slate-700 space-y-1';
const inputCls =
  'w-full h-9 rounded-lg border border-slate-200 bg-white px-3 text-xs outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100';

function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={labelCls}>
      <span>{label}</span>
      {children}
      {hint && <span className="block text-[11px] font-normal text-slate-500">{hint}</span>}
    </div>
  );
}

/** Nhóm lựa chọn dạng nút (radio) có mô tả ngắn: dùng cho Lương và Cách lưu. */
function ChoiceGroup<T extends string>({
  label,
  value,
  options,
  disabled,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly { value: T; title: string; description: string; disabled?: boolean }[];
  disabled?: boolean;
  onChange: (value: T) => void;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="grid grid-cols-1 gap-2 sm:grid-cols-2">
      {options.map((option) => {
        const active = value === option.value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={active}
            disabled={disabled || option.disabled}
            onClick={() => onChange(option.value)}
            className={`rounded-lg border px-3 py-2 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
              active ? 'border-blue-600 bg-blue-50' : 'border-slate-200 bg-white hover:bg-slate-50'
            }`}
          >
            <span className={`block text-xs font-bold ${active ? 'text-blue-800' : 'text-slate-800'}`}>
              {option.title}
            </span>
            <span className="mt-0.5 block text-[11px] font-normal text-slate-500">{option.description}</span>
          </button>
        );
      })}
    </div>
  );
}

/** Chọn một trong vài giá trị ngắn bằng nút bấm (hình thức khen thưởng / kỷ luật, cách thanh toán). */
function PillGroup({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: readonly { value: string; label: string }[];
  onChange: (value: string) => void;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-1.5">
      {options.map((option) => {
        const active = value === option.value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => onChange(option.value)}
            className={`h-[34px] rounded-md border px-3 font-semibold transition-colors ${
              active ? 'border-blue-600 bg-blue-50 text-blue-800' : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
            }`}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

function CompareRow({
  label,
  before,
  after,
  changed,
}: {
  label: string;
  before: string;
  after: string;
  changed: boolean;
}) {
  return (
    <tr className="border-b border-slate-100 last:border-0">
      <td className="py-1.5 pr-2 text-slate-500">{label}</td>
      <td className="py-1.5 pr-2 font-semibold text-slate-800">{before}</td>
      <td
        className={`py-1.5 font-semibold ${changed ? 'text-blue-700' : 'text-slate-800'}`}
      >
        {after}
      </td>
    </tr>
  );
}

const MODE_OPTIONS: readonly {
  value: HrmPersonnelDecisionMode;
  title: string;
  description: string;
}[] = [
  {
    value: 'RECORD',
    title: 'Chỉ ghi nhận vào lịch sử',
    description: 'Lưu vào quá trình công tác; không đổi chức danh, đơn vị hay lương hiện tại.',
  },
  {
    value: 'APPLY',
    title: 'Áp dụng khi đến ngày hiệu lực',
    description: 'Cần người có quyền duyệt. Đến ngày hiệu lực hệ thống mới cập nhật chức danh (và lương nếu đổi).',
  },
];

export interface PersonnelDecisionDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Nhân viên điền sẵn khi tạo mới. */
  initialEmployeeId?: string;
  /** Có giá trị: chỉnh sửa quyết định đã lập. */
  decision?: HrmPersonnelDecision | null;
  onSaved?: (decision: HrmPersonnelDecision) => void;
}

/**
 * Form quyết định nhân sự theo thứ tự HR làm: loại → nhân viên (hiện trạng tự điền) → chức danh mới → các mốc ngày →
 * lương (mặc định giữ nguyên) → cách lưu (mặc định chỉ ghi nhận). Quyết định không tạo hay sửa hợp đồng.
 */
export function PersonnelDecisionDialog({
  open,
  onOpenChange,
  initialEmployeeId,
  decision,
  onSaved,
}: PersonnelDecisionDialogProps) {
  const editing = Boolean(decision);
  // Không xem được lương thì không có phần lương trong form; máy chủ giữ nguyên phần lương đã lưu.
  const seesSalary = useHrmPermissions().can('hrm.salary.read');
  const [form, setForm] = useState<DecisionFormState>(emptyDecisionForm());
  const [employees, setEmployees] = useState<SearchableSelectOption[]>([]);
  const [positions, setPositions] = useState<HrmJobDescriptionItem[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [showErrors, setShowErrors] = useState(false);

  // Trạng thái ban đầu của lần mở này (ngày ban hành điền sẵn hôm nay khi tạo mới; tính lại mỗi lần mở).
  const initialForm = useMemo(
    () =>
      decision
        ? decisionToForm(decision)
        : emptyDecisionForm(initialEmployeeId, open ? todayVn() : ''),
    [decision, initialEmployeeId, open],
  );

  // Khởi tạo form mỗi lần mở.
  useEffect(() => {
    if (!open) return;
    setShowErrors(false);
    setForm(initialForm);
  }, [open, initialForm]);

  // Tải danh mục.
  useEffect(() => {
    if (!open) return;
    let active = true;
    void Promise.all([
      hrmEmployeeOptions(),
      hrmFetch<{ data: HrmJobDescriptionItem[] }>('/positions'),
    ])
      .then(([e, p]) => {
        if (!active) return;
        setEmployees(e);
        setPositions(p.data ?? []);
      })
      .catch((err) =>
        toast.error(
          err instanceof Error ? err.message : 'Không tải được danh mục',
        ),
      );
    return () => {
      active = false;
    };
  }, [open]);

  const context = useAppointmentContext(open ? form.employeeId : null);
  const openConcurrent = useOpenConcurrent(open ? form.employeeId : null, decision?.id);
  const concurrentOptions = useMemo<SearchableSelectOption[]>(
    () =>
      (openConcurrent.data ?? []).map((c) => ({
        value: c.decisionId,
        label: c.positionName ?? '----',
        badge: c.decisionNo,
        description: `Kiêm nhiệm từ ${c.effectiveDate.split('-').reverse().join('/')}${c.unitName ? ` · ${c.unitName}` : ''}`,
      })),
    [openConcurrent.data],
  );
  const ctx = context.data;

  const positionOptions = useMemo<SearchableSelectOption[]>(
    () =>
      positions
        .filter((p) => p.active)
        .map((p) => ({
          value: p.positionId,
          label: p.positionName,
          badge: p.positionCode,
          description: p.unit?.name,
        })),
    [positions],
  );
  const submitted = seesSalary ? form : { ...form, salaryChanged: false, allowanceEdits: {} };
  const applying = form.mode === 'APPLY';
  const currentAllowances = ctx?.allowances ?? [];
  const errors = validateDecisionForm(submitted, {
    // Chỉ quyết định áp dụng mới ghi sang sơ đồ tổ chức nên mới cần tài khoản liên kết.
    ...(applying && ctx && !isMemberType(form.decisionType) && form.decisionType !== 'TERMINATION'
      ? { hasAccount: ctx.hasAccount }
      : {}),
    allowances: currentAllowances,
  });
  const memberMode = isMemberType(form.decisionType);
  const termination = form.decisionType === 'TERMINATION';
  const money = memberMode && formHasMoney(form.decisionType, form.decisionForm);
  const memberOptions = useMemo(
    () =>
      employees.map((e) => ({
        value: e.value,
        label: e.label,
        hint: [e.badge, e.description].filter(Boolean).join(' · ') || undefined,
      })),
    [employees],
  );
  const employeeLabel = (id: string) => employees.find((e) => e.value === id)?.label ?? '----';

  function patch(p: Partial<DecisionFormState>) {
    setForm((f) => ({ ...f, ...p }));
  }

  const raise = useSalaryRaise(
    ctx?.salary?.baseSalary,
    form.toBaseSalary,
    (v) => patch({ toBaseSalary: v }),
    `${open}-${form.employeeId}-${decision?.id ?? ''}`,
  );

  function changeType(t: HrmPersonnelDecisionType) {
    const wasMembers = isMemberType(form.decisionType);
    // Mặc định hợp lý theo loại để người dùng ít phải chọn: khen thưởng tiền mặt cộng vào lương, kỷ luật khiển trách,
    // chấm dứt HĐLĐ do người lao động xin nghỉ.
    const defaultForm =
      t === 'REWARD' ? (seesSalary ? 'CASH' : 'CERTIFICATE') : t === 'DISCIPLINE' ? 'REPRIMAND' : t === 'TERMINATION' ? 'RESIGNATION' : '';
    const firstEmployee = wasMembers ? (form.members[0]?.employeeId ?? '') : form.employeeId;
    patch({
      decisionType: t,
      // Điều chỉnh lương luôn đổi lương và phải duyệt để áp dụng.
      ...(isSalaryOnly(t) ? { salaryChanged: true, mode: 'APPLY' as const } : isSalaryOnly(form.decisionType) ? { salaryChanged: false } : {}),
      toPositionNodeId: showsTargetPosition(t) ? form.toPositionNodeId : '',
      replacesDecisionId: t === 'CONCURRENT' || t === 'REVOKE' ? form.replacesDecisionId : '',
      // Bãi nhiệm chỉ ghi nhận lịch sử.
      ...(t === 'REVOKE' ? { mode: 'RECORD' as const } : {}),
      decisionForm: isMemberType(t) && isMemberType(form.decisionType) && t === form.decisionType ? form.decisionForm : defaultForm,
      ...(isMemberType(t)
        ? {
            members: wasMembers ? form.members : firstEmployee ? [{ employeeId: firstEmployee, amount: '' }] : [],
            salaryChanged: false,
            payrollMode: 'PAYROLL' as const,
            ...(formHasMoney(t, defaultForm) ? { mode: 'APPLY' as const } : {}),
          }
        : { employeeId: firstEmployee }),
      ...(t === 'TERMINATION' ? { mode: 'APPLY' as const, salaryChanged: false } : {}),
      ...(!carriesAllowances(t) ? { allowanceEdits: {} } : {}),
    });
  }

  function changeForm(value: string) {
    const withMoney = formHasMoney(form.decisionType, value);
    patch({ decisionForm: value, ...(withMoney && form.payrollMode === 'PAYROLL' ? { mode: 'APPLY' as const } : {}) });
  }

  function changeMembers(ids: string[]) {
    const amounts = new Map(form.members.map((m) => [m.employeeId, m.amount]));
    patch({ members: ids.map((employeeId) => ({ employeeId, amount: amounts.get(employeeId) ?? '' })) });
  }

  function editAllowance(payItemId: string, next: { amount?: string; remove?: boolean } | null) {
    setForm((f) => {
      const edits = { ...f.allowanceEdits };
      if (next === null) delete edits[payItemId];
      else edits[payItemId] = { amount: edits[payItemId]?.amount ?? '', remove: false, ...next };
      return { ...f, allowanceEdits: edits };
    });
  }

  function changeMode(mode: HrmPersonnelDecisionMode) {
    // Nối tiếp kiêm nhiệm chỉ có ở quyết định ghi nhận.
    patch({
      mode,
      replacesDecisionId: mode === 'APPLY' && form.decisionType === 'CONCURRENT' ? '' : form.replacesDecisionId,
      // Chỉ ghi nhận lịch sử thì không tạo phụ lục.
      ...(mode === 'RECORD' ? { contractAmendment: '' as const, amendmentContractType: '', amendmentEffectiveTo: '' } : {}),
    });
  }

  function changeSalary(changed: boolean) {
    patch({ salaryChanged: changed });
  }

  const targetPosition = positions.find(
    (p) => p.positionId === form.toPositionNodeId,
  );
  const afterPosition = form.decisionType === 'REVOKE'
    ? `Bãi nhiệm: ${concurrentOptions.find((o) => o.value === form.replacesDecisionId)?.label ?? '----'}`
    : showsTargetPosition(form.decisionType)
    ? (targetPosition?.positionName ?? '----')
    : form.decisionType === 'DISMISS'
      ? 'Miễn nhiệm'
      : (ctx?.positionName ?? '----');

  async function submit() {
    setShowErrors(true);
    if (errors.length) return;
    setSubmitting(true);
    try {
      const { mode, ...payload } = buildDecisionPayload(submitted, seesSalary, currentAllowances);
      const saved =
        editing && decision
          ? await updatePersonnelDecision(decision.id, {
              ...payload,
              version: decision.version,
            })
          : await createPersonnelDecision({ ...payload, mode });
      toast.success(
        editing
          ? 'Đã cập nhật quyết định'
          : mode === 'APPLY'
            ? 'Đã lập quyết định, chờ duyệt để áp dụng'
            : 'Đã ghi nhận quyết định vào lịch sử công tác',
      );
      onSaved?.(saved);
      onOpenChange(false);
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : 'Không lưu được quyết định',
      );
    } finally {
      setSubmitting(false);
    }
  }

  // Form được nạp lại mỗi lần mở: coi là đã đổi khi khác trạng thái ban đầu của lần mở này.
  const baseline = useMemo(() => JSON.stringify(initialForm), [initialForm]);
  const guard = useCloseGuard({
    dirty: open && JSON.stringify(form) !== baseline,
    busy: submitting,
    onClose: () => onOpenChange(false),
  });

  const salaryStart = formSalaryStartDate(form);
  const salaryOnly = isSalaryOnly(form.decisionType);

  return (
    <Dialog
      open={open}
      disablePointerDismissal
      onOpenChange={(next) => (next ? onOpenChange(true) : guard.requestClose())}
    >
      <DialogContent className="max-w-5xl max-h-[92vh] p-0">
        <DialogHeader className="shrink-0 border-b border-slate-200 p-5">
          <DialogTitle className="text-base font-bold">
            {editing
              ? `Sửa quyết định ${decision?.decisionNo ?? ''}`
              : 'Tạo quyết định nhân sự'}
          </DialogTitle>
        </DialogHeader>

        <div className="min-h-0 flex-1 overflow-y-auto p-5 space-y-5 text-xs">
          {/* 1. Loại và nhân viên */}
          <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
            <Field label="Loại quyết định">
              <SearchableSelect
                options={seesSalary ? typeOptions : typeOptions.filter((o) => o.value !== 'SALARY_ADJUST')}
                value={form.decisionType}
                disabled={editing}
                onChange={(v) => changeType(v as HrmPersonnelDecisionType)}
              />
            </Field>
            {memberMode ? (
              <div className="md:col-span-2">
                <MultiPicker
                  label={form.decisionType === 'REWARD' ? 'Người được khen thưởng' : 'Người bị kỷ luật'}
                  options={memberOptions}
                  selected={form.members.map((m) => m.employeeId)}
                  onChange={changeMembers}
                  emptyLabel="Chọn một hoặc nhiều người"
                  searchable
                  width="w-full"
                />
              </div>
            ) : (
              <Field label="Nhân viên">
                <SearchableSelect
                  options={employees}
                  value={form.employeeId}
                  disabled={editing}
                  placeholder="Chọn nhân viên"
                  onChange={(v) => patch({ employeeId: v })}
                />
              </Field>
            )}
            {isPositionChanging(form.decisionType) && form.decisionType !== 'RECEPTION' && (
              <Field label="Hình thức">
                <div role="radiogroup" aria-label="Hình thức bổ nhiệm" className="grid grid-cols-2 gap-1.5">
                  {(
                    [
                      ['REPLACE', 'Thay thế'],
                      ['CONCURRENT', 'Kiêm nhiệm'],
                    ] as const
                  ).map(([value, title]) => {
                    const active = (form.decisionType === 'CONCURRENT') === (value === 'CONCURRENT');
                    return (
                      <button
                        key={value}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        disabled={editing}
                        onClick={() => changeType(value === 'CONCURRENT' ? 'CONCURRENT' : 'APPOINT')}
                        className={`h-[38px] rounded-md border px-2 font-semibold transition-colors disabled:opacity-60 ${
                          active
                            ? 'border-blue-600 bg-blue-50 text-blue-800'
                            : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                        }`}
                      >
                        {title}
                      </button>
                    );
                  })}
                </div>
              </Field>
            )}
            {form.employeeId && !memberMode && (
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5 md:col-span-1" aria-label="Hiện tại">
                <p className="text-[11px] font-bold uppercase text-slate-500">Hiện tại</p>
                {context.loading ? (
                  <p className="mt-1 flex items-center gap-1.5 text-slate-500">
                    <Loader2 className="size-3.5 animate-spin" /> Đang tải...
                  </p>
                ) : (
                  <>
                    <p className="mt-1 font-semibold text-slate-800">{ctx?.positionName ?? 'Chưa có chức danh'}</p>
                    <p className="text-slate-600">{ctx?.unitName ?? '----'}</p>
                    {seesSalary && <p className="text-slate-600">Lương: {formatMoney(ctx?.salary?.baseSalary)}</p>}
                  </>
                )}
              </div>
            )}
          </div>

          {context.error && (
            <div
              role="alert"
              className="rounded-lg border border-red-200 bg-red-50 p-3 font-semibold text-red-700"
            >
              {context.error}
            </div>
          )}

          {/* Khen thưởng / kỷ luật: hình thức, tiền (mức chung, sửa riêng từng người), cách thanh toán */}
          {memberMode && (
            <section className="space-y-3 rounded-lg border border-slate-200 p-3" aria-label="Hình thức và số tiền">
              <Field label="Hình thức">
                <PillGroup
                  label="Hình thức"
                  value={form.decisionForm}
                  options={decisionFormOptions(form.decisionType).filter((o) => seesSalary || !formHasMoney(form.decisionType, o.value))}
                  onChange={changeForm}
                />
              </Field>
              {money && (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Field
                    label={form.decisionType === 'REWARD' ? 'Mức thưởng chung (đ)' : 'Mức phạt chung (đ)'}
                    hint="Áp cho mọi người; sửa riêng từng người ở bảng dưới nếu khác."
                  >
                    <VnNumberInput
                      aria-label="Mức chung"
                      className={inputCls}
                      maxDecimals={0}
                      value={form.commonAmount}
                      placeholder="Ví dụ 1.000.000"
                      onChange={(v: string) => patch({ commonAmount: v })}
                    />
                  </Field>
                  <Field label="Thanh toán">
                    <PillGroup
                      label="Thanh toán"
                      value={form.payrollMode}
                      options={(['PAYROLL', 'PAID'] as const).map((m) => ({
                        value: m,
                        label: payrollModeLabel(form.decisionType, m) ?? m,
                      }))}
                      onChange={(v) =>
                        patch({ payrollMode: v as 'PAYROLL' | 'PAID', ...(v === 'PAYROLL' ? { mode: 'APPLY' as const } : {}) })
                      }
                    />
                  </Field>
                </div>
              )}
              {form.members.length > 0 && (
                <div className="overflow-x-auto rounded-lg border border-slate-200">
                  <table className="w-full text-left" aria-label="Danh sách người">
                    <thead className="bg-slate-50 text-[11px] uppercase text-slate-500">
                      <tr>
                        <th className="px-3 py-1.5">Nhân viên</th>
                        {money && <th className="w-48 px-3 py-1.5">Số tiền riêng (đ)</th>}
                        <th className="w-10" />
                      </tr>
                    </thead>
                    <tbody>
                      {form.members.map((m, index) => (
                        <tr key={m.employeeId} className="border-t border-slate-100">
                          <td className="px-3 py-1.5 font-semibold text-slate-800">{employeeLabel(m.employeeId)}</td>
                          {money && (
                            <td className="px-3 py-1">
                              <VnNumberInput
                                aria-label={`Số tiền của ${employeeLabel(m.employeeId)}`}
                                className={`${inputCls} h-8`}
                                maxDecimals={0}
                                value={m.amount}
                                placeholder={form.commonAmount ? `Theo mức chung` : 'Nhập số tiền'}
                                onChange={(v: string) =>
                                  patch({ members: form.members.map((x, i) => (i === index ? { ...x, amount: v } : x)) })
                                }
                              />
                            </td>
                          )}
                          <td className="px-1 text-right">
                            <button
                              type="button"
                              aria-label={`Bỏ ${employeeLabel(m.employeeId)}`}
                              className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-red-600"
                              onClick={() => patch({ members: form.members.filter((_, i) => i !== index) })}
                            >
                              <X className="size-4" />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                    {money && (
                      <tfoot>
                        <tr className="border-t border-slate-200 bg-slate-50 font-bold">
                          <td className="px-3 py-1.5">Tổng ({form.members.length} người)</td>
                          <td className="px-3 py-1.5">{formatMoney(membersTotal(form))}</td>
                          <td />
                        </tr>
                      </tfoot>
                    )}
                  </table>
                </div>
              )}
            </section>
          )}

          {termination && (
            <Field label="Kiểu chấm dứt">
              <PillGroup
                label="Kiểu chấm dứt"
                value={form.decisionForm}
                options={decisionFormOptions('TERMINATION')}
                onChange={(v) => patch({ decisionForm: v })}
              />
            </Field>
          )}

          {/* 2. Chức danh, đơn vị mới */}
          {showsTargetPosition(form.decisionType) && (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              {form.decisionType === 'REVOKE' && (
                <Field label="Kiêm nhiệm bị bãi nhiệm">
                  <SearchableSelect
                    options={concurrentOptions}
                    value={form.replacesDecisionId}
                    placeholder={openConcurrent.loading ? 'Đang tải...' : 'Chọn kiêm nhiệm đang giữ'}
                    clearable
                    onChange={(v) => patch({ replacesDecisionId: v })}
                  />
                </Field>
              )}
              {showsTargetPosition(form.decisionType) && form.decisionType !== 'REVOKE' && (
                <Field
                  label="Chức danh mới"
                  hint={targetPosition?.unit?.name ? `Đơn vị: ${targetPosition.unit.name}` : undefined}
                >
                  <SearchableSelect
                    options={positionOptions}
                    value={form.toPositionNodeId}
                    placeholder="Chọn chức danh"
                    clearable
                    onChange={(v) => patch({ toPositionNodeId: v })}
                  />
                </Field>
              )}
              {form.decisionType === 'CONCURRENT' && !applying && (
                <Field label="Nối tiếp kiêm nhiệm">
                  <SearchableSelect
                    options={concurrentOptions}
                    value={form.replacesDecisionId}
                    placeholder="Kiêm nhiệm mới (không nối tiếp)"
                    clearable
                    onChange={(v) => patch({ replacesDecisionId: v })}
                  />
                </Field>
              )}
            </div>
          )}

          {/* 3. Các mốc ngày */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <Field label="Ngày ban hành">
              <DatePickerInput
                height={38}
                value={form.issueDate}
                onChange={(v) => patch({ issueDate: v })}
              />
            </Field>
            <Field label={termination ? 'Nghỉ việc từ ngày' : 'Hiệu lực từ'}>
              <DatePickerInput
                height={38}
                value={form.effectiveDate}
                onChange={(v) => patch({ effectiveDate: v })}
              />
            </Field>
            {!memberMode && !termination && (
              <Field label="Hiệu lực đến (tuỳ chọn)" hint="Hết hạn không tự trả lại chức danh cũ.">
                <DatePickerInput
                  height={38}
                  value={form.effectiveTo}
                  onChange={(v) => patch({ effectiveTo: v })}
                />
              </Field>
            )}
          </div>

          {/* 4. Lương: chỉ người xem được lương */}
          {seesSalary && !memberMode && !termination && (
            <section className="space-y-3 rounded-lg border border-slate-200 p-3" aria-label="Lương">
              <h4 className="text-[12px] font-bold uppercase text-slate-700">Lương</h4>
              {(
              <ChoiceGroup
                label="Lương"
                value={form.salaryChanged ? 'CHANGE' : 'KEEP'}
                onChange={(v) => changeSalary(v === 'CHANGE')}
                options={[
                  {
                    value: 'KEEP',
                    title: 'Giữ nguyên lương',
                    description: `Không tạo mức lương mới${ctx?.salary ? ` (đang ${formatMoney(ctx.salary.baseSalary)})` : ''}.`,
                  },
                  {
                    value: 'CHANGE',
                    title: 'Thay đổi lương',
                    description: 'Nhập mức lương mới và ngày bắt đầu áp dụng.',
                  },
                ]}
              />
              )}
              {form.salaryChanged && (
                <div className="space-y-3">
                  <SalaryRaiseFields
                    raise={raise}
                    gridClassName="sm:grid-cols-3"
                    labelClassName={labelCls}
                    inputClassName={inputCls}
                  />
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <Field label="Lương cơ bản mới (đ)">
                      <VnNumberInput
                        aria-label="Lương cơ bản mới"
                        className={inputCls}
                        maxDecimals={0}
                        value={form.toBaseSalary}
                        placeholder={ctx?.salary ? `Đang ${formatMoney(ctx.salary.baseSalary)}` : 'Ví dụ 15.000.000'}
                        onChange={(v) => raise.edit('base', v)}
                      />
                    </Field>
                    <Field label="Ngày áp dụng lương">
                      <DatePickerInput
                        height={38}
                        value={salaryStart}
                        onChange={(v) => patch({ salaryEffectiveDate: v === form.effectiveDate ? '' : v })}
                      />
                    </Field>
                  </div>
                </div>
              )}
              {carriesAllowances(form.decisionType) && form.employeeId && (
                <AllowanceEditor
                  current={currentAllowances}
                  items={ctx?.allowanceItems ?? []}
                  edits={form.allowanceEdits}
                  onEdit={editAllowance}
                  startDate={salaryStart}
                />
              )}
            </section>
          )}

          <Field label="Lý do / căn cứ">
            <textarea
              className={`${inputCls} h-20 py-2`}
              value={form.reason}
              onChange={(e) => patch({ reason: e.target.value })}
              placeholder="Nhập lý do hoặc căn cứ ban hành quyết định"
            />
          </Field>

          {/* 5. Cách lưu */}
          <section className="space-y-2" aria-label="Cách lưu">
            <h4 className="text-[12px] font-bold uppercase text-slate-700">Cách lưu</h4>
            <ChoiceGroup
              label="Cách lưu"
              value={form.mode}
              disabled={editing}
              onChange={changeMode}
              options={MODE_OPTIONS.map((option) => ({
                ...option,
                disabled:
                  (option.value === 'APPLY' && form.decisionType === 'REVOKE') ||
                  (option.value === 'RECORD' && (requiresApply(form.decisionType) || (money && form.payrollMode === 'PAYROLL'))),
              }))}
            />
            <div className="flex items-start gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-slate-600">
              <Info className="mt-0.5 size-4 shrink-0" />
              <span>
                {termination
                  ? 'Quyết định chờ duyệt. Đến ngày nghỉ việc, hệ thống kết thúc chức danh trên sơ đồ tổ chức, kết thúc hợp đồng đang hiệu lực và chuyển nhân viên sang nghỉ việc.'
                  : memberMode && applying && money && form.payrollMode === 'PAYROLL'
                    ? `Quyết định chờ duyệt. Khi áp dụng, tiền ${form.decisionType === 'REWARD' ? 'thưởng được cộng vào' : 'phạt được trừ vào'} kỳ lương chứa ngày hiệu lực.`
                    : memberMode
                      ? applying
                        ? 'Quyết định chờ duyệt rồi mới có hiệu lực.'
                        : 'Chỉ ghi vào hồ sơ; không đụng tới lương.'
                      : applying
                        ? form.contractAmendment && createsAmendment(form.decisionType)
                          ? 'Quyết định chờ duyệt. Đến ngày hiệu lực, hệ thống đổi chức danh / lương và tự lập phụ lục cho hợp đồng đang hiệu lực.'
                          : 'Quyết định chờ duyệt. Chức danh hiện tại giữ nguyên đến ngày hiệu lực; hợp đồng lao động không bị thay đổi.'
                        : 'Chỉ ghi vào lịch sử công tác; không đổi chức danh, đơn vị hay lương hiện tại.'}
              </span>
            </div>
          </section>

          {/* 6. Phụ lục hợp đồng (chuẩn 1Office): chỉ khi lập để duyệt và áp dụng */}
          {createsAmendment(form.decisionType) && applying && (
            <section className="space-y-2 rounded-lg border border-slate-200 p-3" aria-label="Phụ lục hợp đồng">
              <label className="flex items-center gap-2 text-xs font-semibold text-slate-700">
                <input
                  type="checkbox"
                  checked={Boolean(form.contractAmendment)}
                  onChange={(e) =>
                    patch({
                      contractAmendment: e.target.checked ? 'SIGNED' : '',
                      ...(e.target.checked ? {} : { amendmentContractType: '', amendmentEffectiveTo: '' }),
                    })
                  }
                />
                Tạo phụ lục hợp đồng khi áp dụng
              </label>
              {form.contractAmendment && (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <label className={labelCls}>
                    <span>Phụ lục</span>
                    <SearchableSelect
                      searchInDropdown
                      hideDropdownSearch
                      height={36}
                      options={[
                        { value: 'SIGNED', label: 'Ký luôn' },
                        { value: 'DRAFT', label: 'Lưu nháp để ký sau' },
                      ]}
                      value={form.contractAmendment}
                      onChange={(value) => patch({ contractAmendment: value as 'DRAFT' | 'SIGNED' })}
                    />
                  </label>
                  {changesContractType(form.decisionType) && (
                    <label className={labelCls}>
                      <span>Đổi loại hợp đồng</span>
                      <SearchableSelect
                        searchInDropdown
                        hideDropdownSearch
                        height={36}
                        options={[
                          { value: KEEP_AMENDMENT_TYPE, label: 'Giữ loại hiện tại' },
                          { value: 'PROBATION', label: 'Thử việc' },
                          { value: 'DEFINITE', label: 'Xác định thời hạn' },
                          { value: 'INDEFINITE', label: 'Không xác định thời hạn' },
                        ]}
                        value={form.amendmentContractType || KEEP_AMENDMENT_TYPE}
                        onChange={(value) => {
                          const next = value === KEEP_AMENDMENT_TYPE ? '' : value;
                          patch({
                            amendmentContractType: next,
                            ...(next === 'INDEFINITE' || !next ? { amendmentEffectiveTo: '' } : {}),
                          });
                        }}
                      />
                    </label>
                  )}
                  {changesContractType(form.decisionType) && form.amendmentContractType && form.amendmentContractType !== 'INDEFINITE' && (
                    <label className={labelCls}>
                      <span>Hết hạn hợp đồng mới</span>
                      <DatePickerInput
                        height={38}
                        value={form.amendmentEffectiveTo}
                        onChange={(v) => patch({ amendmentEffectiveTo: v })}
                      />
                    </label>
                  )}
                </div>
              )}
              {form.contractAmendment && (
                <p className="text-[11px] text-slate-500">
                  Phụ lục ghi lương, phụ cấp, chức danh mới của quyết định (lương do quyết định áp, không ghi hai lần). Nhân viên phải
                  có hợp đồng đang hiệu lực.
                </p>
              )}
            </section>
          )}

          {!memberMode && (
          <section className="rounded-lg border border-slate-200 p-3">
            <h4 className="mb-2 text-[12px] font-bold uppercase text-slate-700">
              Trước / Sau
            </h4>
            <table className="w-full text-left">
              <thead>
                <tr className="text-[12px] uppercase text-slate-400">
                  <th className="w-24 pb-1" />
                  <th className="pb-1">Trước</th>
                  <th className="pb-1">Sau</th>
                </tr>
              </thead>
              <tbody>
                {termination && (
                  <>
                    <CompareRow label="Chức danh" before={ctx?.positionName ?? '----'} after="Kết thúc" changed />
                    <CompareRow label="Hợp đồng" before="Đang hiệu lực" after="Chấm dứt" changed />
                    <CompareRow label="Trạng thái" before="Đang làm việc" after="Nghỉ việc" changed />
                  </>
                )}
                {!salaryOnly && !termination && (
                  <>
                    <CompareRow
                      label="Chức danh"
                      before={ctx?.positionName ?? '----'}
                      after={afterPosition}
                      changed={afterPosition !== (ctx?.positionName ?? '----')}
                    />
                    <CompareRow
                      label="Đơn vị"
                      before={ctx?.unitName ?? '----'}
                      after={
                        showsTargetPosition(form.decisionType)
                          ? (targetPosition?.unit?.name ?? '----')
                          : (ctx?.unitName ?? '----')
                      }
                      changed={showsTargetPosition(form.decisionType)}
                    />
                  </>
                )}
                {seesSalary && !termination && (
                  <CompareRow
                    label="Lương cơ bản"
                    before={formatMoney(ctx?.salary?.baseSalary)}
                    after={
                      form.salaryChanged
                        ? formatMoney(Number(form.toBaseSalary) || null)
                        : formatMoney(ctx?.salary?.baseSalary)
                    }
                    changed={form.salaryChanged}
                  />
                )}
              </tbody>
            </table>
          </section>
          )}

          {showErrors && errors.length > 0 && (
            <ul
              role="alert"
              className="list-disc space-y-0.5 rounded-lg border border-red-200 bg-red-50 p-3 pl-7 font-semibold text-red-700"
            >
              {errors.map((e) => (
                <li key={e}>{e}</li>
              ))}
            </ul>
          )}
        </div>

        <div className="flex shrink-0 items-center justify-end gap-2 border-t border-slate-200 bg-slate-50 p-4">
          <Button
            variant="outline"
            size="sm"
            onClick={guard.requestClose}
          >
            Đóng
          </Button>
          <Button
            size="sm"
            className="bg-blue-600 text-white hover:bg-blue-700"
            disabled={submitting}
            onClick={() => void submit()}
          >
            {submitting
              ? 'Đang lưu...'
              : editing
                ? 'Lưu thay đổi'
                : applying
                  ? 'Lập quyết định'
                  : 'Ghi nhận quyết định'}
          </Button>
        </div>
      </DialogContent>
      {guard.confirm}
    </Dialog>
  );
}

/**
 * Phụ cấp kèm quyết định: hiện các khoản đang có với mức hiện tại; chỉ nhập mức mới ở dòng cần đổi (trống = giữ nguyên), bấm
 * bỏ để thôi khoản đó; "Thêm khoản" cho khoản chưa có. Áp dụng từ ngày áp dụng lương.
 */
function AllowanceEditor({
  current,
  items,
  edits,
  onEdit,
  startDate,
}: {
  current: readonly { payItemId: string; name: string; amount: number | null }[];
  items: readonly { id: string; name: string }[];
  edits: DecisionFormState['allowanceEdits'];
  onEdit: (payItemId: string, next: { amount?: string; remove?: boolean } | null) => void;
  startDate: string;
}) {
  const added = Object.keys(edits).filter((id) => !current.some((a) => a.payItemId === id));
  const rows = [
    ...current.map((a) => ({ id: a.payItemId, name: a.name, amount: a.amount })),
    ...added.map((id) => ({ id, name: items.find((i) => i.id === id)?.name ?? '----', amount: null as number | null })),
  ];
  const addOptions: SearchableSelectOption[] = items
    .filter((i) => !rows.some((r) => r.id === i.id))
    .map((i) => ({ value: i.id, label: i.name }));
  return (
    <div className="space-y-2" aria-label="Phụ cấp">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-slate-700">
          Phụ cấp{startDate ? ` (áp dụng từ ${startDate.split('-').reverse().join('/')})` : ''}
        </span>
        {addOptions.length > 0 && (
          <div className="w-56">
            <SearchableSelect
              height={32}
              options={addOptions}
              value=""
              placeholder="Thêm khoản phụ cấp"
              onChange={(v: string) => v && onEdit(v, { amount: '' })}
            />
          </div>
        )}
      </div>
      {rows.length === 0 ? (
        <p className="text-[11px] text-slate-500">Nhân viên chưa có phụ cấp. Chọn &quot;Thêm khoản phụ cấp&quot; nếu quyết định có phụ cấp.</p>
      ) : (
        <table className="w-full text-left">
          <thead className="text-[11px] uppercase text-slate-500">
            <tr>
              <th className="py-1 pr-2">Khoản</th>
              <th className="w-32 py-1 pr-2">Hiện tại</th>
              <th className="w-44 py-1 pr-2">Mức mới (đ)</th>
              <th className="w-10" />
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const edit = edits[row.id];
              const isNew = !current.some((a) => a.payItemId === row.id);
              return (
                <tr key={row.id} className={`border-t border-slate-100 ${edit?.remove ? 'text-slate-400 line-through' : ''}`}>
                  <td className="py-1 pr-2 font-semibold">{row.name}</td>
                  <td className="py-1 pr-2">{isNew ? 'Chưa có' : formatMoney(row.amount)}</td>
                  <td className="py-1 pr-2">
                    {edit?.remove ? (
                      <span className="font-semibold text-red-600 no-underline">Bỏ khoản này</span>
                    ) : (
                      <VnNumberInput
                        aria-label={`Mức mới của ${row.name}`}
                        className={`${inputCls} h-8`}
                        maxDecimals={0}
                        value={edit?.amount ?? ''}
                        placeholder={isNew ? 'Nhập số tiền' : 'Giữ nguyên'}
                        onChange={(v: string) => onEdit(row.id, { amount: v })}
                      />
                    )}
                  </td>
                  <td className="py-1 text-right">
                    {edit?.remove || (isNew && edit) ? (
                      <button
                        type="button"
                        aria-label={`Hoàn tác ${row.name}`}
                        className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                        onClick={() => onEdit(row.id, null)}
                      >
                        {isNew ? <X className="size-4" /> : <Undo2 className="size-4" />}
                      </button>
                    ) : (
                      <button
                        type="button"
                        aria-label={`Bỏ ${row.name}`}
                        className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-red-600"
                        onClick={() => onEdit(row.id, { remove: true })}
                      >
                        <X className="size-4" />
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}
