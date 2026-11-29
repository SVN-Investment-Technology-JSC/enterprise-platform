import type { Pool } from 'pg';
import { PostgresInventoryStore } from './postgres-inventory-store.js';

interface Statement {
  readonly text: string;
  readonly values: readonly unknown[];
}

/** Pool giả: `before` là dòng đọc trước khi sửa (khoá FOR UPDATE), `after` là dòng RETURNING của UPDATE. */
function fakeStore(before: Record<string, unknown> | undefined, after: Record<string, unknown> | undefined) {
  const statements: Statement[] = [];
  const client = {
    query: async (text: string, values: readonly unknown[] = []) => {
      statements.push({ text, values });
      if (/FOR UPDATE/.test(text)) return { rows: before ? [before] : [] };
      if (/^\s*UPDATE inventory_schema\.(assets|materials)/.test(text)) return { rows: after ? [after] : [] };
      return { rows: [] };
    },
    release: () => undefined,
  };
  const pool = { connect: async () => client, query: client.query } as unknown as Pool;
  const store = new PostgresInventoryStore(
    { require: () => ({ tenantId: 't1' }) } as never,
    { forTenant: async () => pool } as never,
  );
  return { store, statements };
}

const row = (status: string, kind = 'ASSET') => ({
  id: '11111111-1111-4111-8111-111111111111',
  code: 'MBA-T1',
  name: 'Máy biến áp T1',
  kind,
  status,
  created_at: new Date('2026-01-01T00:00:00Z'),
  updated_at: new Date('2026-01-01T00:00:00Z'),
});

const outbox = (statements: Statement[]) =>
  statements.filter((statement) => /INSERT INTO integration_schema\.outbox_events/.test(statement.text));

describe('Kho phát inventory.asset.status-changed khi đổi trạng thái thiết bị', () => {
  it('thanh lý: ghi sự kiện vào outbox cùng transaction với UPDATE', async () => {
    const { store, statements } = fakeStore(row('OPERATING'), row('DISPOSED'));
    await store.asset.update('t1', 'MBA-T1', { status: 'DISPOSED' }, undefined, { actorUserId: 'user-9' });

    const texts = statements.map((statement) => statement.text.trim());
    const begin = texts.findIndex((text) => text === 'BEGIN');
    const update = texts.findIndex((text) => /^UPDATE inventory_schema\.assets/.test(text));
    const insert = texts.findIndex((text) => /INSERT INTO integration_schema\.outbox_events/.test(text));
    const commit = texts.findIndex((text) => text === 'COMMIT');
    expect(begin).toBeGreaterThanOrEqual(0);
    expect(update).toBeGreaterThan(begin);
    expect(insert).toBeGreaterThan(update);
    expect(commit).toBeGreaterThan(insert);

    const [written] = outbox(statements);
    expect(written.values[3]).toBe('inventory.asset.status-changed');
    const envelope = JSON.parse(String(written.values[5])) as { tenantId: string; source: string; payload: Record<string, unknown> };
    expect(envelope).toMatchObject({ tenantId: 't1', source: 'inventory' });
    expect(envelope.payload).toMatchObject({
      assetCode: 'MBA-T1',
      assetName: 'Máy biến áp T1',
      status: 'DISPOSED',
      previousStatus: 'OPERATING',
      actorUserId: 'user-9',
    });
    expect(Number.isNaN(Date.parse(String(envelope.payload['changedAt'])))).toBe(false);
  });

  it('khôi phục từ thanh lý: trạng thái trước là DISPOSED (nhãn cũ cũng được chuẩn hoá)', async () => {
    const { store, statements } = fakeStore(row('Đã thanh lý'), row('OPERATING'));
    await store.asset.update('t1', 'MBA-T1', { status: 'OPERATING' });
    const [written] = outbox(statements);
    const envelope = JSON.parse(String(written.values[5])) as { payload: Record<string, unknown> };
    expect(envelope.payload).toMatchObject({ status: 'OPERATING', previousStatus: 'DISPOSED', actorUserId: null });
  });

  it('thanh lý lại thiết bị đã thanh lý không phát thêm sự kiện', async () => {
    const { store, statements } = fakeStore(row('DISPOSED'), row('DISPOSED'));
    await store.asset.update('t1', 'MBA-T1', { status: 'DISPOSED' });
    expect(outbox(statements)).toHaveLength(0);
  });

  it('sửa hồ sơ không đụng trạng thái thì không mở transaction và không phát sự kiện', async () => {
    const { store, statements } = fakeStore(row('OPERATING'), row('OPERATING'));
    await store.asset.update('t1', 'MBA-T1', { name: 'Tên mới' });
    expect(outbox(statements)).toHaveLength(0);
    expect(statements.some((statement) => statement.text.trim() === 'BEGIN')).toBe(false);
  });

  it('không có thiết bị thì trả null và không phát sự kiện', async () => {
    const { store, statements } = fakeStore(undefined, undefined);
    await expect(store.asset.update('t1', 'KHONG-CO', { status: 'DISPOSED' })).resolves.toBeNull();
    expect(outbox(statements)).toHaveLength(0);
  });

  it('updateProfile: chỉ dòng kind ASSET mới phát; mã vật tư trong kho thì không', async () => {
    const asset = fakeStore(row('OPERATING'), row('DISPOSED'));
    await asset.store.item.updateProfile('t1', 'MBA-T1', { status: 'DISPOSED' }, undefined, { actorUserId: 'u1' });
    expect(outbox(asset.statements)).toHaveLength(1);

    const stock = fakeStore(row('OPERATING', 'STOCK'), row('DISPOSED', 'STOCK'));
    await stock.store.item.updateProfile('t1', 'MBA-T1', { status: 'DISPOSED' });
    expect(outbox(stock.statements)).toHaveLength(0);
  });
});
