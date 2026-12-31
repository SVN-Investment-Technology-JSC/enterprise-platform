import { createHash } from 'node:crypto';
import type {
  CancelPurchaseOrderRequest,
  PurchasePurpose,
  PurchasePurposeRef,
  RejectPurchaseOrderRequest,
  PurchaseDemandLine,
  PurchaseOrder,
  PurchaseOrderListQuery,
  SavePurchaseOrderRequest,
  ReceivePurchaseOrderRequest,
  ReceivePurchaseOrderResult,
  SaveSupplierRequest,
  StockDocument,
  StockDocumentLotInput,
  Supplier,
  SupplierListQuery,
} from '@enterprise-platform/contracts-inventory';
import {
  INVENTORY_PROCEDURE_SOURCE_TYPES,
  PURCHASE_ORDER_SOURCE_TYPE,
  PURCHASE_PURPOSES,
} from '@enterprise-platform/contracts-inventory';
import { INVENTORY_SETTINGS_DEFAULTS, normalizeInventorySetting } from './inventory-settings.js';
import { ApprovalEngine } from './approval-engine.js';
import type { ProcedureApprovalPort } from './procedure-approval.port.js';
import { PURCHASE_ORDER_STATUSES } from '@enterprise-platform/contracts-inventory';
import { DocumentIdempotencyConflictError, InventoryError, MaterialNotFoundError, WarehouseNotFoundError } from '../domain/inventory.error.js';
import { assertSerializedLine } from '../domain/stock-document-policy.js';
import type { InventoryApplication } from './inventory.application.js';
import type { MaterialProposalService } from './material-proposal.service.js';
import type { StockDocumentService } from './stock-document.service.js';
import type { StockDocumentStore } from './stock-document-store.port.js';
import {
  RECEIPT_EPSILON,
  RECEIVABLE_STATUSES,
  receiptProgress,
  receiptRef,
  receiptStatus,
  receivedByMaterialOfOrder,
  tracksReceipts,
} from './purchase-order-receipt.js';
import type { InventoryActor } from './inventory.application.js';
import type { InventoryStore } from './inventory-store.port.js';
import type { InventoryOrganizationPort } from './organization.port.js';
import type {
  OpenPurchaseLine,
  PurchaseOrderInput,
  PurchaseOrderLineInput,
  PurchasingStore,
  SupplierPatch,
} from './purchasing-store.port.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const SUPPLIER_CODE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,29}$/;
const MAX_LINES = 200;
const QUANTITY_MAX = 999_999_999;
const PRICE_MAX = 999_999_999_999;

const invalid = (code: string, message: string) => new InventoryError(code, message, 400);

function text(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : null;
}

const round = (value: number, digits: number): number => {
  const factor = 10 ** digits;
  return Math.round((value + Number.EPSILON) * factor) / factor;
};

function validDate(value: unknown, label: string): string | null {
  if (value === undefined || value === null || value === '') return null;
  const raw = typeof value === 'string' ? value.trim() : '';
  const parsed = DATE_PATTERN.test(raw) ? new Date(`${raw}T00:00:00Z`) : undefined;
  if (!parsed || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== raw) {
    throw invalid('INVALID_DATE', `${label} phải đúng dạng năm-tháng-ngày (YYYY-MM-DD).`);
  }
  return raw;
}

/** Thành phần cần để nhập kho theo đơn mua; thiếu thì đơn mua không có chức năng nhập kho. */
export interface PurchaseReceivingDeps {
  readonly documents: StockDocumentStore;
  readonly store: Pick<InventoryStore, 'material' | 'warehouse'>;
  readonly inventory: Pick<InventoryApplication, 'supplierCounterparty'>;
  readonly stockDocuments: Pick<StockDocumentService, 'prepareLines'>;
  readonly proposals?: Pick<MaterialProposalService, 'settleFulfilledByOrder'>;
}

interface ReceiveLine {
  readonly orderLineId: string;
  readonly quantity: number;
  readonly unitCost?: number;
  readonly serials?: string[];
  readonly lot?: StockDocumentLotInput;
  readonly note?: string;
}

/**
 * Mua hàng của Kho: nhà cung cấp và đơn mua. Đọc: `inventory.read`. Ghi: quyền ghi phát sinh kho
 * (`canWriteTransactions`, mặc định theo `canManage`). Đơn mua gộp tự do nhiều đề xuất vật tư hoặc tách một đề xuất
 * ra nhiều đơn; store chặn tổng số đặt vượt số cần của từng dòng đề xuất.
 */
export class PurchasingService {
  constructor(
    private readonly store: PurchasingStore,
    /** Đọc cài đặt `purchase.approval`. */
    private readonly inventory: Pick<InventoryStore, 'settings'>,
    /** Sơ đồ tổ chức để biết ai giữ chức danh duyệt; không đọc được thì từ chối (503), không cho qua. */
    organization?: InventoryOrganizationPort,
    /** Nhập kho theo đơn mua (phiếu nhập mua, tiến độ nhập, đóng đề xuất). */
    private readonly receiving?: PurchaseReceivingDeps,
    /** Duyệt theo Quy trình: mở, đọc và huỷ hồ sơ duyệt ở Quy trình. */
    procedures?: ProcedureApprovalPort,
    /** Đối soát đề xuất đang duyệt theo Quy trình trước khi tính nhu cầu cần mua. */
    private readonly proposalSync?: Pick<MaterialProposalService, 'syncProcedure'>,
  ) {
    this.engine = new ApprovalEngine(inventory, organization, procedures);
  }

