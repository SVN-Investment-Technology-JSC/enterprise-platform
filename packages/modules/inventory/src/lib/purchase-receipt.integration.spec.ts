import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import type { ReceivePurchaseRequest } from '@enterprise-platform/contracts-inventory';
import { InventoryApplication, type InventoryActor } from './application/inventory.application.js';
import type { ProcedureInstanceReader, ProcedurePurchaseOrder } from './application/procedure-instance-reader.port.js';
import { PurchaseReceiptService } from './application/purchase-receipt.service.js';
import { StockDocumentService } from './application/stock-document.service.js';
import { PostgresInventoryStore } from './infrastructure/postgres-inventory-store.js';
import { PostgresStockDocumentStore } from './infrastructure/postgres-stock-document.store.js';
import { PostgresTraceabilityStore } from './infrastructure/postgres-traceability.store.js';
import { INVENTORY_TEST_ADMIN_URL, TestInventoryDatabase } from './inventory-test-support.js';

const integration = INVENTORY_TEST_ADMIN_URL ? describe : describe.skip;

integration('Nhập mua theo hồ sơ mua của Quy trình trên PostgreSQL', () => {
  const tenantId = randomUUID();
  const warehouse = 'NM-KHO';
  let database: TestInventoryDatabase;
  let pool: Pool;
  let app: InventoryApplication;
  let documents: StockDocumentService;
  let service: PurchaseReceiptService;
  let sequence = 0;

  /** Hồ sơ mua giả của Quy trình: mã → đơn mua và trạng thái hồ sơ. */
  const orders = new Map<string, { order: ProcedurePurchaseOrder; status: string; approvalsComplete: boolean }>();

  const admin: InventoryActor = {
    tenantId,
    userId: randomUUID(),
    displayName: 'Quản trị kho',
    canManage: true,
    canWriteTransactions: true,
    canApproveDocuments: true,
    canReverseDocuments: true,
  };
  const keeper: InventoryActor = {
    tenantId,
    userId: randomUUID(),
    displayName: 'Thủ kho',
    canManage: false,
    canWriteTransactions: true,
  };

  const procedures: ProcedureInstanceReader = {
    async instanceState(_tenant, instanceId) {
      const found = [...orders.values()].find((entry) => entry.order.instanceId === instanceId);
      return found
        ? { instanceId, instanceCode: found.order.orderCode, status: found.status, approvalsComplete: found.approvalsComplete }
        : null;
    },
    listIssueOrders: async () => [],
    async listPurchaseOrders() {
      return [...orders.values()].map((entry) => ({
        ...entry.order,
        instanceStatus: entry.status,
        approvalsComplete: entry.approvalsComplete,
      }));
    },
  };

  function purchase(lines: { materialCode: string; quantity: number }[], status = 'running', approvalsComplete = true) {
    sequence += 1;
    const orderCode = `HS-MUA-${sequence}`;
    const instanceId = randomUUID();
    orders.set(orderCode, {
      order: {
        orderCode,
        createdAt: new Date(Date.now() + sequence).toISOString(),
        lines,
        instanceId,
        instanceTitle: `Đề nghị mua ${sequence}`,
        instanceStatus: status,
        parentInstanceId: randomUUID(),
        parentCode: 'HS-CHA',
        parentTitle: 'Hồ sơ cha',
        approvalsComplete,
      },
      status,
      approvalsComplete,
    });
    return { orderCode, instanceId };
  }

  async function material(prefix: string, serialized = false): Promise<string> {
    sequence += 1;
    const code = `${prefix}-${sequence}`;
    await app.createMaterial(admin, { code, name: `Vật tư ${code}`, category: 'CONSUMABLE', unit: 'Cái', isSerialized: serialized });
    return code;
  }

  async function onHand(materialCode: string): Promise<{ quantity: number; avgCost: number }> {
    const { rows } = await pool.query(
      `SELECT b.quantity, b.avg_cost FROM inventory_schema.material_inventory b
         JOIN inventory_schema.warehouses w ON w.id = b.warehouse_id
         JOIN inventory_schema.materials m ON m.id = b.material_id
        WHERE w.code = $1 AND m.code = $2 AND b.location_id IS NULL`,
      [warehouse, materialCode],
    );
    return { quantity: Number(rows[0]?.quantity ?? 0), avgCost: Number(rows[0]?.avg_cost ?? 0) };
  }

  function body(instanceId: string, lines: ReceivePurchaseRequest['lines'], patch: Partial<ReceivePurchaseRequest> = {}): ReceivePurchaseRequest {
    return {
      instanceId,
      receiptKey: randomUUID(),
      warehouseCode: warehouse,
      supplierName: 'Công ty TNHH Thiết bị ABC',
      invoiceNumber: 'HD-0001',
      lines,
      ...patch,
    };
  }

  async function rejection(promise: Promise<unknown>) {
    try {
      await promise;
    } catch (error) {
      return error as { statusCode: number; code: string; message: string };
    }
    throw new Error('expected rejection');
  }

  beforeAll(async () => {
    database = await TestInventoryDatabase.create(INVENTORY_TEST_ADMIN_URL as string);
    pool = database.pool;
    const store = new PostgresInventoryStore(database.references, database.pools);
    const documentStore = new PostgresStockDocumentStore(database.references, database.pools);
    const traceability = new PostgresTraceabilityStore(database.references, database.pools);
    app = new InventoryApplication(store, documentStore, traceability);
    documents = new StockDocumentService(documentStore, store);
    service = new PurchaseReceiptService(documentStore, store, app, documents, procedures);
    await app.createWarehouse(admin, { code: warehouse, name: 'Kho nhập mua' });
  }, 120_000);

  afterAll(async () => {
    await database?.drop();
  }, 60_000);

  it('nhận hai đợt theo hồ sơ đã đủ người duyệt (còn bước chi tiền): ghi sổ thẳng, cập nhật giá vốn, ghi nhà cung cấp', async () => {
    const cap = await material('NM-CAP');
    const { orderCode, instanceId } = purchase([{ materialCode: cap, quantity: 10 }]);

    const first = await service.receive(keeper, orderCode, body(instanceId, [{ materialCode: cap, quantity: 4, unitCost: 100_000 }]));
    expect(first.document.status).toBe('POSTED');
    expect(first.order.status).toBe('PARTIAL');
    expect(first.order.lines[0]).toMatchObject({ ordered: 10, received: 4, remaining: 6 });
    expect(await onHand(cap)).toEqual({ quantity: 4, avgCost: 100_000 });

    const second = await service.receive(keeper, orderCode, body(instanceId, [{ materialCode: cap, quantity: 6, unitCost: 120_000 }]));
    expect(second.order.status).toBe('RECEIVED');
    expect(await onHand(cap)).toEqual({ quantity: 10, avgCost: 112_000 });

    const { rows } = await pool.query(
      `SELECT d.doc_type, d.source_type, d.source_id, t.counterparty_type, t.counterparty_name, t.document_number
         FROM inventory_schema.stock_documents d
         JOIN inventory_schema.inventory_transactions t ON t.document_id = d.id
        WHERE d.id = $1`,
      [first.document.id],
    );
    expect(rows[0]).toMatchObject({
      doc_type: 'RECEIPT_PURCHASE',
      source_type: 'procedure_purchase',
      source_id: instanceId,
      counterparty_type: 'SUPPLIER',
      counterparty_name: 'Công ty TNHH Thiết bị ABC',
      document_number: 'HD-0001',
    });

    // Đã nhập đủ thì không còn trong danh sách chờ; `includeReceived` thì có.
    expect((await service.list(keeper)).items.map((item) => item.orderCode)).not.toContain(orderCode);
    const all = await service.list(keeper, true);
    expect(all.items.find((item) => item.orderCode === orderCode)).toMatchObject({ status: 'RECEIVED', documents: expect.any(Array) });
  });

  it('gọi lại cùng khoá: trả phiếu cũ, không nhập hai lần; cùng khoá khác nội dung thì 409', async () => {
    const day = await material('NM-DAY');
    const { orderCode, instanceId } = purchase([{ materialCode: day, quantity: 5 }]);
    const request = body(instanceId, [{ materialCode: day, quantity: 2, unitCost: 5_000 }]);
    const [a, b] = await Promise.all([service.receive(keeper, orderCode, request), service.receive(keeper, orderCode, request)]);
    expect(a.document.id).toBe(b.document.id);
    expect(await onHand(day)).toMatchObject({ quantity: 2 });
    const again = await service.receive(keeper, orderCode, request);
    expect(again).toMatchObject({ replayed: true, document: { id: a.document.id } });
    const changed = await rejection(service.receive(keeper, orderCode, { ...request, lines: [{ materialCode: day, quantity: 1, unitCost: 5_000 }] }));
    expect(changed.statusCode).toBe(409);
  });

  it('chặn: vượt số còn lại, mã không có trong hồ sơ, hồ sơ chưa duyệt xong, hồ sơ đã huỷ, sai mã hồ sơ', async () => {
    const ong = await material('NM-ONG');
    const khac = await material('NM-KHAC');
    const { orderCode, instanceId } = purchase([{ materialCode: ong, quantity: 3 }]);

    const over = await rejection(service.receive(keeper, orderCode, body(instanceId, [{ materialCode: ong, quantity: 4, unitCost: 1 }])));
    expect([over.statusCode, over.code]).toEqual([409, 'PURCHASE_OVER_RECEIPT']);
    const foreign = await rejection(service.receive(keeper, orderCode, body(instanceId, [{ materialCode: khac, quantity: 1, unitCost: 1 }])));
    expect(foreign.code).toBe('PURCHASE_OVER_RECEIPT');
    expect(await onHand(ong)).toMatchObject({ quantity: 0 });

    const pending = purchase([{ materialCode: ong, quantity: 3 }], 'running', false);
    const notApproved = await rejection(service.receive(keeper, pending.orderCode, body(pending.instanceId, [{ materialCode: ong, quantity: 1, unitCost: 1 }])));
    expect([notApproved.statusCode, notApproved.code]).toEqual([409, 'PROCEDURE_NOT_APPROVED']);

    const cancelled = purchase([{ materialCode: ong, quantity: 3 }], 'cancelled', false);
    const closed = await rejection(service.receive(keeper, cancelled.orderCode, body(cancelled.instanceId, [{ materialCode: ong, quantity: 1, unitCost: 1 }])));
    expect(closed.code).toBe('PROCEDURE_CLOSED');
    expect((await service.list(keeper)).items.map((item) => item.orderCode)).not.toContain(cancelled.orderCode);

    const mismatch = await rejection(service.receive(keeper, 'HS-KHAC', body(instanceId, [{ materialCode: ong, quantity: 1, unitCost: 1 }])));
    expect(mismatch.code).toBe('PROCEDURE_INSTANCE_MISMATCH');

    const reader = { ...keeper, canWriteTransactions: false };
    expect((await rejection(service.receive(reader, orderCode, body(instanceId, [{ materialCode: ong, quantity: 1, unitCost: 1 }])))).statusCode).toBe(403);
  });

  it('đảo phiếu nhập thì số đã nhận giảm, hồ sơ mở lại phần đã đảo', async () => {
    const van = await material('NM-VAN');
    const { orderCode, instanceId } = purchase([{ materialCode: van, quantity: 5 }]);
    const received = await service.receive(keeper, orderCode, body(instanceId, [{ materialCode: van, quantity: 5, unitCost: 2_000 }]));
    expect(received.order.status).toBe('RECEIVED');
    await documents.reverse(admin, received.document.id);
    const listed = (await service.list(keeper)).items.find((item) => item.orderCode === orderCode);
    expect(listed).toMatchObject({ status: 'OPEN', lines: [expect.objectContaining({ received: 0, remaining: 5 })] });
  });

  it('hàng theo serial phải đủ serial', async () => {
    const may = await material('NM-MAY', true);
    const { orderCode, instanceId } = purchase([{ materialCode: may, quantity: 2 }]);
    const missing = await rejection(service.receive(keeper, orderCode, body(instanceId, [{ materialCode: may, quantity: 2, unitCost: 9_000 }])));
    expect(missing.statusCode).toBe(400);
    const ok = await service.receive(keeper, orderCode, body(instanceId, [{ materialCode: may, quantity: 2, unitCost: 9_000, serials: ['SN-1', 'SN-2'] }]));
    expect(ok.order.status).toBe('RECEIVED');
  });
});
