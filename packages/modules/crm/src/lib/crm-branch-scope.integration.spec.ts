import { randomUUID } from 'node:crypto';
import { CRM_NO_CAPABILITIES } from '@enterprise-platform/contracts-crm';
import { ActivityService, CustomerTimelineService } from './application/activity.service.js';
import { ContractService } from './application/contract.service.js';
import type { CrmActor } from './application/crm-actor.js';
import { CustomerService } from './application/customer.service.js';
import { CrmDataScopeService, type CrmBranchScopeReader } from './application/data-scope.js';
import { AllowAllCreditLimitCheck, UnknownOrderBalanceReader, type InventoryClient } from './application/fulfillment.port.js';
import { OpportunityService } from './application/opportunity.service.js';
import { CachedPipelineConfig } from './application/pipeline-config.cache.js';
import { PromotionService } from './application/promotion.service.js';
import type { CatalogMaterial, CatalogReader } from './application/pricing-store.port.js';
import { vietnamToday } from './application/pricing.service.js';
import { QuoteRelationService } from './application/quote-relation.service.js';
import { QuoteService } from './application/quote.service.js';
import { SalesOrderService } from './application/sales-order.service.js';
import { createCrmTestDatabase, crmIntegrationEnabled, type CrmTestDatabaseHandle } from './crm-test-support.js';
import { seedPriceList } from './crm-test-price-lists.js';
import { PostgresIntegrationRequests } from './infrastructure/integration-requests.js';
import { PostgresActivityStore, PostgresTimelineStore } from './infrastructure/postgres-activity.store.js';
import { PostgresContractStore, PostgresSalesSettingsStore } from './infrastructure/postgres-contract.store.js';
import { PostgresCustomerStore } from './infrastructure/postgres-customer.store.js';
import { PostgresOpportunityStore } from './infrastructure/postgres-opportunity.store.js';
import { PostgresPipelineConfigReader } from './infrastructure/postgres-pipeline-config.store.js';
import { PostgresPricingStore } from './infrastructure/postgres-pricing.store.js';
import { PostgresPromotionStore } from './infrastructure/postgres-promotion.store.js';
import { PostgresQuoteRelationStore } from './infrastructure/postgres-quote-relation.store.js';
import { PostgresQuoteSettingsStore } from './infrastructure/postgres-quote-settings.store.js';
import { PostgresQuoteStore } from './infrastructure/postgres-quote.store.js';
import { PostgresSalesOrderStore } from './infrastructure/postgres-sales-order.store.js';

const integration = crmIntegrationEnabled() ? describe : describe.skip;

const CAP = randomUUID();
/** Người xem theo nhánh: có đủ quyền ghi CRM nhưng không có cấp dưới; nhánh được cấp gồm TRONG. */
const XEM = randomUUID();
/** Người phụ trách thuộc nhánh của XEM (không phải cấp dưới theo "Báo cáo cho"). */
const TRONG = randomUUID();
/** Người ngoài nhánh. */
const NGOAI = randomUUID();
/** Người không có phạm vi nhánh nào. */
const KHONG = randomUUID();

class FakeCatalog implements CatalogReader {
  readonly known: CatalogMaterial[] = [
    { id: CAP, code: 'QA-KHO-CAP', name: 'Cáp đồng', unit: 'Cái', category: 'Thiết bị', kind: 'STOCK', avgCost: 800_000, totalAvailable: 100 },
  ];
  async materials(_tenantId: string, ids: readonly string[]) {
    return new Map(this.known.filter((material) => ids.includes(material.id)).map((material) => [material.id, material]));
  }
  async search() {
    return this.known;
  }
}

const inventory = {
  reserve: async () => ({ reservationId: randomUUID(), reservationCode: 'GH1', status: 'RESERVED', expiresAt: '2099-01-01' }),
  release: async () => undefined,
  createIssueRequest: async () => ({ documentId: randomUUID(), documentCode: 'PX1', status: 'DRAFT' }),
  cancelIssueRequest: async () => ({ documentId: randomUUID(), documentCode: 'PX1', status: 'CANCELLED' }),
  createIssueReturn: async () => ({ documentId: randomUUID(), documentCode: 'PN1', status: 'DRAFT' }),
  issueRequestStatuses: async () => [],
} as unknown as InventoryClient;

