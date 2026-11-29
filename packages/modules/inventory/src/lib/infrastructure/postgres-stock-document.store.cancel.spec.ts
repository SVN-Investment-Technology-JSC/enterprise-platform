import { INVENTORY_STOCK_DOCUMENT_CANCELLED_EVENT } from '@enterprise-platform/contracts-inventory';
import type { Pool } from 'pg';
import { PostgresStockDocumentStore } from './postgres-stock-document.store.js';

const SOURCE_ID = '8d0f6c1e-2b8e-4f55-9d64-2f0d9a1c7e11';
const DOCUMENT_ID = '6a1b2c3d-1111-4222-8333-444455556666';

interface Recorded {
  readonly text: string;
  readonly values: readonly unknown[];
}

/** Client giả: ghi lại mọi câu lệnh theo thứ tự, trả chứng từ Nháp khi đọc. */
function fakePool(document: { sourceType: string | null; sourceId: string | null }) {
  const statements: Recorded[] = [];
  let status = 'DRAFT';
  const client = {
    query: async (text: string, values: readonly unknown[] = []) => {
      statements.push({ text, values });
      if (/FROM inventory_schema\.stock_documents d/.test(text)) {
        return {
          rows: [
            {
              id: DOCUMENT_ID,
              code: 'PX-1',
              doc_type: 'ISSUE_SALES',
              status,
              warehouse_id: 'w-1',
              warehouse_code: 'QA-KHO',
              source_type: document.sourceType,
              source_id: document.sourceId,
              document_date_text: '2026-10-27',
              created_by: 'u-1',
              created_at: new Date('2026-10-27T00:00:00Z'),
              updated_at: new Date('2026-10-27T00:00:00Z'),
            },
          ],
        };
      }
      if (/UPDATE inventory_schema\.stock_documents/.test(text)) {
        status = String(values[1]);
        return { rows: [{ changed_at: new Date('2026-10-28T01:00:00Z') }] };
      }
      return { rows: [] };
    },
    release: () => undefined,
  };
  const pool = { connect: async () => client } as unknown as Pool;
  return { pool, statements };
}

class TestStore extends PostgresStockDocumentStore {
  constructor(private readonly pool: Pool) {
    super(undefined as never, undefined as never);
  }
  protected override poolFor(): Promise<Pool> {
    return Promise.resolve(this.pool);
  }
}

describe('PostgresStockDocumentStore: huỷ chứng từ có nguồn', () => {
  it('ghi sự kiện inventory.stock-document.cancelled vào outbox trong cùng transaction với việc huỷ', async () => {
    const { pool, statements } = fakePool({ sourceType: 'crm_delivery', sourceId: SOURCE_ID });
    const store = new TestStore(pool);
    await store.change('tenant', DOCUMENT_ID, () => ({ kind: 'transition', to: 'CANCELLED', actorId: 'u-2', reason: 'Khách đổi ý', eventActorId: null, bySource: true }));
    const texts = statements.map((entry) => entry.text);
    const begin = texts.indexOf('BEGIN');
    const update = texts.findIndex((text) => /UPDATE inventory_schema\.stock_documents/.test(text));
    const outbox = texts.findIndex((text) => /INSERT INTO integration_schema\.outbox_events/.test(text));
    const commit = texts.indexOf('COMMIT');
    expect(begin).toBe(0);
    expect(update).toBeGreaterThan(begin);
    expect(outbox).toBeGreaterThan(update);
    expect(commit).toBeGreaterThan(outbox);
    const event = JSON.parse(String(statements[outbox].values[5]));
    expect(statements[outbox].values[3]).toBe(INVENTORY_STOCK_DOCUMENT_CANCELLED_EVENT);
    expect(event).toMatchObject({
      type: INVENTORY_STOCK_DOCUMENT_CANCELLED_EVENT,
      tenantId: 'tenant',
      source: 'inventory',
      payload: {
        documentId: DOCUMENT_ID,
        documentCode: 'PX-1',
        sourceType: 'crm_delivery',
        sourceId: SOURCE_ID,
        previousStatus: 'DRAFT',
        cancelledAt: '2026-10-28T01:00:00.000Z',
        reason: 'Khách đổi ý',
        actorUserId: null,
        cancelledBySource: true,
      },
    });
  });

  it('chứng từ không có nguồn, hoặc chuyển sang trạng thái khác: không phát sự kiện huỷ', async () => {
    const manual = fakePool({ sourceType: null, sourceId: null });
    await new TestStore(manual.pool).change('tenant', DOCUMENT_ID, () => ({ kind: 'transition', to: 'CANCELLED', actorId: 'u-2' }));
    expect(manual.statements.some((entry) => /outbox_events/.test(entry.text))).toBe(false);
    const submitted = fakePool({ sourceType: 'crm_delivery', sourceId: SOURCE_ID });
    await new TestStore(submitted.pool).change('tenant', DOCUMENT_ID, () => ({ kind: 'transition', to: 'PENDING', actorId: 'u-2' }));
    // Chuyển sang Chờ duyệt không phát sự kiện huỷ; chỉ phát thông báo "chứng từ chờ duyệt" cho người nhận đã cấu hình.
    const outbox = submitted.statements.filter((entry) => /outbox_events/.test(entry.text));
    expect(outbox.map((entry) => entry.values[3])).toEqual(['inventory.document.pending-approval']);
    expect(outbox.some((entry) => entry.values[3] === INVENTORY_STOCK_DOCUMENT_CANCELLED_EVENT)).toBe(false);
    expect(submitted.statements.some((entry) => /module_settings/.test(entry.text))).toBe(true);
  });
});
