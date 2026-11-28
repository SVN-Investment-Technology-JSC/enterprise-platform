import {
  CRM_DELIVERY_RETURN_CANCELLED,
  CRM_DELIVERY_RETURN_PENDING_WAREHOUSE,
  CRM_DELIVERY_RETURN_REQUESTED,
  INVENTORY_SALES_REQUESTS_DEEP_LINK,
  CRM_DELIVERY_RETURNED,
  salesOrderDeepLink,
  type CrmDeliveryReturnPayload,
} from '@enterprise-platform/contracts-crm';
import { deliveryReturnIdempotencyKey } from '../domain/sales-order.js';
import { writeAuditLog, type CrmSqlClient } from './audit-log.js';
import { writeCrmOutbox } from './crm-outbox.js';

/**
 * Nhập trả hàng của đợt đã xuất kho khi đơn bán bị huỷ (Kho lập phiếu nhập trả nháp, thủ kho ghi sổ hoặc huỷ). Các hàm
 * ghi trong transaction của bên gọi; bên gọi đã khoá đơn (cùng thứ tự khoá đơn rồi đợt như `applyStockIssued`).
 *
 * File này không import store đơn bán (store gọi `requestDeliveryReturn` khi huỷ đơn), nên thực thể nhật ký ghi thẳng.
 */

/** Thao tác yêu cầu Kho lập phiếu nhập trả nháp theo chứng từ xuất của đợt (`POST v1/internal/issue-requests/:id/return`). */
export const DELIVERY_RETURN_OPERATION = 'issue-return.create';

/** Nhật ký đơn (thực thể `sales_order`, như `SALES_ORDER_AUDIT_ENTITY`). */
const ORDER_ENTITY = 'sales_order';

/** Thao tác trên nhật ký đơn (metadata `deliveryId`). */
export const RETURN_REQUESTED_ACTION = 'return-requested';
export const RETURN_DRAFTED_ACTION = 'return-drafted';
export const DELIVERY_RETURNED_ACTION = 'delivery-returned';
export const RETURN_CANCELLED_ACTION = 'return-cancelled';
export const RETURN_SETTLED_ACTION = 'return-settled';

/** Payload của lệnh `issue-return.create`. */
export interface DeliveryReturnRequestPayload {
  readonly deliveryId: string;
  /** Chứng từ xuất gốc. */
  readonly documentId: string;
  readonly attempt: number;
  readonly idempotencyKey: string;
  readonly reason: string;
  readonly actorUserId: string | null;
}

interface DeliveryReturnRow {
  id: string;
  code: string;
  order_id: string;
  order_code: string;
  owner_user_id: string;
  issue_document_id: string | null;
  issue_document_code: string | null;
  return_status: 'REQUESTED' | 'POSTED' | 'CANCELLED' | null;
  return_attempt: number;
  return_document_id: string | null;
  return_document_code: string | null;
}

/** Đợt cùng đơn và trạng thái nhập trả, khoá `FOR UPDATE` dòng đợt. */
export async function lockDeliveryReturn(client: CrmSqlClient, deliveryId: string): Promise<DeliveryReturnRow | undefined> {
  return (
    await client.query<DeliveryReturnRow>(
      `SELECT d.id, d.code, d.order_id, o.code AS order_code, o.owner_user_id, d.issue_document_id, d.issue_document_code,
              d.return_status, d.return_attempt, d.return_document_id, d.return_document_code
         FROM crm_schema.delivery_plans d
         JOIN crm_schema.sales_orders o ON o.id = d.order_id
        WHERE d.id = $1
        FOR UPDATE OF d`,
      [deliveryId],
    )
  ).rows[0];
}

/** Khoá đơn của một đợt (trước khi khoá đợt, như các handler sự kiện Kho). Không có đợt thì `undefined`. */
export async function lockOrderOfDelivery(client: CrmSqlClient, deliveryId: string): Promise<string | undefined> {
  const found = await client.query<{ order_id: string }>(`SELECT order_id FROM crm_schema.delivery_plans WHERE id = $1`, [deliveryId]);
  const orderId = found.rows[0]?.order_id;
  if (!orderId) return undefined;
  await client.query(`SELECT code, status, revision, owner_user_id FROM crm_schema.sales_orders WHERE id = $1 FOR UPDATE`, [orderId]);
  return orderId;
}

