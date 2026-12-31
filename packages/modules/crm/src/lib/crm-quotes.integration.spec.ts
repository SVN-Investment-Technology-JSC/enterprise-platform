import { randomUUID } from 'node:crypto';
import {
  CRM_NO_CAPABILITIES,
  CRM_QUOTE_APPROVAL_DECIDED,
  CRM_QUOTE_APPROVAL_REQUESTED,
  CRM_QUOTE_EXPIRED,
  defaultQuoteLayout,
  type ProcedureDefinitionOption,
  type QuoteLayout,
} from '@enterprise-platform/contracts-crm';
import { Logger } from '@nestjs/common';
import { CustomerTimelineService } from './application/activity.service.js';
import type { CrmActor } from './application/crm-actor.js';
import { CustomerService } from './application/customer.service.js';
import { CrmDataScopeService } from './application/data-scope.js';
import { OpportunityService } from './application/opportunity.service.js';
import { CachedPipelineConfig } from './application/pipeline-config.cache.js';
import { PostgresPipelineConfigReader } from './infrastructure/postgres-pipeline-config.store.js';
import { DiscountPolicyService } from './application/discount-policy.service.js';
import type { CatalogMaterial, CatalogReader } from './application/pricing-store.port.js';
import { QuoteApprovalSettingsService } from './application/quote-approval-settings.service.js';
import { QuoteFormService } from './application/quote-form.service.js';
import type { ProcedureClient, StartProcedureInstance } from './application/quote-store.port.js';
import { QuoteService } from './application/quote.service.js';
import type { ReportingLineSnapshot } from './domain/reporting-line.js';
import { createCrmTestDatabase, crmIntegrationEnabled, type CrmTestDatabaseHandle } from './crm-test-support.js';
import { seedPriceList } from './crm-test-price-lists.js';
import { procedureUnavailable } from './infrastructure/http-procedure-client.js';
import { PostgresTimelineStore } from './infrastructure/postgres-activity.store.js';
import { PostgresCustomerStore } from './infrastructure/postgres-customer.store.js';
import { PostgresOpportunityStore } from './infrastructure/postgres-opportunity.store.js';
import {
  PostgresDiscountPolicyStore,
  PostgresPricingStore,
} from './infrastructure/postgres-pricing.store.js';
import { CrmDatabase } from './infrastructure/crm.database.js';
import { PostgresQuoteFormStore } from './infrastructure/postgres-quote-form.store.js';
import { PostgresQuoteSettingsStore } from './infrastructure/postgres-quote-settings.store.js';
import { PostgresQuoteStore } from './infrastructure/postgres-quote.store.js';
import {
  applyQuoteProcedureResult,
  applyQuoteProcedureReversed,
  PostgresApprovalLinks,
  reconcileRunningLinks,
} from './infrastructure/quote-procedure-links.js';
import type { ProcedureInstanceState } from './infrastructure/http-procedure-client.js';

const integration = crmIntegrationEnabled() ? describe : describe.skip;

const CAP = randomUUID();
const BT = randomUUID();
const NOPRICE = randomUUID();
const TN = randomUUID();
const NV1 = randomUUID();
const ORGANIZATION: ReportingLineSnapshot = {
  positions: [
    { id: 'p-tn', reportsToPositionId: null },
    { id: 'p-nv1', reportsToPositionId: 'p-tn' },
  ],
  assignments: [
    { userId: TN, positionId: 'p-tn' },
    { userId: NV1, positionId: 'p-nv1' },
  ],
};

/** Danh mục Kho giả: `QA-KHO-CAP` tồn khả dụng 70, giá bình quân 800.000; `QA-KHO-BT` là dịch vụ. */
class FakeCatalog implements CatalogReader {
  readonly known: CatalogMaterial[] = [
    { id: CAP, code: 'QA-KHO-CAP', name: 'Cáp đồng', unit: 'Cái', category: 'Thiết bị', kind: 'STOCK', avgCost: 800_000, totalAvailable: 70 },
    { id: BT, code: 'QA-KHO-BT', name: 'Gói bảo trì', unit: 'Gói', category: null, kind: 'SERVICE', avgCost: null, totalAvailable: null },
    { id: NOPRICE, code: 'QA-KHO-NOPRICE', name: 'Hàng chưa có giá', unit: 'Cái', category: null, kind: 'STOCK', avgCost: 100, totalAvailable: 5 },
  ];
  async materials(_tenantId: string, ids: readonly string[]) {
    return new Map(this.known.filter((material) => ids.includes(material.id)).map((material) => [material.id, material]));
  }
  async search() {
    return this.known;
  }
}

/** Quy trình giả: khoá chống lặp như Quy trình thật (một khoá, một hồ sơ). */
class FakeProcedure implements ProcedureClient {
  available = true;
  calls: StartProcedureInstance[] = [];
  readonly byKey = new Map<string, { id: string; code: string }>();
  readonly definition: ProcedureDefinitionOption = { id: randomUUID(), code: 'QT-BG', name: 'Duyệt báo giá' };

  async startInstance(_tenantId: string, request: StartProcedureInstance) {
    this.calls.push(request);
    await new Promise((done) => setTimeout(done, 20));
    if (!this.available) throw procedureUnavailable();
    const existing = this.byKey.get(request.idempotencyKey);
    if (existing) return existing;
    const created = { id: randomUUID(), code: `HS${this.byKey.size + 1}` };
    this.byKey.set(request.idempotencyKey, created);
    return created;
  }
  async publishedDefinition(_tenantId: string, definitionId: string) {
    if (definitionId !== this.definition.id) throw new Error('not published');
    return this.definition;
  }
  async listPublished() {
    return [this.definition];
  }
}

