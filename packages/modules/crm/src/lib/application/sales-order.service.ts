import { randomUUID } from 'node:crypto';
import {
  DEFAULT_CONTRACT_EXPIRING_DAYS,
  DEFAULT_RESERVATION_HOLD_DAYS,
  canRequestDeliveryReturn,
  deliveriesToReturn,
  lineWarehouseCode,
  MATERIAL_NOT_IN_INVENTORY,
  materialMissingMessage,
  SALES_ORDER_LINES_MAX,
  SALES_ORDER_STATUSES,
  type ContractDetail,
  type CancelSalesOrderRequest,
  type CreateSalesOrderRequest,
  type CrmMaterialStock,
  type CrmPage,
  type CrmWarehouseOption,
  type DeliveryPlan,
  type RequestIssueAllEntry,
  type RequestIssueAllFailure,
  type RequestIssueAllRequest,
  type RequestIssueAllResult,
  type SalesOrderActionRequest,
  type SalesOrderDetail,
  type SalesOrderLine,
  type SalesOrderListQuery,
  type SalesOrderSummary,
  type SalesOrderTotals,
  type SalesSettings,
  type SaveDeliveryPlanRequest,
  type SaveOrderInfoNoteRequest,
  ORDER_INFO_NOTE_MAX,
  type SaveSalesOrderLineRequest,
  type UpdateSalesOrderRequest,
} from '@enterprise-platform/contracts-crm';
import { assertContractUsableForOrder } from '../domain/contract.js';
import { CrmConflictError, CrmError, CrmForbiddenError, CrmNotFoundError, CrmValidationError } from '../domain/crm.error.js';
import { round3, validateDeliveryLines } from '../domain/delivery-plan.js';
import { issuePrecheck, planIssueAll, type IssueProblem } from '../domain/issue-plan.js';
import {
  isUuid,
  normalizeSearch,
  optionalDate,
  optionalEnum,
  optionalId,
  optionalInteger,
  optionalText,
  requiredText,
} from '../domain/fields.js';
import { decodeCursor, pageLimit, pageNumber, sortParam } from '../domain/pagination.js';
import { priceQuote, type PricingLineInput } from '../domain/pricing-engine.js';
import {
  assertOrderTransition,
  canPlanDeliveries,
  canRequestIssue,
  isOrderEditable,
  issueRequestIdempotencyKey,
  reservationExpiry,
  reservationIdempotencyKey,
} from '../domain/sales-order.js';
import { assertOwnerInScope, requireSalesManager } from './crm-access.js';
import type { CrmActor } from './crm-actor.js';
import type { ObjectApprovalService } from './object-approval.service.js';
import { branchOnlyOwner, type CrmDataScope, type CrmDataScopeService } from './data-scope.js';
import type { ContractStore, SalesSettingsStore } from './contract-store.port.js';
import { shortageError } from './contract.service.js';
import {
  CRM_DELIVERY_SOURCE_TYPE,
  CRM_ORDER_SOURCE_TYPE,
  type CreditLimitCheck,
  type IntegrationDispatcher,
  type InventoryClient,
  type IssueRequestInput,
  type IssueRequestResult,
  type ReservedStock,
} from './fulfillment.port.js';
import { flagMissingMaterials, MaterialPresence } from './material-presence.js';
import { boundedNumber, priceListRequired, requireSelectablePriceList } from './price-list.service.js';
import { vietnamToday } from './pricing.service.js';
import type { CatalogMaterial, CatalogReader, PricingStore } from './pricing-store.port.js';
import type {
  OrderHeaderRecord,
  OrderLineRecord,
  OrderLineReservation,
  SalesOrderStore,
} from './sales-order-store.port.js';
import type { CustomerStore } from './sales-store.port.js';

const ORDER_NOT_FOUND = 'Không tìm thấy đơn bán.';
const QUANTITY_MAX = 999_999_999;
const AMOUNT_MAX = 1e13;
const ALL: CrmDataScope = { kind: 'all' };
/** Kho trả giữ hàng ở các trạng thái này: dùng được. */
const LIVE_RESERVATION = new Set(['PENDING', 'RESERVED', 'PARTIALLY_ISSUED']);

export function requireOrderWriter(actor: CrmActor): void {
  if (!actor.canWriteOrder) throw new CrmForbiddenError('Bạn không có quyền lập, xác nhận đơn bán.');
}

/** Dòng trước khi tính giá: phần người dùng nhập cộng bản chụp danh mục. */
interface LineDraft {
  readonly id: string;
  readonly materialId: string;
  readonly materialCode: string;
  readonly materialName: string;
  readonly unit: string;
  readonly materialKind: string;
  readonly category: string | null;
  readonly quantity: number;
  readonly overrideUnitPrice: number | null;
  readonly overrideDiscountPercent: number | null;
  /** Thuế suất sửa tay (%); rỗng là theo bảng giá hoặc hợp đồng. */
  readonly overrideVatRate: number | null;
  readonly previousUnitCost: number | null;
  /** Kho riêng của dòng (D3-37); rỗng là theo kho mặc định của đơn. */
  readonly warehouseCode: string | null;
  /**
   * Dòng dùng vật tư đã bị xoá khỏi Kho, giữ nguyên qua lần lưu: nếu bảng giá không còn giá của nó thì giữ đơn giá,
   * thuế suất đã tính (như ghi đè) để không chặn việc sửa, bỏ, đổi các dòng khác.
   */
  readonly frozenPrice?: { readonly unitPrice: number; readonly vatRate: number };
}

function revisionOf(value: unknown): number {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1) {
    throw new CrmValidationError('VERSION_REQUIRED', 'Thiếu số lần sửa của đơn; vui lòng tải lại.');
  }
  return number;
}

