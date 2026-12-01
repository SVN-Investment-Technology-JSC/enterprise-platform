'use client';

import { useEffect, useRef, useState } from 'react';
import { Check, MessageSquarePlus, PencilLine, X } from 'lucide-react';
import { Popconfirm } from '@enterprise-platform/shared-ui';
import { Button } from '../button';

export interface ApprovalActionBarProps {
  /** Đơn đang chọn (đổi đơn thì xoá ý kiến đang gõ và thu gọn ô ý kiến). */
  rowKey: string;
  busy: boolean;
  /** Loại đơn sửa được (giải trình công, làm thêm giờ, công tác, nghỉ phép, đổi ca). */
  canRevise: boolean;
  /** Duyệt đơn, kèm ý kiến (có thể rỗng). Ném lỗi thì giữ ý kiến đang gõ. */
  onApprove: (note: string) => Promise<void>;
  /** Mở hộp thoại từ chối, điền sẵn ý kiến đang gõ; lý do bắt buộc được hỏi ở hộp thoại. */
  onReject: (note: string) => void;
  onRevise: () => void;
  /** Báo có ý kiến đang gõ dở (để hộp thoại chi tiết hỏi lại trước khi đóng). */
  onDirtyChange?: (dirty: boolean) => void;
}

/**
 * Thanh thao tác dính đáy panel chi tiết của đơn ĐANG CHỜ người dùng duyệt: Từ chối, Chỉnh sửa, Duyệt luôn thấy được. Ô ý
 * kiến thu gọn thành nút "Thêm ý kiến", bấm mới mở rộng. Từ chối kết thúc đơn nên cần lý do: hộp thoại từ chối hỏi lý do.
 */
export function ApprovalActionBar(props: ApprovalActionBarProps) {
  const [note, setNote] = useState('');
  const [open, setOpen] = useState(false);
  const boxRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    setNote('');
    setOpen(false);
  }, [props.rowKey]);
  const dirty = note.trim().length > 0;
  const report = props.onDirtyChange;
  useEffect(() => {
    report?.(dirty);
    return () => report?.(false);
  }, [dirty, report]);
  useEffect(() => {
    if (open) boxRef.current?.focus();
  }, [open]);
  const approve = async () => {
    try {
      await props.onApprove(note.trim());
      setNote('');
      setOpen(false);
    } catch {
      /* lỗi do màn hình cha hiển thị; giữ nguyên ý kiến đang gõ */
    }
  };

  return (
    <div className="space-y-2.5" data-testid="approval-action-bar">
      {open ? (
        <textarea
          ref={boxRef}
          aria-label="Ý kiến xử lý"
          rows={2}
          maxLength={2000}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="Ý kiến gửi kèm khi duyệt hoặc từ chối"
          className="w-full resize-none rounded-lg border border-slate-200 px-2.5 py-1.5 text-[14px] outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-100"
        />
      ) : (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="inline-flex items-center gap-1.5 text-[14px] font-semibold text-blue-700 hover:underline"
        >
          <MessageSquarePlus className="size-4" aria-hidden="true" />
          {note.trim() ? 'Sửa ý kiến' : 'Thêm ý kiến'}
        </button>
      )}
      <div className="grid grid-cols-[1fr_1fr_1.4fr] gap-2">
        <Button
          variant="outline"
          disabled={props.busy}
          title="Từ chối kết thúc đơn; cần nhập lý do"
          onClick={() => props.onReject(note.trim())}
          className="h-12 w-full gap-1.5 border-slate-300 text-[15px] font-semibold text-slate-700 hover:border-rose-300 hover:bg-rose-50 hover:text-rose-700 sm:h-11"
        >
          <X className="size-4" />
          Từ chối
        </Button>
        <Button
          variant="outline"
          disabled={props.busy || !props.canRevise}
          title={
            props.canRevise
              ? 'Sửa thông tin sai của đơn rồi lưu hoặc duyệt luôn'
              : 'Loại đơn này chưa sửa trực tiếp được; hãy nhắn người nộp ở mục trao đổi'
          }
          onClick={props.onRevise}
          className="h-12 w-full gap-1.5 border-slate-300 text-[15px] font-semibold text-slate-700 sm:h-11"
        >
          <PencilLine className="size-4" />
          Chỉnh sửa
        </Button>
        <Popconfirm
          title="Duyệt đơn này?"
          description="Kết quả được áp dụng vào công, phép, lương tương ứng."
          okText="Duyệt"
          cancelText="Quay lại"
          okType="primary"
          disabled={props.busy}
          onConfirm={approve}
        >
          <Button
            disabled={props.busy}
            className="h-12 w-full gap-1.5 border-0 bg-blue-600 text-[15px] font-semibold text-white hover:bg-blue-700 sm:h-11"
          >
            <Check className="size-4" />
            Duyệt
          </Button>
        </Popconfirm>
      </div>
    </div>
  );
}
