import { randomUUID } from 'node:crypto';
import { CRM_NO_CAPABILITIES, type ApprovalFlowSpec, type ApprovalObjectKind } from '@enterprise-platform/contracts-crm';
import { ApprovalFlowService } from './application/approval-flow.service.js';
import type { ManagedDefinitionRequest } from './application/approval-flow.port.js';
import type { CrmActor } from './application/crm-actor.js';
import { ContractService } from './application/contract.service.js';
import { CustomerService } from './application/customer.service.js';
import { CrmDataScopeService } from './application/data-scope.js';
import type { InventoryClient, IssueRequestInput, ReserveStockRequest, ReservedStock } from './application/fulfillment.port.js';
import { ObjectApprovalService } from './application/object-approval.service.js';
import { vietnamToday } from './application/pricing.service.js';
import type { CatalogMaterial, CatalogReader } from './application/pricing-store.port.js';
import type { ProcedureClient, StartProcedureInstance } from './application/quote-store.port.js';
import { CreditLimitService } from './application/credit-limit.service.js';
import { SalesOrderService } from './application/sales-order.service.js';
import { createCrmTestDatabase, crmIntegrationEnabled, type CrmTestDatabaseHandle } from './crm-test-support.js';
import { seedPriceList } from './crm-test-price-lists.js';
import { addDays } from './domain/receivables.js';
import { PostgresApprovalFlowStore } from './infrastructure/postgres-approval-flow.store.js';
import { PostgresContractStore, PostgresSalesSettingsStore } from './infrastructure/postgres-contract.store.js';
import { PostgresCreditStore } from './infrastructure/postgres-credit.store.js';
import { PostgresCustomerStore } from './infrastructure/postgres-customer.store.js';
import { PostgresIntegrationRequests } from './infrastructure/integration-requests.js';
import { applyObjectApprovalResult, PostgresObjectApprovalStore } from './infrastructure/postgres-object-approval.store.js';
import { PostgresPricingStore } from './infrastructure/postgres-pricing.store.js';
import { PostgresReceivableStore } from './infrastructure/postgres-receivable.store.js';
import { PostgresSalesOrderStore } from './infrastructure/postgres-sales-order.store.js';
import { PostgresApprovalLinks } from './infrastructure/quote-procedure-links.js';

const integration = crmIntegrationEnabled() ? describe : describe.skip;

const CAP = randomUUID();
const NV = randomUUID();
const APPROVER = randomUUID();
const GROUP = randomUUID();
const UNIT = randomUUID();
const POSITION = randomUUID();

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

class FakeInventory implements InventoryClient {
  readonly reservations = new Map<string, ReservedStock>();
  async reserve(_tenantId: string, request: ReserveStockRequest): Promise<ReservedStock> {
    const created = this.reservations.get(request.idempotencyKey) ?? { reservationId: randomUUID(), reservationCode: `GH${this.reservations.size + 1}`, status: 'RESERVED', expiresAt: request.expiresAt };
    this.reservations.set(request.idempotencyKey, created);
    return created;
  }
  async release(): Promise<void> {
    return undefined;
  }
  async createIssueRequest(_tenantId: string, input: IssueRequestInput) {
    return { documentId: randomUUID(), documentCode: `PX-${input.idempotencyKey.slice(-4)}`, status: 'DRAFT' };
  }
  async cancelIssueRequest(_tenantId: string, input: { readonly documentId: string }) {
    return { documentId: input.documentId, documentCode: 'PX', status: 'CANCELLED' };
  }
  async createIssueReturn() {
    return { documentId: randomUUID(), documentCode: 'PN', status: 'DRAFT' };
  }
  async issueRequestStatuses() {
    return [];
  }
}