  private readonly engine: ApprovalEngine;

  listSuppliers(actor: InventoryActor, query: SupplierListQuery): Promise<Supplier[]> {
    const status = query?.status === 'all' || query?.status === 'inactive' ? query.status : 'active';
    return this.store.listSuppliers(actor.tenantId, { status, search: text(query?.search, 100) ?? undefined });
  }

  async createSupplier(actor: InventoryActor, request: SaveSupplierRequest): Promise<Supplier> {
    this.assertCanWrite(actor);
    const name = text(request?.name, 200);
    if (!name) throw invalid('SUPPLIER_NAME_REQUIRED', 'Thiếu tên nhà cung cấp.');
    const rawCode = typeof request?.code === 'string' ? request.code.trim() : '';
    if (rawCode && !SUPPLIER_CODE_PATTERN.test(rawCode)) {
      throw invalid('INVALID_SUPPLIER_CODE', 'Mã nhà cung cấp chỉ gồm chữ, số, dấu chấm, gạch ngang, gạch dưới (tối đa 30 ký tự).');
    }
    return this.store.createSupplier(actor.tenantId, {
      code: rawCode ? rawCode.toUpperCase() : null,
      name,
      ...this.supplierDetails(request),
      isActive: request?.isActive ?? true,
      createdBy: this.userId(actor),
    });
  }

  async updateSupplier(actor: InventoryActor, id: string, request: Partial<SaveSupplierRequest>): Promise<Supplier> {
    this.assertCanWrite(actor);
    if (!UUID_PATTERN.test(String(id ?? ''))) throw new InventoryError('SUPPLIER_NOT_FOUND', 'Không tìm thấy nhà cung cấp.', 404);
    const patch: { -readonly [K in keyof SupplierPatch]: SupplierPatch[K] } = {};
    if (request?.name !== undefined) {
      const name = text(request.name, 200);
      if (!name) throw invalid('SUPPLIER_NAME_REQUIRED', 'Thiếu tên nhà cung cấp.');
      patch.name = name;
    }
    const details = this.supplierDetails(request ?? {}, true);
    Object.assign(patch, details);
    if (request?.isActive !== undefined) patch.isActive = Boolean(request.isActive);
    const updated = await this.store.updateSupplier(actor.tenantId, id, patch);
    if (!updated) throw new InventoryError('SUPPLIER_NOT_FOUND', 'Không tìm thấy nhà cung cấp.', 404);
    return updated;
  }

  async listOrders(actor: InventoryActor, query: PurchaseOrderListQuery): Promise<PurchaseOrder[]> {
    const status = PURCHASE_ORDER_STATUSES.find((value) => value === query?.status);
    const supplierId = typeof query?.supplierId === 'string' && UUID_PATTERN.test(query.supplierId) ? query.supplierId : undefined;
    const proposalId = typeof query?.proposalId === 'string' && UUID_PATTERN.test(query.proposalId) ? query.proposalId : undefined;
    const awaitingMe = query?.awaitingMe === true || String(query?.awaitingMe) === 'true';
    await this.syncProcedure(actor.tenantId);
    const orders = await this.store.listOrders(actor.tenantId, {
      status: awaitingMe ? 'PENDING_APPROVAL' : status,
      supplierId,
      proposalId,
      search: text(query?.search, 100) ?? undefined,
    });
    const decorated = await this.withApproval(actor, orders);
    return awaitingMe ? decorated.filter((order) => order.approval?.canApprove || order.approval?.procedure?.actionable) : decorated;
  }

  async getOrder(actor: InventoryActor, id: string): Promise<PurchaseOrder> {
    await this.syncProcedure(actor.tenantId);
    const order = UUID_PATTERN.test(String(id ?? '')) ? await this.store.getOrder(actor.tenantId, id) : null;
    if (!order) throw this.notFound();
    return (await this.withApproval(actor, [order]))[0];
  }

  /**
   * Nhu cầu cần mua (đề xuất đã duyệt, còn thiếu) kèm gợi ý cho thủ kho: số đang về chưa dành cho đề xuất nào, nhà cung
   * cấp và đơn giá gần nhất. Không tự tạo đơn: đơn mua cần nhà cung cấp, giá và số lượng do thủ kho quyết.
   */
  async demand(actor: InventoryActor): Promise<PurchaseDemandLine[]> {
    await this.proposalSync?.syncProcedure(actor.tenantId);
    const base = await this.store.demand(actor.tenantId);
    if (!base.length) return [];
    const codes = [...new Set(base.map((line) => line.materialCode))];
    const [open, history] = await Promise.all([this.store.openLines(actor.tenantId, codes), this.store.purchaseHistory(actor.tenantId, codes)]);
    const incoming = await this.incomingByMaterial(actor.tenantId, open);
    return base.map((line) => {
      const last = history.get(line.materialCode.toUpperCase());
      return {
        ...line,
        incoming: round(incoming.get(line.materialCode.toUpperCase()) ?? 0, 3),
        lastSupplier: last?.supplier ?? null,
        lastUnitPrice: last?.unitPrice ?? null,
      };
    });
  }

