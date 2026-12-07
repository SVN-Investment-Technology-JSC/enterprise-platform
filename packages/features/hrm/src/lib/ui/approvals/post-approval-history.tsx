'use client';

import { useEffect, useState } from 'react';
import { History } from 'lucide-react';
import type { HrmPostApprovalEditRecord } from '@enterprise-platform/contracts-hrm';
import { postApprovalHistory } from '../../hrm-post-approval-api';
import { dateTimeVn } from '../../post-approval-edit-model';

/**
 * "Đã chỉnh sửa sau duyệt": dòng thời gian các lần người có thẩm quyền chỉnh sửa đơn đã duyệt (mới nhất trước). Mỗi lần có
 * người sửa, thời điểm, căn cứ thẩm quyền, lý do; mở ra xem từng trường cũ → mới và hậu quả đã tính lại. Không có lần nào thì
 * không hiện gì. Ai xem được đơn thì xem được lịch sử (máy chủ kiểm quyền).
 */
export function PostApprovalHistory({
  kind,
  requestId,
  refreshKey = 0,
}: {
  kind: string;
  requestId: string;
  refreshKey?: number;
}) {
  const [edits, setEdits] = useState<HrmPostApprovalEditRecord[]>([]);
  useEffect(() => {
    let active = true;
    postApprovalHistory(kind, requestId)
      .then((res) => active && setEdits([...res.data.edits]))
      // Chưa có quyền xem hoặc tenant chưa cập nhật: không chặn màn chi tiết, chỉ bỏ phần lịch sử.
      .catch(() => active && setEdits([]));
    return () => {
      active = false;
    };
  }, [kind, requestId, refreshKey]);

  if (!edits.length) return null;
  return (
    <section aria-label="Lịch sử điều chỉnh" data-testid="post-approval-history">
      <h3 className="mb-3 flex items-center gap-1.5 text-[15px] font-bold text-slate-900">
        <History className="size-4 text-indigo-700" />
        Đã chỉnh sửa sau duyệt ({edits.length})
      </h3>
      <ol className="space-y-2">
        {edits.map((edit) => (
          <li key={edit.id} className="rounded-xl border border-indigo-100 bg-indigo-50/40 px-3 py-2.5">
            <details>
              <summary className="cursor-pointer list-none">
                <span className="block text-[14px] font-semibold text-slate-900">
                  Lần {edit.editNo} · {edit.actorName}
                  <span className="ml-2 text-[13px] font-normal text-slate-500">{dateTimeVn(edit.createdAt)}</span>
                </span>
                <span className="block text-[13px] text-slate-500">{edit.actorBasisLabel}</span>
                <span className="mt-1 block whitespace-pre-wrap break-words text-[14px] text-slate-800">
                  <b>Lý do:</b> {edit.reason}
                </span>
              </summary>
              <div className="mt-2 space-y-2 border-t border-indigo-100 pt-2 text-[14px]">
                <ul className="space-y-1" aria-label="Các trường đã đổi">
                  {edit.changes.map((change) => (
                    <li key={change.field} className="break-words">
                      <span className="font-semibold text-slate-700">{change.label}:</span>{' '}
                      <span className="text-slate-500 line-through">{change.before}</span>{' '}
                      <span aria-hidden="true">→</span> <span className="font-medium text-slate-900">{change.after}</span>
                    </li>
                  ))}
                </ul>
                {edit.consequences.length ? (
                  <div>
                    <p className="text-[13px] font-semibold text-slate-600">Hậu quả đã tính lại</p>
                    <ul className="list-disc space-y-0.5 pl-5 text-slate-700">
                      {edit.consequences.map((c, i) => (
                        <li key={`${c.code}-${i}`} className="break-words">
                          <span className="font-medium">{c.label}:</span> {c.detail}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </div>
            </details>
          </li>
        ))}
      </ol>
    </section>
  );
}
