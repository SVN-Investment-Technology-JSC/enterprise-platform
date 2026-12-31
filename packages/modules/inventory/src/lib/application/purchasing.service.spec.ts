import type { PurchaseApprovalSettings, PurchaseOrder, Supplier } from '@enterprise-platform/contracts-inventory';
import { InventoryError } from '../domain/inventory.error.js';
import type { InventoryOrganizationPort } from './organization.port.js';
import type { InventoryActor } from './inventory.application.js';
import { PurchasingService, type PurchaseReceivingDeps } from './purchasing.service.js';
import type { PurchaseApprovalContext, PurchaseDecisionInput, PurchaseOrderInput, PurchasingStore } from './purchasing-store.port.js';

const USER_ID = '22222222-2222-4222-8222-222222222222';
const SUPPLIER_ID = '33333333-3333-4333-8333-333333333333';
const LINE_ID = '44444444-4444-4444-8444-444444444444';

const actor = (patch: Partial<InventoryActor> = {}): InventoryActor =>
  ({ tenantId: 't1', userId: USER_ID, displayName: 'Thủ kho', canManage: false, canWriteTransactions: true, ...patch }) as InventoryActor;

function fakeStore() {
  const orders: PurchaseOrderInput[] = [];
  const suppliers: unknown[] = [];
  const store: PurchasingStore = {
    listSuppliers: async () => [],
    createSupplier: async (_tenant, input) => {
      suppliers.push(input);
      return { id: 's1', code: input.code ?? 'NCC-000001', name: input.name } as unknown as Supplier;
    },
    updateSupplier: async (_tenant, id) => (id === SUPPLIER_ID ? ({ id } as unknown as Supplier) : null),
    listOrders: async () => [],
    getOrder: async () => null,
    createOrder: async (_tenant, input) => {
      orders.push(input);
      return { id: 'o1', code: 'DMH-000001' } as unknown as PurchaseOrder;
    },
    replaceOrder: async () => null,
    submitOrder: async () => null,
    decideOrder: async () => null,
    withdrawOrder: async () => null,
    approvalContexts: async () => new Map(),
    cancelOrder: async () => null,
    setReceiptStatus: async () => null,
    proposalIdsOfOrder: async () => [],
    demand: async () => [],
    proposalSummaries: async () => new Map(),
    applyProcedureOutcome: async () => null,
    listPendingProcedure: async () => [],
    openLines: async () => [],
    purchaseHistory: async () => new Map(),
  };
  return { store, orders, suppliers };
}

const makeSettings = (policy?: Partial<PurchaseApprovalSettings>) => ({
  settings: { get: async () => (policy ? { key: 'purchase.approval', value: policy, version: 1, updatedAt: '' } : null) },
}) as never;
const make = (store: PurchasingStore, policy?: Partial<PurchaseApprovalSettings>, organization?: InventoryOrganizationPort) =>
  new PurchasingService(store, makeSettings(policy), organization);

const base = (lines: Record<string, unknown>[]) => ({ supplierId: SUPPLIER_ID, lines }) as never;