  /** Số đang về theo mã vật tư (viết hoa): số còn phải nhập của dòng đơn mở trừ phần đã gắn nguồn đề xuất. */
  private async incomingByMaterial(tenantId: string, lines: readonly OpenPurchaseLine[]): Promise<Map<string, number>> {
    const partial = [...new Set(lines.filter((line) => line.status === 'PARTIALLY_RECEIVED').map((line) => line.orderId))];
    const documents = this.receiving && partial.length ? await this.documentsOf(tenantId, partial) : [];
    const pools = new Map(partial.map((orderId) => [orderId, new Map(receivedByMaterialOfOrder(documents, orderId))]));
    const result = new Map<string, number>();
    for (const line of lines) {
      let remaining = line.quantity;
      const pool = pools.get(line.orderId);
      if (pool) {
        const take = Math.min(line.quantity, Math.max(0, pool.get(line.materialCode) ?? 0));
        pool.set(line.materialCode, (pool.get(line.materialCode) ?? 0) - take);
        remaining -= take;
      }
      const spare = Math.max(0, remaining - line.sourced);
      const key = line.materialCode.toUpperCase();
      result.set(key, (result.get(key) ?? 0) + spare);
    }
    return result;
  }

  async createOrder(actor: InventoryActor, request: SavePurchaseOrderRequest): Promise<PurchaseOrder> {
    this.assertCanWrite(actor);
    return this.store.createOrder(actor.tenantId, this.normalizeOrder(request), this.userId(actor));
  }

  async replaceOrder(actor: InventoryActor, id: string, request: SavePurchaseOrderRequest): Promise<PurchaseOrder> {
    this.assertCanWrite(actor);
    if (!UUID_PATTERN.test(String(id ?? ''))) throw this.notFound();
    const order = await this.store.replaceOrder(actor.tenantId, id, this.normalizeOrder(request));
    if (!order) throw this.notFound();
    return (await this.withApproval(actor, [order]))[0];
  }

  /**
   * Gửi duyệt (hoặc chốt ngay khi tenant không áp dụng duyệt đơn mua; mở hồ sơ ở Quy trình khi duyệt theo quy trình). Tenant
   * bật "bắt buộc có đề xuất đã duyệt" thì đơn phải có nguồn từ đề xuất đã duyệt mới gửi được.
   */
  async submitOrder(actor: InventoryActor, id: string): Promise<PurchaseOrder> {
    this.assertCanWrite(actor);
    if (!UUID_PATTERN.test(String(id ?? ''))) throw this.notFound();
    const current = await this.store.getOrder(actor.tenantId, id);
    if (!current) throw this.notFound();
    await this.assertProposalRule(actor.tenantId, current);
    const policy = await this.engine.policy(actor.tenantId, 'purchase-order');
    let instance: { id: string; code: string | null } | undefined;
    if (policy.mode === 'PROCEDURE' && current.status === 'DRAFT') {
      const round = (await this.store.approvalContexts(actor.tenantId, [id])).get(id)?.round ?? 1;
      instance = await this.engine.startProcedure(actor.tenantId, policy, {
        subject: 'purchase-order',
        sourceType: INVENTORY_PROCEDURE_SOURCE_TYPES['purchase-order'],
        sourceId: current.id,
        round,
        title: `Duyệt đơn mua ${current.code} - ${current.supplierName}`,
        initiatedBy: actor.userId,
        summary: {
          title: `Đơn mua ${current.code}`,
          items: [
            { label: 'Nhà cung cấp', value: current.supplierName },
            ...current.lines.slice(0, 25).map((line, index) => ({
              label: `Dòng ${index + 1}`,
              value: `${line.materialCode} - ${line.materialName}: ${line.quantity} ${line.unit} x ${line.unitPrice}`.slice(0, 1000),
            })),
          ],
          url: '/modules/inventory#stock/purchase',
          urlLabel: 'Mở đơn mua trong Kho',
        },
      });
    }
    let order: PurchaseOrder | null;
    try {
      order = await this.store.submitOrder(actor.tenantId, id, this.userId(actor), policy.mode === 'NOT_APPLICABLE', instance);
    } catch (error) {
      await this.discardProcedure(actor, instance);
      throw error;
    }
    if (!order) {
      await this.discardProcedure(actor, instance);
      throw this.notFound();
    }
    return (await this.withApproval(actor, [order]))[0];
  }

  /** Hồ sơ vừa mở mà đơn không ghi nhận được thì huỷ, để Quy trình không còn hồ sơ mồ côi. */
  private async discardProcedure(actor: InventoryActor, instance: { id: string } | undefined): Promise<void> {
    if (!instance) return;
    await this.engine.cancelProcedure(actor.tenantId, instance.id, actor.userId, 'Đơn mua không ghi nhận được lần gửi duyệt.').catch(() => undefined);
  }

