'use client';
import { useCallback, useEffect, useState } from 'react';
import { ChevronDown, Loader2 } from 'lucide-react';
import Link from 'next/link';
import type { HrmSalaryGrade, HrmSalaryGradeStep } from '@enterprise-platform/contracts-hrm';
import { SearchableSelect, VnNumberInput } from '@enterprise-platform/shared-ui';
import { hrmFetch } from '../hrm-api';
import { salaryApi } from '../hrm-salary-api';
import { SALARY_TYPE_LABELS, buildSalaryProfilePayload, formatMoneyVnd } from '../hrm-salary-format';
import { useHrmPermissions } from '../hrm-permissions';
import { Button } from './button';
import { DatePickerInput } from './date-picker-input';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './dialog';
import { Input } from './input';
import { InfoNote } from './settings-kit';
import { toast } from './toast';
import { useCloseGuard } from './use-close-guard';

const SALARY_TYPE_OPTIONS = [
  { value: 'GROSS', label: SALARY_TYPE_LABELS.GROSS },
  { value: 'NET', label: SALARY_TYPE_LABELS.NET },
];

export interface SalaryChangeDefaults {
  readonly baseSalary?: number | null;
  readonly salaryType?: string;
  readonly salaryGradeId?: string | null;
  readonly salaryStepId?: string | null;
}

/** Ngày mai theo giờ máy: thay đổi lương thường áp dụng từ một ngày sắp tới. */
function tomorrow(now = new Date()) {
  const next = new Date(now);
  next.setDate(next.getDate() + 1);
  return next.toLocaleDateString('en-CA');
}

/**
 * Form "Thay đổi lương": mức mới, ngày áp dụng, lý do; ngạch/bậc tuỳ chọn thu gọn. Mức cũ tự kết thúc trước ngày áp dụng;
 * bộ máy tính lương chia kỳ theo khoảng hiệu lực (đổi giữa tháng thì nửa đầu mức cũ, nửa sau mức mới).
 */
