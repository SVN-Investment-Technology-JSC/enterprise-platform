'use client';

import { useEffect, useState } from 'react';
import { CheckCircle2, PencilLine, X } from 'lucide-react';
import { Popconfirm } from '@enterprise-platform/shared-ui';
import { Button } from '../button';

export interface ApprovalActionBarProps {
  /** Đơn đang chọn (đổi đơn thì xoá ý kiến đang gõ). */
  rowKey: string;
  busy: boolean;
  /** Loại đơn sửa được (giải trình công, làm thêm giờ, công tác, nghỉ phép, đổi ca). */
  canRevise: boolean;
  onApprove: (note: string) => Promise<void>;
  onReject: (note: string) => Promise<void>;
  onRevise: () => void;
}

/**
 * Hàng thao tác của người duyệt cho đơn ĐANG CHỜ DUYỆT trong "Chi tiết đơn": ô Ý kiến xử lý và ba nút Từ chối, Chỉnh sửa,
 * Phê duyệt. Từ chối kết thúc đơn (cần lý do; người nộp phải tạo đơn mới). Cần trao đổi thêm thì nhắn ở mục Trao đổi.
 */
export function ApprovalActionBar(props: ApprovalActionBarProps) {
  const [note, setNote] = useState('');
  useEffect(() => setNote(''), [props.rowKey]);
  const hasNote = note.trim().length > 0;
  const run = async (action: (text: string) => Promise<void>) => {
    try {
      await action(note.trim());
      setNote('');
    } catch {
      /* lỗi do màn hình cha hiển thị; giữ nguyên ý kiến đang gõ */
    }
  };

  return (
    <div className="space-y-2" data-testid="approval-action-bar">
      <textarea
        aria-label="Ý kiến xử lý"
        rows={2}
        maxLength={2000}
        value={note}
        onChange={(e) => setNote(e.target.value)}
        placeholder="Ý kiến xử lý (bắt buộc khi từ chối)"
        className="w-full resize-none rounded-lg border border-slate-200 px-3 py-2 text-[13px] outline-none focus:border-[#d9ab00] focus:ring-2 focus:ring-[#d9ab00]/30"
      />
      <div className="grid grid-cols-3 gap-2">
        <Popconfirm
          title="Từ chối đơn này?"
          description="Từ chối sẽ kết thúc đơn, người nộp phải tạo đơn mới. Nếu chỉ cần sửa, hãy dùng Chỉnh sửa hoặc nhắn ở mục Trao đổi."
          okText="Từ chối"
          cancelText="Quay lại"
          okType="danger"
          disabled={props.busy || !hasNote}
          onConfirm={() => run(props.onReject)}
        >
          <Button
            variant="outline"
            disabled={props.busy || !hasNote}
            title={hasNote ? 'Kết thúc đơn' : 'Nhập lý do để từ chối đơn'}
            className="h-10 w-full gap-1.5 border-rose-300 text-[14px] font-semibold text-rose-600 hover:bg-rose-50"
          >
            <X className="size-4" />
            Từ chối
          </Button>
        </Popconfirm>
        <Button
          variant="outline"
          disabled={props.busy || !props.canRevise}
          title={
            props.canRevise
              ? 'Sửa thông tin sai của đơn rồi lưu hoặc phê duyệt luôn'
              : 'Loại đơn này chưa sửa trực tiếp được; hãy nhắn người nộp ở mục Trao đổi'
          }
          onClick={props.onRevise}
          className="h-10 w-full gap-1.5 border-sky-300 text-[14px] font-semibold text-sky-700 hover:bg-sky-50"
        >
          <PencilLine className="size-4" />
          Chỉnh sửa
        </Button>
        <Popconfirm
          title="Phê duyệt đơn này?"
          description="Hành động này sẽ áp dụng các thay đổi vào hồ sơ công, phép, lương tương ứng."
          okText="Phê duyệt"
          cancelText="Quay lại"
          okType="primary"
          disabled={props.busy}
          onConfirm={() => run(props.onApprove)}
        >
          <Button
            disabled={props.busy}
            className="h-10 w-full gap-1.5 border-0 bg-emerald-600 text-[14px] font-semibold text-white hover:bg-emerald-700"
          >
            <CheckCircle2 className="size-4" />
            Phê duyệt
          </Button>
        </Popconfirm>
      </div>
    </div>
  );
}