  /** Cờ `purchase.rules`: bắt buộc đơn mua có nguồn từ đề xuất đã duyệt (mặc định tắt). */
  private async assertProposalRule(tenantId: string, order: PurchaseOrder): Promise<void> {
    const stored = await this.inventory.settings.get(tenantId, 'purchase.rules');
    const rules = stored ? normalizeInventorySetting('purchase.rules', stored.value) : INVENTORY_SETTINGS_DEFAULTS['purchase.rules'];
    if (!rules.requireApprovedProposal) return;
    if (order.proposalApproved !== 'APPROVED') {
      throw new InventoryError(
        'PROPOSAL_APPROVAL_REQUIRED',
        order.proposalApproved === 'NONE'
          ? 'Cài đặt Kho yêu cầu đơn mua phải có đề xuất vật tư đã duyệt: hãy gắn đề xuất đã duyệt vào các dòng đơn trước khi gửi duyệt.'
          : 'Đơn mua có dòng gắn đề xuất vật tư chưa được duyệt. Chờ đề xuất được duyệt rồi mới gửi duyệt đơn.',
        409,
      );
    }
  }

  async approveOrder(actor: InventoryActor, id: string): Promise<PurchaseOrder> {
    return this.decide(actor, id, 'APPROVED', null);
  }

  async rejectOrder(actor: InventoryActor, id: string, request: RejectPurchaseOrderRequest): Promise<PurchaseOrder> {
    const note = text(request?.note, 2000);
    if (!note || note.length < 5) throw invalid('REJECT_NOTE_REQUIRED', 'Ghi lý do từ chối từ 5 ký tự trở lên.');
    return this.decide(actor, id, 'REJECTED', note);
  }

  /** Người lập (hoặc người có quyền quản lý Kho) thu hồi đơn đang Chờ duyệt về Nháp để sửa. */
  async withdrawOrder(actor: InventoryActor, id: string): Promise<PurchaseOrder> {
    this.assertCanWrite(actor);
    if (!UUID_PATTERN.test(String(id ?? ''))) throw this.notFound();
    const current = await this.store.getOrder(actor.tenantId, id);
    if (!current) throw this.notFound();
    const context = (await this.store.approvalContexts(actor.tenantId, [id])).get(id);
    if (!this.engine.isOwner(actor, current, context) && !actor.canManage) {
      throw new InventoryError('FORBIDDEN', 'Chỉ người lập đơn hoặc người quản lý Kho mới thu hồi được đơn đang chờ duyệt.', 403);
    }
    if (context?.procedureInstanceId && current.status === 'PENDING_APPROVAL') {
      await this.engine.cancelProcedure(actor.tenantId, context.procedureInstanceId, actor.userId, `Người lập thu hồi đơn mua ${current.code}.`);
    }
    const order = await this.store.withdrawOrder(actor.tenantId, id);
    if (!order) throw this.notFound();
    return (await this.withApproval(actor, [order]))[0];
  }

  async cancelOrder(actor: InventoryActor, id: string, request: CancelPurchaseOrderRequest): Promise<PurchaseOrder> {
    this.assertCanWrite(actor);
    if (!UUID_PATTERN.test(String(id ?? ''))) throw this.notFound();
    if (this.receiving) {
      const current = await this.store.getOrder(actor.tenantId, id);
      if (current && tracksReceipts(current.status)) {
        const own = await this.documentsOf(actor.tenantId, [id]);
        const net = [...receivedByMaterialOfOrder(own, id).values()].reduce((sum, value) => sum + value, 0);
        if (net > RECEIPT_EPSILON) {
          throw new InventoryError('PURCHASE_ORDER_RECEIVED', 'Đơn mua đã nhập kho nên không huỷ được; hãy đảo phiếu nhập trước.', 409);
        }
      }
    }
    const pendingContext = (await this.store.approvalContexts(actor.tenantId, [id])).get(id);
    if (pendingContext?.procedureInstanceId) {
      const status = (await this.store.getOrder(actor.tenantId, id))?.status;
      if (status === 'PENDING_APPROVAL') {
        await this.engine.cancelProcedure(actor.tenantId, pendingContext.procedureInstanceId, actor.userId, `Huỷ đơn mua.`);
      }
    }
    const order = await this.store.cancelOrder(actor.tenantId, id, this.userId(actor), text(request?.note, 2000));
    if (!order) throw this.notFound();
    return (await this.withApproval(actor, [order]))[0];
  }

  // ------------------------------------------------------------------ Nhập kho

