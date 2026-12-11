'use client';

import type { KeyboardEvent } from 'react';
import { Check, X } from 'lucide-react';
import { Popconfirm } from '@enterprise-platform/shared-ui';
import { Button } from '../button';
import { OnBehalfName } from '../on-behalf-name';
import { rowContent, rowSummary, rowStatusChip } from './approval-list-model';
import { initialsOf, isUnpaidOt, kindChip, rowKindLabel, type Row } from './approvals-model';

export interface ApprovalRowProps {
  row: Row;
  /** Đang mở trong panel chi tiết. */
  active: boolean;
  /** Người dùng duyệt hoặc từ chối được ngay trên dòng. */
  canAct: boolean;
  /** Người dùng chọn được đơn này để duyệt hàng loạt (đơn duyệt trực tiếp đúng quyền). */
  selectable: boolean;
  selected: boolean;
  busy: boolean;
  onOpen: () => void;
  onToggleSelect: (checked: boolean) => void;
  onApprove: () => void | Promise<void>;
  onReject: () => void;
  /** Đơn nhiều người duyệt đã có người duyệt nhưng chưa đủ: chip hiện "Đang duyệt". */
  partlyApproved?: boolean;
}

/**
 * Một đơn trong danh sách: hàng 1 là người gửi (avatar, tên, phòng ban) và loại đơn; hàng 2 là tóm tắt thời gian và số
 * lượng; hàng 3 là nội dung đơn (lý do, mô tả; đơn trống hiện "Không có nội dung"). Đơn chờ người dùng duyệt có sẵn nút Duyệt / Từ chối. Bấm vào thẻ mở chi tiết; phím
 * mũi tên lên xuống đổi đơn, Enter mở. Không có mã nhân viên và không có người duyệt ở danh sách (người duyệt xem ở chi tiết).
 */
export function ApprovalRow(props: ApprovalRowProps) {
  const { row: r, active, canAct, selectable, selected, busy } = props;
  const summary = rowSummary(r);
  const status = rowStatusChip(r, props.partlyApproved === true);
  const content = rowContent(r);
  const onKeyDown = (e: KeyboardEvent<HTMLLIElement>) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      props.onOpen();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const next = e.key === 'ArrowDown' ? e.currentTarget.nextElementSibling : e.currentTarget.previousElementSibling;
      if (next instanceof HTMLElement) next.focus();
    }
  };

  return (
    <li
      data-testid={`approval-row-${r.id}`}
      aria-current={active ? 'true' : undefined}
      tabIndex={0}
      onClick={props.onOpen}
      onKeyDown={onKeyDown}
      className={`group flex cursor-pointer flex-col gap-3 rounded-2xl border px-3.5 py-3.5 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-blue-400 sm:flex-row sm:items-center sm:gap-4 sm:px-4 ${
        active ? 'border-blue-300 bg-blue-50/60' : 'border-slate-200/80 bg-white hover:border-slate-300 hover:bg-slate-50/70'
      }`}
    >
      <div className="flex min-w-0 flex-1 items-start gap-3">
        {selectable ? (
          <span className="flex size-10 shrink-0 items-center justify-center" onClick={(e) => e.stopPropagation()}>
            <input
              type="checkbox"
              className="size-5 cursor-pointer accent-blue-600"
              aria-label={`Chọn đơn của ${r.employeeName}`}
              checked={selected}
              disabled={busy}
              onChange={(e) => props.onToggleSelect(e.target.checked)}
            />
          </span>
        ) : null}
        <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-slate-100 text-[13px] font-bold text-slate-600">
          {initialsOf(r.employeeName)}
        </span>
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <span className="min-w-0 break-words text-[15px] font-semibold text-slate-900">
              <OnBehalfName name={r.employeeName} onBehalf={r.createdOnBehalf === true} byName={r.onBehalfByName} reason={r.onBehalfReason} />
            </span>
            {r.department ? <span className="min-w-0 break-words text-[13px] text-slate-500">{r.department}</span> : null}
            <span className={`inline-flex rounded-lg px-2.5 py-0.5 text-[13px] font-semibold ${kindChip(r.source.kind)}`}>{rowKindLabel(r)}</span>
            {status ? (
              <span className={`inline-flex rounded-lg px-2.5 py-0.5 text-[13px] font-semibold ${status.tone}`} title={status.title}>
                {status.label}
              </span>
            ) : null}
          </div>
          {summary.text ? (
            <p className="break-words text-[15px] font-medium leading-snug text-slate-900" data-testid={`approval-summary-${r.id}`}>
              {summary.text}
            </p>
          ) : null}
          <div className="space-y-0.5" data-testid={`approval-content-${r.id}`}>
            {content.empty ? (
              <p className="text-[13px] italic text-slate-400">
                Không có nội dung
                {isUnpaidOt(r) ? <span className="ml-1.5 rounded bg-amber-50 px-1.5 text-[12px] font-semibold not-italic text-amber-800">Không lương</span> : null}
              </p>
            ) : (
              <>
                {content.reason || isUnpaidOt(r) ? (
                  <p className="whitespace-pre-line break-words text-[14px] leading-snug text-slate-700">
                    {content.reason}
                    {isUnpaidOt(r) ? <span className="ml-1.5 rounded bg-amber-50 px-1.5 text-[12px] font-semibold text-amber-800">Không lương</span> : null}
                  </p>
                ) : null}
                {content.description ? (
                  <p className="whitespace-pre-line break-words text-[13px] leading-snug text-slate-500">{content.description}</p>
                ) : null}
              </>
            )}
          </div>
        </div>
      </div>

      {canAct ? (
        <div className="grid shrink-0 grid-cols-2 gap-2 sm:flex sm:items-center" onClick={(e) => e.stopPropagation()}>
          <Button
            variant="outline"
            disabled={busy}
            aria-label={`Từ chối đơn của ${r.employeeName}`}
            onClick={props.onReject}
            className="h-11 gap-1.5 border-slate-300 px-4 text-[14px] font-semibold text-slate-700 hover:border-rose-300 hover:bg-rose-50 hover:text-rose-700 sm:h-10"
          >
            <X className="size-4" />
            Từ chối
          </Button>
          <Popconfirm
            title={`Duyệt đơn của ${r.employeeName}?`}
            description="Kết quả được áp dụng vào công, phép, lương tương ứng."
            okText="Duyệt"
            cancelText="Quay lại"
            okType="primary"
            disabled={busy}
            onConfirm={props.onApprove}
          >
            <Button
              disabled={busy}
              aria-label={`Duyệt đơn của ${r.employeeName}`}
              className="h-11 gap-1.5 border-0 bg-blue-600 px-5 text-[14px] font-semibold text-white hover:bg-blue-700 sm:h-10"
            >
              <Check className="size-4" />
              Duyệt
            </Button>
          </Popconfirm>
        </div>
      ) : null}
    </li>
  );
}
