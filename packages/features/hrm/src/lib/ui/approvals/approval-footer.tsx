'use client';

import { Check, ChevronLeft, ChevronRight, Trash2, X } from 'lucide-react';
import { Popconfirm } from '@enterprise-platform/shared-ui';
import { Button } from '../button';
import { pageNumbers } from './approval-list-model';

export interface ApprovalFooterProps {
  selectedCount: number;
  busy: boolean;
  /** "Hiển thị a–b trên n đơn" (chữ nhỏ, mờ) khi chưa chọn đơn nào. */
  rangeText: string;
  page: number;
  pages: number;
  onPage: (page: number) => void;
  onClearSelection: () => void;
  onApproveSelected: () => void | Promise<void>;
  onRejectSelected: () => void;
}

/**
 * Chân khung bảng: bên trái thanh hàng loạt khi có đơn được chọn ("Đã chọn n đơn", Duyệt hàng loạt, Từ chối, Hủy chọn),
 * không thì dòng "Hiển thị a–b trên n đơn"; bên phải phân trang có số trang rút gọn (1 2 3 4 5 ... 10).
 */
export function ApprovalFooter(props: ApprovalFooterProps) {
  const { page, pages } = props;
  return (
    <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-slate-200 bg-white px-3 py-2.5">
      {props.selectedCount > 0 ? (
        <div role="region" aria-label="Duyệt hàng loạt" className="flex flex-wrap items-center gap-2">
          <input
            type="checkbox"
            checked
            readOnly
            aria-label="Bỏ chọn tất cả"
            onClick={props.onClearSelection}
            className="size-[18px] cursor-pointer accent-blue-600"
          />
          <span className="mr-1 text-[14px] font-medium text-slate-800">Đã chọn {props.selectedCount} đơn</span>
          <Popconfirm
            title={`Duyệt ${props.selectedCount} đơn đã chọn?`}
            description="Các đơn liên kết Procedure được xử lý tại quy trình tương ứng."
            okText="Duyệt"
            cancelText="Quay lại"
            okType="primary"
            disabled={props.busy}
            onConfirm={props.onApproveSelected}
          >
            <Button disabled={props.busy} className="h-9 gap-1.5 border-0 bg-blue-50 px-3.5 text-[14px] font-semibold text-blue-700 hover:bg-blue-100">
              <Check className="size-4" />
              Duyệt hàng loạt
            </Button>
          </Popconfirm>
          <Button variant="outline" disabled={props.busy} onClick={props.onRejectSelected} className="h-9 gap-1.5 px-3.5 text-[14px] font-medium text-slate-700">
            <X className="size-4" />
            Từ chối
          </Button>
          <Button variant="outline" disabled={props.busy} onClick={props.onClearSelection} className="h-9 gap-1.5 px-3.5 text-[14px] font-medium text-slate-700">
            <Trash2 className="size-4" />
            Hủy chọn
          </Button>
        </div>
      ) : (
        <span className="text-[12px] text-slate-400">{props.rangeText}</span>
      )}

      <nav aria-label="Phân trang" className="ml-auto flex items-center gap-1.5">
        <Button variant="outline" aria-label="Trang trước" disabled={page <= 1} onClick={() => props.onPage(page - 1)} className="size-9 p-0">
          <ChevronLeft className="size-4" />
        </Button>
        {pageNumbers(page, pages).map((n, i) =>
          n === '…' ? (
            <span key={`gap-${i}`} aria-hidden="true" className="px-1.5 text-slate-400">
              …
            </span>
          ) : (
            <button
              key={n}
              type="button"
              aria-label={`Trang ${n}`}
              aria-current={n === page ? 'page' : undefined}
              onClick={() => props.onPage(n)}
              className={`size-9 rounded-lg text-[14px] font-semibold ${n === page ? 'bg-blue-600 text-white' : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50'}`}
            >
              {n}
            </button>
          ),
        )}
        <Button variant="outline" aria-label="Trang sau" disabled={page >= pages} onClick={() => props.onPage(page + 1)} className="size-9 p-0">
          <ChevronRight className="size-4" />
        </Button>
      </nav>
    </div>
  );
}
