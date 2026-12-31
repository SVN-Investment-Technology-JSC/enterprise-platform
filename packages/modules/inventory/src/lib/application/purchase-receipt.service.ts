import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  PROCEDURE_PURCHASE_SOURCE_TYPE,
  procedurePurchaseReceiptKey,
  type PurchaseReceiptDocumentRef,
  type PurchaseReceiptListResponse,
  type PurchaseReceiptOrder,
  type PurchaseReceiptOrderLine,
  type PurchaseReceiptStatus,
  type ReceivePurchaseRequest,
  type ReceivePurchaseResult,
  type StockDocument,
  type StockDocumentLotInput,
} from '@enterprise-platform/contracts-inventory';
import {
  DocumentIdempotencyConflictError,
  InventoryError,
  MaterialNotFoundError,
  WarehouseNotFoundError,
} from '../domain/inventory.error.js';
import { assertSerializedLine } from '../domain/stock-document-policy.js';
import { InventoryApplication, type InventoryActor } from './inventory.application.js';
import { INVENTORY_STORE, type InventoryStore } from './inventory-store.port.js';
import {
  PROCEDURE_INSTANCE_READER,
  type ProcedureInstanceReader,
  type ProcedurePurchaseOrder,
} from './procedure-instance-reader.port.js';
import type { MaterialProposalService } from './material-proposal.service.js';
import { StockDocumentService } from './stock-document.service.js';
import { STOCK_DOCUMENT_STORE, type StockDocumentStore } from './stock-document-store.port.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ORDER_CODE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,149}$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const MAX_LINES = 200;
/** Sai số so sánh số lượng thập phân (số lượng lưu tối đa 4 chữ số thập phân). */
const EPSILON = 1e-6;
/** Hồ sơ mua đã đóng ở Quy trình: không nhập được, không hiện cho thủ kho. */
const CLOSED_PROCEDURE_STATUSES = new Set(['cancelled', 'rejected', 'reversed']);

interface NormalizedLine {
  readonly materialCode: string;
  readonly quantity: number;
  readonly unitCost: number;
  readonly serials?: string[];
  readonly lot?: StockDocumentLotInput;
  readonly note?: string;
}

interface NormalizedRequest {
  readonly instanceId: string;
  readonly receiptKey: string;
  readonly warehouseCode: string;
  readonly documentDate?: string;
  readonly supplierName: string;
  readonly supplierAddress?: string;
  readonly invoiceNumber?: string;
  readonly note?: string;
  readonly lines: readonly NormalizedLine[];
}

/** Gộp dòng mua theo mã vật tư (một hồ sơ có thể ghi cùng mã nhiều dòng). */
export function orderedByMaterial(order: Pick<ProcedurePurchaseOrder, 'lines'>): Map<string, { quantity: number; materialName?: string; unit?: string }> {
  const merged = new Map<string, { quantity: number; materialName?: string; unit?: string }>();
  for (const line of order.lines) {
    const code = line.materialCode?.trim();
    const quantity = Number(line.quantity);
    if (!code || !Number.isFinite(quantity) || quantity <= 0) continue;
    const current = merged.get(code);
    merged.set(code, {
      quantity: (current?.quantity ?? 0) + quantity,
      materialName: current?.materialName ?? line.materialName,
      unit: current?.unit ?? line.unit,
    });
  }
  return merged;
}

/**
 * Số đã nhập theo mã vật tư của một hồ sơ mua: cộng dòng nhập của phiếu đã ghi sổ, trừ dòng của phiếu đảo
 * (phiếu đảo giữ nguyên nguồn và đổi chiều dòng).
 */
export function receivedByMaterial(documents: readonly StockDocument[], instanceId: string): Map<string, number> {
  const received = new Map<string, number>();
  for (const document of documents) {
    if (document.status !== 'POSTED' || document.sourceId?.toLowerCase() !== instanceId.toLowerCase()) continue;
    for (const line of document.lines) {
      const sign = line.direction === 'OUT' ? -1 : 1;
      received.set(line.materialCode, (received.get(line.materialCode) ?? 0) + sign * Number(line.quantity));
    }
  }
  return received;
}

