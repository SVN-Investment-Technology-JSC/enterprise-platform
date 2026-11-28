import {
  CRM_CONTRACT_RESERVATION_LOST,
  CRM_DELIVERY_ISSUED,
  CRM_ORDER_RESERVATION_LOST,
  contractDeepLink,
  salesOrderDeepLink,
  type CrmDeliveryIssuedPayload,
  type CrmReservationLostPayload,
} from '@enterprise-platform/contracts-crm';
import {
  CRM_CONTRACT_SOURCE_TYPE,
  CRM_DELIVERY_SOURCE_TYPE,
  CRM_ORDER_SOURCE_TYPE,
  type OrderBalanceReader,
} from '../application/fulfillment.port.js';
import { allocateIssuedLine, round2, round3 } from '../domain/delivery-plan.js';
import { isUuid } from '../domain/fields.js';
import { writeAuditLog, type CrmSqlClient } from './audit-log.js';
import type { CrmDatabase } from './crm.database.js';
import { writeCrmOutbox } from './crm-outbox.js';
import {
  DELIVERY_RETURNED_ACTION,
  markDeliveryReturnCancelled,
  markDeliveryReturned,
  requestDeliveryReturn,
} from './delivery-returns.js';
import { CONTRACT_AUDIT_ENTITY } from './postgres-contract.store.js';
import { deliveredSnapshot, recognizeOrderDelivery, vietnamDateOf } from './receivable-recognition.js';
import { recordSalesFacts, salesFactSnapshot } from './sales-facts.js';
import {
  lockOrder,
  markServiceLinesDelivered,
  refreshOrderProgress,
  revertDeliveryRequest,
  SALES_ORDER_AUDIT_ENTITY,
} from './postgres-sales-order.store.js';

/**
 * Sự kiện Kho Bán hàng nghe (khai ở `@enterprise-platform/contracts-inventory`;
 * module không phụ thuộc package của Kho nên chép lại tên, không đổi).
 */
export const INVENTORY_STOCK_ISSUED = 'inventory.stock.issued';
export const INVENTORY_RESERVATION_EXPIRED = 'inventory.reservation.expired';
export const INVENTORY_RESERVATION_RELEASED = 'inventory.reservation.released';
/** Kho huỷ chứng từ có nguồn (thủ kho huỷ yêu cầu xuất nháp, hoặc Bán hàng huỷ qua API nội bộ). */
export const INVENTORY_STOCK_DOCUMENT_CANCELLED = 'inventory.stock-document.cancelled';

/** Nhật ký: Kho xuất cho đơn hoặc đợt đã huỷ, không ghi công nợ, doanh số (metadata `documentId`). */
export const ISSUED_UNACCOUNTED_ACTION = 'issued-unaccounted';

/** Phần payload `inventory.stock-document.cancelled` Bán hàng đọc. */
export interface StockDocumentCancelledPayload {
  readonly documentId?: string;
  readonly documentCode?: string;
  /** Loại chứng từ: phiếu nhập trả (RECEIPT_SALES_RETURN) đi nhánh nhập trả. */
  readonly docType?: string | null;
  readonly sourceType?: string | null;
  readonly sourceId?: string | null;
  readonly reason?: string | null;
  readonly actorUserId?: string | null;
  /** Bán hàng tự huỷ qua API nội bộ (rút yêu cầu, huỷ đơn): không báo "Kho đã huỷ". */
  readonly cancelledBySource?: boolean;
}

/** Phần payload `inventory.stock.issued` Bán hàng đọc. */
export interface StockIssuedPayload {
  readonly documentId?: string;
  readonly documentCode?: string;
  readonly sourceType?: string | null;
  readonly sourceId?: string | null;
  readonly reversesDocumentId?: string | null;
  readonly postedAt?: string;
  /** Người dùng Kho ghi sổ chứng từ; null khi hệ thống tự làm. */
  readonly actorUserId?: string | null;
  readonly lines?: readonly {
    readonly materialId?: string;
    readonly materialCode?: string;
    readonly quantity?: number | string;
    readonly costAmount?: number | string;
    readonly serials?: readonly string[];
    readonly direction?: string;
    /** Phần giữ Kho đã trừ khi xuất dòng này (phần giữ của đơn hoặc của hợp đồng). */
    readonly reservationId?: string | null;
  }[];
}

/** Phần payload `inventory.reservation.expired` và `.released` Bán hàng đọc. */
export interface ReservationExpiredPayload {
  readonly reservationCode?: string;
  readonly sourceType?: string | null;
  readonly sourceId?: string | null;
  /** Người dùng Kho nhả phần giữ; null khi job hết hạn hay hệ thống tự làm. */
  readonly actorUserId?: string | null;
}

/**
 * Người làm ghi vào nhật ký Bán hàng cho thay đổi đến từ sự kiện Kho: người dùng
 * Kho trong payload (`actorUserId`); không có (job, hệ thống) thì null.
 */
export function eventActorId(payload: { readonly actorUserId?: string | null }): string | null {
  return isUuid(payload.actorUserId) ? payload.actorUserId.toLowerCase() : null;
}

/** Dòng đợt giao đang được cộng, trừ trong lúc áp một chứng từ. */
interface WorkingLine {
  id: string;
  orderLineId: string;
  materialId: string;
  plannedQuantity: number;
  deliveredQuantity: number;
  serials: string[];
}

/** Chứng từ đảo (hoặc phiếu nhập trả) đến trước chứng từ xuất gốc: để consumer thử lại sau. */
export class ReversalBeforeOriginalError extends Error {
  constructor(documentId: string) {
    super(`Reversal of ${documentId} arrived before the original issue was applied.`);
  }
}

/**
 * Ba cách một chứng từ Kho tác động lên đợt giao: xuất (`issue`, cộng số đã giao), chứng từ đảo của chứng từ xuất
 * (`reversal`, trừ, dịch vụ cũng bỏ ghi nhận khi đảo hết), phiếu nhập trả hàng bán (`return`, trừ, dịch vụ đã giao giữ
 * nguyên, quyết định 4).
 */