  /**
   * Nhập kho theo đơn Đã duyệt (hoặc Đã nhập một phần): một lần nhập là một phiếu "Nhập mua hàng" ghi sổ ngay, nhớ nhập
   * từ đơn nào. Số nhận mỗi dòng không vượt số còn phải nhập; gửi lại cùng khoá chống lặp trả phiếu cũ.
   */
  async receive(actor: InventoryActor, id: string, input: ReceivePurchaseOrderRequest): Promise<ReceivePurchaseOrderResult> {
    this.assertCanWrite(actor);
    const receiving = this.receiving;
    if (!receiving) throw new InventoryError('RECEIVING_UNAVAILABLE', 'Chưa bật nhập kho theo đơn mua.', 503);
    if (!UUID_PATTERN.test(String(id ?? ''))) throw this.notFound();
    const orderId = id.toLowerCase();
    const request = this.normalizeReceive(input);
    const requestHash = createHash('sha256')
      .update(
        JSON.stringify({
          orderId,
          warehouseCode: request.warehouseCode,
          documentDate: request.documentDate ?? null,
          invoiceNumber: request.invoiceNumber ?? null,
          lines: request.lines.map((line) => [line.orderLineId, line.quantity, line.unitCost ?? null, line.serials ?? [], line.lot ?? null]),
        }),
      )
      .digest('hex');
    const key = `purchase-order:${orderId}:${request.receiptKey}`;
    const existing = (await receiving.documents.findByIdempotencyPrefixes(actor.tenantId, [key])).find(
      (document) => document.idempotencyKey === key,
    );
    if (existing) {
      if (existing.requestHash !== requestHash) throw new DocumentIdempotencyConflictError(key);
      const document = (await this.documentsOf(actor.tenantId, [orderId])).find((item) => item.id === existing.id);
      if (!document) throw new InventoryError('NOT_FOUND', 'Không tìm thấy phiếu nhập của đơn mua.', 404);
      return { order: await this.getOrder(actor, orderId), document: receiptRef(document), replayed: true };
    }

    const order = await this.store.getOrder(actor.tenantId, orderId);
    if (!order) throw this.notFound();
    if (!RECEIVABLE_STATUSES.includes(order.status)) {
      throw new InventoryError(
        'PURCHASE_ORDER_STATE',
        order.status === 'RECEIVED' ? 'Đơn mua đã nhập đủ hàng.' : 'Chỉ nhập kho được với đơn mua đã duyệt.',
        409,
      );
    }
    if (!(await receiving.store.warehouse.findByCode(actor.tenantId, request.warehouseCode))) {
      throw new WarehouseNotFoundError(request.warehouseCode);
    }
    const documents = await this.documentsOf(actor.tenantId, [orderId]);
    const progress = receiptProgress(order.lines, receivedByMaterialOfOrder(documents, orderId));
    const remaining = new Map(progress.map((line) => [line.id, line.remaining]));
    const incoming = new Map<string, number>();
    for (const line of request.lines) {
      if (!remaining.has(line.orderLineId)) {
        throw invalid('ORDER_LINE_NOT_FOUND', 'Có dòng nhập không thuộc đơn mua này.');
      }
      incoming.set(line.orderLineId, (incoming.get(line.orderLineId) ?? 0) + line.quantity);
    }
    for (const [lineId, quantity] of incoming) {
      const line = order.lines.find((item) => item.id === lineId);
      const left = remaining.get(lineId) ?? 0;
      if (quantity > left + RECEIPT_EPSILON) {
        throw new InventoryError(
          'RECEIVE_EXCEEDS_ORDER',
          `${line?.materialCode ?? 'Vật tư'}: nhận ${quantity} vượt số còn phải nhập ${left} của đơn ${order.code}.`,
          409,
          { remaining: left },
        );
      }
    }
    const resolved = request.lines.map((line) => {
      const orderLine = order.lines.find((item) => item.id === line.orderLineId);
      return { ...line, materialCode: orderLine?.materialCode ?? '', unitCost: line.unitCost ?? orderLine?.unitPrice ?? 0 };
    });
    for (const [index, line] of resolved.entries()) {
      const material = await receiving.store.material.findAnyByCode(actor.tenantId, line.materialCode);
      if (!material) throw new MaterialNotFoundError(line.materialCode);
      if (material.isSerialized) {
        assertSerializedLine({ lineNo: index + 1, materialCode: line.materialCode, quantity: line.quantity }, line.serials?.length ?? 0, 'request');
      } else if (line.serials) {
        throw invalid('VALIDATION', `Dòng ${index + 1}: ${line.materialCode} không theo dõi theo serial; bỏ danh sách serial.`);
      }
    }

    const lines = await receiving.stockDocuments.prepareLines(
      actor.tenantId,
      'RECEIPT_PURCHASE',
      resolved.map((line) => ({
        materialCode: line.materialCode,
        quantity: line.quantity,
        direction: 'IN' as const,
        unitCost: line.unitCost,
        ...(line.serials ? { serials: line.serials } : {}),
        ...(line.lot ? { lot: line.lot } : {}),
        ...(line.note ? { note: line.note } : {}),
      })),
    );
    const supplier = (await this.store.listSuppliers(actor.tenantId, { status: 'all' })).find((item) => item.id === order.supplierId);
    const counterparty = await receiving.inventory.supplierCounterparty(actor, {
      name: order.supplierName,
      ...(supplier?.address ? { address: supplier.address } : {}),
      ...(request.invoiceNumber ? { documentNumber: request.invoiceNumber } : {}),
    });
    const posted = await receiving.documents.createAndPost(
      actor.tenantId,
      {
        docType: 'RECEIPT_PURCHASE',
        warehouseCode: request.warehouseCode,
        sourceType: PURCHASE_ORDER_SOURCE_TYPE,
        sourceId: orderId,
        idempotencyKey: key,
        requestHash,
        documentDate: request.documentDate,
        note: request.note ?? `Nhập mua theo đơn mua ${order.code}${request.invoiceNumber ? `, hoá đơn ${request.invoiceNumber}` : ''}.`,
        createdBy: actor.userId,
        lines,
      },
      actor.userId,
      { origin: 'purchase_order', ...(counterparty ? { counterparty } : {}) },
    );
    // Cập nhật trạng thái đơn và đóng đề xuất đã nhập đủ. Lỗi ở đây không làm hỏng phiếu nhập đã ghi sổ: trạng thái hiển
    // thị luôn tính lại từ phiếu đã ghi sổ.
    const after = receiptProgress(order.lines, receivedByMaterialOfOrder([...documents, posted.document], orderId));
    await this.store.setReceiptStatus(actor.tenantId, orderId, receiptStatus(after)).catch(() => undefined);
    await receiving.proposals?.settleFulfilledByOrder(actor.tenantId, orderId).catch(() => undefined);
    return { order: await this.getOrder(actor, orderId), document: receiptRef(posted.document), replayed: false };
  }

