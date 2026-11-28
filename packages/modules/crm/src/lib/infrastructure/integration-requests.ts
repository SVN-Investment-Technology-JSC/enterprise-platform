import type { IntegrationDispatcher, InventoryClient } from '../application/fulfillment.port.js';
import type { FinanceClient, FinanceReceiptVoucherRequest } from '../application/receivable-store.port.js';
import { CrmError } from '../domain/crm.error.js';
import { CRM_RECEIPT_VOUCHER_FAILED } from '@enterprise-platform/contracts-crm';
import type { CrmSqlClient } from './audit-log.js';
import type { CrmDatabase } from './crm.database.js';
import {
  DELIVERY_RETURN_OPERATION,
  lockOrderOfDelivery,
  recordDeliveryReturnDraft,
  requestDeliveryReturn,
  settleDeliveryReturnRequest,
  type DeliveryReturnRequestPayload,
} from './delivery-returns.js';
import { writeReceiptEvent } from './receipt-events.js';

/** Thao tác nhả giữ hàng ở Kho. */
export const RESERVATION_RELEASE_OPERATION = 'reservation.release';
/** Số lần thử tối đa trước khi bỏ một lệnh (lỗi hạ tầng). */
export const INTEGRATION_MAX_ATTEMPTS = 30;
/** Một tiến trình giữ lệnh tối đa chừng này giây khi đang gửi. */
const LEASE_SECONDS = 30;

/**
 * Xếp lệnh nhả phần giữ hàng ở Kho, trong transaction đang huỷ đơn hay hợp đồng
 * (mẫu "lưu yêu cầu cùng transaction, worker gửi và thử lại" của mục 3.1 kế
 * hoạch). Khoá `crm-release:<mã giữ hàng>`: xếp hai lần vẫn một lệnh; nhả ở Kho
 * cũng idempotent theo trạng thái.
 */
export async function enqueueReservationRelease(client: CrmSqlClient, reservationCode: string, reason: string): Promise<void> {
  await client.query(
    `INSERT INTO crm_schema.integration_requests (target, operation, idempotency_key, payload)
     VALUES ('inventory', $1, $2, $3::jsonb)
     ON CONFLICT (idempotency_key) DO NOTHING`,
    [RESERVATION_RELEASE_OPERATION, `crm-release:${reservationCode}`, JSON.stringify({ reservationCode, reason })],
  );
}

/** Thao tác huỷ chứng từ xuất nháp ở Kho của một đợt giao (huỷ đơn bán khi đợt đã yêu cầu xuất). */
export const ISSUE_REQUEST_CANCEL_OPERATION = 'issue-request.cancel';

interface IssueRequestCancelPayload {
  readonly documentId: string;
  readonly deliveryId: string;
  readonly reason: string;
  readonly actorUserId: string | null;
}

/**
 * Xếp lệnh huỷ chứng từ xuất nháp ở Kho, trong transaction huỷ đơn. Khoá `crm-issue-cancel:<id chứng từ>`: xếp hai
 * lần vẫn một lệnh; Kho huỷ cũng idempotent (chứng từ đã huỷ trả lại như cũ).
 */
export async function enqueueIssueRequestCancel(client: CrmSqlClient, payload: IssueRequestCancelPayload): Promise<void> {
  await client.query(
    `INSERT INTO crm_schema.integration_requests (target, operation, idempotency_key, payload)
     VALUES ('inventory', $1, $2, $3::jsonb)
     ON CONFLICT (idempotency_key) DO NOTHING`,
    [ISSUE_REQUEST_CANCEL_OPERATION, `crm-issue-cancel:${payload.documentId}`, JSON.stringify(payload)],
  );
}

/**
 * Kho trả lời lệnh huỷ mà không còn gì để huỷ: chứng từ đã ghi sổ (xếp thêm lệnh nhập trả; sự kiện xuất kho xử lý
 * tiếp, đơn đã huỷ thì không ghi công nợ) hoặc không có chứng từ. Lệnh coi như xong, không thử lại.
 */
const ISSUE_CANCEL_SETTLED = new Set(['ISSUE_REQUEST_POSTED', 'STOCK_DOCUMENT_NOT_FOUND']);

/**
 * Kho trả lời lệnh nhập trả mà không lập phiếu và thử lại cũng vậy: đã trả hết (`NOTHING_TO_RETURN`), chứng từ xuất đã
 * bị đảo, chưa ghi sổ, không còn chứng từ. Lệnh coi như xong; đợt bỏ trạng thái chờ nhập trả (`settleDeliveryReturnRequest`).
 */
