import type { PostedStockDocument, StockDocument } from '@enterprise-platform/contracts-inventory';
import type { Pool } from 'pg';
import type { NewStockDocumentInput, PostOptions } from '../application/stock-document-store.port.js';
import type { StocktakePostPlan } from '../application/stocktake-store.port.js';
import { PostgresStocktakeStore } from './postgres-stocktake.store.js';

const SESSION_ID = '11111111-1111-4222-8333-444455556666';
const WAREHOUSE_ID = '22222222-1111-4222-8333-444455556666';
const MATERIAL_ID = '33333333-1111-4222-8333-444455556666';

interface Setup {
  readonly status?: string;
  /** Câu lệnh (khớp theo regex) sẽ ném lỗi, mô phỏng mất kết nối hoặc vi phạm ràng buộc. */
  readonly failOn?: RegExp;
  readonly shortRows?: readonly Record<string, unknown>[];
  readonly openReservations?: readonly Record<string, unknown>[];
}

/**
 * Client giả của một giao dịch: ghi lại từng câu lệnh, giữ trạng thái đợt. Chỉ "commit" trạng thái đợt khi gặp COMMIT;
 * ROLLBACK trả về trạng thái trước BEGIN, như Postgres.
 */
function fakeDatabase(setup: Setup = {}) {
  const statements: string[] = [];
  let committed = { status: setup.status ?? 'APPROVED', documentId: null as string | null };
  let working = { ...committed };
  const client = {
    query: async (text: string, values: readonly unknown[] = []) => {
      statements.push(text);
      if (text === 'BEGIN') working = { ...committed };
      if (text === 'COMMIT') committed = { ...working };
      if (text === 'ROLLBACK') working = { ...committed };
      if (setup.failOn?.test(text)) throw new Error('lỗi giả lập của cơ sở dữ liệu');
      if (/SELECT s\.id FROM inventory_schema\.stocktake_sessions s WHERE .* FOR UPDATE OF s/.test(text)) {
        return { rows: [{ id: SESSION_ID }] };
      }
      if (/UPDATE inventory_schema\.stocktake_sessions\s+SET status = 'POSTED'/.test(text)) {
        working = { status: 'POSTED', documentId: (values[1] as string | null) ?? null };
        return { rows: [] };
      }
      if (/FROM inventory_schema\.stocktake_sessions s\s+JOIN inventory_schema\.warehouses w/.test(text)) {
        return {
          rows: [
            {
              id: SESSION_ID,
              code: 'KK-2026-00001',
              title: 'Kiểm kê tháng 11',
              warehouse_id: WAREHOUSE_ID,
              warehouse_code: 'KHO-1',
              status: working.status,
              scope_type: 'ALL',
              document_id: working.documentId,
              created_at: new Date('2026-11-01T00:00:00Z'),
              updated_at: new Date('2026-11-01T00:00:00Z'),
            },
          ],
        };
      }
      if (/FROM inventory_schema\.stocktake_lines l\s+JOIN inventory_schema\.stocktake_sessions s/.test(text)) {
        return {
          rows: [
            {
              id: 'line-1',
              session_id: SESSION_ID,
              material_id: MATERIAL_ID,
              material_code: 'VT-A',
              material_name: 'Vật tư A',
              material_unit: 'Cái',
              system_quantity: '10',
              actual_quantity: '6',
              difference: '-4',
              unit_cost: '1000',
              status: 'DEFICIT',
              session_status: working.status,
            },
          ],
        };
      }
      if (/FROM inventory_schema\.material_inventory b\s+JOIN inventory_schema\.materials m/.test(text)) {
        return { rows: [...(setup.shortRows ?? [])] };
      }
      if (/FROM inventory_schema\.reservation_items i\s+JOIN inventory_schema\.reservations r/.test(text)) {
        return { rows: [...(setup.openReservations ?? [])] };
      }
      return { rows: [] };
    },
    release: () => undefined,
  };
  const pool = { connect: async () => client } as unknown as Pool;
  return { pool, statements, client, state: () => committed };
}

function postedDocument(status: StockDocument['status'] = 'POSTED'): StockDocument {
  return {
    id: 'doc-1',
    code: 'PDC-1',
    docType: 'ADJUSTMENT',
    status,
    warehouseId: WAREHOUSE_ID,
    warehouseCode: 'KHO-1',
    documentDate: '2026-11-29',
    createdBy: 'approver',
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
    lines: [],
  };
}

