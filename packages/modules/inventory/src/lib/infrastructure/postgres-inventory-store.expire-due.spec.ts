import type { Pool } from 'pg';
import { PostgresInventoryStore } from './postgres-inventory-store.js';
import { EXPIRABLE_RESERVATION_SQL } from './postgres-reservation-support.js';

/** Pool giả: ghi câu SELECT chọn giữ hàng hết hạn; không có giữ hàng nào thoả thì trả rỗng. */
function fakeStore(rows: Record<string, unknown>[]) {
  const statements: string[] = [];
  const client = {
    query: async (text: string) => {
      statements.push(text);
      return { rows: /FOR UPDATE OF r SKIP LOCKED/.test(text) ? rows : [] };
    },
    release: () => undefined,
  };
  const pool = { connect: async () => client } as unknown as Pool;
  const store = new PostgresInventoryStore(
    { require: () => ({ tenantId: 't1' }) } as never,
    { forTenant: async () => pool } as never,
  );
  return { store, statements };
}

describe('giữ hàng hết hạn không được hết hạn khi chứng từ xuất còn mở', () => {
  it('câu chọn loại trừ giữ hàng được chứng từ nháp, chờ duyệt, đã duyệt tham chiếu', () => {
    expect(EXPIRABLE_RESERVATION_SQL).toMatch(/NOT EXISTS/);
    expect(EXPIRABLE_RESERVATION_SQL).toMatch(/stock_document_lines/);
    expect(EXPIRABLE_RESERVATION_SQL).toMatch(/d\.status IN \('DRAFT', 'PENDING', 'APPROVED'\)/);
    expect(EXPIRABLE_RESERVATION_SQL).toMatch(/l\.reservation_id = r\.id/);
    expect(EXPIRABLE_RESERVATION_SQL).toMatch(/SKIP LOCKED/);
  });

  it('expireDue dùng đúng câu chọn đó và không nhả khi không có giữ hàng thoả điều kiện', async () => {
    const { store, statements } = fakeStore([]);
    await expect(store.reservation.expireDue('t1', 5)).resolves.toEqual([]);
    expect(statements.some((text) => text.includes('NOT EXISTS') && text.includes('stock_document_lines'))).toBe(true);
    expect(statements.some((text) => /UPDATE inventory_schema\.reservations/.test(text))).toBe(false);
  });
});