/** Số hàng kho còn ở phía khách của đợt (đã giao, chưa nhập trả). */
async function returnableQuantity(client: CrmSqlClient, deliveryId: string): Promise<number> {
  const result = await client.query<{ quantity: string | null }>(
    `SELECT COALESCE(sum(dl.delivered_quantity), 0) AS quantity
       FROM crm_schema.delivery_lines dl
       JOIN crm_schema.sales_order_lines l ON l.id = dl.order_line_id
      WHERE dl.delivery_id = $1 AND l.material_kind <> 'SERVICE'`,
    [deliveryId],
  );
  return Math.round(Number(result.rows[0]?.quantity ?? 0) * 1000) / 1000;
}

/**
 * Xếp lệnh yêu cầu Kho lập phiếu nhập trả nháp cho một đợt (huỷ đơn có đợt đã xuất, Kho ghi sổ xuất cho đơn hay đợt
 * đã huỷ, quản lý yêu cầu nhập trả lại): đợt sang Chờ nhập trả, ghi nhật ký đơn. Lần yêu cầu tăng khi đợt đã từng nhập
 * trả hoặc Kho đã huỷ phiếu trước, để Kho lập phiếu mới thay vì trả phiếu cũ (khoá `crm-delivery-return:<id>[:lần]`).
 * Đợt đang chờ nhập trả, hoặc chưa có chứng từ xuất, thì không làm gì (`false`). Không tăng `revision` của đơn.
 */
export async function requestDeliveryReturn(
  client: CrmSqlClient,
  input: {
    readonly deliveryId: string;
    /** Chứng từ xuất cần nhập trả; bỏ trống là chứng từ xuất của đợt. */
    readonly documentId?: string | null;
    readonly reason: string;
    readonly actorId: string | null;
  },
): Promise<boolean> {
  const row = await lockDeliveryReturn(client, input.deliveryId);
  const documentId = input.documentId ?? row?.issue_document_id ?? null;
  if (!row || !documentId || row.return_status === 'REQUESTED') return false;
  const attempt = row.return_status ? row.return_attempt + 1 : row.return_attempt;
  const idempotencyKey = deliveryReturnIdempotencyKey(row.id, attempt);
  await client.query(
    `UPDATE crm_schema.delivery_plans
        SET return_status = 'REQUESTED', return_requested_at = now(), return_attempt = $2, return_document_id = NULL,
            return_document_code = NULL, updated_at = now()
      WHERE id = $1`,
    [row.id, attempt],
  );
  const payload: DeliveryReturnRequestPayload = {
    deliveryId: row.id,
    documentId,
    attempt,
    idempotencyKey,
    reason: input.reason.slice(0, 500),
    actorUserId: input.actorId,
  };
  await client.query(
    `INSERT INTO crm_schema.integration_requests (target, operation, idempotency_key, payload)
     VALUES ('inventory', $1, $2, $3::jsonb)
     ON CONFLICT (idempotency_key) DO NOTHING`,
    [DELIVERY_RETURN_OPERATION, idempotencyKey, JSON.stringify(payload)],
  );
  await writeAuditLog(client, {
    entityType: ORDER_ENTITY,
    entityId: row.order_id,
    action: RETURN_REQUESTED_ACTION,
    actorId: input.actorId,
    reason: `Yêu cầu Kho nhập trả hàng đợt ${row.code} theo chứng từ ${row.issue_document_code ?? documentId}.`,
    metadata: {
      code: row.order_code,
      deliveryId: row.id,
      deliveryCode: row.code,
      documentId,
      documentCode: row.issue_document_code,
      attempt,
    },
  });
  return true;
}

/**
 * Kho đã lập phiếu nhập trả cho lần yêu cầu `attempt`: ghi mã phiếu lên đợt, nhật ký, báo người phụ trách đơn
 * (`crm.delivery.return-requested`). Kho trả phiếu đã huỷ (gọi lại sau khi thủ kho huỷ) thì đợt sang Kho huỷ phiếu nhập
 * trả. Lần yêu cầu cũ, đợt không còn chờ, phiếu đã ghi nhận: không làm gì. Gọi trong transaction đã khoá đơn.
 */