  private normalizeReceive(input: ReceivePurchaseOrderRequest | undefined): {
    receiptKey: string;
    warehouseCode: string;
    documentDate?: string;
    invoiceNumber?: string;
    note?: string;
    lines: ReceiveLine[];
  } {
    const receiptKey = typeof input?.receiptKey === 'string' ? input.receiptKey.trim().toLowerCase() : '';
    if (!UUID_PATTERN.test(receiptKey)) throw invalid('VALIDATION', 'Thiếu hoặc sai khoá chống lặp của lần nhập.');
    const warehouseCode = text(input?.warehouseCode, 50);
    if (!warehouseCode) throw invalid('VALIDATION', 'Phải chọn kho nhập hàng.');
    const documentDate = validDate(input?.documentDate, 'Ngày chứng từ');
    const rawLines: unknown = input?.lines;
    if (!Array.isArray(rawLines) || rawLines.length === 0) throw invalid('VALIDATION', 'Lần nhập phải có ít nhất một dòng vật tư.');
    if (rawLines.length > MAX_LINES) throw invalid('VALIDATION', `Một lần nhập tối đa ${MAX_LINES} dòng.`);
    const lines = rawLines.map((raw: Record<string, unknown>, index): ReceiveLine => {
      const label = `Dòng ${index + 1}`;
      const orderLineId = typeof raw?.['orderLineId'] === 'string' ? raw['orderLineId'].trim().toLowerCase() : '';
      if (!UUID_PATTERN.test(orderLineId)) throw invalid('VALIDATION', `${label}: thiếu dòng đơn mua.`);
      const quantity = Number(raw?.['quantity']);
      if (!Number.isFinite(quantity) || quantity <= 0 || quantity > QUANTITY_MAX) {
        throw invalid('INVALID_QUANTITY', `${label}: số lượng phải lớn hơn 0.`);
      }
      const hasCost = raw?.['unitCost'] !== undefined && raw['unitCost'] !== null && raw['unitCost'] !== '';
      const unitCost = hasCost ? Number(raw['unitCost']) : undefined;
      if (unitCost !== undefined && (!Number.isFinite(unitCost) || unitCost < 0 || unitCost > PRICE_MAX)) {
        throw invalid('INVALID_PRICE', `${label}: đơn giá phải là số không âm.`);
      }
      const rawSerials = raw?.['serials'];
      const serials = Array.isArray(rawSerials) && rawSerials.length ? rawSerials.map((value: unknown) => String(value)) : undefined;
      const lot = raw?.['lot'] ? (raw['lot'] as StockDocumentLotInput) : undefined;
      const note = text(raw?.['note'], 1000);
      return {
        orderLineId,
        quantity: round(quantity, 4),
        ...(unitCost !== undefined ? { unitCost: round(unitCost, 2) } : {}),
        ...(serials ? { serials } : {}),
        ...(lot ? { lot } : {}),
        ...(note ? { note } : {}),
      };
    });
    const invoiceNumber = text(input?.invoiceNumber, 100);
    const note = text(input?.note, 2000);
    return {
      receiptKey,
      warehouseCode,
      ...(documentDate ? { documentDate } : {}),
      ...(invoiceNumber ? { invoiceNumber } : {}),
      ...(note ? { note } : {}),
      lines,
    };
  }

  // ------------------------------------------------------------------ Duyệt

  private async decide(
    actor: InventoryActor,
    id: string,
    decision: 'APPROVED' | 'REJECTED',
    note: string | null,
  ): Promise<PurchaseOrder> {
    if (!(actor.canApproveDocuments ?? actor.canManage)) {
      throw new InventoryError('FORBIDDEN', 'Bạn không có quyền duyệt đơn mua.', 403);
    }
    if (!UUID_PATTERN.test(String(id ?? ''))) throw this.notFound();
    const current = await this.store.getOrder(actor.tenantId, id);
    if (!current) throw this.notFound();
    await this.syncProcedure(actor.tenantId);
    const policy = await this.engine.policy(actor.tenantId, 'purchase-order');
    const context = (await this.store.approvalContexts(actor.tenantId, [id])).get(id);
    if (current.status === 'PENDING_APPROVAL' && (policy.mode === 'PROCEDURE' || context?.procedureInstanceId)) {
      throw new InventoryError('APPROVAL_VIA_PROCEDURE', 'Đơn mua này duyệt theo quy trình: người duyệt thực hiện ở Quy trình.', 409);
    }
    const held = await this.engine.heldPositions(actor, policy);
    const verdict = this.engine.evaluate(actor, 'purchase-order', current, context, policy, held);
    if ('reason' in verdict) {
      const state = current.status !== 'PENDING_APPROVAL';
      throw new InventoryError(state ? 'PURCHASE_ORDER_STATE' : 'APPROVER_NOT_ASSIGNED', verdict.reason, state ? 409 : 403);
    }
    const order = await this.store.decideOrder(actor.tenantId, id, {
      userId: actor.userId,
      decision,
      note,
      slot: verdict.slot,
      completesOn: this.engine.completesOn(policy),
    });
    if (!order) throw this.notFound();
    return (await this.withApproval(actor, [order]))[0];
  }