type DeliveryDocumentMode = 'issue' | 'reversal' | 'return';

interface DeliveryDocumentInput {
  readonly mode: DeliveryDocumentMode;
  readonly deliveryId: string;
  readonly documentId: string;
  readonly documentCode: string | null;
  /** Chứng từ xuất gốc (đảo, nhập trả); nhập trả không có thì lấy chứng từ xuất của đợt. */
  readonly originalId: string | null;
  readonly postedAt: string | undefined;
  readonly actorId: string | null;
  readonly lines: NonNullable<StockIssuedPayload['lines']>;
}

/**
 * Áp kết quả xuất kho của một đợt giao (T4-12, TC-ORD-07, TC-SM-08): cộng số
 * đã giao, serial, giá vốn thực tế vào dòng đợt và dòng đơn; trừ phần còn giữ;
 * đợt sang Đã xuất kho; đơn sang Đã giao một phần hoặc Đã giao đủ.
 *
 * Chứng từ đảo (`reversesDocumentId`) làm ngược lại: trừ số đã giao, giá vốn,
 * bỏ serial; đợt bị đảo hết thì Đã đảo chứng từ và đơn lùi trạng thái. Mỗi
 * chứng từ chỉ áp một lần (`delivery_issue_documents`), nhận trùng thì bỏ qua.
 */
export async function applyStockIssued(
  database: CrmDatabase,
  tenantId: string,
  payload: StockIssuedPayload,
  balances: OrderBalanceReader,
): Promise<'applied' | 'ignored'> {
  if (payload.sourceType !== CRM_DELIVERY_SOURCE_TYPE || !isUuid(payload.sourceId) || !isUuid(payload.documentId)) return 'ignored';
  const reversesId = isUuid(payload.reversesDocumentId) ? payload.reversesDocumentId : null;
  return applyDeliveryDocument(database, tenantId, balances, {
    mode: reversesId ? 'reversal' : 'issue',
    deliveryId: payload.sourceId,
    documentId: payload.documentId,
    documentCode: payload.documentCode ?? null,
    originalId: reversesId,
    postedAt: payload.postedAt,
    actorId: eventActorId(payload),
    lines: payload.lines ?? [],
  });
}

/** Phần payload `inventory.stock.returned` Bán hàng đọc cho đợt giao. */
export interface StockReturnedPayload extends StockIssuedPayload {
  readonly docType?: string | null;
  /** Chứng từ xuất gốc mà phiếu nhập trả tham chiếu (Kho mới có); không có thì chứng từ xuất của đợt. */
  readonly returnsDocumentId?: string | null;
}

/**
 * Kho ghi sổ phiếu nhập trả hàng bán của một đợt giao (đơn huỷ sau khi đã xuất): trừ số đã giao, serial, giá vốn như
 * chứng từ đảo; ghi dòng doanh số âm và bút đảo công nợ (`stock_issue_reversal`, nguồn là phiếu nhập trả) trừ khi
 * chứng từ gốc đã không ghi công nợ; dịch vụ đã giao giữ nguyên. Trả hết thì đợt Đã nhập trả (REVERSED), trả một phần
 * thì đợt còn Đã xuất kho để yêu cầu nhập trả phần còn lại. Đơn giữ trạng thái (đã huỷ). Mỗi phiếu áp một lần; phiếu đến
 * trước chứng từ xuất gốc thì ném lỗi tạm để thử lại. Phiếu đảo của phiếu nhập trả: chỉ ghi nhật ký cần xử lý tay.
 */
export async function applyStockReturned(
  database: CrmDatabase,
  tenantId: string,
  payload: StockReturnedPayload,
  balances: OrderBalanceReader,
): Promise<'applied' | 'ignored'> {
  if (payload.sourceType !== CRM_DELIVERY_SOURCE_TYPE || !isUuid(payload.sourceId) || !isUuid(payload.documentId)) return 'ignored';
  if (payload.docType && payload.docType !== 'RECEIPT_SALES_RETURN') return 'ignored';
  if (isUuid(payload.reversesDocumentId)) return applyReturnReversed(database, tenantId, payload);
  return applyDeliveryDocument(database, tenantId, balances, {
    mode: 'return',
    deliveryId: payload.sourceId,
    documentId: payload.documentId,
    documentCode: payload.documentCode ?? null,
    originalId: isUuid(payload.returnsDocumentId) ? payload.returnsDocumentId.toLowerCase() : null,
    postedAt: payload.postedAt,
    actorId: eventActorId(payload),
    lines: payload.lines ?? [],
  });
}

