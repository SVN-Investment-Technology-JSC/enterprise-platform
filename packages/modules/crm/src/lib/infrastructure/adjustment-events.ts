import {
  ADJUSTMENT_DIRECTION_LABELS,
  CRM_ADJUSTMENT_APPROVER_PERMISSIONS,
  CRM_RECEIVABLE_ADJUSTMENT_APPROVAL_REQUESTED,
  CRM_RECEIVABLE_ADJUSTMENT_APPROVED,
  CRM_RECEIVABLE_ADJUSTMENT_CANCELLED,
  crmTaskDeepLink,
  receivableDeepLink,
  type AdjustmentDirection,
  type CrmReceivableAdjustmentEventPayload,
} from '@enterprise-platform/contracts-crm';
import { formatVnd } from '../domain/receivables.js';
import type { CrmSqlClient } from './audit-log.js';
import { writeCrmOutbox } from './crm-outbox.js';

export type AdjustmentEventType =
  | typeof CRM_RECEIVABLE_ADJUSTMENT_APPROVAL_REQUESTED
  | typeof CRM_RECEIVABLE_ADJUSTMENT_APPROVED
  | typeof CRM_RECEIVABLE_ADJUSTMENT_CANCELLED;

const clean = (value: string | null | undefined): string | null => (value?.trim() ? value.trim() : null);

/**
 * Ghi sự kiện của điều chỉnh công nợ vào outbox (transaction của bên gọi, đọc lại dòng vừa ghi):
 * - chờ duyệt: báo người giữ quyền duyệt (`CRM_ADJUSTMENT_APPROVER_PERMISSIONS`, giải lúc gửi), trừ người lập (`actorUserId`);
 * - đã duyệt, đã huỷ: báo người lập và người phụ trách khách, trừ người thao tác; huỷ kèm lý do.
 */
export async function writeAdjustmentEvent(
  client: CrmSqlClient,
  tenantId: string,
  type: AdjustmentEventType,
  adjustmentId: string,
  detail: { readonly actorUserId: string | null; readonly actorName?: string | null; readonly cancelReason?: string | null },
): Promise<void> {
  const row = (
    await client.query<{
      id: string;
      code: string;
      customer_id: string;
      direction: AdjustmentDirection;
      amount: string;
      reason: string;
      created_by: string;
      customer_code: string;
      customer_name: string;
      owner_user_id: string | null;
    }>(
      `SELECT d.id, d.code, d.customer_id, d.direction, d.amount, d.reason, d.created_by,
              c.code AS customer_code, c.name AS customer_name, c.owner_user_id
         FROM crm_schema.receivable_adjustments d JOIN crm_schema.customers c ON c.id = d.customer_id
        WHERE d.id = $1`,
      [adjustmentId],
    )
  ).rows[0];
  if (!row) throw new Error(`crm_schema.receivable_adjustments ${adjustmentId} not found while writing outbox event.`);
  const amount = Number(row.amount);
  const actor = clean(detail.actorName);
  const cancelReason = clean(detail.cancelReason);
  const what = `${ADJUSTMENT_DIRECTION_LABELS[row.direction].toLocaleLowerCase('vi-VN')} ${formatVnd(amount)} đ (${row.code})`;
  const customer = `khách ${row.customer_code} - ${row.customer_name}`;
  const summary =
    type === CRM_RECEIVABLE_ADJUSTMENT_APPROVAL_REQUESTED
      ? `${actor ?? 'Có người'} đề nghị ${what} cho ${customer}. Lý do: ${row.reason}`
      : type === CRM_RECEIVABLE_ADJUSTMENT_APPROVED
        ? `${actor ?? 'Quản lý bán hàng'} đã duyệt ${what} cho ${customer}; công nợ đã được ghi sổ. Lý do điều chỉnh: ${row.reason}`
        : `${actor ?? 'Người có quyền'} đã huỷ đề nghị ${what} cho ${customer}${cancelReason ? `. Lý do huỷ: ${cancelReason}` : ''}`;
  const recipients =
    type === CRM_RECEIVABLE_ADJUSTMENT_APPROVAL_REQUESTED
      ? undefined
      : [...new Set([row.created_by, row.owner_user_id].filter((id): id is string => !!id))].filter((id) => id !== detail.actorUserId);
  const payload: CrmReceivableAdjustmentEventPayload = {
    adjustmentId: row.id,
    adjustmentCode: row.code,
    customerId: row.customer_id,
    customerCode: row.customer_code,
    direction: row.direction,
    amount,
    reason: row.reason,
    cancelReason,
    actorUserId: detail.actorUserId,
    actorName: actor,
    ...(recipients ? { recipientUserIds: recipients } : { approvalPermissions: [...CRM_ADJUSTMENT_APPROVER_PERMISSIONS] }),
    summary: summary.slice(0, 500),
    // Chờ duyệt mở "Việc cần xử lý" và chỉ sẵn đúng điều chỉnh này (duyệt ngay tại đó); đã duyệt/huỷ mở sổ công nợ.
    deepLink: type === CRM_RECEIVABLE_ADJUSTMENT_APPROVAL_REQUESTED ? crmTaskDeepLink(row.id) : receivableDeepLink(row.customer_id),
  };
  await writeCrmOutbox(client, tenantId, { type, aggregateType: 'crm-receivable-adjustment', aggregateId: row.id, payload });
}