  /** Điền `approval` rồi tiến độ nhập kho cho các đơn. */
  private async withApproval(actor: InventoryActor, orders: PurchaseOrder[]): Promise<PurchaseOrder[]> {
    return this.withReceipts(actor.tenantId, await this.withApprovalOnly(actor, orders));
  }

  private async documentsOf(tenantId: string, orderIds: readonly string[]): Promise<StockDocument[]> {
    const found: StockDocument[] = [];
    for (let start = 0; start < orderIds.length; start += 100) {
      found.push(...(await this.receiving!.documents.listBySources(tenantId, PURCHASE_ORDER_SOURCE_TYPE, orderIds.slice(start, start + 100))));
    }
    return found;
  }

  /**
   * Điền `received`, `remaining` cho từng dòng và `receipts` cho đơn đã duyệt trở đi; trạng thái hiển thị theo số đã nhập
   * thực tế (phiếu nhập bị đảo thì đơn lùi lại).
   */
  private async withReceipts(tenantId: string, orders: PurchaseOrder[]): Promise<PurchaseOrder[]> {
    if (!this.receiving) return orders;
    const tracked = orders.filter((order) => tracksReceipts(order.status));
    if (!tracked.length) return orders;
    const documents = await this.documentsOf(tenantId, tracked.map((order) => order.id));
    return orders.map((order) => {
      if (!tracked.includes(order)) return order;
      const own = documents.filter((document) => document.sourceId?.toLowerCase() === order.id.toLowerCase());
      const progress = receiptProgress(order.lines, receivedByMaterialOfOrder(own, order.id));
      const byLine = new Map(progress.map((line) => [line.id, line]));
      return {
        ...order,
        status: receiptStatus(progress),
        lines: order.lines.map((line) => ({
          ...line,
          received: byLine.get(line.id)?.received ?? 0,
          remaining: byLine.get(line.id)?.remaining ?? line.quantity,
        })),
        receipts: own.filter((document) => document.status !== 'CANCELLED').map(receiptRef),
      };
    });
  }

  /** Điền `approval` theo người đang xem cho các đơn đang Chờ duyệt, Bị từ chối hoặc đã có quyết định hay hồ sơ Quy trình. */
  private async withApprovalOnly(actor: InventoryActor, orders: PurchaseOrder[]): Promise<PurchaseOrder[]> {
    if (!orders.length) return orders;
    const contexts = await this.store.approvalContexts(actor.tenantId, orders.map((order) => order.id));
    const states = await this.engine.states(actor, 'purchase-order', orders, contexts);
    return orders.map((order) => (states.has(order.id) ? { ...order, approval: states.get(order.id) } : order));
  }

  /** Đối soát đơn Chờ duyệt có hồ sơ Quy trình: Hoàn thành là Đã duyệt, Từ chối là Bị từ chối, Huỷ là về Nháp. */
  private async syncProcedure(tenantId: string): Promise<void> {
    const pending = await this.store.listPendingProcedure(tenantId);
    for (const outcome of await this.engine.reconcile(tenantId, pending)) {
      await this.store.applyProcedureOutcome(tenantId, outcome.id, outcome.instanceId, outcome.outcome).catch(() => null);
    }
  }

