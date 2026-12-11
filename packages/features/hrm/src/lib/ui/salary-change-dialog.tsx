'use client';
import { useState } from 'react';
import { Loader2 } from 'lucide-react';
import Link from 'next/link';
import { SearchableSelect, VnNumberInput } from '@enterprise-platform/shared-ui';
import { salaryApi } from '../hrm-salary-api';
import { SALARY_TYPE_LABELS, buildSalaryProfilePayload } from '../hrm-salary-format';
import { Button } from './button';
import { DatePickerInput } from './date-picker-input';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './dialog';
import { Input } from './input';
import { SalaryRaiseFields, useSalaryRaise } from './salary-raise-fields';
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
}

/** Ngày mai theo giờ máy: thay đổi lương thường áp dụng từ một ngày sắp tới. */
function tomorrow(now = new Date()) {
  const next = new Date(now);
  next.setDate(next.getDate() + 1);
  return next.toLocaleDateString('en-CA');
}

/**
 * Form "Thay đổi lương": mức mới (gõ số, hoặc nhập % / số tiền tăng so với mức hiện tại), ngày áp dụng, lý do. Mức cũ tự kết thúc trước ngày áp dụng;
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
  const initial = {
    baseSalary: defaults?.baseSalary != null ? String(defaults.baseSalary) : '',
    salaryType: defaults?.salaryType === 'NET' ? 'NET' : 'GROSS',
    effectiveFrom: tomorrow(),
    changeReason: '',
  };
  const [form, setForm] = useState(initial);
  const [baseline] = useState(() => JSON.stringify(initial));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const dirty = JSON.stringify(form) !== baseline;
  const guard = useCloseGuard({ dirty, busy: saving, onClose });
  const set = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) =>
    setForm((prev) => ({ ...prev, [key]: value }));

  const raise = useSalaryRaise(defaults?.baseSalary, form.baseSalary, (value) => set('baseSalary', value));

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
          <div className="@sm:col-span-2">
            <SalaryRaiseFields
              raise={raise}
              gridClassName="@sm:grid-cols-3"
              labelClassName="block space-y-1 font-semibold text-slate-700"
              inputClassName="h-10 w-full rounded-md border border-slate-300 px-3 font-mono text-[15px] outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/15"
            />
          </div>
          <label className="block font-semibold text-slate-700 @sm:col-span-2">
            Mức lương mới (VND/tháng) *
            <VnNumberInput
              aria-label="Mức lương mới"
              value={form.baseSalary}
              onChange={(value) => raise.edit('base', value)}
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
