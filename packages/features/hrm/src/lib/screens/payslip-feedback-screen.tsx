'use client';
import { useCallback, useEffect, useState } from 'react';
import type { HrmPayslipFeedbackItem, HrmPayslipFeedbackStatus } from '@enterprise-platform/contracts-hrm';
import { formatDateTime } from '@enterprise-platform/shared-ui';
import { hrmFetch } from '../hrm-api';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '../ui/dialog';
import { PageTitle } from '../ui/page-title';
import { PayslipFeedbackPanel, feedbackStatusText } from '../ui/payslip-feedback-panel';
import { InfoNote, SegmentedTabs } from '../ui/settings-kit';
import { SortableTable, type SortableColumn } from '../ui/my-leave/sortable-table';

const money = (value: number | null) => (value === null ? '' : `${value.toLocaleString('vi-VN')} đ`);

type Filter = 'OPEN' | 'ALL';

/** Mã phiếu mở sẵn theo liên kết thông báo `?selected=<payslipId>`. */
function requestedPayslip(): string {
  if (typeof window === 'undefined') return '';
  return new URLSearchParams(window.location.search).get('selected') ?? '';
}

/**
 * Tiền lương → Trao đổi phiếu lương: danh sách phiếu có thắc mắc, khiếu nại của nhân viên. Mặc định chỉ phiếu chờ trả lời;
 * bấm dòng để xem và trả lời dạng chat ngắn (bấm ra ngoài để đóng).
 */
export default function PayslipFeedbackScreen() {
  const [filter, setFilter] = useState<Filter>('OPEN');
  const [rows, setRows] = useState<HrmPayslipFeedbackItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [open, setOpen] = useState<string>(() => requestedPayslip());

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const query = filter === 'OPEN' ? '?status=OPEN' : '';
      setRows((await hrmFetch<{ data: HrmPayslipFeedbackItem[] }>(`/payslip-feedback${query}`)).data);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Không tải được danh sách');
    } finally {
      setLoading(false);
    }
  }, [filter]);

  useEffect(() => {
    void load();
  }, [load]);

  const current = rows.find((r) => r.payslipId === open);
  const columns: SortableColumn<HrmPayslipFeedbackItem>[] = [
    {
      key: 'name',
      label: 'Nhân viên',
      width: 200,
      sortValue: (r) => r.fullName,
      render: (r) => (
        <span>
          <span className="block font-semibold text-slate-900">{r.fullName}</span>
          {r.departmentName ? <span className="block text-[12px] text-slate-500">{r.departmentName}</span> : null}
        </span>
      ),
    },
    { key: 'period', label: 'Kỳ lương', width: 120, sortValue: (r) => r.periodCode, render: (r) => r.periodCode },
    { key: 'net', label: 'Thực lĩnh', width: 130, align: 'right', sortValue: (r) => r.netSalary, render: (r) => money(r.netSalary) },
    {
      key: 'last',
      label: 'Tin gần nhất',
      width: 320,
      sortValue: (r) => r.lastMessage,
      render: (r) => (
        <span className="text-slate-700">
          <span className="text-slate-500">{r.lastSide === 'HR' ? 'Nhân sự: ' : ''}</span>
          {r.lastMessage}
        </span>
      ),
    },
    {
      key: 'status',
      label: 'Trạng thái',
      width: 130,
      sortValue: (r) => r.status,
      render: (r) => (
        <span className={r.status === 'OPEN' ? 'font-semibold text-amber-700' : 'text-emerald-700'}>
          {feedbackStatusText(r.status as HrmPayslipFeedbackStatus, 'HR')}
        </span>
      ),
    },
    { key: 'updated', label: 'Cập nhật', width: 140, sortValue: (r) => r.updatedAt, render: (r) => formatDateTime(r.updatedAt) },
  ];

  return (
    <div className="@container mx-auto flex max-w-[1400px] flex-col gap-3">
      <PageTitle withTabs title="Trao đổi phiếu lương" />
      <SegmentedTabs
        ariaLabel="Lọc trao đổi"
        idPrefix="payslip-feedback"
        active={filter}
        onChange={(v) => setFilter(v as Filter)}
        tabs={[
          { id: 'OPEN', label: 'Chờ trả lời' },
          { id: 'ALL', label: 'Tất cả' },
        ]}
        className="self-start"
      />
      {error ? (
        <InfoNote tone="red" role="alert">
          {error}
        </InfoNote>
      ) : null}
      <SortableTable
        label="Trao đổi phiếu lương"
        columns={columns}
        rows={rows}
        rowKey={(r) => r.payslipId}
        loading={loading}
        empty={filter === 'OPEN' ? 'Không có trao đổi nào chờ trả lời.' : 'Chưa có trao đổi nào.'}
        onRowClick={(r) => setOpen(r.payslipId)}
      />

      {open ? (
        <Dialog open onOpenChange={(next) => (!next ? setOpen('') : undefined)}>
          <DialogContent className="max-w-xl">
            <DialogHeader className="border-b border-slate-100 px-5 py-4">
              <DialogTitle>{current ? `${current.fullName} · Kỳ ${current.periodCode}` : 'Trao đổi phiếu lương'}</DialogTitle>
              {current?.netSalary != null ? <p className="text-xs text-slate-500">Thực lĩnh: {money(current.netSalary)}</p> : null}
            </DialogHeader>
            <div className="max-h-[70vh] overflow-y-auto p-4">
              <PayslipFeedbackPanel payslipId={open} side="HR" autoFocus onChanged={() => void load()} />
            </div>
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  );
}
