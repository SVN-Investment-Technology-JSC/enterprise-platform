'use client';
import { useEffect, useMemo, useState } from 'react';
import { Loader2 } from 'lucide-react';
import type { HrmPayrollEligibleTimesheet } from '@enterprise-platform/contracts-hrm';
import { SearchableSelect } from '@enterprise-platform/shared-ui';
import { payrollRunsApi } from '../../hrm-payroll-runs-api';
import { payrollMonthText } from '../../payroll-run-model';
import { Button } from '../button';
import { DatePickerInput } from '../date-picker-input';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '../dialog';
import { InfoNote } from '../settings-kit';
import { useCloseGuard } from '../use-close-guard';
import { dateVn } from './run-parts';

/** Ngày chi trả gợi ý: ngày 10 tháng sau tháng của kỳ. */
export function defaultPaymentDate(toDate: string): string {
  const [y, m] = toDate.split('-').map(Number);
  const next = m === 12 ? { y: y + 1, m: 1 } : { y, m: m + 1 };
  return `${next.y}-${String(next.m).padStart(2, '0')}-10`;
}

/** Mã kỳ lương tự sinh từ tháng (người dùng không cần nhập mã). */
export function payrollPeriodCode(timesheet: HrmPayrollEligibleTimesheet, all: readonly HrmPayrollEligibleTimesheet[]): string {
  const month = timesheet.toDate.slice(0, 7);
  const sameMonth = all.filter((t) => t.toDate.slice(0, 7) === month);
  return sameMonth.length > 1 ? `KL-${month}-${sameMonth.indexOf(timesheet) + 1}` : `KL-${month}`;
}

/**
 * "Lập bảng lương tháng…": chỉ chọn được tháng có bảng công đã khoá và chưa lập bảng lương; một thao tác tạo kỳ lương
 * và lần tính đầu tiên.
 */
export function CreatePayrollMonthDialog({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (periodId: string) => void;
}) {
  const [timesheets, setTimesheets] = useState<HrmPayrollEligibleTimesheet[] | null>(null);
  const [timesheetId, setTimesheetId] = useState('');
  const [paymentDate, setPaymentDate] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const guard = useCloseGuard({ dirty: Boolean(timesheetId), busy: saving, onClose });

  useEffect(() => {
    let alive = true;
    payrollRunsApi
      .eligibleTimesheets()
      .then((rows) => alive && setTimesheets(rows))
      .catch((e) => {
        if (!alive) return;
        setTimesheets([]);
        setError(e instanceof Error ? e.message : 'Không tải được danh sách bảng công đã khoá');
      });
    return () => {
      alive = false;
    };
  }, []);

  const options = useMemo(
    () =>
      (timesheets ?? []).map((t) => ({
        value: t.id,
        label: payrollMonthText(t.toDate.slice(0, 7)),
        description: `Bảng công ${dateVn(t.fromDate)} – ${dateVn(t.toDate)}`,
      })),
    [timesheets],
  );
  const chosen = timesheets?.find((t) => t.id === timesheetId) ?? null;

  function choose(id: string) {
    setTimesheetId(id);
    const t = timesheets?.find((x) => x.id === id);
    if (t) setPaymentDate(defaultPaymentDate(t.toDate));
  }

  async function submit() {
    if (!chosen || !timesheets) return setError('Chọn tháng có bảng công đã khoá');
    if (!paymentDate) return setError('Chọn ngày chi trả dự kiến');
    setSaving(true);
    setError('');
    let periodId = '';
    try {
      const period = await payrollRunsApi.createPeriod({
        periodCode: payrollPeriodCode(chosen, timesheets),
        fromDate: chosen.fromDate,
        toDate: chosen.toDate,
        paymentDate,
        timesheetPeriodId: chosen.id,
      });
      periodId = period.id;
      await payrollRunsApi.createRun(period.id);
      onCreated(period.id);
      onClose();
    } catch (e) {
      const message = e instanceof Error ? e.message : 'Không lập được bảng lương';
      if (periodId) {
        // Kỳ đã tạo nhưng chưa tạo được lần tính: mở kỳ để người dùng tạo lần tính sau.
        setError(`Đã tạo kỳ lương nhưng chưa tạo được lần tính: ${message}`);
        onCreated(periodId);
      } else setError(message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : guard.requestClose())}>
      <DialogContent className="max-h-[92dvh] max-w-lg space-y-4 overflow-y-auto bg-white p-5 @container sm:p-6">
        <DialogHeader>
          <DialogTitle>Lập bảng lương tháng</DialogTitle>
          <DialogDescription>
            Chọn tháng đã khoá bảng công. Hệ thống tạo kỳ lương và lần tính, sau đó bạn đi lần lượt các bước Kiểm tra, Nhập phát
            sinh, Tính lương.
          </DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-1 gap-3 text-[14px] @md:grid-cols-2">
          <div>
            <span className="mb-1 block text-[13px] font-semibold text-slate-700">Tháng (bảng công đã khoá)</span>
            <SearchableSelect
              height={40}
              value={timesheetId}
              onChange={(v) => choose(v || '')}
              options={options}
              placeholder={timesheets === null ? 'Đang tải…' : 'Chọn tháng'}
              emptyText="Chưa có tháng nào khoá bảng công mà chưa lập bảng lương"
            />
          </div>
          <div>
            <span className="mb-1 block text-[13px] font-semibold text-slate-700">Ngày chi trả dự kiến</span>
            <DatePickerInput aria-label="Ngày chi trả dự kiến" height={40} value={paymentDate} onChange={setPaymentDate} />
          </div>
        </div>
        {timesheets !== null && timesheets.length === 0 && !error ? (
          <InfoNote tone="amber">
            Chưa có tháng nào đủ điều kiện. Khoá bảng công của tháng ở mục Bảng công trước, rồi quay lại lập bảng lương.
          </InfoNote>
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
          <Button
            size="sm"
            className="h-9 bg-blue-600 text-[14px] font-semibold text-white hover:bg-blue-700"
            disabled={saving || !chosen}
            onClick={() => void submit()}
          >
            {saving ? <Loader2 className="size-3.5 animate-spin" /> : 'Lập bảng lương'}
          </Button>
        </div>
      </DialogContent>
      {guard.confirm}
    </Dialog>
  );
}
