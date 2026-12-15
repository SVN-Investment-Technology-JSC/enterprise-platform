import { randomUUID } from 'node:crypto';
import {
  CRM_NO_CAPABILITIES,
  type ApprovalFlowSpec,
  type ProcedureDefinitionOption,
  type SaveApprovalFlowRequest,
} from '@enterprise-platform/contracts-crm';
import { ApprovalFlowService } from './application/approval-flow.service.js';
import type { ManagedDefinitionRequest } from './application/approval-flow.port.js';
import { ApprovalProgressService } from './application/approval-progress.service.js';
import type { CrmActor } from './application/crm-actor.js';
import { CustomerService } from './application/customer.service.js';
import { CrmDataScopeService } from './application/data-scope.js';
import type { CatalogMaterial, CatalogReader } from './application/pricing-store.port.js';
import { QuoteApprovalSettingsService } from './application/quote-approval-settings.service.js';
import type { ProcedureClient, StartProcedureInstance } from './application/quote-store.port.js';
import { QuoteService } from './application/quote.service.js';
import type { ReportingLineSnapshot } from './domain/reporting-line.js';
import { createCrmTestDatabase, crmIntegrationEnabled, type CrmTestDatabaseHandle } from './crm-test-support.js';
import { seedPriceList } from './crm-test-price-lists.js';
import { PostgresApprovalFlowStore } from './infrastructure/postgres-approval-flow.store.js';
import { PostgresCustomerStore } from './infrastructure/postgres-customer.store.js';
import { PostgresDiscountPolicyStore, PostgresPricingStore } from './infrastructure/postgres-pricing.store.js';
import { PostgresOpportunityStore } from './infrastructure/postgres-opportunity.store.js';
import { PostgresQuoteSettingsStore } from './infrastructure/postgres-quote-settings.store.js';
import { PostgresQuoteStore } from './infrastructure/postgres-quote.store.js';
import { applyQuoteProcedureResult, PostgresApprovalLinks } from './infrastructure/quote-procedure-links.js';
import { DiscountPolicyService } from './application/discount-policy.service.js';
import { approvalFlowKindOfSource, loadApprovalFlowAttributes } from './infrastructure/approval-flow-attributes.js';

const integration = crmIntegrationEnabled() ? describe : describe.skip;

const CAP = randomUUID();
const NV1 = randomUUID();
const TN = randomUUID();
const FOLLOWER = randomUUID();
const APPROVER = randomUUID();
const GROUP = randomUUID();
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

class FakeCatalog implements CatalogReader {
  readonly known: CatalogMaterial[] = [
    { id: CAP, code: 'QA-KHO-CAP', name: 'Cáp đồng', unit: 'Cái', category: 'Thiết bị', kind: 'STOCK', avgCost: 800_000, totalAvailable: 70 },
  ];
  async materials(_tenantId: string, ids: readonly string[]) {
    return new Map(this.known.filter((material) => ids.includes(material.id)).map((material) => [material.id, material]));
  }
  async search() {
    return this.known;
  }
}

/** Quy trình giả: ghi lại định nghĩa được công bố và yêu cầu tạo hồ sơ. */
class FakeProcedure implements ProcedureClient {
  calls: StartProcedureInstance[] = [];
  published: ManagedDefinitionRequest[] = [];
  reject: string | null = null;
  readonly definition: ProcedureDefinitionOption = { id: randomUUID(), code: 'X', name: 'X' };
  private readonly ids = new Map<string, string>();

  async startInstance(_tenantId: string, request: StartProcedureInstance) {
    this.calls.push(request);
    return { id: randomUUID(), code: `HS${this.calls.length}` };
  }
  async publishedDefinition() {
    return this.definition;
  }
  async listPublished() {
    return [this.definition];
  }
  async createManagedDefinition(_tenantId: string, request: ManagedDefinitionRequest) {
    if (this.reject) throw new Error(this.reject);
    this.published.push(request);
    const key = `${request.ref}:${request.version}`;
    if (!this.ids.has(key)) this.ids.set(key, randomUUID());
    return { id: this.ids.get(key) as string, code: 'CODE', name: 'NAME' };
  }
}