export async function recordDeliveryReturnDraft(
  client: CrmSqlClient,
  tenantId: string,
  input: {
    readonly deliveryId: string;
    readonly attempt: number;
    readonly documentId: string;
    readonly documentCode: string;
    readonly status: string;
    readonly actorId: string | null;
  },
): Promise<boolean> {
  const row = await lockDeliveryReturn(client, input.deliveryId);
  if (!row || row.return_attempt !== input.attempt || row.return_status !== 'REQUESTED') return false;
  if (row.return_document_id && row.return_document_id.toLowerCase() !== input.documentId.toLowerCase()) return false;
  if (input.status === 'CANCELLED') {
    await client.query(
      `UPDATE crm_schema.delivery_plans SET return_document_id = $2, return_document_code = $3 WHERE id = $1`,
      [row.id, input.documentId, input.documentCode],
    );
    return markDeliveryReturnCancelled(client, tenantId, {
      deliveryId: row.id,
      documentId: input.documentId,
      documentCode: input.documentCode,
      actorId: null,
      reason: null,
    });
  }
  if (row.return_document_id) return false;
  await client.query(
    `UPDATE crm_schema.delivery_plans SET return_document_id = $2, return_document_code = $3, updated_at = now() WHERE id = $1`,
    [row.id, input.documentId, input.documentCode],
  );
  const quantity = await returnableQuantity(client, row.id);
  await writeAuditLog(client, {
    entityType: ORDER_ENTITY,
    entityId: row.order_id,
    action: RETURN_DRAFTED_ACTION,
    actorId: input.actorId,
    reason: `Kho đã lập phiếu nhập trả nháp ${input.documentCode} cho đợt ${row.code}; chờ thủ kho ghi sổ.`,
    metadata: { code: row.order_code, deliveryId: row.id, deliveryCode: row.code, documentId: input.documentId, documentCode: input.documentCode },
  });
  await writeDeliveryReturnEvent(client, tenantId, CRM_DELIVERY_RETURN_REQUESTED, row, {
    returnDocumentId: input.documentId,
    returnDocumentCode: input.documentCode,
    quantity,
    actorId: input.actorId,
    summary: `Đã yêu cầu Kho nhập trả hàng đợt ${row.code} của đơn ${row.order_code} (đã huỷ): phiếu nhập trả nháp ${input.documentCode}, chờ thủ kho ghi sổ.`,
  });
  // Báo thủ kho trong cùng transaction: có phiếu nhập trả nháp cần ghi sổ khi hàng về (link sang màn Kho).
  await writeDeliveryReturnEvent(
    client,
    tenantId,
    CRM_DELIVERY_RETURN_PENDING_WAREHOUSE,
    row,
    {
      returnDocumentId: input.documentId,
      returnDocumentCode: input.documentCode,
      quantity,
      actorId: input.actorId,
      summary: `Phiếu nhập trả nháp ${input.documentCode} (hàng đợt ${row.code}, đơn bán ${row.order_code} đã huỷ, chứng từ xuất ${row.issue_document_code ?? ''}) chờ ghi sổ khi hàng về kho.`,
    },
    { recipientUserIds: [], deepLink: INVENTORY_SALES_REQUESTS_DEEP_LINK },
  );
  return true;
}

/**
 * Kho không lập được phiếu nhập trả và không cần thử lại (đã trả hết, chứng từ xuất đã bị đảo, chưa ghi sổ, không còn
 * chứng từ): bỏ trạng thái chờ nhập trả của lần yêu cầu đó (lần sau dùng khoá mới), ghi nhật ký lý do của Kho. Sự kiện
 * nhập trả hay đảo chứng từ của Kho (nếu có) cập nhật đợt như thường.
 */
export async function settleDeliveryReturnRequest(
  client: CrmSqlClient,
  input: { readonly deliveryId: string; readonly attempt: number; readonly code: string; readonly message: string },
): Promise<boolean> {
  const row = await lockDeliveryReturn(client, input.deliveryId);
  if (!row || row.return_attempt !== input.attempt || row.return_status !== 'REQUESTED' || row.return_document_id) return false;
  await client.query(
    `UPDATE crm_schema.delivery_plans
        SET return_status = NULL, return_requested_at = NULL, return_attempt = return_attempt + 1, updated_at = now()
      WHERE id = $1`,
    [row.id],
  );
  await writeAuditLog(client, {
    entityType: ORDER_ENTITY,
    entityId: row.order_id,
    action: RETURN_SETTLED_ACTION,
    actorId: null,
    reason: `Kho không lập phiếu nhập trả cho đợt ${row.code}: ${input.message}`.slice(0, 2000),
    metadata: { code: row.order_code, deliveryId: row.id, deliveryCode: row.code, inventoryCode: input.code },
  });
  return true;
}

/**
 * Thủ kho huỷ phiếu nhập trả nháp của đợt (đúng phiếu đang chờ): đợt sang Kho huỷ phiếu nhập trả, hàng vẫn ở phía
 * khách nên số đã giao, công nợ giữ nguyên; nhật ký, báo người phụ trách đơn. Phiếu khác, đợt không còn chờ: bỏ qua.
 */
