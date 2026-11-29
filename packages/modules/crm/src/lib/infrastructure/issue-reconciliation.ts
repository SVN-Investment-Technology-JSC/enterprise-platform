import { Logger } from '@nestjs/common';
import type { InventoryClient, IssueRequestStatus, OrderBalanceReader } from '../application/fulfillment.port.js';
import { CRM_DELIVERY_SOURCE_TYPE } from '../application/fulfillment.port.js';
import type { CrmDatabase } from './crm.database.js';
import {
  applyIssueRequestCancelled,
  applyReturnCancelled,
  applyStockIssued,
  applyStockReturned,
  type StockDocumentCancelledPayload,
  type StockIssuedPayload,
  type StockReturnedPayload,
} from './inventory-events.js';

/** Đợt chờ Kho xuất lâu hơn chừng này mới đem đi hỏi Kho (sự kiện bình thường đến trong vài giây). */
export const ISSUE_RECONCILE_AFTER_MINUTES = 60;
/** Số đợt tối đa mỗi lượt (Kho nhận tối đa 100 nguồn một lần). */
export const ISSUE_RECONCILE_BATCH = 100;

export interface IssueReconcileResult {
  readonly checked: number;
  readonly issued: number;
  readonly cancelled: number;
  /** Chứng từ của đợt không còn ở Kho: chỉ ghi log, không tự sửa. */
  readonly missing: number;
  /** Phiếu nhập trả đã ghi sổ mà Bán hàng chưa áp (đợt chờ nhập trả lâu). */
  readonly returned: number;
  /** Phiếu nhập trả Kho đã huỷ mà Bán hàng chưa biết. */
  readonly returnCancelled: number;
  /** Chứng từ xuất, đảo, nhập trả đã ghi sổ ở Kho mà đợt ISSUED chưa áp, vừa áp lại (chỉ có khi > 0). */
  readonly lateApplied?: number;
}

/** Áp kết quả như consumer; tách ra để test. */
export interface IssueReconcileAppliers {
  readonly issued: typeof applyStockIssued;
  readonly cancelled: typeof applyIssueRequestCancelled;
  readonly returned?: typeof applyStockReturned;
  readonly returnCancelled?: typeof applyReturnCancelled;
}

const logger = new Logger('CrmIssueReconciliation');

const DEFAULT_APPLIERS: IssueReconcileAppliers = {
  issued: applyStockIssued,
  cancelled: applyIssueRequestCancelled,
  returned: applyStockReturned,
  returnCancelled: applyReturnCancelled,
};

/** Đợt huỷ theo đơn còn chứng từ xuất chưa áp: chỉ xét trong chừng này ngày (đợt cũ hơn coi như đã xong). */
export const CANCELLED_ISSUE_RECONCILE_DAYS = 30;

/** Đối soát đợt đã xuất (ISSUED): chỉ xét đợt xuất trong chừng này ngày. */
export const ISSUED_RECONCILE_DAYS = 30;

const isReturn = (document: IssueRequestStatus) => document.docType === 'RECEIPT_SALES_RETURN';
const sameId = (left: string | null | undefined, right: string | null | undefined) => !!left && !!right && left.toLowerCase() === right.toLowerCase();

/**
 * Đối soát yêu cầu xuất kho với Kho khi lỡ sự kiện (consumer chết lâu, sự kiện vào dead letter). Lấy các đợt Đã yêu
 * cầu xuất quá `ISSUE_RECONCILE_AFTER_MINUTES` phút, hỏi Kho trạng thái chứng từ của từng đợt rồi áp đúng như khi
 * nhận sự kiện, qua cùng các hàm idempotent:
 *
 * - chứng từ Đã ghi sổ: áp như `inventory.stock.issued` (dòng, giá vốn, serial lấy từ chứng từ đã ghi sổ), rồi các
 *   chứng từ đảo đã ghi sổ của nó theo thứ tự ghi sổ; chứng từ đã áp thì `delivery_issue_documents` bỏ qua;
 * - chứng từ Đã huỷ: áp như `inventory.stock-document.cancelled` (đợt về Kế hoạch, báo người phụ trách);
 * - chứng từ còn Nháp, chờ duyệt: để nguyên (thủ kho chưa làm);
 * - không thấy chứng từ: chỉ ghi log để người quản trị xem, không đoán.
 *
 * Thêm hai nhóm của nhập trả khi huỷ đơn:
 * - đợt Chờ nhập trả quá lâu: phiếu nhập trả đã ghi sổ thì áp như `inventory.stock.returned`; Kho đã huỷ đúng phiếu
 *   đang chờ thì áp như huỷ phiếu nhập trả;
 * - đợt đã huỷ theo đơn còn chứng từ xuất chưa áp (trong `CANCELLED_ISSUE_RECONCILE_DAYS` ngày, lệnh huỷ chứng từ chưa
 *   xác nhận Kho đã huỷ): Kho đã ghi sổ thì áp như xuất kho cho đợt đã huỷ (không ghi công nợ, tự yêu cầu nhập trả).
 *
 * Chỉ đọc Kho qua API nội bộ, chỉ ghi `crm_schema`. Kho lỗi thì ném ra để lượt sau hỏi lại.
 */