/** Lõi chung của xuất, đảo, nhập trả trên một đợt giao (khoá đơn rồi đợt, chống áp trùng theo chứng từ). */
async function applyDeliveryDocument(
  database: CrmDatabase,
  tenantId: string,
  balances: OrderBalanceReader,
  input: DeliveryDocumentInput,
): Promise<'applied' | 'ignored'> {
  const { mode, deliveryId, documentId, actorId } = input;
  return database.transaction(tenantId, async (client) => {
    const found = await client.query<{ order_id: string }>(`SELECT order_id FROM crm_schema.delivery_plans WHERE id = $1`, [deliveryId]);
    const orderId = found.rows[0]?.order_id;
    if (!orderId) return 'ignored';
    const order = await lockOrder(client, orderId, null);
    const deliveredBefore = await deliveredSnapshot(client, orderId);
    const factsBefore = await salesFactSnapshot(client, orderId);
    const delivery = (
      await client.query<{ code: string; status: string }>(
        `SELECT code, status FROM crm_schema.delivery_plans WHERE id = $1 FOR UPDATE`,
        [deliveryId],
      )
    ).rows[0];
    let originalId = input.originalId;
    if (mode === 'return' && !originalId) {
      const own = await client.query<{ issue_document_id: string | null }>(
        `SELECT issue_document_id FROM crm_schema.delivery_plans WHERE id = $1`,
        [deliveryId],
      );
      originalId = own.rows[0]?.issue_document_id ?? null;
      if (!originalId) return 'ignored';
    }
    if (originalId) {
      const original = await client.query(
        `SELECT 1 FROM crm_schema.delivery_issue_documents WHERE document_id = $1 AND delivery_id = $2`,
        [originalId, deliveryId],
      );
      if (!original.rows.length) {
        const seen = await client.query(`SELECT 1 FROM crm_schema.delivery_issue_documents WHERE document_id = $1`, [documentId]);
        if (seen.rows.length) return 'ignored';
        throw new ReversalBeforeOriginalError(originalId);
      }
    }
    const claimed = await client.query(
      `INSERT INTO crm_schema.delivery_issue_documents (document_id, delivery_id, document_code, reverses_document_id)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (document_id) DO NOTHING
       RETURNING document_id`,
      [documentId, deliveryId, (input.documentCode ?? '').slice(0, 100) || documentId, originalId],
    );
    if (!claimed.rows.length) return 'ignored';
    // Kho ghi sổ xuất cho đơn đã huỷ (lệnh huỷ chứng từ chưa tới Kho kịp) hoặc đợt đã bỏ: hàng đã rời kho nên vẫn ghi
    // số đã giao, serial, giá vốn để khớp với Kho, nhưng không ghi nợ, không tính doanh số, không đổi trạng thái đơn;
    // yêu cầu Kho lập phiếu nhập trả nháp và báo người phụ trách. Chứng từ đảo, phiếu nhập trả của chứng từ như vậy
    // cũng không ghi công nợ.
    const unaccounted = originalId
      ? await issuedUnaccounted(client, orderId, originalId)
      : order.status === 'CANCELLED' || delivery?.status === 'CANCELLED';
    // Khoá hợp đồng trước dòng đơn (cùng thứ tự với huỷ hợp đồng nhả phần giữ).
    if (mode === 'issue') await recordContractReservationIssue(client, input.lines, actorId);

    const targets = (
      await client.query<{ id: string; order_line_id: string; material_id: string; planned_quantity: string; delivered_quantity: string; serials: string[] | null }>(
        `SELECT dl.id, dl.order_line_id, l.material_id, dl.planned_quantity, dl.delivered_quantity, dl.serials
           FROM crm_schema.delivery_lines dl
           JOIN crm_schema.sales_order_lines l ON l.id = dl.order_line_id
          WHERE dl.delivery_id = $1 AND l.material_kind <> 'SERVICE'
          ORDER BY l.line_no`,
        [deliveryId],
      )
    ).rows;
    const working: WorkingLine[] = targets.map((row) => ({
      id: row.id,
      orderLineId: row.order_line_id,
      materialId: row.material_id,
      plannedQuantity: Number(row.planned_quantity),
      deliveredQuantity: Number(row.delivered_quantity),
      serials: row.serials ?? [],
    }));
    let quantityTotal = 0;
    let costTotal = 0;
    const unmatched: string[] = [];
    for (const raw of input.lines) {
      const materialId = String(raw.materialId ?? '').toLowerCase();
      const quantity = Math.abs(Number(raw.quantity ?? 0));
      if (!isUuid(materialId) || !Number.isFinite(quantity) || quantity <= 0) continue;
      // Đảo và nhập trả luôn trừ; dòng nhập trong chứng từ xuất (điều chỉnh) cũng trừ.
      const reverse = mode !== 'issue' || raw.direction === 'IN';
      const allocations = allocateIssuedLine(
        working,
        {
          materialId,
          quantity,
          costAmount: Math.abs(Number(raw.costAmount ?? 0)) || 0,
          serials: Array.isArray(raw.serials) ? raw.serials.filter((serial) => typeof serial === 'string') : [],
        },
        reverse,
      );
      if (!allocations.length) {
        unmatched.push(String(raw.materialCode ?? materialId));
        continue;
      }
      for (const part of allocations) {
        const target = working.find((line) => line.id === part.lineId) as WorkingLine;
        const serials = reverse
          ? target.serials.filter((serial) => !part.serials.includes(serial))
          : [...target.serials, ...part.serials.filter((serial) => !target.serials.includes(serial))];
        target.deliveredQuantity = round3(Math.max(0, target.deliveredQuantity + part.quantity));
        target.serials = serials;
        quantityTotal = round3(quantityTotal + part.quantity);
        costTotal = round2(costTotal + part.cost);
        await client.query(
          `UPDATE crm_schema.delivery_lines
              SET delivered_quantity = $2, actual_cost = actual_cost + $3, serials = $4::text[]
            WHERE id = $1`,
          [target.id, target.deliveredQuantity, part.cost, serials],
        );
        await client.query(
          `UPDATE crm_schema.sales_order_lines
              SET delivered_quantity = GREATEST(delivered_quantity + $2, 0),
                  actual_cost = actual_cost + $3,
                  serials = CASE WHEN $4 THEN ARRAY(SELECT s FROM unnest(serials) s WHERE NOT (s = ANY($5::text[])))
                                 ELSE serials || ARRAY(SELECT s FROM unnest($5::text[]) s WHERE NOT (s = ANY(serials))) END,
                  reserved_quantity = CASE WHEN $2 > 0 AND reservation_status = 'HELD' THEN GREATEST(reserved_quantity - $2, 0)
                                           ELSE reserved_quantity END,
                  updated_at = now()
            WHERE id = $1`,
          [target.orderLineId, part.quantity, part.cost, reverse, part.serials],
        );
      }
    }
    // Dòng đơn dùng phần giữ (của hợp đồng hoặc của chính đơn) đã xuất đủ: phần giữ
    // của dòng sang Đã xuất đủ (T8-09, T8-12). Chứng từ đảo, nhập trả không trả lại
    // (Kho cũng không trả phần giữ khi đảo).
    if (mode === 'issue') await completeReservationLines(client, orderId);
    await client.query(
      `UPDATE crm_schema.delivery_issue_documents SET quantity = $2, cost_amount = $3 WHERE document_id = $1`,
      [documentId, quantityTotal, costTotal],
    );

    const returnedAll = working.every((line) => line.deliveredQuantity <= 0);
    if (mode === 'issue') {
      await client.query(
        `UPDATE crm_schema.delivery_plans
            SET status = 'ISSUED', issued_at = COALESCE($2::timestamptz, now()),
                issue_document_id = COALESCE(issue_document_id, $3::uuid), issue_document_code = COALESCE(issue_document_code, $4),
                updated_at = now()
          WHERE id = $1`,
        [deliveryId, isoOrNull(input.postedAt), documentId, input.documentCode],
      );
      if (delivery?.status !== 'ISSUED' && !unaccounted) await markServiceLinesDelivered(client, deliveryId, 1);
    } else if (mode === 'reversal' && returnedAll) {
      await client.query(`UPDATE crm_schema.delivery_plans SET status = 'REVERSED', updated_at = now() WHERE id = $1`, [deliveryId]);
      await markServiceLinesDelivered(client, deliveryId, -1);
    } else if (mode === 'return') {
      // Trả hết hàng kho: đợt Đã nhập trả (REVERSED); dịch vụ đã giao giữ nguyên ghi nhận và công nợ (quyết định 4).
      if (returnedAll) await client.query(`UPDATE crm_schema.delivery_plans SET status = 'REVERSED', updated_at = now() WHERE id = $1`, [deliveryId]);
      await writeAuditLog(client, {
        entityType: SALES_ORDER_AUDIT_ENTITY,
        entityId: orderId,
        action: DELIVERY_RETURNED_ACTION,
        actorId,
        reason: `Kho đã ghi sổ phiếu nhập trả ${input.documentCode ?? ''} của đợt ${delivery?.code ?? ''}: trả ${Math.abs(quantityTotal)}${returnedAll ? ', đã trả hết hàng của đợt' : ', còn hàng chưa trả'}${unaccounted ? '; chứng từ xuất gốc không ghi công nợ nên không ghi bút đảo' : ''}.`,
        metadata: {
          code: order.code,
          deliveryId,
          deliveryCode: delivery?.code ?? null,
          documentId,
          documentCode: input.documentCode,
          originalDocumentId: originalId,
          quantity: quantityTotal,
          ...(unmatched.length ? { unmatchedMaterials: unmatched } : {}),
        },
      });
      await markDeliveryReturned(client, tenantId, {
        deliveryId,
        documentId,
        documentCode: input.documentCode,
        quantity: Math.abs(quantityTotal),
        fullyReturned: returnedAll,
        actorId,
      });
    }
    if (unaccounted) {
      if (mode !== 'return') {
        await writeAuditLog(client, {
          entityType: SALES_ORDER_AUDIT_ENTITY,
          entityId: orderId,
          action: mode === 'reversal' ? 'reverse-delivery' : ISSUED_UNACCOUNTED_ACTION,
          actorId,
          reason:
            mode === 'reversal'
              ? `Kho đảo chứng từ ${input.documentCode ?? ''} của chứng từ xuất không ghi công nợ; không ghi lại công nợ, doanh số.`
              : `Kho đã ghi sổ xuất chứng từ ${input.documentCode ?? ''} cho ${order.status === 'CANCELLED' ? 'đơn đã huỷ' : 'đợt giao đã bỏ'}; không ghi công nợ, doanh số. Đã yêu cầu Kho lập phiếu nhập trả nháp.`,
          metadata: {
            code: order.code,
            deliveryId,
            deliveryCode: delivery?.code ?? null,
            documentId,
            documentCode: input.documentCode,
            quantity: quantityTotal,
          },
        });
      }
      if (mode === 'issue') {
        // Hàng đã rời kho cho đơn hay đợt đã huỷ: yêu cầu Kho lập phiếu nhập trả nháp (lệnh gửi sau commit).
        await requestDeliveryReturn(client, {
          deliveryId,
          documentId,
          reason: `Kho xuất chứng từ ${input.documentCode ?? ''} cho ${order.status === 'CANCELLED' ? `đơn đã huỷ ${order.code}` : `đợt đã bỏ của đơn ${order.code}`}.`,
          actorId: null,
        });
        await writeDeliveryIssued(client, tenantId, {
          orderId,
          orderCode: order.code,
          ownerUserId: order.ownerUserId,
          deliveryId,
          deliveryCode: delivery?.code ?? '',
          documentId,
          documentCode: input.documentCode,
          actorId,
          attention: true,
        });
      }
      await client.query(`UPDATE crm_schema.sales_orders SET revision = revision + 1, updated_at = now() WHERE id = $1`, [orderId]);
      return 'applied';
    }
    // Dòng giao cho báo cáo doanh thu (T7-01): chứng từ đảo, nhập trả ghi dòng âm.
    await recordSalesFacts(client, {
      orderId,
      deliveryId,
      before: factsBefore,
      sourceType: 'stock_issue',
      documentId,
      documentCode: input.documentCode,
      reversesDocumentId: originalId,
      deliveredAt: isoOrNull(input.postedAt),
      deliveredDate: vietnamDateOf(input.postedAt),
    });
    // Ghi nợ theo phần vừa giao (D3, T5-04) trước khi xét tự Hoàn tất; đảo, nhập trả ghi bút đảo vào khoản nợ gốc.
    await recognizeOrderDelivery(client, {
      orderId,
      deliveryId,
      before: deliveredBefore,
      sourceType: 'stock_issue',
      sourceId: documentId,
      reversesSourceId: originalId,
      documentCode: input.documentCode,
      date: vietnamDateOf(input.postedAt),
      actorId,
    });
    await refreshOrderProgress(client, tenantId, orderId, balances, {
      action: mode === 'issue' ? 'deliver' : mode === 'reversal' ? 'reverse-delivery' : DELIVERY_RETURNED_ACTION,
      actorId,
      metadata: {
        deliveryCode: delivery?.code ?? null,
        documentCode: input.documentCode,
        quantity: quantityTotal,
        ...(unmatched.length ? { unmatchedMaterials: unmatched } : {}),
      },
    });
    // Đợt vừa sang Đã xuất kho: báo người phụ trách đơn (thông báo có link mở đơn).
    if (mode === 'issue' && delivery?.status !== 'ISSUED') {
      await writeDeliveryIssued(client, tenantId, {
        orderId,
        orderCode: order.code,
        ownerUserId: order.ownerUserId,
        deliveryId,
        deliveryCode: delivery?.code ?? '',
        documentId,
        documentCode: input.documentCode,
        actorId,
        attention: false,
      });
    }
    await client.query(`UPDATE crm_schema.sales_orders SET revision = revision + 1, updated_at = now() WHERE id = $1`, [orderId]);
    return 'applied';
  });
}

