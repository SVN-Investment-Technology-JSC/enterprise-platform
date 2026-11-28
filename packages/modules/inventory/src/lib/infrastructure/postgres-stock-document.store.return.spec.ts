import type { Pool } from 'pg';
import { PostgresStockDocumentStore } from './postgres-stock-document.store.js';

const ORIGINAL_ID = '6a1b2c3d-1111-4222-8333-444455556666';
const RETURN_ID = '7b1b2c3d-1111-4222-8333-444455556666';
const SOURCE_ID = '8d0f6c1e-2b8e-4f55-9d64-2f0d9a1c7e11';

interface Options {
  /** Phiếu nhập trả chưa huỷ đang tham chiếu chứng từ gốc. */
  readonly returns?: readonly string[];
  /** Phiếu đã có theo khoá chống lặp. */
  readonly existingKey?: { readonly id: string; readonly hash: string };
}

/** Client giả: chứng từ xuất đã ghi sổ một dòng; trả lời các câu lệnh đảo, lập phiếu nhập trả theo đoạn SQL. */
function fakePool(options: Options = {}) {
  const statements: string[] = [];
  const documentRow = (id: string) => ({
    id,
    code: id === ORIGINAL_ID ? 'PX-1' : 'PN-1',
    doc_type: id === ORIGINAL_ID ? 'ISSUE_SALES' : 'RECEIPT_SALES_RETURN',
    status: id === ORIGINAL_ID ? 'POSTED' : 'DRAFT',
    warehouse_id: 'w-1',
    warehouse_code: 'KHO-1',
    source_type: 'crm_delivery',
    source_id: SOURCE_ID,
    document_date_text: '2026-11-01',
    created_by: 'u-1',
    created_at: new Date('2026-11-01T00:00:00Z'),
    updated_at: new Date('2026-11-01T00:00:00Z'),
  });
  const client = {
    query: async (text: string, values: readonly unknown[] = []) => {
      statements.push(text);
      if (/FROM inventory_schema\.stock_documents d\s+JOIN inventory_schema\.warehouses w/.test(text)) return { rows: [documentRow(String(values[0]))] };
      if (/FROM inventory_schema\.stock_document_lines l\s+JOIN inventory_schema\.materials m/.test(text)) {
        return {
          rows: [
            { id: 'line-1', document_id: ORIGINAL_ID, line_no: 1, material_id: 'm-1', material_code: 'CAP', material_name: 'Cáp', quantity: '5', direction: 'OUT', unit_cost: '10', cost_amount: '50' },
          ],
        };
      }
      if (/SELECT code FROM inventory_schema\.stock_documents WHERE reverses_document_id = \$1/.test(text)) return { rows: [] };
      if (/SELECT DISTINCT d\.code/.test(text)) return { rows: (options.returns ?? []).map((code) => ({ code })) };
      if (/SELECT id, request_hash FROM inventory_schema\.stock_documents WHERE idempotency_key = \$1/.test(text)) {
        return { rows: options.existingKey ? [{ id: options.existingKey.id, request_hash: options.existingKey.hash }] : [] };
      }
      return { rows: [] };
    },
    release: () => undefined,
  };
  return { pool: { connect: async () => client } as unknown as Pool, statements };
}

class TestStore extends PostgresStockDocumentStore {
  constructor(private readonly pool: Pool) {
    super(undefined as never, undefined as never);
  }
  protected override poolFor(): Promise<Pool> {
    return Promise.resolve(this.pool);
  }
}

async function rejection(promise: Promise<unknown>): Promise<{ statusCode?: number; code?: string; message?: string }> {
  try {
    await promise;
  } catch (error) {
    return error as { statusCode: number; code: string };
  }
  throw new Error('expected rejection');
}

describe('PostgresStockDocumentStore: nhập trả theo chứng từ xuất', () => {
  it('không đảo chứng từ xuất đã có phiếu nhập trả chưa huỷ (409 STOCK_DOCUMENT_HAS_RETURNS), không ghi gì', async () => {
    const { pool, statements } = fakePool({ returns: ['PN-1'] });
    const error = await rejection(new TestStore(pool).reverse('tenant', ORIGINAL_ID, 'u-2', () => undefined));
    expect(error).toMatchObject({ statusCode: 409, code: 'STOCK_DOCUMENT_HAS_RETURNS' });
    expect(error.message).toContain('PN-1');
    expect(statements.some((text) => /INSERT INTO inventory_schema\.stock_documents/.test(text))).toBe(false);
    expect(statements).toContain('ROLLBACK');
  });

  it('gọi lại cùng khoá: trả phiếu đã có, không dựng phiếu mới; khác dấu nội dung thì 409', async () => {
    const replay = fakePool({ existingKey: { id: RETURN_ID, hash: 'h1' } });
    const build = jest.fn();
    const document = await new TestStore(replay.pool).createReturnDraft('tenant', ORIGINAL_ID, { idempotencyKey: 'k', requestHash: 'h1' }, build);
    expect(document).toMatchObject({ id: RETURN_ID, docType: 'RECEIPT_SALES_RETURN', status: 'DRAFT' });
    expect(build).not.toHaveBeenCalled();
    // Khoá chứng từ gốc trước khi đọc khoá chống lặp: hai yêu cầu cùng lúc chạy tuần tự.
    const lock = replay.statements.findIndex((text) => /FOR UPDATE OF d/.test(text));
    const key = replay.statements.findIndex((text) => /WHERE idempotency_key = \$1/.test(text));
    expect(lock).toBeGreaterThan(-1);
    expect(key).toBeGreaterThan(lock);

    const conflict = fakePool({ existingKey: { id: RETURN_ID, hash: 'other' } });
    expect(await rejection(new TestStore(conflict.pool).createReturnDraft('tenant', ORIGINAL_ID, { idempotencyKey: 'k', requestHash: 'h1' }, build))).toMatchObject({
      statusCode: 409,
    });
  });

  it('chưa có phiếu: gọi build trên chứng từ gốc đã khoá với phần đã nhập trả; build ném lỗi thì không chèn gì', async () => {
    const { pool, statements } = fakePool();
    const build = jest.fn(() => {
      throw Object.assign(new Error('Hết'), { statusCode: 409, code: 'NOTHING_TO_RETURN' });
    });
    expect(await rejection(new TestStore(pool).createReturnDraft('tenant', ORIGINAL_ID, { idempotencyKey: 'k', requestHash: 'h1' }, build))).toMatchObject({
      code: 'NOTHING_TO_RETURN',
    });
    expect(build).toHaveBeenCalledWith(expect.objectContaining({ id: ORIGINAL_ID, status: 'POSTED' }), { reversedByCode: null, returned: [] });
    expect(statements.some((text) => /INSERT INTO inventory_schema\.stock_documents/.test(text))).toBe(false);
  });
});
