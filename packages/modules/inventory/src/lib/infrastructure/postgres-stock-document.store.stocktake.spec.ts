import type { Pool } from 'pg';
import type { NewStockDocumentInput, PostOptions } from '../application/stock-document-store.port.js';
import { PostgresStockDocumentStore } from './postgres-stock-document.store.js';

const DOCUMENT_ID = 'aaaaaaaa-1111-4222-8333-444455556666';
const LINE_ID = 'bbbbbbbb-1111-4222-8333-444455556666';
const WAREHOUSE_ID = 'cccccccc-1111-4222-8333-444455556666';
const MATERIAL_ID = 'dddddddd-1111-4222-8333-444455556666';
const SESSION_ID = 'eeeeeeee-1111-4222-8333-444455556666';

interface Setup {
  /** Tồn thực tế, giữ chỗ và không Đạt của dòng tồn tổng của kho. */
  readonly quantity: number;
  readonly reserved?: number;
  readonly blocked?: number;
  readonly docType?: 'ADJUSTMENT' | 'ISSUE_OTHER';
  readonly sourceType?: string | null;
  readonly direction?: 'IN' | 'OUT';
  readonly quantityOnLine?: number;
  readonly lotNo?: string;
}

/**
 * Client giả đủ cho đường ghi sổ chứng từ ADJUSTMENT một dòng, không lô, không serial: trả dòng tồn đã cấu hình và ghi
 * lại số liệu tồn được ghi xuống.
 */
function fakePool(setup: Setup) {
  const statements: string[] = [];
  const balanceWrites: Array<{ quantity: number; reserved: number; blocked: number }> = [];
  let status = 'DRAFT';
  const docType = setup.docType ?? 'ADJUSTMENT';
  const quantityOnLine = setup.quantityOnLine ?? 5;
  const direction = setup.direction ?? 'OUT';
  const client = {
    query: async (text: string, values: readonly unknown[] = []) => {
      statements.push(text);
      if (/SELECT id, request_hash FROM inventory_schema\.stock_documents WHERE idempotency_key/.test(text)) return { rows: [] };
      if (/SELECT id FROM inventory_schema\.warehouses WHERE code/.test(text)) return { rows: [{ id: WAREHOUSE_ID }] };
      if (/SELECT id, code, kind FROM inventory_schema\.materials\s+WHERE code = ANY/.test(text)) {
        return { rows: [{ id: MATERIAL_ID, code: 'VT-A', kind: 'STOCK' }] };
      }
      if (/INSERT INTO inventory_schema\.document_counters/.test(text)) return { rows: [{ period: '202611', last_value: 1 }] };
      if (/INSERT INTO inventory_schema\.stock_documents/.test(text)) return { rows: [{ id: DOCUMENT_ID }] };
      if (/FROM inventory_schema\.stock_documents d\s+JOIN inventory_schema\.warehouses w/.test(text)) {
        return {
          rows: [
            {
              id: DOCUMENT_ID,
              code: 'PDC-1',
              doc_type: docType,
              status,
              warehouse_id: WAREHOUSE_ID,
              warehouse_code: 'KHO-1',
              source_type: setup.sourceType === undefined ? 'stocktake' : setup.sourceType,
              source_id: SESSION_ID,
              document_date_text: '2026-11-29',
              created_by: 'u-1',
              created_at: new Date('2026-11-29T00:00:00Z'),
              updated_at: new Date('2026-11-29T00:00:00Z'),
            },
          ],
        };
      }
      if (/lot_draft IS NOT NULL/.test(text)) return { rows: [] };
      if (/FROM inventory_schema\.stock_document_lines l\s+JOIN inventory_schema\.materials m/.test(text)) {
        return {
          rows: [
            {
              id: LINE_ID,
              document_id: DOCUMENT_ID,
              line_no: 1,
              material_id: MATERIAL_ID,
              material_code: 'VT-A',
              material_name: 'Vật tư A',
              quantity: String(quantityOnLine),
              direction,
              unit_cost: '1000',
              lot_no: setup.lotNo ?? null,
            },
          ],
        };
      }
      if (/SELECT id, code, kind, is_serialized FROM inventory_schema\.materials/.test(text)) {
        return { rows: [{ id: MATERIAL_ID, code: 'VT-A', kind: 'STOCK', is_serialized: false }] };
      }
      if (/FROM inventory_schema\.material_inventory b\s+JOIN unnest/.test(text)) {
        return {
          rows: [
            {
              id: 'bal-1',
              warehouse_id: WAREHOUSE_ID,
              material_id: MATERIAL_ID,
              quantity: String(setup.quantity),
              quantity_reserved: String(setup.reserved ?? 0),
              quantity_blocked: String(setup.blocked ?? 0),
              avg_cost: '1000',
            },
          ],
        };
      }
      if (/UPDATE inventory_schema\.material_inventory/.test(text)) {
        balanceWrites.push({ quantity: Number(values[1]), reserved: Number(values[2]), blocked: Number(values[3]) });
        return { rows: [] };
      }
      if (/INSERT INTO inventory_schema\.inventory_transactions/.test(text)) {
        return {
          rows: [
            {
              id: 'txn-1',
              transaction_code: 'TXN-1',
              warehouse_id: WAREHOUSE_ID,
              material_id: MATERIAL_ID,
              type: values[3],
              quantity: values[4],
              unit_cost: values[5],
              created_at: new Date('2026-11-29T00:00:00Z'),
              created_by: values[9],
              document_id: DOCUMENT_ID,
            },
          ],
        };
      }
      if (/UPDATE inventory_schema\.stock_documents\s+SET status = 'POSTED'/.test(text)) {
        status = 'POSTED';
        return { rows: [{ posted_at: new Date('2026-11-29T00:00:00Z') }] };
      }
      return { rows: [] };
    },
    release: () => undefined,
  };
  return { pool: { connect: async () => client } as unknown as Pool, statements, balanceWrites };
}