/** Dòng hồ sơ mua kèm số đã nhập, còn lại; trạng thái nhập của cả hồ sơ. */
export function purchaseProgress(
  order: Pick<ProcedurePurchaseOrder, 'lines'>,
  received: ReadonlyMap<string, number>,
): { status: PurchaseReceiptStatus; lines: PurchaseReceiptOrderLine[] } {
  const lines: PurchaseReceiptOrderLine[] = [];
  for (const [materialCode, ordered] of orderedByMaterial(order)) {
    const got = Math.max(0, round(received.get(materialCode) ?? 0));
    lines.push({
      materialCode,
      ...(ordered.materialName ? { materialName: ordered.materialName } : {}),
      ...(ordered.unit ? { unit: ordered.unit } : {}),
      ordered: round(ordered.quantity),
      received: got,
      remaining: Math.max(0, round(ordered.quantity - got)),
    });
  }
  const anyReceived = lines.some((line) => line.received > EPSILON);
  const allReceived = lines.length > 0 && lines.every((line) => line.remaining <= EPSILON);
  return { status: allReceived ? 'RECEIVED' : anyReceived ? 'PARTIAL' : 'OPEN', lines };
}

function round(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

function documentRef(document: Pick<StockDocument, 'id' | 'code' | 'status' | 'postedAt'>): PurchaseReceiptDocumentRef {
  return {
    id: document.id,
    code: document.code,
    status: document.status,
    ...(document.postedAt ? { postedAt: document.postedAt } : {}),
  };
}

/**
 * Nhập mua theo hồ sơ mua của Quy trình (Posotec, mục 4.2): hồ sơ mua lập và duyệt ở Quy trình, bước Tài chính
 * tạo phiếu chi; Kho thấy hồ sơ trong danh sách "Chờ nhập mua", hàng về thì thủ kho nhập theo hoá đơn (đơn giá,
 * nhà cung cấp, số hoá đơn), nhận được nhiều đợt.
 *
 * Phiếu "Nhập mua hàng" gắn hồ sơ ghi sổ thẳng qua đường tin cậy `procedure_purchase` sau khi server hỏi lại Quy
 * trình: hồ sơ còn, đúng mã, đã qua phê duyệt (hoàn thành, hoặc đủ người duyệt dù còn bước chi tiền: hàng mua chịu
 * về trước vẫn nhập được). Số nhận mỗi mã không vượt số mua còn lại; mã không có trong hồ sơ bị từ chối.
 */
@Injectable()
export class PurchaseReceiptService {
  constructor(
    @Inject(STOCK_DOCUMENT_STORE) private readonly documents: StockDocumentStore,
    @Inject(INVENTORY_STORE) private readonly store: InventoryStore,
    private readonly inventory: InventoryApplication,
    private readonly stockDocuments: StockDocumentService,
    @Inject(PROCEDURE_INSTANCE_READER) private readonly procedures: ProcedureInstanceReader,
    private readonly proposals?: MaterialProposalService,
  ) {}

  /** Hồ sơ mua còn phải nhập, mới nhất trước; `includeReceived` gồm cả hồ sơ đã nhập đủ. */
  async list(actor: InventoryActor, includeReceived = false): Promise<PurchaseReceiptListResponse> {
    const orders = (await this.procedures.listPurchaseOrders(actor.tenantId)).filter(
      (order) => order.instanceId && !CLOSED_PROCEDURE_STATUSES.has(order.instanceStatus ?? ''),
    );
    const documents = await this.documentsOf(
      actor.tenantId,
      orders.map((order) => order.instanceId as string),
    );
    const items: PurchaseReceiptOrder[] = [];
    for (const order of orders) {
      const instanceId = order.instanceId as string;
      const own = documents.filter((document) => document.sourceId?.toLowerCase() === instanceId.toLowerCase());
      const progress = purchaseProgress(order, receivedByMaterial(own, instanceId));
      if (progress.status === 'RECEIVED' && !includeReceived) continue;
      items.push({
        orderCode: order.orderCode,
        instanceId,
        title: order.instanceTitle ?? `Hồ sơ mua từ ${order.parentCode}`,
        procedureStatus: order.instanceStatus ?? 'running',
        approvalsComplete: order.approvalsComplete,
        createdAt: order.createdAt,
        parentInstanceId: order.parentInstanceId,
        parentCode: order.parentCode,
        status: progress.status,
        lines: progress.lines,
        documents: own.filter((document) => document.status !== 'CANCELLED').map(documentRef),
      });
    }
    return { items: items.sort((a, b) => b.createdAt.localeCompare(a.createdAt)) };
  }

  async receive(actor: InventoryActor, orderCodeInput: string, input: ReceivePurchaseRequest): Promise<ReceivePurchaseResult> {
    if (!(actor.canWriteTransactions ?? actor.canManage)) {
      throw new InventoryError('ACCESS_DENIED', 'Bạn không có quyền ghi phát sinh tồn kho.', 403);
    }
    const orderCode = orderCodeInput?.trim() ?? '';
    if (!ORDER_CODE_PATTERN.test(orderCode)) {
      throw new InventoryError('VALIDATION', 'Mã hồ sơ mua không hợp lệ.');
    }
    const request = normalizeRequest(input);
    const requestHash = createHash('sha256')
      .update(
        JSON.stringify({
          orderCode,
          instanceId: request.instanceId,
          warehouseCode: request.warehouseCode,
          documentDate: request.documentDate ?? null,
          supplier: [request.supplierName, request.supplierAddress ?? null, request.invoiceNumber ?? null],
          lines: request.lines.map((line) => [line.materialCode, line.quantity, line.unitCost, line.serials ?? [], line.lot ?? null]),
        }),
      )
      .digest('hex');
    const key = procedurePurchaseReceiptKey(orderCode, request.receiptKey);

    // Gọi lại cùng khoá: kiểm nội dung trước, rồi trả phiếu cũ mà không nhập thêm.
    const existing = (await this.documents.findByIdempotencyPrefixes(actor.tenantId, [key])).find(
      (document) => document.idempotencyKey === key,
    );
    if (existing) {
      if (existing.requestHash !== requestHash) throw new DocumentIdempotencyConflictError(key);
      return this.result(actor.tenantId, orderCode, request.instanceId, existing.id, true);
    }

    const order = await this.assertReceivable(actor, orderCode, request.instanceId);
    if (!(await this.store.warehouse.findByCode(actor.tenantId, request.warehouseCode))) {
      throw new WarehouseNotFoundError(request.warehouseCode);
    }
    const received = receivedByMaterial(await this.documentsOf(actor.tenantId, [request.instanceId]), request.instanceId);
    assertWithinOrder(orderCode, order, received, request.lines);
    await this.assertSerials(actor, request.lines);

    const lines = await this.stockDocuments.prepareLines(
      actor.tenantId,
      'RECEIPT_PURCHASE',
      request.lines.map((line) => ({
        materialCode: line.materialCode,
        quantity: line.quantity,
        direction: 'IN' as const,
        unitCost: line.unitCost,
        ...(line.serials ? { serials: line.serials } : {}),
        ...(line.lot ? { lot: line.lot } : {}),
        ...(line.note ? { note: line.note } : {}),
      })),
    );
    const counterparty = await this.inventory.supplierCounterparty(actor, {
      name: request.supplierName,
      ...(request.supplierAddress ? { address: request.supplierAddress } : {}),
      ...(request.invoiceNumber ? { documentNumber: request.invoiceNumber } : {}),
    });
    const posted = await this.documents.createAndPost(
      actor.tenantId,
      {
        docType: 'RECEIPT_PURCHASE',
        warehouseCode: request.warehouseCode,
        sourceType: PROCEDURE_PURCHASE_SOURCE_TYPE,
        sourceId: request.instanceId,
        idempotencyKey: key,
        requestHash,
        documentDate: request.documentDate,
        note:
          request.note ??
          `Nhập mua theo hồ sơ ${orderCode} của Quy trình${request.invoiceNumber ? `, hoá đơn ${request.invoiceNumber}` : ''}.`,
        createdBy: actor.userId,
        lines,
      },
      actor.userId,
      { origin: 'procedure_purchase', ...(counterparty ? { counterparty } : {}) },
    );
    // Đề xuất vật tư gắn hồ sơ này đã nhập đủ thì tự đóng. Lỗi ở đây không làm hỏng phiếu nhập đã ghi sổ.
    await this.proposals?.settleFulfilledByPurchase(actor.tenantId, request.instanceId).catch(() => undefined);
    return this.result(actor.tenantId, orderCode, request.instanceId, posted.document.id, false, order);
  }

  private async documentsOf(tenantId: string, instanceIds: readonly string[]): Promise<StockDocument[]> {
    const found: StockDocument[] = [];
    const ids = [...new Set(instanceIds.filter((id) => UUID_PATTERN.test(id)))];
    for (let start = 0; start < ids.length; start += 100) {
      found.push(...(await this.documents.listBySources(tenantId, PROCEDURE_PURCHASE_SOURCE_TYPE, ids.slice(start, start + 100))));
    }
    return found;
  }

  private async result(
    tenantId: string,
    orderCode: string,
    instanceId: string,
    documentId: string,
    replayed: boolean,
    knownOrder?: ProcedurePurchaseOrder,
  ): Promise<ReceivePurchaseResult> {
    const documents = await this.documentsOf(tenantId, [instanceId]);
    const document = documents.find((item) => item.id === documentId);
    if (!document) throw new InventoryError('NOT_FOUND', `Không tìm thấy phiếu nhập của hồ sơ ${orderCode}.`, 404);
    const order =
      knownOrder ??
      (await this.procedures.listPurchaseOrders(tenantId)).find(
        (item) => item.orderCode === orderCode && item.instanceId === instanceId,
      );
    const progress = order ? purchaseProgress(order, receivedByMaterial(documents, instanceId)) : { status: 'PARTIAL' as const, lines: [] };
    return { orderCode, instanceId, document: documentRef(document), order: progress, replayed };
  }

  /** Hồ sơ mua phải còn, đúng mã, chưa đóng, đã qua phê duyệt; trả đơn mua (dòng vật tư) của hồ sơ. */
  private async assertReceivable(actor: InventoryActor, orderCode: string, instanceId: string): Promise<ProcedurePurchaseOrder> {
    const state = await this.procedures.instanceState(actor.tenantId, instanceId);
    if (!state) {
      throw new InventoryError('PROCEDURE_INSTANCE_NOT_FOUND', `Không tìm thấy hồ sơ mua ${orderCode} ở Quy trình.`, 404);
    }
    if (state.instanceCode !== orderCode) {
      throw new InventoryError('PROCEDURE_INSTANCE_MISMATCH', `Hồ sơ Quy trình đã chọn không phải hồ sơ mua ${orderCode}.`, 409);
    }
    if (CLOSED_PROCEDURE_STATUSES.has(state.status)) {
      const reason: Record<string, string> = {
        cancelled: 'đã bị huỷ',
        rejected: 'đã bị từ chối',
        reversed: 'đã bị huỷ hiệu lực',
      };
      throw new InventoryError('PROCEDURE_CLOSED', `Hồ sơ mua ${orderCode} ${reason[state.status]} ở Quy trình nên không nhập kho được.`, 409);
    }
    if (!state.approvalsComplete) {
      throw new InventoryError(
        'PROCEDURE_NOT_APPROVED',
        `Hồ sơ mua ${orderCode} chưa được duyệt xong ở Quy trình nên chưa nhập kho được.`,
        409,
      );
    }
    const order = (await this.procedures.listPurchaseOrders(actor.tenantId)).find(
      (item) => item.orderCode === orderCode && item.instanceId === instanceId,
    );
    if (!order) {
      throw new InventoryError('PURCHASE_ORDER_NOT_FOUND', `Hồ sơ ${orderCode} không phải hồ sơ mua có dòng vật tư.`, 404);
    }
    return order;
  }

  /** Hàng theo dõi serial phải gửi đủ serial (ISS-BE-005); hàng không theo serial thì không gửi serial. */
  private async assertSerials(actor: InventoryActor, lines: readonly NormalizedLine[]): Promise<void> {
    for (const [index, line] of lines.entries()) {
      const material = await this.store.material.findAnyByCode(actor.tenantId, line.materialCode);
      if (!material) throw new MaterialNotFoundError(line.materialCode);
      if (material.isSerialized) {
        assertSerializedLine(
          { lineNo: index + 1, materialCode: line.materialCode, quantity: line.quantity },
          line.serials?.length ?? 0,
          'request',
        );
      } else if (line.serials) {
        throw new InventoryError('VALIDATION', `Dòng ${index + 1}: ${line.materialCode} không theo dõi theo serial; bỏ danh sách serial.`);
      }
    }
  }
}

/** Mỗi mã phải có trong hồ sơ mua và tổng nhận lần này không vượt số còn phải nhập. */
function assertWithinOrder(
  orderCode: string,
  order: Pick<ProcedurePurchaseOrder, 'lines'>,
  received: ReadonlyMap<string, number>,
  lines: readonly NormalizedLine[],
): void {
  const ordered = orderedByMaterial(order);
  const incoming = new Map<string, number>();
  for (const line of lines) incoming.set(line.materialCode, (incoming.get(line.materialCode) ?? 0) + line.quantity);
  const problems: string[] = [];
  for (const [materialCode, quantity] of incoming) {
    const line = ordered.get(materialCode);
    if (!line) {
      problems.push(`${materialCode} không có trong hồ sơ mua`);
      continue;
    }
    const remaining = Math.max(0, round(line.quantity - (received.get(materialCode) ?? 0)));
    if (quantity > remaining + EPSILON) problems.push(`${materialCode} còn phải nhập ${remaining}, nhập ${quantity}`);
  }
  if (problems.length) {
    throw new InventoryError(
      'PURCHASE_OVER_RECEIPT',
      `Không nhập được theo hồ sơ mua ${orderCode}, chưa ghi dòng nào: ${problems.join('; ')}.`,
      409,
    );
  }
}

function normalizeRequest(input: ReceivePurchaseRequest | undefined): NormalizedRequest {
  const instanceId = input?.instanceId?.trim() ?? '';
  if (!input || !UUID_PATTERN.test(instanceId)) {
    throw new InventoryError('VALIDATION', 'Thiếu hoặc sai mã hồ sơ mua của Quy trình.');
  }
  const receiptKey = input.receiptKey?.trim() ?? '';
  if (!UUID_PATTERN.test(receiptKey)) throw new InventoryError('VALIDATION', 'Thiếu hoặc sai khoá chống lặp của lần nhập.');
  const warehouseCode = input.warehouseCode?.trim();
  if (!warehouseCode) throw new InventoryError('VALIDATION', 'Phải chọn kho nhập hàng.');
  const supplierName = input.supplierName?.trim();
  if (!supplierName) throw new InventoryError('VALIDATION', 'Phải nhập nhà cung cấp.');
  const documentDate = input.documentDate?.trim() || undefined;
  if (documentDate && (!DATE_PATTERN.test(documentDate) || Number.isNaN(Date.parse(documentDate)))) {
    throw new InventoryError('VALIDATION', 'Ngày chứng từ phải có dạng YYYY-MM-DD.');
  }
  if (!Array.isArray(input.lines) || input.lines.length === 0) {
    throw new InventoryError('VALIDATION', 'Lần nhập phải có ít nhất một dòng vật tư.');
  }
  if (input.lines.length > MAX_LINES) throw new InventoryError('VALIDATION', `Một lần nhập tối đa ${MAX_LINES} dòng.`);
  const lines = input.lines.map((line, index): NormalizedLine => {
    const lineNo = index + 1;
    const materialCode = line?.materialCode?.trim();
    if (!materialCode) throw new InventoryError('VALIDATION', `Dòng ${lineNo}: thiếu mã vật tư.`);
    const quantity = Number(line.quantity);
    if (!Number.isFinite(quantity) || quantity <= 0) {
      throw new InventoryError('VALIDATION', `Dòng ${lineNo}: số lượng phải là số dương.`);
    }
    const unitCost = Number(line.unitCost);
    if (!Number.isFinite(unitCost) || unitCost < 0) {
      throw new InventoryError('VALIDATION', `Dòng ${lineNo}: đơn giá phải là số không âm.`);
    }
    const serials = Array.isArray(line.serials) && line.serials.length ? line.serials.map((value: unknown) => String(value)) : undefined;
    return {
      materialCode,
      quantity,
      unitCost,
      ...(serials ? { serials } : {}),
      ...(line.lot ? { lot: line.lot } : {}),
      ...(line.note?.trim() ? { note: line.note.trim() } : {}),
    };
  });
  return {
    instanceId,
    receiptKey,
    warehouseCode,
    ...(documentDate ? { documentDate } : {}),
    supplierName,
    ...(input.supplierAddress?.trim() ? { supplierAddress: input.supplierAddress.trim() } : {}),
    ...(input.invoiceNumber?.trim() ? { invoiceNumber: input.invoiceNumber.trim() } : {}),
    ...(input.note?.trim() ? { note: input.note.trim() } : {}),
    lines,
  };
}
