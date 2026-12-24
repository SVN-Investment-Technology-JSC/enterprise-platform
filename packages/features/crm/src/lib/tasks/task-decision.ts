import { crmTaskSubject, type CrmTask } from '@enterprise-platform/contracts-crm';
import {
  adjustmentAction,
  businessPlanAction,
  decideOrderCredit,
  errorMessage,
  getBusinessPlan,
  getQuote,
  getTender,
  listAdjustments,
  quoteAction,
  tenderPlanAction,
} from '../crm-api';

export type TaskDecision = 'approve' | 'reject';

/**
 * Ra quyết định cho một việc "Chờ tôi duyệt" ngay trên trang Việc cần xử lý, gọi đúng API duyệt của từng loại (máy chủ
 * kiểm lại quyền, phạm vi và trạng thái). Phiên bản chống ghi đè lấy từ `task.revision`; máy chủ cũ không trả thì đọc
 * chứng từ để lấy. Từ chối điều chỉnh công nợ là huỷ điều chỉnh (có lý do). Lỗi ném ra kèm câu tiếng Việt.
 */
export async function decideTask(task: CrmTask, decision: TaskDecision, comment: string): Promise<void> {
  const reason = comment.trim() || null;
  const id = task.subjectId ?? task.quoteId;
  try {
    switch (crmTaskSubject(task)) {
      case 'QUOTE': {
        const revision = task.revision ?? (await getQuote(task.quoteId, task.versionNo)).version.revision;
        await quoteAction(task.quoteId, task.versionNo, decision, { revision, reason });
        return;
      }
      case 'BUSINESS_PLAN': {
        const version = task.revision ?? (await getBusinessPlan(task.quoteId, task.versionNo))?.version;
        if (version === undefined) throw new Error('Không tìm thấy phương án kinh doanh. Tải lại trang rồi thử lại.');
        await businessPlanAction(task.quoteId, task.versionNo, decision, { version, reason });
        return;
      }
      case 'ORDER_CREDIT':
        await decideOrderCredit(task.orderId ?? id, decision, { reason });
        return;
      case 'ADJUSTMENT': {
        const revision = task.revision ?? (await adjustmentRevision(task.customerId, id));
        await adjustmentAction(id, decision === 'approve' ? 'approve' : 'cancel', { revision, reason });
        return;
      }
      case 'TENDER_PLAN': {
        const opportunityId = task.opportunityId ?? id;
        const version = task.revision ?? (await getTender(opportunityId))?.version;
        if (version === undefined) throw new Error('Không tìm thấy hồ sơ thầu. Tải lại trang rồi thử lại.');
        await tenderPlanAction(opportunityId, decision, { version, reason });
        return;
      }
      case 'CONTRACT':
      case 'ORDER':
        // Duyệt theo luồng nằm ở Quy trình: danh sách chỉ hiện nút "Duyệt trên Quy trình".
        throw new Error('Việc này duyệt trên Quy trình. Tải lại trang rồi thử lại.');
      case 'RECEIPT':
        // Lần thu bị trả lại không duyệt ở đây: người thu mở lần thu để sửa và gửi lại, hoặc huỷ.
        throw new Error('Mở lần thu để sửa và gửi lại, hoặc huỷ lần thu.');
    }
  } catch (cause) {
    throw new Error(errorMessage(cause, 'Không thực hiện được. Tải lại trang rồi thử lại.'));
  }
}

async function adjustmentRevision(customerId: string | null, id: string): Promise<number> {
  const page = await listAdjustments({ ...(customerId ? { customerId } : {}), status: 'DRAFT', limit: 100 });
  const found = page.items.find((item) => item.id === id);
  if (!found) throw new Error('Điều chỉnh công nợ không còn chờ duyệt.');
  return found.revision;
}