/**
 * Kho đảo một phiếu nhập trả đã ghi sổ của đợt (hàng lại ra phía khách): không tự cộng lại số đã giao, công nợ; ghi
 * nhật ký cần xử lý tay (một lần mỗi phiếu đảo) và báo người phụ trách.
 */
async function applyReturnReversed(database: CrmDatabase, tenantId: string, payload: StockReturnedPayload): Promise<'applied' | 'ignored'> {
  const deliveryId = payload.sourceId as string;
  const documentId = payload.documentId as string;
  return database.transaction(tenantId, async (client) => {
    const found = await client.query<{ order_id: string }>(`SELECT order_id FROM crm_schema.delivery_plans WHERE id = $1`, [deliveryId]);
    const orderId = found.rows[0]?.order_id;
    if (!orderId) return 'ignored';
    const order = await lockOrder(client, orderId, null);
    const claimed = await client.query(
      `INSERT INTO crm_schema.delivery_issue_documents (document_id, delivery_id, document_code, reverses_document_id)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (document_id) DO NOTHING
       RETURNING document_id`,
      [documentId, deliveryId, (payload.documentCode ?? '').slice(0, 100) || documentId, payload.reversesDocumentId],
    );
    if (!claimed.rows.length) return 'ignored';
    const delivery = (await client.query<{ code: string }>(`SELECT code FROM crm_schema.delivery_plans WHERE id = $1`, [deliveryId])).rows[0];
    await writeAuditLog(client, {
      entityType: SALES_ORDER_AUDIT_ENTITY,
      entityId: orderId,
      action: 'return-reversed',
      actorId: eventActorId(payload),
      reason: `Kho đã đảo phiếu nhập trả bằng chứng từ ${payload.documentCode ?? ''} của đợt ${delivery?.code ?? ''}; Bán hàng không tự ghi lại số đã giao, công nợ. Cần xử lý tay.`,
      metadata: { code: order.code, deliveryId, deliveryCode: delivery?.code ?? null, documentId, documentCode: payload.documentCode ?? null, reversesDocumentId: payload.reversesDocumentId },
    });
    await writeDeliveryIssued(client, tenantId, {
      orderId,
      orderCode: order.code,
      ownerUserId: order.ownerUserId,
      deliveryId,
      deliveryCode: delivery?.code ?? '',
      documentId,
      documentCode: payload.documentCode ?? null,
      actorId: eventActorId(payload),
      attention: true,
      title: 'Kho đã đảo phiếu nhập trả',
      summary: `Kho đã đảo phiếu nhập trả của đợt ${delivery?.code ?? ''} (đơn ${order.code}) bằng chứng từ ${payload.documentCode ?? ''}; hàng lại ở phía khách. Bán hàng không tự ghi lại số đã giao, công nợ: cần xử lý tay.`,
    });
    await client.query(`UPDATE crm_schema.sales_orders SET revision = revision + 1, updated_at = now() WHERE id = $1`, [orderId]);
    return 'applied';
  });
}