class TestStore extends PostgresStockDocumentStore {
  constructor(private readonly pool: Pool) {
    super(undefined as never, undefined as never);
  }
  protected override poolFor(): Promise<Pool> {
    return Promise.resolve(this.pool);
  }
}

function adjustment(setup: Setup): NewStockDocumentInput {
  return {
    docType: setup.docType ?? 'ADJUSTMENT',
    warehouseCode: 'KHO-1',
    sourceType: setup.sourceType === null ? undefined : (setup.sourceType ?? 'stocktake'),
    sourceId: SESSION_ID,
    idempotencyKey: `stocktake:${SESSION_ID}`,
    createdBy: 'u-1',
    lines: [
      {
        materialCode: 'VT-A',
        quantity: setup.quantityOnLine ?? 5,
        direction: setup.direction ?? 'OUT',
        unitCost: 1000,
        lot: setup.lotNo ? { lotNo: setup.lotNo } : undefined,
      },
    ],
  };
}

const COUNT: PostOptions = { origin: 'stocktake', physicalCount: true };
/** Tenant không áp dụng bước duyệt: chứng từ không phải kiểm kê vẫn tới được bước ghi sổ để thử chặn. */
const WAIVED: PostOptions = { approvalWaivedFor: () => true };

async function rejection(promise: Promise<unknown>): Promise<{ statusCode?: number; code?: string; message?: string }> {
  try {
    await promise;
  } catch (error) {
    return error as { statusCode?: number; code?: string; message?: string };
  }
  throw new Error('expected rejection');
}

