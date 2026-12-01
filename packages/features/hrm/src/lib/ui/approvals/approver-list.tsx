'use client';

import {
  APPROVER_STATUS_LABEL,
  APPROVER_STATUS_TONE,
  approvalColumnView,
  approverDetail,
  approverName,
  type ApprovalSummaryView,
  type ApproverStatus,
  type ApproverView,
} from '../../approver-status-view';

const STATUS_TEXT: Record<ApproverStatus, string> = {
  approved: 'text-emerald-700',
  rejected: 'text-rose-700',
  returned: 'text-amber-800',
  pending: 'text-orange-700',
  waiting: 'text-slate-500',
  not_required: 'text-slate-500',
};

/**
 * Danh sách người duyệt của một bước nhiều người: mỗi người một dòng, chỉ TÊN người (không kèm chức danh) và trạng thái
 * ngắn (Đã duyệt / Đang chờ...), dưới là giờ quyết định dd/MM/yyyy HH:mm hoặc ai đã duyệt thay. `modeLabel` là dòng cách
 * duyệt ("Cần cả hai người duyệt"). Chữ xuống dòng, không cắt "...".
 */
export function ApproverList({
  approvers,
  modeLabel,
  align = 'start',
}: {
  approvers: readonly ApproverView[];
  modeLabel?: string | null;
  align?: 'start' | 'center';
}) {
  return (
    <div className={`w-full min-w-0 space-y-1.5 ${align === 'center' ? 'text-center' : 'text-left'}`} data-testid="approver-list">
      {modeLabel ? <p className="text-[13px] font-medium text-slate-500">{modeLabel}</p> : null}
      <ul className="space-y-1.5">
        {approvers.map((item, index) => {
          const detail = approverDetail(item);
          return (
            <li
              key={item.slotId ?? `${item.label}-${index}`}
              className="min-w-0 rounded-lg bg-slate-50 px-2.5 py-1.5"
              data-status={item.status}
            >
              <div className={`flex flex-wrap items-center gap-x-2 gap-y-1 ${align === 'center' ? 'justify-center' : 'justify-between'}`}>
                <span className="min-w-0 whitespace-normal break-words text-[14px] font-semibold text-slate-900">
                  {approverName(item)}
                </span>
                <span
                  className={`inline-flex shrink-0 rounded border px-1.5 text-[12px] font-semibold ${APPROVER_STATUS_TONE[item.status]}`}
                >
                  {APPROVER_STATUS_LABEL[item.status]}
                </span>
              </div>
              {detail ? (
                <span className="block whitespace-normal break-words text-[12px] tabular-nums text-slate-500">{detail}</span>
              ) : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/**
 * Ô "Người duyệt" của bảng danh sách đơn: "1/2 đã duyệt", rồi từng người với trạng thái ngắn. Không có dữ liệu quy
 * trình (đơn duyệt trực tiếp, Procedure chưa trả lời) thì hiện `fallback`.
 */
export function ApproverColumnCell({
  summary,
  fallback,
}: {
  summary: ApprovalSummaryView | null | undefined;
  fallback?: { name: string; status: ApproverStatus } | null;
}) {
  const view = approvalColumnView(summary);
  if (!view) {
    if (!fallback?.name) return <span className="text-slate-400">—</span>;
    return (
      <span className="block whitespace-normal break-words text-[13px]" data-testid="approver-cell">
        <span className="font-medium text-slate-800">{fallback.name}</span>{' '}
        <span className={`text-[12px] font-semibold ${STATUS_TEXT[fallback.status]}`}>
          {APPROVER_STATUS_LABEL[fallback.status].toLowerCase()}
        </span>
      </span>
    );
  }
  return (
    <div className="min-w-[160px] space-y-0.5" data-testid="approver-cell">
      <p className="text-[12px] font-semibold text-slate-600 tabular-nums">{view.headline}</p>
      <ul className="space-y-0.5">
        {view.items.map((item) => (
          <li key={item.key} className="whitespace-normal break-words text-[13px] leading-snug" title={item.title}>
            <span className="font-medium text-slate-800">{item.name}</span>{' '}
            <span className={`text-[12px] font-semibold ${STATUS_TEXT[item.status]}`}>{item.short}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