/** Chứng từ xuất gốc đã được áp mà không ghi công nợ (Kho xuất cho đơn hoặc đợt đã huỷ). */
async function issuedUnaccounted(client: CrmSqlClient, orderId: string, documentId: string): Promise<boolean> {
  const result = await client.query(
    `SELECT 1 FROM crm_schema.audit_log
      WHERE entity_type = $1 AND entity_id = $2 AND action = $3 AND metadata->>'documentId' = $4
      LIMIT 1`,
    [SALES_ORDER_AUDIT_ENTITY, orderId, ISSUED_UNACCOUNTED_ACTION, documentId],
  );
  return result.rows.length > 0;
}

/** `crm.delivery.issued` qua outbox, trong transaction áp chứng từ. */
async function writeDeliveryIssued(
  client: CrmSqlClient,
  tenantId: string,
  input: {
    readonly orderId: string;
    readonly orderCode: string;
    readonly ownerUserId: string;
    readonly deliveryId: string;
    readonly deliveryCode: string;
    readonly documentId: string;
    readonly documentCode: string | null;
    readonly actorId: string | null;
    readonly attention: boolean;
    /** Thay tiêu đề, nội dung mặc định (phiếu nhập trả bị Kho đảo). */
    readonly title?: string;
    readonly summary?: string;
  },
): Promise<void> {
  const document = input.documentCode ? ` (chứng từ ${input.documentCode})` : '';
  const payload: CrmDeliveryIssuedPayload = {
    orderId: input.orderId,
    orderCode: input.orderCode,
    deliveryId: input.deliveryId,
    deliveryCode: input.deliveryCode,
    documentId: input.documentId,
    documentCode: input.documentCode,
    attention: input.attention,
    ownerUserId: input.ownerUserId,
    actorUserId: input.actorId,
    recipientUserIds: [input.ownerUserId],
    title: input.title ?? (input.attention ? 'Kho đã xuất hàng của đơn đã huỷ' : 'Kho đã xuất đợt giao'),
    summary:
      input.summary ??
      (input.attention
        ? `Kho đã ghi sổ xuất đợt ${input.deliveryCode}${document} dù đơn ${input.orderCode} hoặc đợt đã huỷ; không ghi công nợ. Hệ thống đã tạo phiếu nhập trả nháp ở Kho, chờ thủ kho ghi sổ.`
        : `Kho đã xuất đợt ${input.deliveryCode}${document} của đơn ${input.orderCode}.`),
    deepLink: salesOrderDeepLink(input.orderId),
  };
  await writeCrmOutbox(client, tenantId, { type: CRM_DELIVERY_ISSUED, aggregateType: 'crm-delivery', aggregateId: input.deliveryId, payload });
}