describe('PostgresStockDocumentStore: ghi sổ điều chỉnh kiểm kê theo tồn thực tế', () => {
  it('điều chỉnh giảm khi phần thiếu đang bị giữ chỗ vẫn ghi sổ được; giữ chỗ không đổi, khả dụng âm', async () => {
    // Tồn 10, giữ 8: khả dụng 2. Kiểm kê thấy chỉ còn 5 (giảm 5) > khả dụng.
    const setup: Setup = { quantity: 10, reserved: 8 };
    const { pool, balanceWrites, statements } = fakePool(setup);
    const result = await new TestStore(pool).createAndPost('tenant', adjustment(setup), 'u-1', COUNT);
    expect(result.document.status).toBe('POSTED');
    expect(result.transactions).toHaveLength(1);
    expect(result.transactions[0]).toMatchObject({ type: 'ADJUST' });
    // Tồn thực tế trừ 5 → 5; giữ chỗ KHÔNG bị đụng (8) nên khả dụng = 5 − 8 = −3.
    expect(balanceWrites).toEqual([{ quantity: 5, reserved: 8, blocked: 0 }]);
    expect(statements).toContain('COMMIT');
    expect(statements.some((text) => /UPDATE inventory_schema\.reservation/.test(text))).toBe(false);
  });

  it('cùng điều chỉnh đó KHÔNG có cờ physicalCount vẫn bị chặn bởi tồn khả dụng (hành vi cũ)', async () => {
    const setup: Setup = { quantity: 10, reserved: 8 };
    const { pool, balanceWrites, statements } = fakePool(setup);
    const error = await rejection(
      new TestStore(pool).createAndPost('tenant', adjustment(setup), 'u-1', { origin: 'stocktake' }),
    );
    expect(error).toMatchObject({ statusCode: 409, code: 'INSUFFICIENT_AVAILABLE_STOCK' });
    expect(balanceWrites).toHaveLength(0);
    expect(statements).toContain('ROLLBACK');
  });

  it('tồn thực tế không được âm: giảm quá tồn thực tế vẫn bị chặn, rollback, không ghi tồn', async () => {
    const setup: Setup = { quantity: 4, reserved: 0, quantityOnLine: 5 };
    const { pool, balanceWrites, statements } = fakePool(setup);
    const error = await rejection(new TestStore(pool).createAndPost('tenant', adjustment(setup), 'u-1', COUNT));
    expect(error).toMatchObject({ statusCode: 409, code: 'INSUFFICIENT_PHYSICAL_STOCK' });
    expect(error.message).toContain('chỉ còn 4');
    expect(balanceWrites).toHaveLength(0);
    expect(statements).toContain('ROLLBACK');
    expect(statements).not.toContain('COMMIT');
  });

  it('giảm đúng bằng tồn thực tế thì được (về 0), kể cả còn giữ chỗ', async () => {
    const setup: Setup = { quantity: 5, reserved: 3, quantityOnLine: 5 };
    const { pool, balanceWrites } = fakePool(setup);
    await new TestStore(pool).createAndPost('tenant', adjustment(setup), 'u-1', COUNT);
    expect(balanceWrites).toEqual([{ quantity: 0, reserved: 3, blocked: 0 }]);
  });

  it('hàng không Đạt không chặn điều chỉnh giảm theo tồn thực tế', async () => {
    // Tồn 10, 4 đang cách ly (khả dụng 6): giảm 8 chỉ hợp lệ theo tồn thực tế.
    const setup: Setup = { quantity: 10, blocked: 4, quantityOnLine: 8 };
    const { pool, balanceWrites } = fakePool(setup);
    await new TestStore(pool).createAndPost('tenant', adjustment(setup), 'u-1', COUNT);
    expect(balanceWrites).toEqual([{ quantity: 2, reserved: 0, blocked: 4 }]);
  });

  it('điều chỉnh tăng không bị ảnh hưởng', async () => {
    const setup: Setup = { quantity: 10, reserved: 8, direction: 'IN', quantityOnLine: 3 };
    const { pool, balanceWrites } = fakePool(setup);
    await new TestStore(pool).createAndPost('tenant', adjustment(setup), 'u-1', COUNT);
    expect(balanceWrites).toEqual([{ quantity: 13, reserved: 8, blocked: 0 }]);
  });

  it('chỉ chứng từ điều chỉnh nguồn kiểm kê mới được dùng cờ: xuất khác bị từ chối, vẫn kiểm khả dụng', async () => {
    const setup: Setup = { quantity: 10, reserved: 8, docType: 'ISSUE_OTHER', sourceType: 'manual' };
    const { pool, balanceWrites } = fakePool(setup);
    const error = await rejection(
      new TestStore(pool).createAndPost('tenant', adjustment(setup), 'u-1', { ...WAIVED, physicalCount: true }),
    );
    expect(error).toMatchObject({ code: 'VALIDATION' });
    expect(balanceWrites).toHaveLength(0);
  });

  it('ADJUSTMENT không phải nguồn kiểm kê cũng không dùng được cờ', async () => {
    const setup: Setup = { quantity: 10, reserved: 8, sourceType: null };
    const { pool, balanceWrites } = fakePool(setup);
    const error = await rejection(new TestStore(pool).createAndPost('tenant', adjustment(setup), 'u-1', { ...WAIVED, physicalCount: true }));
    expect(error).toMatchObject({ code: 'VALIDATION' });
    expect(balanceWrites).toHaveLength(0);
  });

  it('xuất bán, xuất dự án vẫn chặn theo tồn khả dụng khi có giữ chỗ (không đổi)', async () => {
    const setup: Setup = { quantity: 10, reserved: 8, docType: 'ISSUE_OTHER', sourceType: null };
    const { pool, balanceWrites } = fakePool(setup);
    const error = await rejection(new TestStore(pool).createAndPost('tenant', adjustment(setup), 'u-1', WAIVED));
    expect(error).toMatchObject({ code: 'INSUFFICIENT_AVAILABLE_STOCK' });
    expect(balanceWrites).toHaveLength(0);
  });

  it('createAndPostIn chạy trên client của bên gọi: không tự BEGIN/COMMIT, lỗi thì không ROLLBACK riêng', async () => {
    const setup: Setup = { quantity: 10, reserved: 8 };
    const { pool, statements } = fakePool(setup);
    const client = await pool.connect();
    const result = await new TestStore(pool).createAndPostIn(client, 'tenant', adjustment(setup), 'u-1', COUNT);
    expect(result.document.status).toBe('POSTED');
    expect(statements).not.toContain('BEGIN');
    expect(statements).not.toContain('COMMIT');
    expect(statements).not.toContain('ROLLBACK');
  });
});