export function SalaryChangeDialog({
  employeeId,
  employeeName,
  defaults,
  onClose,
  onSaved,
}: {
  employeeId: string;
  employeeName: string;
  defaults?: SalaryChangeDefaults;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { can } = useHrmPermissions();
  // Danh mục ngạch bậc cần hrm.salary.read (người quản lý lương luôn có).
  const canGrades = can('hrm.salary.read');
  const initial = {
    baseSalary: defaults?.baseSalary != null ? String(defaults.baseSalary) : '',
    salaryType: defaults?.salaryType === 'NET' ? 'NET' : 'GROSS',
    salaryGradeId: defaults?.salaryGradeId ?? '',
    salaryStepId: defaults?.salaryStepId ?? '',
    effectiveFrom: tomorrow(),
    changeReason: '',
  };
  const [form, setForm] = useState(initial);
  const [baseline] = useState(() => JSON.stringify(initial));
  const [showGrade, setShowGrade] = useState(Boolean(initial.salaryGradeId));
  const [grades, setGrades] = useState<HrmSalaryGrade[]>([]);
  const [steps, setSteps] = useState<Record<string, HrmSalaryGradeStep[]>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const dirty = JSON.stringify(form) !== baseline;
  const guard = useCloseGuard({ dirty, busy: saving, onClose });
  const set = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) =>
    setForm((prev) => ({ ...prev, [key]: value }));

  const loadSteps = useCallback(async (gradeId: string) => {
    if (!gradeId) return;
    const result = await hrmFetch<{ data: HrmSalaryGradeStep[] }>(`/salary-grades/${gradeId}/steps`).catch(() => ({
      data: [] as HrmSalaryGradeStep[],
    }));
    setSteps((prev) => ({ ...prev, [gradeId]: result.data ?? [] }));
  }, []);

  useEffect(() => {
    if (!canGrades || !showGrade) return;
    let alive = true;
    hrmFetch<{ data: HrmSalaryGrade[] }>('/salary-grades')
      .then((result) => alive && setGrades(result.data ?? []))
      .catch(() => alive && setGrades([]));
    return () => {
      alive = false;
    };
  }, [canGrades, showGrade]);

  useEffect(() => {
    if (showGrade && form.salaryGradeId) void loadSteps(form.salaryGradeId);
  }, [showGrade, form.salaryGradeId, loadSteps]);

  async function submit() {
    const built = buildSalaryProfilePayload(form);
    if (!built.ok) return setError(built.error);
    setSaving(true);
    setError('');
    try {
      await salaryApi.create(employeeId, built.body);
      toast.success('Đã lưu thay đổi lương');
      onSaved();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Không lưu được thay đổi lương');
    } finally {
      setSaving(false);
    }
  }

  const stepOptions = (steps[form.salaryGradeId] ?? [])
    .filter((s) => s.status === 'ACTIVE' || s.id === form.salaryStepId)
    .map((s) => ({ value: s.id, label: `Bậc ${s.stepNo} · cơ bản ${formatMoneyVnd(s.baseSalary)}` }));

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : guard.requestClose())}>
      <DialogContent className="max-h-[90dvh] max-w-lg space-y-4 overflow-y-auto bg-white p-5 @container sm:p-6">
        <DialogHeader>
          <DialogTitle>Thay đổi lương</DialogTitle>
          <DialogDescription>
            {employeeName}. Mức cũ tự kết thúc vào ngày trước ngày áp dụng; tháng có thay đổi được tính theo từng khoảng.
          </DialogDescription>
        </DialogHeader>

        <InfoNote tone="blue">
          Đổi lương ở đây độc lập với quyết định nhân sự. Nếu đổi lương kèm thăng chức hoặc điều chuyển, hãy tạo ở{' '}
          <Link href="/employees?view=decisions" className="font-semibold text-blue-700 underline">
            Quyết định nhân sự
          </Link>
          .
        </InfoNote>

        <div className="grid grid-cols-1 gap-3 text-[14px] @sm:grid-cols-2">
          <label className="block font-semibold text-slate-700 @sm:col-span-2">
            Mức lương mới (VND/tháng) *
            <VnNumberInput
              aria-label="Mức lương mới"
              value={form.baseSalary}
              onChange={(value) => set('baseSalary', value)}
              maxDecimals={0}
              placeholder="Ví dụ 15.000.000"
              className="mt-1 h-10 w-full rounded-md border border-slate-300 px-3 font-mono text-[15px] font-bold text-blue-700 outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/15"
            />
          </label>
          <div>
            <span className="mb-1 block font-semibold text-slate-700">Áp dụng từ ngày *</span>
            <DatePickerInput height={40} value={form.effectiveFrom} onChange={(v: string) => set('effectiveFrom', v)} />
          </div>
          <div>
            <span className="mb-1 block font-semibold text-slate-700">Loại lương</span>
            <SearchableSelect
              height={40}
              value={form.salaryType}
              clearable={false}
              options={SALARY_TYPE_OPTIONS}
              onChange={(v) => set('salaryType', v || 'GROSS')}
            />
          </div>
          <label className="block font-semibold text-slate-700 @sm:col-span-2">
            Lý do thay đổi *
            <Input
              value={form.changeReason}
              onChange={(e) => set('changeReason', e.target.value)}
              placeholder="Ví dụ: Tăng lương định kỳ, hết thử việc"
              className="mt-1 h-10 text-[14px]"
            />
          </label>
        </div>

        {canGrades ? (
          <div className="rounded-lg border border-slate-200">
            <button
              type="button"
              aria-expanded={showGrade}
              onClick={() => setShowGrade((v) => !v)}
              className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-[13px] font-semibold text-slate-600 hover:bg-slate-50"
            >
              <span>Ngạch, bậc lương (không bắt buộc)</span>
              <ChevronDown aria-hidden="true" className={`size-4 transition-transform ${showGrade ? 'rotate-180' : ''}`} />
            </button>
            {showGrade ? (
              <div className="grid grid-cols-1 gap-3 border-t border-slate-200 p-3 text-[14px] @sm:grid-cols-2">
                <div>
                  <span className="mb-1 block font-semibold text-slate-700">Ngạch lương</span>
                  <SearchableSelect
                    height={36}
                    value={form.salaryGradeId}
                    clearable
                    placeholder="Chọn ngạch..."
                    options={grades
                      .filter((g) => g.status === 'ACTIVE' || g.id === form.salaryGradeId)
                      .map((g) => ({ value: g.id, label: g.name }))}
                    onChange={(v) => setForm((prev) => ({ ...prev, salaryGradeId: v || '', salaryStepId: '' }))}
                  />
                </div>
                <div>
                  <span className="mb-1 block font-semibold text-slate-700">Bậc lương</span>
                  <SearchableSelect
                    height={36}
                    value={form.salaryStepId}
                    clearable
                    placeholder={form.salaryGradeId ? 'Chọn bậc...' : 'Chọn ngạch trước'}
                    options={stepOptions}
                    onChange={(v) => {
                      const step = (steps[form.salaryGradeId] ?? []).find((s) => s.id === v);
                      setForm((prev) => ({
                        ...prev,
                        salaryStepId: v || '',
                        baseSalary: step ? String(step.baseSalary) : prev.baseSalary,
                      }));
                    }}
                  />
                </div>
              </div>
            ) : null}
          </div>
        ) : null}

        {error ? (
          <InfoNote tone="red" role="alert">
            {error}
          </InfoNote>
        ) : null}

        <div className="flex flex-wrap justify-end gap-2 border-t pt-3">
          <Button size="sm" variant="outline" className="h-9 text-[14px]" onClick={guard.requestClose} disabled={saving}>
            Huỷ
          </Button>
          <Button size="sm" className="h-9 bg-blue-600 text-[14px] font-semibold text-white hover:bg-blue-700" disabled={saving} onClick={() => void submit()}>
            {saving ? <Loader2 className="size-3.5 animate-spin" /> : 'Lưu thay đổi lương'}
          </Button>
        </div>
      </DialogContent>
      {guard.confirm}
    </Dialog>
  );
}
