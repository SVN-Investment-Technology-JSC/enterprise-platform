'use client';
import { useEffect, useState } from 'react';
import { AlertTriangle, Loader2, Lock } from 'lucide-react';
import type { HrmFinalizeWarning } from '@enterprise-platform/contracts-hrm';
import { payrollRunsApi } from '../../hrm-payroll-runs-api';
import { Button } from '../button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '../dialog';

/** Số người hiện sẵn mỗi cảnh báo; còn lại bấm "Xem thêm". */
const PREVIEW = 5;

/**
 * Hộp xác nhận chốt lương: tải cảnh báo theo cài đặt (thực lĩnh âm, thiếu tài khoản, có lương không có công, chênh nhiều so
 * với tháng trước) và liệt kê ngắn gọn. Có cảnh báo thì nút là "Vẫn chốt"; cảnh báo không chặn chốt. Bấm ra ngoài để đóng.
 * Không tải được cảnh báo thì vẫn cho chốt như trước.
 */
export function FinalizeConfirmDialog({
  runId,
  adjustment,
  onConfirm,
  onClose,
}: {
  runId: string;
  adjustment: boolean;
  onConfirm: () => Promise<void>;
  onClose: () => void;
}) {
  const [warnings, setWarnings] = useState<HrmFinalizeWarning[] | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    payrollRunsApi
      .finalizeWarnings(runId)
      .then((list) => active && setWarnings(list))
      .catch(() => active && setWarnings([]));
    return () => {
      active = false;
    };
  }, [runId]);

  const count = warnings?.reduce((n, w) => n + w.employees.length, 0) ?? 0;

  async function confirm() {
    setBusy(true);
    try {
      await onConfirm();
      onClose();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => (!open && !busy ? onClose() : undefined)}>
      <DialogContent className="max-w-lg" data-testid="payroll-finalize-confirm">
        <DialogHeader className="border-b border-slate-100 px-5 py-4">
          <DialogTitle>{adjustment ? 'Chốt lần điều chỉnh?' : 'Chốt bảng lương?'}</DialogTitle>
          <p className="text-xs text-slate-500">Sau khi chốt không sửa được; muốn sửa phải mở lần điều chỉnh.</p>
        </DialogHeader>
        <div className="max-h-[55vh] space-y-3 overflow-y-auto px-5 py-4 text-xs">
          {warnings === null ? (
            <p className="flex items-center gap-2 text-slate-500">
              <Loader2 className="size-3.5 animate-spin" /> Đang kiểm tra trước khi chốt...
            </p>
          ) : warnings.length === 0 ? (
            <p className="text-slate-600">Không có cảnh báo.</p>
          ) : (
            <>
              <p className="flex items-center gap-1.5 font-semibold text-amber-800">
                <AlertTriangle className="size-4" aria-hidden="true" />
                {count} trường hợp cần xem lại trước khi chốt
              </p>
              {warnings.map((w) => {
                const all = expanded.has(w.code);
                const list = all ? w.employees : w.employees.slice(0, PREVIEW);
                return (
                  <section key={w.code} aria-label={w.label} className="rounded-lg border border-amber-200 bg-amber-50/60 p-3">
                    <h3 className="mb-1 font-semibold text-amber-900">
                      {w.label} ({w.employees.length})
                    </h3>
                    <ul className="space-y-0.5 text-slate-700">
                      {list.map((e) => (
                        <li key={e.employeeId}>
                          <strong className="font-semibold">{e.fullName}</strong>
                          <span className="text-slate-500"> · {e.detail}</span>
                        </li>
                      ))}
                    </ul>
                    {w.employees.length > PREVIEW && !all ? (
                      <button
                        type="button"
                        onClick={() => setExpanded((s) => new Set(s).add(w.code))}
                        className="mt-1 text-[12px] font-semibold text-blue-700 hover:underline"
                      >
                        Xem thêm {w.employees.length - PREVIEW} người
                      </button>
                    ) : null}
                  </section>
                );
              })}
            </>
          )}
        </div>
        <div className="flex justify-end gap-2 border-t border-slate-100 px-5 py-3">
          <Button type="button" variant="outline" onClick={onClose} disabled={busy} className="h-9 text-xs">
            Quay lại
          </Button>
          <Button
            type="button"
            onClick={() => void confirm()}
            disabled={busy || warnings === null}
            className="h-9 gap-1.5 bg-violet-600 text-xs font-semibold text-white hover:bg-violet-700"
          >
            {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Lock className="size-3.5" />}
            {warnings?.length ? 'Vẫn chốt' : 'Chốt'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