function addDays(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

/**
 * Đơn bán, giữ hàng, kế hoạch giao, yêu cầu xuất kho (T4-08 đến T4-11, T4-13).
 *
 * - Xem: `crm.read` trong phạm vi dữ liệu (người phụ trách đơn). Ghi:
 *   `crm.order.write`. Đóng tay sang Hoàn tất: thêm quyền thấy toàn bộ (quản lý
 *   kinh doanh) và lý do (Q8).
 * - Giá: đơn trực tiếp, đơn từ hợp đồng tính bằng engine giá như báo giá (đơn
 *   từ hợp đồng lấy giá khung của chính hợp đồng); đơn từ báo giá giữ đúng dòng,
 *   giá của báo giá, không sửa dòng.
 * - Xác nhận: kiểm hạn mức công nợ (`CreditLimitCheck`, T5-10 thay bản thật);
 *   giữ hàng ở Kho, tất cả hoặc không (Q4), khoá `crm-order:<id>`, hạn theo
 *   `reservation.holdDays` hoặc ngày giao dự kiến + 2 ngày (Q12). Đơn từ hợp
 *   đồng đang giữ đủ hàng thì dùng phần giữ của hợp đồng, không giữ thêm.
 * - Đợt giao: tổng các đợt không vượt số lượng đơn; yêu cầu xuất tạo chứng từ
 *   xuất nháp ở Kho (khoá `crm-delivery:<id>`), dòng dịch vụ không gửi Kho.
 * - Huỷ: có lý do; nhả phần giữ còn lại của đơn. Đợt đã xuất kho: quản lý kinh doanh xác nhận, Kho lập phiếu nhập trả
 *   nháp; nhập trả ghi sổ thì trừ số đã giao, ghi bút đảo công nợ (dịch vụ đã giao giữ công nợ).
 */
export class SalesOrderService {
  /** Kiểm vật tư của dòng còn trong Kho không (theo lô, cache ngắn; Kho không trả lời thì không đánh dấu). */
  private readonly presence: MaterialPresence;

  constructor(
    private readonly orders: SalesOrderStore,
    private readonly contracts: Pick<ContractStore, 'getContract'>,
    private readonly customers: Pick<CustomerStore, 'getCustomer'>,
    private readonly pricing: PricingStore,
    private readonly catalog: CatalogReader,
    private readonly scopes: Pick<CrmDataScopeService, 'resolve' | 'access' | 'listAccess' | 'assertNotBranchOnly'>,
    private readonly inventory: InventoryClient,
    private readonly settings: SalesSettingsStore,
    private readonly credit: CreditLimitCheck,
    private readonly dispatcher: IntegrationDispatcher,
    private readonly now: () => Date = () => new Date(),
    /** Duyệt đơn theo Quy trình duyệt của Kinh doanh; rỗng thì đơn không qua duyệt như trước. */
    private readonly approvals?: ObjectApprovalService,
  ) {
    this.presence = new MaterialPresence(catalog);
  }

  private today(): string {
    return vietnamToday(this.now());
  }

  async list(actor: CrmActor, query: SalesOrderListQuery): Promise<CrmPage<SalesOrderSummary>> {
    // Màn danh sách xin thêm đơn của nhánh (`includeBranch`, khu vực `crm.order`); ô chọn đơn thì không.
    const { read: scope } = await this.scopes.listAccess(actor, 'crm.order', query.includeBranch);
    return this.orders.listOrders(actor.tenantId, scope, {
      q: normalizeSearch(query.q),
      status: optionalEnum(query.status, SALES_ORDER_STATUSES, 'trạng thái'),
      customerId: optionalId(query.customerId, 'khách hàng') ?? undefined,
      contractId: optionalId(query.contractId, 'hợp đồng') ?? undefined,
      ownerUserId: optionalId(query.ownerUserId, 'người phụ trách') ?? undefined,
      late: query.late === true || query.late === 'true',
      today: this.today(),
      cursor: decodeCursor(query.cursor),
      page: pageNumber(query.page),
      sort: sortParam(query.sort),
      limit: pageLimit(query.limit),
    });
  }

  /** Chi tiết cho màn xem (`GET orders/:id`): mở theo nhánh `crm.order`; ngoài phạm vi ghi gắn `readOnly`. */
  async view(actor: CrmActor, id: string): Promise<SalesOrderDetail> {
    if (!isUuid(id)) throw new CrmNotFoundError(ORDER_NOT_FOUND);
    const access = await this.scopes.access(actor, 'crm.order');
    const stored = await this.orders.getOrder(actor.tenantId, access.read, id, this.today());
    if (!stored) throw new CrmNotFoundError(ORDER_NOT_FOUND);
    const detail = await this.present(actor, stored);
    return branchOnlyOwner(access, stored.ownerUserId)
      ? { ...detail, readOnly: true, ...(detail.approval ? { approval: { ...detail.approval, canSubmit: false } } : {}) }
      : detail;
  }

  /**
   * Đơn trong phạm vi ghi — mọi lệnh ghi (và duyệt hạn mức) đọc qua đây; không mở theo nhánh. Đơn chỉ thấy nhờ phạm vi
   * nhánh thì 403, không thấy thì 404.
   */
  async get(actor: CrmActor, id: string): Promise<SalesOrderDetail> {
    if (!isUuid(id)) throw new CrmNotFoundError(ORDER_NOT_FOUND);
    const scope = await this.scopes.resolve(actor);
    const stored = await this.orders.getOrder(actor.tenantId, scope, id, this.today());
    if (!stored) {
      await this.scopes.assertNotBranchOnly(actor, 'crm.order', (read) => this.orders.getOrder(actor.tenantId, read, id, this.today()));
      throw new CrmNotFoundError(ORDER_NOT_FOUND);
    }
    return this.present(actor, stored);
  }

  /** Kèm tình trạng duyệt (Quy trình duyệt của Kinh doanh); lỗi đọc không chặn màn đơn. */
  private async withApproval(actor: CrmActor, detail: SalesOrderDetail): Promise<SalesOrderDetail> {
    if (!this.approvals) return detail;
    const approval = await this.approvals
      .info(actor.tenantId, 'ORDER', detail.id, { objectStatus: detail.status, canWrite: actor.canWriteOrder })
      .catch(() => null);
    return { ...detail, approval };
  }

  /** Trình duyệt đơn Nháp theo luồng duyệt Hoạt động (quyền ghi đơn). */
  async submitApproval(actor: CrmActor, id: string): Promise<SalesOrderDetail> {
    requireOrderWriter(actor);
    if (!this.approvals) throw new CrmConflictError('NO_APPROVAL_FLOW', 'Chưa có quy trình duyệt đang hoạt động cho đơn bán.');
    const order = await this.get(actor, id);
    if (order.status !== 'DRAFT') throw new CrmConflictError('ORDER_NOT_DRAFT', 'Chỉ trình duyệt được đơn ở trạng thái Nháp.');
    if (!order.lines.length) throw new CrmValidationError('ORDER_EMPTY', 'Đơn chưa có dòng hàng nào.');
    await this.approvals.submit(actor, 'ORDER', { id: order.id, code: order.code, customerName: order.customerName });
    return this.get(actor, id);
  }

  /** Thu hồi lần trình duyệt đang chờ. */
  async withdrawApproval(actor: CrmActor, id: string): Promise<SalesOrderDetail> {
    requireOrderWriter(actor);
    const order = await this.get(actor, id);
    await this.approvals?.withdraw(actor, 'ORDER', order.id);
    return this.get(actor, id);
  }

  private async present(actor: CrmActor, stored: SalesOrderDetail): Promise<SalesOrderDetail> {
    const detail = await this.withApproval(actor, await this.withMaterialFlags(actor.tenantId, stored));
    // Đơn Nháp từ hợp đồng: dòng vượt số lượng hợp đồng thì cảnh báo (hợp đồng lập từ báo giá đã bị chặn lúc lưu).
    if (detail.contractId && detail.status === 'DRAFT') {
      const contract = await this.contracts.getContract(actor.tenantId, ALL, detail.contractId);
      const overruns = contract ? await this.contractOverruns(actor.tenantId, contract, detail.id, detail.lines) : [];
      return { ...detail, contractFromQuote: Boolean(contract?.quoteId), ...(overruns.length ? { quantityWarnings: overruns } : {}) };
    }
    return detail;
  }

  /** Đánh dấu dòng dùng vật tư đã bị xoá khỏi Kho (`materialMissing`); Kho không trả lời thì giữ nguyên. */
  private async withMaterialFlags(tenantId: string, detail: SalesOrderDetail): Promise<SalesOrderDetail> {
    if (!detail.lines.length) return detail;
    const missing = await this.presence.missing(tenantId, detail.lines);
    return missing.size ? { ...detail, lines: flagMissingMaterials(detail.lines, missing) } : detail;
  }

  /**
   * Chặn giữ hàng, yêu cầu xuất kho cho dòng hàng tồn kho dùng vật tư không còn trong Kho: 409 nói tên mã và hướng xử lý.
   * Dòng dịch vụ không giữ hàng, không xuất kho nên bỏ qua.
   */
  private assertMaterialsInKho(order: SalesOrderDetail, lines: readonly SalesOrderLine[], action: 'reserve' | 'issue'): void {
    const bad = lines.filter((line) => line.materialMissing && line.materialKind !== 'SERVICE');
    if (!bad.length) return;
    throw new CrmConflictError(
      MATERIAL_NOT_IN_INVENTORY,
      materialMissingMessage(order.code, bad, action, order.status === 'DRAFT' && order.source !== 'QUOTE'),
      { lines: bad.map((line) => ({ lineNo: line.lineNo, materialCode: line.materialCode, materialId: line.materialId })) },
    );
  }

  /** Kho từ chối vì không thấy vật tư (đã xoá sau lần kiểm cuối): đổi thành lỗi 409 nói rõ mã và hướng xử lý. */
  private materialNotFound(order: SalesOrderDetail, lines: readonly SalesOrderLine[], error: unknown, action: 'reserve' | 'issue'): unknown {
    if (!(error instanceof CrmError) || error.code !== 'MATERIAL_NOT_FOUND') return error;
    const hit = lines.filter((line) => error.message.includes(line.materialCode));
    if (!hit.length) {
      return new CrmConflictError(
        MATERIAL_NOT_IN_INVENTORY,
        `${error.message} Vật tư đã bị xoá khỏi Kho: chọn vật tư thay thế hoặc xoá dòng ở đơn Nháp; đơn đã xác nhận thì huỷ đơn rồi lập đơn mới.`,
      );
    }
    return new CrmConflictError(
      MATERIAL_NOT_IN_INVENTORY,
      materialMissingMessage(order.code, hit, action, order.status === 'DRAFT' && order.source !== 'QUOTE'),
      { lines: hit.map((line) => ({ lineNo: line.lineNo, materialCode: line.materialCode, materialId: line.materialId })) },
    );
  }

  /**
   * Dòng của đơn làm tổng số lượng các đơn (chưa huỷ) của hợp đồng vượt số lượng ghi trong hợp đồng; mỗi dòng vượt một
   * câu. Mặt hàng không có trong hợp đồng, dòng hợp đồng không ghi số lượng: không tính.
   */
  private async contractOverruns(
    tenantId: string,
    contract: ContractDetail,
    orderId: string | null,
    lines: readonly { readonly materialId: string; readonly unit: string; readonly quantity: number }[],
  ): Promise<string[]> {
    const wanted = new Map<string, number>();
    for (const line of lines) {
      const key = `${line.materialId}|${line.unit.trim().toLowerCase()}`;
      wanted.set(key, round3((wanted.get(key) ?? 0) + line.quantity));
    }
    if (!wanted.size) return [];
    const others = await this.orders.contractOrderedQuantities(tenantId, contract.id, orderId);
    const problems: string[] = [];
    for (const entry of contract.lines) {
      if (entry.quantity === null) continue;
      const key = `${entry.materialId}|${entry.unit.trim().toLowerCase()}`;
      const mine = wanted.get(key);
      if (mine === undefined) continue;
      const total = round3(mine + (others.get(key) ?? 0));
      if (total > entry.quantity) {
        problems.push(
          `${entry.materialCode} (${entry.unit}): các đơn của hợp đồng ${contract.code} lên tới ${total}, vượt ${entry.quantity} ghi trong hợp đồng.`,
        );
      }
    }
    return problems;
  }

  /** Hợp đồng lập từ báo giá: số lượng đã chốt với khách, vượt thì không lưu đơn. Hợp đồng độc lập: chỉ cảnh báo khi đọc. */
  private async assertWithinQuoteContract(
    tenantId: string,
    contract: ContractDetail | undefined,
    orderId: string | null,
    lines: readonly LineDraft[],
  ): Promise<void> {
    if (!contract?.quoteId) return;
    const problems = await this.contractOverruns(tenantId, contract, orderId, lines);
    if (problems.length) {
      throw new CrmConflictError(
        'CONTRACT_QUANTITY_EXCEEDED',
        `Số lượng vượt hợp đồng lập từ báo giá: ${problems.join(' ')} Giảm số lượng, hoặc huỷ bớt đơn khác của hợp đồng này.`,
      );
    }
  }

  // -------------------------------------------------------------------------
  // Lập, sửa
  // -------------------------------------------------------------------------

  async create(actor: CrmActor, request: CreateSalesOrderRequest): Promise<SalesOrderDetail> {
    requireOrderWriter(actor);
    const scope = await this.scopes.resolve(actor);
    const today = this.today();
    const contractId = optionalId(request?.contractId, 'hợp đồng');
    let customerId = optionalId(request?.customerId, 'khách hàng');
    let contract: ContractDetail | undefined;
    let defaultOwner = actor.userId;
    if (contractId) {
      contract = await this.contracts.getContract(actor.tenantId, scope, contractId);
      if (!contract) {
        const target = contractId;
        await this.scopes.assertNotBranchOnly(actor, 'crm.order', (read) => this.contracts.getContract(actor.tenantId, read, target));
        throw new CrmNotFoundError('Không tìm thấy hợp đồng.');
      }
      // Hợp đồng hết hạn, chưa hiệu lực, đã đóng: không sinh đơn (TC-CON-03).
      assertContractUsableForOrder(contract, today);
      if (customerId && customerId !== contract.customerId) {
        throw new CrmValidationError('CUSTOMER_MISMATCH', 'Khách hàng không khớp với hợp đồng.');
      }
      customerId = contract.customerId;
      defaultOwner = contract.ownerUserId;
    }
    if (!customerId) throw new CrmValidationError('CUSTOMER_REQUIRED', 'Vui lòng chọn khách hàng hoặc hợp đồng.');
    const customer = await this.customers.getCustomer(actor.tenantId, contract ? ALL : scope, customerId);
    if (!customer) throw new CrmNotFoundError('Không tìm thấy khách hàng.');
    const ownerUserId = optionalId(request?.ownerUserId, 'người phụ trách') ?? defaultOwner;
    assertOwnerInScope(scope, ownerUserId);

    const header = this.headerInput(request, contract?.warehouseCode ?? null);
    const drafts = await this.drafts(actor.tenantId, request?.lines ?? [], [], contract?.lines);
    await this.assertWithinQuoteContract(actor.tenantId, contract, null, drafts);
    const date = header.priceDate ?? today;
    // Đơn trực tiếp và đơn từ hợp đồng: có dòng thì bắt buộc chọn bảng giá (giá hợp đồng vẫn đứng trước bảng giá).
    const priceListId = await this.orderPriceList(actor.tenantId, request?.priceListId, null, drafts.length > 0, date);
    const priced = await this.price(actor.tenantId, {
      date,
      customerId,
      customerGroupId: customer.groupId,
      priceListId,
      contractId: contract?.id ?? null,
      quoteContract: contract?.quoteId ? contract : undefined,
      lines: drafts,
      shipping: header.shipping,
    });
    const id = await this.orders.createOrder(
      actor.tenantId,
      {
        ...header,
        priceListId,
        totals: priced.totals,
        source: contract ? 'CONTRACT' : 'DIRECT',
        customerId,
        contractId: contract?.id ?? null,
        quoteId: null,
        opportunityId: null,
        ownerUserId,
        orderDate: today,
        lines: priced.lines,
      },
      actor.userId,
    );
    return this.get(actor, id);
  }

  async update(actor: CrmActor, id: string, request: UpdateSalesOrderRequest): Promise<SalesOrderDetail> {
    requireOrderWriter(actor);
    const order = await this.get(actor, id);
    const revision = this.expect(order, request?.revision);
    if (!isOrderEditable(order.status)) {
      throw new CrmConflictError('ORDER_NOT_EDITABLE', 'Chỉ sửa được đơn ở trạng thái Nháp.');
    }
    // Đang chờ duyệt thì chặn sửa; đã duyệt rồi mà sửa thì lần duyệt hết hiệu lực (phải trình lại).
    await this.approvals?.onEdit(actor.tenantId, 'ORDER', id);
    // Đơn từ báo giá giữ bảng giá của phiên bản báo giá: `priceListId` gửi kèm bị bỏ qua.
    const priceListRequested = order.source === 'QUOTE' ? undefined : request?.priceListId;
    const repricing =
      request?.lines !== undefined ||
      request?.priceDate !== undefined ||
      request?.shipping !== undefined ||
      priceListRequested !== undefined;
    if (order.source === 'QUOTE' && repricing) {
      throw new CrmConflictError(
        'ORDER_LINES_LOCKED',
        'Đơn từ báo giá giữ đúng dòng và giá của báo giá; muốn đổi thì sửa báo giá rồi lập đơn mới.',
      );
    }
    const header = this.headerInput(
      {
        expectedDeliveryDate: request?.expectedDeliveryDate === undefined ? order.expectedDeliveryDate : request.expectedDeliveryDate,
        warehouseCode: request?.warehouseCode === undefined ? order.warehouseCode : request.warehouseCode,
        deliveryAddress: request?.deliveryAddress === undefined ? order.deliveryAddress : request.deliveryAddress,
        note: request?.note === undefined ? order.note : request.note,
        priceDate: request?.priceDate === undefined ? order.priceDate : request.priceDate,
        shipping: request?.shipping === undefined ? order.shipping : request.shipping,
      },
      null,
    );
    if (!repricing) {
      const lineWarehouses = this.lineWarehouses(order, request?.lineWarehouses);
      await this.orders.updateDraft(
        actor.tenantId,
        id,
        revision,
        { ...header, priceListId: order.priceListId, totals: order.totals },
        undefined,
        actor.userId,
        lineWarehouses,
      );
      return this.get(actor, id);
    }
    const contract = order.contractId ? await this.contracts.getContract(actor.tenantId, ALL, order.contractId) : undefined;
    const drafts =
      request.lines === undefined ? order.lines.map(lineDraftOf) : await this.drafts(actor.tenantId, request.lines, order.lines, contract?.lines);
    await this.assertWithinQuoteContract(actor.tenantId, contract, order.id, drafts);
    const customer = await this.customers.getCustomer(actor.tenantId, ALL, order.customerId);
    const date = header.priceDate ?? this.today();
    const priceListId = await this.orderPriceList(actor.tenantId, priceListRequested, order.priceListId, drafts.length > 0, date);
    const priced = await this.price(actor.tenantId, {
      date,
      customerId: order.customerId,
      customerGroupId: customer?.groupId ?? null,
      priceListId,
      contractId: order.contractId,
      quoteContract: contract?.quoteId ? contract : undefined,
      lines: drafts,
      shipping: header.shipping,
    });
    await this.orders.updateDraft(
      actor.tenantId,
      id,
      revision,
      { ...header, priceListId, totals: priced.totals },
      request.lines === undefined ? undefined : priced.lines,
      actor.userId,
    );
    return this.get(actor, id);
  }

  /** Ghi chú thông tin đơn hàng (P2F-03): có người và thời điểm, sửa được cả khi đơn đã xác nhận. */
  async saveInfoNote(actor: CrmActor, id: string, request: SaveOrderInfoNoteRequest): Promise<SalesOrderDetail> {
    requireOrderWriter(actor);
    const order = await this.get(actor, id);
    const revision = this.expect(order, request?.revision);
    if (order.status === 'CANCELLED') {
      throw new CrmConflictError('ORDER_NOT_EDITABLE', 'Đơn đã huỷ, không ghi chú thêm được.');
    }
    const infoNote = optionalText(request?.infoNote, ORDER_INFO_NOTE_MAX, 'ghi chú thông tin đơn hàng');
    await this.orders.saveInfoNote(actor.tenantId, id, revision, infoNote, actor.userId);
    return this.get(actor, id);
  }

  // -------------------------------------------------------------------------
  // Xác nhận, huỷ, đóng
  // -------------------------------------------------------------------------

  /** Nháp → Đã xác nhận (T4-09): kiểm hạn mức, giữ hàng ở Kho rồi ghi. */
  async confirm(actor: CrmActor, id: string, request: SalesOrderActionRequest): Promise<SalesOrderDetail> {
    requireOrderWriter(actor);
    let order = await this.get(actor, id);
    let revision = this.expect(order, request?.revision);
    assertOrderTransition(order.status, 'CONFIRMED');
    // Có luồng duyệt Hoạt động cho đơn bán: chỉ xác nhận được khi lần trình duyệt đã xong (đơn chờ duyệt hạn mức đã qua bước này).
    if (order.status === 'DRAFT') await this.approvals?.assertConfirmable(actor.tenantId, 'ORDER', id);
    if (order.status === 'CREDIT_PENDING' && this.credit.requestApproval) {
      // Có sổ công nợ (GĐ5): đơn chờ duyệt hạn mức chỉ được xác nhận qua quyết định duyệt.
      throw new CrmConflictError('CREDIT_APPROVAL_PENDING', 'Đơn đang chờ duyệt vượt hạn mức công nợ; chưa xác nhận được.');
    }
    if (!order.lines.length) throw new CrmValidationError('ORDER_EMPTY', 'Đơn chưa có dòng hàng nào.');
    this.assertMaterialsInKho(order, order.lines, 'reserve');
    const today = this.today();
    const contract = order.contractId ? await this.contracts.getContract(actor.tenantId, ALL, order.contractId) : undefined;
    if (contract) assertContractUsableForOrder(contract, today);
    if (order.status === 'DRAFT' && !order.warehouseCode && contract?.warehouseCode) {
      // Đơn chuyển từ báo giá được lập cùng hợp đồng khi hợp đồng chưa chọn kho: lấy kho của hợp đồng như khi
      // lập đơn từ hợp đồng (create), để dùng được phần giữ của hợp đồng và làm kho xuất mặc định.
      const header = this.headerInput(
        {
          expectedDeliveryDate: order.expectedDeliveryDate,
          warehouseCode: contract.warehouseCode,
          deliveryAddress: order.deliveryAddress,
          note: order.note,
          priceDate: order.priceDate,
          shipping: order.shipping,
        },
        null,
      );
      await this.orders.updateDraft(
        actor.tenantId,
        id,
        revision,
        { ...header, priceListId: order.priceListId, totals: order.totals },
        undefined,
        actor.userId,
      );
      order = await this.get(actor, id);
      revision = order.revision;
    }

    // Điểm mở rộng của T5-10: vượt hạn mức thì chặn hoặc đưa đi duyệt (Chờ duyệt hạn mức).
    if (order.status === 'DRAFT') {
      const decision = await this.credit.evaluate({
        tenantId: actor.tenantId,
        customerId: order.customerId,
        orderId: order.id,
        orderAmount: order.totals.totalAmount,
      });
      if (decision.outcome === 'BLOCK') throw new CrmConflictError('CREDIT_LIMIT_EXCEEDED', decision.message);
      if (decision.outcome === 'APPROVAL') {
        if (this.credit.requestApproval) {
          await this.credit.requestApproval({
            tenantId: actor.tenantId,
            orderId: id,
            revision,
            actorId: actor.userId,
            orderAmount: order.totals.totalAmount,
            message: decision.message,
          });
        } else {
          await this.orders.transition(
            actor.tenantId,
            id,
            revision,
            { from: 'DRAFT', to: 'CREDIT_PENDING', action: 'credit-check', reason: decision.message },
            actor.userId,
          );
        }
        return this.get(actor, id);
      }
    }

    await this.reserveAndConfirm(actor.tenantId, order, revision, contract, today, actor.userId);
    return this.get(actor, id);
  }

  /**
   * Yêu cầu duyệt vượt hạn mức đã được duyệt (trực tiếp hoặc qua Quy trình, D5):
   * giữ hàng rồi Chờ duyệt hạn mức → Đã xác nhận. Đơn không còn Chờ duyệt hạn mức
   * thì bỏ qua (`false`). Không kiểm quyền người dùng: bên gọi đã kiểm người duyệt.
   */
  async confirmAfterCreditApproval(tenantId: string, orderId: string, actorId: string | null): Promise<boolean> {
    const stored = await this.orders.getOrder(tenantId, ALL, orderId, this.today());
    if (!stored || stored.status !== 'CREDIT_PENDING') return false;
    const order = await this.withMaterialFlags(tenantId, stored);
    const today = this.today();
    const contract = order.contractId ? await this.contracts.getContract(tenantId, ALL, order.contractId) : undefined;
    if (contract) assertContractUsableForOrder(contract, today);
    await this.reserveAndConfirm(tenantId, order, order.revision, contract, today, actorId ?? order.ownerUserId);
    return true;
  }

  /** Giữ hàng ở Kho (hoặc dùng phần giữ của hợp đồng) rồi ghi Đã xác nhận; ghi lỗi thì nhả phần vừa giữ. */
  private async reserveAndConfirm(
    tenantId: string,
    order: SalesOrderDetail,
    revision: number,
    contract: ContractDetail | undefined,
    today: string,
    actorId: string,
  ): Promise<void> {
    const id = order.id;
    const stock = order.lines.filter((line) => line.materialKind !== 'SERVICE');
    this.assertMaterialsInKho(order, stock, 'reserve');
    let reservations: OrderLineReservation[] = [];
    let expiresAt: string | null = null;
    let own: ReservedStock | null = null;
    if (stock.length) {
      const missing = stock.filter((line) => !lineWarehouseCode(line, order.warehouseCode));
      if (missing.length) {
        throw new CrmValidationError(
          'WAREHOUSE_REQUIRED',
          `Chưa có kho giữ hàng cho ${missing.map((line) => `dòng ${line.lineNo} (${line.materialCode})`).join(', ')}; chọn kho cho dòng hoặc kho mặc định của đơn trước khi xác nhận.`,
        );
      }
      const inherited = contract ? await this.inheritContractReservation(tenantId, order, stock, contract) : null;
      if (inherited) {
        reservations = inherited;
        expiresAt = contract?.reservation?.expiresAt ?? null;
      } else {
        own = await this.reserve(tenantId, order, stock, today);
        expiresAt = own.expiresAt;
        reservations = stock.map((line) => ({
          lineId: line.id,
          reservationId: (own as ReservedStock).reservationId,
          reservationCode: (own as ReservedStock).reservationCode,
          source: 'ORDER' as const,
          quantity: line.quantity,
        }));
      }
    }
    try {
      await this.orders.confirm(tenantId, id, revision, order.status, { expiresAt, lines: reservations }, actorId);
    } catch (error) {
      // Ghi đơn lỗi sau khi Kho đã giữ: nhả lại và đổi khoá cho lần sau.
      if (own) {
        await this.inventory.release(tenantId, own.reservationCode).catch(() => undefined);
        await this.orders.bumpReserveAttempt(tenantId, id).catch(() => undefined);
      }
      throw error;
    }
  }

  /**
   * Huỷ đơn (có lý do). Đơn có đợt Đã xuất kho còn hàng ở phía khách (`deliveriesToReturn`): chỉ quản lý kinh doanh
   * (như đóng tay) và phải xác nhận nhập trả (`confirmReturn`); store xếp lệnh yêu cầu Kho lập phiếu nhập trả nháp cho
   * từng đợt. Dịch vụ đã giao giữ công nợ. Store so `revision` nên Kho xuất thêm giữa chừng thì người dùng phải tải lại.
   */
  async cancel(actor: CrmActor, id: string, request: CancelSalesOrderRequest): Promise<SalesOrderDetail> {
    requireOrderWriter(actor);
    const order = await this.get(actor, id);
    const revision = this.expect(order, request?.revision);
    assertOrderTransition(order.status, 'CANCELLED');
    const reason = optionalText(request?.reason, 2000, 'lý do');
    if (!reason) throw new CrmValidationError('REASON_REQUIRED', 'Phải ghi lý do huỷ đơn.');
    const returns = deliveriesToReturn(order);
    if (returns.length) {
      if (!actor.isTenantAdmin && actor.canCancelShippedOrder !== true) {
        throw new CrmForbiddenError('Bạn không có quyền huỷ đơn đã xuất kho và yêu cầu nhập trả.');
      }
      if (request?.confirmReturn !== true) {
        const codes = returns.map((delivery) => delivery.code);
        throw new CrmConflictError(
          'RETURN_CONFIRMATION_REQUIRED',
          `Huỷ đơn sẽ yêu cầu Kho nhập trả hàng của ${codes.length} đợt đã xuất (${codes.join(', ')}); vui lòng xác nhận.`,
          { deliveries: codes },
        );
      }
    }
    await this.orders.cancel(actor.tenantId, id, revision, order.status, reason, actor.userId);
    // Nhả phần giữ ngay sau khi ghi; lỗi để job gửi lại.
    await this.dispatcher.dispatch(actor.tenantId).catch(() => undefined);
    return this.get(actor, id);
  }

  /**
   * Yêu cầu Kho nhập trả lại một đợt của đơn đã huỷ: phần còn lại sau lần nhập trả một phần, hoặc sau khi thủ kho huỷ
   * phiếu nhập trả. Quản lý kinh doanh, như huỷ đơn có hàng đã xuất.
   */
  async requestDeliveryReturn(actor: CrmActor, orderId: string, deliveryId: string, request: SalesOrderActionRequest): Promise<SalesOrderDetail> {
    requireOrderWriter(actor);
    if (!actor.isTenantAdmin && actor.canCancelShippedOrder !== true) throw new CrmForbiddenError('Bạn không có quyền yêu cầu nhập trả.');
    const order = await this.get(actor, orderId);
    const revision = this.expect(order, request?.revision);
    const delivery = order.deliveries.find((entry) => entry.id === deliveryId);
    if (!delivery) throw new CrmNotFoundError('Không tìm thấy đợt giao.');
    if (!canRequestDeliveryReturn(order, delivery)) {
      throw new CrmConflictError(
        'RETURN_NOT_REQUESTABLE',
        order.status !== 'CANCELLED'
          ? 'Chỉ yêu cầu nhập trả cho đợt của đơn đã huỷ.'
          : delivery.returnStatus === 'REQUESTED'
            ? 'Đợt đang chờ Kho nhập trả.'
            : 'Đợt không còn hàng đã xuất để nhập trả.',
      );
    }
    const reason = optionalText(request?.reason, 500, 'lý do');
    await this.orders.requestDeliveryReturn(actor.tenantId, orderId, revision, deliveryId, { reason, actorId: actor.userId });
    await this.dispatcher.dispatch(actor.tenantId).catch(() => undefined);
    return this.get(actor, orderId);
  }

  /** Đã giao đủ → Hoàn tất bằng tay (Q8): quản lý kinh doanh, có lý do. */
  async close(actor: CrmActor, id: string, request: SalesOrderActionRequest): Promise<SalesOrderDetail> {
    requireOrderWriter(actor);
    if (!actor.isTenantAdmin && actor.canCloseOrder !== true) {
      throw new CrmForbiddenError('Bạn không có quyền đóng đơn bằng tay.');
    }
    const order = await this.get(actor, id);
    const revision = this.expect(order, request?.revision);
    assertOrderTransition(order.status, 'DONE');
    const reason = optionalText(request?.reason, 2000, 'lý do');
    if (!reason) throw new CrmValidationError('REASON_REQUIRED', 'Phải ghi lý do đóng đơn.');
    await this.orders.transition(actor.tenantId, id, revision, { from: order.status, to: 'DONE', action: 'close', reason }, actor.userId);
    return this.get(actor, id);
  }

  // -------------------------------------------------------------------------
  // Kế hoạch giao, yêu cầu xuất
  // -------------------------------------------------------------------------

  async saveDelivery(
    actor: CrmActor,
    orderId: string,
    deliveryId: string | null,
    request: SaveDeliveryPlanRequest,
  ): Promise<SalesOrderDetail> {
    requireOrderWriter(actor);
    const order = await this.get(actor, orderId);
    const revision = this.expect(order, request?.revision);
    if (!canPlanDeliveries(order.status)) {
      throw new CrmConflictError('ORDER_NOT_PLANNABLE', 'Đơn đã giao đủ, hoàn tất hoặc đã huỷ; không lập đợt giao được.');
    }
    if (deliveryId) {
      const delivery = order.deliveries.find((entry) => entry.id === deliveryId);
      if (!delivery) throw new CrmNotFoundError('Không tìm thấy đợt giao.');
      if (delivery.status !== 'PLANNED') {
        throw new CrmConflictError('DELIVERY_LOCKED', 'Đợt giao đã yêu cầu xuất kho, không sửa được.');
      }
    }
    const plannedDate = optionalDate(request?.plannedDate, 'ngày giao dự kiến');
    if (!plannedDate) throw new CrmValidationError('PLANNED_DATE_REQUIRED', 'Vui lòng nhập ngày giao dự kiến.');
    const lines = validateDeliveryLines({
      orderLines: order.lines,
      existing: order.deliveries.flatMap((delivery) =>
        delivery.lines.map((line) => ({
          deliveryId: delivery.id,
          orderLineId: line.orderLineId,
          status: delivery.status,
          plannedQuantity: line.plannedQuantity,
          deliveredQuantity: line.deliveredQuantity,
        })),
      ),
      deliveryId,
      lines: request?.lines,
      deliveryCount: order.deliveries.length,
    });
    const warehouse = optionalText(request?.warehouseCode, 50, 'mã kho');
    // Không chọn kho xuất: các dòng hàng tồn kho của đợt cùng một kho thì lấy kho đó (D3-37), không thì kho mặc định.
    const byId = new Map(order.lines.map((line) => [line.id, line]));
    const lineWarehouses = [
      ...new Set(
        lines
          .map((line) => byId.get(line.orderLineId))
          .filter((line): line is SalesOrderLine => !!line && line.materialKind !== 'SERVICE')
          .map((line) => lineWarehouseCode(line, order.warehouseCode))
          .filter((code): code is string => !!code),
      ),
    ];
    if (!warehouse && lineWarehouses.length > 1) {
      // Không lấy kho mặc định của đơn cho đợt nhiều kho: Kho sẽ xuất sai kho, phần giữ ở kho đúng tự hết hạn.
      throw new CrmValidationError(
        'WAREHOUSE_REQUIRED',
        `Đợt giao có hàng giữ ở nhiều kho (${lineWarehouses.join(', ')}); tách đợt theo kho, hoặc dùng "Yêu cầu xuất kho toàn bộ" để tự tách.`,
      );
    }
    const defaultWarehouse = lineWarehouses.length === 1 ? lineWarehouses[0] : order.warehouseCode;
    await this.orders.saveDelivery(
      actor.tenantId,
      orderId,
      revision,
      deliveryId,
      {
        plannedDate,
        warehouseCode: warehouse ? warehouse.toUpperCase() : defaultWarehouse,
        address: optionalText(request?.address, 500, 'địa chỉ giao') ?? order.deliveryAddress,
        note: optionalText(request?.note, 2000, 'ghi chú'),
        lines,
      },
      actor.userId,
    );
    return this.get(actor, orderId);
  }

  async cancelDelivery(actor: CrmActor, orderId: string, deliveryId: string, request: SalesOrderActionRequest): Promise<SalesOrderDetail> {
    requireOrderWriter(actor);
    const order = await this.get(actor, orderId);
    const revision = this.expect(order, request?.revision);
    const delivery = order.deliveries.find((entry) => entry.id === deliveryId);
    if (!delivery) throw new CrmNotFoundError('Không tìm thấy đợt giao.');
    if (delivery.status !== 'PLANNED') {
      throw new CrmConflictError('DELIVERY_LOCKED', 'Chỉ bỏ được đợt giao chưa yêu cầu xuất kho.');
    }
    await this.orders.cancelDelivery(actor.tenantId, orderId, revision, deliveryId, actor.userId);
    return this.get(actor, orderId);
  }

  /** Đợt giao → yêu cầu xuất kho (T4-11); dòng dịch vụ không gửi Kho. */
  async requestIssue(actor: CrmActor, orderId: string, deliveryId: string, request: SalesOrderActionRequest): Promise<SalesOrderDetail> {
    requireOrderWriter(actor);
    const order = await this.get(actor, orderId);
    const revision = this.expect(order, request?.revision);
    if (!canRequestIssue(order.status)) {
      throw new CrmConflictError('ORDER_NOT_CONFIRMED', 'Đơn phải được xác nhận trước khi yêu cầu xuất kho.');
    }
    const delivery = order.deliveries.find((entry) => entry.id === deliveryId);
    if (!delivery) throw new CrmNotFoundError('Không tìm thấy đợt giao.');
    if (delivery.status !== 'PLANNED') {
      throw new CrmConflictError('DELIVERY_ALREADY_REQUESTED', 'Đợt giao đã yêu cầu xuất kho.');
    }
    this.assertDeliveryMaterialsInKho(order, delivery.lines.map((line) => line.orderLineId));
    const warehouseCode = this.issueWarehouse(order, delivery);
    // Đợt xuất từ kho khác kho đang giữ hàng của dòng: chặn (Kho sẽ xuất từ tồn tự do, phần giữ ở kho đúng tự hết hạn).
    const problems = issuePrecheck(
      order,
      [{ deliveryCode: delivery.code, warehouseCode, lines: delivery.lines.map((line) => ({ orderLineId: line.orderLineId, quantity: line.plannedQuantity })) }],
      { strict: false },
    ).filter((problem) => problem.code === 'RESERVATION_WAREHOUSE_MISMATCH');
    if (problems.length) throw precheckError(problems);
    const attempts = await this.orders.issueAttempts(actor.tenantId, orderId);
    const document = await this.sendIssue(actor.tenantId, order, delivery, warehouseCode, attempts.get(delivery.id) ?? 1);
    await this.markRequested(actor.tenantId, order, delivery, revision, document, actor.userId);
    return this.get(actor, orderId);
  }

  /**
   * Yêu cầu xuất kho toàn bộ phần còn lại của đơn: đợt Kế hoạch có sẵn (tách theo kho nếu chưa chọn kho mà có hàng ở
   * nhiều kho) và phần chưa lập đợt (mỗi kho một đợt mới), rồi gửi Kho từng đợt. Kiểm trước phần giữ hàng của từng
   * dòng (đúng kho, đủ số, còn hiệu lực) và báo đúng dòng, chưa gửi gì. Đợt gửi lỗi (Kho từ chối, mất kết nối) không
   * làm hỏng đợt khác: kết quả liệt kê đợt đã gửi và đợt lỗi; bấm lại thì đợt lỗi (vẫn Kế hoạch) được gửi lại cùng khoá
   * chống lặp `crm-delivery:<id>`. Cùng quyền với yêu cầu xuất từng đợt.
   */
  async requestIssueAll(actor: CrmActor, orderId: string, request: RequestIssueAllRequest): Promise<RequestIssueAllResult> {
    requireOrderWriter(actor);
    const order = await this.get(actor, orderId);
    const revision = this.expect(order, request?.revision);
    if (!canRequestIssue(order.status)) {
      throw new CrmConflictError('ORDER_NOT_CONFIRMED', 'Đơn phải được xác nhận trước khi yêu cầu xuất kho.');
    }
    const today = this.today();
    const requestedDate = optionalDate(request?.plannedDate, 'ngày giao');
    // Ngày giao của đợt mới: ngày chọn, không thì ngày giao dự kiến của đơn (đã qua thì hôm nay).
    const plannedDate = requestedDate ?? (order.expectedDeliveryDate && order.expectedDeliveryDate >= today ? order.expectedDeliveryDate : today);
    const groups = planIssueAll(order, { plannedDate });
    if (!groups.length) {
      throw new CrmConflictError('NOTHING_TO_ISSUE', 'Đơn không còn số lượng nào cần yêu cầu xuất kho.');
    }
    this.assertDeliveryMaterialsInKho(order, groups.flatMap((group) => group.lines.map((line) => line.orderLineId)));
    const problems = issuePrecheck(order, groups, { strict: true });
    if (problems.length) throw precheckError(problems);
    const ids = await this.orders.applyIssuePlan(
      actor.tenantId,
      orderId,
      revision,
      groups.map((group) => ({
        deliveryId: group.deliveryId,
        changed: group.changed,
        plannedDate: group.plannedDate,
        warehouseCode: group.warehouseCode,
        address: group.address,
        note: group.note,
        lines: group.lines,
      })),
      actor.userId,
    );
    const planned = await this.get(actor, orderId);
    const attempts = await this.orders.issueAttempts(actor.tenantId, orderId);
    const requested: RequestIssueAllEntry[] = [];
    const failed: RequestIssueAllFailure[] = [];
    for (const [index, id] of ids.entries()) {
      const delivery = planned.deliveries.find((entry) => entry.id === id);
      if (!delivery || delivery.status !== 'PLANNED') continue;
      const warehouseCode = groups[index]?.warehouseCode ?? null;
      try {
        const document = await this.sendIssue(actor.tenantId, planned, delivery, this.issueWarehouse(planned, delivery), attempts.get(id) ?? 1);
        // Đã khoá đúng đợt Kế hoạch ở store; không so `revision` để các đợt sau vẫn ghi được.
        await this.markRequested(actor.tenantId, planned, delivery, null, document, actor.userId);
        requested.push({ deliveryId: id, deliveryCode: delivery.code, warehouseCode, documentCode: document?.documentCode ?? null });
      } catch (error) {
        failed.push({
          deliveryId: id,
          deliveryCode: delivery.code,
          warehouseCode,
          code: error instanceof CrmError ? error.code : 'ISSUE_REQUEST_FAILED',
          message: error instanceof CrmError ? error.message : 'Không gửi được yêu cầu xuất kho; vui lòng thử lại.',
        });
      }
    }
    return { order: await this.get(actor, orderId), requested, failed };
  }

  /**
   * Người bán rút yêu cầu xuất của một đợt (Kho chưa ghi sổ): huỷ chứng từ xuất nháp ở Kho rồi đưa đợt về Kế hoạch để
   * sửa hoặc yêu cầu xuất lại. Kho đã ghi sổ thì báo, đợt sẽ sang Đã xuất kho khi nhận kết quả. Sự kiện huỷ Kho phát
   * về sau thấy đợt đã về Kế hoạch nên bỏ qua.
   */
  async cancelIssueRequest(actor: CrmActor, orderId: string, deliveryId: string, request: SalesOrderActionRequest): Promise<SalesOrderDetail> {
    requireOrderWriter(actor);
    const order = await this.get(actor, orderId);
    this.expect(order, request?.revision);
    const delivery = order.deliveries.find((entry) => entry.id === deliveryId);
    if (!delivery) throw new CrmNotFoundError('Không tìm thấy đợt giao.');
    if (delivery.status !== 'REQUESTED' || !delivery.issueDocumentId) {
      throw new CrmConflictError('DELIVERY_NOT_REQUESTED', 'Chỉ huỷ được yêu cầu xuất của đợt đang chờ Kho xuất.');
    }
    const reason = optionalText(request?.reason, 500, 'lý do');
    try {
      await this.inventory.cancelIssueRequest(actor.tenantId, {
        documentId: delivery.issueDocumentId,
        sourceId: delivery.id,
        reason: reason ?? `Bán hàng rút yêu cầu xuất đợt ${delivery.code}.`,
        actorUserId: actor.userId,
      });
    } catch (error) {
      if (error instanceof CrmError && error.code === 'ISSUE_REQUEST_POSTED') {
        throw new CrmConflictError(
          'ISSUE_ALREADY_POSTED',
          `Kho đã ghi sổ xuất chứng từ ${delivery.issueDocumentCode ?? ''}; không huỷ được. Đợt sẽ sang Đã xuất kho khi Bán hàng nhận kết quả.`,
        );
      }
      // Kho không còn chứng từ: không có gì để huỷ, vẫn đưa đợt về Kế hoạch.
      if (!(error instanceof CrmError && error.code === 'STOCK_DOCUMENT_NOT_FOUND')) throw error;
    }
    // Kho đã huỷ: ghi ngay không so `revision` (người khác vừa sửa đơn thì sự kiện huỷ của Kho cũng đưa đợt về).
    await this.orders.revertIssueRequest(actor.tenantId, orderId, deliveryId, delivery.issueDocumentId, {
      actorId: actor.userId,
      reason: reason ? `Rút yêu cầu xuất ${delivery.issueDocumentCode ?? ''}: ${reason}` : null,
    });
    return this.get(actor, orderId);
  }

  /**
   * Ghi đợt Đã yêu cầu xuất sau khi Kho đã tạo chứng từ nháp. Đơn vừa bị huỷ hay đóng (người khác thao tác cùng lúc)
   * thì huỷ luôn chứng từ vừa tạo ở Kho (cố gắng, lỗi thì bỏ qua: Kho xuất về sau sẽ bị đánh dấu cần xử lý tay). Lỗi
   * khác (bản cũ, đợt vừa được gửi) giữ chứng từ: gửi lại cùng khoá chống lặp nhận đúng chứng từ đó.
   */
  private async markRequested(
    tenantId: string,
    order: SalesOrderDetail,
    delivery: DeliveryPlan,
    revision: number | null,
    document: { readonly documentId: string; readonly documentCode: string } | null,
    actorId: string,
  ): Promise<void> {
    try {
      await this.orders.markDeliveryRequested(tenantId, order.id, revision, delivery.id, document, actorId);
    } catch (error) {
      if (document && error instanceof CrmError && error.code === 'INVALID_ORDER_TRANSITION') {
        await this.inventory
          .cancelIssueRequest(tenantId, {
            documentId: document.documentId,
            sourceId: delivery.id,
            reason: `Đơn ${order.code} không còn yêu cầu xuất được.`,
            actorUserId: actorId,
          })
          .catch(() => undefined);
      }
      throw error;
    }
  }

  /** Kho xuất của đợt: kho đã chọn, không thì kho chung của các dòng hàng kho (nhiều kho thì phải chọn hoặc tách). */
  private issueWarehouse(order: SalesOrderDetail, delivery: DeliveryPlan): string | null {
    const byId = new Map(order.lines.map((line) => [line.id, line]));
    const stock = delivery.lines.filter((line) => line.materialKind !== 'SERVICE');
    if (!stock.length) return null;
    const lineWarehouses = [
      ...new Set(stock.map((line) => lineWarehouseCode(byId.get(line.orderLineId) ?? {}, order.warehouseCode)).filter((code): code is string => !!code)),
    ];
    const warehouseCode = delivery.warehouseCode ?? (lineWarehouses.length === 1 ? lineWarehouses[0] : null) ?? (lineWarehouses.length ? null : order.warehouseCode);
    if (!warehouseCode) {
      throw new CrmValidationError(
        'WAREHOUSE_REQUIRED',
        lineWarehouses.length > 1
          ? `Đợt giao có hàng ở nhiều kho (${lineWarehouses.join(', ')}); chọn kho xuất cho đợt giao hoặc tách đợt theo kho.`
          : 'Vui lòng chọn kho xuất cho đợt giao.',
      );
    }
    return warehouseCode;
  }

  /** Chặn yêu cầu xuất kho khi một dòng hàng của đợt dùng vật tư không còn trong Kho. */
  private assertDeliveryMaterialsInKho(order: SalesOrderDetail, orderLineIds: readonly string[]): void {
    const ids = new Set(orderLineIds);
    this.assertMaterialsInKho(
      order,
      order.lines.filter((line) => ids.has(line.id)),
      'issue',
    );
  }

  /** Gửi Kho chứng từ xuất nháp của đợt (bỏ dòng dịch vụ); đợt chỉ có dịch vụ thì không gửi (`null`). */
  private async sendIssue(
    tenantId: string,
    order: SalesOrderDetail,
    delivery: DeliveryPlan,
    warehouseCode: string | null,
    attempt: number,
  ): Promise<Pick<IssueRequestResult, 'documentId' | 'documentCode'> | null> {
    const stock = delivery.lines.filter((line) => line.materialKind !== 'SERVICE');
    if (!stock.length || !warehouseCode) return null;
    const byId = new Map(order.lines.map((line) => [line.id, line]));
    const request: IssueRequestInput = {
      idempotencyKey: issueRequestIdempotencyKey(delivery.id, attempt),
      warehouseCode,
      sourceType: CRM_DELIVERY_SOURCE_TYPE,
      sourceId: delivery.id,
      documentDate: delivery.plannedDate,
      note: `Giao hàng đơn ${order.code}, đợt ${delivery.code}`,
      lines: stock.map((line) => {
        const orderLine = byId.get(line.orderLineId);
        // Trừ vào phần đã giữ khi cùng kho giữ và còn đủ phần giữ; không thì xuất từ tồn khả dụng.
        const useReservation =
          orderLine?.reservationStatus === 'HELD' &&
          !!orderLine.reservationCode &&
          warehouseCode === lineWarehouseCode(orderLine, order.warehouseCode) &&
          orderLine.reservedQuantity >= line.plannedQuantity;
        const reservationId = useReservation ? (orderLine?.reservationId ?? undefined) : undefined;
        return { materialCode: line.materialCode, quantity: line.plannedQuantity, ...(reservationId ? { reservationId } : {}) };
      }),
    };
    let document: IssueRequestResult;
    try {
      document = await this.inventory.createIssueRequest(tenantId, request);
    } catch (error) {
      // Kho không thấy vật tư (đã xoá sau lần kiểm cuối): nói rõ mã và hướng xử lý thay vì lỗi chung.
      throw this.materialNotFound(order, order.lines, error, 'issue');
    }
    return { documentId: document.documentId, documentCode: document.documentCode };
  }

  /** Tồn khả dụng theo kho của các mặt hàng (chọn kho giữ hàng, kho xuất). */
  async materialStock(actor: CrmActor, rawIds: unknown): Promise<CrmMaterialStock[]> {
    const ids = String(rawIds ?? '')
      .split(',')
      .map((value) => value.trim().toLowerCase())
      .filter((value) => isUuid(value))
      .slice(0, 100);
    if (!ids.length) return [];
    const known = await this.catalog.materials(actor.tenantId, ids);
    return [...known.values()].map((material) => ({
      materialId: material.id,
      materialCode: material.code,
      kind: material.kind ?? null,
      totalAvailable: material.totalAvailable ?? null,
      byWarehouse: (material.availableByWarehouse ?? []).map((stock) => ({ warehouseCode: stock.warehouseCode, available: stock.available })),
    }));
  }

  /**
   * Danh sách kho của Kho để chọn kho xuất trong kế hoạch giao (T4-19):
   * `search` theo mã, tên; `codes` lấy thêm kho đang chọn (kể cả kho đã ngừng).
   */
  async warehouses(actor: CrmActor, query: { search?: unknown; codes?: unknown }): Promise<CrmWarehouseOption[]> {
    if (!this.catalog.warehouses) return [];
    const search = typeof query?.search === 'string' ? query.search.trim().slice(0, 100) : '';
    const codes = String(query?.codes ?? '')
      .split(',')
      .map((code) => code.trim().toUpperCase())
      .filter((code) => code && code.length <= 50)
      .slice(0, 50);
    return this.catalog.warehouses(actor.tenantId, { search, codes });
  }

  // -------------------------------------------------------------------------
  // Cấu hình
  // -------------------------------------------------------------------------

  async salesSettings(actor: CrmActor): Promise<SalesSettings> {
    void actor;
    const [reservationHoldDays, contractExpiringDays] = await Promise.all([
      this.settings.reservationHoldDays(actor.tenantId),
      this.settings.contractExpiringDays(actor.tenantId),
    ]);
    return { reservationHoldDays, contractExpiringDays };
  }

  async saveSalesSettings(actor: CrmActor, request: Partial<SalesSettings>): Promise<SalesSettings> {
    requireSalesManager(actor);
    const current = await this.salesSettings(actor);
    const reservationHoldDays =
      optionalInteger(request?.reservationHoldDays, 1, 365, 'số ngày giữ hàng') ?? current.reservationHoldDays ?? DEFAULT_RESERVATION_HOLD_DAYS;
    const contractExpiringDays =
      optionalInteger(request?.contractExpiringDays, 1, 365, 'số ngày báo trước khi hợp đồng hết hạn') ??
      current.contractExpiringDays ??
      DEFAULT_CONTRACT_EXPIRING_DAYS;
    await this.settings.save(actor.tenantId, { reservationHoldDays, contractExpiringDays }, actor.userId);
    return this.salesSettings(actor);
  }

  // -------------------------------------------------------------------------
  // Nội bộ
  // -------------------------------------------------------------------------

  /**
   * Đơn từ hợp đồng đang giữ hàng ở cùng kho: dùng phần giữ của hợp đồng nếu
   * mọi dòng hàng tồn kho của đơn còn nằm trong số lượng hợp đồng chưa đơn khác
   * dùng. Không đủ thì trả `null` (đơn tự giữ hàng riêng).
   */
  private async inheritContractReservation(
    tenantId: string,
    order: SalesOrderDetail,
    stock: readonly SalesOrderLine[],
    contract: ContractDetail,
  ): Promise<OrderLineReservation[] | null> {
    const reservation = contract.reservation;
    if (!reservation || reservation.status !== 'HELD') return null;
    // Phần hợp đồng giữ theo mặt hàng và kho (D3-37): dòng đơn chỉ dùng được phần giữ ở đúng kho của dòng.
    const contractWarehouse = new Map<string, Set<string>>();
    const covered = new Map<string, number>();
    for (const line of contract.lines) {
      if (line.materialKind === 'SERVICE' || line.quantity === null) continue;
      const key = `${line.materialId}|${lineWarehouseCode(line, contract.warehouseCode) ?? ''}`;
      covered.set(key, round3((covered.get(key) ?? 0) + line.quantity));
      contractWarehouse.set(line.materialId, (contractWarehouse.get(line.materialId) ?? new Set()).add(key));
    }
    // Phần đơn khác đã dùng tính theo mặt hàng; mặt hàng giữ ở một kho thì quy hết vào kho đó, giữ ở nhiều kho thì
    // không chia được nên đơn tự giữ riêng (an toàn: không dùng quá phần hợp đồng đã giữ).
    const usedByMaterial = new Map(await this.orders.contractReservationUsage(tenantId, contract.id, order.id));
    const used = new Map<string, number>();
    for (const [materialId, quantity] of usedByMaterial) {
      const keys = contractWarehouse.get(materialId);
      if (!keys) continue;
      if (keys.size > 1) return null;
      used.set([...keys][0], quantity);
    }
    for (const line of stock) {
      const key = `${line.materialId}|${lineWarehouseCode(line, order.warehouseCode) ?? ''}`;
      const remaining = round3((covered.get(key) ?? 0) - (used.get(key) ?? 0));
      if (remaining < line.quantity) return null;
      used.set(key, round3((used.get(key) ?? 0) + line.quantity));
    }
    return stock.map((line) => ({
      lineId: line.id,
      reservationId: reservation.reservationId,
      reservationCode: reservation.reservationCode,
      source: 'CONTRACT' as const,
      quantity: line.quantity,
    }));
  }

  private async reserve(tenantId: string, order: SalesOrderDetail, stock: readonly SalesOrderLine[], today: string): Promise<ReservedStock> {
    const holdDays = await this.settings.reservationHoldDays(tenantId);
    const openDates = order.deliveries
      .filter((delivery) => delivery.status === 'PLANNED' || delivery.status === 'REQUESTED')
      .map((delivery) => delivery.plannedDate)
      .sort();
    const plannedDate = order.expectedDeliveryDate ?? openDates[openDates.length - 1] ?? null;
    const expiresAt = reservationExpiry({ today, now: this.now(), holdDays, plannedDate });
    for (let round = 0; round < 2; round += 1) {
      const attempt = await this.orders.reserveAttempt(tenantId, order.id);
      let reserved: ReservedStock;
      try {
        reserved = await this.inventory.reserve(tenantId, {
          idempotencyKey: reservationIdempotencyKey('crm-order', order.id, attempt),
          sourceType: CRM_ORDER_SOURCE_TYPE,
          sourceId: order.id,
          expiresAt,
          notes: `Đơn bán ${order.code}`,
          lines: stock.map((line) => ({
            materialCode: line.materialCode,
            warehouseCode: lineWarehouseCode(line, order.warehouseCode) as string,
            quantity: line.quantity,
          })),
        });
      } catch (error) {
        if (error instanceof CrmError && error.code === 'RESERVATION_INSUFFICIENT_STOCK') {
          throw shortageError(error, stock, `đơn ${order.code}`);
        }
        if (error instanceof CrmError && error.code === 'MATERIAL_NOT_FOUND') throw this.materialNotFound(order, stock, error, 'reserve');
        if (round === 0 && error instanceof CrmError && error.code === 'IDEMPOTENCY_KEY_CONFLICT') {
          await this.orders.bumpReserveAttempt(tenantId, order.id);
          continue;
        }
        throw error;
      }
      if (LIVE_RESERVATION.has(reserved.status)) return reserved;
      await this.orders.bumpReserveAttempt(tenantId, order.id);
    }
    throw new CrmConflictError('RESERVATION_RETRY', 'Không giữ được hàng ở Kho; vui lòng thử lại.');
  }

  private expect(order: SalesOrderDetail, value: unknown): number {
    const revision = revisionOf(value);
    if (revision !== order.revision) {
      throw new CrmConflictError('STALE_VERSION', 'Đơn bán vừa được người khác cập nhật. Vui lòng tải lại rồi thao tác lại.');
    }
    return revision;
  }

  private headerInput(
    request: Pick<CreateSalesOrderRequest, 'expectedDeliveryDate' | 'warehouseCode' | 'deliveryAddress' | 'note' | 'priceDate' | 'shipping'> | undefined,
    defaultWarehouse: string | null,
  ): Omit<OrderHeaderRecord, 'totals' | 'priceListId'> {
    const warehouse = optionalText(request?.warehouseCode, 50, 'mã kho') ?? defaultWarehouse;
    const shipping = request?.shipping
      ? {
          amount: boundedNumber(request.shipping.amount ?? 0, 0, AMOUNT_MAX, 'phí vận chuyển', 2),
          vatRate:
            request.shipping.vatRate === undefined || request.shipping.vatRate === null
              ? 10
              : boundedNumber(request.shipping.vatRate, 0, 100, 'thuế suất phí vận chuyển', 2),
        }
      : { amount: 0, vatRate: 10 };
    return {
      expectedDeliveryDate: optionalDate(request?.expectedDeliveryDate, 'ngày giao dự kiến'),
      warehouseCode: warehouse ? warehouse.toUpperCase() : null,
      deliveryAddress: optionalText(request?.deliveryAddress, 500, 'địa chỉ giao'),
      note: optionalText(request?.note, 4000, 'ghi chú'),
      priceDate: optionalDate(request?.priceDate, 'ngày tính giá'),
      shipping,
    };
  }

  /**
   * Bảng giá của đơn trực tiếp, đơn từ hợp đồng: không gửi là giữ `current`; `null` hoặc rỗng là bỏ chọn; chọn bảng khác
   * thì kiểm đang bật, còn hiệu lực tại ngày tính giá. Đơn có dòng thì bắt buộc có bảng giá (`PRICE_LIST_REQUIRED`) và
   * bảng đó phải còn áp dụng tại ngày tính giá (`PRICE_LIST_NOT_EFFECTIVE`).
   */
  private async orderPriceList(
    tenantId: string,
    requested: unknown,
    current: string | null,
    hasLines: boolean,
    date: string,
  ): Promise<string | null> {
    let priceListId = current;
    let checked = false;
    if (requested === null || requested === '') {
      priceListId = null;
    } else if (requested !== undefined && !(typeof requested === 'string' && requested.toLowerCase() === current)) {
      priceListId = (await requireSelectablePriceList(this.pricing, tenantId, requested, date)).id;
      checked = true;
    }
    if (hasLines) {
      if (!priceListId) throw priceListRequired();
      if (!checked) await requireSelectablePriceList(this.pricing, tenantId, priceListId, date);
    }
    return priceListId;
  }

  /** Đổi kho giữ hàng từng dòng (D3-37): dòng phải thuộc đơn; dòng dịch vụ bỏ qua (không giữ hàng). */
  private lineWarehouses(order: SalesOrderDetail, raw: unknown): { lineId: string; warehouseCode: string | null }[] | undefined {
    if (raw === undefined || raw === null) return undefined;
    if (!Array.isArray(raw) || raw.length > SALES_ORDER_LINES_MAX) {
      throw new CrmValidationError('INVALID_LINE_WAREHOUSES', 'Danh sách kho theo dòng không hợp lệ.');
    }
    const byId = new Map(order.lines.map((line) => [line.id, line]));
    return raw.flatMap((entry: { lineId?: unknown; warehouseCode?: unknown }) => {
      const line = typeof entry?.lineId === 'string' ? byId.get(entry.lineId) : undefined;
      if (!line) throw new CrmValidationError('INVALID_LINE_WAREHOUSES', 'Dòng đơn không còn; vui lòng tải lại đơn.');
      if (line.materialKind === 'SERVICE') return [];
      return [{ lineId: line.id, warehouseCode: optionalText(entry.warehouseCode, 50, 'mã kho')?.toUpperCase() ?? null }];
    });
  }

  /** Dòng từ request (thay toàn bộ): mặt hàng phải có trong danh mục Kho. */
  private async drafts(
    tenantId: string,
    raw: readonly SaveSalesOrderLineRequest[] | unknown,
    previous: readonly SalesOrderLine[] = [],
    /** Dòng của hợp đồng gốc: dòng đơn chưa chọn kho lấy kho riêng của dòng hợp đồng cùng mặt hàng (D3-37). */
    contractLines: readonly { readonly materialId: string; readonly warehouseCode?: string | null }[] = [],
  ): Promise<LineDraft[]> {
    if (!Array.isArray(raw)) throw new CrmValidationError('INVALID_LINES', 'Danh sách dòng đơn không hợp lệ.');
    if (raw.length > SALES_ORDER_LINES_MAX) {
      throw new CrmValidationError('TOO_MANY_LINES', `Mỗi đơn tối đa ${SALES_ORDER_LINES_MAX} dòng.`);
    }
    const requests = raw as SaveSalesOrderLineRequest[];
    const ids = [...new Set(requests.map((line) => (isUuid(line?.materialId) ? line.materialId.toLowerCase() : '')).filter(Boolean))];
    const known = ids.length ? await this.catalog.materials(tenantId, ids) : new Map<string, CatalogMaterial>();
    return requests.map((line, index) => {
      const fail = (message: string) => new CrmValidationError('INVALID_LINE', `Dòng ${index + 1}: ${message}`, { line: index + 1 });
      if (!isUuid(line?.materialId)) throw fail('vui lòng chọn mặt hàng.');
      // Dòng đang có của đơn dùng vật tư đã bị xoá khỏi Kho: giữ nguyên bản chụp để sửa dòng khác, bỏ dòng, đổi vật tư
      // của từng dòng không bị chặn vì dòng hỏng còn lại. Dòng mới thì mặt hàng phải có trong danh mục.
      const inKho = known.get(line.materialId.toLowerCase());
      const material = inKho ?? retainedMaterial(previous, line.materialId);
      if (!material) throw fail('mặt hàng không có trong danh mục Kho.');
      const retained = !inKho;
      try {
        const unit = line.unit ? requiredText(line.unit, 50, 'đơn vị tính') : material.unit;
        if (!unit) throw new CrmValidationError('UNIT_REQUIRED', 'Vui lòng nhập đơn vị tính.');
        const quantity = boundedNumber(line.quantity, 0, QUANTITY_MAX, 'số lượng', 3);
        if (quantity <= 0) throw new CrmValidationError('INVALID_QUANTITY', 'Số lượng phải lớn hơn 0.');
        const read = (value: unknown, max: number, label: string, decimals: number) =>
          value === undefined || value === null || value === '' ? null : boundedNumber(value, 0, max, label, decimals);
        const overrideUnitPrice = read(line.overrideUnitPrice, AMOUNT_MAX, 'đơn giá ghi đè', 2);
        const overrideDiscountPercent = read(line.overrideDiscountPercent, 100, 'chiết khấu ghi đè', 4);
        const overrideVatRate = read(line.overrideVatRate, 100, 'thuế suất sửa tay', 2);
        const before = previous.find((entry) => entry.materialId === material.id);
        const kind = material.kind ?? 'STOCK';
        return {
          id: randomUUID(),
          materialId: material.id,
          materialCode: material.code,
          materialName: material.name,
          unit,
          materialKind: kind,
          // Dịch vụ không giữ hàng, không xuất kho nên không có kho. Không gửi kho: giữ kho cũ của dòng, rồi kho của dòng
          // hợp đồng cùng mặt hàng (một kho duy nhất), không thì theo kho mặc định của đơn.
          warehouseCode:
            kind === 'SERVICE'
              ? null
              : line.warehouseCode !== undefined
                ? (optionalText(line.warehouseCode, 50, 'mã kho')?.toUpperCase() ?? null)
                : (before?.warehouseCode ?? singleWarehouse(contractLines.filter((entry) => entry.materialId === material.id))),
          category: material.category,
          quantity,
          overrideUnitPrice,
          overrideDiscountPercent,
          overrideVatRate,
          previousUnitCost: before?.estUnitCost ?? null,
          ...(retained && before ? { frozenPrice: { unitPrice: before.unitPrice, vatRate: before.vatRate } } : {}),
        };
      } catch (error) {
        if (error instanceof CrmValidationError) throw fail(error.message.charAt(0).toLowerCase() + error.message.slice(1));
        throw error;
      }
    });
  }

  /**
   * Tính giá cả đơn bằng engine giá (như báo giá); đơn từ hợp đồng dùng giá khung của chính hợp đồng. Đơn từ hợp đồng
   * lập theo báo giá (`quoteContract`) chỉ gồm mặt hàng của hợp đồng, đúng giá và thuế suất đã báo: không ghi đè, không
   * áp chính sách chiết khấu, để báo giá, hợp đồng và đơn bán khớp nhau.
   */
  private async price(
    tenantId: string,
    input: {
      readonly date: string;
      readonly customerId: string;
      readonly customerGroupId: string | null;
      readonly priceListId: string | null;
      readonly contractId: string | null;
      readonly quoteContract?: ContractDetail;
      readonly lines: readonly LineDraft[];
      readonly shipping: { amount: number; vatRate: number };
    },
  ): Promise<{ lines: OrderLineRecord[]; totals: SalesOrderTotals }> {
    if (!input.lines.length) {
      const shippingVat = Math.round((input.shipping.amount * input.shipping.vatRate) / 100);
      return {
        lines: [],
        totals: {
          grossAmount: 0,
          discountAmount: 0,
          netAmount: 0,
          shippingAmount: input.shipping.amount,
          vatAmount: shippingVat,
          totalAmount: input.shipping.amount + shippingVat,
        },
      };
    }
    const materialIds = [...new Set(input.lines.map((line) => line.materialId))];
    const [priceLists, policies, cap, contractPrices, known] = await Promise.all([
      this.pricing.priceListsForPricing(tenantId, input.date, input.priceListId, materialIds),
      this.pricing.policiesForPricing(tenantId, input.date),
      this.pricing.discountCapPercent(tenantId),
      this.pricing.contractPricesForPricing(tenantId, input.date, input.customerId, materialIds, input.contractId),
      this.catalog.materials(tenantId, materialIds).catch(() => new Map<string, CatalogMaterial>()),
    ]);
    const locked = input.quoteContract ? quoteContractPrices(input.quoteContract, input.lines) : undefined;
    const frozen = new Set<number>();
    const inputs: PricingLineInput[] = input.lines.map((line, index) => ({
      materialId: line.materialId,
      materialCode: line.materialCode,
      materialName: line.materialName,
      category: line.category,
      quantity: line.quantity,
      unit: line.unit,
      override: locked
        ? { unitPrice: locked[index].unitPrice, discountPercent: null, vatRate: locked[index].vatRate }
        : {
            unitPrice: line.overrideUnitPrice,
            discountPercent: line.overrideDiscountPercent,
            vatRate: line.overrideVatRate,
          },
    }));
    const runPricing = () =>
      priceQuote({
        date: input.date,
        customerId: input.customerId,
        customerGroupId: input.customerGroupId,
        priceListId: input.priceListId,
        lines: inputs,
        priceLists,
        policies: locked ? [] : policies,
        contractPrices,
        discountCapPercent: cap,
        shipping: input.shipping.amount > 0 ? input.shipping : null,
      });
    // Dòng vật tư đã xoá khỏi Kho mà bảng giá không còn giá: giữ đơn giá, thuế suất đã tính để không chặn việc sửa dòng khác.
    let priced: ReturnType<typeof priceQuote>;
    for (;;) {
      try {
        priced = runPricing();
        break;
      } catch (error) {
        const index = error instanceof CrmError && error.code === 'PRICE_NOT_FOUND' ? Number(error.details?.['line']) - 1 : Number.NaN;
        const keep = Number.isInteger(index) ? input.lines[index]?.frozenPrice : undefined;
        if (!keep || frozen.has(index) || inputs[index].override?.unitPrice != null) throw error;
        frozen.add(index);
        inputs[index] = { ...inputs[index], override: { unitPrice: keep.unitPrice, discountPercent: null, vatRate: inputs[index].override?.vatRate ?? keep.vatRate } };
      }
    }
    const lines = priced.lines.map((pricedLine, index): OrderLineRecord => {
      const line = input.lines[index];
      const material = known.get(line.materialId);
      return {
        id: line.id,
        lineNo: index + 1,
        materialId: line.materialId,
        materialCode: line.materialCode,
        materialName: line.materialName,
        unit: pricedLine.unit,
        materialKind: line.materialKind,
        category: pricedLine.category,
        quantity: pricedLine.quantity,
        listPrice: pricedLine.listPrice,
        priceSource: pricedLine.priceSource,
        priceReferenceId: pricedLine.priceReferenceId,
        priceReferenceCode: pricedLine.priceReferenceCode,
        appliedPolicies: pricedLine.appliedPolicies,
        discountPercent: pricedLine.discountPercent,
        // Giá khoá theo báo giá không phải ghi đè của người lập đơn.
        overridden: locked ? false : pricedLine.overridden,
        overrideUnitPrice: line.overrideUnitPrice,
        overrideDiscountPercent: line.overrideDiscountPercent,
        overrideVatRate: line.overrideVatRate,
        unitPrice: pricedLine.unitPriceAfterDiscount,
        grossAmount: pricedLine.grossAmount,
        discountAmount: pricedLine.discountAmount,
        vatRate: pricedLine.vatRate,
        lineAmount: pricedLine.lineAmount,
        vatAmount: pricedLine.vatAmount,
        lineTotal: pricedLine.lineTotal,
        estUnitCost: material ? (material.avgCost ?? null) : line.previousUnitCost,
        warehouseCode: line.warehouseCode,
      };
    });
    return { lines, totals: priced.totals };
  }
}

/**
 * Giá, thuế suất của từng dòng đơn lấy từ hợp đồng lập theo báo giá. Mặt hàng (cùng đơn vị) phải có trong hợp đồng và
 * dòng không được ghi đè đơn giá, chiết khấu, thuế suất; sai thì báo đúng dòng.
 */
function quoteContractPrices(
  contract: Pick<ContractDetail, 'code' | 'lines'>,
  lines: readonly Pick<LineDraft, 'materialId' | 'materialCode' | 'unit' | 'overrideUnitPrice' | 'overrideDiscountPercent' | 'overrideVatRate'>[],
): { unitPrice: number; vatRate: number }[] {
  return lines.map((line, index) => {
    const match = contract.lines.find(
      (entry) => entry.materialId === line.materialId && entry.unit.trim().toLowerCase() === line.unit.trim().toLowerCase(),
    );
    if (!match) {
      throw new CrmValidationError(
        'CONTRACT_ITEM_NOT_IN_QUOTE',
        `Dòng ${index + 1}: mặt hàng ${line.materialCode} (${line.unit}) không có trong hợp đồng ${contract.code} lập từ báo giá; đơn từ hợp đồng này chỉ gồm mặt hàng đã báo giá.`,
        { line: index + 1 },
      );
    }
    if (line.overrideUnitPrice !== null || line.overrideDiscountPercent !== null || line.overrideVatRate !== null) {
      throw new CrmValidationError(
        'CONTRACT_PRICE_LOCKED',
        `Dòng ${index + 1}: đơn từ hợp đồng lập theo báo giá dùng đúng giá và thuế suất đã báo, không ghi đè được.`,
        { line: index + 1 },
      );
    }
    return { unitPrice: match.unitPrice, vatRate: match.vatRate };
  });
}

/** Lỗi kiểm trước khi gửi Kho: một câu gộp các dòng, `details.lines` để giao diện hiện từng dòng. */
function precheckError(problems: readonly IssueProblem[]): CrmConflictError {
  return new CrmConflictError(
    problems.length === 1 ? problems[0].code : 'ISSUE_PRECHECK_FAILED',
    problems.length === 1 ? problems[0].message : `Chưa gửi Kho được: ${problems.map((problem) => problem.message).join(' ')}`,
    { lines: problems },
  );
}

/** Kho riêng chung của các dòng (đúng một kho); khác nhau hoặc không có thì rỗng. */
function singleWarehouse(lines: readonly { readonly warehouseCode?: string | null }[]): string | null {
  const codes = [...new Set(lines.map((line) => line.warehouseCode).filter((code): code is string => !!code))];
  return codes.length === 1 ? codes[0] : null;
}

/**
 * Bản chụp mặt hàng của dòng đang có (khi Kho không còn mặt hàng đó), để dòng đi qua lần lưu như cũ; giá vốn lấy lại
 * từ `previousUnitCost` của dòng.
 */
function retainedMaterial(previous: readonly SalesOrderLine[], materialId: string): CatalogMaterial | undefined {
  const own = previous.find((line) => line.materialId === materialId.toLowerCase() && line.materialMissing === true);
  if (!own) return undefined;
  return {
    id: own.materialId,
    code: own.materialCode,
    name: own.materialName,
    unit: own.unit,
    kind: own.materialKind,
    category: own.category,
  };
}

function lineDraftOf(line: SalesOrderLine): LineDraft {
  return {
    id: line.id,
    materialId: line.materialId,
    materialCode: line.materialCode,
    materialName: line.materialName,
    unit: line.unit,
    materialKind: line.materialKind,
    category: line.category,
    quantity: line.quantity,
    overrideUnitPrice: line.overrideUnitPrice,
    overrideDiscountPercent: line.overrideDiscountPercent,
    overrideVatRate: line.overrideVatRate,
    previousUnitCost: line.estUnitCost,
    warehouseCode: line.warehouseCode ?? null,
    ...(line.materialMissing ? { frozenPrice: { unitPrice: line.unitPrice, vatRate: line.vatRate } } : {}),
  };
}

/** Ngày giao mặc định của đợt sinh khi chuyển báo giá. */
export function defaultPlannedDate(today: string, leadDays: number): string {
  return addDays(today, leadDays);
}