const RETURN_SETTLED = new Set(['NOTHING_TO_RETURN', 'STOCK_DOCUMENT_ALREADY_REVERSED', 'ISSUE_REQUEST_NOT_POSTED', 'STOCK_DOCUMENT_NOT_FOUND']);

/** Thao tác tạo phiếu thu có nguồn ở Tài chính cho một lần thu (T5-06). */
export const RECEIPT_VOUCHER_OPERATION = 'voucher-source.create';

interface ReceiptVoucherPayload {
  readonly receiptId: string;
  readonly request: FinanceReceiptVoucherRequest;
}

/**
 * Xếp lệnh tạo phiếu thu ở Tài chính trong transaction ghi lần thu. Khoá của
 * lệnh cũng là khoá chống lặp gửi Tài chính (`crm-receipt:<id>`, gửi lại thêm số
 * lần), nên Tài chính tắt rồi bật lại vẫn chỉ có một phiếu (TC-INT-08).
 */
export async function enqueueReceiptVoucher(client: CrmSqlClient, receiptId: string, request: FinanceReceiptVoucherRequest): Promise<void> {
  const payload: ReceiptVoucherPayload = { receiptId, request };
  await client.query(
    `INSERT INTO crm_schema.integration_requests (target, operation, idempotency_key, payload)
     VALUES ('finance', $1, $2, $3::jsonb)
     ON CONFLICT (idempotency_key) DO NOTHING`,
    [RECEIPT_VOUCHER_OPERATION, request.idempotencyKey, JSON.stringify(payload)],
  );
}

/** Thao tác huỷ phiếu thu nháp ở Tài chính khi lần thu bị huỷ (T5-15). */
export const RECEIPT_VOUCHER_CANCEL_OPERATION = 'voucher-source.cancel';

interface ReceiptVoucherCancelPayload {
  readonly receiptId: string;
  readonly reason: string;
}

/**
 * Xếp lệnh huỷ phiếu thu nháp ở Tài chính trong transaction huỷ lần thu. Khoá
 * `crm-receipt-cancel:<id>`: huỷ một lần thu chỉ một lệnh; Tài chính huỷ cũng
 * idempotent (phiếu đã huỷ trả lại trạng thái).
 */
export async function enqueueReceiptVoucherCancel(client: CrmSqlClient, receiptId: string, reason: string): Promise<void> {
  const payload: ReceiptVoucherCancelPayload = { receiptId, reason };
  await client.query(
    `INSERT INTO crm_schema.integration_requests (target, operation, idempotency_key, payload)
     VALUES ('finance', $1, $2, $3::jsonb)
     ON CONFLICT (idempotency_key) DO NOTHING`,
    [RECEIPT_VOUCHER_CANCEL_OPERATION, `crm-receipt-cancel:${receiptId}`, JSON.stringify(payload)],
  );
}

/**
 * Gửi lệnh đã xếp sang Kho, Tài chính. Giành lease ngắn để hai tiến trình (API vừa huỷ
 * đơn, worker) không cùng gửi; thành công thì SUCCEEDED; lỗi hạ tầng thì
 * FAILED và thử lại khi hết lease; Kho từ chối dữ liệu (4xx) thì FAILED không
 * thử lại.
 */
export class PostgresIntegrationRequests implements IntegrationDispatcher {
  constructor(
    private readonly database: CrmDatabase,
    private readonly inventory: InventoryClient,
    private readonly finance?: FinanceClient,
  ) {}

  /** Chỉ nhận lệnh mà tiến trình này gửi được (không có client Tài chính thì để lệnh phiếu thu cho nơi khác). */
  private operations(): string[] {
    const inventory = [RESERVATION_RELEASE_OPERATION, ISSUE_REQUEST_CANCEL_OPERATION, DELIVERY_RETURN_OPERATION];
    return this.finance ? [...inventory, RECEIPT_VOUCHER_OPERATION, RECEIPT_VOUCHER_CANCEL_OPERATION] : inventory;
  }