class FakeProcedure implements ProcedureClient {
  calls: StartProcedureInstance[] = [];
  cancelled: string[] = [];
  published: ManagedDefinitionRequest[] = [];
  private readonly ids = new Map<string, string>();
  async startInstance(_tenantId: string, request: StartProcedureInstance) {
    this.calls.push(request);
    return { id: randomUUID(), code: `HS${this.calls.length}` };
  }
  async publishedDefinition() {
    return { id: 'x', code: 'x', name: 'x' };
  }
  async listPublished() {
    return [];
  }
  async cancelInstance(_tenantId: string, instanceId: string) {
    this.cancelled.push(instanceId);
    return 'cancelled' as const;
  }
  async createManagedDefinition(_tenantId: string, request: ManagedDefinitionRequest) {
    this.published.push(request);
    const key = `${request.ref}:${request.version}`;
    if (!this.ids.has(key)) this.ids.set(key, randomUUID());
    return { id: this.ids.get(key) as string, code: 'C', name: 'N' };
  }
}

const approver = { type: 'user' as const, id: APPROVER, label: 'Người duyệt' };
const step = (id: string) => ({ type: 'step' as const, id, name: 'Duyệt', approvers: [approver], mode: 'any' as const });

/** Hai tầng theo giá trị: dưới 1 tỷ một bước, từ 1 tỷ trở lên không bước nào (để thử nhánh rẽ nhiều tầng ở test engine); mặc định một bước. */
const spec = (field: string): ApprovalFlowSpec => ({
  nodes: [
    {
      type: 'decision',
      id: 'd1',
      branches: [
        {
          id: 'b1',
          name: 'Giá trị lớn',
          groups: [{ id: 'g1', conditions: [{ id: 'c1', field, op: 'gte', value: 1_000_000_000 }] }],
          steps: [step('s1')],
        },
      ],
      otherwise: [step('s2')],
    },
  ],
});

