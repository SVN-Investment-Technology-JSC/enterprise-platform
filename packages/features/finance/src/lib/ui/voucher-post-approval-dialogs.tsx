'use client';

import { useEffect, useMemo, useState } from 'react';
import { SearchableSelect, toast } from '@enterprise-platform/shared-ui';
import { financeAllocationLabel, type FinanceVoucher } from '@enterprise-platform/contracts-finance';
import { financeErrorMessage, financePost } from '../finance-api';
import { PROJECT_STATUS_LABELS, loadWorkspaceProjects, projectLabel, type WorkspaceProjectOption } from '../workspace-links';
import { Button } from './button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from './dialog';
import { ErrorBanner } from './form-parts';

const FIELD = 'h-8 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-sm outline-none focus-visible:border-accent-strong focus-visible:ring-2 focus-visible:ring-accent-soft';

interface DialogProps {
  open: boolean;
  voucher: FinanceVoucher;
  onOpenChange: (open: boolean) => void;
  /** Phiếu sau khi lưu (đã có lịch sử mới). */
  onSaved: (voucher: FinanceVoucher) => void;
}

/**
 * Liên kết (đổi) dự án hạch toán nội bộ của phiếu đã duyệt, không cần huỷ phiếu. Số tiền và sổ cái không đổi; thay đổi được ghi
 * vào "Lịch sử xử lý" của phiếu.
 */
export function LinkProjectDialog({ open, voucher, onOpenChange, onSaved }: DialogProps) {
  const [projects, setProjects] = useState<WorkspaceProjectOption[] | null>(null);
  const [projectId, setProjectId] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setProjectId('');
    setNote('');
    setError(null);
    let cancelled = false;
    loadWorkspaceProjects()
      .then((list) => !cancelled && setProjects(list.items))
      .catch((e) => !cancelled && setError(financeErrorMessage(e, 'Không tải được danh sách dự án.')));
    return () => {
      cancelled = true;
    };
  }, [open]);

  const currentId = voucher.allocation?.projectId ?? '';
  const options = useMemo(
    () =>
      (projects ?? [])
        .filter((project) => project.id !== currentId && project.status !== 'cancelled')
        .sort((a, b) => a.code.localeCompare(b.code, 'vi', { numeric: true }))
        .map((project) => ({ value: project.id, label: projectLabel(project), description: PROJECT_STATUS_LABELS[project.status] ?? undefined })),
    [projects, currentId],
  );

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const saved = await financePost<FinanceVoucher>(`/vouchers/${voucher.id}/link-project`, { projectId, note: note.trim() || undefined, revision: voucher.revision });
      toast.success('Đã liên kết dự án');
      onSaved(saved);
      onOpenChange(false);
    } catch (e) {
      setError(financeErrorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <DialogContent className="max-w-lg">
        <div className="flex flex-col gap-3 p-4 sm:p-5">
          <DialogHeader>
            <DialogTitle>Liên kết dự án</DialogTitle>
          </DialogHeader>
          <p className="text-[13px] text-slate-600">
            Hạch toán nội bộ hiện tại: <strong>{voucher.allocation ? financeAllocationLabel(voucher.allocation) : 'chưa có'}</strong>
          </p>
          <ErrorBanner message={error} />
          <label className="flex flex-col gap-1 text-xs text-slate-600">
            Dự án
            <SearchableSelect options={options} value={projectId} onChange={setProjectId} placeholder="Chọn dự án" height={32} />
          </label>
          <label className="flex flex-col gap-1 text-xs text-slate-600">
            Ghi chú (không bắt buộc)
            <input value={note} onChange={(event) => setNote(event.target.value)} maxLength={300} className={FIELD} />
          </label>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>Đóng</Button>
            <Button type="button" disabled={busy || !projectId} onClick={() => void save()}>Liên kết</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Người đã duyệt sửa nội dung, diễn giải của phiếu đã duyệt; số tiền, tài khoản, ngày giữ nguyên. Ghi vào lịch sử xử lý. */
export function EditApprovedDialog({ open, voucher, onOpenChange, onSaved }: DialogProps) {
  const [content, setContent] = useState('');
  const [lines, setLines] = useState<Record<string, string>>({});
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setContent(voucher.content);
    setLines(Object.fromEntries(voucher.lines.flatMap((line) => (line.id ? [[line.id, line.description]] : []))));
    setNote('');
    setError(null);
  }, [open, voucher]);

  const changed =
    content.trim() !== voucher.content ||
    voucher.lines.some((line) => line.id && (lines[line.id] ?? line.description).trim() !== line.description);

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const saved = await financePost<FinanceVoucher>(`/vouchers/${voucher.id}/edit-approved`, {
        content: content.trim(),
        lines: voucher.lines.flatMap((line) => (line.id ? [{ id: line.id, description: (lines[line.id] ?? line.description).trim() }] : [])),
        note: note.trim() || undefined,
        revision: voucher.revision,
      });
      toast.success('Đã lưu chỉnh sửa');
      onSaved(saved);
      onOpenChange(false);
    } catch (e) {
      setError(financeErrorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <DialogContent className="max-w-xl">
        <div className="flex max-h-[85vh] flex-col gap-3 overflow-y-auto p-4 sm:p-5">
          <DialogHeader>
            <DialogTitle>Chỉnh sửa phiếu đã duyệt</DialogTitle>
          </DialogHeader>
          <p className="text-[13px] text-slate-600">Chỉ sửa nội dung và diễn giải; số tiền, tài khoản, ngày hạch toán giữ nguyên. Thay đổi được ghi vào lịch sử xử lý.</p>
          <ErrorBanner message={error} />
          <label className="flex flex-col gap-1 text-xs text-slate-600">
            Nội dung
            <input value={content} onChange={(event) => setContent(event.target.value)} maxLength={500} className={FIELD} />
          </label>
          {voucher.lines.map((line, index) =>
            line.id ? (
              <label key={line.id} className="flex flex-col gap-1 text-xs text-slate-600">
                Diễn giải dòng {index + 1}
                <input value={lines[line.id] ?? ''} onChange={(event) => setLines((current) => ({ ...current, [line.id as string]: event.target.value }))} maxLength={500} className={FIELD} />
              </label>
            ) : null,
          )}
          <label className="flex flex-col gap-1 text-xs text-slate-600">
            Lý do sửa (không bắt buộc)
            <input value={note} onChange={(event) => setNote(event.target.value)} maxLength={300} className={FIELD} />
          </label>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>Đóng</Button>
            <Button type="button" disabled={busy || !changed || !content.trim()} onClick={() => void save()}>Lưu</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
