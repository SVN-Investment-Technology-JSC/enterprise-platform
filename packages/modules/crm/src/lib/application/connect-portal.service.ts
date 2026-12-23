import type { ContractDetail, CrmDocument, CrmPerson, SalesOrderDetail } from '@enterprise-platform/contracts-crm';
import {
  CRM_ORDER_NOTICE_REASON_MAX,
  CRM_PORTAL_REF_SOURCES,
  CRM_PORTAL_STAGE_SHORT_LABELS,
  crmCustomerLabel,
  parseReceivableStatementRecordId,
  receivableStatementRecordId,
  type CrmConnectDashboard,
  type CrmConnectDashboardAlert,
  type CrmConnectDashboardItem,
  type CrmConnectDashboardOrder,
  type CrmConnectProfile,
  type CrmPortalCardData,
  type CrmPortalCustomer,
  type CrmPortalOrderDetail,
  type CrmPortalOrderSummary,
  type CrmPortalPhoneMatch,
  type CrmPortalPromotion,
  type CrmPortalRef,
  type CrmPortalRefSource,
  type SaveCrmOrderNoticeRequest,
} from '@enterprise-platform/contracts-integration';
import { CrmForbiddenError, CrmNotFoundError, CrmValidationError } from '../domain/crm.error.js';
import { isPromotionEffective } from '../domain/promotion.js';
import type { ConnectPortalStore } from './connect-portal-store.port.js';
import {
  portalContract,
  portalPaymentTerm,
  portalPromotion,
  portalWarranty,
  previousMonth,
  receivableStatement,
  toPortalOrderDetail,
  toPortalOrderSummary,
  type OrderNoticeRow,
} from './connect-portal.mapper.js';
import type { ContractStore } from './contract-store.port.js';
import type { CrmActor } from './crm-actor.js';
import { crmSeesEverything } from './crm-actor.js';
import type { CrmDataScope, CrmDataScopeService } from './data-scope.js';
import { scopeIncludes } from './data-scope.js';
import type { DocumentStorage, DocumentStore } from './document-store.port.js';
import { vietnamToday } from './pricing.service.js';
import type { PromotionStore } from './promotion-store.port.js';
import type { ReceivableStore } from './receivable-store.port.js';
import type { SalesOrderStore } from './sales-order-store.port.js';
import type { CustomerGroupStore, CustomerStore, PeopleDirectory } from './sales-store.port.js';
import type { WarrantyStore } from './warranty.port.js';

const ALL: CrmDataScope = { kind: 'all' };
/** Số đơn tối đa đọc cho một khách (danh sách, bảng điều khiển): mới nhất trước. */
const ORDER_LIMIT = 50;
const REF_LIMIT = 20;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Thời hạn URL tải chứng từ cho khách. */
const DOCUMENT_URL_TTL_SECONDS = 300;

export interface ConnectPortalDeps {
  readonly customers: CustomerStore;
  readonly groups: CustomerGroupStore;
  readonly orders: SalesOrderStore;
  readonly contracts: ContractStore;
  readonly receivables: ReceivableStore;
  readonly documents: DocumentStore;
  readonly storage: DocumentStorage;
  readonly warranty: WarrantyStore;
  readonly promotions: PromotionStore;
  readonly people: PeopleDirectory;
  readonly portal: ConnectPortalStore;
  readonly scopes: Pick<CrmDataScopeService, 'resolve'>;
  readonly now?: () => Date;
}

function requireId(value: unknown, message = 'Không tìm thấy mục được yêu cầu.'): string {
  if (typeof value !== 'string' || !UUID.test(value)) throw new CrmNotFoundError(message);
  return value.toLowerCase();
}

const matches = (q: string, ...values: (string | null | undefined)[]) => !q || values.some((value) => (value ?? '').toLocaleLowerCase('vi').includes(q));

