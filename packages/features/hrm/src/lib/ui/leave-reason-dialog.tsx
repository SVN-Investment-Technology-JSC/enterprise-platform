'use client';
import { useId, useState } from 'react';
import { Info } from 'lucide-react';
import {
  HRM_LEAVE_PAYROLL_CATEGORIES,
  HRM_LEAVE_PAYROLL_CATEGORY_AUTO_LABEL,
  HRM_LEAVE_PAYROLL_CATEGORY_LABELS,
  type HrmLeaveType,
} from '@enterprise-platform/contracts-hrm';
import { SearchableSelect } from '@enterprise-platform/shared-ui';
import { hrmFetch } from '../hrm-api';
import { Button } from './button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from './dialog';
import { Input } from './input';
import { LeaveField, LeaveSwitch } from './leave-form-controls';
import { useCloseGuard } from './use-close-guard';

/** Lựa chọn "Nhóm tính lương"; AUTO = để trống (suy từ phép năm / nghỉ bù / có lương). */
const PAYROLL_CATEGORY_AUTO = 'AUTO';
const PAYROLL_CATEGORY_OPTIONS = [
  { value: PAYROLL_CATEGORY_AUTO, label: HRM_LEAVE_PAYROLL_CATEGORY_AUTO_LABEL },
  ...HRM_LEAVE_PAYROLL_CATEGORIES.map((value) => ({ value, label: HRM_LEAVE_PAYROLL_CATEGORY_LABELS[value] })),
];

/**
 * Hộp thoại thêm / sửa MỘT lý do nghỉ (danh mục cấu hình). Lý do nghỉ khác với "Mô tả":
 * mô tả là văn bản tự do do người làm đơn nhập, không cấu hình ở đây.
 * Lý do phép năm khóa các trường hưởng lương và trừ quỹ (server luôn ép có lương, trừ quỹ).
 */