  async dispatch(tenantId: string, limit = 20): Promise<number> {
    const pool = await this.database.pool(tenantId);
    const claimed = await pool.query<{
      id: string;
      operation: string;
      payload: { reservationCode?: string; reason?: string } & Partial<ReceiptVoucherPayload> &
        Partial<IssueRequestCancelPayload> &
        Partial<DeliveryReturnRequestPayload>;
    }>(
      `UPDATE crm_schema.integration_requests r
          SET status = 'PROCESSING', attempts = attempts + 1, lease_until = now() + ($1 || ' seconds')::interval,
              updated_at = now()
        WHERE r.id IN (
          SELECT id FROM crm_schema.integration_requests
           WHERE status IN ('PENDING', 'FAILED', 'PROCESSING') AND attempts < $2
             AND (lease_until IS NULL OR lease_until < now())
             AND operation = ANY($4::varchar[])
           ORDER BY created_at
           LIMIT $3
           FOR UPDATE SKIP LOCKED)
        RETURNING r.id, r.operation, r.payload`,
      [String(LEASE_SECONDS), INTEGRATION_MAX_ATTEMPTS, limit, this.operations()],
    );
    for (const row of claimed.rows) {
      /** Kết quả ghi vào lệnh (đối soát đọc `status` của lệnh huỷ chứng từ xuất). */
      let result: Record<string, unknown> = {};
      try {
        if (row.operation === RECEIPT_VOUCHER_OPERATION && this.finance && row.payload?.receiptId && row.payload.request) {
          const state = await this.finance.createReceiptVoucher(tenantId, row.payload.request);
          // Chỉ áp khi lệnh còn là lần gửi hiện tại của lần thu (đã gửi lại thì lệnh cũ bỏ qua).
          await pool.query(
            `UPDATE crm_schema.receipts
                SET finance_voucher_id = $3, finance_voucher_code = NULLIF($4, ''), voucher_error = NULL,
                    status = CASE WHEN status = 'PENDING_VOUCHER' THEN 'VOUCHER_DRAFT' ELSE status END,
                    revision = revision + 1, updated_at = now()
              WHERE id = $1 AND idempotency_key = $2`,
            [row.payload.receiptId, row.payload.request.idempotencyKey, state.voucherId, state.voucherCode],
          );
        } else if (row.operation === RECEIPT_VOUCHER_CANCEL_OPERATION && this.finance && row.payload?.receiptId) {
          // Chưa có phiếu (404) thì không còn gì để huỷ.
          await this.finance.cancelReceiptVoucher(tenantId, row.payload.receiptId, row.payload.reason ?? 'Lần thu đã huỷ bên CRM.');
        } else if (row.operation === RESERVATION_RELEASE_OPERATION && row.payload?.reservationCode) {
          await this.inventory.release(tenantId, row.payload.reservationCode);
        } else if (row.operation === ISSUE_REQUEST_CANCEL_OPERATION && row.payload?.documentId && row.payload.deliveryId) {
          const { documentId, deliveryId } = row.payload;
          try {
            const cancelled = await this.inventory.cancelIssueRequest(tenantId, {
              documentId,
              sourceId: deliveryId,
              reason: row.payload.reason ?? 'Đơn bán đã huỷ.',
              actorUserId: row.payload.actorUserId ?? null,
            });
            result = { status: cancelled.status };
          } catch (error) {
            if (!(error instanceof CrmError && ISSUE_CANCEL_SETTLED.has(error.code))) throw error;
            result = { status: error.code === 'ISSUE_REQUEST_POSTED' ? 'POSTED' : 'NOT_FOUND' };
            // Kho đã ghi sổ xuất trước khi lệnh huỷ tới: yêu cầu Kho lập phiếu nhập trả nháp cho chứng từ đó.
            if (error.code === 'ISSUE_REQUEST_POSTED') {
              await this.database.transaction(tenantId, async (client) => {
                if (!(await lockOrderOfDelivery(client, deliveryId))) return;
                await requestDeliveryReturn(client, {
                  deliveryId,
                  documentId,
                  reason: row.payload.reason ?? 'Đơn bán đã huỷ.',
                  actorId: row.payload.actorUserId ?? null,
                });
              });
            }
          }
        } else if (
          row.operation === DELIVERY_RETURN_OPERATION &&
          row.payload?.documentId &&
          row.payload.deliveryId &&
          row.payload.idempotencyKey &&
          row.payload.attempt
        ) {
          const payload = row.payload as DeliveryReturnRequestPayload;
          try {
            const draft = await this.inventory.createIssueReturn(tenantId, {
              documentId: payload.documentId,
              sourceId: payload.deliveryId,
              idempotencyKey: payload.idempotencyKey,
              reason: payload.reason ?? null,
              actorUserId: payload.actorUserId ?? null,
            });
            result = { documentId: draft.documentId, status: draft.status };
            await this.database.transaction(tenantId, async (client) => {
              if (!(await lockOrderOfDelivery(client, payload.deliveryId))) return;
              await recordDeliveryReturnDraft(client, tenantId, {
                deliveryId: payload.deliveryId,
                attempt: payload.attempt,
                documentId: draft.documentId,
                documentCode: draft.documentCode,
                status: draft.status,
                actorId: payload.actorUserId ?? null,
              });
            });
          } catch (error) {
            if (!(error instanceof CrmError && RETURN_SETTLED.has(error.code))) throw error;
            result = { status: 'SETTLED', code: error.code };
            await this.database.transaction(tenantId, async (client) => {
              if (!(await lockOrderOfDelivery(client, payload.deliveryId))) return;
              await settleDeliveryReturnRequest(client, {
                deliveryId: payload.deliveryId,
                attempt: payload.attempt,
                code: error.code,
                message: error.message,
              });
            });
          }
        } else {
          throw new CrmError('UNKNOWN_OPERATION', `Thao tác không hỗ trợ: ${row.operation}.`, 400);
        }
        await pool.query(
          `UPDATE crm_schema.integration_requests
              SET status = 'SUCCEEDED', lease_until = NULL, last_error = NULL, result = $2::jsonb, updated_at = now()
            WHERE id = $1`,
          [row.id, JSON.stringify(result)],
        );
      } catch (error) {
        const message = (error instanceof Error ? error.message : 'Không gửi được lệnh.').slice(0, 2000);
        const permanent = error instanceof CrmError && error.statusCode >= 400 && error.statusCode < 500;
        const markFailed = (client: CrmSqlClient) =>
          client.query(
            `UPDATE crm_schema.integration_requests
                SET status = 'FAILED', last_error = $2,
                    lease_until = CASE WHEN $3 THEN now() + interval '100 years'
                                       ELSE now() + make_interval(secs => LEAST(attempts * 30, 1800)) END,
                    updated_at = now()
              WHERE id = $1`,
            [row.id, message, permanent],
          );
        const receiptId = row.payload?.receiptId;
        const request = row.payload?.request;
        if (permanent && row.operation === RECEIPT_VOUCHER_OPERATION && receiptId && request) {
          // Tài chính từ chối dữ liệu: hiện lý do trên lần thu để người thu sửa hoặc huỷ, và báo người thu, người phụ trách
          // khách (`crm.receipt.voucher-failed`) trong cùng transaction. Lỗi đã ghi y hệt (tiến trình khác vừa ghi) thì không báo lại.
          await this.database.transaction(tenantId, async (client) => {
            await markFailed(client);
            await markReceiptVoucherFailed(client, tenantId, receiptId, request.idempotencyKey, message);
          });
        } else {
          await markFailed(pool);
        }
      }
    }
    return claimed.rows.length;
  }
}

