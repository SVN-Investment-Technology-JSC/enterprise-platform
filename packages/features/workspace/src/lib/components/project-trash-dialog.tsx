'use client';

import type { DeletedProjectSummary } from '@enterprise-platform/contracts-workspace';
import { toast } from '@enterprise-platform/shared-ui';
import { useCallback, useEffect, useMemo, useState } from 'react';
import * as api from '../workspace-api';
import { Dialog } from './dialog';
import { ConfirmBox } from './confirm-box';

export interface ProjectTrashDialogProps {
  readonly open: boolean;
  readonly onClose: () => void;
  /** Đã khôi phục một dự án: trang cha nạp lại danh sách và thanh bên. */
  readonly onRestored: () => void;
}

type SortKey = 'code' | 'name' | 'deletedAt' | 'totalItems';

const formatDateTime = (value: string): string => {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('vi-VN');
};

/**
 * Thùng rác dự án (chỉ quản trị): các dự án đã huỷ rồi bị xoá. Chỉ đọc, kèm nút Khôi phục; khôi phục đưa dự án về lại
 * danh sách với trạng thái "Đã huỷ" như trước khi xoá.
 */
export function ProjectTrashDialog({ open, onClose, onRestored }: ProjectTrashDialogProps) {
  const [items, setItems] = useState<readonly DeletedProjectSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'deletedAt', dir: -1 });
  const [restoring, setRestoring] = useState<DeletedProjectSummary>();
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(undefined);
    try {
      const page = await api.listDeletedProjects({ pageSize: 100 });
      setItems(page.items);
    } catch (cause) {
      setError((cause as { message?: string })?.message ?? 'Không tải được Thùng rác dự án.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open) void load();
  }, [open, load]);

  const sorted = useMemo(() => {
    const rows = [...items];
    rows.sort((a, b) => {
      const left = a[sort.key];
      const right = b[sort.key];
      const order =
        typeof left === 'number' && typeof right === 'number'
          ? left - right
          : String(left).localeCompare(String(right), 'vi');
      return order * sort.dir;
    });
    return rows;
  }, [items, sort]);

  const head = (key: SortKey, label: string) => (
    <th scope="col" aria-sort={sort.key === key ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}>
      <button
        type="button"
        style={{ all: 'unset', cursor: 'pointer', fontWeight: 600 }}
        onClick={() => setSort((current) => ({ key, dir: current.key === key ? (current.dir === 1 ? -1 : 1) : 1 }))}
      >
        {label}
        {sort.key === key ? (sort.dir === 1 ? ' ▲' : ' ▼') : ''}
      </button>
    </th>
  );

  const restore = async () => {
    if (!restoring) return;
    setBusy(true);
    try {
      await api.restoreProject(restoring.id);
      toast.success(`Đã khôi phục dự án ${restoring.code}.`);
      setRestoring(undefined);
      await load();
      onRestored();
    } catch (cause) {
      toast.error((cause as { message?: string })?.message ?? 'Không khôi phục được dự án.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Dialog
        open={open}
        title="Thùng rác dự án"
        subtitle="Dự án đã huỷ rồi bị xoá. Dữ liệu vẫn được giữ; khôi phục để đưa dự án về lại danh sách."
        size="extraWide"
        cancelLabel="Đóng"
        submitLabel="Tải lại"
        submitting={loading}
        submittingLabel="Đang tải…"
        error={error}
        guardDiscard={false}
        hideFooter
        onClose={onClose}
        onSubmit={() => void load()}
      >
        {loading && items.length === 0 ? <p>Đang tải…</p> : null}
        {!loading && items.length === 0 && !error ? <p>Thùng rác trống.</p> : null}
        {items.length > 0 ? (
          <div style={{ overflow: 'auto', maxHeight: '60vh' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <thead>
                <tr style={{ textAlign: 'left' }}>
                  {head('code', 'Mã')}
                  {head('name', 'Tên dự án')}
                  {head('totalItems', 'Công việc')}
                  {head('deletedAt', 'Xoá lúc')}
                  <th scope="col">Lý do xoá</th>
                  <th scope="col" aria-label="Thao tác" />
                </tr>
              </thead>
              <tbody>
                {sorted.map((project) => (
                  <tr key={project.id} style={{ borderTop: '1px solid var(--border, #e2e8f0)', verticalAlign: 'top' }}>
                    <td style={{ whiteSpace: 'nowrap' }}>{project.code}</td>
                    <td style={{ whiteSpace: 'normal' }}>{project.name}</td>
                    <td>{project.totalItems}</td>
                    <td style={{ whiteSpace: 'nowrap' }}>{formatDateTime(project.deletedAt)}</td>
                    <td style={{ whiteSpace: 'normal' }}>{project.deleteReason}</td>
                    <td>
                      <button type="button" onClick={() => setRestoring(project)}>
                        Khôi phục
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </Dialog>
      <ConfirmBox
        open={Boolean(restoring)}
        title={restoring ? `Bạn có chắc chắn muốn khôi phục dự án ${restoring.code} · ${restoring.name}?` : ''}
        message='Dự án và toàn bộ công việc, tài liệu, lịch của nó hiện lại với trạng thái "Đã huỷ". Chủ nhiệm và thành viên nhận thông báo.'
        confirmLabel="Khôi phục"
        tone="primary"
        busy={busy}
        onConfirm={() => void restore()}
        onCancel={() => setRestoring(undefined)}
      />
    </>
  );
}