const INPUT: NewStockDocumentInput = {
  docType: 'ADJUSTMENT',
  warehouseCode: 'KHO-1',
  sourceType: 'stocktake',
  sourceId: SESSION_ID,
  idempotencyKey: `stocktake:${SESSION_ID}`,
  createdBy: 'approver',
  lines: [{ materialCode: 'VT-A', quantity: 4, direction: 'OUT', unitCost: 1000 }],
};

function plan(patch: Partial<StocktakePostPlan> = {}): StocktakePostPlan & { built: number; checked: number } {
  const result = {
    built: 0,
    checked: 0,
    actorId: 'approver',
    check: () => {
      result.checked += 1;
    },
    buildDocument: () => {
      result.built += 1;
      return INPUT;
    },
    ...patch,
  };
  return result;
}

class TestStore extends PostgresStocktakeStore {
  constructor(
    private readonly pool: Pool,
    documents: ConstructorParameters<typeof PostgresStocktakeStore>[2],
  ) {
    super(undefined as never, undefined as never, documents);
  }
  protected override poolFor(): Promise<Pool> {
    return Promise.resolve(this.pool);
  }
}

type CreateAndPostIn = (
  client: unknown,
  tenantId: string,
  input: NewStockDocumentInput,
  postedBy: string,
  options?: PostOptions,
) => Promise<PostedStockDocument>;

function documentStore(impl?: CreateAndPostIn) {
  const createAndPostIn = jest.fn<ReturnType<CreateAndPostIn>, Parameters<CreateAndPostIn>>(
    impl ?? (async () => ({ document: postedDocument(), transactions: [] })),
  );
  return { createAndPostIn: createAndPostIn as unknown as never, mock: createAndPostIn };
}

const count = (statements: readonly string[], text: string) => statements.filter((item) => item === text).length;
const index = (statements: readonly string[], pattern: RegExp) => statements.findIndex((item) => pattern.test(item));