integration('Bán hàng GĐ3b: báo giá, phiên bản, duyệt qua Quy trình (PostgreSQL)', () => {
  let handle: CrmTestDatabaseHandle;
  const tenantId = randomUUID();
  const actor = (userId: string, extra: Partial<CrmActor> = {}): CrmActor => ({
    ...CRM_NO_CAPABILITIES,
    tenantId,
    userId,
    displayName: 'Người dùng',
    canWriteOpportunity: true,
    canWriteQuote: true,
    // Các bước kiểm số liệu, giá vốn, duyệt dùng người có quyền xem giá vốn; phần che theo quyền có người dùng riêng (`writerOnly`, `viewer`).
    canViewQuoteCost: true,
    ...extra,
  });
  const nv1 = actor(NV1);
  const tn = actor(TN, { canApproveQuote: true });
  const admin = actor(randomUUID(), { canManage: true, canReadAll: true });

  const procedure = new FakeProcedure();
  let quotes: QuoteService;
  let settings: QuoteApprovalSettingsService;
  let opportunities: OpportunityService;
  let timeline: CustomerTimelineService;
  let links: PostgresApprovalLinks;
  let customerId: string;
  let priceListId: string;

  beforeAll(async () => {
    handle = await createCrmTestDatabase();
    const scopes = new CrmDataScopeService({ snapshot: async () => ORGANIZATION });
    const customerStore = new PostgresCustomerStore(handle.database);
    const opportunityStore = new PostgresOpportunityStore(handle.database);
    const customers = new CustomerService(customerStore, scopes);
    opportunities = new OpportunityService(
      opportunityStore,
      customerStore,
      scopes,
      new CachedPipelineConfig(new PostgresPipelineConfigReader(handle.database)),
    );
    timeline = new CustomerTimelineService(new PostgresTimelineStore(handle.database), customerStore, scopes);
    links = new PostgresApprovalLinks(handle.database, procedure);
    const settingsStore = new PostgresQuoteSettingsStore(handle.database);
    settings = new QuoteApprovalSettingsService(settingsStore, procedure);
    quotes = new QuoteService(
      new PostgresQuoteStore(handle.database),
      settingsStore,
      new PostgresPricingStore(handle.database),
      new FakeCatalog(),
      customerStore,
      opportunityStore,
      scopes,
      links,
      { snapshot: async () => ORGANIZATION },
      undefined, undefined, undefined, undefined, undefined,
      opportunities,
    );

    priceListId = await seedPriceList(handle.pool, {
      code: 'BG-CHUAN',
      name: 'Bảng giá chuẩn',
      items: [
        { materialId: CAP, materialCode: 'QA-KHO-CAP', materialName: 'Cáp đồng', unit: 'Cái', price: 1_000_000, vatRate: 10 },
        { materialId: BT, materialCode: 'QA-KHO-BT', materialName: 'Gói bảo trì', unit: 'Gói', price: 500_000, vatRate: 10 },
      ],
    });
    // Chính sách 3% cho cáp: báo giá không ghi đè có chiết khấu 3%, biên 17,53% (dưới hạn mức nhân viên).
    await new DiscountPolicyService(new PostgresDiscountPolicyStore(handle.database)).create(admin, {
      code: 'CK-CAP-3',
      name: 'Cáp 3%',
      percent: 3,
      validFrom: '2026-01-01',
      appliesToAllCustomers: true,
      rules: [{ criterion: 'MATERIAL', refId: CAP, refText: 'QA-KHO-CAP' }],
    });
    customerId = (await customers.create(nv1, { name: 'Công ty Báo Giá', ownerUserId: NV1 })).id;
  }, 120_000);

  afterAll(async () => {
    await handle?.drop();
  }, 60_000);

  /** Báo giá Nháp có một dòng `QA-KHO-CAP` × 10, tuỳ chọn chiết khấu ghi đè. */
  async function draftQuote(discount?: number) {
    const created = await quotes.create(nv1, { customerId, priceListId });
    return quotes.addLine(nv1, created.id, created.currentVersion, {
      revision: created.version.revision,
      materialId: CAP,
      quantity: 10,
      overrideDiscountPercent: discount ?? null,
    });
  }

  it('tạo nhanh dự án và báo giá cùng lúc, giữ kế hoạch giai đoạn và cho phép dùng lại dự án', async () => {
    const created = await quotes.create(nv1, { customerId, newOpportunityName: '  Vườn   Đông  ', priceListId });
    expect(created).toMatchObject({ opportunityName: 'Vườn Đông', customerId, ownerUserId: NV1 });
    const opportunityId = created.opportunityId as string;
    const project = await opportunities.get(nv1, opportunityId);
    expect(project).toMatchObject({ ownerUserId: NV1, customerId, stageInfo: { semantic: 'OPEN' } });
    expect(project.history).toHaveLength(1);
    const stages = await handle.pool.query('SELECT status FROM crm_schema.opportunity_stage_plan WHERE opportunity_id = $1', [opportunityId]);
    expect(stages.rows).toContainEqual({ status: 'ACTIVE' });
    for (const stage of ['CONTACTED', 'DISCOVERY', 'QUOTING']) await opportunities.changeStage(nv1, opportunityId, { stage });
    expect((await quotes.list(nv1, { opportunityId })).items.map((item) => item.id)).toEqual([created.id]);
    const second = await quotes.create(nv1, { opportunityId });
    expect(second.opportunityId).toBe(opportunityId);
    expect(second.id).not.toBe(created.id);
    await expect(quotes.create(nv1, { customerId, newOpportunityName: 'vuon DONG' })).rejects.toMatchObject({
      statusCode: 409, code: 'OPPORTUNITY_NAME_EXISTS',
    });
    const other = await new CustomerService(new PostgresCustomerStore(handle.database),
      new CrmDataScopeService({ snapshot: async () => ORGANIZATION })).create(nv1, { name: 'Chủ đầu tư khác' });
    const sameName = await quotes.create(nv1, { customerId: other.id, newOpportunityName: 'Vườn Đông' });
    expect(sameName.opportunityId).not.toBe(opportunityId);
  });

  it('tìm báo giá theo mã, tên báo giá, tên dự án hay tên khách, vẫn trong phạm vi người xem', async () => {
    const created = await quotes.create(nv1, { customerId, newOpportunityName: 'Trạm biến áp Phú Mỹ', priceListId });
    await handle.pool.query('UPDATE crm_schema.quote_versions SET quote_name = $2 WHERE quote_id = $1', [created.id, 'Cung cấp cáp ngầm đợt hai']);
    const found = async (q: string, who = nv1) => (await quotes.list(who, { q, page: 1 })).items.map((item) => item.id);
    for (const q of [created.code, 'cáp ngầm', 'trạm biến', 'Công ty Báo Giá', 'báo giá ngầm']) expect(await found(q)).toContain(created.id);
    expect(await found('không có tên này')).toEqual([]);
    expect(await found('cáp ngầm', actor(randomUUID()))).toEqual([]);
  });

  it('tìm dự án bán hàng theo tên dự án, tên khách hay mã khách, vẫn trong phạm vi người xem', async () => {
    const created = await quotes.create(nv1, { customerId, newOpportunityName: 'Nhà kho Long Thành', priceListId });
    const found = async (q: string, who = nv1) => (await opportunities.list(who, { q, page: 1 })).items.map((item) => item.id);
    for (const q of ['Long Thành', 'Công ty Báo Giá', created.customerCode, 'báo giá long']) {
      expect(await found(q)).toContain(created.opportunityId);
    }
    const board = await opportunities.board(nv1, { q: created.customerCode });
    expect(board.columns.flatMap((column) => column.items.map((item) => item.id))).toContain(created.opportunityId);
    expect(await found('không có tên này')).toEqual([]);
    expect(await found(created.customerCode, actor(randomUUID()))).toEqual([]);
  });

  it('chặn trùng ngay cả khi hai người cùng lưu, kể cả khi một người dùng màn dự án', async () => {
    for (const normal of [false, true]) {
      const name = normal ? 'Tòa Bắc' : 'Tòa Nam';
      const request = { customerId, newOpportunityName: name };
      const results = await Promise.allSettled([
        quotes.create(nv1, request),
        normal ? opportunities.create(admin, { customerId, name }) : quotes.create(admin, request),
      ]);
      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      expect(results).toContainEqual(expect.objectContaining({
        status: 'rejected', reason: expect.objectContaining({ code: 'OPPORTUNITY_NAME_EXISTS' }),
      }));
      const projects = await handle.pool.query('SELECT id FROM crm_schema.opportunities WHERE customer_id = $1 AND name = $2', [customerId, name]);
      expect(projects.rows).toHaveLength(1);
      if (!normal) expect((await quotes.list(admin, { opportunityId: projects.rows[0].id })).items).toHaveLength(1);
    }
  });

  it('lỗi khi ghi báo giá không để lại dự án, không tự bỏ qua quyền ghi hay tên rỗng', async () => {
    const standalone = await quotes.create(nv1, { customerId });
    expect(standalone.opportunityId).toBeNull();
    const newOpportunityName = 'Tòa Tây';
    const input = { customerId, newOpportunityName };
    await expect(quotes.create(nv1, { ...input, code: standalone.code })).rejects.toMatchObject({ statusCode: 409 });
    await expect(quotes.create({ ...nv1, canWriteOpportunity: false }, input)).rejects.toMatchObject({ statusCode: 403 });
    await expect(quotes.create({ ...nv1, canWriteQuote: false }, input)).rejects.toMatchObject({ statusCode: 403 });
    await expect(quotes.create(nv1, { ...input, opportunityId: randomUUID() })).rejects.toMatchObject({ code: 'OPPORTUNITY_CONFLICT' });
    await expect(quotes.create(nv1, { ...input, newOpportunityName: '   ' })).rejects.toMatchObject({ statusCode: 400 });
    await expect(quotes.create(nv1, { newOpportunityName })).rejects.toMatchObject({ code: 'CUSTOMER_REQUIRED' });
    const rows = await handle.pool.query('SELECT id FROM crm_schema.opportunities WHERE customer_id = $1 AND name = $2', [customerId, newOpportunityName]);
    expect(rows.rows).toHaveLength(0);
  });

  it('chỉ người quản trị CRM cấu hình mẫu Excel, chặn ghi đè và ẩn mẫu đã tắt với Sales', async () => {
    const forms = new QuoteFormService(new PostgresQuoteFormStore(handle.database));
    const template = {
      id: 'company', name: 'Báo giá vật tư', active: true, isDefault: true, headerRow: 1, firstRow: 2,
      columns: { name: 0, quantity: 1, material: 2, unit: 3 },
      headers: [['Tên', 'SL', 'Đơn giá', 'ĐVT']], widths: [32, 10, 20, 8], merges: [], heading: '', footer: '',
    };
    const disabled = { ...template, id: 'old', name: 'Mẫu cũ', active: false, isDefault: false };
    const input = { version: 0, templates: [template, disabled] };
    expect(await forms.excelSettings(admin)).toEqual({ version: 0, templates: [] });
    await expect(forms.saveExcelSettings(nv1, input)).rejects.toMatchObject({ statusCode: 403 });
    await expect(forms.saveExcelSettings(admin, { ...input, templates: [template, template] })).rejects.toThrow('trùng');
    const saved = await forms.saveExcelSettings(admin, input);
    expect(saved.version).toBe(1);
    expect(await forms.excelSettings(admin)).toEqual(saved);
    expect((await forms.excelSettings(nv1)).templates).toEqual([template]);
    await expect(forms.saveExcelSettings(admin, input)).rejects.toMatchObject({ statusCode: 409 });
    expect((await forms.saveExcelSettings(admin, saved)).version).toBe(2);
    await expect(forms.saveExcelSettings(admin, saved)).rejects.toMatchObject({ statusCode: 409 });
  });

  it('ERP-430 đọc và lưu mẫu theo tenant đăng nhập, kể cả khi hai công ty dùng cùng mã mẫu', async () => {
    const other = await createCrmTestDatabase();
    const otherId = randomUUID();
    const pools = new Map<string, CrmTestDatabaseHandle['pool']>([[tenantId, handle.pool], [otherId, other.pool]]);
    class TenantDatabase extends CrmDatabase {
      override async pool(id: string) {
        const pool = pools.get(id);
        if (!pool) throw new Error('Không có tenant thử nghiệm.');
        return pool;
      }
    }
    try {
      const database = new TenantDatabase(undefined as never, undefined as never);
      const forms = new QuoteFormService(new PostgresQuoteFormStore(database));
      const otherAdmin = { ...admin, tenantId: otherId };
      const template = {
        id: 'standard', name: 'Báo giá', active: true, isDefault: true, headerRow: 1, firstRow: 2,
        columns: { name: 0, quantity: 1, material: 2, unit: 3 },
        headers: [['Tên', 'SL', 'Đơn giá', 'ĐVT']], widths: [32, 10, 20, 8], merges: [], heading: '', footer: '',
      };
      const here = await forms.excelSettings(admin);
      expect(await forms.excelSettings(otherAdmin)).toEqual({ version: 0, templates: [] });
      await forms.saveExcelSettings(admin, { version: here.version, templates: [template] });
      const swapped = {
        ...template, headers: [['Tên', 'Đơn giá', 'SL', 'ĐVT']],
        columns: { ...template.columns, material: 1, quantity: 2 },
      };
      await forms.saveExcelSettings(otherAdmin, { version: 0, templates: [swapped] });
      expect((await forms.excelSettings(nv1)).templates).toEqual([template]);
      expect((await forms.excelSettings({ ...nv1, tenantId: otherId })).templates).toEqual([swapped]);
    } finally {
      await other.drop();
    }
  });

  it('ERP-430 xác nhận chênh thành tiền và nhận mã khách mà vẫn liên kết đúng vật tư Kho', async () => {
    const draft = await draftQuote();
    const approved = await quotes.submit(nv1, draft.id, 1, { revision: draft.version.revision });
    const sent = await quotes.send(nv1, draft.id, 1, { revision: approved.version.revision });
    const line = sent.version.lines[0];
    const changes = {
      source: 'FEEDBACK' as const, revision: sent.version.revision, file: 'gop-y.xlsx', sheet: 'VL',
      templateName: 'Mẫu riêng',
      rows: [{
        lineId: line.id, quantity: false, price: false, add: false, remove: false, acceptCode: true,
        incoming: {
          code: 'KH-007', name: line.materialName, unit: line.unit, quantity: line.quantity, origin: '',
          material: line.unitPrice, labor: null, amount: line.lineAmount - 100,
        },
      }],
    };
    await expect(quotes.changes(nv1, draft.id, 1, changes)).rejects.toThrow('thành tiền');
    const result = await quotes.changes(nv1, draft.id, 1, { ...changes, confirmAmounts: true });
    const updated = result.version.lines[0];
    expect(updated).toMatchObject({ materialId: CAP, materialCode: line.materialCode, lineAmount: line.lineAmount });
    expect(result.version.priceParts?.[updated.id]?.code).toBe('KH-007');
    expect((await quotes.get(nv1, draft.id, 1)).version.priceParts?.[line.id]?.code).toBeUndefined();
    expect((await quotes.reviews(tn, draft.id))[0].feedback).toMatchObject({
      confirmedAmounts: true, templateName: 'Mẫu riêng',
      rows: [{ acceptCode: true, original: { code: line.materialCode }, incoming: { amount: line.lineAmount - 100 } }],
    });
  });

  it('Sales đối chiếu Excel, quản lý theo dõi phiên bản và hỗ trợ đúng phạm vi', async () => {
    const draft = await draftQuote();
    const note = { signal: 'HELP' as const, text: 'Khách cần điều chỉnh giá', nextAt: null, revision: draft.version.revision };
    await quotes.addReview(nv1, draft.id, 1, note);
    await expect(quotes.addReview(nv1, draft.id, 1, { ...note, signal: 'ADVICE' })).rejects.toMatchObject({ statusCode: 403 });
    expect((await quotes.list(tn, { tracking: 'help', page: 1 })).items.some((q) => q.id === draft.id)).toBe(true);
    await quotes.addReview(tn, draft.id, 1, { ...note, signal: 'ADVICE', reduction: 5 });
    expect((await quotes.reviews(nv1, draft.id))[0]).toMatchObject({ signal: 'ADVICE', reduction: 5 });
    const approved = await quotes.submit(nv1, draft.id, 1, { revision: draft.version.revision });
    const sent = await quotes.send(nv1, draft.id, 1, { revision: approved.version.revision });
    const line = sent.version.lines[0];
    const changes = {
      source: 'FEEDBACK' as const,
      revision: sent.version.revision,
      file: 'phan-hoi.xlsx',
      sheet: 'Lần 1',
      rows: [
        {
          lineId: line.id,
          incoming: { name: line.materialName, unit: line.unit, quantity: 15, origin: '', material: 900000, labor: null },
          quantity: true,
          price: false,
          add: false,
          remove: false,
        },
      ],
    };
    const result = await quotes.changes(nv1, draft.id, 1, changes);
    expect(result.version.versionNo).toBe(2);
    expect(result.version.lines[0]).toMatchObject({ quantity: 15, unitPrice: line.unitPrice });
    expect((await quotes.get(nv1, draft.id, 1)).version.lines[0].quantity).toBe(10);
    await expect(quotes.changes(nv1, draft.id, 1, changes)).rejects.toThrow();
    const tracked = (await quotes.list(tn, { tracking: 'feedback', page: 1 })).items.find((q) => q.id === draft.id);
    expect(tracked?.tracking).toMatchObject({
      feedbackCount: 1,
      lastSent: { version: 1, total: sent.version.totals.totalAmount },
    });
    const log = await quotes.reviews(tn, draft.id);
    expect(log[0].feedback?.rows[0].original?.quantity).toBe(10);
    expect(log[0].signal).toBe('HELP');
    const stranger = actor(randomUUID(), { canApproveQuote: true });
    await expect(quotes.reviews(stranger, draft.id)).rejects.toMatchObject({ statusCode: 404 });
    expect((await quotes.list(stranger, { tracking: 'feedback', page: 1 })).items.some((q) => q.id === draft.id)).toBe(false);
    expect(log[0].feedback?.draftTotal).toBe(result.version.totals.totalAmount);
  });

  it('nhập tách giá, sửa hàng loạt và giữ thành phần giá trên bản nháp', async () => {
    const first = await quotes.create(nv1, { customerId, priceListId });
    const row = { name: 'Cáp M70', unit: 'm', origin: 'Việt Nam', quantity: 100, material: 235000, labor: 25000 };
    const imported = await quotes.changes(nv1, first.id, 1, {
      revision: first.version.revision,
      source: 'INITIAL',
      vat: 8,
      rows: [{ lineId: null, incoming: row, add: true, quantity: false, price: false, remove: false }],
    });
    const line = imported.version.lines[0];
    expect(line.unitPrice).toBe(260000);
    expect(imported.version.priceParts?.[line.id].labor).toBe(25000);
    const next = await quotes.changes(nv1, first.id, 1, {
      revision: imported.version.revision,
      source: 'EDIT',
      rows: [
        {
          lineId: line.id,
          incoming: { ...row, material: 223250, labor: 23750 },
          price: true,
          quantity: false,
          add: false,
          remove: false,
        },
      ],
    });
    expect(next.version.lines[0].unitPrice).toBe(247000);
    expect(next.version.priceParts?.[line.id].material).toBe(223250);
  });

  it('nhập 1.000 dòng trong một lần lưu, tính đúng thành tiền và không ghi dở khi có lỗi', async () => {
    const first = await quotes.create(nv1, { customerId, priceListId });
    const rows = Array.from({ length: 1000 }, (_, i) => ({
      lineId: null,
      incoming: { name: `Vật tư ${i + 1}`, unit: 'm', origin: '', quantity: 2, material: 2000, labor: 500 },
      add: true,
      quantity: false,
      price: false,
      remove: false,
    }));
    const request = { source: 'INITIAL' as const, revision: first.version.revision, vat: 8, rows };
    const last = rows[999].incoming;
    last.quantity = 0;
    await expect(quotes.changes(nv1, first.id, 1, request)).rejects.toMatchObject({ statusCode: 400 });
    expect((await quotes.get(nv1, first.id)).version.lines).toHaveLength(0);
    last.quantity = 2;
    const imported = await quotes.changes(nv1, first.id, 1, request);
    expect(imported.version.lines).toHaveLength(1000);
    expect(imported.version.totals.netAmount).toBe(5000000);
    expect(imported.version.revision).toBe(first.version.revision + 1);
  }, 30000);

  const linksOf = async (quoteId: string) =>
    (
      await handle.pool.query(
        `SELECT l.* FROM crm_schema.procedure_links l JOIN crm_schema.quote_versions v ON v.id = l.source_id WHERE v.quote_id = $1`,
        [quoteId],
      )
    ).rows;
  const events = async (quoteId: string) =>
    (
      await handle.pool.query<{ event_type: string; payload: { payload: Record<string, unknown> } }>(
        `SELECT event_type, payload FROM integration_schema.outbox_events WHERE aggregate_id = $1 ORDER BY occurred_at, id`,
        [quoteId],
      )
    ).rows;

  it('TC-QUO-01/02/03: dòng lấy giá vốn Kho; dịch vụ không cần tồn; tồn khả dụng hiện khi xem', async () => {
    const draft = await draftQuote();
    const withService = await quotes.addLine(nv1, draft.id, 1, { revision: draft.version.revision, materialId: BT, quantity: 5 });
    expect(withService.version.lines).toEqual([
      expect.objectContaining({
        materialCode: 'QA-KHO-CAP',
        estUnitCost: 800_000,
        estCost: 8_000_000,
        availableStock: 70,
        lineAmount: 9_700_000,
        appliedPolicies: [expect.objectContaining({ code: 'CK-CAP-3', percent: 3 })],
      }),
      expect.objectContaining({ materialCode: 'QA-KHO-BT', materialKind: 'SERVICE', estUnitCost: null, availableStock: null, lineAmount: 2_500_000 }),
    ]);
    expect(withService.version.totals).toMatchObject({ netAmount: 12_200_000, vatAmount: 1_220_000, totalAmount: 13_420_000, profit: 4_200_000 });
  });

  it('TC-FB-05: lô có dòng lỗi thì không thêm dòng nào, trả lỗi theo dòng bằng tiếng Việt', async () => {
    const draft = await draftQuote();
    const before = await quotes.get(nv1, draft.id);
    const bad = await quotes
      .addLines(nv1, draft.id, 1, {
        revision: before.version.revision,
        lines: [
          { materialId: BT, quantity: 2 },
          { materialId: randomUUID(), quantity: 1 },
          { materialId: CAP, quantity: 0 },
        ],
      })
      .catch((error: unknown) => error);
    expect(bad).toMatchObject({
      statusCode: 400,
      code: 'LINES_INVALID',
      details: {
        errors: [
          expect.objectContaining({ line: 2, code: 'MATERIAL_NOT_FOUND', message: 'Mặt hàng không có trong danh mục Kho.' }),
          expect.objectContaining({ line: 3, code: 'INVALID_QUANTITY', message: 'Số lượng phải lớn hơn 0.' }),
        ],
      },
    });
    // Mặt hàng chưa có giá: lỗi từ bước tính giá cũng quy về số dòng của lô.
    const noPrice = await quotes
      .addLines(nv1, draft.id, 1, {
        revision: before.version.revision,
        lines: [{ materialId: BT, quantity: 1 }, { materialId: NOPRICE, quantity: 1 }],
      })
      .catch((error: unknown) => error);
    expect(noPrice).toMatchObject({
      statusCode: 400,
      code: 'LINES_INVALID',
      details: { errors: [expect.objectContaining({ line: 2, code: 'PRICE_NOT_FOUND' })] },
    });
    const after = await quotes.get(nv1, draft.id);
    expect(after.version.lines).toHaveLength(1);
    expect(after.version.revision).toBe(before.version.revision);
  });

  it('thêm lô hợp lệ: một lần ghi, giữ thứ tự, tính giá một lần', async () => {
    const draft = await draftQuote();
    const added = await quotes.addLines(nv1, draft.id, 1, {
      revision: draft.version.revision,
      lines: [{ materialId: BT, quantity: 5 }, { materialId: CAP, quantity: 1, overrideDiscountPercent: 0 }],
    });
    expect(added.version.lines.map((line) => [line.lineNo, line.materialCode, line.quantity])).toEqual([
      [1, 'QA-KHO-CAP', 10],
      [2, 'QA-KHO-BT', 5],
      [3, 'QA-KHO-CAP', 1],
    ]);
    expect(added.version.revision).toBe(draft.version.revision + 1);
    await expect(quotes.addLines(nv1, draft.id, 1, { revision: added.version.revision, lines: [] })).rejects.toMatchObject({ statusCode: 400 });
  });

  it('TC-FB-06: báo giá không còn Nháp thì thêm lô trả 409, không tạo phiên bản mới', async () => {
    const draft = await draftQuote();
    let current = await quotes.submit(nv1, draft.id, 1, { revision: draft.version.revision });
    current = await quotes.send(nv1, draft.id, 1, { revision: current.version.revision });
    expect(current.status).toBe('SENT');
    await expect(
      quotes.addLines(nv1, draft.id, 1, { revision: current.version.revision, lines: [{ materialId: BT, quantity: 1 }] }),
    ).rejects.toMatchObject({ statusCode: 409, message: 'Báo giá ở trạng thái "Đã gửi khách", không sửa được.' });
    const after = await quotes.get(nv1, draft.id);
    expect(after.currentVersion).toBe(1);
    expect(after.version.lines).toHaveLength(1);
  });

  it('TC-QUO-08: không vượt ngưỡng thì duyệt thẳng, không có phiên Quy trình', async () => {
    const draft = await draftQuote();
    const submitted = await quotes.submit(nv1, draft.id, 1, { revision: draft.version.revision });
    expect(submitted).toMatchObject({ status: 'APPROVED', version: { status: 'APPROVED', requiresApproval: false } });
    expect(await linksOf(draft.id)).toEqual([]);
    expect((await events(draft.id)).map((row) => row.event_type)).toEqual([]);
  });

  it('TC-QUO-05/06/07: sửa bản Đã duyệt sinh v2 Nháp, v1 Đã thay thế chỉ đọc; so sánh hai phiên bản', async () => {
    const draft = await draftQuote();
    const approved = await quotes.submit(nv1, draft.id, 1, { revision: draft.version.revision });
    const lineId = approved.version.lines[0].id;
    const v2 = await quotes.updateLine(nv1, draft.id, 1, lineId, { revision: approved.version.revision, materialId: CAP, quantity: 12 });
    expect(v2).toMatchObject({ currentVersion: 2, status: 'DRAFT', version: { versionNo: 2, status: 'DRAFT' } });
    expect(v2.versions.map((entry) => [entry.versionNo, entry.status])).toEqual([
      [2, 'DRAFT'],
      [1, 'SUPERSEDED'],
    ]);
    const v1 = await quotes.get(nv1, draft.id, '1');
    expect(v1.version).toMatchObject({ status: 'SUPERSEDED', lines: [expect.objectContaining({ quantity: 10 })] });

    await expect(
      quotes.updateLine(nv1, draft.id, 1, lineId, { revision: v1.version.revision, materialId: CAP, quantity: 99 }),
    ).rejects.toMatchObject({ statusCode: 409, message: 'Phiên bản cũ chỉ đọc.' });
    expect((await quotes.get(nv1, draft.id, '1')).version.lines[0].quantity).toBe(10);

    const comparison = await quotes.compare(nv1, draft.id, '1', '2');
    expect(comparison.lines).toEqual([expect.objectContaining({ change: 'CHANGED', fields: expect.arrayContaining(['quantity']) })]);
    expect(comparison.totalsDelta.netAmount).toBe(2 * 970_000);
    expect(v2.history.map((entry) => entry.action)).toEqual(['revise', 'submit', 'create']);
  });

  it('TC-INT-01: vượt ngưỡng, gắn Quy trình: Chờ duyệt, một liên kết, một phiên crm_quote', async () => {
    await settings.saveBinding(admin, 'QUOTE', { mode: 'PROCEDURE', procedureDefinitionId: procedure.definition.id });
    const before = procedure.calls.length;
    const draft = await draftQuote(12);
    expect(draft.approvalCheck?.map((reason) => reason.code)).toEqual(['DISCOUNT_OVER_LIMIT', 'OVERRIDE', 'MARGIN_BELOW_MIN']);
    const submitted = await quotes.submit(nv1, draft.id, 1, { revision: draft.version.revision });
    expect(submitted).toMatchObject({ status: 'PENDING', procedure: { status: 'RUNNING', instanceId: expect.any(String) } });
    const [link] = await linksOf(draft.id);
    expect(procedure.calls.slice(before)).toEqual([
      expect.objectContaining({
        definitionId: procedure.definition.id,
        sourceType: 'crm_quote',
        sourceId: link.id,
        idempotencyKey: `crm:${link.id}`,
        autoCompleteInitiatorStep: true,
        initiatedBy: NV1,
      }),
    ]);
    const requested = (await events(draft.id)).find((row) => row.event_type === CRM_QUOTE_APPROVAL_REQUESTED);
    expect(requested?.payload.payload).toMatchObject({ mode: 'PROCEDURE', recipientUserIds: [], requesterUserId: NV1 });

    // Đang duyệt qua Quy trình: không duyệt tay được.
    await expect(quotes.approve(tn, draft.id, 1, { revision: submitted.version.revision })).rejects.toMatchObject({
      code: 'QUOTE_IN_PROCEDURE',
    });
  });

  it('TC-INT-02/03: kết quả Quy trình áp một lần; nhận trùng bỏ qua', async () => {
    const approvedDraft = await draftQuote(12);
    await quotes.submit(nv1, approvedDraft.id, 1, { revision: approvedDraft.version.revision });
    const [approvedLink] = await linksOf(approvedDraft.id);
    const completed = { sourceType: 'crm_quote', sourceId: approvedLink.id, instanceId: approvedLink.instance_id, status: 'completed', actorId: TN };
    await expect(applyQuoteProcedureResult(handle.database, tenantId, completed)).resolves.toBe('applied');
    await expect(applyQuoteProcedureResult(handle.database, tenantId, completed)).resolves.toBe('ignored');
    const approved = await quotes.get(nv1, approvedDraft.id);
    expect(approved).toMatchObject({ status: 'APPROVED', version: { approvedBy: TN }, procedure: { status: 'APPLIED', result: 'completed' } });
    expect(approved.history.filter((entry) => entry.action === 'approve')).toHaveLength(1);

    const rejectedDraft = await draftQuote(12);
    await quotes.submit(nv1, rejectedDraft.id, 1, { revision: rejectedDraft.version.revision });
    const [rejectedLink] = await linksOf(rejectedDraft.id);
    await applyQuoteProcedureResult(handle.database, tenantId, {
      sourceType: 'crm_quote',
      sourceId: rejectedLink.id,
      status: 'rejected',
      reason: 'Chiết khấu quá cao',
    });
    const rejected = await quotes.get(nv1, rejectedDraft.id);
    expect(rejected.version).toMatchObject({ status: 'REJECTED', decisionReason: 'Chiết khấu quá cao' });
    const decided = (await events(rejectedDraft.id)).find((row) => row.event_type === CRM_QUOTE_APPROVAL_DECIDED);
    expect(decided?.payload.payload).toMatchObject({ status: 'REJECTED', recipientUserIds: [NV1] });

    // Phiên khác hoặc nguồn khác: bỏ qua.
    await expect(
      applyQuoteProcedureResult(handle.database, tenantId, { ...completed, sourceType: 'finance_voucher' }),
    ).resolves.toBe('ignored');
  });

  it('TC-CONC-06: gửi duyệt hai lần cùng lúc: một liên kết, một lần gọi Quy trình', async () => {
    const draft = await draftQuote(12);
    const before = procedure.calls.length;
    const results = await Promise.allSettled([
      quotes.submit(nv1, draft.id, 1, { revision: draft.version.revision }),
      quotes.submit(nv1, draft.id, 1, { revision: draft.version.revision }),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.find((result) => result.status === 'rejected')).toMatchObject({ reason: { statusCode: 409 } });
    expect(await linksOf(draft.id)).toHaveLength(1);
    expect(procedure.calls.length - before).toBe(1);
  });

  it('TC-INT-04: Quy trình không phản hồi: giữ Chờ duyệt, worker thử lại theo lease và tạo đúng một phiên', async () => {
    const draft = await draftQuote(12);
    procedure.available = false;
    try {
      const submitted = await quotes.submit(nv1, draft.id, 1, { revision: draft.version.revision });
      expect(submitted).toMatchObject({ status: 'PENDING', procedure: { status: 'FAILED', instanceId: null } });
    } finally {
      procedure.available = true;
    }
    const [link] = await linksOf(draft.id);
    expect(link.attempts).toBe(1);
    const created = procedure.byKey.size;
    await links.sync(tenantId);
    await links.sync(tenantId);
    const [after] = await linksOf(draft.id);
    expect(after).toMatchObject({ status: 'RUNNING', attempts: 2 });
    expect(procedure.byKey.size).toBe(created + 1);
  });

  it('duyệt trực tiếp: báo cấp trên; không có quyền duyệt thì bị chặn; TN duyệt được', async () => {
    await settings.saveBinding(admin, 'QUOTE', { mode: 'DIRECT' });
    const draft = await draftQuote(12);
    const pending = await quotes.submit(nv1, draft.id, 1, { revision: draft.version.revision });
    expect(pending).toMatchObject({ status: 'PENDING', procedure: null });
    const requested = (await events(draft.id)).find((row) => row.event_type === CRM_QUOTE_APPROVAL_REQUESTED);
    expect(requested?.payload.payload).toMatchObject({ mode: 'DIRECT', recipientUserIds: [TN] });
    await expect(quotes.approve(nv1, draft.id, 1, { revision: pending.version.revision })).rejects.toMatchObject({ statusCode: 403 });
    const approved = await quotes.approve(tn, draft.id, 1, { revision: pending.version.revision });
    expect(approved).toMatchObject({ status: 'APPROVED', version: { approvedBy: TN } });
  });

  it('TC-QUO-09/10: job hết hạn chuyển Hết hạn, người làm là hệ thống; báo giá hết hạn không chốt được', async () => {
    const draft = await draftQuote();
    const approved = await quotes.submit(nv1, draft.id, 1, { revision: draft.version.revision });
    const sent = await quotes.send(nv1, draft.id, 1, { revision: approved.version.revision });
    expect(sent.status).toBe('SENT');
    await handle.pool.query(
      `UPDATE crm_schema.quote_versions SET valid_until = current_date - 1 WHERE quote_id = $1;`,
      [draft.id],
    );
    await expect(quotes.accept(nv1, draft.id, 1, { revision: sent.version.revision })).rejects.toMatchObject({
      statusCode: 409,
      message: 'Báo giá đã hết hạn.',
    });
    const store = new PostgresQuoteStore(handle.database);
    const today = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
    expect(await store.expireDue(tenantId, today, 100)).toBeGreaterThanOrEqual(1);
    const expired = await quotes.get(nv1, draft.id);
    expect(expired.status).toBe('EXPIRED');
    expect(expired.history[0]).toMatchObject({ action: 'expire', actorId: null, toStatus: 'EXPIRED' });
    expect((await events(draft.id)).map((row) => row.event_type)).toContain(CRM_QUOTE_EXPIRED);
    await expect(quotes.accept(nv1, draft.id, 1, { revision: expired.version.revision })).rejects.toMatchObject({
      statusCode: 409,
      message: 'Báo giá đã hết hạn.',
    });
    // Chạy lại không đổi gì.
    expect(await store.expireDue(tenantId, today, 100)).toBe(0);
  });

  it('TC-OPP-08: sang Báo giá tạo đúng một nháp; Thắng cần báo giá khách chấp nhận', async () => {
    const opportunity = await opportunities.create(nv1, { customerId, name: 'Dự án báo giá' });
    for (const stage of ['CONTACTED', 'DISCOVERY', 'QUOTING', 'DISCOVERY', 'QUOTING', 'NEGOTIATION'] as const) {
      await opportunities.changeStage(nv1, opportunity.id, { stage });
    }
    const page = await quotes.list(nv1, { opportunityId: opportunity.id });
    expect(page.items).toEqual([expect.objectContaining({ status: 'DRAFT', opportunityId: opportunity.id, ownerUserId: NV1 })]);

    await expect(opportunities.changeStage(nv1, opportunity.id, { stage: 'WON' })).rejects.toMatchObject({
      statusCode: 409,
      code: 'ACCEPTED_QUOTE_REQUIRED',
    });

    const quoteId = page.items[0].id;
    // Báo giá tự tạo khi sang giai đoạn Báo giá chưa có bảng giá: chọn trước khi thêm dòng.
    const auto = await quotes.get(nv1, quoteId);
    expect(auto.version.priceListId).toBeNull();
    await expect(
      quotes.addLine(nv1, quoteId, 1, { revision: auto.version.revision, materialId: CAP, quantity: 1 }),
    ).rejects.toMatchObject({ code: 'PRICE_LIST_REQUIRED' });
    const chosen = await quotes.updateVersion(nv1, quoteId, 1, { revision: auto.version.revision, priceListId });
    expect(chosen.version).toMatchObject({ priceListId, priceListCode: 'BG-CHUAN', priceListName: 'Bảng giá chuẩn', priceListStatus: 'ACTIVE' });
    let detail = await quotes.addLine(nv1, quoteId, 1, { revision: chosen.version.revision, materialId: CAP, quantity: 1 });
    detail = await quotes.submit(nv1, quoteId, 1, { revision: detail.version.revision });
    detail = await quotes.send(nv1, quoteId, 1, { revision: detail.version.revision });
    detail = await quotes.accept(nv1, quoteId, 1, { revision: detail.version.revision });
    expect(detail).toMatchObject({ status: 'ACCEPTED', acceptedVersion: 1 });
    await expect(opportunities.changeStage(nv1, opportunity.id, { stage: 'WON' })).resolves.toMatchObject({ stage: 'WON' });

    const entries = await timeline.list(nv1, customerId, {});
    expect(entries.items.some((entry) => entry.kind === 'quote' && entry.quoteId === quoteId && entry.action === 'accept')).toBe(true);
  });

  it('Quy trình hỏi thu hồi: cho phép khi chưa chuyển hợp đồng, chặn khi đã chuyển', async () => {
    await settings.saveBinding(admin, 'QUOTE', { mode: 'PROCEDURE', procedureDefinitionId: procedure.definition.id });
    const draft = await draftQuote(12);
    await quotes.submit(nv1, draft.id, 1, { revision: draft.version.revision });
    const [link] = await linksOf(draft.id);
    const store = new PostgresQuoteStore(handle.database);
    await expect(store.reversalCheck(tenantId, link.instance_id)).resolves.toEqual({ allowed: true });
    await handle.pool.query(`UPDATE crm_schema.quotes SET converted_at = now() WHERE id = $1`, [draft.id]);
    await expect(store.reversalCheck(tenantId, link.instance_id)).resolves.toMatchObject({ allowed: false });
    await expect(store.reversalCheck(tenantId, link.id)).resolves.toMatchObject({ allowed: false });
  });

  it('cấu hình: gắn quy trình chưa công bố bị từ chối; ngưỡng chỉ quản trị bán hàng sửa', async () => {
    await expect(settings.saveBinding(admin, 'QUOTE', { mode: 'PROCEDURE', procedureDefinitionId: randomUUID() })).rejects.toThrow();
    await expect(settings.saveApprovalSettings(nv1, { roleLimits: { staff: 7 }, minMarginPercent: 10 })).rejects.toMatchObject({
      statusCode: 403,
    });
    await expect(
      settings.saveApprovalSettings(admin, { roleLimits: { staff: 7, teamLead: 15, manager: null }, minMarginPercent: 8 }),
    ).resolves.toEqual({ roleLimits: { staff: 7, teamLead: 15, manager: null }, minMarginPercent: 8, requireApprovalForFreeLines: false });
  });

  it('TC-INT-03 (T3-19): Quy trình thu hồi phiên đã duyệt: báo giá chưa chuyển hợp đồng về Từ chối duyệt, nhận lặp bỏ qua', async () => {
    await settings.saveBinding(admin, 'QUOTE', { mode: 'PROCEDURE', procedureDefinitionId: procedure.definition.id });
    const draft = await draftQuote(12);
    await quotes.submit(nv1, draft.id, 1, { revision: draft.version.revision });
    const [link] = await linksOf(draft.id);
    // Chưa áp kết quả thì thu hồi không làm gì.
    const reversed = { sourceType: 'crm_quote', sourceId: link.id, instanceId: link.instance_id, reason: 'Duyệt nhầm', reversedBy: TN };
    await expect(applyQuoteProcedureReversed(handle.database, tenantId, reversed)).resolves.toBe('ignored');
    await applyQuoteProcedureResult(handle.database, tenantId, { sourceType: 'crm_quote', sourceId: link.id, instanceId: link.instance_id, status: 'completed', actorId: TN });
    const approved = await quotes.get(nv1, draft.id);
    await quotes.send(nv1, draft.id, 1, { revision: approved.version.revision });
    await expect(applyQuoteProcedureReversed(handle.database, tenantId, reversed)).resolves.toBe('applied');
    await expect(applyQuoteProcedureReversed(handle.database, tenantId, reversed)).resolves.toBe('ignored');
    const detail = await quotes.get(nv1, draft.id);
    expect(detail).toMatchObject({ status: 'REJECTED', version: { status: 'REJECTED', decisionReason: 'Quy trình đã thu hồi: Duyệt nhầm' } });
    expect(detail.history[0]).toMatchObject({ action: 'procedure-reversed', actorId: TN, fromStatus: 'SENT', toStatus: 'REJECTED' });

    // Đã chuyển hợp đồng: không đổi (reversal-check đã chặn từ trước).
    const converted = await draftQuote(12);
    await quotes.submit(nv1, converted.id, 1, { revision: converted.version.revision });
    const [other] = await linksOf(converted.id);
    await applyQuoteProcedureResult(handle.database, tenantId, { sourceType: 'crm_quote', sourceId: other.id, status: 'completed' });
    await handle.pool.query(`UPDATE crm_schema.quotes SET converted_at = now() WHERE id = $1`, [converted.id]);
    await expect(applyQuoteProcedureReversed(handle.database, tenantId, { sourceType: 'crm_quote', sourceId: other.id })).resolves.toBe('ignored');
    expect((await quotes.get(nv1, converted.id)).status).toBe('APPROVED');
  });

  it('TC-INT-04 (T3-20): lỡ mất sự kiện kết quả: job hỏi Quy trình phiên chạy lâu rồi áp như consumer', async () => {
    await settings.saveBinding(admin, 'QUOTE', { mode: 'PROCEDURE', procedureDefinitionId: procedure.definition.id });
    const done = await draftQuote(12);
    await quotes.submit(nv1, done.id, 1, { revision: done.version.revision });
    const running = await draftQuote(12);
    await quotes.submit(nv1, running.id, 1, { revision: running.version.revision });
    const [doneLink] = await linksOf(done.id);
    const [runningLink] = await linksOf(running.id);
    const asked: string[][] = [];
    const reader = {
      instanceStatuses: async (_tenantId: string, ids: readonly string[]): Promise<ProcedureInstanceState[]> => {
        asked.push([...ids]);
        return ids.map((id) => ({ instanceId: id, instanceCode: 'HS-X', status: id === doneLink.instance_id ? 'rejected' : 'running', lastActorId: TN }));
      },
    };
    // Mới chạy: chưa hỏi.
    expect(await reconcileRunningLinks(handle.database, reader, tenantId)).toEqual([]);
    expect(asked).toEqual([]);
    await handle.pool.query(`UPDATE crm_schema.procedure_links SET updated_at = now() - interval '10 minutes' WHERE id = ANY($1::uuid[])`, [[doneLink.id, runningLink.id]]);
    const finished = await reconcileRunningLinks(handle.database, reader, tenantId);
    expect(asked[0]).toEqual(expect.arrayContaining([doneLink.instance_id, runningLink.instance_id]));
    expect(finished).toEqual([expect.objectContaining({ sourceType: 'crm_quote', sourceId: doneLink.id, status: 'rejected', actorId: TN })]);
    for (const event of finished) await applyQuoteProcedureResult(handle.database, tenantId, event);
    expect((await quotes.get(nv1, done.id)).version.status).toBe('REJECTED');
    expect((await quotes.get(nv1, running.id)).status).toBe('PENDING');
    // Phiên còn chạy được đẩy mốc, lượt sau chưa hỏi lại.
    expect(await reconcileRunningLinks(handle.database, reader, tenantId)).toEqual([]);
    expect(asked).toHaveLength(1);
  });

  describe('hoàn tác phản hồi của khách', () => {
    /** Báo giá đã gửi khách, gắn cơ hội nếu có. */
    async function sentQuote(opportunityId?: string) {
      const created = await quotes.create(nv1, { customerId, priceListId, ...(opportunityId ? { opportunityId } : {}) });
      let detail = await quotes.addLine(nv1, created.id, 1, { revision: created.version.revision, materialId: CAP, quantity: 1 });
      detail = await quotes.submit(nv1, created.id, 1, { revision: detail.version.revision });
      return quotes.send(nv1, created.id, 1, { revision: detail.version.revision });
    }
    const versionRow = async (id: string) =>
      (await handle.pool.query(`SELECT sent_at, responded_at, layout_snapshot, seller_logo_snapshot, decision_reason FROM crm_schema.quote_versions WHERE quote_id = $1`, [id])).rows[0];

    it('BE-01/02/11: chấp nhận nhầm về Gửi khách, giữ ngày gửi và bản chụp; thiếu lý do thì 400', async () => {
      const sent = await sentQuote();
      const before = await versionRow(sent.id);
      const accepted = await quotes.accept(nv1, sent.id, 1, { revision: sent.version.revision });
      await expect(quotes.reopen(nv1, sent.id, 1, { revision: accepted.version.revision, reason: ' ' })).rejects.toMatchObject({ statusCode: 400 });
      await expect(quotes.send(nv1, sent.id, 1, { revision: accepted.version.revision })).rejects.toMatchObject({ statusCode: 409 });

      const reopened = await quotes.reopen(nv1, sent.id, 1, { revision: accepted.version.revision, reason: 'Bấm nhầm' });
      expect(reopened).toMatchObject({ status: 'SENT', acceptedVersion: null, version: { status: 'SENT', respondedAt: null } });
      expect(reopened.history[0]).toMatchObject({ action: 'reopen', fromStatus: 'ACCEPTED', toStatus: 'SENT', reason: 'Bấm nhầm', actorId: NV1 });
      expect(await versionRow(sent.id)).toEqual(before);
      // Chấp nhận lại được như thường.
      await expect(quotes.accept(nv1, sent.id, 1, { revision: reopened.version.revision })).resolves.toMatchObject({ status: 'ACCEPTED', acceptedVersion: 1 });
    });

    it('BE-08: khách từ chối nhầm cũng hoàn tác được, xoá lý do từ chối', async () => {
      const sent = await sentQuote();
      const declined = await quotes.decline(nv1, sent.id, 1, { revision: sent.version.revision, reason: 'Giá cao' });
      const reopened = await quotes.reopen(nv1, sent.id, 1, { revision: declined.version.revision, reason: 'Bấm nhầm' });
      expect(reopened.version).toMatchObject({ status: 'SENT', decisionReason: null, respondedAt: null });
    });

    it('BE-03/05/10: đã chuyển hợp đồng, phiếu Testinghub đã chốt, không có quyền thì chặn', async () => {
      const sent = await sentQuote();
      const accepted = await quotes.accept(nv1, sent.id, 1, { revision: sent.version.revision });
      const request = { revision: accepted.version.revision, reason: 'Bấm nhầm' };
      await expect(quotes.reopen(actor(NV1, { canWriteQuote: false }), sent.id, 1, request)).rejects.toMatchObject({ statusCode: 403 });
      await handle.pool.query(`UPDATE crm_schema.quotes SET converted_at = now() WHERE id = $1`, [sent.id]);
      await expect(quotes.reopen(nv1, sent.id, 1, request)).rejects.toMatchObject({ code: 'QUOTE_CONVERTED' });
      await handle.pool.query(`UPDATE crm_schema.quotes SET converted_at = NULL, external_system = 'testinghub', external_id = 'X1', external_origin = 'ERP', external_status = 'confirmed' WHERE id = $1`, [sent.id]);
      await expect(quotes.reopen(nv1, sent.id, 1, request)).rejects.toMatchObject({ code: 'QUOTE_REOPEN_EXTERNAL' });
      expect((await quotes.get(nv1, sent.id)).status).toBe('ACCEPTED');
    });

    it('BE-06/09: cơ hội đã Thắng hoặc đã Thua thì chặn', async () => {
      const won = await opportunities.create(nv1, { customerId, name: 'Cơ hội thắng' });
      for (const stage of ['CONTACTED', 'DISCOVERY', 'QUOTING', 'NEGOTIATION'] as const) await opportunities.changeStage(nv1, won.id, { stage });
      const sent = await sentQuote(won.id);
      const accepted = await quotes.accept(nv1, sent.id, 1, { revision: sent.version.revision });
      await opportunities.changeStage(nv1, won.id, { stage: 'WON' });
      await expect(quotes.reopen(nv1, sent.id, 1, { revision: accepted.version.revision, reason: 'Nhầm' })).rejects.toMatchObject({ code: 'QUOTE_REOPEN_OPPORTUNITY_WON' });

      const lost = await opportunities.create(nv1, { customerId, name: 'Cơ hội thua' });
      const open = await sentQuote(lost.id);
      await opportunities.changeStage(nv1, lost.id, { stage: 'LOST', reason: 'Khách chọn đối thủ' });
      const closed = await quotes.get(nv1, open.id);
      expect(closed.status).toBe('DECLINED');
      await expect(quotes.reopen(nv1, open.id, 1, { revision: closed.version.revision, reason: 'Nhầm' })).rejects.toMatchObject({ code: 'QUOTE_REOPEN_OPPORTUNITY_LOST' });
    });
  });

  it('TC-SM-04, TC-OPP-05 (T3-21): cơ hội chuyển Thua: mọi báo giá chưa kết thúc sang Khách từ chối, phiên Quy trình đóng', async () => {
    await settings.saveBinding(admin, 'QUOTE', { mode: 'PROCEDURE', procedureDefinitionId: procedure.definition.id });
    const opportunity = await opportunities.create(nv1, { customerId, name: 'Dự án thua' });
    for (const stage of ['CONTACTED', 'DISCOVERY', 'QUOTING'] as const) await opportunities.changeStage(nv1, opportunity.id, { stage });
    const [draftId] = (await quotes.list(nv1, { opportunityId: opportunity.id })).items.map((item) => item.id);
    // Báo giá thứ hai của cơ hội đang Chờ duyệt qua Quy trình; thứ ba đã Khách chấp nhận thì giữ nguyên.
    const pendingQuote = await quotes.create(nv1, { customerId, opportunityId: opportunity.id, priceListId });
    const withLine = await quotes.addLine(nv1, pendingQuote.id, 1, { revision: pendingQuote.version.revision, materialId: CAP, quantity: 10, overrideDiscountPercent: 12 });
    await quotes.submit(nv1, pendingQuote.id, 1, { revision: withLine.version.revision });
    const acceptedQuote = await quotes.create(nv1, { customerId, opportunityId: opportunity.id, priceListId });
    let accepted = await quotes.addLine(nv1, acceptedQuote.id, 1, { revision: acceptedQuote.version.revision, materialId: CAP, quantity: 1 });
    accepted = await quotes.submit(nv1, acceptedQuote.id, 1, { revision: accepted.version.revision });
    accepted = await quotes.send(nv1, acceptedQuote.id, 1, { revision: accepted.version.revision });
    await quotes.accept(nv1, acceptedQuote.id, 1, { revision: accepted.version.revision });

    await opportunities.changeStage(nv1, opportunity.id, { stage: 'LOST', reason: 'Khách chọn đối thủ' });
    for (const id of [draftId, pendingQuote.id]) {
      const detail = await quotes.get(nv1, id);
      expect(detail).toMatchObject({ status: 'DECLINED', version: { status: 'DECLINED', decisionReason: 'Cơ hội đã thua' } });
      expect(detail.history[0]).toMatchObject({ action: 'decline', toStatus: 'DECLINED', reason: 'Cơ hội đã thua', actorId: NV1 });
    }
    expect((await quotes.get(nv1, acceptedQuote.id)).status).toBe('ACCEPTED');
    const [link] = await linksOf(pendingQuote.id);
    expect(link).toMatchObject({ status: 'CLOSED', result_reason: 'Cơ hội đã thua' });
    // Kết quả Quy trình đến sau bị bỏ qua.
    await expect(
      applyQuoteProcedureResult(handle.database, tenantId, { sourceType: 'crm_quote', sourceId: link.id, status: 'completed' }),
    ).resolves.toBe('ignored');
    expect((await quotes.get(nv1, pendingQuote.id)).status).toBe('DECLINED');
  });

  // -------------------------------------------------------------------------
  // Phase 3: bản chụp bố cục khi gửi (P3C1-07), chèn dòng tại vị trí (P3C1-08)
  // -------------------------------------------------------------------------

  describe('bản chụp bố cục khi gửi khách', () => {
    const form = () => new QuoteFormService(new PostgresQuoteFormStore(handle.database));
    const titled = (title: string): QuoteLayout => {
      const layout = defaultQuoteLayout();
      return { ...layout, blocks: layout.blocks.map((block) => (block.type === 'title' ? { ...block, text: title } : block)) };
    };
    let withLayout: string;
    let withoutLayout: string;

    beforeAll(async () => {
      withLayout = (await form().createTemplate(admin, { name: 'P3 mẫu có bố cục', discountMode: 'LINE', taxMode: 'LINE' })).id;
      withoutLayout = (await form().createTemplate(admin, { name: 'P3 mẫu chưa bố cục', discountMode: 'LINE', taxMode: 'LINE' })).id;
      await form().saveLayout(admin, withLayout, { layout: titled('BÁO GIÁ V1') });
    });

    /** Báo giá Nháp một dòng dùng mẫu cho trước (dịch vụ của suite này không có kho mẫu nên gán thẳng trong DB). */
    async function draftWith(templateId: string) {
      const draft = await draftQuote();
      await handle.pool.query(`UPDATE crm_schema.quote_versions SET template_id = $2 WHERE quote_id = $1`, [draft.id, templateId]);
      return quotes.get(nv1, draft.id);
    }
    async function sentWith(templateId: string) {
      const draft = await draftWith(templateId);
      const approved = await quotes.submit(nv1, draft.id, 1, { revision: draft.version.revision });
      return quotes.send(nv1, draft.id, 1, { revision: approved.version.revision });
    }
    const titleOf = (layout: QuoteLayout | null) => layout?.blocks.find((block) => block.type === 'title');

    it('TC-TL-20/21: gửi khách chụp bố cục của mẫu cùng lúc với sent_at; mẫu chưa có bố cục thì rỗng, gửi vẫn thành công', async () => {
      const draft = await draftWith(withLayout);
      expect(draft.version.layoutSnapshot).toBeNull();
      const approved = await quotes.submit(nv1, draft.id, 1, { revision: draft.version.revision });
      // Trình duyệt, duyệt: chưa chụp.
      expect(approved.version.layoutSnapshot).toBeNull();
      const sent = await quotes.send(nv1, draft.id, 1, { revision: approved.version.revision });
      expect(sent.version.sentAt).not.toBeNull();
      expect(sent.version.layoutSnapshot).toEqual(titled('BÁO GIÁ V1'));

      const none = await sentWith(withoutLayout);
      expect(none).toMatchObject({ status: 'SENT', version: { layoutSnapshot: null } });
      expect(none.version.sentAt).not.toBeNull();
    });

    it('TC-TL-22/23/25: sửa mẫu sau khi gửi không đổi bản đã gửi; phiên bản mới bắt đầu rỗng, gửi lại thì chụp lại; chuyển khác không chụp', async () => {
      const sent = await sentWith(withLayout);
      const draft = await draftWith(withLayout);
      await form().saveLayout(admin, withLayout, { layout: titled('BÁO GIÁ V2') });
      expect(titleOf((await quotes.get(nv1, sent.id)).version.layoutSnapshot)).toMatchObject({ text: 'BÁO GIÁ V1' });
      // Báo giá Nháp chưa có bản chụp: giao diện dùng bố cục hiện tại của mẫu (V2).
      expect((await quotes.get(nv1, draft.id)).version.layoutSnapshot).toBeNull();

      const v2 = await quotes.revise(nv1, sent.id, 1, { revision: sent.version.revision });
      expect(v2.version).toMatchObject({ versionNo: 2, status: 'DRAFT', layoutSnapshot: null });
      // Phiên bản 1 Đã thay thế: giữ bản chụp cũ.
      const v1 = await quotes.get(nv1, sent.id, '1');
      expect(v1.version.status).toBe('SUPERSEDED');
      expect(titleOf(v1.version.layoutSnapshot)).toMatchObject({ text: 'BÁO GIÁ V1' });
      const approved = await quotes.submit(nv1, sent.id, 2, { revision: v2.version.revision });
      const resent = await quotes.send(nv1, sent.id, 2, { revision: approved.version.revision });
      expect(titleOf(resent.version.layoutSnapshot)).toMatchObject({ text: 'BÁO GIÁ V2' });

      // Sửa mẫu lần nữa rồi khách chấp nhận / từ chối / hết hạn: bản chụp không đổi.
      await form().saveLayout(admin, withLayout, { layout: titled('BÁO GIÁ V3') });
      const accepted = await quotes.accept(nv1, sent.id, 2, { revision: resent.version.revision });
      expect(accepted.version.status).toBe('ACCEPTED');
      expect(titleOf(accepted.version.layoutSnapshot)).toMatchObject({ text: 'BÁO GIÁ V2' });

      const declinedSource = await sentWith(withLayout);
      const declined = await quotes.decline(nv1, declinedSource.id, 1, { revision: declinedSource.version.revision, reason: 'Giá cao' });
      expect(declined.version.status).toBe('DECLINED');
      expect(titleOf(declined.version.layoutSnapshot)).toMatchObject({ text: 'BÁO GIÁ V3' });

      const expiring = await sentWith(withLayout);
      await form().saveLayout(admin, withLayout, { layout: titled('BÁO GIÁ V4') });
      await handle.pool.query(`UPDATE crm_schema.quote_versions SET valid_until = current_date - 1 WHERE quote_id = $1`, [expiring.id]);
      const today = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
      await new PostgresQuoteStore(handle.database).expireDue(tenantId, today, 100);
      const expired = await quotes.get(nv1, expiring.id);
      expect(expired.version.status).toBe('EXPIRED');
      expect(titleOf(expired.version.layoutSnapshot)).toMatchObject({ text: 'BÁO GIÁ V3' });
    });

    it('TC-TL-24: bản chụp sai cấu trúc trả rỗng kèm cảnh báo; lỗi trong transaction gửi thì trạng thái và bản chụp cùng giữ nguyên', async () => {
      const sent = await sentWith(withLayout);
      await handle.pool.query(`UPDATE crm_schema.quote_versions SET layout_snapshot = $2::jsonb WHERE quote_id = $1`, [
        sent.id,
        JSON.stringify({ version: 1, blocks: 'không phải danh sách' }),
      ]);
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      try {
        const loaded = await quotes.get(nv1, sent.id);
        expect(loaded.status).toBe('SENT');
        expect(loaded.version.layoutSnapshot).toBeNull();
        expect(warn).toHaveBeenCalledWith(expect.stringContaining(`quote_versions ${loaded.version.id}`));
      } finally {
        warn.mockRestore();
      }

      // Lỗi giả lập ngay sau khi đổi trạng thái (lúc ghi nhật ký gửi khách): cả transaction rollback.
      const draft = await draftWith(withLayout);
      const approved = await quotes.submit(nv1, draft.id, 1, { revision: draft.version.revision });
      await handle.pool.query(`
        CREATE OR REPLACE FUNCTION crm_schema.p3_fail_send() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF NEW.to_status = 'SENT' AND NEW.entity_id = '${draft.id}'::uuid THEN
            RAISE EXCEPTION 'p3 giả lập lỗi khi gửi';
          END IF;
          RETURN NEW;
        END $$;
        CREATE TRIGGER p3_fail_send BEFORE INSERT ON crm_schema.audit_log FOR EACH ROW EXECUTE FUNCTION crm_schema.p3_fail_send();`);
      try {
        await expect(quotes.send(nv1, draft.id, 1, { revision: approved.version.revision })).rejects.toThrow('p3 giả lập lỗi khi gửi');
      } finally {
        await handle.pool.query(`DROP TRIGGER IF EXISTS p3_fail_send ON crm_schema.audit_log; DROP FUNCTION IF EXISTS crm_schema.p3_fail_send();`);
      }
      const after = await handle.pool.query<{ status: string; sent_at: Date | null; layout_snapshot: unknown }>(
        `SELECT status, sent_at, layout_snapshot FROM crm_schema.quote_versions WHERE quote_id = $1`,
        [draft.id],
      );
      expect(after.rows).toEqual([{ status: 'APPROVED', sent_at: null, layout_snapshot: null }]);
    });
  });

  describe('chèn dòng tại vị trí (beforeLineNo)', () => {
    /** Báo giá Nháp 3 dòng: cáp × 10, bảo trì × 1, cáp × 3. */
    async function threeLines() {
      const draft = await draftQuote();
      return quotes.addLines(nv1, draft.id, 1, {
        revision: draft.version.revision,
        lines: [{ materialId: BT, quantity: 1 }, { materialId: CAP, quantity: 3 }],
      });
    }
    const order = (lines: readonly { lineNo: number; quantity: number }[]) => lines.map((line) => [line.lineNo, line.quantity]);

    it('TC-QW-14: chèn 2 mặt hàng trước dòng 2: thành dòng 2, 3; dòng cũ dời xuống 4, 5; số TT liên tục', async () => {
      const draft = await threeLines();
      expect(order(draft.version.lines)).toEqual([[1, 10], [2, 1], [3, 3]]);
      const inserted = await quotes.addLines(nv1, draft.id, 1, {
        revision: draft.version.revision,
        beforeLineNo: 2,
        lines: [{ materialId: BT, quantity: 7 }, { materialId: CAP, quantity: 8 }],
      });
      expect(order(inserted.version.lines)).toEqual([[1, 10], [2, 7], [3, 8], [4, 1], [5, 3]]);
      expect(inserted.version.revision).toBe(draft.version.revision + 1);
      // Dòng cũ giữ id (chỉ đổi số thứ tự).
      expect(inserted.version.lines[3].id).toBe(draft.version.lines[1].id);
      // Lịch sử như thêm dòng hiện có: không thêm mục nào.
      expect(inserted.history).toHaveLength(draft.history.length);
    });

    it('TC-QW-15: chèn trước dòng 1; vị trí 0 và 99 là 400 LINE_POSITION_INVALID; hai người cùng revision: người sau 409, không trùng line_no', async () => {
      const draft = await threeLines();
      const first = await quotes.addLines(nv1, draft.id, 1, {
        revision: draft.version.revision,
        beforeLineNo: 1,
        lines: [{ materialId: BT, quantity: 9 }],
      });
      expect(order(first.version.lines)).toEqual([[1, 9], [2, 10], [3, 1], [4, 3]]);
      for (const beforeLineNo of [0, 99]) {
        await expect(
          quotes.addLines(nv1, draft.id, 1, { revision: first.version.revision, beforeLineNo, lines: [{ materialId: BT, quantity: 1 }] }),
        ).rejects.toMatchObject({ statusCode: 400, code: 'LINE_POSITION_INVALID', message: expect.stringContaining(`dòng số ${beforeLineNo}`) });
      }
      const results = await Promise.allSettled(
        [5, 6].map((quantity) =>
          quotes.addLines(nv1, draft.id, 1, { revision: first.version.revision, beforeLineNo: 2, lines: [{ materialId: BT, quantity }] }),
        ),
      );
      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      const rejected = results.find((result) => result.status === 'rejected') as PromiseRejectedResult;
      expect(rejected.reason).toMatchObject({ statusCode: 409, code: 'STALE_VERSION' });
      const rows = await handle.pool.query<{ line_no: number }>(
        `SELECT l.line_no FROM crm_schema.quote_lines l JOIN crm_schema.quote_versions v ON v.id = l.version_id
          WHERE v.quote_id = $1 ORDER BY l.line_no`,
        [draft.id],
      );
      expect(rows.rows.map((row) => row.line_no)).toEqual([1, 2, 3, 4, 5]);
    });

    it('không truyền beforeLineNo: thêm cuối như cũ; lỗi tính giá của dòng chèn quy về số dòng của lô', async () => {
      const draft = await threeLines();
      const appended = await quotes.addLines(nv1, draft.id, 1, { revision: draft.version.revision, lines: [{ materialId: BT, quantity: 4 }] });
      expect(order(appended.version.lines)).toEqual([[1, 10], [2, 1], [3, 3], [4, 4]]);
      const noPrice = await quotes
        .addLines(nv1, draft.id, 1, {
          revision: appended.version.revision,
          beforeLineNo: 2,
          lines: [{ materialId: BT, quantity: 1 }, { materialId: NOPRICE, quantity: 1 }],
        })
        .catch((error: unknown) => error);
      expect(noPrice).toMatchObject({
        statusCode: 400,
        code: 'LINES_INVALID',
        details: { errors: [expect.objectContaining({ line: 2, code: 'PRICE_NOT_FOUND' })] },
      });
      expect((await quotes.get(nv1, draft.id)).version.lines).toHaveLength(4);
    });
  });
});