/**
 * Kho huỷ chứng từ xuất nháp của một đợt giao (thủ kho bấm Huỷ, hoặc Bán hàng huỷ qua API nội bộ): đợt Đã yêu cầu
 * xuất của đúng chứng từ đó về Kế hoạch để người bán sửa hoặc yêu cầu xuất lại; nhật ký "Kho đã huỷ yêu cầu xuất",
 * báo người phụ trách đơn. Nhận trùng, chứng từ cũ (đợt đã sang chứng từ khác), đợt đã xuất, đợt đã huỷ theo đơn:
 * bỏ qua. Khoá đơn rồi đợt như `applyStockIssued`, nên huỷ và xuất của cùng đợt đến cùng lúc vẫn tuần tự; Kho không
 * cho một chứng từ vừa ghi sổ vừa huỷ. Không tăng `revision` của đơn: chỉ trạng thái đợt đổi, người đang mở đơn vẫn
 * thao tác tiếp được (service đọc lại đơn trước mỗi thao tác).
 */
export async function applyIssueRequestCancelled(
  database: CrmDatabase,
  tenantId: string,
  payload: StockDocumentCancelledPayload,
): Promise<'applied' | 'ignored'> {
  if (payload.sourceType !== CRM_DELIVERY_SOURCE_TYPE || !isUuid(payload.sourceId) || !isUuid(payload.documentId)) return 'ignored';
  const deliveryId = payload.sourceId;
  const documentId = payload.documentId;
  if (payload.docType === 'RECEIPT_SALES_RETURN') return applyReturnCancelled(database, tenantId, payload);
  return database.transaction(tenantId, async (client) => {
    const found = await client.query<{ order_id: string }>(`SELECT order_id FROM crm_schema.delivery_plans WHERE id = $1`, [deliveryId]);
    const orderId = found.rows[0]?.order_id;
    if (!orderId) return 'ignored';
    await lockOrder(client, orderId, null);
    const note = payload.reason?.trim();
    // Bán hàng tự rút yêu cầu nhưng sự kiện đến trước khi service ghi xong: ghi là người bán rút, không báo "Kho đã huỷ".
    const bySales = payload.cancelledBySource === true;
    const reverted = await revertDeliveryRequest(client, tenantId, {
      orderId,
      deliveryId,
      documentId,
      by: bySales ? 'SALES' : 'INVENTORY',
      actorId: eventActorId(payload),
      reason: note ? `${bySales ? 'Rút yêu cầu xuất' : 'Kho đã huỷ chứng từ xuất'} ${payload.documentCode ?? ''}: ${note.slice(0, 500)}` : null,
    });
    return reverted ? 'applied' : 'ignored';
  });
}

/**
 * Thủ kho huỷ phiếu nhập trả nháp của một đợt (`inventory.stock-document.cancelled`, loại RECEIPT_SALES_RETURN): đợt
 * đang chờ đúng phiếu đó sang Kho huỷ phiếu nhập trả, báo người phụ trách; số đã giao, công nợ giữ nguyên. Phiếu cũ,
 * nhận trùng: bỏ qua.
 */
export async function applyReturnCancelled(
  database: CrmDatabase,
  tenantId: string,
  payload: StockDocumentCancelledPayload,
): Promise<'applied' | 'ignored'> {
  if (payload.sourceType !== CRM_DELIVERY_SOURCE_TYPE || !isUuid(payload.sourceId) || !isUuid(payload.documentId)) return 'ignored';
  const deliveryId = payload.sourceId;
  const documentId = payload.documentId;
  return database.transaction(tenantId, async (client) => {
    const found = await client.query<{ order_id: string }>(`SELECT order_id FROM crm_schema.delivery_plans WHERE id = $1`, [deliveryId]);
    const orderId = found.rows[0]?.order_id;
    if (!orderId) return 'ignored';
    await lockOrder(client, orderId, null);
    const cancelled = await markDeliveryReturnCancelled(client, tenantId, {
      deliveryId,
      documentId,
      documentCode: payload.documentCode ?? null,
      actorId: eventActorId(payload),
      reason: payload.reason?.trim() || null,
    });
    // Không tăng `revision` (như huỷ yêu cầu xuất): chỉ trạng thái nhập trả của đợt đổi.
    return cancelled ? 'applied' : 'ignored';
  });
}

/**
 * Kho báo phần giữ hết hạn (T4-13): dòng đơn (hoặc hợp đồng và các đơn đang
 * dùng phần giữ đó) mất phần giữ; báo người phụ trách. Trạng thái đơn không đổi.
 * Phần giữ không còn khớp (đã nhả, đã thay) thì bỏ qua.
 */