/**
 * Đọc dữ liệu Bán hàng cho SVN Connect (W4). Hai lối:
 *  - nội bộ (Connect thay mặt KHÁCH): phạm vi toàn tenant nhưng MỌI hàm nhận `customerId` và chỉ trả bản ghi của đúng khách đó (khác khách → 404);
 *  - nhân viên (thẻ của chính người đó): phạm vi dữ liệu Bán hàng của người gọi (`CrmDataScopeService`), công nợ cần `crm.receivable.read`.
 * Hàm chỉ đọc, trừ `saveNotice` (thông báo trễ hạn cho khách, cần quyền ghi đơn bán).
 */
export class ConnectPortalService {
  private readonly now: () => Date;

  constructor(private readonly deps: ConnectPortalDeps) {
    this.now = deps.now ?? (() => new Date());
  }

  private today(): string {
    return vietnamToday(this.now());
  }

  /* ------------------------------------------------- Dùng chung ------------------------------------------------- */

  private async names(tenantId: string): Promise<Map<string, string>> {
    const people: CrmPerson[] = [...(await this.deps.people.people(tenantId).catch(() => [])), ...((await this.deps.people.formerPeople?.(tenantId).catch(() => [])) ?? [])];
    return new Map(people.map((person) => [person.userId, person.displayName]));
  }

  private async contractOf(tenantId: string, scope: CrmDataScope, order: SalesOrderDetail): Promise<ContractDetail | null> {
    if (!order.contractId) return null;
    const contract = await this.deps.contracts.getContract(tenantId, scope, order.contractId);
    return contract && contract.customerId === order.customerId ? contract : null;
  }

  /** Đơn của khách (mới nhất trước), kèm hợp đồng và thông báo. */
  private async loadOrders(tenantId: string, scope: CrmDataScope, customerId: string, ids?: readonly string[]) {
    const today = this.today();
    const page = await this.deps.orders.listOrders(tenantId, scope, { customerId, today, limit: ORDER_LIMIT });
    const wanted = ids ? new Set(ids.map((id) => id.toLowerCase())) : null;
    const summaries = page.items.filter((item) => item.customerId === customerId && (!wanted || wanted.has(item.id)));
    const details = (await Promise.all(summaries.map((item) => this.deps.orders.getOrder(tenantId, scope, item.id, today)))).filter(
      (order): order is SalesOrderDetail => Boolean(order) && order?.customerId === customerId,
    );
    const contracts = await Promise.all(details.map((order) => this.contractOf(tenantId, scope, order)));
    const notices = await this.deps.portal.notices(tenantId, details.map((order) => order.id));
    return { today, details, contracts, notices };
  }

  private async loadOrder(tenantId: string, scope: CrmDataScope, customerId: string, orderId: string) {
    const today = this.today();
    const order = await this.deps.orders.getOrder(tenantId, scope, requireId(orderId, 'Không tìm thấy đơn hàng.'), today);
    if (!order || order.customerId !== customerId) throw new CrmNotFoundError('Không tìm thấy đơn hàng.');
    const contract = await this.contractOf(tenantId, scope, order);
    const notice = (await this.deps.portal.notices(tenantId, [order.id])).get(order.id) ?? null;
    return { today, order, contract, notice };
  }

  private async customerDocuments(tenantId: string, order: SalesOrderDetail, contract: ContractDetail | null): Promise<CrmDocument[]> {
    const lists = await Promise.all([
      this.deps.documents.listDocuments(tenantId, { entityType: 'sales_order', entityId: order.id, audience: 'customer' }),
      contract ? this.deps.documents.listDocuments(tenantId, { entityType: 'contract', entityId: contract.id, audience: 'customer' }) : Promise.resolve([]),
    ]);
    // Lọc lại theo đối tượng xem dù đã truyền bộ lọc: chứng từ nội bộ không bao giờ ra khỏi đây.
    return lists.flat().filter((document) => document.audience === 'customer');
  }

  /* ------------------------------------------------- Nội bộ: thay mặt khách ------------------------------------------------- */

