import { INVENTORY_ASSET_STATUS_CHANGED } from '@enterprise-platform/contracts-integration';
import type { Pool } from 'pg';
import {
  ASSET_DISPOSED_PAUSED_REASON,
  ASSET_RESTORED_PAUSED_REASON,
  applyAssetStatusEvent,
  assetEventAffectsSchedules,
  isMaintenanceAssetEvent,
} from './maintenance-asset-events.js';

const S1 = '11111111-1111-4111-8111-111111111111';
const S2 = '22222222-2222-4222-8222-222222222222';

type Row = Record<string, unknown>;

/** Pool giả giữ một bảng lịch nhỏ; hiểu đúng hai câu SELECT ... FOR UPDATE và UPDATE của consumer. */
function setup(schedules: Row[]) {
  const log: { sql: string; params: unknown[] }[] = [];
  const table = schedules.map((row) => ({ ...row }));
  const run = async (sql: string, params: unknown[] = []) => {
    log.push({ sql, params });
    if (/^\s*SELECT id FROM maintenance_schema\.schedules/.test(sql) && sql.includes('FOR UPDATE')) {
      const [assetCode, reason] = params as [string, string];
      const matches = table.filter((row) => {
        if (row['asset_code'] !== assetCode) return false;
        if (sql.includes("status = 'active' OR")) return row['status'] === 'active' || (row['status'] === 'paused' && row['paused_reason'] === reason);
        return row['status'] === 'paused' && row['paused_reason'] === reason;
      });
      return { rows: matches.map((row) => ({ id: row['id'] })), rowCount: matches.length };
    }
    if (/^\s*UPDATE maintenance_schema\.schedules/.test(sql)) {
      const [ids, reason] = params as [string[], string];
      for (const row of table) {
        if (!ids.includes(String(row['id']))) continue;
        row['paused_reason'] = reason;
        if (sql.includes("status = 'paused'")) row['status'] = 'paused';
      }
      return { rows: [], rowCount: ids.length };
    }
    return { rows: [], rowCount: 0 };
  };
  const client = { query: jest.fn(run), release: jest.fn() };
  const pool = { query: jest.fn(run), connect: jest.fn(async () => client) } as unknown as Pool;
  const texts = () => log.map((entry) => entry.sql.trim());
  return { pool, table, log, texts };
}

const sched = (id: string, over: Row = {}): Row => ({ id, asset_code: 'MBA-T1', status: 'active', paused_reason: null, ...over });
const disposed = { assetCode: 'MBA-T1', assetName: 'Máy biến áp T1', status: 'DISPOSED', previousStatus: 'OPERATING' };
const restored = { assetCode: 'MBA-T1', assetName: 'Máy biến áp T1', status: 'OPERATING', previousStatus: 'DISPOSED' };

describe('lọc sự kiện của Kho', () => {
  it('chỉ nhận inventory.asset.status-changed', () => {
    expect(isMaintenanceAssetEvent(INVENTORY_ASSET_STATUS_CHANGED)).toBe(true);
    expect(isMaintenanceAssetEvent('inventory.stock.issued')).toBe(false);
  });

  it('chỉ đáng xử lý khi thiết bị vào hoặc ra khỏi trạng thái thanh lý', () => {
    expect(assetEventAffectsSchedules(INVENTORY_ASSET_STATUS_CHANGED, disposed)).toBe(true);
    expect(assetEventAffectsSchedules(INVENTORY_ASSET_STATUS_CHANGED, restored)).toBe(true);
    expect(assetEventAffectsSchedules(INVENTORY_ASSET_STATUS_CHANGED, { ...disposed, status: 'STOPPED', previousStatus: 'OPERATING' })).toBe(false);
    expect(assetEventAffectsSchedules(INVENTORY_ASSET_STATUS_CHANGED, { ...disposed, previousStatus: 'DISPOSED' })).toBe(false);
    expect(assetEventAffectsSchedules(INVENTORY_ASSET_STATUS_CHANGED, { ...disposed, assetCode: ' ' })).toBe(false);
    expect(assetEventAffectsSchedules(INVENTORY_ASSET_STATUS_CHANGED, null)).toBe(false);
    expect(assetEventAffectsSchedules('inventory.stock.issued', disposed)).toBe(false);
  });
});