export async function applyReservationExpired(
  database: CrmDatabase,
  tenantId: string,
  payload: ReservationExpiredPayload,
): Promise<'applied' | 'ignored'> {
  const code = payload.reservationCode?.trim();
  if (!code || !isUuid(payload.sourceId)) return 'ignored';
  const sourceId = payload.sourceId;
  const actorId = eventActorId(payload);
  if (payload.sourceType === CRM_ORDER_SOURCE_TYPE) {
    return database.transaction(tenantId, async (client) => {
      const lost = await expireOrderLines(client, `order_id = $2 AND reservation_code = $1`, [code, sourceId]);
      if (!lost) return 'ignored';
      await notifyOrderLost(client, tenantId, sourceId, code, actorId);
      return 'applied';
    });
  }
  if (payload.sourceType === CRM_CONTRACT_SOURCE_TYPE) {
    return database.transaction(tenantId, async (client) => {
      const contract = await client.query<{ code: string; owner_user_id: string; status: string }>(
        `UPDATE crm_schema.contracts SET reservation_status = 'EXPIRED', updated_at = now()
          WHERE id = $1 AND reservation_code = $2 AND reservation_status = 'HELD'
          RETURNING code, owner_user_id, status`,
        [sourceId, code],
      );
      const row = contract.rows[0];
      if (!row) return 'ignored';
      await writeAuditLog(client, {
        entityType: CONTRACT_AUDIT_ENTITY,
        entityId: sourceId,
        action: 'reservation-expired',
        actorId,
        reason: `Phần giữ hàng ${code} ở Kho đã hết hạn.`,
        metadata: { code: row.code, reservationCode: code },
      });
      const payloadOut: CrmReservationLostPayload = {
        orderId: null,
        contractId: sourceId,
        code: row.code,
        reservationCode: code,
        actorUserId: null,
        recipientUserIds: [row.owner_user_id],
        summary: `Phần giữ hàng ${code} của hợp đồng ${row.code} đã hết hạn ở Kho; hàng không còn được giữ.`,
        deepLink: contractDeepLink(sourceId),
      };
      await writeCrmOutbox(client, tenantId, { type: CRM_CONTRACT_RESERVATION_LOST, aggregateType: 'crm-contract', aggregateId: sourceId, payload: payloadOut });
      // Đơn đang dùng phần giữ của hợp đồng cũng mất phần giữ.
      const orders = await client.query<{ order_id: string }>(
        `UPDATE crm_schema.sales_order_lines
            SET reservation_status = 'EXPIRED', reserved_quantity = 0, reservation_lost_at = now(), updated_at = now()
          WHERE reservation_code = $1 AND reservation_source = 'CONTRACT' AND reservation_status = 'HELD'
          RETURNING order_id`,
        [code],
      );
      for (const orderId of new Set(orders.rows.map((line) => line.order_id))) await notifyOrderLost(client, tenantId, orderId, code, actorId);
      return 'applied';
    });
  }
  return 'ignored';
}

/**
 * Cộng số Kho đã xuất theo phần giữ của hợp đồng (dòng có `reservationId` là
 * phần giữ của hợp đồng); đủ số đã giữ của mọi mặt hàng thì phần giữ sang Đã
 * xuất đủ, như trạng thái Xuất đủ bên Kho. Chứng từ đảo không trừ lại vì Kho
 * cũng không trả phần giữ khi đảo.
 */
export async function recordContractReservationIssue(
  client: CrmSqlClient,
  lines: NonNullable<StockIssuedPayload['lines']>,
  actorId: string | null = null,
): Promise<void> {
  const byReservation = new Map<string, Map<string, number>>();
  for (const raw of lines) {
    const reservationId = String(raw.reservationId ?? '').toLowerCase();
    const materialId = String(raw.materialId ?? '').toLowerCase();
    const quantity = Math.abs(Number(raw.quantity ?? 0));
    if (raw.direction === 'IN' || !isUuid(reservationId) || !isUuid(materialId) || !Number.isFinite(quantity) || quantity <= 0) continue;
    const issued = byReservation.get(reservationId) ?? new Map<string, number>();
    issued.set(materialId, round3((issued.get(materialId) ?? 0) + quantity));
    byReservation.set(reservationId, issued);
  }
  for (const [reservationId, issued] of byReservation) {
    const contract = (
      await client.query<{ id: string; code: string; reservation_code: string | null; reservation_issued: Record<string, number | string> | null }>(
        `SELECT id, code, reservation_code, reservation_issued FROM crm_schema.contracts
          WHERE reservation_id = $1 AND reservation_status = 'HELD' FOR UPDATE`,
        [reservationId],
      )
    ).rows[0];
    if (!contract) continue;
    const total: Record<string, number> = {};
    for (const [materialId, quantity] of Object.entries(contract.reservation_issued ?? {})) total[materialId] = Number(quantity) || 0;
    for (const [materialId, quantity] of issued) total[materialId] = round3((total[materialId] ?? 0) + quantity);
    const covered = (
      await client.query<{ material_id: string; quantity: string }>(
        `SELECT material_id, sum(quantity) AS quantity FROM crm_schema.contract_lines
          WHERE contract_id = $1 AND material_kind <> 'SERVICE' AND quantity IS NOT NULL
          GROUP BY material_id`,
        [contract.id],
      )
    ).rows;
    const completed = covered.length > 0 && covered.every((row) => (total[row.material_id] ?? 0) >= Number(row.quantity));
    await client.query(
      `UPDATE crm_schema.contracts
          SET reservation_issued = $2::jsonb,
              reservation_status = CASE WHEN $3 THEN 'COMPLETED' ELSE reservation_status END,
              updated_at = now()
        WHERE id = $1`,
      [contract.id, JSON.stringify(total), completed],
    );
    if (completed) {
      await writeAuditLog(client, {
        entityType: CONTRACT_AUDIT_ENTITY,
        entityId: contract.id,
        action: 'reservation-completed',
        actorId,
        reason: `Kho đã xuất đủ phần giữ hàng ${contract.reservation_code ?? ''}.`,
        metadata: { code: contract.code, reservationCode: contract.reservation_code },
      });
    }
  }
}

/**
 * Dòng hàng kho của đơn đang dùng phần giữ (Đang giữ) đã giao đủ số đặt: phần
 * giữ của dòng sang Đã xuất đủ (COMPLETED), số đang giữ về 0. Áp cho cả phần giữ
 * của hợp đồng (T8-09) lẫn phần giữ của chính đơn (T8-12). Trả số dòng đổi.
 */