  async customer(tenantId: string, customerId: string, scope: CrmDataScope = ALL): Promise<CrmPortalCustomer> {
    const customer = await this.deps.customers.getCustomer(tenantId, scope, requireId(customerId, 'Không tìm thấy khách hàng.'));
    if (!customer) throw new CrmNotFoundError('Không tìm thấy khách hàng.');
    return {
      id: customer.id,
      code: customer.code,
      name: customer.name,
      contacts: customer.contacts.map((contact) => ({ id: contact.id, fullName: contact.fullName, title: contact.title, phone: contact.phone })),
    };
  }

  async matchPhone(tenantId: string, phone: unknown): Promise<CrmPortalPhoneMatch[]> {
    const digits = typeof phone === 'string' ? phone.replace(/\D/g, '') : '';
    return this.deps.portal.matchPhone(tenantId, digits);
  }

  async orders(tenantId: string, customerId: string, options: { readonly ids?: readonly string[]; readonly scope?: CrmDataScope } = {}): Promise<CrmPortalOrderSummary[]> {
    const id = requireId(customerId, 'Không tìm thấy khách hàng.');
    const scope = options.scope ?? ALL;
    const names = await this.names(tenantId);
    const { today, details, contracts, notices } = await this.loadOrders(tenantId, scope, id, options.ids);
    return details.map((order, index) => toPortalOrderSummary({ order, contract: contracts[index], notice: notices.get(order.id) ?? null, ownerName: names.get(order.ownerUserId) ?? null, today }));
  }

  async order(tenantId: string, customerId: string, orderId: string, scope: CrmDataScope = ALL): Promise<CrmPortalOrderDetail> {
    const id = requireId(customerId, 'Không tìm thấy khách hàng.');
    const { today, order, contract, notice } = await this.loadOrder(tenantId, scope, id, orderId);
    const names = await this.names(tenantId);
    const documents = await this.customerDocuments(tenantId, order, contract);
    return toPortalOrderDetail({ order, contract, notice, ownerName: names.get(order.ownerUserId) ?? null, today, documents });
  }

  /** URL tải một chứng từ hướng ra khách: chứng từ phải `audience = customer` VÀ gắn với đối tượng của đúng khách này. */
  async documentDownload(tenantId: string, customerId: string, documentId: string): Promise<{ url: string; fileName: string }> {
    const id = requireId(customerId, 'Không tìm thấy khách hàng.');
    const document = await this.deps.documents.findDocument(tenantId, requireId(documentId, 'Không tìm thấy chứng từ.'));
    if (!document || document.audience !== 'customer') throw new CrmNotFoundError('Không tìm thấy chứng từ.');
    const owner = await this.deps.portal.documentEntityCustomer(tenantId, document.entityType, document.entityId);
    if (owner !== id) throw new CrmNotFoundError('Không tìm thấy chứng từ.');
    const stored = await this.deps.documents.findDownloadVersion(tenantId, document.id);
    if (!stored) throw new CrmNotFoundError('Chứng từ chưa có tệp.');
    const url = await this.deps.storage.createDownloadUrl(stored.objectKey, DOCUMENT_URL_TTL_SECONDS, { attachment: true, fileName: stored.version.fileName });
    return { url, fileName: stored.version.fileName };
  }