export function LeaveReasonDialog({
  row,
  onClose,
  onSaved,
}: {
  /** Có `row` là sửa, không có là thêm mới. */
  row?: HrmLeaveType;
  onClose: () => void;
  onSaved: (message: string) => void | Promise<void>;
}) {
  const uid = useId();
  const annual = Boolean(row?.isAnnual);
  const compOff = Boolean(row?.isCompOff);
  /** Lý do mặc định có xử lý riêng: luôn có lương. */
  const alwaysPaid = annual || compOff;
  const [code, setCode] = useState('');
  const [name, setName] = useState(row?.name ?? '');
  const [paid, setPaid] = useState(row?.paid ?? true);
  const [requiresAttachment, setRequiresAttachment] = useState(
    row?.requiresAttachment ?? false,
  );
  const initialPayrollCategory = row?.payrollCategory ?? PAYROLL_CATEGORY_AUTO;
  const [payrollCategory, setPayrollCategory] = useState<string>(
    initialPayrollCategory,
  );
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    setError('');
    try {
      if (!name.trim()) throw new Error('Cần nhập Tên lý do nghỉ');
      if (!row && !code.trim()) throw new Error('Cần nhập Mã lý do nghỉ');
      if (row && !reason.trim()) throw new Error('Cần nhập Ghi chú thay đổi');
    } catch (err) {
      setError((err as Error).message);
      return;
    }
    setBusy(true);
    const payrollCategoryValue =
      payrollCategory === PAYROLL_CATEGORY_AUTO ? null : payrollCategory;
    try {
      if (row) {
        await hrmFetch(`/leave-types/${row.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            name: name.trim(),
            // Lý do phép năm luôn có lương: không gửi `paid`, server cũng từ chối đổi.
            ...(alwaysPaid ? {} : { paid }),
            requiresAttachment,
            // Chỉ gửi khi đổi: bỏ trống thì server giữ nguyên nhóm tính lương.
            ...(payrollCategory !== initialPayrollCategory
              ? { payrollCategory: payrollCategoryValue }
              : {}),
            expectedUpdatedAt: row.updatedAt,
            reason: reason.trim(),
          }),
        });
        await onSaved(`Đã cập nhật lý do nghỉ "${name.trim()}".`);
      } else {
        await hrmFetch('/leave-types', {
          method: 'POST',
          body: JSON.stringify({
            code: code.trim(),
            name: name.trim(),
            unit: 'DAYS',
            paid,
            requiresAttachment,
            ...(payrollCategoryValue ? { payrollCategory: payrollCategoryValue } : {}),
            active: true,
          }),
        });
        await onSaved(`Đã thêm lý do nghỉ "${name.trim()}".`);
      }
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Không lưu được dữ liệu');
    } finally {
      setBusy(false);
    }
  }

  const snapshot = JSON.stringify([
    code,
    name,
    paid,
    requiresAttachment,
    payrollCategory,
    reason,
  ]);
  const [initialSnapshot] = useState(snapshot);
  const guard = useCloseGuard({
    dirty: snapshot !== initialSnapshot,
    busy,
    onClose,
  });

  return (
    <Dialog {...guard.dialogProps}>
      <DialogContent className="flex max-h-[90vh] flex-col overflow-hidden bg-white p-0 sm:max-w-[640px]">
        <DialogHeader className="shrink-0 border-b border-slate-200 bg-slate-50/80 px-5 py-4 pr-12">
          <DialogTitle className="text-base font-bold text-slate-900">
            {row ? `Sửa lý do nghỉ ${row.code}` : 'Thêm lý do nghỉ'}
          </DialogTitle>
        </DialogHeader>
        <form
          onSubmit={submit}
          noValidate
          className="flex min-h-0 flex-1 flex-col overflow-hidden"
        >
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
            {annual ? (
              <p
                role="note"
                className="flex items-start gap-2 rounded-lg border border-blue-200 bg-blue-50 p-3 text-xs text-blue-800"
              >
                <Info className="mt-0.5 size-3.5 shrink-0" />
                <span>
                  Lý do mặc định Phép năm: không xóa được, chỉ ngừng sử dụng.
                  Cách cộng phép cấu hình ở Chính sách phép năm.
                </span>
              </p>
            ) : null}
            {compOff ? (
              <p
                role="note"
                className="flex items-start gap-2 rounded-lg border border-violet-200 bg-violet-50 p-3 text-xs text-violet-800"
              >
                <Info className="mt-0.5 size-3.5 shrink-0" />
                <span>
                  Lý do mặc định Nghỉ bù: không xóa được, chỉ ngừng sử dụng.
                </span>
              </p>
            ) : null}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              {row ? (
                <LeaveField label="Mã">
                  <p className="flex h-9 items-center font-mono text-xs text-slate-700">
                    {row.code}
                  </p>
                </LeaveField>
              ) : (
                <LeaveField
                  label="Mã lý do nghỉ"
                  required
                  htmlFor={`${uid}-code`}
                  hint="Không đổi được sau khi tạo."
                >
                  <Input
                    id={`${uid}-code`}
                    maxLength={50}
                    className="h-9 text-xs"
                    disabled={busy}
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                  />
                </LeaveField>
              )}
              <LeaveField
                label="Tên lý do nghỉ"
                required
                htmlFor={`${uid}-name`}
                className="sm:col-span-2"
              >
                <Input
                  id={`${uid}-name`}
                  maxLength={255}
                  className="h-9 text-xs"
                  disabled={busy}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </LeaveField>
            </div>

            <div className="flex items-start gap-3">
              <LeaveSwitch
                label="Có lương"
                checked={alwaysPaid ? true : paid}
                disabled={busy || alwaysPaid}
                onChange={setPaid}
              />
              <div>
                <p className="text-xs font-medium text-slate-700">Có lương</p>
                <p className="text-[12px] leading-snug text-slate-500">
                  {alwaysPaid
                    ? annual
                      ? 'Phép năm luôn có lương.'
                      : 'Nghỉ bù luôn có lương.'
                    : 'Không đổi được sau khi lý do đã có đơn.'}
                </p>
              </div>
            </div>
            <div className="flex items-start gap-3">
              <LeaveSwitch
                label="Cần chứng từ"
                checked={requiresAttachment}
                disabled={busy}
                onChange={setRequiresAttachment}
              />
              <p className="text-xs font-medium text-slate-700">
                Cần chứng từ
              </p>
            </div>
            <LeaveField
              label="Nhóm tính lương"
              hint="Chỉ dùng khi tính lương (ngày phép năm, việc riêng có lương, không lương, chế độ BHXH); không đổi cách trừ phép."
            >
              <SearchableSelect
                height={36}
                value={payrollCategory}
                options={PAYROLL_CATEGORY_OPTIONS}
                clearable={false}
                disabled={busy}
                onChange={(value) => value && setPayrollCategory(value)}
              />
            </LeaveField>
            <p className="text-[12px] leading-snug text-slate-500">
              {annual
                ? 'Trừ quỹ phép năm: Có.'
                : compOff
                  ? row?.compOffManaged === false
                    ? 'Trừ quỹ: Không. Quỹ nghỉ bù đang do doanh nghiệp tự quản lý.'
                    : 'Trừ quỹ phép năm: Không. Lý do này trừ quỹ nghỉ bù.'
                  : 'Trừ quỹ: Không.'}
            </p>

            {row ? (
              <LeaveField
                label="Ghi chú thay đổi"
                required
                htmlFor={`${uid}-reason`}
              >
                <Input
                  id={`${uid}-reason`}
                  maxLength={1000}
                  className="h-9 text-xs"
                  disabled={busy}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                />
              </LeaveField>
            ) : null}
          </div>
          {error ? (
            <div className="px-5 py-2">
              <p
                role="alert"
                className="rounded border border-red-200 bg-red-50 p-2.5 text-xs font-medium text-red-600"
              >
                {error}
              </p>
            </div>
          ) : null}
          <div className="flex shrink-0 items-center justify-end gap-2 border-t border-slate-200 bg-slate-50 p-4">
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={guard.requestClose}
              className="h-8 text-xs"
            >
              Hủy
            </Button>
            <Button
              type="submit"
              disabled={busy}
              className="h-8 bg-blue-600 text-xs font-semibold text-white shadow-xs hover:bg-blue-700"
            >
              {busy ? 'Đang lưu...' : 'Lưu lý do nghỉ'}
            </Button>
          </div>
        </form>
      </DialogContent>
      {guard.confirm}
    </Dialog>
  );
}