describe('PurchasingService', () => {
  it('chuẩn hoá đơn mua: làm tròn số lượng và giá, đơn giá trống là 0, VAT trống là chưa khai', async () => {
    const { store, orders } = fakeStore();
    await make(store).createOrder(
      actor(),
      base([{ materialCode: ' VT-1 ', quantity: 2.00049, unitPrice: '10.456', sources: [{ proposalLineId: LINE_ID.toUpperCase(), quantity: 1 }] }, { materialCode: 'VT-2', quantity: 1 }]),
    );
    expect(orders[0].lines[0]).toMatchObject({ materialCode: 'VT-1', quantity: 2, unitPrice: 10.46, vatRate: null, sources: [{ proposalLineId: LINE_ID, quantity: 1 }] });
    expect(orders[0].lines[1]).toMatchObject({ unitPrice: 0, sources: [] });
  });

  it.each([
    ['không có dòng', [], 'LINES_REQUIRED'],
    ['số lượng 0', [{ materialCode: 'A', quantity: 0 }], 'INVALID_QUANTITY'],
    ['đơn giá âm', [{ materialCode: 'A', quantity: 1, unitPrice: -1 }], 'INVALID_PRICE'],
    ['VAT quá 100', [{ materialCode: 'A', quantity: 1, vatRate: 101 }], 'INVALID_VAT'],
    ['thiếu mã vật tư', [{ quantity: 1 }], 'MATERIAL_REQUIRED'],
    ['nguồn thiếu dòng đề xuất', [{ materialCode: 'A', quantity: 1, sources: [{ quantity: 1 }] }], 'INVALID_SOURCES'],
  ])('từ chối đơn mua: %s', async (_name, lines, code) => {
    const { store } = fakeStore();
    await expect(make(store).createOrder(actor(), base(lines as never))).rejects.toMatchObject({ statusCode: 400, code });
  });

  it('kiểm nhà cung cấp, ngày và số dòng tối đa', async () => {
    const { store } = fakeStore();
    const service = make(store);
    await expect(service.createOrder(actor(), { supplierId: 'x', lines: [{ materialCode: 'A', quantity: 1 }] })).rejects.toMatchObject({ code: 'SUPPLIER_REQUIRED' });
    await expect(service.createOrder(actor(), { supplierId: SUPPLIER_ID, lines: [{ materialCode: 'A', quantity: 1 }], orderDate: '2026-02-30' })).rejects.toMatchObject({ code: 'INVALID_DATE' });
    const many = Array.from({ length: 201 }, () => ({ materialCode: 'A', quantity: 1 }));
    await expect(service.createOrder(actor(), base(many))).rejects.toMatchObject({ code: 'TOO_MANY_LINES' });
  });

  it('ghi cần quyền ghi phát sinh (mặc định theo canManage); đọc thì không', async () => {
    const { store } = fakeStore();
    const service = make(store);
    const reader = actor({ canWriteTransactions: false });
    await expect(service.createOrder(reader, base([{ materialCode: 'A', quantity: 1 }]))).rejects.toMatchObject({ statusCode: 403 });
    await expect(service.submitOrder(reader, SUPPLIER_ID)).rejects.toMatchObject({ statusCode: 403 });
    await expect(service.createSupplier(reader, { name: 'A' })).rejects.toMatchObject({ statusCode: 403 });
    await expect(service.listOrders(reader, {})).resolves.toEqual([]);
    await expect(service.createOrder(actor({ canWriteTransactions: undefined, canManage: true }), base([{ materialCode: 'A', quantity: 1 }]))).resolves.toBeDefined();
  });

  it('nhà cung cấp: mã viết hoa, kiểm mã, email, tên bắt buộc; sửa không có thì 404', async () => {
    const { store, suppliers } = fakeStore();
    const service = make(store);
    await service.createSupplier(actor(), { code: 'abc-1', name: ' Alpha ', email: 'a@b.vn' });
    expect(suppliers[0]).toMatchObject({ code: 'ABC-1', name: 'Alpha', email: 'a@b.vn', isActive: true });
    await expect(service.createSupplier(actor(), { code: '!!', name: 'A' })).rejects.toMatchObject({ code: 'INVALID_SUPPLIER_CODE' });
    await expect(service.createSupplier(actor(), { name: ' ' })).rejects.toMatchObject({ code: 'SUPPLIER_NAME_REQUIRED' });
    await expect(service.createSupplier(actor(), { name: 'A', email: 'sai' })).rejects.toMatchObject({ code: 'INVALID_EMAIL' });
    await expect(service.updateSupplier(actor(), LINE_ID, { name: 'B' })).rejects.toMatchObject({ statusCode: 404 });
    await expect(service.updateSupplier(actor(), SUPPLIER_ID, { name: 'B' })).resolves.toBeDefined();
  });

  describe('duyệt đơn mua', () => {
    const POS_P = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const POS_F = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const CREATOR = '55555555-5555-4555-8555-555555555555';
    const U1 = '66666666-6666-4666-8666-666666666666';
    const U2 = '77777777-7777-4777-8777-777777777777';
    const ORDER_ID = '88888888-8888-4888-8888-888888888888';
    const approver = (patch: Partial<InventoryActor> = {}) => actor({ canApproveDocuments: true, ...patch });

    /** Store giả có trạng thái: đơn Chờ duyệt, ghi nhận quyết định theo luật của store thật (suất, người, hoàn tất). */
    function stateful(status: PurchaseOrder['status'] = 'PENDING_APPROVAL', submittedBy: string | null = CREATOR) {
      const records: PurchaseApprovalContext['records'][number][] = [];
      const decisions: PurchaseDecisionInput[] = [];
      const order = { id: ORDER_ID, code: 'DMH-000001', status, createdBy: CREATOR, lines: [] } as unknown as PurchaseOrder;
      const store = fakeStore().store;
      store.getOrder = async () => order;
      store.approvalContexts = async () => new Map([[ORDER_ID, { round: 1, submittedBy, records }]]);
      store.decideOrder = async (_tenant, _id, input) => {
        decisions.push(input);
        records.push({ userId: input.userId, slot: input.slot, decision: input.decision, decidedAt: 'now', note: input.note });
        const done =
          input.decision === 'REJECTED'
            ? 'REJECTED'
            : input.completesOn === 'ANY' || input.slot === 'OVERRIDE' || input.completesOn.every((slot) => records.some((r) => r.slot === slot && r.decision === 'APPROVED'))
              ? 'APPROVED'
              : 'PENDING_APPROVAL';
        return { ...order, status: done } as PurchaseOrder;
      };
      return { store, decisions, records };
    }
    const organization = (held: string[]): InventoryOrganizationPort => ({
      positions: async () => [{ id: POS_P, name: 'Giám đốc' }, { id: POS_F, name: 'Phó giám đốc' }],
      heldPositionIds: async () => held,
    });

    it('không áp dụng duyệt: gửi là Đã duyệt ngay; có áp dụng thì Chờ duyệt', async () => {
      const calls: boolean[] = [];
      const { store } = fakeStore();
      store.getOrder = async () => ({ id: ORDER_ID, code: 'DMH-000001', status: 'DRAFT', lines: [] }) as unknown as PurchaseOrder;
      store.submitOrder = async (_t, _i, _a, approveNow) => {
        calls.push(approveNow);
        return { id: ORDER_ID, status: approveNow ? 'APPROVED' : 'PENDING_APPROVAL', lines: [] } as unknown as PurchaseOrder;
      };
      await make(store).submitOrder(actor(), ORDER_ID);
      await make(store, { mode: 'USERS', userIds: [U1] }).submitOrder(actor(), ORDER_ID);
      expect(calls).toEqual([true, false]);
    });

    // ------------------------------------------------ Quy trình, cờ đề xuất, Mua cho, gợi ý nhu cầu

    const DEF_ID = '99999999-9999-4999-8999-999999999999';
    const INSTANCE = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa';
    const settingsOf = (values: Record<string, unknown>) =>
      ({ settings: { get: async (_t: string, key: string) => (key in values ? { key, value: values[key], version: 1, updatedAt: '' } : null) } }) as never;
    const fakeProcedures = (over: Partial<import('./procedure-approval.port.js').ProcedureApprovalPort> = {}) => {
      const started: unknown[] = [];
      const cancelled: string[] = [];
      const port: import('./procedure-approval.port.js').ProcedureApprovalPort = {
        start: async (_t, request) => {
          started.push(request);
          return { id: INSTANCE, code: 'QT-0001' };
        },
        statuses: async () => [],
        actionable: async () => [],
        cancel: async (_t, id) => {
          cancelled.push(id);
          return 'cancelled';
        },
        publishedDefinition: async () => ({ id: DEF_ID, code: 'QT', name: 'Duyệt mua' }),
        listPublished: async () => [],
        ...over,
      };
      return { port, started, cancelled };
    };
    const procedurePolicy = { 'purchase.approval': { mode: 'PROCEDURE', requirement: 'ANY', userIds: [], procedureDefinitionId: DEF_ID } };
    const draft = (over: Partial<PurchaseOrder> = {}) =>
      ({ id: ORDER_ID, code: 'DMH-000001', status: 'DRAFT', supplierName: 'NCC A', createdBy: CREATOR, proposalApproved: 'NONE', lines: [], ...over }) as unknown as PurchaseOrder;

    it('theo quy trình: gửi duyệt mở hồ sơ ở Quy trình rồi lưu hồ sơ vào đơn', async () => {
      const { store } = fakeStore();
      store.getOrder = async () => draft();
      const stored: unknown[] = [];
      store.submitOrder = async (_t, _i, _a, approveNow, instance) => {
        stored.push([approveNow, instance]);
        return draft({ status: 'PENDING_APPROVAL' });
      };
      const { port, started } = fakeProcedures();
      const service = new PurchasingService(store, settingsOf(procedurePolicy), undefined, undefined, port);
      await service.submitOrder(actor(), ORDER_ID);
      expect(started).toHaveLength(1);
      expect(started[0]).toMatchObject({ definitionId: DEF_ID, sourceType: 'inventory_purchase_order', sourceId: ORDER_ID, idempotencyKey: `inventory:purchase-order:${ORDER_ID}:1` });
      expect(stored).toEqual([[false, { id: INSTANCE, code: 'QT-0001' }]]);
    });

    it('theo quy trình: store lỗi thì huỷ hồ sơ vừa mở; Quy trình lỗi thì không gửi duyệt', async () => {
      const failing = fakeStore().store;
      failing.getOrder = async () => draft();
      failing.submitOrder = async () => {
        throw new Error('db');
      };
      const ok = fakeProcedures();
      await expect(new PurchasingService(failing, settingsOf(procedurePolicy), undefined, undefined, ok.port).submitOrder(actor(), ORDER_ID)).rejects.toThrow('db');
      expect(ok.cancelled).toEqual([INSTANCE]);

      const never = fakeStore().store;
      never.getOrder = async () => draft();
      let submitted = false;
      never.submitOrder = async () => {
        submitted = true;
        return draft({ status: 'PENDING_APPROVAL' });
      };
      const down = fakeProcedures({ start: async () => Promise.reject(new InventoryError('PROCEDURE_UNAVAILABLE', 'Quy trình đang không khả dụng.', 503)) });
      await expect(new PurchasingService(never, settingsOf(procedurePolicy), undefined, undefined, down.port).submitOrder(actor(), ORDER_ID)).rejects.toMatchObject({ statusCode: 503 });
      expect(submitted).toBe(false);
    });

    it('theo quy trình: duyệt và từ chối ở Kho bị chặn 409, thu hồi huỷ hồ sơ ở Quy trình', async () => {
      const s = stateful();
      s.store.approvalContexts = async () => new Map([[ORDER_ID, { round: 1, submittedBy: CREATOR, records: [], procedureInstanceId: INSTANCE, procedureInstanceCode: 'QT-0001' }]]);
      s.store.withdrawOrder = async () => draft();
      const { port, cancelled } = fakeProcedures();
      const service = new PurchasingService(s.store, settingsOf(procedurePolicy), undefined, undefined, port);
      await expect(service.approveOrder(approver({ userId: U1 }), ORDER_ID)).rejects.toMatchObject({ statusCode: 409, code: 'APPROVAL_VIA_PROCEDURE' });
      await expect(service.rejectOrder(approver({ userId: U1 }), ORDER_ID, { note: 'không phù hợp' })).rejects.toMatchObject({ code: 'APPROVAL_VIA_PROCEDURE' });
      await service.withdrawOrder(actor({ userId: CREATOR }), ORDER_ID);
      expect(cancelled).toEqual([INSTANCE]);
    });

    it('theo quy trình: đọc danh sách đối soát kết quả của Quy trình (hoàn thành là Đã duyệt)', async () => {
      const s = fakeStore();
      s.store.listPendingProcedure = async () => [{ id: ORDER_ID, instanceId: INSTANCE }];
      const applied: unknown[] = [];
      s.store.applyProcedureOutcome = async (...args) => {
        applied.push(args.slice(1));
        return null;
      };
      const { port } = fakeProcedures({ statuses: async () => [{ instanceId: INSTANCE, instanceCode: 'QT-0001', status: 'completed', currentStepName: null, currentAssigneeName: null }] });
      await new PurchasingService(s.store, settingsOf(procedurePolicy), undefined, undefined, port).listOrders(actor(), {});
      expect(applied).toEqual([[ORDER_ID, INSTANCE, 'APPROVED']]);
    });

    it('cờ bắt buộc đề xuất đã duyệt: chặn gửi duyệt khi đơn không có hoặc có đề xuất chưa duyệt; tắt thì cho qua', async () => {
      const rules = { 'purchase.rules': { requireApprovedProposal: true } };
      for (const [proposalApproved, blocked] of [['NONE', true], ['PENDING', true], ['APPROVED', false]] as const) {
        const { store } = fakeStore();
        store.getOrder = async () => draft({ proposalApproved });
        store.submitOrder = async () => draft({ status: 'APPROVED', proposalApproved });
        const service = new PurchasingService(store, settingsOf(rules));
        if (blocked) await expect(service.submitOrder(actor(), ORDER_ID)).rejects.toMatchObject({ statusCode: 409, code: 'PROPOSAL_APPROVAL_REQUIRED' });
        else await expect(service.submitOrder(actor(), ORDER_ID)).resolves.toBeDefined();
      }
      const { store } = fakeStore();
      store.getOrder = async () => draft({ proposalApproved: 'NONE' });
      store.submitOrder = async () => draft({ status: 'APPROVED' });
      await expect(new PurchasingService(store, settingsOf({})).submitOrder(actor(), ORDER_ID)).resolves.toBeDefined();
    });

    it('Mua cho: mặc định STOCK (hoặc PROPOSAL khi có nguồn), chuẩn hoá và bỏ trùng đối tượng, chặn loại lạ', async () => {
      const { store, orders } = fakeStore();
      const service = make(store);
      await service.createOrder(actor(), base([{ materialCode: 'A', quantity: 1 }]));
      await service.createOrder(actor(), base([{ materialCode: 'A', quantity: 1, sources: [{ proposalLineId: LINE_ID, quantity: 1 }] }]));
      await service.createOrder(actor(), {
        supplierId: SUPPLIER_ID,
        lines: [{ materialCode: 'A', quantity: 1 }],
        purpose: 'SALES_ORDER',
        purposeRefs: [{ type: 'sales_order', code: ' DB-1 ', label: 'Đơn bán 1' }, { type: 'SALES_ORDER', code: 'db-1' }],
      } as never);
      expect(orders.map((order) => order.purpose)).toEqual(['STOCK', 'PROPOSAL', 'SALES_ORDER']);
      expect(orders[2].purposeRefs).toEqual([{ type: 'SALES_ORDER', code: 'DB-1', label: 'Đơn bán 1' }]);
      await expect(service.createOrder(actor(), { ...(base([{ materialCode: 'A', quantity: 1 }]) as object), purpose: 'LẠ' } as never)).rejects.toMatchObject({ code: 'INVALID_PURPOSE' });
      await expect(service.createOrder(actor(), { ...(base([{ materialCode: 'A', quantity: 1 }]) as object), purposeRefs: [{ type: 'STOCK', code: 'x' }] } as never)).rejects.toMatchObject({ code: 'INVALID_PURPOSE' });
    });

    it('nhu cầu cần mua: gợi ý số đang về (trừ phần đã gắn nguồn, trừ phần đã nhập), nhà cung cấp và giá gần nhất', async () => {
      const { store } = fakeStore();
      store.demand = async () => [
        { proposalId: 'p1', proposalCode: 'DX-1', proposalLineId: 'l1', sourceCode: null, sourceType: 'inventory_manual', materialCode: 'VT-1', materialName: 'Vật tư 1', unit: 'cái', needed: 20, ordered: 0, remaining: 20, neededOn: null, warehouseCode: null },
        { proposalId: 'p1', proposalCode: 'DX-1', proposalLineId: 'l2', sourceCode: null, sourceType: 'inventory_manual', materialCode: 'VT-2', materialName: 'Vật tư 2', unit: 'cái', needed: 5, ordered: 0, remaining: 5, neededOn: null, warehouseCode: null },
      ];
      store.openLines = async () => [
        { orderId: 'o1', status: 'APPROVED', lineId: 'a', materialCode: 'VT-1', quantity: 10, sourced: 4 },
        { orderId: 'o2', status: 'PENDING_APPROVAL', lineId: 'b', materialCode: 'VT-1', quantity: 3, sourced: 0 },
      ];
      store.purchaseHistory = async () => new Map([['VT-1', { supplier: { id: SUPPLIER_ID, code: 'NCC-1', name: 'NCC A' }, unitPrice: 125000 }]]);
      const lines = await make(store).demand(actor());
      expect(lines[0]).toMatchObject({ materialCode: 'VT-1', incoming: 9, lastSupplier: { code: 'NCC-1' }, lastUnitPrice: 125000 });
      expect(lines[1]).toMatchObject({ materialCode: 'VT-2', incoming: 0, lastSupplier: null, lastUnitPrice: null });
    });

    it('theo chức danh, một người duyệt (ANY): người giữ chức danh chính hoặc dự phòng duyệt được', async () => {
      const policy = { mode: 'POSITION', requirement: 'ANY', positionId: POS_P, fallbackPositionId: POS_F } as const;
      const main = stateful();
      const done = await make(main.store, policy, organization([POS_P])).approveOrder(approver({ userId: U1 }), ORDER_ID);
      expect(done.status).toBe('APPROVED');
      expect(main.decisions[0]).toMatchObject({ slot: 'P', completesOn: 'ANY' });
      const backup = stateful();
      await make(backup.store, policy, organization([POS_F])).approveOrder(approver({ userId: U1 }), ORDER_ID);
      expect(backup.decisions[0].slot).toBe('F');
    });

    it('theo chức danh, song song (ALL): đủ cả chức danh chính và dự phòng mới Đã duyệt; một người không duyệt hai lần', async () => {
      const policy = { mode: 'POSITION', requirement: 'ALL', positionId: POS_P, fallbackPositionId: POS_F } as const;
      const { store, decisions } = stateful();
      const first = await make(store, policy, organization([POS_P, POS_F])).approveOrder(approver({ userId: U1 }), ORDER_ID);
      expect(first.status).toBe('PENDING_APPROVAL');
      await expect(make(store, policy, organization([POS_P, POS_F])).approveOrder(approver({ userId: U1 }), ORDER_ID)).rejects.toMatchObject({ statusCode: 403 });
      const second = await make(store, policy, organization([POS_F])).approveOrder(approver({ userId: U2 }), ORDER_ID);
      expect(second.status).toBe('APPROVED');
      expect(decisions.map((d) => d.slot)).toEqual(['P', 'F']);
      expect(decisions[0].completesOn).toEqual(['P', 'F']);
    });

    it('đích danh: chỉ người được chỉ định duyệt; ALL cần đủ hai người; người ngoài bị 403', async () => {
      const any = { mode: 'USERS', requirement: 'ANY', userIds: [U1, U2] } as const;
      const all = { mode: 'USERS', requirement: 'ALL', userIds: [U1, U2] } as const;
      const stranger = stateful();
      await expect(make(stranger.store, any).approveOrder(approver({ userId: '99999999-9999-4999-8999-999999999999' }), ORDER_ID)).rejects.toMatchObject({ statusCode: 403, code: 'APPROVER_NOT_ASSIGNED' });
      const one = stateful();
      expect((await make(one.store, any).approveOrder(approver({ userId: U2 }), ORDER_ID)).status).toBe('APPROVED');
      const both = stateful();
      expect((await make(both.store, all).approveOrder(approver({ userId: U1 }), ORDER_ID)).status).toBe('PENDING_APPROVAL');
      expect((await make(both.store, all).approveOrder(approver({ userId: U2 }), ORDER_ID)).status).toBe('APPROVED');
    });

    it('người có quyền quản lý Kho duyệt thay (hoàn tất ngay) kể cả khi không được chỉ định', async () => {
      const policy = { mode: 'USERS', requirement: 'ALL', userIds: [U1, U2] } as const;
      const { store, decisions } = stateful();
      const manager = approver({ userId: '99999999-9999-4999-8999-999999999999', canManage: true });
      expect((await make(store, policy).approveOrder(manager, ORDER_ID)).status).toBe('APPROVED');
      expect(decisions[0].slot).toBe('OVERRIDE');
    });

    it('người lập đơn không tự duyệt trừ khi cài đặt cho phép', async () => {
      const policy = { mode: 'USERS', requirement: 'ANY', userIds: [CREATOR] } as const;
      const blocked = stateful();
      await expect(make(blocked.store, policy).approveOrder(approver({ userId: CREATOR }), ORDER_ID)).rejects.toMatchObject({ statusCode: 403 });
      const allowed = stateful();
      expect((await make(allowed.store, { ...policy, allowSelfApproval: true }).approveOrder(approver({ userId: CREATOR }), ORDER_ID)).status).toBe('APPROVED');
      // Người gửi duyệt (không phải người lập) cũng là "tự duyệt".
      const submitter = stateful('PENDING_APPROVAL', U1);
      await expect(make(submitter.store, { mode: 'USERS', requirement: 'ANY', userIds: [U1] }).approveOrder(approver({ userId: U1 }), ORDER_ID)).rejects.toMatchObject({ statusCode: 403 });
    });

    it('không có quyền duyệt chứng từ thì 403; đơn không Chờ duyệt thì 409', async () => {
      const policy = { mode: 'USERS', requirement: 'ANY', userIds: [U1] } as const;
      const { store } = stateful();
      await expect(make(store, policy).approveOrder(actor({ userId: U1, canApproveDocuments: false }), ORDER_ID)).rejects.toMatchObject({ statusCode: 403 });
      const draft = stateful('DRAFT');
      await expect(make(draft.store, policy).approveOrder(approver({ userId: U1 }), ORDER_ID)).rejects.toMatchObject({ statusCode: 409 });
    });

    it('từ chối cần lý do từ 5 ký tự; từ chối một người là đủ, kể cả khi duyệt song song', async () => {
      const policy = { mode: 'USERS', requirement: 'ALL', userIds: [U1, U2] } as const;
      const { store } = stateful();
      await expect(make(store, policy).rejectOrder(approver({ userId: U1 }), ORDER_ID, { note: 'no' })).rejects.toMatchObject({ code: 'REJECT_NOTE_REQUIRED' });
      const rejected = await make(store, policy).rejectOrder(approver({ userId: U1 }), ORDER_ID, { note: 'Giá quá cao' });
      expect(rejected.status).toBe('REJECTED');
    });

    it('không đọc được sơ đồ tổ chức (hoặc chưa kết nối) thì 503, không cho qua', async () => {
      const policy = { mode: 'POSITION', requirement: 'ANY', positionId: POS_P } as const;
      const broken: InventoryOrganizationPort = { positions: async () => [], heldPositionIds: async () => { throw new Error('down'); } };
      const a = stateful();
      await expect(make(a.store, policy, broken).approveOrder(approver({ userId: U1 }), ORDER_ID)).rejects.toMatchObject({ statusCode: 503, code: 'ORGANIZATION_UNAVAILABLE' });
      const b = stateful();
      await expect(make(b.store, policy).approveOrder(approver({ userId: U1 }), ORDER_ID)).rejects.toMatchObject({ statusCode: 503 });
    });

    it('thu hồi: người lập hoặc quản lý; người khác 403', async () => {
      const { store } = stateful();
      let withdrawn = 0;
      store.withdrawOrder = async () => { withdrawn += 1; return { id: ORDER_ID, status: 'DRAFT', lines: [] } as unknown as PurchaseOrder; };
      const service = make(store, { mode: 'USERS', userIds: [U1] });
      await expect(service.withdrawOrder(actor({ userId: U2 }), ORDER_ID)).rejects.toMatchObject({ statusCode: 403 });
      await service.withdrawOrder(actor({ userId: CREATOR }), ORDER_ID);
      await service.withdrawOrder(actor({ userId: U2, canManage: true }), ORDER_ID);
      expect(withdrawn).toBe(2);
    });

    it('danh sách "chờ tôi duyệt" chỉ giữ đơn người xem duyệt được; approval ghi nhãn chức danh', async () => {
      const policy = { mode: 'POSITION', requirement: 'ANY', positionId: POS_P } as const;
      const { store } = stateful();
      store.listOrders = async (_t, query) => {
        expect(query.status).toBe('PENDING_APPROVAL');
        return [await store.getOrder('t1', ORDER_ID) as PurchaseOrder];
      };
      const service = make(store, policy, organization([POS_P]));
      const mine = await service.listOrders(approver({ userId: U1 }), { awaitingMe: true });
      expect(mine).toHaveLength(1);
      expect(mine[0].approval).toMatchObject({ canApprove: true, canWithdraw: false, approverLabels: ['Giám đốc'] });
      const notMine = await make(store, policy, organization([])).listOrders(approver({ userId: U2 }), { awaitingMe: true });
      expect(notMine).toEqual([]);
    });
  });
});