export async function reconcileIssueRequests(
  database: CrmDatabase,
  inventory: Pick<InventoryClient, 'issueRequestStatuses'>,
  tenantId: string,
  balances: OrderBalanceReader,
  options: { readonly afterMinutes?: number; readonly limit?: number; readonly appliers?: IssueReconcileAppliers } = {},
): Promise<IssueReconcileResult> {
  const appliers = { ...DEFAULT_APPLIERS, ...options.appliers };
  const pool = await database.pool(tenantId);
  const afterMinutes = options.afterMinutes ?? ISSUE_RECONCILE_AFTER_MINUTES;
  const limit = Math.min(options.limit ?? ISSUE_RECONCILE_BATCH, ISSUE_RECONCILE_BATCH);
  const due = await pool.query<{ id: string; issue_document_id: string }>(
    `SELECT d.id, d.issue_document_id
       FROM crm_schema.delivery_plans d
      WHERE d.status = 'REQUESTED' AND d.issue_document_id IS NOT NULL
        AND d.requested_at < now() - make_interval(mins => $1)
      ORDER BY d.requested_at, d.id
      LIMIT $2`,
    [afterMinutes, limit],
  );
  const returns = await pool.query<{ delivery_id: string; issue_document_id: string | null; return_document_id: string | null }>(
    `SELECT d.id AS delivery_id, d.issue_document_id, d.return_document_id
       FROM crm_schema.delivery_plans d
      WHERE d.return_status = 'REQUESTED' AND d.return_requested_at < now() - make_interval(mins => $1)
      ORDER BY d.return_requested_at, d.id
      LIMIT $2`,
    [afterMinutes, limit],
  );
  // Đợt huỷ theo đơn còn chứng từ xuất mà Bán hàng chưa áp và chưa biết Kho đã huỷ chứng từ (lệnh huỷ chưa xong, hoặc
  // Kho báo đã ghi sổ mà sự kiện xuất kho bị lỡ).
  const cancelledIssues = await pool.query<{ delivery_id: string; issue_document_id: string }>(
    `SELECT d.issue_document_id, d.id AS delivery_id
       FROM crm_schema.delivery_plans d
      WHERE d.status = 'CANCELLED' AND d.issue_document_id IS NOT NULL
        AND d.updated_at < now() - make_interval(mins => $1)
        AND d.updated_at > now() - make_interval(days => $3)
        AND NOT EXISTS (SELECT 1 FROM crm_schema.delivery_issue_documents x WHERE x.delivery_id = d.id)
        AND NOT EXISTS (SELECT 1 FROM crm_schema.integration_requests r
                         WHERE r.idempotency_key = 'crm-issue-cancel:' || d.issue_document_id::text
                           AND r.status = 'SUCCEEDED' AND r.result->>'status' IN ('CANCELLED', 'NOT_FOUND'))
      ORDER BY d.updated_at, d.id
      LIMIT $2`,
    [afterMinutes, limit, CANCELLED_ISSUE_RECONCILE_DAYS],
  );
  // Đợt ISSUED trong 30 ngày: có chứng từ đảo, nhập trả đã ghi sổ ở Kho mà sự kiện bị lỡ (consumer chết, DLQ)?
  const issuedRows = await pool.query<{ id: string }>(
    `SELECT d.id
       FROM crm_schema.delivery_plans d
      WHERE d.status = 'ISSUED' AND d.issued_at > now() - make_interval(days => $1)
      ORDER BY d.issued_at DESC, d.id
      LIMIT $2`,
    [ISSUED_RECONCILE_DAYS, limit],
  );
  const empty = { checked: 0, issued: 0, cancelled: 0, missing: 0, returned: 0, returnCancelled: 0 };
  const deliveryIds = [
    ...new Set([
      ...due.rows.map((row) => row.id),
      ...returns.rows.map((row) => row.delivery_id),
      ...cancelledIssues.rows.map((row) => row.delivery_id),
      ...issuedRows.rows.map((row) => row.id),
    ]),
  ];
  if (!deliveryIds.length) return empty;
  const statuses: IssueRequestStatus[] = [];
  for (let index = 0; index < deliveryIds.length; index += ISSUE_RECONCILE_BATCH) {
    statuses.push(...(await inventory.issueRequestStatuses(tenantId, deliveryIds.slice(index, index + ISSUE_RECONCILE_BATCH))));
  }
  const documentsOf = (deliveryId: string) => statuses.filter((document) => sameId(document.sourceId, deliveryId));
  let issued = 0;
  let cancelled = 0;
  let missing = 0;
  let returned = 0;
  let returnCancelled = 0;
  /** Áp chứng từ xuất đã ghi sổ rồi các chứng từ đảo của nó theo thứ tự ghi sổ. */
  const applyForward = async (forward: IssueRequestStatus, deliveryId: string, documents: readonly IssueRequestStatus[]) => {
    if ((await appliers.issued(database, tenantId, issuedPayload(forward, deliveryId), balances)) === 'applied') issued += 1;
    const reversals = documents
      .filter((document) => !isReturn(document) && document.status === 'POSTED' && sameId(document.reversesDocumentId, forward.documentId))
      .sort((left, right) => (left.postedAt ?? '').localeCompare(right.postedAt ?? ''));
    for (const reversal of reversals) await appliers.issued(database, tenantId, issuedPayload(reversal, deliveryId), balances);
  };

  for (const row of due.rows) {
    const documents = documentsOf(row.id);
    const forward = documents.find((document) => sameId(document.documentId, row.issue_document_id));
    if (!forward) {
      missing += 1;
      logger.warn(`Đối soát xuất kho: không thấy chứng từ ${row.issue_document_id} của đợt ${row.id} ở Kho (tenant ${tenantId}).`);
      continue;
    }
    if (forward.status === 'CANCELLED') {
      const payload: StockDocumentCancelledPayload = {
        documentId: forward.documentId,
        documentCode: forward.documentCode,
        sourceType: CRM_DELIVERY_SOURCE_TYPE,
        sourceId: row.id,
        reason: null,
        // Người huỷ ở Kho có thể là tài khoản dịch vụ: nhật ký ghi là hệ thống.
        actorUserId: null,
      };
      if ((await appliers.cancelled(database, tenantId, payload)) === 'applied') cancelled += 1;
      continue;
    }
    if (forward.status !== 'POSTED') continue;
    await applyForward(forward, row.id, documents);
  }

  for (const row of cancelledIssues.rows) {
    const documents = documentsOf(row.delivery_id);
    const forward = documents.find((document) => sameId(document.documentId, row.issue_document_id));
    // Chứng từ đã huỷ hoặc còn chưa ghi sổ: lệnh huỷ chứng từ (job gửi lại) xử lý.
    if (forward?.status === 'POSTED') await applyForward(forward, row.delivery_id, documents);
  }

  for (const row of returns.rows) {
    const documents = documentsOf(row.delivery_id).filter(isReturn);
    // Phiếu của lần yêu cầu hiện tại; Bán hàng chưa ghi nhận mã phiếu thì phiếu đã ghi sổ theo đúng chứng từ xuất.
    const draft = row.return_document_id
      ? documents.find((document) => sameId(document.documentId, row.return_document_id))
      : documents.find(
          (document) =>
            document.status === 'POSTED' && !document.reversesDocumentId && (!document.returnsDocumentId || sameId(document.returnsDocumentId, row.issue_document_id)),
        );
    if (!draft) continue;
    if (draft.status === 'POSTED' && appliers.returned) {
      try {
        if ((await appliers.returned(database, tenantId, returnedPayload(draft, row.delivery_id), balances)) === 'applied') returned += 1;
      } catch (error) {
        // Chứng từ xuất gốc chưa áp (đang đối soát ở lượt khác): lượt sau làm tiếp.
        logger.warn(`Đối soát nhập trả: chưa áp được phiếu ${draft.documentCode} của đợt ${row.delivery_id}: ${(error as Error).message}`);
      }
    } else if (draft.status === 'CANCELLED' && row.return_document_id && appliers.returnCancelled) {
      const payload: StockDocumentCancelledPayload = {
        documentId: draft.documentId,
        documentCode: draft.documentCode,
        docType: 'RECEIPT_SALES_RETURN',
        sourceType: CRM_DELIVERY_SOURCE_TYPE,
        sourceId: row.delivery_id,
        reason: null,
        actorUserId: null,
      };
      if ((await appliers.returnCancelled(database, tenantId, payload)) === 'applied') returnCancelled += 1;
    }
  }

  // Tổng đã xuất ròng của đợt ISSUED phải khớp Kho: mọi chứng từ POSTED (xuất, đảo, nhập trả) của đợt ở Kho đều đã nằm
  // trong `delivery_issue_documents`. Chứng từ thiếu thì áp lại bằng đúng hàm của consumer (idempotent theo chứng từ).
  let lateApplied = 0;
  if (issuedRows.rows.length) {
    const appliedRows = await pool.query<{ delivery_id: string; document_id: string }>(
      `SELECT delivery_id, document_id FROM crm_schema.delivery_issue_documents WHERE delivery_id = ANY($1::uuid[])`,
      [issuedRows.rows.map((row) => row.id)],
    );
    const appliedDocs = new Set(appliedRows.rows.map((row) => `${row.delivery_id}:${String(row.document_id).toLowerCase()}`.toLowerCase()));
    for (const row of issuedRows.rows) {
      const posted = documentsOf(row.id).filter(
        (document) => document.status === 'POSTED' && !appliedDocs.has(`${row.id}:${document.documentId}`.toLowerCase()),
      );
      if (!posted.length) continue;
      // Chứng từ xuất trước, rồi chứng từ đảo, nhập trả theo thứ tự ghi sổ (đảo đến trước bản gốc thì ném lỗi tạm).
      const rank = (document: IssueRequestStatus) => (isReturn(document) ? 2 : document.reversesDocumentId ? 1 : 0);
      posted.sort((left, right) => rank(left) - rank(right) || (left.postedAt ?? '').localeCompare(right.postedAt ?? ''));
      for (const document of posted) {
        try {
          const result = isReturn(document)
            ? appliers.returned && (await appliers.returned(database, tenantId, returnedPayload(document, row.id), balances))
            : await appliers.issued(database, tenantId, issuedPayload(document, row.id), balances);
          if (result === 'applied') {
            lateApplied += 1;
            logger.warn(`Đối soát đợt đã xuất: áp lại chứng từ ${document.documentCode} của đợt ${row.id} (tenant ${tenantId}) bị lỡ sự kiện.`);
          }
        } catch (error) {
          logger.warn(`Đối soát đợt đã xuất: chưa áp được ${document.documentCode} của đợt ${row.id} (tenant ${tenantId}): ${(error as Error).message}`);
        }
      }
    }
  }
  return {
    checked: due.rows.length + returns.rows.length + cancelledIssues.rows.length,
    issued,
    cancelled,
    missing,
    returned,
    returnCancelled,
    ...(lateApplied ? { lateApplied } : {}),
  };
}

/** Phiếu nhập trả đã ghi sổ thành payload như `inventory.stock.returned`. */
export function returnedPayload(document: IssueRequestStatus, deliveryId: string): StockReturnedPayload {
  return { ...issuedPayload(document, deliveryId), docType: 'RECEIPT_SALES_RETURN', returnsDocumentId: document.returnsDocumentId ?? null };
}

/** Chứng từ đã ghi sổ thành payload như `inventory.stock.issued`. */
export function issuedPayload(document: IssueRequestStatus, deliveryId: string): StockIssuedPayload {
  return {
    documentId: document.documentId,
    documentCode: document.documentCode,
    sourceType: CRM_DELIVERY_SOURCE_TYPE,
    sourceId: deliveryId,
    reversesDocumentId: document.reversesDocumentId,
    postedAt: document.postedAt ?? undefined,
    actorUserId: document.actorUserId,
    lines: document.lines.map((line) => ({
      materialId: line.materialId,
      materialCode: line.materialCode,
      quantity: line.quantity,
      costAmount: line.costAmount,
      serials: line.serials,
      direction: line.direction,
      reservationId: line.reservationId,
    })),
  };
}