describe('thanh lý thiết bị tạm dừng lịch bảo trì', () => {
  it('mọi lịch đang chạy của đúng thiết bị tạm dừng với lý do ASSET_DISPOSED, trong một transaction, khoá dòng trước khi ghi', async () => {
    const { pool, table, texts } = setup([
      sched(S1),
      sched(S2, { status: 'paused', paused_reason: 'MANUAL' }),
      sched('33333333-3333-4333-8333-333333333333', { asset_code: 'KHAC-01' }),
    ]);
    await expect(applyAssetStatusEvent(pool, INVENTORY_ASSET_STATUS_CHANGED, disposed)).resolves.toBe('paused');
    expect(table[0]).toMatchObject({ status: 'paused', paused_reason: ASSET_DISPOSED_PAUSED_REASON });
    // Lịch đã dừng tay giữ nguyên lý do của người dùng; lịch của thiết bị khác không bị đụng.
    expect(table[1]).toMatchObject({ status: 'paused', paused_reason: 'MANUAL' });
    expect(table[2]).toMatchObject({ status: 'active', paused_reason: null });

    const order = texts();
    expect(order[0]).toBe('BEGIN');
    const lock = order.findIndex((sql) => sql.includes('FOR UPDATE'));
    const update = order.findIndex((sql) => sql.startsWith('UPDATE maintenance_schema.schedules'));
    expect(lock).toBeGreaterThan(0);
    expect(update).toBeGreaterThan(lock);
    expect(order[order.length - 1]).toBe('COMMIT');
    expect(order.some((sql) => /DELETE|occurrences/.test(sql))).toBe(false);
  });

  it('chạy lặp an toàn: sự kiện giao lại không tìm thấy lịch đang chạy nên không đổi gì', async () => {
    const { pool, table, log } = setup([sched(S1)]);
    await expect(applyAssetStatusEvent(pool, INVENTORY_ASSET_STATUS_CHANGED, disposed)).resolves.toBe('paused');
    const writes = () => log.filter((entry) => entry.sql.trim().startsWith('UPDATE')).length;
    expect(writes()).toBe(1);
    await expect(applyAssetStatusEvent(pool, INVENTORY_ASSET_STATUS_CHANGED, disposed)).resolves.toBe('ignored');
    expect(writes()).toBe(1);
    expect(table[0]).toMatchObject({ status: 'paused', paused_reason: ASSET_DISPOSED_PAUSED_REASON });
  });

  it('lịch bị module Quy trình tắt tạm cũng chuyển sang ASSET_DISPOSED, để bật lại module Quy trình không bật lại nó', async () => {
    const { pool, table } = setup([sched(S1, { status: 'paused', paused_reason: 'PROCEDURE_ENTITLEMENT_DISABLED' })]);
    await expect(applyAssetStatusEvent(pool, INVENTORY_ASSET_STATUS_CHANGED, disposed)).resolves.toBe('paused');
    expect(table[0]).toMatchObject({ status: 'paused', paused_reason: ASSET_DISPOSED_PAUSED_REASON });
  });

  it('thiết bị không có lịch: bỏ qua, không ghi gì', async () => {
    const { pool, log } = setup([]);
    await expect(applyAssetStatusEvent(pool, INVENTORY_ASSET_STATUS_CHANGED, disposed)).resolves.toBe('ignored');
    expect(log.some((entry) => entry.sql.trim().startsWith('UPDATE'))).toBe(false);
  });

  it('lỗi giữa chừng: rollback, không nuốt lỗi (để worker thử lại)', async () => {
    const { pool, log } = setup([sched(S1)]);
    const client = await (pool as unknown as { connect: () => Promise<{ query: jest.Mock }> }).connect();
    const original = client.query.getMockImplementation() as (sql: string, params?: unknown[]) => Promise<unknown>;
    client.query.mockImplementation(async (sql: string, params?: unknown[]) => {
      if (sql.trim().startsWith('UPDATE')) throw new Error('mất kết nối');
      return original(sql, params);
    });
    await expect(applyAssetStatusEvent(pool, INVENTORY_ASSET_STATUS_CHANGED, disposed)).rejects.toThrow('mất kết nối');
    expect(log.some((entry) => entry.sql.trim() === 'ROLLBACK')).toBe(true);
  });
});

describe('khôi phục thiết bị KHÔNG tự bật lại lịch', () => {
  it('lịch ASSET_DISPOSED vẫn tạm dừng, chỉ đổi lý do sang ASSET_RESTORED', async () => {
    const { pool, table } = setup([sched(S1, { status: 'paused', paused_reason: ASSET_DISPOSED_PAUSED_REASON })]);
    await expect(applyAssetStatusEvent(pool, INVENTORY_ASSET_STATUS_CHANGED, restored)).resolves.toBe('noted');
    expect(table[0]).toMatchObject({ status: 'paused', paused_reason: ASSET_RESTORED_PAUSED_REASON });
  });

  it('không đụng lịch đang chạy hay lịch dừng tay; lặp lại thì bỏ qua', async () => {
    const { pool, table } = setup([
      sched(S1),
      sched(S2, { status: 'paused', paused_reason: 'MANUAL' }),
    ]);
    await expect(applyAssetStatusEvent(pool, INVENTORY_ASSET_STATUS_CHANGED, restored)).resolves.toBe('ignored');
    expect(table[0]).toMatchObject({ status: 'active', paused_reason: null });
    expect(table[1]).toMatchObject({ status: 'paused', paused_reason: 'MANUAL' });
  });
});

describe('sự kiện không liên quan', () => {
  it('đổi giữa các trạng thái khác, payload thiếu mã, loại lạ: không mở transaction', async () => {
    const { pool, log } = setup([sched(S1)]);
    const stopped = { ...disposed, status: 'STOPPED', previousStatus: 'OPERATING' };
    await expect(applyAssetStatusEvent(pool, INVENTORY_ASSET_STATUS_CHANGED, stopped)).resolves.toBe('ignored');
    await expect(applyAssetStatusEvent(pool, INVENTORY_ASSET_STATUS_CHANGED, { status: 'DISPOSED' })).resolves.toBe('ignored');
    await expect(applyAssetStatusEvent(pool, 'inventory.stock.issued', disposed)).resolves.toBe('ignored');
    expect(log).toHaveLength(0);
  });
});
