import { randomUUID } from 'node:crypto';
import { InventoryApplication, type InventoryActor } from './application/inventory.application.js';
import { InventoryCommentService } from './application/inventory-comment.service.js';
import { MaterialProposalService } from './application/material-proposal.service.js';
import type { ProcedureInstanceReader } from './application/procedure-instance-reader.port.js';
import { PostgresInventoryCommentStore } from './infrastructure/postgres-inventory-comment.store.js';
import { PostgresInventoryStore } from './infrastructure/postgres-inventory-store.js';
import { PostgresMaterialProposalStore } from './infrastructure/postgres-material-proposal.store.js';
import { PostgresStockDocumentStore } from './infrastructure/postgres-stock-document.store.js';
import { PostgresTraceabilityStore } from './infrastructure/postgres-traceability.store.js';
import { INVENTORY_TEST_ADMIN_URL, TestInventoryDatabase } from './inventory-test-support.js';

const integration = INVENTORY_TEST_ADMIN_URL ? describe : describe.skip;

integration('Trao đổi và ý kiến trên chứng từ Kho (PostgreSQL)', () => {
  const tenantId = randomUUID();
  let database: TestInventoryDatabase;
  let comments: InventoryCommentService;
  let proposals: MaterialProposalService;

  const actor = (name: string): InventoryActor => ({
    tenantId,
    userId: randomUUID(),
    displayName: name,
    canManage: true,
    canWriteTransactions: true,
    canApproveDocuments: true,
    canReverseDocuments: true,
  });
  const admin = actor('Quản trị kho');

  const procedures: ProcedureInstanceReader = {
    instanceState: async () => null,
    listIssueOrders: async () => [],
    listPurchaseOrders: async () => [],
  };

  beforeAll(async () => {
    database = await TestInventoryDatabase.create(INVENTORY_TEST_ADMIN_URL as string);
    const store = new PostgresInventoryStore(database.references, database.pools);
    const documentStore = new PostgresStockDocumentStore(database.references, database.pools);
    const app = new InventoryApplication(store, documentStore, new PostgresTraceabilityStore(database.references, database.pools));
    proposals = new MaterialProposalService(new PostgresMaterialProposalStore(database.references, database.pools), procedures, documentStore);
    comments = new InventoryCommentService(new PostgresInventoryCommentStore(database.references, database.pools));
    await app.createWarehouse(admin, { code: 'CM-KHO', name: 'Kho trao đổi' });
    await app.createMaterial(admin, { code: 'CM-VT', name: 'Vật tư trao đổi', category: 'CONSUMABLE', unit: 'Cái' });
  }, 120_000);

  afterAll(async () => {
    await database?.drop();
  });

  it('ghi và đọc ý kiến theo thứ tự thời gian, đúng chứng từ', async () => {
    const sourceId = randomUUID();
    const proposal = await proposals.createFromSource(admin, {
      idempotencyKey: `cm-${sourceId}`,
      sourceType: 'crm_order',
      sourceId,
      sourceCode: 'CM-DB',
      lines: [{ materialCode: 'CM-VT', warehouseCode: 'CM-KHO', quantity: 3 }],
    });
    const other = actor('Người duyệt');
    await comments.create(admin, { targetType: 'material_proposal', targetId: proposal.id, body: 'Cần gấp trong tuần' });
    await comments.create(other, { targetType: 'material_proposal', targetId: proposal.id, body: '  Đã xem, chờ báo giá  ' });

    const list = await comments.list(admin, { targetType: 'material_proposal', targetId: proposal.id });
    expect(list.map((item) => item.body)).toEqual(['Cần gấp trong tuần', 'Đã xem, chờ báo giá']);
    expect(list[1]).toMatchObject({ authorId: other.userId, authorName: 'Người duyệt', targetType: 'material_proposal' });

    // Cùng id nhưng khác loại thì không lẫn sang.
    await expect(comments.list(admin, { targetType: 'purchase_order', targetId: proposal.id })).rejects.toMatchObject({ code: 'COMMENT_TARGET_NOT_FOUND' });
  });

  it('không ghi vào chứng từ không tồn tại', async () => {
    await expect(comments.create(admin, { targetType: 'stock_document', targetId: randomUUID(), body: 'x' })).rejects.toMatchObject({
      code: 'COMMENT_TARGET_NOT_FOUND',
    });
  });
});
