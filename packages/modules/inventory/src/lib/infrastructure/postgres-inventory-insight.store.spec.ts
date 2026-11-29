import type { Pool } from 'pg';
import { PostgresInventoryInsightStore } from './postgres-inventory-insight.store.js';

type Handler = (text: string, params: unknown[]) => Record<string, unknown>[];

/** Pool giả ghi lại từng câu SQL và tham số; `handler` quyết định dòng trả về. */
function fake(handler: Handler) {
  const log: { text: string; params: unknown[] }[] = [];
  const run = async (text: string, params: unknown[] = []) => {
    log.push({ text, params });
    const rows = handler(text, params);
    return { rows, rowCount: rows.length };
  };
  const client = { query: run, release: () => undefined };
  const pool = { query: run, connect: async () => client } as unknown as Pool;
  const store = new PostgresInventoryInsightStore(
    { require: () => ({ tenantId: 't1' }) } as never,
    { forTenant: async () => pool } as never,
  );
  return { store, log };
}

describe('tra cứu theo mã: thứ tự các tầng khớp', () => {
  it('khớp mã ở tầng đầu thì không hỏi mã vạch, serial', async () => {
    const { store, log } = fake(() => [{ id: 'm1', code: 'VT-001', name: 'A', kind: 'STOCK', unit: 'Cái', matched: 'VT-001' }]);
    const matches = await store.findMatches('t1', 'vt-001');
    expect(matches).toEqual([
      { materialId: 'm1', code: 'VT-001', name: 'A', kind: 'MATERIAL', unit: 'Cái', matchedBy: 'CODE', matchedValue: 'VT-001' },
    ]);
    expect(log).toHaveLength(1);
    expect(log[0].text).toMatch(/lower\(m\.code\) = lower\(\$1\)/);
    expect(log[0].params).toEqual(['vt-001']);
  });

  it('không khớp mã thì thử lần lượt mã vạch, mã QR, mã nội bộ rồi serial', async () => {
    const { store, log } = fake((text) =>
      /upper\(btrim\(m\.serial_number\)\)/.test(text)
        ? [{ id: 'a1', code: 'AST-1', name: 'Máy', kind: 'ASSET', unit: null, matched: 'SN-77' }]
        : [],
    );
    const matches = await store.findMatches('t1', 'SN-77');
    expect(log).toHaveLength(5);
    expect(log.map((entry) => /WHERE (?:lower|upper)\((?:btrim\()?m\.(\w+)/.exec(entry.text)?.[1])).toEqual([
      'code',
      'barcode',
      'qr_code',
      'internal_code',
      'serial_number',
    ]);
    expect(matches[0]).toMatchObject({ kind: 'ASSET', matchedBy: 'SERIAL', matchedValue: 'SN-77' });
  });

  it('không tầng nào khớp: danh sách rỗng', async () => {
    const { store } = fake(() => []);
    await expect(store.findMatches('t1', 'khong-co')).resolves.toEqual([]);
  });

  it('một mặt hàng khớp serial hai lần (bảng serial và cột serial) chỉ tính một', async () => {
    const row = { id: 'a1', code: 'AST-1', name: 'Máy', kind: 'ASSET', matched: 'SN-1' };
    const { store } = fake((text) => (/serial_tracking/.test(text) ? [row, row] : []));
    await expect(store.findMatches('t1', 'SN-1')).resolves.toHaveLength(1);
  });
});

describe('danh sách định mức tồn: SQL', () => {
  const empty: Handler = () => [];

  it('sắp theo khoá trong danh sách trắng, chiều tăng giảm, phân trang bằng tham số', async () => {
    const { store, log } = fake(empty);
    await store.stockLevels('t1', {}, { sort: 'shortage', direction: 'desc', limit: 20, offset: 40 });
    const page = log.find((entry) => /ORDER BY/.test(entry.text)) as (typeof log)[number];
    expect(page.text).toMatch(/ORDER BY c\.shortage DESC, lower\(c\.code\) ASC/);
    expect(page.params.slice(-2)).toEqual([20, 40]);
  });

  it('lọc trạng thái, phân loại, kho, tìm kiếm bằng tham số (không nối chuỗi)', async () => {
    const { store, log } = fake(empty);
    await store.stockLevels(
      't1',
      { search: "a'b%", status: 'BELOW_MIN', category: 'Bulong', warehouseCode: 'KHO-A' },
      { sort: 'code', direction: 'asc', limit: 10, offset: 0 },
    );
    const page = log.find((entry) => /ORDER BY/.test(entry.text)) as (typeof log)[number];
    expect(page.text).not.toContain("a'b");
    expect(page.params).toEqual(expect.arrayContaining(['%a\'b\\%%', 'Bulong', 'KHO-A', 'BELOW_MIN']));
    expect(page.text).toMatch(/c\.status = \$/);
  });

  it('chỉ cần nhập: lọc ba trạng thái Hết hàng, Dưới tối thiểu, Sắp hết', async () => {
    const { store, log } = fake(empty);
    await store.stockLevels('t1', { needOrder: true }, { sort: 'status', direction: 'asc', limit: 10, offset: 0 });
    expect((log.find((entry) => /ORDER BY/.test(entry.text)) as (typeof log)[number]).params).toEqual(expect.arrayContaining([['OUT', 'BELOW_MIN', 'NEAR_MIN']]));
  });

  it('dòng trả về dùng công thức của contracts và đếm theo trạng thái', async () => {
    const { store } = fake((text) =>
      /GROUP BY status/.test(text)
        ? [{ status: 'BELOW_MIN', n: 2 }, { status: 'OK', n: 5 }]
        : [
            {
              id: 'm1', code: 'VT-1', name: 'A', unit: 'Cái', category: null, on_hand: '4', reserved: '1', blocked: '0',
              available: '3', min_stock: '10', max_stock: '50', warehouse_on_hand: null, total: 1,
            },
          ],
    );
    const page = await store.stockLevels('t1', {}, { sort: 'status', direction: 'asc', limit: 10, offset: 0 });
    expect(page.summary).toEqual({ OK: 5, NEAR_MIN: 0, BELOW_MIN: 2, OUT: 0, NO_NORM: 0 });
    expect(page.total).toBe(1);
    expect(page.rows[0]).toMatchObject({ available: 3, shortage: 7, suggestedOrder: 47, status: 'BELOW_MIN' });
    expect(page.rows[0].warehouseOnHand).toBeUndefined();
  });
});

describe('kiểm lại cảnh báo sắp hết', () => {
  const low = { id: 'm1', code: 'VT-1', name: 'A', min_stock: '10', available: '3' };

  it('dưới tối thiểu và chưa từng báo mức này: ghi một sự kiện vào outbox', async () => {
    const { store, log } = fake((text) => (/FROM inventory_schema.materials m/.test(text) ? [low] : []));
    await expect(store.recheckLowStock('t1', 'VT-1')).resolves.toBe(true);
    const insert = log.find((entry) => /INSERT INTO integration_schema.outbox_events/.test(entry.text));
    expect(insert).toBeDefined();
    expect(JSON.parse(String(insert?.params[5]))).toMatchObject({
      type: 'inventory.stock.low',
      payload: { sourceId: 'min-level:m1:10', minimum: 10, available: 3 },
    });
  });

  it('đã báo đúng mức này rồi: không phát lại (không spam)', async () => {
    const { store, log } = fake((text) => {
      if (/FROM inventory_schema.materials m/.test(text)) return [low];
      if (/FROM integration_schema.outbox_events/.test(text)) return [{ '?column?': 1 }];
      return [];
    });
    await expect(store.recheckLowStock('t1', 'VT-1')).resolves.toBe(false);
    expect(log.some((entry) => /INSERT INTO integration_schema.outbox_events/.test(entry.text))).toBe(false);
  });

  it('còn đủ hàng: không phát', async () => {
    const { store, log } = fake(() => []);
    await expect(store.recheckLowStock('t1', 'VT-1')).resolves.toBe(false);
    expect(log.some((entry) => /outbox_events/.test(entry.text))).toBe(false);
  });
});
