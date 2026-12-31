import type { MaterialProposal } from '@enterprise-platform/contracts-inventory';
import { InventoryError } from '../domain/inventory.error.js';
import type { InventoryActor } from './inventory.application.js';
import { MaterialProposalService } from './material-proposal.service.js';
import type { MaterialProposalStore, NewMaterialProposal } from './material-proposal-store.port.js';

const ORDER_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '22222222-2222-4222-8222-222222222222';

const actor = (patch: Partial<InventoryActor> = {}): InventoryActor =>
  ({ tenantId: 't1', userId: USER_ID, displayName: 'Thủ kho', canManage: true, ...patch }) as InventoryActor;

function fakeStore() {
  const created: NewMaterialProposal[] = [];
  const settled: unknown[][] = [];
  const store: MaterialProposalStore = {
    create: async (_tenant, input) => {
      created.push(input);
      return { id: 'p1', code: 'DXVT-000001', status: 'OPEN', lines: [] } as unknown as MaterialProposal;
    },
    list: async () => [],
    get: async () => null,
    settle: async (...args) => {
      settled.push(args);
      return args[1] === 'missing' ? null : ({ id: args[1], status: args[2] } as unknown as MaterialProposal);
    },
    cancelBySource: async () => 2,
    linkPurchase: async () => null,
    unlinkPurchase: async () => null,
    findOpenByPurchase: async () => [],
    settleFulfilled: async () => null,
    submit: async () => null,
    attachProcedure: async () => null,
    decide: async () => null,
    withdraw: async () => null,
    update: async () => null,
    approvalContexts: async () => new Map(),
    applyProcedureOutcome: async () => null,
    listPendingProcedure: async () => [],
  };
  return { store, created, settled };
}

const request = (over: Record<string, unknown> = {}) => ({
  idempotencyKey: 'crm-order-shortage:1',
  sourceType: 'crm_order',
  sourceId: ORDER_ID,
  sourceCode: 'DB2612-001',
  lines: [{ materialCode: ' VT-1 ', warehouseCode: 'KHO1', quantity: 5 }],
  ...over,
});