const approver = { type: 'user' as const, id: APPROVER, label: 'Người duyệt' };
const step = (id: string, name = 'Duyệt') => ({ type: 'step' as const, id, name, approvers: [approver], mode: 'any' as const });

/** Mọi báo giá của test đi nhánh đầu nếu tổng giá trị ≥ 1 triệu; không thì duyệt thẳng (nhánh "Còn lại" không có bước). */
const SPEC: ApprovalFlowSpec = {
  nodes: [
    {
      type: 'decision',
      id: 'd1',
      branches: [
        {
          id: 'b1',
          name: 'Giá trị từ 1 triệu',
          groups: [{ id: 'g1', conditions: [{ id: 'c1', field: 'tong_gia_tri', op: 'gte', value: 1_000_000 }] }],
          steps: [step('s1')],
        },
      ],
      otherwise: [],
    },
  ],
};

integration('Bán hàng: Quy trình duyệt trong Kinh doanh (PostgreSQL)', () => {
  let handle: CrmTestDatabaseHandle;
  const tenantId = randomUUID();
  const actor = (userId: string, extra: Partial<CrmActor> = {}): CrmActor => ({
    ...CRM_NO_CAPABILITIES,
    tenantId,
    userId,
    displayName: 'Người dùng',
    canWriteOpportunity: true,
    canWriteQuote: true,
    ...extra,
  });
  const nv1 = actor(NV1);
  const manager = actor(randomUUID(), { canManage: true, canReadAll: true });
  const designer = actor(randomUUID(), {
    canReadApprovalFlow: true,
    canWriteApprovalFlow: true,
    canActivateApprovalFlow: true,
    canDeleteApprovalFlow: true,
  });

  const procedure = new FakeProcedure();
  let flows: ApprovalFlowService;
  let progress: ApprovalProgressService;
  let quotes: QuoteService;
  let settings: QuoteApprovalSettingsService;
  let settingsStore: PostgresQuoteSettingsStore;
  let links: PostgresApprovalLinks;
  let customerId: string;
  let priceListId: string;

  beforeAll(async () => {
    handle = await createCrmTestDatabase();
    const scopes = new CrmDataScopeService({ snapshot: async () => ORGANIZATION });
    const customerStore = new PostgresCustomerStore(handle.database);
    const opportunityStore = new PostgresOpportunityStore(handle.database);
    const customers = new CustomerService(customerStore, scopes);
    settingsStore = new PostgresQuoteSettingsStore(handle.database);
    settings = new QuoteApprovalSettingsService(settingsStore, procedure);
    links = new PostgresApprovalLinks(handle.database, procedure, undefined, {
      structure: async () => ({ units: [{ id: 'unit-kd', name: 'KD', parentId: null }], positions: [], memberUnits: new Map([[NV1, 'unit-kd']]), memberNodes: new Map([[NV1, ['unit-kd']]]) }),
    });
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
    );
    flows = new ApprovalFlowService(
      new PostgresApprovalFlowStore(handle.database),
      procedure,
      { people: async () => [{ userId: FOLLOWER, displayName: 'Người theo dõi' }, { userId: APPROVER, displayName: 'Người duyệt' }, { userId: NV1, displayName: 'NV1' }] },
      undefined,
      { quoteApprovalSettings: (tenant) => settingsStore.approvalSettings(tenant) },
    );
    progress = new ApprovalProgressService(
      quotes,
      { ...procedure, stepOverview: async () => undefined } as unknown as ProcedureClient,
      new PostgresApprovalFlowStore(handle.database),
    );
    priceListId = await seedPriceList(handle.pool, {
      code: 'BG-CHUAN',
      name: 'Bảng giá chuẩn',
      items: [{ materialId: CAP, materialCode: 'QA-KHO-CAP', materialName: 'Cáp đồng', unit: 'Cái', price: 1_000_000, vatRate: 10 }],
    });
    await new DiscountPolicyService(new PostgresDiscountPolicyStore(handle.database)).create(manager, {
      code: 'CK-CAP-3',
      name: 'Cáp 3%',
      percent: 3,
      validFrom: '2026-01-01',
      appliesToAllCustomers: true,
      rules: [{ criterion: 'MATERIAL', refId: CAP, refText: 'QA-KHO-CAP' }],
    });
    customerId = (await customers.create(nv1, { name: 'Công ty Luồng Duyệt', ownerUserId: NV1 })).id;
    await handle.pool.query(`INSERT INTO crm_schema.customer_groups (id, code, name) VALUES ($1, 'VIP', 'Khách VIP')`, [GROUP]);
    await handle.pool.query(`UPDATE crm_schema.customers SET group_id = $1 WHERE id = $2`, [GROUP, customerId]);
  }, 120_000);

  afterAll(async () => {
    await handle?.drop();
  }, 60_000);

  async function draftQuote(quantity = 10) {
    const created = await quotes.create(nv1, { customerId, priceListId });
    return quotes.addLine(nv1, created.id, created.currentVersion, { revision: created.version.revision, materialId: CAP, quantity });
  }
  const request = (extra: Partial<SaveApprovalFlowRequest> = {}): SaveApprovalFlowRequest => ({ kind: 'QUOTE', name: 'Duyệt báo giá', spec: SPEC, ...extra });
  const linksOf = async (quoteId: string) =>
    (await handle.pool.query(`SELECT l.* FROM crm_schema.procedure_links l JOIN crm_schema.quote_versions v ON v.id = l.source_id WHERE v.quote_id = $1`, [quoteId])).rows;
  const pauseAll = async () => {
    for (const flow of await flows.list(designer)) if (flow.status === 'ACTIVE') await flows.setStatus(designer, flow.id, 'PAUSED');
  };

  it('quyền: mỗi thao tác cần đúng quyền, quyền Quản lý bán hàng không tự bao hàm', async () => {
    await expect(flows.list(manager)).rejects.toMatchObject({ statusCode: 403 });
    await expect(flows.create(manager, request())).rejects.toMatchObject({ statusCode: 403 });
    const reader = actor(randomUUID(), { canReadApprovalFlow: true });
    await expect(flows.list(reader)).resolves.toEqual([]);
    await expect(flows.create(reader, request())).rejects.toMatchObject({ statusCode: 403 });
    const created = await flows.create(designer, request({ name: 'Quyền' }));
    await expect(flows.update(reader, created.id, request())).rejects.toMatchObject({ statusCode: 403 });
    await expect(flows.setStatus(actor(randomUUID(), { canReadApprovalFlow: true, canWriteApprovalFlow: true }), created.id, 'ACTIVE')).rejects.toMatchObject({ statusCode: 403 });
    await expect(flows.clone(reader, created.id)).rejects.toMatchObject({ statusCode: 403 });
    await expect(flows.remove(actor(randomUUID(), { canReadApprovalFlow: true, canWriteApprovalFlow: true, canActivateApprovalFlow: true }), created.id)).rejects.toMatchObject({ statusCode: 403 });
    await expect(flows.options(manager)).rejects.toMatchObject({ statusCode: 403 });
    await flows.remove(designer, created.id);
    await expect(flows.get(designer, created.id)).rejects.toMatchObject({ statusCode: 404 });
  });

  it('tạo (Tạm dừng, chưa công bố ở Quy trình), danh sách, báo thiếu sót, bỏ trường lạ', async () => {
    const created = await flows.create(designer, request({ name: 'Bản nháp', spec: { nodes: [] }, followerUserIds: [FOLLOWER, randomUUID()] }));
    expect(created).toMatchObject({ status: 'PAUSED', version: 1, kind: 'QUOTE', definitionId: null, followerUserIds: [FOLLOWER] });
    expect(created.problems).toEqual(['Sơ đồ chưa có bước nào.']);
    expect(procedure.published).toHaveLength(0);
    await expect(flows.setStatus(designer, created.id, 'ACTIVE')).rejects.toMatchObject({ statusCode: 400, code: 'FLOW_INVALID' });
    expect((await flows.list(designer, 'QUOTE')).map((flow) => flow.name)).toContain('Bản nháp');
    await expect(flows.create(designer, request({ kind: 'KHAC' as never }))).rejects.toMatchObject({ code: 'INVALID_KIND' });
    await flows.remove(designer, created.id);
  });

  it('chưa có luồng nào: giữ nguyên cách duyệt theo ngưỡng (không vượt ngưỡng thì duyệt thẳng)', async () => {
    const draft = await draftQuote();
    expect(draft.approvalFlow).toBeNull();
    const submitted = await quotes.submit(nv1, draft.id, 1, { revision: draft.version.revision });
    expect(submitted).toMatchObject({ status: 'APPROVED', procedure: null });
    expect(await linksOf(draft.id)).toEqual([]);
  });

  it('kích hoạt: biên dịch và công bố định nghĩa, một luồng Hoạt động mỗi đối tượng, cách duyệt đổi theo luồng', async () => {
    await pauseAll();
    const first = await flows.create(designer, request({ name: 'Luồng A' }));
    const second = await flows.create(designer, request({ name: 'Luồng B' }));
    const activatedA = await flows.setStatus(designer, first.id, 'ACTIVE');
    expect(activatedA).toMatchObject({ status: 'ACTIVE', definitionId: expect.any(String) });
    const published = procedure.published.at(-1);
    expect(published).toMatchObject({ source: 'crm', ref: first.id, version: 1 });
    expect((published?.definition as { gateways: unknown[] }).gateways).toHaveLength(1);

    const bindings = await settings.bindings(manager);
    expect(bindings.find((binding) => binding.kind === 'QUOTE')).toMatchObject({ mode: 'PROCEDURE', procedureDefinitionId: activatedA.definitionId, flowId: first.id, flowName: 'Luồng A' });
    expect(bindings.find((binding) => binding.kind === 'ORDER_CREDIT')).toMatchObject({ mode: 'DIRECT' });
    expect(bindings.find((binding) => binding.kind === 'ORDER_CREDIT')).not.toHaveProperty('flowId');

    await flows.setStatus(designer, second.id, 'ACTIVE');
    const list = await flows.list(designer, 'QUOTE');
    expect(list.filter((flow) => flow.status === 'ACTIVE').map((flow) => flow.name)).toEqual(['Luồng B']);
    expect((await flows.get(designer, first.id)).history.map((entry) => entry.action)).toEqual(['paused', 'activated', 'created']);
    await pauseAll();
    expect((await settings.bindings(manager)).find((binding) => binding.kind === 'QUOTE')).toMatchObject({ mode: 'DIRECT', procedureDefinitionId: null });
  });

  it('báo giá đi theo luồng Hoạt động: Chờ duyệt, hồ sơ mang giá trị điều kiện và người theo dõi', async () => {
    await pauseAll();
    const flow = await flows.create(designer, request({ name: 'Luồng chạy', followerUserIds: [FOLLOWER] }));
    const active = await flows.setStatus(designer, flow.id, 'ACTIVE');
    const draft = await draftQuote(10);
    expect(draft.approvalFlow).toMatchObject({ id: flow.id, name: 'Luồng chạy' });
    // Quản trị viên tenant trước đây duyệt thẳng; có luồng thì luồng quyết định cho mọi người.
    const before = procedure.calls.length;
    const submitted = await quotes.submit(actor(NV1, { isTenantAdmin: true }), draft.id, 1, { revision: draft.version.revision });
    expect(submitted).toMatchObject({ status: 'PENDING', procedure: { status: 'RUNNING', instanceId: expect.any(String) } });
    const [link] = await linksOf(draft.id);
    expect(link.definition_id).toBe(active.definitionId);
    const call = procedure.calls[before];
    expect(call).toMatchObject({ sourceType: 'crm_quote', observerIds: [FOLLOWER], autoCompleteInitiatorStep: true });
    expect(call.attributeValues).toMatchObject({
      'process:tong_gia_tri': { type: 'money', value: 9_700_000 + 970_000 },
      'process:gia_tri_chua_vat': { type: 'money', value: 9_700_000 },
      'process:nhom_khach_hang': { type: 'select', value: GROUP },
      'process:nguoi_phu_trach': { type: 'select', value: NV1 },
      'process:nguoi_tao': { type: 'select', value: NV1 },
      'process:ntt_unitkd': { type: 'number', value: 1 },
      'process:pht_unitkd': { type: 'number', value: 1 },
      'process:co_dong_tu_do': { type: 'boolean', value: false },
      'process:co_ghi_de_gia': { type: 'boolean', value: false },
      'process:vuot_nguong_chinh_sach': { type: 'boolean', value: false },
    });
    expect(call.attributeValues?.['process:bien_loi_nhuan']).toMatchObject({ type: 'number' });

    // Kết quả Quy trình áp như cách cũ.
    await expect(applyQuoteProcedureResult(handle.database, tenantId, { sourceType: 'crm_quote', sourceId: link.id, instanceId: link.instance_id, status: 'completed', actorId: APPROVER })).resolves.toBe('applied');
    expect(await quotes.get(nv1, draft.id)).toMatchObject({ status: 'APPROVED', version: { approvedBy: APPROVER } });
  });

  it('báo giá đang chờ duyệt theo luồng vẫn chạy khi luồng bị tạm dừng; báo giá mới quay về cách cũ', async () => {
    await pauseAll();
    const flow = await flows.create(designer, request({ name: 'Luồng tạm dừng' }));
    await flows.setStatus(designer, flow.id, 'ACTIVE');
    const draft = await draftQuote(10);
    await quotes.submit(nv1, draft.id, 1, { revision: draft.version.revision });
    await flows.setStatus(designer, flow.id, 'PAUSED');
    const [link] = await linksOf(draft.id);
    await applyQuoteProcedureResult(handle.database, tenantId, { sourceType: 'crm_quote', sourceId: link.id, instanceId: link.instance_id, status: 'rejected', reason: 'Không đủ biên' });
    expect(await quotes.get(nv1, draft.id)).toMatchObject({ status: 'REJECTED' });
    const next = await draftQuote(10);
    expect(next.approvalFlow).toBeNull();
    expect(await quotes.submit(nv1, next.id, 1, { revision: next.version.revision })).toMatchObject({ status: 'APPROVED' });
  });

  it('sửa sơ đồ luồng đang Hoạt động: cần cả quyền kích hoạt, công bố phiên bản mới; hồ sơ cũ vẫn tìm được luồng', async () => {
    await pauseAll();
    const flow = await flows.create(designer, request({ name: 'Luồng sửa', followerUserIds: [FOLLOWER] }));
    const v1 = await flows.setStatus(designer, flow.id, 'ACTIVE');
    const draft = await draftQuote(10);
    await quotes.submit(nv1, draft.id, 1, { revision: draft.version.revision });

    const writerOnly = actor(randomUUID(), { canReadApprovalFlow: true, canWriteApprovalFlow: true });
    const edited: ApprovalFlowSpec = { nodes: [step('s9', 'Duyệt mới')] };
    await expect(flows.update(writerOnly, flow.id, request({ spec: edited }))).rejects.toMatchObject({ statusCode: 403 });
    await expect(flows.update(designer, flow.id, request({ spec: edited, expectedVersion: 99 }))).rejects.toMatchObject({ statusCode: 409, code: 'FLOW_CHANGED' });
    // Đổi tên hoặc người theo dõi không cần quyền kích hoạt và không tạo phiên bản mới.
    const renamed = await flows.update(writerOnly, flow.id, request({ name: 'Luồng sửa (đổi tên)' }));
    expect(renamed).toMatchObject({ version: 1, definitionId: v1.definitionId });

    const v2 = await flows.update(designer, flow.id, request({ name: 'Luồng sửa (đổi tên)', spec: edited, expectedVersion: 1 }));
    expect(v2).toMatchObject({ version: 2, status: 'ACTIVE' });
    expect(v2.definitionId).not.toBe(v1.definitionId);
    expect(v2.previousDefinitionIds).toEqual([v1.definitionId]);
    expect(procedure.published.at(-1)).toMatchObject({ ref: flow.id, version: 2 });

    // Sơ đồ sửa dở (thiếu người duyệt) không đè luồng đang chạy.
    const broken = { nodes: [{ ...step('s8'), approvers: [] }] };
    await expect(flows.update(designer, flow.id, request({ spec: broken }))).rejects.toMatchObject({ code: 'FLOW_INVALID' });
    expect((await flows.get(designer, flow.id)).definitionId).toBe(v2.definitionId);

    // Người theo dõi của hồ sơ chạy theo bản cũ vẫn tra được qua định nghĩa cũ.
    const found = await new PostgresApprovalFlowStore(handle.database).byDefinition(tenantId, v1.definitionId as string);
    expect(found?.id).toBe(flow.id);
  });

  it('Quy trình từ chối công bố: kích hoạt thất bại, luồng giữ nguyên Tạm dừng', async () => {
    await pauseAll();
    const flow = await flows.create(designer, request({ name: 'Bị từ chối' }));
    procedure.reject = 'Bước “Duyệt” chưa được phân vai RCSI.';
    try {
      await expect(flows.setStatus(designer, flow.id, 'ACTIVE')).rejects.toThrow(/phân vai/);
    } finally {
      procedure.reject = null;
    }
    expect(await flows.get(designer, flow.id)).toMatchObject({ status: 'PAUSED', definitionId: null });
  });

  it('nhân bản (Tạm dừng, bản mới), xoá: luồng đang Hoạt động không xoá được', async () => {
    await pauseAll();
    const flow = await flows.create(designer, request({ name: 'Gốc' }));
    await flows.setStatus(designer, flow.id, 'ACTIVE');
    const copy = await flows.clone(designer, flow.id);
    expect(copy).toMatchObject({ name: 'Gốc (bản sao)', status: 'PAUSED', version: 1, definitionId: null });
    expect(copy.id).not.toBe(flow.id);
    await expect(flows.remove(designer, flow.id)).rejects.toMatchObject({ statusCode: 409, code: 'FLOW_ACTIVE' });
    await flows.remove(designer, copy.id);
    await flows.setStatus(designer, flow.id, 'PAUSED');
    await flows.remove(designer, flow.id);
  });

  it('tạo luồng mẫu từ ngưỡng duyệt hiện hành: Tạm dừng, cần chọn người thay thế trước khi kích hoạt', async () => {
    const sample = await flows.createFromCurrentPolicy(designer, 'QUOTE');
    expect(sample).toMatchObject({ status: 'PAUSED', kind: 'QUOTE', stepCount: 1 });
    expect(sample.spec.nodes[0]).toMatchObject({ type: 'decision' });
    expect(sample.problems.join(' ')).toContain('thay thế');
    await expect(flows.setStatus(designer, sample.id, 'ACTIVE')).rejects.toMatchObject({ code: 'FLOW_INVALID' });
    const fixed = JSON.parse(JSON.stringify(sample.spec).replace('"type":"manager","label":"Quản lý trực tiếp của người lập"', `"type":"manager","label":"Quản lý trực tiếp của người lập","fallback":{"type":"user","id":"${APPROVER}","label":"Người duyệt"}`));
    expect((await flows.update(designer, sample.id, request({ spec: fixed }))).problems).toEqual([]);
    await flows.remove(designer, sample.id);
  });

  it('trường điều kiện đọc từ dữ liệu: dòng tự do, ghi đè giá, nhóm khách, người phụ trách', async () => {
    const draft = await draftQuote(10);
    const withOverride = await quotes.updateLine(nv1, draft.id, 1, draft.version.lines[0].id, { revision: draft.version.revision, quantity: 10, overrideDiscountPercent: 12 });
    await quotes.submit(nv1, draft.id, 1, { revision: withOverride.version.revision });
    const version = (await handle.pool.query<{ id: string }>(`SELECT id FROM crm_schema.quote_versions WHERE quote_id = $1`, [draft.id])).rows[0];
    const values = await loadApprovalFlowAttributes(handle.database, tenantId, 'QUOTE', version.id);
    expect(values['process:co_ghi_de_gia']).toEqual({ type: 'boolean', value: true });
    expect(values['process:chiet_khau_dong_cao_nhat']).toEqual({ type: 'number', value: 12 });
    expect(values['process:vuot_nguong_chinh_sach']).toEqual({ type: 'boolean', value: true });
    expect(await loadApprovalFlowAttributes(handle.database, tenantId, 'QUOTE', randomUUID())).toEqual({});
    expect(approvalFlowKindOfSource('crm_quote')).toBe('QUOTE');
    expect(approvalFlowKindOfSource('crm_tender_plan')).toBeUndefined();
  });

  it('tiến trình duyệt: không có hồ sơ Quy trình hoặc Quy trình không trả thì rỗng, không làm hỏng màn báo giá', async () => {
    const draft = await draftQuote(10);
    expect(await progress.forQuote(nv1, draft.id)).toBeNull();
  });
});