  /** Gợi ý gõ `#`: đơn, hợp đồng, đợt thanh toán, phiếu bảo hành, đối chiếu công nợ (tháng trước, tháng này) của khách; lọc theo `q`. */
  async refs(tenantId: string, customerId: string, query: { readonly q?: unknown; readonly sources?: readonly CrmPortalRefSource[]; readonly scope?: CrmDataScope; readonly receivable?: boolean } = {}): Promise<CrmPortalRef[]> {
    const id = requireId(customerId, 'Không tìm thấy khách hàng.');
    const scope = query.scope ?? ALL;
    const q = typeof query.q === 'string' ? query.q.trim().replace(/^#/, '').toLocaleLowerCase('vi').slice(0, 60) : '';
    const sources = new Set<CrmPortalRefSource>(query.sources?.length ? query.sources : CRM_PORTAL_REF_SOURCES);
    const out: CrmPortalRef[] = [];
    const orders = sources.has('crm.order') || sources.has('crm.contract') || sources.has('crm.payment_term') ? await this.orders(tenantId, id, { scope }) : [];
    if (sources.has('crm.order')) {
      for (const order of orders) if (matches(q, order.code, order.title)) out.push({ source: 'crm.order', recordId: order.id, code: order.code, title: order.title, statusLabel: order.stageLabel });
    }
    if (sources.has('crm.contract') || sources.has('crm.payment_term')) {
      const contractIds = [...new Set(orders.map((order) => order.contract?.id).filter((value): value is string => Boolean(value)))];
      const contracts = (await Promise.all(contractIds.map((contractId) => this.deps.contracts.getContract(tenantId, scope, contractId)))).filter(
        (contract): contract is ContractDetail => Boolean(contract) && contract?.customerId === id,
      );
      for (const contract of contracts) {
        if (sources.has('crm.contract') && matches(q, contract.code, contract.title)) {
          out.push({ source: 'crm.contract', recordId: contract.id, code: contract.code, title: contract.title, statusLabel: portalContract(contract, null, []).statusLabel });
        }
        if (sources.has('crm.payment_term')) {
          for (const term of contract.paymentTerms.filter((t) => t.status !== 'CANCELLED')) {
            const code = `${contract.code} · Đợt ${term.seq}`;
            if (matches(q, code, term.name, contract.code)) out.push({ source: 'crm.payment_term', recordId: term.id, code, title: term.name, statusLabel: portalPaymentTerm(term, contract).statusLabel });
          }
        }
      }
    }
    if (sources.has('crm.warranty')) {
      const cases = await this.deps.warranty.listCases(tenantId, scope, { customerId: id, limit: REF_LIMIT });
      for (const item of cases.items.filter((c) => c.customerId === id)) {
        const view = portalWarranty(item);
        if (matches(q, view.code, view.orderCode, view.causeLabel)) out.push({ source: 'crm.warranty', recordId: view.id, code: view.code, title: view.causeLabel, statusLabel: view.statusLabel });
      }
    }
    if (sources.has('crm.receivable_statement') && query.receivable !== false) {
      const today = this.today();
      for (const month of [previousMonth(today), today.slice(0, 7)]) {
        const label = `Công nợ T${Number(month.slice(5, 7))}`;
        if (matches(q, label, 'công nợ', 'cong no', month)) out.push({ source: 'crm.receivable_statement', recordId: receivableStatementRecordId(id, month), code: label, title: `Đối chiếu công nợ tháng ${month.slice(5, 7)}/${month.slice(0, 4)}`, statusLabel: null });
      }
    }
    return out.slice(0, REF_LIMIT * 2);
  }

  /** Dữ liệu một thẻ (Connect dựng thẻ từ đây). Bản ghi phải thuộc đúng khách `customerId`. */
  async card(tenantId: string, customerId: string, source: string, recordId: string, options: { readonly scope?: CrmDataScope; readonly receivable?: boolean } = {}): Promise<CrmPortalCardData> {
    const id = requireId(customerId, 'Không tìm thấy khách hàng.');
    const scope = options.scope ?? ALL;
    switch (source) {
      case 'crm.order': {
        const { today, order, contract, notice } = await this.loadOrder(tenantId, scope, id, recordId);
        const names = await this.names(tenantId);
        return { source, order: toPortalOrderSummary({ order, contract, notice, ownerName: names.get(order.ownerUserId) ?? null, today }), itemCount: order.lines.length };
      }
      case 'crm.contract': {
        const contract = await this.deps.contracts.getContract(tenantId, scope, requireId(recordId, 'Không tìm thấy hợp đồng.'));
        if (!contract || contract.customerId !== id) throw new CrmNotFoundError('Không tìm thấy hợp đồng.');
        const documents = await this.deps.documents.listDocuments(tenantId, { entityType: 'contract', entityId: contract.id, audience: 'customer' });
        return { source, contract: portalContract(contract, null, documents.filter((document) => document.audience === 'customer')) };
      }
      case 'crm.payment_term': {
        const termId = requireId(recordId, 'Không tìm thấy đợt thanh toán.');
        const orders = await this.orders(tenantId, id, { scope });
        for (const contractId of new Set(orders.map((order) => order.contract?.id).filter((value): value is string => Boolean(value)))) {
          const contract = await this.deps.contracts.getContract(tenantId, scope, contractId);
          const term = contract && contract.customerId === id ? contract.paymentTerms.find((t) => t.id === termId) : undefined;
          if (contract && term) return { source, term: portalPaymentTerm(term, contract), orderCode: orders.find((order) => order.contract?.id === contract.id)?.code ?? null };
        }
        throw new CrmNotFoundError('Không tìm thấy đợt thanh toán.');
      }
      case 'crm.warranty': {
        const caseId = requireId(recordId, 'Không tìm thấy phiếu bảo hành.');
        const detail = await this.deps.warranty.getCase(tenantId, scope, caseId);
        if (!detail || detail.customerId !== id) throw new CrmNotFoundError('Không tìm thấy phiếu bảo hành.');
        return { source, warranty: portalWarranty(detail) };
      }
      case 'crm.receivable_statement': {
        if (options.receivable === false) throw new CrmForbiddenError('Bạn chưa được xem công nợ.');
        const parsed = parseReceivableStatementRecordId(recordId);
        if (!parsed || parsed.customerId !== id) throw new CrmNotFoundError('Không tìm thấy đối chiếu công nợ.');
        const today = this.today();
        const ledger = await this.deps.receivables.ledger(tenantId, scope, id, today);
        if (!ledger) throw new CrmNotFoundError('Không tìm thấy đối chiếu công nợ.');
        return { source, statement: receivableStatement(ledger, parsed.month, today) };
      }
      case 'crm.promotion':
        return { source, promotion: await this.promotion(tenantId, recordId) };
      default:
        throw new CrmValidationError('CARD_SOURCE_INVALID', 'Loại thẻ không hợp lệ.');
    }
  }

  async groupCustomerIds(tenantId: string, groupIds: readonly string[], limit = 5000): Promise<string[]> {
    return this.deps.portal.groupCustomerIds(tenantId, groupIds.filter((id) => UUID.test(id)), Math.min(Math.max(limit, 1), 5000));
  }

  async promotion(tenantId: string, promotionId: string): Promise<CrmPortalPromotion> {
    const row = await this.deps.promotions.getCatalog(tenantId, requireId(promotionId, 'Không tìm thấy khuyến mãi.'));
    if (!row) throw new CrmNotFoundError('Không tìm thấy khuyến mãi.');
    return portalPromotion(row, this.today());
  }

  /** Chương trình khuyến mãi đang hiệu lực (ô chọn khi soạn thông báo). */
  async activePromotions(tenantId: string): Promise<CrmPortalPromotion[]> {
    const today = this.today();
    return (await this.deps.promotions.listCatalog(tenantId, { kind: 'PROGRAM', includeInactive: false })).filter((row) => isPromotionEffective(row, today)).map((row) => portalPromotion(row, today));
  }

  /* ------------------------------------------------- Nhân viên ------------------------------------------------- */

  private async staffScope(actor: CrmActor): Promise<CrmDataScope> {
    return this.deps.scopes.resolve(actor);
  }

  private canSeeReceivable(actor: CrmActor): boolean {
    return actor.isTenantAdmin || actor.canManage || actor.canReadReceivable === true;
  }

  /** "Hồ sơ ERP" (màn 7): khách trong phạm vi của người xem, công nợ nếu có quyền, số đơn mở, số phiếu bảo hành đang mở. */
  async staffProfile(actor: CrmActor, customerId: string): Promise<CrmConnectProfile> {
    const scope = await this.staffScope(actor);
    const id = requireId(customerId, 'Không tìm thấy khách hàng.');
    // Khách ngoài phạm vi: 404 như mọi màn của Bán hàng.
    const customer = await this.deps.customers.getCustomer(actor.tenantId, scope, id);
    if (!customer) throw new CrmNotFoundError('Không tìm thấy khách hàng.');
    const today = this.today();
    const [names, orders, cases, ledger] = await Promise.all([
      this.names(actor.tenantId),
      this.deps.orders.listOrders(actor.tenantId, scope, { customerId: id, today, limit: 200 }),
      this.deps.warranty.listCases(actor.tenantId, scope, { customerId: id, limit: 200 }),
      this.canSeeReceivable(actor) ? this.deps.receivables.ledger(actor.tenantId, ALL, id, today) : Promise.resolve(undefined),
    ]);
    return {
      customer: { id: customer.id, code: customer.code, name: customer.name, ownerUserId: customer.ownerUserId, ownerName: names.get(customer.ownerUserId) ?? null },
      receivable: ledger ? { balance: ledger.balance, overdue: ledger.overdueAmount } : null,
      openOrders: orders.items.filter((order) => order.customerId === id && order.status !== 'DONE' && order.status !== 'CANCELLED').length,
      openWarranty: cases.items.filter((item) => item.customerId === id && !['RESOLVED', 'REJECTED', 'CLOSED'].includes(item.status)).length,
      contacts: customer.contacts.map((contact) => ({ id: contact.id, fullName: contact.fullName, title: contact.title, phone: contact.phone })),
    };
  }

  /** Bảng điều khiển đa đơn của một khách (màn 28), theo phạm vi của người xem. */
  async staffDashboard(actor: CrmActor, customerId: string): Promise<CrmConnectDashboard> {
    const scope = await this.staffScope(actor);
    const id = requireId(customerId, 'Không tìm thấy khách hàng.');
    const customer = await this.deps.customers.getCustomer(actor.tenantId, scope, id);
    if (!customer) throw new CrmNotFoundError('Không tìm thấy khách hàng.');
    const names = await this.names(actor.tenantId);
    const { today, details, contracts, notices } = await this.loadOrders(actor.tenantId, scope, id);
    const orders: CrmConnectDashboardOrder[] = details.map((order, index) => ({
      ...toPortalOrderSummary({ order, contract: contracts[index], notice: notices.get(order.id) ?? null, ownerName: names.get(order.ownerUserId) ?? null, today }),
      ownerUserId: order.ownerUserId,
      projectId: notices.get(order.id)?.projectId ?? null,
    }));
    const ledger = this.canSeeReceivable(actor) ? await this.deps.receivables.ledger(actor.tenantId, ALL, id, today) : undefined;
    const alerts: CrmConnectDashboardAlert[] = [];
    const todos: CrmConnectDashboardItem[] = [];
    details.forEach((order, index) => {
      const summary = orders[index];
      const contract = contracts[index];
      if (summary.closed) return;
      const notice = notices.get(order.id);
      if (summary.late) {
        alerts.push({ orderId: order.id, code: order.code, tone: 'danger', text: `${order.code} trễ ${summary.lateDays} ngày${notice?.reason ? ` – ${notice.reason}` : ''}${notice?.reason || notice?.revisedDate ? ' (đã báo khách)' : ''}` });
        if (!notice?.reason && !notice?.revisedDate) todos.push({ orderId: order.id, at: null, text: `Báo khách lý do trễ và ngày giao mới ${order.code}` });
      }
      for (const term of contract?.paymentTerms ?? []) {
        if (term.condition === 'SIGN' && (term.status === 'DUE' || term.status === 'INVOICED')) {
          alerts.push({ orderId: order.id, code: order.code, tone: 'warning', text: `${order.code} chưa nhận cọc ${summaryAmount(term.amount)}${term.dueDate ? `, hạn ${ddmm(term.dueDate)}` : ''}` });
        } else if (term.status === 'DUE' || term.status === 'INVOICED') {
          todos.push({ orderId: order.id, at: null, text: `Nhắc khách thanh toán ${term.name} (${order.code})` });
        }
      }
      if (contract?.status === 'DRAFT') todos.push({ orderId: order.id, at: null, text: `Nhắc khách ký ${contract.code} (${order.code})` });
      for (const delivery of order.deliveries) {
        if ((delivery.status === 'PLANNED' || delivery.status === 'REQUESTED') && delivery.plannedDate >= today && delivery.plannedDate <= addDays(today, 2)) {
          todos.push({ orderId: order.id, at: null, text: `Xác nhận lịch xe giao ${order.code} (${ddmm(delivery.plannedDate)})` });
        }
      }
    });
    const activity: CrmConnectDashboardItem[] = details
      .flatMap((order) => order.history.map((entry) => ({ orderId: order.id, at: entry.at, text: `${historyText(entry.action, entry.toStatus)} ${order.code}${entry.actorId && names.get(entry.actorId) ? ` · ${names.get(entry.actorId)}` : entry.actorName ? ` · ${entry.actorName}` : ''}` })))
      .sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''))
      .slice(0, 12);
    const owners = [...new Set(orders.map((order) => order.ownerUserId))];
    return {
      customer: { id: customer.id, code: customer.code, name: customer.name },
      orderCount: orders.length,
      totalValue: orders.filter((order) => order.stage !== 'cancelled').reduce((sum, order) => sum + order.totalAmount, 0),
      receivableBalance: ledger ? ledger.balance : null,
      orders,
      alerts,
      todos,
      activity,
      people: owners.map((userId) => ({ userId, name: names.get(userId) ?? 'Nhân viên' })),
    };
  }

  /** Đơn/hợp đồng/đợt thanh toán/bảo hành/công nợ của khách trong phạm vi của nhân viên (gõ `#` phía nhân viên). */
  async staffRefs(actor: CrmActor, customerId: string, q: unknown): Promise<CrmPortalRef[]> {
    const scope = await this.staffScope(actor);
    await this.requireCustomerInScope(actor, scope, customerId);
    return this.refs(actor.tenantId, customerId, { q, scope, receivable: this.canSeeReceivable(actor) });
  }

  async staffCard(actor: CrmActor, customerId: string, source: string, recordId: string): Promise<CrmPortalCardData> {
    const scope = await this.staffScope(actor);
    await this.requireCustomerInScope(actor, scope, customerId);
    // Công nợ chỉ người có quyền xem công nợ; đọc sổ ở phạm vi khách (đã kiểm khách trong phạm vi).
    if (source === 'crm.receivable_statement') return this.card(actor.tenantId, customerId, source, recordId, { scope: ALL, receivable: this.canSeeReceivable(actor) });
    return this.card(actor.tenantId, customerId, source, recordId, { scope });
  }

  async staffOrder(actor: CrmActor, customerId: string, orderId: string): Promise<CrmPortalOrderDetail> {
    const scope = await this.staffScope(actor);
    return this.order(actor.tenantId, customerId, orderId, scope);
  }

  async staffCustomers(actor: CrmActor, q: unknown): Promise<{ id: string; code: string; name: string; taxCode: string | null; primaryContactName: string | null }[]> {
    const scope = await this.staffScope(actor);
    const text = typeof q === 'string' ? q.trim().slice(0, 80) : '';
    const page = await this.deps.customers.listCustomers(actor.tenantId, scope, { ...(text ? { q: text } : {}), limit: 20 });
    return page.items.map((item) => ({ id: item.id, code: item.code, name: item.name, taxCode: item.taxCode, primaryContactName: item.primaryContactName }));
  }

  async staffCustomer(actor: CrmActor, customerId: string): Promise<CrmPortalCustomer> {
    return this.customer(actor.tenantId, customerId, await this.staffScope(actor));
  }

  async staffGroups(actor: CrmActor): Promise<{ id: string; name: string; customerCount: number }[]> {
    return (await this.deps.groups.listGroups(actor.tenantId)).map((group) => ({ id: group.id, name: group.name, customerCount: group.customerCount }));
  }

  async staffPromotions(actor: CrmActor): Promise<CrmPortalPromotion[]> {
    return this.activePromotions(actor.tenantId);
  }

  /** Báo khách trễ hạn (lý do, ngày giao mới) và gắn dự án Workspace: người ghi đơn bán, đơn trong phạm vi GHI. */
  async saveNotice(actor: CrmActor, orderId: string, body: SaveCrmOrderNoticeRequest | undefined): Promise<void> {
    if (!(actor.isTenantAdmin || actor.canManage || actor.canWriteOrder)) throw new CrmForbiddenError('Bạn chưa được ghi đơn bán.');
    const scope = await this.staffScope(actor);
    const id = requireId(orderId, 'Không tìm thấy đơn hàng.');
    const order = await this.deps.orders.getOrder(actor.tenantId, scope, id, this.today());
    if (!order || !(crmSeesEverything(actor) || scopeIncludes(scope, order.ownerUserId))) throw new CrmNotFoundError('Không tìm thấy đơn hàng.');
    const reason = typeof body?.reason === 'string' ? body.reason.replace(/\s+/g, ' ').trim() : '';
    if (reason.length > CRM_ORDER_NOTICE_REASON_MAX) throw new CrmValidationError('NOTICE_REASON_TOO_LONG', `Lý do tối đa ${CRM_ORDER_NOTICE_REASON_MAX} ký tự.`);
    const revisedDate = typeof body?.revisedDate === 'string' && body.revisedDate ? body.revisedDate.slice(0, 10) : null;
    if (revisedDate && (!/^\d{4}-\d{2}-\d{2}$/.test(revisedDate) || Number.isNaN(Date.parse(revisedDate)))) throw new CrmValidationError('NOTICE_DATE_INVALID', 'Ngày giao mới không hợp lệ.');
    const projectId = typeof body?.projectId === 'string' && body.projectId ? body.projectId : null;
    if (projectId && !UUID.test(projectId)) throw new CrmValidationError('NOTICE_PROJECT_INVALID', 'Dự án không hợp lệ.');
    const notice: OrderNoticeRow = { orderId: order.id, reason: reason || null, revisedDate, projectId: projectId?.toLowerCase() ?? null };
    await this.deps.portal.saveNotice(actor.tenantId, notice, actor.userId);
  }

  private async requireCustomerInScope(actor: CrmActor, scope: CrmDataScope, customerId: string): Promise<void> {
    const customer = await this.deps.customers.getCustomer(actor.tenantId, scope, requireId(customerId, 'Không tìm thấy khách hàng.'));
    if (!customer) throw new CrmNotFoundError('Không tìm thấy khách hàng.');
  }

  /** Nhãn "KH0123 – Cty Minh Phát". */
  static label(customer: Pick<CrmPortalCustomer, 'code' | 'name'>): string {
    return crmCustomerLabel(customer);
  }

  static stageShortLabel(stage: CrmPortalOrderSummary['stage']): string {
    return CRM_PORTAL_STAGE_SHORT_LABELS[stage];
  }
}

function ddmm(value: string): string {
  return `${value.slice(8, 10)}/${value.slice(5, 7)}`;
}

function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function summaryAmount(amount: number): string {
  if (Math.abs(amount) >= 1_000_000) return `${String(Math.round((amount / 1_000_000) * 10) / 10).replace('.', ',')}tr`;
  return `${Math.round(amount).toLocaleString('vi-VN').replace(/,/g, '.')}đ`;
}

const HISTORY_ACTIONS: Readonly<Record<string, string>> = {
  create: 'Lập đơn',
  confirm: 'Xác nhận đơn',
  'credit-check': 'Trình duyệt hạn mức',
  reserve: 'Giữ hàng',
  'plan-issue-all': 'Yêu cầu xuất kho',
  'deliver-service': 'Hoàn thành dịch vụ',
  close: 'Hoàn tất',
  cancel: 'Huỷ',
  expire: 'Hết hạn giữ hàng',
};

function historyText(action: string, toStatus: string | null): string {
  return HISTORY_ACTIONS[action] ?? (toStatus ? `Chuyển trạng thái ${toStatus}` : 'Cập nhật');
}
