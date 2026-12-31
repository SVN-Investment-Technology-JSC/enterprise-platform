import { randomUUID } from 'node:crypto';
import { InventoryApplication, type InventoryActor } from './application/inventory.application.js';
import { MaterialProposalService } from './application/material-proposal.service.js';
import { PurchasingService } from './application/purchasing.service.js';
import { StockDocumentService } from './application/stock-document.service.js';
import { PostgresInventoryStore } from './infrastructure/postgres-inventory-store.js';
import { PostgresMaterialProposalStore } from './infrastructure/postgres-material-proposal.store.js';
import { PostgresPurchasingStore } from './infrastructure/postgres-purchasing.store.js';
import { PostgresStockDocumentStore } from './infrastructure/postgres-stock-document.store.js';
import { INVENTORY_TEST_ADMIN_URL, TestInventoryDatabase } from './inventory-test-support.js';

const integration = INVENTORY_TEST_ADMIN_URL ? describe : describe.skip;

integration('Mua hàng của Kho: nhà cung cấp, đơn mua, nhu cầu cần mua', () => {
  const tenantId = randomUUID();
  let database: TestInventoryDatabase;
  let app: InventoryApplication;
  let purchasing: PurchasingService;
  let proposals: MaterialProposalService;
  let proposalStore: PostgresMaterialProposalStore;
  let inventoryStore: PostgresInventoryStore;
  let documentStore: PostgresStockDocumentStore;
  let purchasingStore: PostgresPurchasingStore;

  const actor = (rights: Partial<InventoryActor>): InventoryActor => ({
    tenantId,
    userId: randomUUID(),
    displayName: 'Thủ kho',
    canManage: false,
    canWriteTransactions: true,
    ...rights,
  });
  const clerk = actor({});
  const reader = actor({ canWriteTransactions: false });
  const admin = actor({ canManage: true });

  async function rejection(promise: Promise<unknown>): Promise<{ statusCode: number; code: string; message: string }> {
    try {
      await promise;
    } catch (error) {
      return error as { statusCode: number; code: string; message: string };
    }
    throw new Error('expected rejection');
  }

  async function proposal(lines: { materialCode: string; quantity: number }[]) {
    return proposalStore.create(tenantId, {
      idempotencyKey: `test:${randomUUID()}`,
      requestHash: randomUUID().replace(/-/g, '').padEnd(64, '0'),
      sourceType: 'crm_order',
      sourceId: randomUUID(),
      sourceCode: 'DH-TEST',
      note: null,
      createdBy: null,
      lines: lines.map((line) => ({ ...line, warehouseCode: 'MH-KHO' })),
    });
  }

  beforeAll(async () => {
    database = await TestInventoryDatabase.create(INVENTORY_TEST_ADMIN_URL as string);
    const store = new PostgresInventoryStore(database.references, database.pools);
    inventoryStore = store;
    documentStore = new PostgresStockDocumentStore(database.references, database.pools);
    app = new InventoryApplication(store, documentStore);
    await app.createWarehouse(admin, { code: 'MH-KHO', name: 'Kho mua hàng' });
    await app.createMaterial(admin, { code: 'MH-A', name: 'Vật tư A', category: 'CONSUMABLE', unit: 'Cái' });
    await app.createMaterial(admin, { code: 'MH-B', name: 'Vật tư B', category: 'CONSUMABLE', unit: 'Mét' });
    await app.createMaterial(admin, { code: 'MH-DV', name: 'Dịch vụ lắp đặt', category: 'CONSUMABLE', unit: 'Lần', kind: 'SERVICE' });
    proposalStore = new PostgresMaterialProposalStore(database.references, database.pools);
    purchasingStore = new PostgresPurchasingStore(database.references, database.pools);
    proposals = new MaterialProposalService(proposalStore, undefined, documentStore, purchasingStore);
    purchasing = new PurchasingService(purchasingStore, store, undefined, {
      documents: documentStore,
      store,
      inventory: app,
      stockDocuments: new StockDocumentService(documentStore, store),
      proposals,
    });
  }, 120_000);

  afterAll(async () => {
    await database?.drop();
  }, 60_000);

  it('nhà cung cấp: mã tự cấp, mã gõ tay viết hoa, mã trùng 409, sửa không đổi mã, ngừng dùng', async () => {
    const first = await purchasing.createSupplier(clerk, { name: 'Công ty Alpha', phone: '0900000001' });
    expect(first.code).toMatch(/^NCC-\d{6}$/);
    const second = await purchasing.createSupplier(clerk, { code: 'beta-01', name: 'Công ty Beta' });
    expect(second.code).toBe('BETA-01');
    expect((await rejection(purchasing.createSupplier(clerk, { code: 'BETA-01', name: 'Trùng mã' }))).statusCode).toBe(409);
    const updated = await purchasing.updateSupplier(clerk, first.id, { name: 'Công ty Alpha VN', code: 'KHAC' } as never);
    expect(updated).toMatchObject({ code: first.code, name: 'Công ty Alpha VN', phone: '0900000001' });
    await purchasing.updateSupplier(clerk, second.id, { isActive: false });
    const active = await purchasing.listSuppliers(reader, {});
    expect(active.map((item) => item.code)).toEqual(expect.arrayContaining([first.code]));
    expect(active.map((item) => item.code)).not.toContain('BETA-01');
    expect((await purchasing.listSuppliers(reader, { status: 'all' })).map((item) => item.code)).toContain('BETA-01');
    expect((await rejection(purchasing.createSupplier(reader, { name: 'Không quyền' }))).statusCode).toBe(403);
  });

  it('đơn mua: tạo nháp, gộp hai đề xuất vào một dòng, tách một đề xuất ra hai đơn, tiến độ và nhu cầu cập nhật', async () => {
    const alpha = await purchasing.createSupplier(clerk, { name: 'NCC Gộp 1' });
    const gamma = await purchasing.createSupplier(clerk, { name: 'NCC Gộp 2' });
    const p1 = await proposal([{ materialCode: 'MH-A', quantity: 10 }, { materialCode: 'MH-B', quantity: 5 }]);
    const p2 = await proposal([{ materialCode: 'MH-A', quantity: 6 }]);
    const [p1a, p1b] = p1.lines;
    const [p2a] = p2.lines;

    // Gộp: một dòng mua A = 16 phục vụ hai đề xuất; B mua ở NCC khác (tách).
    const merged = await purchasing.createOrder(clerk, {
      supplierId: alpha.id,
      lines: [{ materialCode: 'MH-A', quantity: 16, unitPrice: 1500.5, sources: [{ proposalLineId: p1a.id, quantity: 10 }, { proposalLineId: p2a.id, quantity: 6 }] }],
    });
    expect(merged.code).toMatch(/^DMH-\d{6}$/);
    expect(merged.status).toBe('DRAFT');
    expect(merged.subtotal).toBe(24008);
    expect(merged.lines[0].sources).toHaveLength(2);
    const split = await purchasing.createOrder(clerk, {
      supplierId: gamma.id,
      lines: [{ materialCode: 'MH-B', quantity: 3, unitPrice: 10, sources: [{ proposalLineId: p1b.id, quantity: 3 }] }],
    });

    // Còn lại 2 của dòng B: tách tiếp sang đơn khác được, vượt thì 409 và báo còn bao nhiêu.
    const over = await rejection(
      purchasing.createOrder(clerk, { supplierId: alpha.id, lines: [{ materialCode: 'MH-B', quantity: 3, sources: [{ proposalLineId: p1b.id, quantity: 3 }] }] }),
    );
    expect(over).toMatchObject({ statusCode: 409, code: 'SOURCE_EXCEEDS_NEED' });
    expect(over.message).toContain('chỉ còn cần mua thêm 2');

    const demand = await purchasing.demand(reader);
    const mine = demand.filter((line) => [p1.id, p2.id].includes(line.proposalId));
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ proposalCode: p1.code, materialCode: 'MH-B', needed: 5, ordered: 3, remaining: 2 });

    const listed = await proposals.list(reader, {});
    const progress = listed.find((item) => item.id === p1.id);
    expect(progress?.progress?.stage).toBe('PURCHASING');
    expect(progress?.progress?.lines.map((line) => [line.materialCode, line.ordered])).toEqual([['MH-A', 10], ['MH-B', 3]]);
    expect(progress?.purchaseOrders?.map((order) => [order.code, order.quantity])).toEqual([[merged.code, 10], [split.code, 3]]);

    // Sửa đơn nháp thay toàn bộ nội dung; huỷ trả phần nhu cầu về.
    const replaced = await purchasing.replaceOrder(clerk, split.id, {
      supplierId: gamma.id,
      note: 'đổi ghi chú',
      lines: [{ materialCode: 'MH-B', quantity: 5, sources: [{ proposalLineId: p1b.id, quantity: 5 }] }],
    });
    expect(replaced.lines[0].quantity).toBe(5);
    expect((await purchasing.demand(reader)).some((line) => line.proposalLineId === p1b.id)).toBe(false);
    await purchasing.cancelOrder(clerk, split.id, { note: 'không mua nữa' });
    expect((await purchasing.demand(reader)).find((line) => line.proposalLineId === p1b.id)?.remaining).toBe(5);

    // Duyệt rồi không sửa được; huỷ được đơn đã duyệt; huỷ lần hai 409.
    const confirmed = await purchasing.submitOrder(clerk, merged.id);
    expect(confirmed.status).toBe('APPROVED');
    expect(confirmed.approvedAt).not.toBeNull();
    expect((await rejection(purchasing.replaceOrder(clerk, merged.id, { supplierId: alpha.id, lines: [{ materialCode: 'MH-A', quantity: 1 }] }))).statusCode).toBe(409);
    expect((await purchasing.cancelOrder(clerk, merged.id, {})).status).toBe('CANCELLED');
    expect((await rejection(purchasing.cancelOrder(clerk, merged.id, {}))).statusCode).toBe(409);
  });

  it('luật dữ liệu: nhà cung cấp ngừng dùng, vật tư lạ, nguồn sai vật tư, đề xuất đã đóng, danh sách rỗng, quyền', async () => {
    const supplier = await purchasing.createSupplier(clerk, { name: 'NCC Luật' });
    const retired = await purchasing.createSupplier(clerk, { name: 'NCC Ngừng', isActive: false });
    const p = await proposal([{ materialCode: 'MH-A', quantity: 4 }]);
    const lineId = p.lines[0].id;
    expect((await rejection(purchasing.createOrder(clerk, { supplierId: retired.id, lines: [{ materialCode: 'MH-A', quantity: 1 }] }))).code).toBe('SUPPLIER_INACTIVE');
    expect((await rejection(purchasing.createOrder(clerk, { supplierId: supplier.id, lines: [{ materialCode: 'KHONG-CO', quantity: 1 }] }))).statusCode).toBe(404);
    expect((await rejection(purchasing.createOrder(clerk, { supplierId: supplier.id, lines: [{ materialCode: 'MH-B', quantity: 1, sources: [{ proposalLineId: lineId, quantity: 1 }] }] }))).code).toBe('SOURCE_MATERIAL_MISMATCH');
    expect((await rejection(purchasing.createOrder(clerk, { supplierId: supplier.id, lines: [{ materialCode: 'MH-A', quantity: 1, sources: [{ proposalLineId: lineId, quantity: 2 }] }] }))).code).toBe('SOURCE_EXCEEDS_LINE');
    expect((await rejection(purchasing.createOrder(clerk, { supplierId: supplier.id, lines: [] }))).statusCode).toBe(400);
    expect((await rejection(purchasing.createOrder(clerk, { supplierId: supplier.id, lines: [{ materialCode: 'MH-DV', quantity: 1 }] }))).code).toBe('SERVICE_NOT_PURCHASABLE');
    expect((await rejection(purchasing.createOrder(clerk, { supplierId: supplier.id, lines: [{ materialCode: 'MH-A', quantity: 1, unitPrice: -1 }] }))).code).toBe('INVALID_PRICE');
    expect((await rejection(purchasing.createOrder(reader, { supplierId: supplier.id, lines: [{ materialCode: 'MH-A', quantity: 1 }] }))).statusCode).toBe(403);

    const order = await purchasing.createOrder(clerk, { supplierId: supplier.id, lines: [{ materialCode: 'MH-A', quantity: 4, sources: [{ proposalLineId: lineId, quantity: 4 }] }] });
    await proposals.cancel(clerk, p.id, {});
    expect((await rejection(purchasing.submitOrder(clerk, order.id))).code).toBe('PROPOSAL_NOT_OPEN');
    expect((await rejection(purchasing.createOrder(clerk, { supplierId: supplier.id, lines: [{ materialCode: 'MH-A', quantity: 1, sources: [{ proposalLineId: lineId, quantity: 1 }] }] }))).code).toBe('PROPOSAL_NOT_OPEN');
    expect((await purchasing.listOrders(reader, { proposalId: p.id })).map((item) => item.id)).toEqual([order.id]);
    expect((await purchasing.listOrders(reader, { search: 'NCC Luật', status: 'DRAFT' })).length).toBeGreaterThan(0);
    expect((await rejection(purchasing.getOrder(reader, randomUUID()))).statusCode).toBe(404);
  });

  it('duyệt song song: gửi -> hai người đích danh duyệt -> Đã duyệt; từ chối -> sửa lại -> gửi lại vòng mới', async () => {
    const first = actor({ canApproveDocuments: true });
    const second = actor({ canApproveDocuments: true });
    await app.updateSetting(admin, 'purchase.approval', {
      value: { mode: 'USERS', requirement: 'ALL', allowSelfApproval: false, userIds: [first.userId, second.userId] },
    });
    const supplier = await purchasing.createSupplier(clerk, { name: 'NCC Duyệt' });
    const draft = () => purchasing.createOrder(clerk, { supplierId: supplier.id, lines: [{ materialCode: 'MH-A', quantity: 2 }] });

    const order = await draft();
    const pending = await purchasing.submitOrder(clerk, order.id);
    expect(pending.status).toBe('PENDING_APPROVAL');
    expect(pending.approval).toMatchObject({ canApprove: false, canWithdraw: true });
    expect((await purchasing.listOrders(first, { awaitingMe: true })).map((item) => item.id)).toContain(order.id);
    expect((await rejection(purchasing.approveOrder(clerk, order.id))).statusCode).toBe(403);
    expect((await rejection(purchasing.replaceOrder(clerk, order.id, { supplierId: supplier.id, lines: [{ materialCode: 'MH-A', quantity: 1 }] }))).statusCode).toBe(409);

    expect((await purchasing.approveOrder(first, order.id)).status).toBe('PENDING_APPROVAL');
    expect((await rejection(purchasing.approveOrder(first, order.id))).statusCode).toBe(403);
    expect((await purchasing.listOrders(first, { awaitingMe: true })).map((item) => item.id)).not.toContain(order.id);
    const approved = await purchasing.approveOrder(second, order.id);
    expect(approved.status).toBe('APPROVED');
    expect(approved.approvedBy).toBe(second.userId);
    expect(approved.approval?.approvals.map((entry) => entry.userId)).toEqual([first.userId, second.userId]);

    const other = await draft();
    await purchasing.submitOrder(clerk, other.id);
    expect((await rejection(purchasing.rejectOrder(first, other.id, { note: 'x' }))).code).toBe('REJECT_NOTE_REQUIRED');
    const rejected = await purchasing.rejectOrder(first, other.id, { note: 'Giá chưa hợp lý' });
    expect(rejected.status).toBe('REJECTED');
    expect(rejected.rejectNote).toBe('Giá chưa hợp lý');
    const fixed = await purchasing.replaceOrder(clerk, other.id, { supplierId: supplier.id, lines: [{ materialCode: 'MH-A', quantity: 3 }] });
    expect(fixed.status).toBe('DRAFT');
    expect(fixed.rejectNote).toBeNull();
    await purchasing.submitOrder(clerk, other.id);
    // Vòng mới: quyết định cũ không còn tính, hai người lại phải duyệt.
    expect((await purchasing.approveOrder(first, other.id)).status).toBe('PENDING_APPROVAL');
    expect((await purchasing.approveOrder(second, other.id)).status).toBe('APPROVED');

    const third = await draft();
    await purchasing.submitOrder(clerk, third.id);
    expect((await purchasing.withdrawOrder(clerk, third.id)).status).toBe('DRAFT');
    await app.updateSetting(admin, 'purchase.approval', { value: { mode: 'NOT_APPLICABLE' } });
    expect((await purchasing.submitOrder(clerk, third.id)).status).toBe('APPROVED');
  });

  it('nhập kho theo đơn mua: một phần -> đủ, đóng đề xuất, chống nhập đôi, chặn vượt và huỷ sau khi nhập', async () => {
    await app.updateSetting(admin, 'purchase.approval', { value: { mode: 'NOT_APPLICABLE' } });
    const supplier = await purchasing.createSupplier(clerk, { name: 'NCC Nhập kho', address: 'Số 1 Đường A' });
    const p1 = await proposal([{ materialCode: 'MH-A', quantity: 10 }]);
    const p2 = await proposal([{ materialCode: 'MH-A', quantity: 6 }]);
    const order = await purchasing.createOrder(clerk, {
      supplierId: supplier.id,
      lines: [
        {
          materialCode: 'MH-A',
          quantity: 16,
          unitPrice: 2000,
          sources: [
            { proposalLineId: p1.lines[0].id, quantity: 10 },
            { proposalLineId: p2.lines[0].id, quantity: 6 },
          ],
        },
      ],
    });
    const lineId = order.lines[0].id;
    const receipt = (quantity: number, key = randomUUID()) => ({ receiptKey: key, warehouseCode: 'MH-KHO', invoiceNumber: 'HD-77', lines: [{ orderLineId: lineId, quantity }] });
    const onHand = async () => Number((await app.getStockLevel(admin, 'MH-A', 'MH-KHO'))?.quantity ?? 0);
    const before = await onHand();

    // Chưa duyệt: không nhập được.
    expect((await rejection(purchasing.receive(clerk, order.id, receipt(1)))).code).toBe('PURCHASE_ORDER_STATE');
    await purchasing.submitOrder(clerk, order.id);

    const firstKey = randomUUID();
    const first = await purchasing.receive(clerk, order.id, receipt(10, firstKey));
    expect(first.document).toMatchObject({ status: 'POSTED', warehouseCode: 'MH-KHO' });
    expect(first.order.status).toBe('PARTIALLY_RECEIVED');
    expect(first.order.lines[0]).toMatchObject({ received: 10, remaining: 6 });
    expect(first.order.receipts?.map((item) => item.id)).toEqual([first.document.id]);
    expect(await onHand()).toBe(before + 10);

    // Gửi lại cùng khoá: trả phiếu cũ, tồn không đổi.
    const replay = await purchasing.receive(clerk, order.id, receipt(10, firstKey));
    expect(replay).toMatchObject({ replayed: true, document: { id: first.document.id } });
    expect(await onHand()).toBe(before + 10);
    expect((await rejection(purchasing.receive(clerk, order.id, receipt(9, firstKey)))).statusCode).toBe(409);

    // Đề xuất 1 (cần 10) đã đủ phần nhập chia theo tỉ lệ nguồn? Mới nhập 10/16: p1 nhận 6.25, chưa đủ.
    const mid = (await proposals.list(reader, {})).find((item) => item.id === p1.id);
    expect(mid?.progress?.lines[0]).toMatchObject({ ordered: 10, received: 6.25 });
    expect(mid?.status).toBe('OPEN');

    // Vượt số còn phải nhập (còn 6), huỷ đơn đã nhập hàng đều bị chặn.
    expect(await rejection(purchasing.receive(clerk, order.id, receipt(7)))).toMatchObject({ code: 'RECEIVE_EXCEEDS_ORDER', statusCode: 409 });
    expect((await rejection(purchasing.cancelOrder(clerk, order.id, {}))).statusCode).toBe(409);
    expect((await rejection(purchasing.receive(reader, order.id, receipt(1)))).statusCode).toBe(403);

    const second = await purchasing.receive(clerk, order.id, receipt(6));
    expect(second.order.status).toBe('RECEIVED');
    expect(second.order.lines[0]).toMatchObject({ received: 16, remaining: 0 });
    expect(second.order.receipts).toHaveLength(2);
    expect(await onHand()).toBe(before + 16);
    expect((await purchasing.getOrder(reader, order.id)).status).toBe('RECEIVED');
    expect((await rejection(purchasing.receive(clerk, order.id, receipt(1)))).code).toBe('PURCHASE_ORDER_STATE');

    // Cả hai đề xuất nhập đủ nên tự đóng.
    const closed = (await proposals.list(reader, { status: 'CLOSED' })).map((item) => item.id);
    expect(closed).toEqual(expect.arrayContaining([p1.id, p2.id]));
  });

  describe('duyệt đề xuất, Mua cho, cờ bắt buộc và gợi ý nhu cầu', () => {
    const approverA = actor({ canApproveDocuments: true });
    const DEF_ID = randomUUID();
    const INSTANCE = randomUUID();

    /** Quy trình giả: hồ sơ mở ra ở trạng thái `state.status`, test đổi trạng thái để mô phỏng người duyệt ở Quy trình. */
    function fakeProcedures() {
      const state = { status: 'running', started: [] as unknown[], cancelled: [] as string[] };
      const port = {
        start: async (_tenant: string, request: unknown) => {
          state.started.push(request);
          return { id: INSTANCE, code: 'QT-0001' };
        },
        statuses: async () => [{ instanceId: INSTANCE, instanceCode: 'QT-0001', status: state.status, currentStepName: 'Trưởng phòng', currentAssigneeName: 'An' }],
        actionable: async () => [INSTANCE],
        cancel: async (_tenant: string, id: string) => {
          state.cancelled.push(id);
          return 'cancelled' as const;
        },
        publishedDefinition: async () => ({ id: DEF_ID, code: 'QT', name: 'Duyệt đề xuất' }),
        listPublished: async () => [],
      };
      return { port, state };
    }
    const proposalService = (port?: ReturnType<typeof fakeProcedures>['port']) =>
      new MaterialProposalService(proposalStore, undefined, documentStore, purchasingStore, { inventory: inventoryStore, procedures: port });
    const orderService = (proposalsService: MaterialProposalService, port?: ReturnType<typeof fakeProcedures>['port']) =>
      new PurchasingService(purchasingStore, inventoryStore, undefined, undefined, port, proposalsService);
    const fromSales = (service: MaterialProposalService, materialCode: string, quantity: number, createdBy?: string) =>
      service.createFromSource(clerk, {
        idempotencyKey: `test:${randomUUID()}`,
        sourceType: 'crm_order',
        sourceId: randomUUID(),
        sourceCode: 'DB-DUYET',
        actorUserId: createdBy ?? clerk.userId,
        lines: [{ materialCode, warehouseCode: 'MH-KHO', quantity }],
      });
    const demandOf = async (service: PurchasingService, proposalId: string) =>
      (await service.demand(reader)).filter((line) => line.proposalId === proposalId);

    afterAll(async () => {
      await app.updateSetting(admin, 'proposal.approval', { value: { mode: 'NOT_APPLICABLE' } });
      await app.updateSetting(admin, 'purchase.rules', { value: { requireApprovedProposal: false } });
    });

    it('mặc định không duyệt: đề xuất vào thẳng Chờ xử lý và có trong nhu cầu cần mua', async () => {
      const service = proposalService();
      const created = await fromSales(service, 'MH-A', 4);
      expect(created.status).toBe('OPEN');
      expect(await demandOf(orderService(service), created.id)).toHaveLength(1);
    });

    it('bật duyệt (người đích danh): Chờ duyệt không vào nhu cầu; duyệt xong mới vào; từ chối thì không; gửi lại được', async () => {
      await app.updateSetting(admin, 'proposal.approval', { value: { mode: 'USERS', requirement: 'ANY', allowSelfApproval: false, userIds: [approverA.userId] } });
      const service = proposalService();
      const orders = orderService(service);
      const created = await fromSales(service, 'MH-A', 7);
      expect(created.status).toBe('PENDING_APPROVAL');
      expect(await demandOf(orders, created.id)).toHaveLength(0);
      expect((await service.list(approverA, { awaitingMe: true })).map((item) => item.id)).toContain(created.id);
      expect((await service.list(reader, { awaitingMe: true })).map((item) => item.id)).not.toContain(created.id);
      expect((await rejection(service.approve(clerk, created.id))).statusCode).toBe(403);
      // Đóng không áp dụng cho đề xuất chưa duyệt: không đổi trạng thái.
      expect((await service.close(admin, created.id, { note: 'x' })).status).toBe('PENDING_APPROVAL');

      const approved = await service.approve(approverA, created.id);
      expect(approved.status).toBe('OPEN');
      expect(approved.approval?.approvals[0]).toMatchObject({ userId: approverA.userId, decision: 'APPROVED' });
      expect(await demandOf(orders, created.id)).toHaveLength(1);
      expect((await rejection(service.approve(approverA, created.id))).statusCode).toBeGreaterThanOrEqual(400);

      const second = await fromSales(service, 'MH-B', 3);
      expect((await service.reject(approverA, second.id, { note: 'Chưa cần mua' })).status).toBe('REJECTED');
      expect(await demandOf(orders, second.id)).toHaveLength(0);
      const resubmitted = await service.submit(clerk, second.id);
      expect(resubmitted.status).toBe('PENDING_APPROVAL');
      expect((await service.withdraw(clerk, second.id)).status).toBe('REJECTED');
      await app.updateSetting(admin, 'proposal.approval', { value: { mode: 'NOT_APPLICABLE' } });
      expect((await service.submit(clerk, second.id)).status).toBe('OPEN');
    });

    it('theo quy trình: mở hồ sơ, đối soát Hoàn thành thì thành Chờ xử lý; Từ chối thì Bị từ chối; chặn duyệt tại Kho', async () => {
      const { port, state } = fakeProcedures();
      const procedureApp = new InventoryApplication(inventoryStore, documentStore, undefined, undefined, undefined, port);
      expect((await rejection(procedureApp.updateSetting(admin, 'proposal.approval', { value: { mode: 'PROCEDURE' } }))).code).toBe('VALIDATION');
      await procedureApp.updateSetting(admin, 'proposal.approval', { value: { mode: 'PROCEDURE', requirement: 'ANY', userIds: [], procedureDefinitionId: DEF_ID } });
      const service = proposalService(port);
      const orders = orderService(service, port);

      const created = await fromSales(service, 'MH-A', 5);
      expect(created.status).toBe('PENDING_APPROVAL');
      expect(state.started[0]).toMatchObject({ definitionId: DEF_ID, sourceType: 'inventory_material_proposal', sourceId: created.id });
      const listed = (await service.list(approverA, {})).find((item) => item.id === created.id);
      expect(listed?.approval).toMatchObject({ mode: 'PROCEDURE', canApprove: false, procedure: { instanceId: INSTANCE, instanceCode: 'QT-0001', actionable: true } });
      expect((await rejection(service.approve(approverA, created.id))).code).toBe('APPROVAL_VIA_PROCEDURE');
      expect(await demandOf(orders, created.id)).toHaveLength(0);

      state.status = 'completed';
      expect((await demandOf(orders, created.id))).toHaveLength(1);
      expect((await service.list(reader, { status: 'OPEN' })).map((item) => item.id)).toContain(created.id);

      // Hồ sơ khác bị từ chối ở Quy trình.
      state.status = 'running';
      const other = await fromSales(service, 'MH-B', 2);
      state.status = 'rejected';
      const afterReject = (await service.list(reader, {})).find((item) => item.id === other.id);
      expect(afterReject?.status).toBe('REJECTED');
      await app.updateSetting(admin, 'proposal.approval', { value: { mode: 'NOT_APPLICABLE' } });
    });

    it('cờ bắt buộc đề xuất đã duyệt: đơn không nguồn bị chặn khi gửi; đơn có nguồn đề xuất đã duyệt thì qua; tắt cờ thì qua', async () => {
      const service = proposalService();
      const orders = orderService(service);
      const supplier = await orders.createSupplier(clerk, { name: 'NCC Cờ' });
      const approved = await fromSales(service, 'MH-A', 6);
      await app.updateSetting(admin, 'purchase.rules', { value: { requireApprovedProposal: true } });

      const free = await orders.createOrder(clerk, { supplierId: supplier.id, lines: [{ materialCode: 'MH-A', quantity: 2 }] });
      expect(free.purpose).toBe('STOCK');
      expect(free.proposalApproved).toBe('NONE');
      expect((await rejection(orders.submitOrder(clerk, free.id))).code).toBe('PROPOSAL_APPROVAL_REQUIRED');

      const linked = await orders.createOrder(clerk, {
        supplierId: supplier.id,
        lines: [{ materialCode: 'MH-A', quantity: 6, sources: [{ proposalLineId: approved.lines[0].id, quantity: 6 }] }],
      });
      expect(linked).toMatchObject({ purpose: 'PROPOSAL', proposalApproved: 'APPROVED' });
      expect((await orders.submitOrder(clerk, linked.id)).status).toBe('APPROVED');

      await app.updateSetting(admin, 'purchase.rules', { value: { requireApprovedProposal: false } });
      expect((await orders.submitOrder(clerk, free.id)).status).toBe('APPROVED');
    });

    it('mua trước đề xuất: đơn gắn đề xuất chưa duyệt báo PENDING, "Mua cho" lưu và đọc lại đúng', async () => {
      await app.updateSetting(admin, 'proposal.approval', { value: { mode: 'USERS', requirement: 'ANY', allowSelfApproval: false, userIds: [approverA.userId] } });
      const service = proposalService();
      const orders = orderService(service);
      const supplier = await orders.createSupplier(clerk, { name: 'NCC Mua trước' });
      const pending = await fromSales(service, 'MH-B', 9);
      expect(pending.status).toBe('PENDING_APPROVAL');
      const order = await orders.createOrder(clerk, {
        supplierId: supplier.id,
        purpose: 'SALES_ORDER',
        purposeRefs: [{ type: 'SALES_ORDER', code: 'DB-0001', label: 'Đơn bán DB-0001' }, { type: 'PROJECT', code: 'DA-7' }],
        lines: [{ materialCode: 'MH-B', quantity: 9, sources: [{ proposalLineId: pending.lines[0].id, quantity: 9 }] }],
      });
      expect(order).toMatchObject({ purpose: 'SALES_ORDER', proposalApproved: 'PENDING' });
      expect(order.purposeRefs).toEqual([{ type: 'SALES_ORDER', code: 'DB-0001', label: 'Đơn bán DB-0001' }, { type: 'PROJECT', code: 'DA-7', label: null }]);
      expect((await orders.getOrder(reader, order.id)).purposeRefs).toHaveLength(2);
      await service.approve(approverA, pending.id);
      expect((await orders.getOrder(reader, order.id)).proposalApproved).toBe('APPROVED');
      await app.updateSetting(admin, 'proposal.approval', { value: { mode: 'NOT_APPLICABLE' } });
    });

    it('nhu cầu cần mua: gợi ý số đang về (đơn mở trừ phần đã gắn nguồn) và nhà cung cấp, giá của đơn đã duyệt gần nhất', async () => {
      const service = proposalService();
      const orders = orderService(service);
      await app.createMaterial(admin, { code: 'MH-GOI-Y', name: 'Vật tư gợi ý', category: 'CONSUMABLE', unit: 'Cái' });
      const supplier = await orders.createSupplier(clerk, { code: 'NCC-GY', name: 'NCC Gợi ý' });
      // Chưa từng mua: không có gợi ý.
      const first = await fromSales(service, 'MH-GOI-Y', 20);
      const empty = (await demandOf(orders, first.id))[0];
      expect(empty).toMatchObject({ incoming: 0, lastSupplier: null, lastUnitPrice: null });

      // Ngày 7: đặt 10 cho đề xuất (đã duyệt), ngày 8 còn 10 chưa gắn: thêm một đơn 25 chỉ gắn 5 => đang về dư 20.
      const day7 = await orders.createOrder(clerk, {
        supplierId: supplier.id,
        lines: [{ materialCode: 'MH-GOI-Y', quantity: 10, unitPrice: 150000, sources: [{ proposalLineId: first.lines[0].id, quantity: 10 }] }],
      });
      await orders.submitOrder(clerk, day7.id);
      const surplus = await orders.createOrder(clerk, {
        supplierId: supplier.id,
        lines: [{ materialCode: 'MH-GOI-Y', quantity: 25, unitPrice: 160000, sources: [{ proposalLineId: first.lines[0].id, quantity: 5 }] }],
      });
      await orders.submitOrder(clerk, surplus.id);
      const line = (await demandOf(orders, first.id))[0];
      expect(line).toMatchObject({ needed: 20, ordered: 15, remaining: 5, incoming: 20, lastUnitPrice: 160000 });
      expect(line.lastSupplier).toMatchObject({ code: 'NCC-GY', name: 'NCC Gợi ý' });
    });
  });
});