integration('Bán hàng: duyệt hợp đồng, đơn bán theo Quy trình duyệt (PostgreSQL)', () => {
  let handle: CrmTestDatabaseHandle;
  const tenantId = randomUUID();
  const today = vietnamToday(new Date());
  const actor = (userId: string, extra: Partial<CrmActor> = {}): CrmActor => ({
    ...CRM_NO_CAPABILITIES,
    tenantId,
    userId,
    displayName: 'Người dùng',
    canWriteOpportunity: true,
    canWriteOrder: true,
    canWriteContract: true,
    ...extra,
  });
  const nv = actor(NV);
  const reader = actor(randomUUID(), { canWriteOrder: false, canWriteContract: false, canReadAll: true });
  const designer = actor(randomUUID(), { canReadApprovalFlow: true, canWriteApprovalFlow: true, canActivateApprovalFlow: true, canDeleteApprovalFlow: true });
  const procedure = new FakeProcedure();
  let contracts: ContractService;
  let orders: SalesOrderService;
  let flows: ApprovalFlowService;
  let customerId: string;
  let priceListId: string;

  beforeAll(async () => {
    handle = await createCrmTestDatabase();
    const scopes = new CrmDataScopeService({ snapshot: async () => ({ positions: [], assignments: [] }) });
    const customerStore = new PostgresCustomerStore(handle.database);
    const contractStore = new PostgresContractStore(handle.database);
    const receivableStore = new PostgresReceivableStore(handle.database);
    const inventory = new FakeInventory();
    const dispatcher = new PostgresIntegrationRequests(handle.database, inventory, { createReceiptVoucher: async () => ({ voucherId: 'v', voucherCode: 'v', status: 'DRAFT', sourceStatus: 'OPEN' }), voucherState: async () => null, cancelReceiptVoucher: async () => null });
    const links = new PostgresApprovalLinks(handle.database, procedure, undefined, {
      structure: async () => ({
        units: [{ id: UNIT, name: 'Phòng thí nghiệm', parentId: null }],
        positions: [{ id: POSITION, name: 'Phó phòng', unitId: UNIT, unitName: 'Phòng thí nghiệm' }],
        memberUnits: new Map([[NV, UNIT]]),
        memberNodes: new Map([[NV, [UNIT]]]),
      }),
    });
    const approvals = new ObjectApprovalService(new PostgresObjectApprovalStore(handle.database), links);
    const catalog = new FakeCatalog();
    orders = new SalesOrderService(
      new PostgresSalesOrderStore(handle.database, receivableStore),
      contractStore,
      customerStore,
      new PostgresPricingStore(handle.database),
      catalog,
      scopes,
      inventory,
      new PostgresSalesSettingsStore(handle.database),
      new CreditLimitService(new PostgresCreditStore(handle.database), { start: async () => undefined }),
      dispatcher,
      undefined,
      approvals,
    );
    contracts = new ContractService(contractStore, customerStore, catalog, scopes, dispatcher, undefined, undefined, approvals);
    flows = new ApprovalFlowService(new PostgresApprovalFlowStore(handle.database), procedure, { people: async () => [{ userId: APPROVER, displayName: 'Người duyệt' }] }, undefined, {});
    priceListId = await seedPriceList(handle.pool, {
      code: 'BG-CHUAN',
      name: 'Bảng giá chuẩn',
      validFrom: '2026-01-01',
      items: [{ materialId: CAP, materialCode: 'QA-KHO-CAP', materialName: 'Cáp đồng', unit: 'Cái', price: 1_000_000, vatRate: 10 }],
    });
    const customers = new CustomerService(customerStore, scopes);
    customerId = (await customers.create(nv, { name: 'Công ty Duyệt Hợp Đồng', ownerUserId: NV })).id;
    await handle.pool.query(`INSERT INTO crm_schema.customer_groups (id, code, name) VALUES ($1, 'VIP', 'Khách VIP')`, [GROUP]);
    await handle.pool.query(`UPDATE crm_schema.customers SET group_id = $1 WHERE id = $2`, [GROUP, customerId]);
  }, 120_000);

  afterAll(async () => {
    await handle?.drop();
  }, 60_000);

  const newContract = () =>
    contracts.create(nv, {
      type: 'SALE',
      customerId,
      title: 'Hợp đồng thử',
      validFrom: today,
      validTo: addDays(today, 90),
      value: 5_000_000,
      warehouseCode: 'KHO-1',
      lines: [{ materialId: CAP, quantity: 5, unitPrice: 1_000_000 }],
    });
  const newOrder = () => orders.create(nv, { priceListId, customerId, warehouseCode: 'KHO-1', lines: [{ materialId: CAP, quantity: 2 }] });
  const activate = async (kind: ApprovalObjectKind, field: string) => {
    for (const flow of await flows.list(designer)) if (flow.status === 'ACTIVE' && flow.kind === kind) await flows.setStatus(designer, flow.id, 'PAUSED');
    const flow = await flows.create(designer, { kind, name: `Duyệt ${kind}`, spec: spec(field), followerUserIds: [] });
    return flows.setStatus(designer, flow.id, 'ACTIVE');
  };
  const linkOf = async (approvalId: string) =>
    (await handle.pool.query(`SELECT * FROM crm_schema.procedure_links WHERE source_id = $1`, [approvalId])).rows[0];
  const approvalOf = async (objectId: string) =>
    (await handle.pool.query(`SELECT * FROM crm_schema.object_approvals WHERE object_id = $1 ORDER BY created_at DESC`, [objectId])).rows;

  it('chưa có luồng: hợp đồng và đơn xác nhận như cũ, không có thông tin duyệt', async () => {
    const contract = await newContract();
    expect(contract.approval ?? null).toBeNull();
    expect((await contracts.confirm(nv, contract.id, { revision: contract.revision })).status).toBe('ACTIVE');
    const order = await newOrder();
    expect((await orders.confirm(nv, order.id, { revision: order.revision })).status).toBe('CONFIRMED');
    await expect(contracts.submitApproval(nv, (await newContract()).id)).rejects.toMatchObject({ code: 'NO_APPROVAL_FLOW' });
  });

  it('hợp đồng có luồng Hoạt động: chặn Xác nhận tới khi duyệt xong; trình duyệt mang giá trị điều kiện và tư cách thuộc đơn vị', async () => {
    await activate('CONTRACT', 'gia_tri_hop_dong');
    const draft = await newContract();
    expect(draft.approval).toMatchObject({ required: true, status: 'NONE', canSubmit: true });
    await expect(contracts.confirm(nv, draft.id, { revision: draft.revision })).rejects.toMatchObject({ statusCode: 409, code: 'APPROVAL_REQUIRED' });

    const submitted = await contracts.submitApproval(nv, draft.id);
    expect(submitted.status).toBe('DRAFT');
    expect(submitted.approval).toMatchObject({ status: 'PENDING', canSubmit: false, instanceCode: expect.any(String) });
    const [approval] = await approvalOf(draft.id);
    const link = await linkOf(approval.id);
    expect(link).toMatchObject({ source_type: 'crm_contract_approval', status: 'RUNNING', initiated_by: NV });
    const call = procedure.calls.at(-1) as StartProcedureInstance;
    expect(call).toMatchObject({ sourceType: 'crm_contract_approval', sourceId: link.id, autoCompleteInitiatorStep: true });
    expect(call.attributeValues).toMatchObject({
      'process:gia_tri_hop_dong': { type: 'money', value: 5_000_000 },
      'process:loai_hop_dong': { type: 'select', value: 'SALE' },
      'process:nhom_khach_hang': { type: 'select', value: GROUP },
      'process:nguoi_tao': { type: 'select', value: NV },
      'process:so_dot_thanh_toan': { type: 'number', value: 0 },
      'process:co_bao_gia_nguon': { type: 'boolean', value: false },
    });
    expect(call.attributeValues?.['process:thoi_han_ngay']).toEqual({ type: 'number', value: 90 });
    const prefix = 'process:ntt_';
    expect(call.attributeValues?.[`${prefix}${UNIT.replaceAll('-', '')}`]).toEqual({ type: 'number', value: 1 });
    expect(call.attributeValues?.[`${prefix}${POSITION.replaceAll('-', '')}`]).toEqual({ type: 'number', value: 0 });

    // Đang chờ: không trình lại, không xác nhận, không sửa.
    await expect(contracts.submitApproval(nv, draft.id)).rejects.toMatchObject({ code: 'APPROVAL_PENDING' });
    await expect(contracts.confirm(nv, draft.id, { revision: draft.revision })).rejects.toMatchObject({ code: 'APPROVAL_PENDING' });
    await expect(contracts.update(nv, draft.id, { revision: draft.revision, title: 'Sửa' })).rejects.toMatchObject({ code: 'APPROVAL_PENDING' });
    await expect(contracts.savePaymentTerms(nv, draft.id, { revision: draft.revision, terms: [] })).rejects.toMatchObject({ code: 'APPROVAL_PENDING' });

    const payload = { sourceType: 'crm_contract_approval', sourceId: link.id, instanceId: link.instance_id, status: 'completed', actorId: APPROVER };
    await expect(applyObjectApprovalResult(handle.database, tenantId, payload)).resolves.toBe('applied');
    await expect(applyObjectApprovalResult(handle.database, tenantId, payload)).resolves.toBe('ignored');
    const approved = await contracts.get(nv, draft.id);
    expect(approved.approval).toMatchObject({ status: 'APPROVED', canSubmit: false });
    expect((await contracts.confirm(nv, draft.id, { revision: approved.revision })).status).toBe('ACTIVE');
  });

  it('bị từ chối: về nháp kèm lý do, sửa rồi trình lại; sửa sau khi đã duyệt thì phải trình lại', async () => {
    await activate('CONTRACT', 'gia_tri_hop_dong');
    const draft = await newContract();
    await contracts.submitApproval(nv, draft.id);
    const [first] = await approvalOf(draft.id);
    const firstLink = await linkOf(first.id);
    await applyObjectApprovalResult(handle.database, tenantId, { sourceType: 'crm_contract_approval', sourceId: firstLink.id, status: 'rejected', reason: 'Thiếu phụ lục' });
    const rejected = await contracts.get(nv, draft.id);
    expect(rejected.status).toBe('DRAFT');
    expect(rejected.approval).toMatchObject({ status: 'REJECTED', reason: 'Thiếu phụ lục', canSubmit: true });
    await expect(contracts.confirm(nv, draft.id, { revision: rejected.revision })).rejects.toMatchObject({ code: 'APPROVAL_REQUIRED' });

    const edited = await contracts.update(nv, draft.id, { revision: rejected.revision, title: 'Đã bổ sung phụ lục' });
    await contracts.submitApproval(nv, draft.id);
    const [second] = await approvalOf(draft.id);
    await applyObjectApprovalResult(handle.database, tenantId, { sourceType: 'crm_contract_approval', sourceId: (await linkOf(second.id)).id, status: 'completed' });
    const approved = await contracts.get(nv, draft.id);
    expect(approved.approval?.status).toBe('APPROVED');
    // Sửa sau khi duyệt: lần duyệt hết hiệu lực.
    // BE-12: nhập sai thì báo lỗi, lần duyệt còn nguyên.
    await expect(contracts.update(nv, draft.id, { revision: approved.revision, validTo: addDays(today, -1) })).rejects.toMatchObject({ statusCode: 400 });
    await expect(contracts.savePaymentTerms(nv, draft.id, { revision: approved.revision, terms: [{ name: 'Đợt 1', percent: 30, condition: 'SIGN' }] })).rejects.toMatchObject({ statusCode: 400 });
    expect((await contracts.get(nv, draft.id)).approval).toEqual(approved.approval);
    const reedited = await contracts.update(nv, draft.id, { revision: approved.revision, title: 'Sửa sau duyệt' });
    expect(reedited.approval).toMatchObject({ status: 'NONE', canSubmit: true });
    await expect(contracts.confirm(nv, draft.id, { revision: reedited.revision })).rejects.toMatchObject({ code: 'APPROVAL_REQUIRED' });
    expect(edited.status).toBe('DRAFT');
  });

  it('thu hồi lần trình đang chờ: huỷ hồ sơ Quy trình, đối tượng sửa và trình lại được; kết quả đến muộn bị bỏ qua', async () => {
    await activate('CONTRACT', 'gia_tri_hop_dong');
    const draft = await newContract();
    await contracts.submitApproval(nv, draft.id);
    const [approval] = await approvalOf(draft.id);
    const link = await linkOf(approval.id);
    const withdrawn = await contracts.withdrawApproval(nv, draft.id);
    expect(withdrawn.approval).toMatchObject({ status: 'NONE', canSubmit: true });
    expect(procedure.cancelled).toContain(link.instance_id);
    await expect(applyObjectApprovalResult(handle.database, tenantId, { sourceType: 'crm_contract_approval', sourceId: link.id, status: 'cancelled' })).resolves.toBe('ignored');
    await expect(contracts.withdrawApproval(nv, draft.id)).rejects.toMatchObject({ code: 'NOT_PENDING' });
  });

  it('quyền: người chỉ xem không trình duyệt, không thu hồi được (403); người xem không có canSubmit', async () => {
    await activate('CONTRACT', 'gia_tri_hop_dong');
    const draft = await newContract();
    await expect(contracts.submitApproval(reader, draft.id)).rejects.toMatchObject({ statusCode: 403 });
    await expect(contracts.withdrawApproval(reader, draft.id)).rejects.toMatchObject({ statusCode: 403 });
    expect((await contracts.view(reader, draft.id)).approval?.canSubmit).toBe(false);
    await expect(orders.submitApproval(reader, (await newOrder()).id)).rejects.toMatchObject({ statusCode: 403 });
  });

  it('luồng tạm dừng: lần trình đang chạy vẫn xử lý; đối tượng mới không cần duyệt', async () => {
    const flow = await activate('CONTRACT', 'gia_tri_hop_dong');
    const draft = await newContract();
    await contracts.submitApproval(nv, draft.id);
    await flows.setStatus(designer, flow.id, 'PAUSED');
    const pending = await contracts.get(nv, draft.id);
    expect(pending.approval).toMatchObject({ required: false, status: 'PENDING' });
    await expect(contracts.confirm(nv, draft.id, { revision: pending.revision })).rejects.toMatchObject({ code: 'APPROVAL_PENDING' });
    const [approval] = await approvalOf(draft.id);
    await applyObjectApprovalResult(handle.database, tenantId, { sourceType: 'crm_contract_approval', sourceId: (await linkOf(approval.id)).id, status: 'completed' });
    expect((await contracts.confirm(nv, draft.id, { revision: pending.revision })).status).toBe('ACTIVE');
    const fresh = await newContract();
    expect((await contracts.confirm(nv, fresh.id, { revision: fresh.revision })).status).toBe('ACTIVE');
  });

  it('đơn bán: cùng cơ chế, điều kiện theo giá trị đơn; hồ sơ mang giá trị đơn và nguồn đơn', async () => {
    await activate('ORDER', 'gia_tri_don');
    const draft = await newOrder();
    expect(draft.approval).toMatchObject({ required: true, status: 'NONE', canSubmit: true });
    await expect(orders.confirm(nv, draft.id, { revision: draft.revision })).rejects.toMatchObject({ code: 'APPROVAL_REQUIRED' });
    const submitted = await orders.submitApproval(nv, draft.id);
    expect(submitted.approval?.status).toBe('PENDING');
    await expect(orders.update(nv, draft.id, { revision: draft.revision, note: 'x' })).rejects.toMatchObject({ code: 'APPROVAL_PENDING' });
    const [approval] = await approvalOf(draft.id);
    const link = await linkOf(approval.id);
    const call = procedure.calls.at(-1) as StartProcedureInstance;
    expect(call).toMatchObject({ sourceType: 'crm_order_approval' });
    expect(call.attributeValues).toMatchObject({
      'process:gia_tri_don': { type: 'money', value: 2_200_000 },
      'process:gia_tri_don_chua_vat': { type: 'money', value: 2_000_000 },
      'process:nguon_don': { type: 'select', value: 'DIRECT' },
      'process:vuot_han_muc': { type: 'boolean', value: false },
    });
    await applyObjectApprovalResult(handle.database, tenantId, { sourceType: 'crm_order_approval', sourceId: link.id, status: 'completed' });
    const approved = await orders.get(nv, draft.id);
    expect(approved.approval?.status).toBe('APPROVED');
    expect((await orders.confirm(nv, draft.id, { revision: approved.revision })).status).toBe('CONFIRMED');
  });

  it('luồng cho hợp đồng, đơn nằm cùng danh sách luồng; kiểm sơ đồ theo trường của đối tượng', async () => {
    const list = await flows.list(designer);
    expect(new Set(list.map((flow) => flow.kind))).toEqual(new Set(['CONTRACT', 'ORDER']));
    // Trường của hợp đồng không dùng được cho đơn bán.
    const bad = await flows.create(designer, { kind: 'ORDER', name: 'Sai trường', spec: spec('gia_tri_hop_dong') });
    expect(bad.problems.join(' ')).toContain('không còn dùng được');
    await expect(flows.setStatus(designer, bad.id, 'ACTIVE')).rejects.toMatchObject({ code: 'FLOW_INVALID' });
  });
});
