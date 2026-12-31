'use client';

import type { InventoryApprovalState } from '@enterprise-platform/contracts-inventory';
import { approvalTimeline } from '../approval-queue.model';
import { formatDateTime } from '../inventory-labels';
import { useUserLabel } from '../user-names';
import { ApprovalTimeline } from './approval-timeline';

/**
 * Tình trạng duyệt của một đơn mua hoặc đề xuất vật tư: ai phải duyệt, các quyết định đã có, và (khi duyệt theo quy
 * trình) hồ sơ Quy trình đang ở bước nào. Dùng chung cho hai drawer để hai nơi hiện giống nhau.
 */
export function ApprovalProgressSection({
  approval,
  title,
  pending,
  createdAt,
  createdBy,
}: {
  readonly approval: InventoryApprovalState;
  readonly title: string;
  /** Đang Chờ duyệt: hiện hướng dẫn sang Quy trình để duyệt. */
  readonly pending: boolean;
  /** Có ngày lập thì các bước duyệt hiện thành dòng thời gian có đường nối (người gửi, từng quyết định, bước đang chờ). */
  readonly createdAt?: string;
  readonly createdBy?: string | null;
}) {
  const userLabel = useUserLabel();
  const procedure = approval.procedure;
  return (
    <section className="flex flex-col gap-2" aria-label="Tình trạng duyệt">
      <h3 className="m-0 text-sm font-bold text-slate-900">{title}</h3>
      <p className="m-0 text-sm text-slate-600">
        {approval.requirement === 'ALL' ? 'Duyệt song song: tất cả người duyệt đều phải duyệt.' : 'Một người duyệt là đủ.'}
        {approval.approverLabels.length ? ` Người duyệt: ${approval.approverLabels.join(', ')}.` : ''}
      </p>
      {procedure ? (
        <div className="flex flex-col gap-0.5 rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-sm text-sky-900">
          <span>
            Duyệt theo quy trình
            {procedure.instanceCode ? (
              <>
                {' '}
                · hồ sơ <span className="font-mono font-semibold">{procedure.instanceCode}</span>
              </>
            ) : null}
          </span>
          {procedure.currentStepName ? (
            <span>
              Bước hiện tại: {procedure.currentStepName}
              {procedure.currentAssigneeName ? `, người xử lý: ${procedure.currentAssigneeName}` : ''}
            </span>
          ) : null}
          {pending ? (
            <span>
              Người duyệt thực hiện ở{' '}
              <a className="font-semibold underline" href={`/modules/procedure#workspace/${encodeURIComponent(procedure.instanceId)}`}>
                màn Quy trình
              </a>
              ; Kho tự cập nhật kết quả khi mở lại danh sách.
            </span>
          ) : null}
          {procedure.unavailable ? <span className="text-amber-700">Chưa hỏi được Quy trình; trạng thái là lần đồng bộ trước.</span> : null}
        </div>
      ) : approval.mode === 'PROCEDURE' && pending ? (
        <p className="m-0 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
          Chưa mở được hồ sơ ở Quy trình. Bấm Gửi duyệt để thử mở lại.
        </p>
      ) : null}
      {createdAt ? (
        <ApprovalTimeline steps={approvalTimeline({ createdBy: createdBy ?? null, createdAt, approval, pending })} />
      ) : approval.approvals.length ? (
        <ul className="m-0 flex list-none flex-col gap-1 p-0 text-sm">
          {approval.approvals.map((record) => (
            <li key={`${record.userId}-${record.decidedAt}`} className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5">
              <span className={record.decision === 'APPROVED' ? 'font-semibold text-emerald-700' : 'font-semibold text-red-700'}>
                {record.decision === 'APPROVED' ? 'Đã duyệt' : 'Từ chối'}
              </span>
              <span className="text-slate-800">{userLabel(record.userId)}</span>
              <span className="text-slate-500">{formatDateTime(record.decidedAt)}</span>
              {record.note ? <span className="text-slate-600">· {record.note}</span> : null}
            </li>
          ))}
        </ul>
      ) : procedure ? null : (
        <p className="m-0 text-sm text-slate-500">Chưa có người duyệt.</p>
      )}
    </section>
  );
}