describe('MaterialProposalService', () => {
  it('chuẩn hoá yêu cầu của đơn bán rồi chuyển cho store', async () => {
    const { store, created } = fakeStore();
    await new MaterialProposalService(store).createFromSource(actor(), request({ actorUserId: USER_ID }));
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({
      idempotencyKey: 'crm-order-shortage:1',
      sourceId: ORDER_ID,
      sourceCode: 'DB2612-001',
      createdBy: USER_ID,
      lines: [{ materialCode: 'VT-1', warehouseCode: 'KHO1', quantity: 5 }],
    });
    expect(created[0].requestHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('cùng nội dung cho cùng dấu, khác số lượng cho dấu khác', async () => {
    const { store, created } = fakeStore();
    const service = new MaterialProposalService(store);
    await service.createFromSource(actor(), request());
    await service.createFromSource(actor(), request());
    await service.createFromSource(actor(), request({ lines: [{ materialCode: 'VT-1', warehouseCode: 'KHO1', quantity: 6 }] }));
    expect(created[0].requestHash).toBe(created[1].requestHash);
    expect(created[2].requestHash).not.toBe(created[0].requestHash);
  });

  it.each([
    ['thiếu khoá chống lặp', { idempotencyKey: '' }],
    ['nguồn không phải uuid', { sourceId: 'abc' }],
    ['không có dòng', { lines: [] }],
    ['số lượng bằng 0', { lines: [{ materialCode: 'VT-1', quantity: 0 }] }],
    ['thiếu mã vật tư', { lines: [{ quantity: 2 }] }],
  ])('từ chối yêu cầu %s', async (_name, over) => {
    const { store, created } = fakeStore();
    await expect(new MaterialProposalService(store).createFromSource(actor(), request(over))).rejects.toBeInstanceOf(InventoryError);
    expect(created).toHaveLength(0);
  });

  it('đóng phiếu cần quyền ghi và báo 404 khi không có phiếu', async () => {
    const { store, settled } = fakeStore();
    const service = new MaterialProposalService(store);
    await expect(service.close(actor({ canManage: false }), ORDER_ID, {})).rejects.toMatchObject({ statusCode: 403 });
    await expect(service.close(actor(), 'khong-phai-uuid', {})).rejects.toMatchObject({ statusCode: 404 });
    expect(await service.close(actor(), ORDER_ID, { note: '  đã đặt hàng ' })).toMatchObject({ status: 'CLOSED' });
    expect(settled[0]).toEqual(['t1', ORDER_ID, 'CLOSED', USER_ID, 'đã đặt hàng']);
    expect(await service.cancel(actor({ canManage: false, canWriteTransactions: true }), ORDER_ID, {})).toMatchObject({ status: 'CANCELLED' });
  });

  describe('sửa đề xuất Bị từ chối', () => {
    const rejected = (over: Record<string, unknown> = {}) =>
      ({ id: ORDER_ID, code: 'DXVT-000009', status: 'REJECTED', sourceType: 'inventory_manual', createdBy: USER_ID, lines: [], purchases: [], ...over }) as unknown as MaterialProposal;
    const edited: unknown[][] = [];
    const build = (proposal: MaterialProposal) =>
      new MaterialProposalService({
        ...fakeStore().store,
        get: async () => proposal,
        update: async (...args: unknown[]) => {
          edited.push(args);
          return { ...proposal, status: 'REJECTED' } as MaterialProposal;
        },
      } as unknown as MaterialProposalStore);
    const body = { note: '  Bổ sung ', lines: [{ materialCode: ' VT-1 ', quantity: 3.12345, neededOn: '2026-12-30' }] };
    const writer = (userId = USER_ID) => actor({ canManage: false, canWriteTransactions: true, userId });

    beforeEach(() => {
      edited.length = 0;
    });

    it('người lập sửa: ghi chú cắt khoảng trắng, dòng chuẩn hoá rồi chuyển cho store', async () => {
      await build(rejected()).update(writer(), ORDER_ID, body);
      expect(edited[0][2]).toEqual({ note: 'Bổ sung', lines: [{ materialCode: 'VT-1', warehouseCode: null, quantity: 3.123, neededOn: '2026-12-30' }] });
    });

    it('người khác không phải người lập bị 403; người quản lý Kho sửa được', async () => {
      const other = '33333333-3333-4333-8333-333333333333';
      await expect(build(rejected()).update(writer(other), ORDER_ID, body)).rejects.toMatchObject({ statusCode: 403 });
      await expect(build(rejected()).update(actor({ userId: other }), ORDER_ID, body)).resolves.toMatchObject({ status: 'REJECTED' });
    });

    it('chỉ sửa khi Bị từ chối; đề xuất của đơn bán không sửa ở Kho; thiếu dòng thì 400', async () => {
      await expect(build(rejected({ status: 'PENDING_APPROVAL' })).update(writer(), ORDER_ID, body)).rejects.toMatchObject({ statusCode: 409, code: 'PROPOSAL_STATE' });
      await expect(build(rejected({ status: 'OPEN' })).update(writer(), ORDER_ID, body)).rejects.toMatchObject({ statusCode: 409 });
      await expect(build(rejected({ sourceType: 'crm_order' })).update(writer(), ORDER_ID, body)).rejects.toMatchObject({ code: 'PROPOSAL_NOT_EDITABLE' });
      await expect(build(rejected()).update(writer(), ORDER_ID, { lines: [] })).rejects.toMatchObject({ statusCode: 400, code: 'LINES_REQUIRED' });
      expect(edited).toHaveLength(0);
    });
  });

  it('huỷ theo nguồn trả số phiếu đã huỷ', async () => {
    const { store } = fakeStore();
    expect(await new MaterialProposalService(store).cancelBySource(actor(), 'crm_order', ORDER_ID)).toBe(2);
  });

  describe('thủ kho tạo đề xuất', () => {
    const lines = [{ materialCode: ' VT-1 ', quantity: 5 }];

    it('từ phiếu yêu cầu xuất: nguồn là phiếu, mã phiếu hiện trên đề xuất, người tạo là thủ kho', async () => {
      const { store, created } = fakeStore();
      await new MaterialProposalService(store).createFromWarehouse(actor(), { sourceId: ORDER_ID.toUpperCase(), sourceCode: 'PX-0001', note: 'Thiếu hàng', lines });
      expect(created[0]).toMatchObject({
        sourceType: 'inventory_issue_request',
        sourceId: ORDER_ID,
        sourceCode: 'PX-0001',
        note: 'Thiếu hàng',
        createdBy: USER_ID,
        lines: [{ materialCode: 'VT-1', quantity: 5 }],
      });
      expect(created[0].idempotencyKey).toMatch(/^warehouse:1{8}-1{4}-4111-8111-1{12}:[0-9a-f]{32}$/);
    });

    it('gửi lại đúng nội dung cùng khoá; đổi dòng thì khoá khác (tạo đề xuất mới, không 409)', async () => {
      const { store, created } = fakeStore();
      const service = new MaterialProposalService(store);
      await service.createFromWarehouse(actor(), { sourceId: ORDER_ID, lines });
      await service.createFromWarehouse(actor(), { sourceId: ORDER_ID, lines });
      await service.createFromWarehouse(actor(), { sourceId: ORDER_ID, lines: [{ materialCode: 'VT-1', quantity: 8 }] });
      expect(created[1].idempotencyKey).toBe(created[0].idempotencyKey);
      expect(created[2].idempotencyKey).not.toBe(created[0].idempotencyKey);
    });

    it('tự lập khi không có phiếu: nguồn là đề xuất tự lập, mỗi lần một mã nguồn riêng', async () => {
      const { store, created } = fakeStore();
      const service = new MaterialProposalService(store);
      await service.createFromWarehouse(actor(), { lines });
      await service.createFromWarehouse(actor(), { lines });
      expect(created.map((item) => item.sourceType)).toEqual(['inventory_manual', 'inventory_manual']);
      expect(created[0].sourceId).toMatch(/^[0-9a-f-]{36}$/);
      expect(created[1].sourceId).not.toBe(created[0].sourceId);
    });

    it('cần quyền ghi và kiểm tra phiếu, dòng', async () => {
      const { store, created } = fakeStore();
      const service = new MaterialProposalService(store);
      await expect(service.createFromWarehouse(actor({ canManage: false, canWriteTransactions: false }), { lines })).rejects.toMatchObject({ statusCode: 403 });
      await expect(service.createFromWarehouse(actor(), { sourceId: 'abc', lines })).rejects.toMatchObject({ code: 'SOURCE_REQUIRED' });
      await expect(service.createFromWarehouse(actor(), { lines: [] })).rejects.toMatchObject({ code: 'LINES_REQUIRED' });
      await expect(service.createFromWarehouse(actor(), { lines: [{ materialCode: 'VT-1', quantity: 0 }] })).rejects.toMatchObject({ code: 'INVALID_QUANTITY' });
      expect(created).toHaveLength(0);
    });
  });
});

describe('MaterialProposalService: hồ sơ mua và tiến độ', () => {
  const INSTANCE_ID = '33333333-3333-4333-8333-333333333333';
  const PROPOSAL_ID = '44444444-4444-4444-8444-444444444444';

  const openProposal = (patch: Partial<MaterialProposal> = {}): MaterialProposal =>
    ({
      id: PROPOSAL_ID,
      code: 'DXVT-000001',
      status: 'OPEN',
      sourceType: 'crm_order',
      sourceId: ORDER_ID,
      lines: [{ id: 'l1', lineNo: 1, materialCode: 'VT-1', materialName: 'VT 1', unit: 'cái', warehouseCode: 'KHO1', quantity: 10, neededOn: null }],
      purchases: [],
      progress: null,
      ...patch,
    }) as unknown as MaterialProposal;

  const order = (over: Record<string, unknown> = {}) => ({
    orderCode: 'MH-1',
    instanceId: INSTANCE_ID,
    instanceStatus: 'running',
    approvalsComplete: true,
    createdAt: '2026-12-20T00:00:00.000Z',
    parentInstanceId: 'p',
    parentCode: 'TU-1',
    parentTitle: 'Tờ trình',
    lines: [{ materialCode: 'VT-1', quantity: 10 }],
    ...over,
  });

  function setup(options: { proposal?: MaterialProposal; orders?: unknown[] | Error; received?: number } = {}) {
    const proposal = options.proposal ?? openProposal();
    const linked: unknown[][] = [];
    const fulfilled: unknown[][] = [];
    const store = {
      ...fakeStore().store,
      get: async () => proposal,
      list: async () => [proposal],
      linkPurchase: async (...args: unknown[]) => {
        linked.push(args);
        return openProposal({ purchases: [{ instanceId: INSTANCE_ID, orderCode: 'MH-1', linkedAt: 'x', linkedBy: null }] });
      },
      findOpenByPurchase: async () => [proposal],
      settleFulfilled: async (...args: unknown[]) => {
        fulfilled.push(args);
        return { ...proposal, status: 'CLOSED' } as MaterialProposal;
      },
    } as unknown as MaterialProposalStore;
    const procedures = {
      listPurchaseOrders: async () => {
        if (options.orders instanceof Error) throw options.orders;
        return options.orders ?? [order()];
      },
    };
    const documents = {
      listBySources: async () => [
        {
          status: 'POSTED',
          sourceId: INSTANCE_ID,
          lines: [{ materialCode: 'VT-1', direction: 'IN', quantity: options.received ?? 0 }],
        },
      ],
    };
    const service = new MaterialProposalService(store, procedures as never, documents as never);
    return { service, linked, fulfilled };
  }

  it('gắn hồ sơ mua có vật tư của đề xuất và trả tiến độ đang mua', async () => {
    const { service, linked } = setup();
    const result = await service.linkPurchase(actor(), PROPOSAL_ID, { instanceId: INSTANCE_ID, orderCode: 'MH-1' });
    expect(linked[0].slice(1, 4)).toEqual([PROPOSAL_ID, INSTANCE_ID, 'MH-1']);
    expect(result.progress?.stage).toBe('PURCHASING');
  });

  it('không gắn hồ sơ mua không có vật tư nào của đề xuất', async () => {
    const { service, linked } = setup({ orders: [order({ lines: [{ materialCode: 'VT-9', quantity: 5 }] })] });
    await expect(service.linkPurchase(actor(), PROPOSAL_ID, { instanceId: INSTANCE_ID, orderCode: 'MH-1' })).rejects.toMatchObject({
      code: 'PURCHASE_NO_MATCH',
      statusCode: 409,
    });
    expect(linked).toHaveLength(0);
  });

  it('không gắn hồ sơ mua đã đóng, không có, hoặc khi thiếu quyền ghi', async () => {
    const closed = setup({ orders: [order({ instanceStatus: 'cancelled' })] });
    await expect(closed.service.linkPurchase(actor(), PROPOSAL_ID, { instanceId: INSTANCE_ID, orderCode: 'MH-1' })).rejects.toMatchObject({
      code: 'PROCEDURE_CLOSED',
    });
    const missing = setup({ orders: [] });
    await expect(missing.service.linkPurchase(actor(), PROPOSAL_ID, { instanceId: INSTANCE_ID, orderCode: 'MH-1' })).rejects.toMatchObject({
      statusCode: 404,
    });
    await expect(
      setup().service.linkPurchase(actor({ canManage: false }), PROPOSAL_ID, { instanceId: INSTANCE_ID, orderCode: 'MH-1' }),
    ).rejects.toMatchObject({ statusCode: 403 });
  });

  it('danh sách có tiến độ; Quy trình lỗi thì vẫn trả danh sách và đánh dấu chưa có tiến độ', async () => {
    const linkedProposal = openProposal({ purchases: [{ instanceId: INSTANCE_ID, orderCode: 'MH-1', linkedAt: 'x', linkedBy: null }] });
    const ok = await setup({ proposal: linkedProposal, received: 4 }).service.list(actor(), {});
    expect(ok[0].progress?.lines[0]).toMatchObject({ received: 4, remaining: 6 });
    const failed = await setup({ proposal: linkedProposal, orders: new Error('503') }).service.list(actor(), {});
    expect(failed[0]).toMatchObject({ progress: null, progressUnavailable: true });
  });

  it('nhập đủ thì tự đóng đề xuất, chưa đủ thì giữ nguyên', async () => {
    const linkedProposal = openProposal({ purchases: [{ instanceId: INSTANCE_ID, orderCode: 'MH-1', linkedAt: 'x', linkedBy: null }] });
    const partial = setup({ proposal: linkedProposal, received: 4 });
    expect(await partial.service.settleFulfilledByPurchase('t1', INSTANCE_ID)).toEqual([]);
    expect(partial.fulfilled).toHaveLength(0);
    const full = setup({ proposal: linkedProposal, received: 10 });
    expect(await full.service.settleFulfilledByPurchase('t1', INSTANCE_ID)).toEqual(['DXVT-000001']);
    expect(full.fulfilled[0]).toEqual(['t1', PROPOSAL_ID, 'Đã nhập đủ theo hồ sơ mua MH-1']);
  });

  describe('duyệt đề xuất', () => {
    const CREATOR = '55555555-5555-4555-8555-555555555555';
    const U1 = '66666666-6666-4666-8666-666666666666';
    const DEF_ID = '99999999-9999-4999-8999-999999999999';
    const INSTANCE = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa';
    const approver = (patch: Partial<InventoryActor> = {}) => actor({ canManage: false, canApproveDocuments: true, canWriteTransactions: false, userId: U1, ...patch });
    const settingsOf = (values: Record<string, unknown>) =>
      ({ settings: { get: async (_t: string, key: string) => (key in values ? { key, value: values[key], version: 1, updatedAt: '' } : null) } }) as never;
    const usersPolicy = { 'proposal.approval': { mode: 'USERS', requirement: 'ANY', userIds: [U1] } };
    const procedurePolicy = { 'proposal.approval': { mode: 'PROCEDURE', requirement: 'ANY', userIds: [], procedureDefinitionId: DEF_ID } };

    /** Store có trạng thái: một đề xuất, trạng thái đổi theo các lệnh. */
    function stateful(initial: 'PENDING_APPROVAL' | 'REJECTED' | 'OPEN' = 'PENDING_APPROVAL') {
      const proposal = { id: PROPOSAL_ID, code: 'DXVT-000001', status: initial, createdBy: CREATOR, sourceCode: null, lines: [], purchases: [] } as unknown as MaterialProposal;
      const state = { status: initial as string, instanceId: null as string | null, round: 1, created: [] as NewMaterialProposal[], decisions: [] as unknown[], outcomes: [] as unknown[] };
      const view = () => ({ ...proposal, status: state.status }) as MaterialProposal;
      const { store } = fakeStore();
      store.create = async (_t, input) => {
        state.created.push(input);
        state.status = input.initialStatus ?? 'OPEN';
        return view();
      };
      store.get = async () => view();
      store.list = async (_t, query) => (query.status && query.status !== state.status ? [] : [view()]);
      store.approvalContexts = async () => new Map([[PROPOSAL_ID, { round: state.round, submittedBy: CREATOR, records: [], procedureInstanceId: state.instanceId }]]);
      store.submit = async (_t, _id, _by, to, instance) => {
        state.status = to;
        state.instanceId = instance?.id ?? null;
        return view();
      };
      store.attachProcedure = async (_t, _id, instance) => {
        state.instanceId = instance.id;
        return view();
      };
      store.decide = async (_t, _id, input) => {
        state.decisions.push(input);
        state.status = input.decision === 'APPROVED' ? 'OPEN' : 'REJECTED';
        return view();
      };
      store.withdraw = async () => {
        state.status = 'REJECTED';
        state.instanceId = null;
        state.round += 1;
        return view();
      };
      store.listPendingProcedure = async () => (state.status === 'PENDING_APPROVAL' && state.instanceId ? [{ id: PROPOSAL_ID, instanceId: state.instanceId }] : []);
      store.applyProcedureOutcome = async (_t, _id, _instance, outcome) => {
        state.outcomes.push(outcome);
        state.status = outcome === 'APPROVED' ? 'OPEN' : 'REJECTED';
        return view();
      };
      return { store, state };
    }
    const fakeProcedures = (status = 'running') => {
      const started: unknown[] = [];
      const cancelled: string[] = [];
      const port = {
        start: async (_t: string, request: unknown) => {
          started.push(request);
          return { id: INSTANCE, code: 'QT-0001' };
        },
        statuses: async () => [{ instanceId: INSTANCE, instanceCode: 'QT-0001', status, currentStepName: 'Trưởng phòng', currentAssigneeName: 'An' }],
        actionable: async () => [INSTANCE],
        cancel: async (_t: string, id: string) => {
          cancelled.push(id);
          return 'cancelled' as const;
        },
        publishedDefinition: async () => null,
        listPublished: async () => [],
      };
      return { port, started, cancelled };
    };
    const make = (store: MaterialProposalStore, values: Record<string, unknown>, port?: ReturnType<typeof fakeProcedures>['port']) =>
      new MaterialProposalService(store, undefined, undefined, undefined, { inventory: settingsOf(values), procedures: port });

    it('mặc định không duyệt: đề xuất từ Bán hàng vào thẳng Chờ xử lý (OPEN)', async () => {
      const { store, state } = stateful();
      await make(store, {}).createFromSource(actor(), request());
      expect(state.created[0].initialStatus).toBe('OPEN');
      const bare = fakeStore();
      await new MaterialProposalService(bare.store).createFromSource(actor(), request());
      expect(bare.created[0].initialStatus).toBe('OPEN');
    });

    it('có duyệt: đề xuất khởi tạo Chờ duyệt, người được chỉ định duyệt xong thì thành Chờ xử lý', async () => {
      const { store, state } = stateful();
      const service = make(store, usersPolicy);
      await service.createFromSource(actor(), request());
      expect(state.created[0].initialStatus).toBe('PENDING_APPROVAL');
      const approved = await service.approve(approver(), PROPOSAL_ID);
      expect(approved.status).toBe('OPEN');
      expect(state.decisions[0]).toMatchObject({ decision: 'APPROVED', slot: `U:${U1}`, completesOn: 'ANY' });
    });

    it('chỉ người được chỉ định duyệt; người lập không tự duyệt; từ chối cần lý do', async () => {
      const { store } = stateful();
      const service = make(store, usersPolicy);
      await expect(service.approve(approver({ userId: '77777777-7777-4777-8777-777777777777' }), PROPOSAL_ID)).rejects.toMatchObject({ statusCode: 403 });
      await expect(service.approve(approver({ userId: CREATOR }), PROPOSAL_ID)).rejects.toMatchObject({ statusCode: 403 });
      await expect(service.approve(actor({ canManage: false, canApproveDocuments: false, userId: U1 }), PROPOSAL_ID)).rejects.toMatchObject({ statusCode: 403 });
      await expect(service.reject(approver(), PROPOSAL_ID, { note: 'x' })).rejects.toMatchObject({ code: 'REJECT_NOTE_REQUIRED' });
      expect((await service.reject(approver(), PROPOSAL_ID, { note: 'Chưa cần mua' })).status).toBe('REJECTED');
    });

    it('thu hồi đề xuất Chờ duyệt thành Bị từ chối rồi gửi lại; người lạ không thu hồi được', async () => {
      const { store, state } = stateful();
      const service = make(store, usersPolicy);
      await expect(service.withdraw(actor({ canManage: false, canWriteTransactions: true, userId: U1 }), PROPOSAL_ID)).rejects.toMatchObject({ statusCode: 403 });
      expect((await service.withdraw(actor({ canManage: false, canWriteTransactions: true, userId: CREATOR }), PROPOSAL_ID)).status).toBe('REJECTED');
      expect(state.round).toBe(2);
      expect((await service.submit(actor({ canManage: false, canWriteTransactions: true, userId: CREATOR }), PROPOSAL_ID)).status).toBe('PENDING_APPROVAL');
    });

    it('chỉ đề xuất đã duyệt (OPEN) mới có tiến độ; danh sách lọc "chờ tôi duyệt"', async () => {
      const { store } = stateful();
      const service = make(store, usersPolicy);
      const mine = await service.list(approver(), { awaitingMe: true });
      expect(mine).toHaveLength(1);
      expect(mine[0].approval).toMatchObject({ canApprove: true, canWithdraw: false });
      expect(mine[0].progress ?? null).toBeNull();
      expect(await service.list(approver({ userId: '77777777-7777-4777-8777-777777777777' }), { awaitingMe: true })).toHaveLength(0);
    });

    it('theo quy trình: tạo xong mở hồ sơ ở Quy trình; Quy trình lỗi thì vẫn lưu Chờ duyệt để gửi lại', async () => {
      const ok = stateful();
      const { port, started } = fakeProcedures();
      await make(ok.store, procedurePolicy, port).createFromSource(actor(), request({ actorUserId: CREATOR }));
      expect(started[0]).toMatchObject({ definitionId: DEF_ID, sourceType: 'inventory_material_proposal', sourceId: PROPOSAL_ID, initiatedBy: CREATOR });
      expect(ok.state.instanceId).toBe(INSTANCE);

      const bad = stateful();
      const down = { ...fakeProcedures().port, start: async () => Promise.reject(new InventoryError('PROCEDURE_UNAVAILABLE', 'lỗi', 503)) };
      const created = await make(bad.store, procedurePolicy, down).createFromSource(actor(), request({ actorUserId: CREATOR }));
      expect(created.status).toBe('PENDING_APPROVAL');
      expect(bad.state.instanceId).toBeNull();
      const retry = fakeProcedures();
      await make(bad.store, procedurePolicy, retry.port).submit(actor({ userId: CREATOR }), PROPOSAL_ID);
      expect(bad.state.instanceId).toBe(INSTANCE);
    });

    it('theo quy trình: duyệt ở Kho bị chặn 409; đọc danh sách đối soát kết quả (hoàn thành = OPEN, từ chối = REJECTED)', async () => {
      const done = stateful();
      done.state.instanceId = INSTANCE;
      const service = make(done.store, procedurePolicy, fakeProcedures('completed').port);
      await expect(service.approve(approver(), PROPOSAL_ID)).rejects.toMatchObject({ statusCode: 409, code: 'APPROVAL_VIA_PROCEDURE' });
      const list = await service.list(approver(), {});
      expect(done.state.outcomes).toEqual(['APPROVED']);
      expect(list[0].status).toBe('OPEN');

      const rejected = stateful();
      rejected.state.instanceId = INSTANCE;
      await make(rejected.store, procedurePolicy, fakeProcedures('rejected').port).list(approver(), {});
      expect(rejected.state.outcomes).toEqual(['REJECTED']);
      const cancelled = stateful();
      cancelled.state.instanceId = INSTANCE;
      await make(cancelled.store, procedurePolicy, fakeProcedures('cancelled').port).syncProcedure('t1');
      expect(cancelled.state.outcomes).toEqual(['CANCELLED']);
    });

    it('theo quy trình: đang chạy thì trả trạng thái và người được giao; thu hồi huỷ hồ sơ ở Quy trình', async () => {
      const running = stateful();
      running.state.instanceId = INSTANCE;
      const { port, cancelled } = fakeProcedures('running');
      const service = make(running.store, procedurePolicy, port);
      const [proposal] = await service.list(approver(), {});
      expect(proposal.approval).toMatchObject({ canApprove: false, procedure: { instanceId: INSTANCE, actionable: true, currentStepName: 'Trưởng phòng' } });
      await service.withdraw(actor({ canManage: false, canWriteTransactions: true, userId: CREATOR }), PROPOSAL_ID);
      expect(cancelled).toEqual([INSTANCE]);
    });
  });
});