export async function completeReservationLines(client: CrmSqlClient, orderId: string): Promise<number> {
  const result = await client.query<{ id: string }>(
    `UPDATE crm_schema.sales_order_lines
        SET reservation_status = 'COMPLETED', reserved_quantity = 0, updated_at = now()
      WHERE order_id = $1 AND reservation_source IN ('CONTRACT', 'ORDER') AND reservation_status = 'HELD'
        AND material_kind <> 'SERVICE' AND delivered_quantity >= quantity
      RETURNING id`,
    [orderId],
  );
  return result.rows.length;
}

/**
 * Kho báo phần giữ đã nhả (người dùng Kho nhả tay, hoặc lệnh nhả của chính Bán
 * hàng): hợp đồng, dòng đơn còn "Đang giữ" phần giữ đó sang Đã nhả. Lệnh nhả do
 * Bán hàng gửi đã đánh dấu trước nên sự kiện về sau bị bỏ qua.
 */
export async function applyReservationReleased(
  database: CrmDatabase,
  tenantId: string,
  payload: ReservationExpiredPayload,
): Promise<'applied' | 'ignored'> {
  const code = payload.reservationCode?.trim();
  if (!code || !isUuid(payload.sourceId)) return 'ignored';
  const sourceId = payload.sourceId;
  if (payload.sourceType !== CRM_ORDER_SOURCE_TYPE && payload.sourceType !== CRM_CONTRACT_SOURCE_TYPE) return 'ignored';
  const actorId = eventActorId(payload);
  return database.transaction(tenantId, async (client) => {
    let applied = false;
    if (payload.sourceType === CRM_CONTRACT_SOURCE_TYPE) {
      const contract = await client.query<{ code: string }>(
        `UPDATE crm_schema.contracts SET reservation_status = 'RELEASED', updated_at = now()
          WHERE id = $1 AND reservation_code = $2 AND reservation_status = 'HELD'
          RETURNING code`,
        [sourceId, code],
      );
      const row = contract.rows[0];
      if (row) {
        applied = true;
        await writeAuditLog(client, {
          entityType: CONTRACT_AUDIT_ENTITY,
          entityId: sourceId,
          action: 'reservation-released',
          actorId,
          reason: `Phần giữ hàng ${code} đã được nhả ở Kho.`,
          metadata: { code: row.code, reservationCode: code },
        });
      }
    }
    // Phần giữ của hợp đồng không còn Đang giữ (đã xuất đủ, đã nhả): dòng đơn giữ nguyên.
    if (payload.sourceType === CRM_CONTRACT_SOURCE_TYPE && !applied) return 'ignored';
    const lines = await client.query<{ order_id: string }>(
      `UPDATE crm_schema.sales_order_lines
          SET reservation_status = 'RELEASED', reserved_quantity = 0, updated_at = now()
        WHERE reservation_code = $1 AND reservation_status = 'HELD'
          AND (reservation_source = 'CONTRACT' OR order_id = $2)
        RETURNING order_id`,
      [code, sourceId],
    );
    for (const orderId of new Set(lines.rows.map((line) => line.order_id))) {
      applied = true;
      const order = (
        await client.query<{ code: string }>(
          `UPDATE crm_schema.sales_orders SET revision = revision + 1, updated_at = now() WHERE id = $1 RETURNING code`,
          [orderId],
        )
      ).rows[0];
      await writeAuditLog(client, {
        entityType: SALES_ORDER_AUDIT_ENTITY,
        entityId: orderId,
        action: 'reservation-released',
        actorId,
        reason: `Phần giữ hàng ${code} đã được nhả ở Kho.`,
        metadata: { code: order?.code ?? null, reservationCode: code },
      });
    }
    return applied ? 'applied' : 'ignored';
  });
}

async function expireOrderLines(client: CrmSqlClient, condition: string, values: unknown[]): Promise<number> {
  const result = await client.query<{ id: string }>(
    `UPDATE crm_schema.sales_order_lines
        SET reservation_status = 'EXPIRED', reserved_quantity = 0, reservation_lost_at = now(), updated_at = now()
      WHERE ${condition} AND reservation_status = 'HELD'
      RETURNING id`,
    values,
  );
  return result.rows.length;
}

/** Nhật ký và thông báo cho người phụ trách đơn khi dòng đơn mất phần giữ. */
async function notifyOrderLost(
  client: CrmSqlClient,
  tenantId: string,
  orderId: string,
  reservationCode: string,
  actorId: string | null,
) {
  const order = (
    await client.query<{ code: string; owner_user_id: string; status: string }>(
      `UPDATE crm_schema.sales_orders SET revision = revision + 1, updated_at = now() WHERE id = $1
       RETURNING code, owner_user_id, status`,
      [orderId],
    )
  ).rows[0];
  if (!order) return;
  await writeAuditLog(client, {
    entityType: SALES_ORDER_AUDIT_ENTITY,
    entityId: orderId,
    action: 'reservation-expired',
    actorId,
    reason: `Phần giữ hàng ${reservationCode} ở Kho đã hết hạn.`,
    metadata: { code: order.code, reservationCode },
  });
  if (['CANCELLED', 'DONE', 'DELIVERED'].includes(order.status)) return;
  const payload: CrmReservationLostPayload = {
    orderId,
    contractId: null,
    code: order.code,
    reservationCode,
    actorUserId: null,
    recipientUserIds: [order.owner_user_id],
    summary: `Phần giữ hàng của đơn ${order.code} đã hết hạn ở Kho; phần chưa giao không còn được giữ.`,
    deepLink: salesOrderDeepLink(orderId),
  };
  await writeCrmOutbox(client, tenantId, { type: CRM_ORDER_RESERVATION_LOST, aggregateType: 'crm-order', aggregateId: orderId, payload });
}

function isoOrNull(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const time = Date.parse(value);
  return Number.isNaN(time) ? null : new Date(time).toISOString();
}