describe('PurchasingService.receive', () => {
  const ORDER_ID = '88888888-8888-4888-8888-888888888888';
  const OL1 = '99999999-9999-4999-8999-999999999991';
  const OL2 = '99999999-9999-4999-8999-999999999992';
  const KEY = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa';

  const order = (status = 'APPROVED'): PurchaseOrder =>
    ({
      id: ORDER_ID,
      code: 'DMH-000001',
      status,
      supplierId: SUPPLIER_ID,
      supplierName: 'Alpha',
      lines: [
        { id: OL1, lineNo: 1, materialCode: 'VT-1', quantity: 10, unitPrice: 5, sources: [] },
        { id: OL2, lineNo: 2, materialCode: 'VT-1', quantity: 4, unitPrice: 6, sources: [] },
      ],
    }) as unknown as PurchaseOrder;

  function setup(status = 'APPROVED') {
    const { store } = fakeStore();
    const statuses: string[] = [];
    let current = order(status);
    store.getOrder = async () => current;
    store.setReceiptStatus = async (_tenant, _id, next) => {
      statuses.push(next);
      current = { ...current, status: next };
      return current;
    };
    const posted: Record<string, unknown>[] = [];
    const documents = [] as unknown[];
    const deps = {
      documents: {
        findByIdempotencyPrefixes: async (_t: string, keys: string[]) =>
          (documents as { idempotencyKey: string }[]).filter((d) => keys.includes(d.idempotencyKey)),
        listBySources: async () => documents,
        createAndPost: async (_t: string, input: Record<string, unknown>, _by: string, options: unknown) => {
          posted.push({ input, options });
          const document = {
            id: `doc-${documents.length + 1}`,
            code: `PNK-${documents.length + 1}`,
            status: 'POSTED',
            warehouseCode: input['warehouseCode'],
            documentDate: '2026-12-28',
            sourceId: input['sourceId'],
            idempotencyKey: input['idempotencyKey'],
            requestHash: input['requestHash'],
            lines: (input['lines'] as { materialCode: string; quantity: number }[]).map((l) => ({ ...l, direction: 'IN' })),
          };
          documents.push(document);
          return { document };
        },
      },
      store: {
        warehouse: { findByCode: async (_t: string, code: string) => (code === 'KHO1' ? { code } : null) },
        material: { findAnyByCode: async (_t: string, code: string) => ({ code, isSerialized: false }) },
      },
      inventory: { supplierCounterparty: async () => undefined },
      stockDocuments: { prepareLines: async (_t: string, _type: string, lines: unknown[]) => lines },
      proposals: { settleFulfilledByOrder: async () => [] },
    } as unknown as PurchaseReceivingDeps;
    const service = new PurchasingService(store, makeSettings(), undefined, deps);
    return { service, statuses, posted, documents };
  }
  const request = (lines: { orderLineId: string; quantity: number }[], extra: Record<string, unknown> = {}) =>
    ({ receiptKey: KEY, warehouseCode: 'KHO1', lines, ...extra }) as never;

  it('nhập một phần rồi nhập đủ: chia số nhập cho các dòng cùng mã theo thứ tự dòng', async () => {
    const { service, statuses, posted } = setup();
    const first = await service.receive(actor(), ORDER_ID, request([{ orderLineId: OL1, quantity: 6 }]));
    expect(statuses).toEqual(['PARTIALLY_RECEIVED']);
    expect(posted[0]).toMatchObject({ options: { origin: 'purchase_order' }, input: { sourceType: 'purchase_order', sourceId: ORDER_ID } });
    expect(first.order.lines.map((line) => [line.received, line.remaining])).toEqual([[6, 4], [0, 4]]);
    const second = await service.receive(
      actor(),
      ORDER_ID,
      request([{ orderLineId: OL1, quantity: 4 }, { orderLineId: OL2, quantity: 4 }], { receiptKey: 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb' }),
    );
    expect(statuses).toEqual(['PARTIALLY_RECEIVED', 'RECEIVED']);
    expect(second.order.status).toBe('RECEIVED');
    expect(second.order.receipts).toHaveLength(2);
  });

  it('đơn giá mặc định theo dòng đơn mua', async () => {
    const { service, posted } = setup();
    await service.receive(actor(), ORDER_ID, request([{ orderLineId: OL2, quantity: 1 }]));
    expect((posted[0]['input'] as { lines: { unitCost: number }[] }).lines[0].unitCost).toBe(6);
  });

  it('gửi lại cùng khoá không nhập thêm, khác nội dung thì 409', async () => {
    const { service, posted } = setup();
    const body = request([{ orderLineId: OL1, quantity: 2 }]);
    await service.receive(actor(), ORDER_ID, body);
    const again = await service.receive(actor(), ORDER_ID, body);
    expect(again.replayed).toBe(true);
    expect(posted).toHaveLength(1);
    await expect(service.receive(actor(), ORDER_ID, request([{ orderLineId: OL1, quantity: 3 }]))).rejects.toMatchObject({ statusCode: 409 });
  });

  it('chặn nhập vượt, đơn chưa duyệt, kho không có, dòng lạ và số lượng không hợp lệ', async () => {
    const { service } = setup();
    await expect(service.receive(actor(), ORDER_ID, request([{ orderLineId: OL2, quantity: 5 }]))).rejects.toMatchObject({
      code: 'RECEIVE_EXCEEDS_ORDER',
      statusCode: 409,
    });
    await expect(service.receive(actor(), ORDER_ID, request([{ orderLineId: LINE_ID, quantity: 1 }]))).rejects.toMatchObject({ code: 'ORDER_LINE_NOT_FOUND' });
    await expect(service.receive(actor(), ORDER_ID, request([{ orderLineId: OL1, quantity: 0 }]))).rejects.toMatchObject({ code: 'INVALID_QUANTITY' });
    await expect(service.receive(actor(), ORDER_ID, request([{ orderLineId: OL1, quantity: 1 }], { warehouseCode: 'XX' }))).rejects.toMatchObject({ statusCode: 404 });
    await expect(setup('PENDING_APPROVAL').service.receive(actor(), ORDER_ID, request([{ orderLineId: OL1, quantity: 1 }]))).rejects.toMatchObject({
      code: 'PURCHASE_ORDER_STATE',
      statusCode: 409,
    });
    await expect(service.receive(actor({ canWriteTransactions: false }), ORDER_ID, request([{ orderLineId: OL1, quantity: 1 }]))).rejects.toMatchObject({ statusCode: 403 });
  });

  it('huỷ đơn đã nhập hàng bị chặn', async () => {
    const { service } = setup();
    await service.receive(actor(), ORDER_ID, request([{ orderLineId: OL1, quantity: 1 }]));
    await expect(service.cancelOrder(actor(), ORDER_ID, {})).rejects.toMatchObject({ code: 'PURCHASE_ORDER_RECEIVED', statusCode: 409 });
  });
});