describe('PostgresStocktakeStore.postAtomically: ghi sổ kiểm kê trong MỘT transaction', () => {
  it('khoá đợt, ghi sổ chứng từ rồi đánh dấu Đã ghi sổ, tất cả giữa một BEGIN và một COMMIT', async () => {
    const db = fakeDatabase();
    const documents = documentStore();
    const outcome = await new TestStore(db.pool, documents).postAtomically('tenant', SESSION_ID, plan());

    expect(outcome).toMatchObject({ replayed: false, document: { id: 'doc-1' }, session: { status: 'POSTED', documentId: 'doc-1' } });
    expect(count(db.statements, 'BEGIN')).toBe(1);
    expect(count(db.statements, 'COMMIT')).toBe(1);
    expect(db.statements).not.toContain('ROLLBACK');
    const lock = index(db.statements, /FOR UPDATE OF s/);
    const mark = index(db.statements, /SET status = 'POSTED'/);
    expect(lock).toBeGreaterThan(index(db.statements, /^BEGIN$/));
    expect(mark).toBeGreaterThan(lock);
    expect(db.statements.indexOf('COMMIT')).toBeGreaterThan(mark);
    expect(db.state()).toEqual({ status: 'POSTED', documentId: 'doc-1' });
  });

  it('chứng từ ghi sổ trên CHÍNH client của giao dịch, theo tồn thực tế, miễn duyệt chứng từ, khoá chống lặp theo đợt', async () => {
    const db = fakeDatabase();
    const documents = documentStore();
    await new TestStore(db.pool, documents).postAtomically('tenant', SESSION_ID, plan());
    expect(documents.mock).toHaveBeenCalledTimes(1);
    const [client, tenantId, input, postedBy, options] = documents.mock.mock.calls[0];
    expect(client).toBe(db.client);
    expect(tenantId).toBe('tenant');
    expect(input.idempotencyKey).toBe(`stocktake:${SESSION_ID}`);
    expect(postedBy).toBe('approver');
    expect(options).toEqual({ origin: 'stocktake', physicalCount: true });
  });

  it('ghi sổ chứng từ lỗi (ví dụ âm tồn thực tế): ROLLBACK, không COMMIT, không đánh dấu đợt', async () => {
    const db = fakeDatabase();
    const documents = documentStore(async () => {
      throw Object.assign(new Error('Không đủ tồn thực tế'), { code: 'INSUFFICIENT_PHYSICAL_STOCK' });
    });
    await expect(new TestStore(db.pool, documents).postAtomically('tenant', SESSION_ID, plan())).rejects.toThrow(
      'Không đủ tồn thực tế',
    );
    expect(db.statements).toContain('ROLLBACK');
    expect(db.statements).not.toContain('COMMIT');
    expect(index(db.statements, /SET status = 'POSTED'/)).toBe(-1);
    expect(db.state().status).toBe('APPROVED');
  });

  it('chứng từ đã ghi sổ nhưng đánh dấu đợt lỗi: ROLLBACK cả giao dịch (chứng từ đi theo), không COMMIT', async () => {
    const db = fakeDatabase({ failOn: /SET status = 'POSTED'/ });
    const documents = documentStore();
    await expect(new TestStore(db.pool, documents).postAtomically('tenant', SESSION_ID, plan())).rejects.toThrow(
      'lỗi giả lập',
    );
    // Chứng từ ghi sổ trên client này nên nằm trong cùng giao dịch bị rollback.
    expect(documents.mock).toHaveBeenCalledTimes(1);
    expect(db.statements.at(-1)).toBe('ROLLBACK');
    expect(db.statements).not.toContain('COMMIT');
    expect(db.state().status).toBe('APPROVED');
  });

  it('lỗi ở mọi điểm của chuỗi đều không COMMIT; thử lại sau lỗi hoàn tất đúng một lần', async () => {
    const points: Array<{ name: string; failOn?: RegExp; failDocument?: boolean; failBuild?: boolean }> = [
      { name: 'khoá đợt', failOn: /FOR UPDATE OF s/ },
      { name: 'đọc dòng kiểm kê', failOn: /FROM inventory_schema\.stocktake_lines l/ },
      { name: 'dựng chứng từ', failBuild: true },
      { name: 'ghi sổ chứng từ', failDocument: true },
      { name: 'đánh dấu đợt', failOn: /SET status = 'POSTED'/ },
      { name: 'đọc giữ chỗ', failOn: /FROM inventory_schema\.material_inventory b/ },
    ];
    for (const point of points) {
      const db = fakeDatabase({
        failOn: point.failOn,
        shortRows: [{ material_id: MATERIAL_ID, code: 'VT-A', name: 'A', unit: 'Cái', quantity: '6', quantity_reserved: '8', quantity_blocked: '0' }],
      });
      const documents = documentStore(async () => {
        if (point.failDocument) throw new Error('lỗi ghi sổ chứng từ');
        return { document: postedDocument(), transactions: [] };
      });
      const store = new TestStore(db.pool, documents);
      const failing = plan(point.failBuild ? { buildDocument: () => { throw new Error('lỗi dựng chứng từ'); } } : {});
      await expect(store.postAtomically('tenant', SESSION_ID, failing)).rejects.toThrow();
      expect(db.statements).toContain('ROLLBACK');
      expect(db.statements).not.toContain('COMMIT');
      expect(db.state().status).toBe('APPROVED');
      expect(db.state().documentId).toBeNull();
    }
  });

  it('đợt đã Đã ghi sổ (người khác vừa xong hoặc gọi lại): không tạo chứng từ, không đổi gì, báo lại giữ chỗ thiếu', async () => {
    const db = fakeDatabase({
      status: 'POSTED',
      shortRows: [
        { material_id: MATERIAL_ID, code: 'VT-A', name: 'Vật tư A', unit: 'Cái', quantity: '6', quantity_reserved: '8', quantity_blocked: '0' },
      ],
      openReservations: [{ material_id: MATERIAL_ID, reservation_code: 'GH-0001' }],
    });
    const documents = documentStore();
    const testPlan = plan();
    const outcome = await new TestStore(db.pool, documents).postAtomically('tenant', SESSION_ID, testPlan);
    expect(outcome.replayed).toBe(true);
    expect(outcome.session.status).toBe('POSTED');
    expect(documents.mock).not.toHaveBeenCalled();
    expect(testPlan.checked).toBe(0);
    expect(testPlan.built).toBe(0);
    expect(index(db.statements, /UPDATE inventory_schema\.stocktake_sessions/)).toBe(-1);
    expect(outcome.reservationShortfalls).toEqual([
      {
        materialCode: 'VT-A',
        materialName: 'Vật tư A',
        unit: 'Cái',
        warehouseCode: 'KHO-1',
        quantity: 6,
        reserved: 8,
        shortfall: 2,
        reservationCodes: ['GH-0001'],
      },
    ]);
  });

  it('đợt chưa ở trạng thái ghi sổ được: check ném lỗi trước khi chạm chứng từ', async () => {
    const db = fakeDatabase({ status: 'PENDING_APPROVAL' });
    const documents = documentStore();
    const testPlan = plan({
      check: () => {
        throw Object.assign(new Error('chưa duyệt'), { code: 'INVALID_STOCKTAKE_TRANSITION' });
      },
    });
    await expect(new TestStore(db.pool, documents).postAtomically('tenant', SESSION_ID, testPlan)).rejects.toThrow('chưa duyệt');
    expect(documents.mock).not.toHaveBeenCalled();
    expect(db.statements).toContain('ROLLBACK');
  });

  it('đợt không có chênh lệch: đánh dấu Đã ghi sổ không kèm chứng từ', async () => {
    const db = fakeDatabase();
    const documents = documentStore();
    const outcome = await new TestStore(db.pool, documents).postAtomically(
      'tenant',
      SESSION_ID,
      plan({ buildDocument: () => undefined }),
    );
    expect(documents.mock).not.toHaveBeenCalled();
    expect(outcome.document).toBeUndefined();
    expect(outcome.session).toMatchObject({ status: 'POSTED', documentId: undefined });
    expect(db.statements).toContain('COMMIT');
  });

  it('gọi lại cùng khoá sau lỗi cũ (chứng từ đã ghi sổ mà đợt chưa đánh dấu): nhận chứng từ cũ và đánh dấu, một giao dịch', async () => {
    const db = fakeDatabase();
    // `createAndPostIn` thật trả chứng từ POSTED cũ theo khoá chống lặp thay vì ghi sổ lần hai.
    const documents = documentStore(async () => ({ document: postedDocument(), transactions: [] }));
    const outcome = await new TestStore(db.pool, documents).postAtomically('tenant', SESSION_ID, plan());
    expect(outcome.session).toMatchObject({ status: 'POSTED', documentId: 'doc-1' });
    expect(documents.mock.mock.calls[0][2].idempotencyKey).toBe(`stocktake:${SESSION_ID}`);
    expect(count(db.statements, 'COMMIT')).toBe(1);
  });

  it('chứng từ chưa ở trạng thái Đã ghi sổ (ví dụ Chờ duyệt) thì KHÔNG đánh dấu đợt, rollback', async () => {
    const db = fakeDatabase();
    const documents = documentStore(async () => ({ document: postedDocument('PENDING'), transactions: [] }));
    await expect(
      new TestStore(db.pool, documents).postAtomically('tenant', SESSION_ID, plan()),
    ).rejects.toMatchObject({ code: 'STOCKTAKE_DOCUMENT_NOT_POSTED' });
    expect(index(db.statements, /SET status = 'POSTED'/)).toBe(-1);
    expect(db.statements).toContain('ROLLBACK');
    expect(db.statements).not.toContain('COMMIT');
  });

  it('giữ chỗ thiếu hàng sau điều chỉnh giảm: ghi sổ vẫn thành công, trả cảnh báo, không sửa hay huỷ giữ chỗ nào', async () => {
    const db = fakeDatabase({
      shortRows: [
        { material_id: MATERIAL_ID, code: 'VT-A', name: 'Vật tư A', unit: 'Cái', quantity: '6', quantity_reserved: '10', quantity_blocked: '0' },
      ],
      openReservations: [
        { material_id: MATERIAL_ID, reservation_code: 'GH-0001' },
        { material_id: MATERIAL_ID, reservation_code: 'GH-0002' },
      ],
    });
    const documents = documentStore();
    const outcome = await new TestStore(db.pool, documents).postAtomically('tenant', SESSION_ID, plan());
    expect(outcome.session.status).toBe('POSTED');
    // Thiếu 4 so với giữ 10 trên tồn 6.
    expect(outcome.reservationShortfalls).toEqual([
      expect.objectContaining({
        materialCode: 'VT-A',
        quantity: 6,
        reserved: 10,
        shortfall: 4,
        reservationCodes: ['GH-0001', 'GH-0002'],
      }),
    ]);
    expect(db.statements.some((text) => /(UPDATE|DELETE FROM|INSERT INTO) inventory_schema\.reservation/.test(text))).toBe(false);
    expect(db.statements).toContain('COMMIT');
  });

  it('không có giữ chỗ thiếu thì không truy vấn danh sách giữ chỗ và trả mảng rỗng', async () => {
    const db = fakeDatabase();
    const documents = documentStore();
    const outcome = await new TestStore(db.pool, documents).postAtomically('tenant', SESSION_ID, plan());
    expect(outcome.reservationShortfalls).toEqual([]);
    expect(index(db.statements, /FROM inventory_schema\.reservation_items/)).toBe(-1);
  });
});