/**
 * Tài chính từ chối tạo phiếu cho lần gửi hiện tại của lần thu: ghi lý do lên lần thu và xếp sự kiện báo người thu (trong
 * transaction của bên gọi). Lần thu đã gửi lại bằng khoá khác, hoặc đã ghi đúng lỗi này, thì không làm gì.
 */
export async function markReceiptVoucherFailed(
  client: CrmSqlClient,
  tenantId: string,
  receiptId: string,
  idempotencyKey: string,
  message: string,
): Promise<boolean> {
  const updated = (
    await client.query<{ id: string; code: string; customer_id: string; amount: string; created_by: string }>(
      `UPDATE crm_schema.receipts SET voucher_error = $3, revision = revision + 1, updated_at = now()
        WHERE id = $1 AND idempotency_key = $2 AND voucher_error IS DISTINCT FROM $3
        RETURNING id, code, customer_id, amount, created_by`,
      [receiptId, idempotencyKey, message],
    )
  ).rows[0];
  if (!updated) return false;
  await writeReceiptEvent(
    client,
    tenantId,
    CRM_RECEIPT_VOUCHER_FAILED,
    { id: updated.id, code: updated.code, customerId: updated.customer_id, amount: Number(updated.amount), createdBy: updated.created_by },
    { voucherId: null, voucherCode: null, reason: message, actorUserId: null, actorName: null },
  );
  return true;
}