export async function markDeliveryReturnCancelled(
  client: CrmSqlClient,
  tenantId: string,
  input: {
    readonly deliveryId: string;
    readonly documentId: string;
    readonly documentCode: string | null;
    readonly actorId: string | null;
    readonly reason: string | null;
  },
): Promise<boolean> {
  const row = await lockDeliveryReturn(client, input.deliveryId);
  if (!row || row.return_status !== 'REQUESTED' || row.return_document_id?.toLowerCase() !== input.documentId.toLowerCase()) return false;
  await client.query(`UPDATE crm_schema.delivery_plans SET return_status = 'CANCELLED', updated_at = now() WHERE id = $1`, [row.id]);
  const code = input.documentCode ?? row.return_document_code;
  await writeAuditLog(client, {
    entityType: ORDER_ENTITY,
    entityId: row.order_id,
    action: RETURN_CANCELLED_ACTION,
    actorId: input.actorId,
    reason: `Kho đã huỷ phiếu nhập trả ${code ?? ''} của đợt ${row.code}${input.reason ? `: ${input.reason.slice(0, 500)}` : ''}; hàng vẫn ở phía khách, công nợ giữ nguyên.`,
    metadata: { code: row.order_code, deliveryId: row.id, deliveryCode: row.code, documentId: input.documentId, documentCode: code },
  });
  await writeDeliveryReturnEvent(client, tenantId, CRM_DELIVERY_RETURN_CANCELLED, row, {
    returnDocumentId: input.documentId,
    returnDocumentCode: code,
    quantity: await returnableQuantity(client, row.id),
    actorId: input.actorId,
    summary: `Kho đã huỷ phiếu nhập trả ${code ?? ''} của đợt ${row.code} (đơn ${row.order_code}); hàng chưa về kho. Yêu cầu nhập trả lại nếu cần.`,
  });
  return true;
}

/**
 * Kho đã ghi sổ phiếu nhập trả của đợt: trạng thái nhập trả Đã nhập trả, mã phiếu; báo người phụ trách đơn
 * (`crm.delivery.returned`). Số đã giao, công nợ do bên gọi áp. Gọi trong transaction đã khoá đơn, đợt.
 */
export async function markDeliveryReturned(
  client: CrmSqlClient,
  tenantId: string,
  input: {
    readonly deliveryId: string;
    readonly documentId: string;
    readonly documentCode: string | null;
    readonly quantity: number;
    readonly fullyReturned: boolean;
    readonly actorId: string | null;
  },
): Promise<void> {
  const row = await lockDeliveryReturn(client, input.deliveryId);
  if (!row) return;
  await client.query(
    `UPDATE crm_schema.delivery_plans
        SET return_status = 'POSTED', return_document_id = $2, return_document_code = COALESCE($3, return_document_code), updated_at = now()
      WHERE id = $1`,
    [row.id, input.documentId, input.documentCode],
  );
  const code = input.documentCode ?? row.return_document_code;
  await writeDeliveryReturnEvent(client, tenantId, CRM_DELIVERY_RETURNED, row, {
    returnDocumentId: input.documentId,
    returnDocumentCode: code,
    quantity: input.quantity,
    actorId: input.actorId,
    summary: input.fullyReturned
      ? `Kho đã nhập trả đủ hàng đợt ${row.code} của đơn ${row.order_code} (phiếu ${code ?? ''}).`
      : `Kho đã nhập trả một phần hàng đợt ${row.code} của đơn ${row.order_code} (phiếu ${code ?? ''}); còn hàng chưa trả, yêu cầu nhập trả phần còn lại nếu cần.`,
  });
}

async function writeDeliveryReturnEvent(
  client: CrmSqlClient,
  tenantId: string,
  type: string,
  row: DeliveryReturnRow,
  input: {
    readonly returnDocumentId: string;
    readonly returnDocumentCode: string | null;
    readonly quantity: number | null;
    readonly actorId: string | null;
    readonly summary: string;
  },
  override?: Pick<CrmDeliveryReturnPayload, 'recipientUserIds' | 'deepLink'>,
): Promise<void> {
  const payload: CrmDeliveryReturnPayload = {
    orderId: row.order_id,
    orderCode: row.order_code,
    deliveryId: row.id,
    deliveryCode: row.code,
    issueDocumentId: row.issue_document_id,
    issueDocumentCode: row.issue_document_code,
    returnDocumentId: input.returnDocumentId,
    returnDocumentCode: input.returnDocumentCode,
    quantity: input.quantity,
    ownerUserId: row.owner_user_id,
    actorUserId: input.actorId,
    recipientUserIds: [row.owner_user_id],
    summary: input.summary,
    deepLink: salesOrderDeepLink(row.order_id),
    ...override,
  };
  await writeCrmOutbox(client, tenantId, { type, aggregateType: 'crm-delivery', aggregateId: row.id, payload });
}