  private normalizeOrder(request: SavePurchaseOrderRequest): PurchaseOrderInput {
    const supplierId = typeof request?.supplierId === 'string' ? request.supplierId.trim().toLowerCase() : '';
    if (!UUID_PATTERN.test(supplierId)) throw invalid('SUPPLIER_REQUIRED', 'Chọn nhà cung cấp cho đơn mua.');
    const orderDate = validDate(request?.orderDate, 'Ngày đặt');
    const expectedOn = validDate(request?.expectedOn, 'Ngày hàng về dự kiến');
    const rawLines: unknown = request?.lines;
    if (!Array.isArray(rawLines) || rawLines.length === 0) throw invalid('LINES_REQUIRED', 'Đơn mua phải có ít nhất một dòng.');
    if (rawLines.length > MAX_LINES) throw invalid('TOO_MANY_LINES', `Mỗi đơn mua tối đa ${MAX_LINES} dòng.`);
    const lines: PurchaseOrderLineInput[] = rawLines.map((raw: Record<string, unknown>, index) => {
      const label = `Dòng ${index + 1}`;
      const materialCode = text(raw?.['materialCode'], 100);
      if (!materialCode) throw invalid('MATERIAL_REQUIRED', `${label}: thiếu mã vật tư.`);
      const quantity = Number(raw?.['quantity']);
      if (!Number.isFinite(quantity) || quantity <= 0 || quantity > QUANTITY_MAX) {
        throw invalid('INVALID_QUANTITY', `${label}: số lượng phải lớn hơn 0.`);
      }
      const unitPrice = raw?.['unitPrice'] === undefined || raw['unitPrice'] === null || raw['unitPrice'] === '' ? 0 : Number(raw['unitPrice']);
      if (!Number.isFinite(unitPrice) || unitPrice < 0 || unitPrice > PRICE_MAX) {
        throw invalid('INVALID_PRICE', `${label}: đơn giá phải là số không âm.`);
      }
      const vatRate = raw?.['vatRate'] === undefined || raw['vatRate'] === null || raw['vatRate'] === '' ? null : Number(raw['vatRate']);
      if (vatRate !== null && (!Number.isFinite(vatRate) || vatRate < 0 || vatRate > 100)) {
        throw invalid('INVALID_VAT', `${label}: thuế suất VAT phải từ 0 đến 100.`);
      }
      const rawSources: unknown = raw?.['sources'] ?? [];
      if (!Array.isArray(rawSources)) throw invalid('INVALID_SOURCES', `${label}: danh sách nguồn đề xuất không hợp lệ.`);
      const sources = rawSources.map((source: Record<string, unknown>) => {
        const proposalLineId = typeof source?.['proposalLineId'] === 'string' ? source['proposalLineId'].trim().toLowerCase() : '';
        const sourceQuantity = Number(source?.['quantity']);
        if (!UUID_PATTERN.test(proposalLineId)) throw invalid('INVALID_SOURCES', `${label}: thiếu dòng đề xuất nguồn.`);
        if (!Number.isFinite(sourceQuantity) || sourceQuantity <= 0 || sourceQuantity > QUANTITY_MAX) {
          throw invalid('INVALID_QUANTITY', `${label}: số lượng của nguồn đề xuất phải lớn hơn 0.`);
        }
        return { proposalLineId, quantity: round(sourceQuantity, 3) };
      });
      return {
        materialCode,
        quantity: round(quantity, 3),
        unitPrice: round(unitPrice, 2),
        vatRate: vatRate === null ? null : round(vatRate, 2),
        note: text(raw?.['note'], 1000),
        sources,
      };
    });
    const hasSources = lines.some((line) => line.sources.length > 0);
    const purposeRaw = typeof request?.purpose === 'string' ? request.purpose.trim().toUpperCase() : '';
    if (purposeRaw && !PURCHASE_PURPOSES.includes(purposeRaw as PurchasePurpose)) {
      throw invalid('INVALID_PURPOSE', 'Mục đích mua không hợp lệ.');
    }
    const purpose = (purposeRaw || (hasSources ? 'PROPOSAL' : 'STOCK')) as PurchasePurpose;
    return { supplierId, orderDate, expectedOn, note: text(request?.note, 2000), lines, purpose, purposeRefs: this.normalizePurposeRefs(request?.purposeRefs) };
  }

  /** "Mua cho": đơn bán, đề xuất, dự án, hợp đồng mà đơn mua phục vụ; chỉ ghi nhớ mã và nhãn, không kiểm tra ở phân hệ khác. */
  private normalizePurposeRefs(value: unknown): PurchasePurposeRef[] {
    if (value === undefined || value === null) return [];
    if (!Array.isArray(value)) throw invalid('INVALID_PURPOSE', 'Danh sách "Mua cho" không hợp lệ.');
    if (value.length > 50) throw invalid('INVALID_PURPOSE', 'Mỗi đơn mua gắn tối đa 50 đối tượng "Mua cho".');
    const seen = new Set<string>();
    const refs: PurchasePurposeRef[] = [];
    for (const raw of value as Record<string, unknown>[]) {
      const type = typeof raw?.['type'] === 'string' ? raw['type'].trim().toUpperCase() : '';
      if (!PURCHASE_PURPOSES.includes(type as PurchasePurpose) || type === 'STOCK') {
        throw invalid('INVALID_PURPOSE', '"Mua cho" chỉ nhận đơn bán, đề xuất, dự án hoặc hợp đồng.');
      }
      const code = text(raw?.['code'], 100);
      if (!code) throw invalid('INVALID_PURPOSE', '"Mua cho" thiếu mã đối tượng.');
      const key = `${type}:${code.toUpperCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const label = text(raw?.['label'], 200);
      refs.push({ type: type as PurchasePurposeRef['type'], code, ...(label ? { label } : {}) });
    }
    return refs;
  }

  private supplierDetails(request: Partial<SaveSupplierRequest>, partial = false) {
    const field = (key: keyof SaveSupplierRequest, max: number): string | null | undefined => {
      if (partial && request[key] === undefined) return undefined;
      return text(request[key], max);
    };
    const details = {
      taxCode: field('taxCode', 30),
      contactName: field('contactName', 150),
      phone: field('phone', 40),
      email: field('email', 200),
      address: field('address', 1000),
      note: field('note', 2000),
    };
    if (details.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(details.email)) {
      throw invalid('INVALID_EMAIL', 'Email nhà cung cấp không hợp lệ.');
    }
    const result: Record<string, string | null> = {};
    for (const [key, value] of Object.entries(details)) if (value !== undefined) result[key] = value;
    return result as { taxCode: string | null; contactName: string | null; phone: string | null; email: string | null; address: string | null; note: string | null };
  }

  private userId(actor: InventoryActor): string | null {
    return UUID_PATTERN.test(actor.userId) ? actor.userId : null;
  }

  private notFound(): InventoryError {
    return new InventoryError('PURCHASE_ORDER_NOT_FOUND', 'Không tìm thấy đơn mua.', 404);
  }

  private assertCanWrite(actor: InventoryActor): void {
    if (!(actor.canWriteTransactions ?? actor.canManage)) {
      throw new InventoryError('FORBIDDEN', 'Bạn không có quyền lập và xử lý đơn mua.', 403);
    }
  }
}