/** Phạm vi xem theo nhánh do Platform trả: chỉ XEM có, ở mọi khu vực CRM, nhánh gồm TRONG. */
const branches: CrmBranchScopeReader = {
  branchUserIds: async (_tenantId: string, userId: string) => (userId === XEM ? [TRONG] : null),
};

integration('Phạm vi xem CRM theo nhánh: đọc mở rộng, ghi giữ nguyên (PostgreSQL)', () => {
  let handle: CrmTestDatabaseHandle;
  const tenantId = randomUUID();
  const today = vietnamToday(new Date());
  const actor = (userId: string, extra: Partial<CrmActor> = {}): CrmActor => ({
    ...CRM_NO_CAPABILITIES,
    tenantId,
    userId,
    displayName: 'Người dùng',
    canWriteOpportunity: true,
    canWriteQuote: true,
    canDeleteQuote: true,
    canApproveQuote: true,
    canWriteOrder: true,
    canCloseOrder: true,
    canWriteContract: true,
    ...extra,
  });
  const xem = actor(XEM);
  const trong = actor(TRONG);
  const ngoai = actor(NGOAI);
  const khong = actor(KHONG);
  const admin = actor(randomUUID(), { isTenantAdmin: true, canManage: true, canReadAll: true });

  let customers: CustomerService;
  let opportunities: OpportunityService;
  let activities: ActivityService;
  let timeline: CustomerTimelineService;
  let quotes: QuoteService;
  let relations: QuoteRelationService;
  let promotions: PromotionService;
  let contracts: ContractService;
  let orders: SalesOrderService;

  /** Bản ghi của TRONG (trong nhánh của XEM) và của NGOAI (ngoài nhánh). */
  const rec = {} as {
    customer: Awaited<ReturnType<CustomerService['create']>>;
    contactId: string;
    opportunity: Awaited<ReturnType<OpportunityService['create']>>;
    quote: Awaited<ReturnType<QuoteService['create']>>;
    contract: Awaited<ReturnType<ContractService['create']>>;
    order: Awaited<ReturnType<SalesOrderService['create']>>;
    activityId: string;
    foreignCustomerId: string;
    foreignOpportunityId: string;
    ownCustomerId: string;
  };

  beforeAll(async () => {
    handle = await createCrmTestDatabase();
    const scopes = new CrmDataScopeService({ snapshot: async () => ({ positions: [], assignments: [] }) }, branches);
    const customerStore = new PostgresCustomerStore(handle.database);
    const opportunityStore = new PostgresOpportunityStore(handle.database);
    const quoteStore = new PostgresQuoteStore(handle.database);
    const contractStore = new PostgresContractStore(handle.database);
    const catalog = new FakeCatalog();
    const pricing = new PostgresPricingStore(handle.database);
    const dispatcher = new PostgresIntegrationRequests(handle.database, inventory);
    customers = new CustomerService(customerStore, scopes);
    opportunities = new OpportunityService(opportunityStore, customerStore, scopes, new CachedPipelineConfig(new PostgresPipelineConfigReader(handle.database)));
    activities = new ActivityService(new PostgresActivityStore(handle.database), customerStore, opportunityStore, scopes);
    timeline = new CustomerTimelineService(new PostgresTimelineStore(handle.database), customerStore, scopes);
    quotes = new QuoteService(
      quoteStore,
      new PostgresQuoteSettingsStore(handle.database),
      pricing,
      catalog,
      customerStore,
      opportunityStore,
      scopes,
      { start: async () => undefined },
      { snapshot: async () => ({ positions: [], assignments: [] }) },
    );
    relations = new QuoteRelationService(new PostgresQuoteRelationStore(handle.database), scopes);
    promotions = new PromotionService(new PostgresPromotionStore(handle.database), opportunityStore, quoteStore, scopes);
    contracts = new ContractService(contractStore, customerStore, catalog, scopes, dispatcher);
    orders = new SalesOrderService(
      new PostgresSalesOrderStore(handle.database, new UnknownOrderBalanceReader()),
      contractStore,
      customerStore,
      pricing,
      catalog,
      scopes,
      inventory,
      new PostgresSalesSettingsStore(handle.database),
      new AllowAllCreditLimitCheck(),
      dispatcher,
    );

    const priceListId = await seedPriceList(handle.pool, {
      code: 'BG-CHUAN',
      name: 'Bảng giá chuẩn',
      items: [{ materialId: CAP, materialCode: 'QA-KHO-CAP', materialName: 'Cáp đồng', unit: 'Cái', price: 1_000_000, vatRate: 10 }],
    });

    // Bản ghi của TRONG: khách (kèm liên hệ), cơ hội, báo giá có dòng, hợp đồng, đơn bán, hoạt động.
    const customer = await customers.create(trong, { name: 'Khách của nhánh' });
    const withContact = await customers.addContact(trong, customer.id, { fullName: 'Chị Lan', isPrimary: false } as never);
    rec.customer = withContact;
    rec.contactId = withContact.contacts[0].id;
    rec.opportunity = await opportunities.create(trong, { customerId: customer.id, name: 'Cơ hội của nhánh' });
    const quote = await quotes.create(trong, { customerId: customer.id, opportunityId: rec.opportunity.id, priceListId });
    rec.quote = await quotes.addLine(trong, quote.id, 1, { revision: quote.version.revision, materialId: CAP, quantity: 2 });
    rec.contract = await contracts.create(trong, {
      type: 'SALE',
      customerId: customer.id,
      title: 'Hợp đồng của nhánh',
      validFrom: today,
      value: 10_000_000,
      lines: [{ materialId: CAP, quantity: 2, unitPrice: 1_000_000 }],
    });
    rec.order = await orders.create(trong, { customerId: customer.id, priceListId, warehouseCode: 'KHO-1', lines: [{ materialId: CAP, quantity: 1 }] });
    rec.activityId = (await activities.create(trong, { type: 'CALL', subject: 'Gọi khách', customerId: customer.id })).id;

    // Bản ghi ngoài nhánh, và một khách của chính XEM.
    const foreign = await customers.create(ngoai, { name: 'Khách ngoài nhánh' });
    rec.foreignCustomerId = foreign.id;
    rec.foreignOpportunityId = (await opportunities.create(ngoai, { customerId: foreign.id, name: 'Cơ hội ngoài nhánh' })).id;
    rec.ownCustomerId = (await customers.create(xem, { name: 'Khách của tôi' })).id;
  }, 180_000);

  afterAll(async () => {
    await handle?.drop();
  }, 60_000);

  const forbidden = { statusCode: 403, code: 'FORBIDDEN' };
  const notFound = { statusCode: 404 };

  describe('người có phạm vi nhánh: đọc được, gắn readOnly', () => {
    it('khách hàng: chi tiết (kèm liên hệ), danh sách màn duyệt, dòng thời gian, hoạt động của khách', async () => {
      const detail = await customers.view(xem, rec.customer.id);
      expect(detail).toMatchObject({ id: rec.customer.id, readOnly: true });
      expect(detail.contacts).toHaveLength(1);
      expect((await customers.view(xem, rec.ownCustomerId)).readOnly).toBeUndefined();

      const browse = (await customers.list(xem, { includeBranch: 'true' })).items.map((item) => item.id);
      expect(browse).toEqual(expect.arrayContaining([rec.customer.id, rec.ownCustomerId]));
      expect(browse).not.toContain(rec.foreignCustomerId);
      // Ô chọn (không gửi includeBranch) chỉ có khách mình ghi được.
      expect((await customers.list(xem, {})).items.map((item) => item.id)).toEqual([rec.ownCustomerId]);

      expect((await timeline.list(xem, rec.customer.id, {})).items.length).toBeGreaterThan(0);
      expect((await activities.list(xem, { customerId: rec.customer.id })).items.map((item) => item.id)).toContain(rec.activityId);
      await expect(activities.get(xem, rec.activityId)).resolves.toMatchObject({ id: rec.activityId });
    });

    it('cơ hội: chi tiết, kế hoạch giai đoạn, danh sách và kanban đánh dấu chỉ xem', async () => {
      await expect(opportunities.view(xem, rec.opportunity.id)).resolves.toMatchObject({ id: rec.opportunity.id, readOnly: true });
      await expect(opportunities.stagePlan(xem, rec.opportunity.id)).resolves.toMatchObject({ opportunityId: rec.opportunity.id });
      const page = await opportunities.list(xem, { includeBranch: true });
      expect(page.items.map((item) => [item.id, item.readOnly])).toEqual([[rec.opportunity.id, true]]);
      expect((await opportunities.list(xem, {})).items).toHaveLength(0);
      const board = await opportunities.board(xem, { includeBranch: 'true' });
      expect(board.columns.flatMap((column) => column.items).map((item) => [item.id, item.readOnly])).toEqual([[rec.opportunity.id, true]]);
      expect((await activities.list(xem, { opportunityId: rec.opportunity.id })).items).toEqual([]);
      await expect(promotions.listForOpportunity(xem, rec.opportunity.id)).resolves.toEqual([]);
    });

    it('báo giá: chi tiết, so sánh phiên bản, người theo dõi, đối tượng liên quan; danh sách màn duyệt', async () => {
      await expect(quotes.view(xem, rec.quote.id)).resolves.toMatchObject({ id: rec.quote.id, readOnly: true });
      await expect(quotes.compare(xem, rec.quote.id, 1, 1)).resolves.toBeDefined();
      await expect(relations.listFollowers(xem, rec.quote.id)).resolves.toEqual([]);
      await expect(relations.listLinks(xem, rec.quote.id)).resolves.toEqual([]);
      expect((await quotes.list(xem, { includeBranch: 'true' })).items.map((item) => item.id)).toEqual([rec.quote.id]);
      expect((await quotes.list(xem, {})).items).toHaveLength(0);
    });

    it('hợp đồng, đơn bán: chi tiết và danh sách màn duyệt', async () => {
      await expect(contracts.view(xem, rec.contract.id)).resolves.toMatchObject({ id: rec.contract.id, readOnly: true });
      await expect(orders.view(xem, rec.order.id)).resolves.toMatchObject({ id: rec.order.id, readOnly: true });
      expect((await contracts.list(xem, { includeBranch: 'true' })).items.map((item) => item.id)).toEqual([rec.contract.id]);
      expect((await orders.list(xem, { includeBranch: 'true' })).items.map((item) => item.id)).toEqual([rec.order.id]);
      expect((await contracts.list(xem, {})).items).toHaveLength(0);
      expect((await orders.list(xem, {})).items).toHaveLength(0);
    });

    it('bản ghi ngoài nhánh vẫn 404', async () => {
      await expect(customers.view(xem, rec.foreignCustomerId)).rejects.toMatchObject(notFound);
      await expect(opportunities.view(xem, rec.foreignOpportunityId)).rejects.toMatchObject(notFound);
    });
  });

  describe('người có phạm vi nhánh: mọi lệnh ghi trên bản ghi của nhánh trả 403, dữ liệu không đổi', () => {
    it('khách hàng và người liên hệ', async () => {
      const id = rec.customer.id;
      const contact = rec.contactId;
      await expect(customers.update(xem, id, { code: null, name: 'Sửa trộm', version: rec.customer.version } as never)).rejects.toMatchObject(forbidden);
      await expect(customers.saveProfile(xem, id, { profileNote: 'x', version: rec.customer.version })).rejects.toMatchObject(forbidden);
      await expect(customers.addContact(xem, id, { fullName: 'Anh Nam' } as never)).rejects.toMatchObject(forbidden);
      await expect(customers.updateContact(xem, id, contact, { fullName: 'Đổi tên' } as never)).rejects.toMatchObject(forbidden);
      await expect(customers.setPrimaryContact(xem, id, contact)).rejects.toMatchObject(forbidden);
      await expect(customers.deleteContact(xem, id, contact)).rejects.toMatchObject(forbidden);
      await expect(activities.create(xem, { type: 'CALL', subject: 'Gọi', customerId: id })).rejects.toMatchObject(forbidden);
      await expect(activities.update(xem, rec.activityId, { subject: 'Sửa', version: 1 })).rejects.toMatchObject(forbidden);
      await expect(opportunities.create(xem, { customerId: id, name: 'Cơ hội mới trên khách nhánh' })).rejects.toMatchObject(forbidden);
      await expect(quotes.create(xem, { customerId: id })).rejects.toMatchObject(forbidden);
      const after = await customers.view(trong, id);
      expect(after).toMatchObject({ name: 'Khách của nhánh', version: rec.customer.version });
      expect(after.contacts).toHaveLength(1);
    });

    it('cơ hội: sửa, chuyển giai đoạn, kiểm điều kiện, giao người, bỏ qua giai đoạn, hoạt động, lập báo giá', async () => {
      const id = rec.opportunity.id;
      const plan = await opportunities.stagePlan(trong, id);
      const stageId = plan.items[plan.items.length - 2]?.stage.id ?? plan.items[0].stage.id;
      await expect(opportunities.update(xem, id, { name: 'Sửa', version: rec.opportunity.version })).rejects.toMatchObject(forbidden);
      await expect(opportunities.changeStage(xem, id, { stage: 'LOST', reason: 'thử' })).rejects.toMatchObject(forbidden);
      await expect(opportunities.stageRequirements(xem, id, 'LOST')).rejects.toMatchObject(forbidden);
      await expect(opportunities.updateStageAssignee(xem, id, stageId, { assigneeUserId: XEM })).rejects.toMatchObject(forbidden);
      await expect(opportunities.skipStage(xem, id, stageId, { reason: 'thử' })).rejects.toMatchObject(forbidden);
      await expect(activities.create(xem, { type: 'CALL', subject: 'Gọi', opportunityId: id })).rejects.toMatchObject(forbidden);
      await expect(quotes.create(xem, { opportunityId: id })).rejects.toMatchObject(forbidden);
      await expect(promotions.addToOpportunity(xem, id, { catalogId: randomUUID() })).rejects.toMatchObject(forbidden);
      await expect(promotions.removeFromOpportunity(xem, id, randomUUID())).rejects.toMatchObject(forbidden);
      expect(await opportunities.view(trong, id)).toMatchObject({ name: 'Cơ hội của nhánh', version: rec.opportunity.version });
    });

    it('báo giá: sửa phiên bản, dòng, tính lại, trình, duyệt, gửi, xoá, người theo dõi, đối tượng liên quan', async () => {
      const id = rec.quote.id;
      const revision = rec.quote.version.revision;
      const lineId = rec.quote.version.lines[0].id;
      const writes: Array<() => Promise<unknown>> = [
        () => quotes.updateVersion(xem, id, 1, { revision, note: 'x' } as never),
        () => quotes.addLine(xem, id, 1, { revision, materialId: CAP, quantity: 1 }),
        () => quotes.updateLine(xem, id, 1, lineId, { revision, materialId: CAP, quantity: 3 } as never),
        () => quotes.removeLine(xem, id, 1, lineId, revision),
        () => quotes.recalculate(xem, id, 1, { revision }),
        () => quotes.revise(xem, id, 1, { revision }),
        () => quotes.submit(xem, id, 1, { revision }),
        () => quotes.approve(xem, id, 1, { revision }),
        () => quotes.reject(xem, id, 1, { revision, reason: 'x' } as never),
        () => quotes.send(xem, id, 1, { revision }),
        () => quotes.accept(xem, id, 1, { revision }),
        () => quotes.decline(xem, id, 1, { revision, reason: 'x' } as never),
        () => quotes.remove(xem, id),
        () => relations.addFollower(xem, id, { userId: XEM }),
        () => relations.addLink(xem, id, { targetType: 'CUSTOMER', targetId: rec.ownCustomerId } as never),
      ];
      for (const write of writes) await expect(write()).rejects.toMatchObject(forbidden);
      const after = await quotes.view(trong, id);
      expect(after.version).toMatchObject({ revision, status: 'DRAFT' });
      expect(after.version.lines).toHaveLength(1);
    });

    it('hợp đồng, đơn bán: sửa, đợt thanh toán, xác nhận, huỷ, đóng, ghi chú, lập đơn từ hợp đồng', async () => {
      const contract = rec.contract;
      const order = rec.order;
      const writes: Array<() => Promise<unknown>> = [
        () => contracts.update(xem, contract.id, { revision: contract.revision, title: 'Sửa' }),
        () => contracts.savePaymentTerms(xem, contract.id, { revision: contract.revision, terms: [] } as never),
        () => contracts.confirm(xem, contract.id, { revision: contract.revision }),
        () => contracts.cancel(xem, contract.id, { revision: contract.revision }),
        () => contracts.complete(xem, contract.id, { revision: contract.revision }),
        () => contracts.liquidate(xem, contract.id, { revision: contract.revision }),
        () => orders.update(xem, order.id, { revision: order.revision, warehouseCode: 'KHO-2' }),
        () => orders.saveInfoNote(xem, order.id, { infoNote: 'x' } as never),
        () => orders.confirm(xem, order.id, { revision: order.revision }),
        () => orders.cancel(xem, order.id, { revision: order.revision, reason: 'x' } as never),
        () => orders.close(xem, order.id, { revision: order.revision }),
        () => orders.create(xem, { contractId: contract.id, lines: [{ materialId: CAP, quantity: 1 }] } as never),
      ];
      for (const write of writes) await expect(write()).rejects.toMatchObject(forbidden);
      expect(await contracts.view(trong, contract.id)).toMatchObject({ status: 'DRAFT', revision: contract.revision, title: 'Hợp đồng của nhánh' });
      expect(await orders.view(trong, order.id)).toMatchObject({ status: 'DRAFT', revision: order.revision });
    });

    it('vẫn ghi bình thường trên bản ghi của chính mình', async () => {
      const own = await customers.view(xem, rec.ownCustomerId);
      await expect(customers.update(xem, own.id, { code: null, name: 'Khách của tôi (sửa)', version: own.version } as never)).resolves.toMatchObject({ name: 'Khách của tôi (sửa)' });
    });
  });

  describe('người không có phạm vi nhánh: giữ nguyên hành vi cũ (404)', () => {
    it('không thấy, không ghi được, cờ includeBranch không mở thêm gì', async () => {
      await expect(customers.view(khong, rec.customer.id)).rejects.toMatchObject(notFound);
      await expect(customers.update(khong, rec.customer.id, { code: null, name: 'x', version: 1 } as never)).rejects.toMatchObject(notFound);
      await expect(opportunities.view(khong, rec.opportunity.id)).rejects.toMatchObject(notFound);
      await expect(opportunities.update(khong, rec.opportunity.id, { name: 'x', version: 1 })).rejects.toMatchObject(notFound);
      await expect(quotes.view(khong, rec.quote.id)).rejects.toMatchObject(notFound);
      await expect(quotes.submit(khong, rec.quote.id, 1, { revision: rec.quote.version.revision })).rejects.toMatchObject(notFound);
      await expect(contracts.view(khong, rec.contract.id)).rejects.toMatchObject(notFound);
      await expect(contracts.confirm(khong, rec.contract.id, { revision: rec.contract.revision })).rejects.toMatchObject(notFound);
      await expect(orders.view(khong, rec.order.id)).rejects.toMatchObject(notFound);
      await expect(orders.confirm(khong, rec.order.id, { revision: rec.order.revision })).rejects.toMatchObject(notFound);
      await expect(timeline.list(khong, rec.customer.id, {})).rejects.toMatchObject(notFound);
      expect((await customers.list(khong, { includeBranch: 'true' })).items).toHaveLength(0);
      expect((await opportunities.list(khong, { includeBranch: 'true' })).items).toHaveLength(0);
    });

    it('người phụ trách thấy và ghi được bản ghi của mình, không bị gắn readOnly', async () => {
      expect((await customers.view(trong, rec.customer.id)).readOnly).toBeUndefined();
      expect((await opportunities.view(trong, rec.opportunity.id)).readOnly).toBeUndefined();
      expect((await quotes.view(trong, rec.quote.id)).readOnly).toBeUndefined();
      expect((await contracts.view(trong, rec.contract.id)).readOnly).toBeUndefined();
      expect((await orders.view(trong, rec.order.id)).readOnly).toBeUndefined();
    });
  });

  describe('quản trị không đổi', () => {
    it('thấy mọi bản ghi, không gắn readOnly, ghi được', async () => {
      expect((await customers.view(admin, rec.foreignCustomerId)).readOnly).toBeUndefined();
      expect((await opportunities.list(admin, { includeBranch: 'true' })).items.every((item) => item.readOnly === undefined)).toBe(true);
      expect((await quotes.view(admin, rec.quote.id)).readOnly).toBeUndefined();
      const current = await customers.view(admin, rec.foreignCustomerId);
      await expect(customers.update(admin, current.id, { code: null, name: 'Quản trị sửa', version: current.version } as never)).resolves.toMatchObject({ name: 'Quản trị sửa' });
    });
  });
});
