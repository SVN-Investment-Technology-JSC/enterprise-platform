import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { InventoryApplication, type InventoryActor } from './application/inventory.application.js';
import { MaterialProposalService } from './application/material-proposal.service.js';
import type { ProcedureInstanceReader, ProcedurePurchaseOrder } from './application/procedure-instance-reader.port.js';
import { PurchaseReceiptService } from './application/purchase-receipt.service.js';
import { StockDocumentService } from './application/stock-document.service.js';
import { PostgresInventoryStore } from './infrastructure/postgres-inventory-store.js';
import { PostgresMaterialProposalStore } from './infrastructure/postgres-material-proposal.store.js';
import { PostgresStockDocumentStore } from './infrastructure/postgres-stock-document.store.js';
import { PostgresTraceabilityStore } from './infrastructure/postgres-traceability.store.js';
import { INVENTORY_TEST_ADMIN_URL, TestInventoryDatabase } from './inventory-test-support.js';

const integration = INVENTORY_TEST_ADMIN_URL ? describe : describe.skip;

integration('Đề xuất vật tư gắn hồ sơ mua trên PostgreSQL', () => {
  const tenantId = randomUUID();
  const warehouse = 'DX-KHO';
  let database: TestInventoryDatabase;
  let pool: Pool;
  let app: InventoryApplication;
  let proposals: MaterialProposalService;
  let receipts: PurchaseReceiptService;
  let sequence = 0;
  const orders: ProcedurePurchaseOrder[] = [];

  const admin: InventoryActor = {
    tenantId,
    userId: randomUUID(),
    displayName: 'Quản trị kho',
    canManage: true,
    canWriteTransactions: true,
    canApproveDocuments: true,
    canReverseDocuments: true,
  };

  const procedures: ProcedureInstanceReader = {
    async instanceState(_tenant, instanceId) {
      const found = orders.find((order) => order.instanceId === instanceId);
      return found
        ? { instanceId, instanceCode: found.orderCode, status: found.instanceStatus ?? 'running', approvalsComplete: found.approvalsComplete }
        : null;
    },
    listIssueOrders: async () => [],
    listPurchaseOrders: async () => orders,
  };

  async function material(): Promise<string> {
    sequence += 1;
    const code = `DX-VT-${sequence}`;
    await app.createMaterial(admin, { code, name: `Vật tư ${code}`, category: 'CONSUMABLE', unit: 'Cái' });
    return code;
  }

  function purchase(lines: { materialCode: string; quantity: number }[]): ProcedurePurchaseOrder {
    sequence += 1;
    const order: ProcedurePurchaseOrder = {
      orderCode: `DX-MUA-${sequence}`,
      createdAt: new Date().toISOString(),
      lines,
      instanceId: randomUUID(),
      instanceTitle: `Mua ${sequence}`,
      instanceStatus: 'running',
      parentInstanceId: randomUUID(),
      parentCode: 'HS-CHA',
      parentTitle: 'Hồ sơ cha',
      approvalsComplete: true,
    };
    orders.push(order);
    return order;
  }

  async function propose(materialCode: string, quantity: number) {
    const sourceId = randomUUID();
    return proposals.createFromSource(admin, {
      idempotencyKey: `dx-${sourceId}`,
      sourceType: 'crm_order',
      sourceId,
      sourceCode: 'DB-DX',
      lines: [{ materialCode, warehouseCode: warehouse, quantity, neededOn: '2026-12-30' }],
    });
  }

  const receive = (order: ProcedurePurchaseOrder, materialCode: string, quantity: number) =>
    receipts.receive(admin, order.orderCode, {
      instanceId: order.instanceId as string,
      receiptKey: randomUUID(),
      warehouseCode: warehouse,
      supplierName: 'Công ty ABC',
      lines: [{ materialCode, quantity, unitCost: 1000 }],
    });

  beforeAll(async () => {
    database = await TestInventoryDatabase.create(INVENTORY_TEST_ADMIN_URL as string);
    pool = database.pool;
    const store = new PostgresInventoryStore(database.references, database.pools);
    const documentStore = new PostgresStockDocumentStore(database.references, database.pools);
    const traceability = new PostgresTraceabilityStore(database.references, database.pools);
    app = new InventoryApplication(store, documentStore, traceability);
    const documents = new StockDocumentService(documentStore, store);
    proposals = new MaterialProposalService(new PostgresMaterialProposalStore(database.references, database.pools), procedures, documentStore);
    receipts = new PurchaseReceiptService(documentStore, store, app, documents, procedures, proposals);
    await app.createWarehouse(admin, { code: warehouse, name: 'Kho đề xuất' });
  }, 120_000);

  afterAll(async () => {
    await database?.drop();
  });

  it('sửa đề xuất Bị từ chối: thay ghi chú và dòng, giữ mã; đề xuất đang mở hoặc của đơn bán thì 409', async () => {
    const first = await material();
    const second = await material();
    const own = await proposals.createFromWarehouse(admin, { note: 'Ban đầu', lines: [{ materialCode: first, quantity: 4, warehouseCode: warehouse }] });
    await expect(proposals.update(admin, own.id, { lines: [{ materialCode: first, quantity: 1 }] })).rejects.toMatchObject({ statusCode: 409 });
    await pool.query("UPDATE inventory_schema.material_proposals SET status = 'REJECTED' WHERE id = $1", [own.id]);
    const edited = await proposals.update(admin, own.id, {
      note: 'Sửa lại',
      lines: [
        { materialCode: first, quantity: 6, warehouseCode: warehouse, neededOn: '2026-12-31' },
        { materialCode: second, quantity: 2 },
      ],
    });
    expect(edited).toMatchObject({ code: own.code, status: 'REJECTED', note: 'Sửa lại' });
    expect(edited.lines.map((line) => [line.materialCode, line.quantity])).toEqual([[first, 6], [second, 2]]);
    await expect(proposals.update(admin, own.id, { lines: [{ materialCode: 'KHONG-CO', quantity: 1 }] })).rejects.toMatchObject({ statusCode: 404 });
    const fromOrder = await propose(first, 3);
    await pool.query("UPDATE inventory_schema.material_proposals SET status = 'REJECTED' WHERE id = $1", [fromOrder.id]);
    await expect(proposals.update(admin, fromOrder.id, { lines: [{ materialCode: first, quantity: 1 }] })).rejects.toMatchObject({ code: 'PROPOSAL_NOT_EDITABLE' });
  });

  it('lưu ngày cần hàng và bắt đầu ở giai đoạn Chờ mua', async () => {
    const code = await material();
    const created = await propose(code, 10);
    expect(created.lines[0].neededOn).toBe('2026-12-30');
    const [listed] = await proposals.list(admin, { search: created.code });
    expect(listed.progress?.stage).toBe('WAITING');
    expect(listed.purchases).toEqual([]);
  });

  it('gắn hồ sơ mua, nhập từng phần rồi nhập đủ thì tự đóng và ghi sự kiện vào outbox', async () => {
    const code = await material();
    const created = await propose(code, 10);
    const order = purchase([{ materialCode: code, quantity: 10 }]);

    const linked = await proposals.linkPurchase(admin, created.id, { instanceId: order.instanceId as string, orderCode: order.orderCode });
    expect(linked.purchases.map((item) => item.orderCode)).toEqual([order.orderCode]);
    expect(linked.progress).toMatchObject({ stage: 'PURCHASING' });

    await receive(order, code, 4);
    const [partial] = await proposals.list(admin, { search: created.code });
    expect(partial.status).toBe('OPEN');
    expect(partial.progress?.lines[0]).toMatchObject({ needed: 10, ordered: 10, received: 4, remaining: 6 });

    await receive(order, code, 6);
    const [done] = await proposals.list(admin, { search: created.code });
    expect(done.status).toBe('CLOSED');
    expect(done.closeNote).toContain(order.orderCode);

    const { rows } = await pool.query(
      `SELECT event_type, payload FROM integration_schema.outbox_events WHERE aggregate_id = $1 AND event_type = 'inventory.material-proposal.fulfilled'`,
      [created.id],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].payload.payload).toMatchObject({ proposalCode: created.code, sourceType: 'crm_order', lines: [{ materialCode: code, quantity: 10 }] });
  });

  it('một hồ sơ mua chỉ gắn vào một đề xuất; gắn lại cùng đề xuất thì giữ nguyên', async () => {
    const code = await material();
    const first = await propose(code, 5);
    const second = await propose(code, 5);
    const order = purchase([{ materialCode: code, quantity: 10 }]);
    const link = { instanceId: order.instanceId as string, orderCode: order.orderCode };
    await proposals.linkPurchase(admin, first.id, link);
    const again = await proposals.linkPurchase(admin, first.id, link);
    expect(again.purchases).toHaveLength(1);
    await expect(proposals.linkPurchase(admin, second.id, link)).rejects.toMatchObject({ code: 'PROPOSAL_PURCHASE_LINKED', statusCode: 409 });
  });

  it('bỏ gắn trả đề xuất về Chờ mua; đề xuất đã đóng thì không gắn được nữa', async () => {
    const code = await material();
    const created = await propose(code, 5);
    const order = purchase([{ materialCode: code, quantity: 5 }]);
    await proposals.linkPurchase(admin, created.id, { instanceId: order.instanceId as string, orderCode: order.orderCode });
    const unlinked = await proposals.unlinkPurchase(admin, created.id, order.instanceId as string);
    expect(unlinked.purchases).toEqual([]);
    expect(unlinked.progress?.stage).toBe('WAITING');

    await proposals.close(admin, created.id, { note: 'xử lý tay' });
    await expect(
      proposals.linkPurchase(admin, created.id, { instanceId: order.instanceId as string, orderCode: order.orderCode }),
    ).rejects.toMatchObject({ code: 'PROPOSAL_NOT_OPEN', statusCode: 409 });
  });

  it('hồ sơ mua không có vật tư của đề xuất thì không gắn được', async () => {
    const wanted = await material();
    const other = await material();
    const created = await propose(wanted, 5);
    const order = purchase([{ materialCode: other, quantity: 5 }]);
    await expect(
      proposals.linkPurchase(admin, created.id, { instanceId: order.instanceId as string, orderCode: order.orderCode }),
    ).rejects.toMatchObject({ code: 'PURCHASE_NO_MATCH' });
  });
});
