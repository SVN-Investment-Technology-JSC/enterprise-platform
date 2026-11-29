import type { PostgresPoolRegistry, TenantDatabaseRegistry } from '@enterprise-platform/adapter-database';
import { PostgresMaintenanceStore, SCHEDULE_HAS_OCCURRENCES_MESSAGE, escapeLike } from './postgres-maintenance-store.js';

const UUID_A = '11111111-1111-4111-8111-111111111111';
const UUID_B = '22222222-2222-4222-8222-222222222222';
const NOW = new Date('2026-11-29T05:00:00.000Z'); // 29/11/2026 12:00 giờ Việt Nam
const actor = { tenantId: 'tenant', userId: UUID_B, displayName: 'Kỹ thuật viên', canManage: true };

type Handler = (sql: string, params: unknown[]) => { rows?: Record<string, unknown>[]; rowCount?: number } | undefined;

/** Pool giả: `handler` trả lời theo câu SQL; câu nào không khớp trả rỗng. Client trong transaction ghi chung nhật ký. */
function setup(handler: Handler = () => undefined) {
  const log: { sql: string; params: unknown[] }[] = [];
  const run = async (sql: string, params: unknown[] = []) => {
    log.push({ sql, params });
    const answer = handler(sql, params);
    return { rows: answer?.rows ?? [], rowCount: answer?.rowCount ?? answer?.rows?.length ?? 0 };
  };
  const client = { query: jest.fn(run), release: jest.fn() };
  const pool = { query: jest.fn(run), connect: jest.fn(async () => client) };
  const store = new PostgresMaintenanceStore(
    { require: () => ({ tenantId: 'tenant' }) } as unknown as TenantDatabaseRegistry,
    { forTenant: async () => pool } as unknown as PostgresPoolRegistry,
    'http://procedure.test',
  );
  const find = (text: string) => log.find((entry) => entry.sql.includes(text));
  return { store, pool, client, log, find };
}

const occurrenceRow = (overrides: Record<string, unknown> = {}) => ({
  id: UUID_A, kind: 'incident', code: 'INC-2026-0001', display_title: 'Sự cố', title: 'Sự cố', asset_code: 'MBA-T1', priority: 'High',
  status: 'in_progress', due_at: new Date('2026-11-29T01:00:00.000Z'), created_at: new Date('2026-11-29T01:00:00.000Z'), ...overrides,
});

describe('createSchedule: ngày bắt đầu trong quá khứ và múi giờ', () => {
  const scheduleRow = {
    id: 'sch-1', code: 'SCH-1', title: 'Bảo trì', asset_code: 'MBA-T1', frequency: 'month', priority: 'Normal', status: 'active',
    start_date: '2026-01-31', timezone: 'Asia/Ho_Chi_Minh', created_at: new Date(), updated_at: new Date(), next_due_at: new Date(),
  };
  const handler: Handler = (sql) => (sql.includes('INSERT INTO maintenance_schema.schedules') ? { rows: [scheduleRow] } : undefined);

  it('lịch tháng bắt đầu 31/01 tạo ngày 29/11: start_date giữ ngày đã chọn, hạn dời tới 30/11 (không sinh bù 10 tháng)', async () => {
    const { store, find } = setup(handler);
    await store.createSchedule('tenant', { assetCode: 'MBA-T1', frequency: 'month', startDate: '2026-01-31', activate: true }, { now: NOW });
    const insert = find('INSERT INTO maintenance_schema.schedules');
    expect(insert?.params[8]).toBe('2026-01-31');
    expect(insert?.params[10]).toBe('2026-11-30');
  });

  it('lịch tuần bắt đầu quá khứ giữ đúng thứ trong tuần', async () => {
    const { store, find } = setup(handler);
    await store.createSchedule('tenant', { assetCode: 'MBA-T1', frequency: 'week', startDate: '2026-10-05' }, { now: NOW });
    expect(find('INSERT INTO maintenance_schema.schedules')?.params[10]).toBe('2026-11-30'); // thứ Hai
  });

  it('theo chu kỳ trong danh mục tần suất của tenant (quý = 3 tháng)', async () => {
    const { store, find } = setup((sql, params) =>
      sql.includes("key = 'catalog.frequency'")
        ? { rows: [{ value: { options: [{ code: 'quy', label: 'Quý', intervalUnit: 'month', intervalCount: 3, sortOrder: 1, isActive: true }] } }] }
        : handler(sql, params),
    );
    await store.createSchedule('tenant', { assetCode: 'MBA-T1', frequency: 'quy', startDate: '2026-01-31' }, { now: NOW });
    expect(find('INSERT INTO maintenance_schema.schedules')?.params[10]).toBe('2027-01-31');
  });

  it('ngày bắt đầu hôm nay hoặc tương lai giữ nguyên', async () => {
    const { store, log } = setup(handler);
    await store.createSchedule('tenant', { assetCode: 'MBA-T1', frequency: 'week', startDate: '2026-11-29' }, { now: NOW });
    await store.createSchedule('tenant', { assetCode: 'MBA-T2', frequency: 'week', startDate: '2027-02-01' }, { now: NOW });
    expect(log.filter((entry) => entry.sql.includes('INSERT INTO maintenance_schema.schedules')).map((entry) => entry.params[10])).toEqual(['2026-11-29', '2027-02-01']);
  });

  it('hạn lưu 00:00 giờ Việt Nam theo SQL rõ ràng, không dùng ::timestamptz của phiên', async () => {
    const { store, find } = setup(handler);
    await store.createSchedule('tenant', { assetCode: 'MBA-T1', frequency: 'week', startDate: '2026-12-01' }, { now: NOW });
    const sql = find('INSERT INTO maintenance_schema.schedules')?.sql ?? '';
    expect(sql).toContain("($11::date::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')");
    expect(sql).not.toContain('::timestamptz');
  });

  it('ngày bắt đầu sai định dạng hoặc không có thật bị từ chối, không ghi', async () => {
    const { store, log } = setup(handler);
    for (const startDate of ['20/11/2026', '2026-02-30', '']) {
      await expect(store.createSchedule('tenant', { assetCode: 'MBA-T1', frequency: 'week', startDate }, { now: NOW })).rejects.toMatchObject({ code: 'validation' });
    }
    expect(log).toHaveLength(0);
  });
});

describe('sinh phiếu và bỏ qua kỳ giữ ngày neo của lịch tháng', () => {
  it('lịch tháng neo 31: hạn 28/02 -> 31/03 (không phải 28/03)', async () => {
    const schedule = {
      id: 'sch-1', title: 'Bảo trì', asset_code: 'MBA-T1', frequency: 'month', priority: 'Normal', start_date: '2026-01-31',
      next_due_at: new Date('2026-02-27T17:00:00.000Z'), // 28/02 00:00 giờ Việt Nam
    };
    const { store, log } = setup((sql) => {
      if (sql.includes('pg_try_advisory_xact_lock')) return { rows: [{ acquired: true }] };
      if (sql.includes('FROM maintenance_schema.schedules s')) return { rows: [schedule] };
      if (sql.includes('INSERT INTO maintenance_schema.occurrences')) return { rows: [{ id: 'o' }], rowCount: 1 };
      return undefined;
    });
    await store.generateDueOccurrences('tenant', NOW);
    const update = log.find((entry) => entry.sql.includes('SET next_due_at=$2'));
    expect((update?.params[1] as Date).toISOString()).toBe('2026-03-30T17:00:00.000Z'); // 31/03 00:00 giờ Việt Nam
  });

  it('chỉ chọn lịch đang chạy (active): lịch tạm dừng vì thiết bị thanh lý không sinh phiếu, và bị khoá dòng khi chọn', async () => {
    const { store, log } = setup((sql) => (sql.includes('pg_try_advisory_xact_lock') ? { rows: [{ acquired: true }] } : undefined));
    await expect(store.generateDueOccurrences('tenant', NOW)).resolves.toBe(0);
    const select = log.find((entry) => entry.sql.includes('FROM maintenance_schema.schedules s'));
    expect(select?.sql).toMatch(/s\.status='active'/);
    expect(select?.sql).toMatch(/FOR UPDATE OF s SKIP LOCKED/);
    expect(log.some((entry) => entry.sql.includes('INSERT INTO maintenance_schema.occurrences'))).toBe(false);
  });

  it('bỏ qua một kỳ: 30/04 -> 31/05 với neo 31', async () => {
    const { store, log } = setup((sql) => {
      if (sql.includes('SELECT * FROM maintenance_schema.schedules WHERE id')) {
        return { rows: [{ id: 'sch-1', frequency: 'month', start_date: '2026-01-31', next_due_at: new Date('2026-04-29T17:00:00.000Z') }] };
      }
      if (sql.includes('UPDATE maintenance_schema.schedules')) {
        return { rows: [{ id: 'sch-1', code: 'S', title: 'T', asset_code: 'A', frequency: 'month', priority: 'Normal', status: 'active', start_date: '2026-01-31', timezone: 'x', created_at: new Date(), updated_at: new Date() }] };
      }
      return undefined;
    });
    await store.skipNextOccurrence('tenant', 'sch-1');
    const update = log.find((entry) => entry.sql.includes('SET next_due_at = $2'));
    expect((update?.params[1] as Date).toISOString()).toBe('2026-05-30T17:00:00.000Z'); // 31/05 00:00 giờ Việt Nam
  });
});

describe('Lịch sử: tìm kiếm q ở máy chủ', () => {
  const history = () => setup(() => ({ rows: [], rowCount: 0 }));
  const dataQuery = (log: { sql: string; params: unknown[] }[]) => log.find((entry) => entry.sql.includes('ORDER BY o.due_at DESC'));
  const statsQuery = (log: { sql: string; params: unknown[] }[]) => log.find((entry) => entry.sql.includes('count(*) AS total'));

  it('ILIKE không phân biệt hoa thường trên tiêu đề, mã sự cố, mã thiết bị, mã hồ sơ Quy trình, người phụ trách', async () => {
    const { store, log } = history();
    await store.readHistory('tenant', { q: 'máy biến áp' });
    const query = dataQuery(log);
    expect(query?.params).toEqual(['%máy biến áp%']);
    for (const column of ['COALESCE(o.title, s.title)', 'o.code', 'COALESCE(o.asset_code, s.asset_code)', 'o.procedure_instance_code', 'o.assignee_name']) {
      expect(query?.sql).toContain(`${column} ILIKE $1 ESCAPE '\\'`);
    }
  });

  it('thoát % _ \\ để gõ ký tự đó được tìm nguyên văn', async () => {
    const { store, log } = history();
    await store.readHistory('tenant', { q: '100%_a\\b' });
    expect(dataQuery(log)?.params).toEqual(['%100\\%\\_a\\\\b%']);
    expect(escapeLike('%_\\')).toBe('\\%\\_\\\\');
  });

  it('cắt khoảng trắng; rỗng hoặc chỉ toàn khoảng trắng thì không thêm điều kiện; dài quá 100 ký tự bị cắt', async () => {
    const { store, log } = history();
    await store.readHistory('tenant', { q: '  MBA-T1  ' });
    expect(dataQuery(log)?.params).toEqual(['%MBA-T1%']);
    log.length = 0;
    await store.readHistory('tenant', { q: '   ' });
    expect(dataQuery(log)?.sql).not.toContain('ILIKE');
    expect(dataQuery(log)?.params).toEqual([]);
    log.length = 0;
    await store.readHistory('tenant', { q: 'a'.repeat(150) });
    expect(dataQuery(log)?.params).toEqual([`%${'a'.repeat(100)}%`]);
  });

  it('kết hợp AND với các bộ lọc khác và con trỏ keyset; thống kê dùng cùng q nhưng không có con trỏ', async () => {
    const { store, log } = history();
    await store.readHistory('tenant', {
      q: 'dầu', assetCode: 'MBA', kind: 'incident', status: 'completed', from: '2026-11-01', to: '2026-11-30',
      cursor: `2026-11-20T00:00:00.000Z|${UUID_A}`,
    });
    const data = dataQuery(log);
    const stats = statsQuery(log);
    expect(data?.sql).toMatch(/WHERE .*ILIKE \$\d+ ESCAPE.*AND .*\(o\.due_at, o\.id\) < \(\$\d+, \$\d+\)/s);
    expect(data?.params).toHaveLength(8); // assetCode, q, kind, status, from, to, cursor(2)
    expect(data?.params[1]).toBe('%dầu%');
    expect(stats?.sql).toContain('ILIKE');
    expect(stats?.sql).not.toContain('o.due_at, o.id');
    expect(stats?.params).toHaveLength(6);
  });

  it('assetCode cũng được thoát ký tự đại diện', async () => {
    const { store, log } = history();
    await store.readHistory('tenant', { assetCode: '%' });
    const query = dataQuery(log);
    expect(query?.params).toEqual(['%\\%%']);
    expect(query?.sql).toContain("ILIKE $1 ESCAPE '\\'");
  });

  it('con trỏ, ngày và limit sai là 400/được chuẩn hoá, không phải 500 của DB', async () => {
    const { store, log } = history();
    await expect(store.readHistory('tenant', { cursor: 'rac|khong-uuid' })).rejects.toMatchObject({ code: 'validation' });
    await expect(store.readHistory('tenant', { cursor: `khong-phai-ngay|${UUID_A}` })).rejects.toMatchObject({ code: 'validation' });
    await expect(store.readHistory('tenant', { from: '2026-11-xx' })).rejects.toMatchObject({ code: 'validation' });
    expect(log).toHaveLength(0);
    await store.readHistory('tenant', { limit: Number.NaN });
    expect(dataQuery(log)?.sql).toContain('LIMIT 51');
  });
});

describe('createIncident: giờ xảy ra và người phụ trách', () => {
  const create = (input: Record<string, unknown>) => {
    const ctx = setup((sql) => (sql.includes('WHERE o.id = $1') ? { rows: [occurrenceRow()] } : undefined));
    return { ...ctx, run: () => ctx.store.createIncident('tenant', actor, { assetCode: 'MBA-T1', title: 'Rò dầu', ...input } as never) };
  };

  it('không có occurredAt: due_at là lúc ghi nhận (COALESCE với now())', async () => {
    const { run, client } = create({});
    await run();
    const insert = client.query.mock.calls.find(([sql]) => String(sql).includes('INSERT INTO maintenance_schema.occurrences'));
    expect(String(insert?.[0])).toContain('COALESCE($14::timestamptz, now())');
    expect((insert?.[1] as unknown[])[13]).toBeNull();
  });

  it('có occurredAt: dùng làm due_at', async () => {
    const { run, client } = create({ occurredAt: '2026-11-28T20:00:00.000Z' });
    await run();
    const insert = client.query.mock.calls.find(([sql]) => String(sql).includes('INSERT INTO maintenance_schema.occurrences'));
    expect((insert?.[1] as unknown[])[13]).toBe('2026-11-28T20:00:00.000Z');
  });

  it('assigneeId không phải uuid thành NULL (kèm tên) và không phát sự kiện giao việc', async () => {
    const { run, client } = create({ assigneeId: 'khong-phai-uuid', assigneeName: 'Tài' });
    await run();
    const insert = client.query.mock.calls.find(([sql]) => String(sql).includes('INSERT INTO maintenance_schema.occurrences'));
    expect((insert?.[1] as unknown[]).slice(8, 10)).toEqual([null, null]);
    expect(client.query.mock.calls.some(([sql]) => String(sql).includes('outbox_events'))).toBe(false);
  });

  it('assigneeId hợp lệ được ghi và phát sự kiện giao việc', async () => {
    const { run, client } = create({ assigneeId: UUID_A, assigneeName: ' Tài ' });
    await run();
    const insert = client.query.mock.calls.find(([sql]) => String(sql).includes('INSERT INTO maintenance_schema.occurrences'));
    expect((insert?.[1] as unknown[]).slice(8, 10)).toEqual([UUID_A, 'Tài']);
    const outbox = client.query.mock.calls.find(([sql]) => String(sql).includes('outbox_events'));
    expect(String((outbox?.[1] as unknown[])[3])).toBe('maintenance.occurrence.assigned');
  });
});

describe('assignOccurrence: giao người sau khi tạo phiếu', () => {
  const found = (overrides: Record<string, unknown> = {}) =>
    setup((sql) => {
      if (sql.includes('FOR UPDATE OF o')) {
        return { rows: [{ id: UUID_A, code: 'INC-2026-0001', title: 'Rò dầu', status: 'in_progress', assignee_id: null, ...overrides }] };
      }
      if (sql.includes('WHERE o.id = $1')) return { rows: [occurrenceRow({ assignee_id: UUID_B, assignee_name: 'Tài' })] };
      return undefined;
    });
  const outbox = (client: { query: jest.Mock }) => client.query.mock.calls.filter(([sql]) => String(sql).includes('outbox_events'));
  const update = (client: { query: jest.Mock }) =>
    client.query.mock.calls.find(([sql]) => String(sql).includes('SET assignee_id = $2'));

  it('giao người mới: cập nhật id và tên, phát sự kiện assigned cho đúng người đó', async () => {
    const { store, client } = found();
    const saved = await store.assignOccurrence('tenant', actor, UUID_A, { assigneeId: UUID_B, assigneeName: '  Tài  ' });
    expect(update(client)?.[1]).toEqual([UUID_A, UUID_B, 'Tài']);
    const events = outbox(client);
    expect(events).toHaveLength(1);
    const params = events[0][1] as unknown[];
    expect(params[3]).toBe('maintenance.occurrence.assigned');
    const payload = JSON.parse(String(params[5])).payload;
    expect(payload).toMatchObject({ occurrenceId: UUID_A, code: 'INC-2026-0001', title: 'Rò dầu', assigneeUserId: UUID_B, actorUserId: UUID_B });
    expect(saved.id).toBe(UUID_A);
  });

  it('đổi sang người khác vẫn báo cho người mới', async () => {
    const { store, client } = found({ assignee_id: UUID_A });
    await store.assignOccurrence('tenant', actor, UUID_A, { assigneeId: UUID_B, assigneeName: 'Tài' });
    expect(outbox(client)).toHaveLength(1);
  });

  it('giao lại đúng người cũ (kể cả khác hoa thường) thì cập nhật tên nhưng không báo lại', async () => {
    const { store, client } = found({ assignee_id: UUID_B.toUpperCase() });
    await store.assignOccurrence('tenant', actor, UUID_A, { assigneeId: UUID_B, assigneeName: 'Tên mới' });
    expect(update(client)?.[1]).toEqual([UUID_A, UUID_B, 'Tên mới']);
    expect(outbox(client)).toHaveLength(0);
  });

  it('bỏ người (null): xoá cả id và tên, không báo', async () => {
    const { store, client } = found({ assignee_id: UUID_B });
    await store.assignOccurrence('tenant', actor, UUID_A, { assigneeId: null, assigneeName: 'Bỏ qua tên này' });
    expect(update(client)?.[1]).toEqual([UUID_A, null, null]);
    expect(outbox(client)).toHaveLength(0);
  });

  it('phiếu đã hoàn thành: 409 và không ghi gì (transaction rollback)', async () => {
    const { store, client } = found({ status: 'completed' });
    await expect(store.assignOccurrence('tenant', actor, UUID_A, { assigneeId: UUID_B })).rejects.toMatchObject({
      code: 'conflict', message: expect.stringContaining('đã hoàn thành'),
    });
    expect(update(client)).toBeUndefined();
    expect(client.query.mock.calls.some(([sql]) => String(sql) === 'ROLLBACK')).toBe(true);
  });

  it('không có phiếu hoặc id không phải uuid: 404, id lạ không chạm DB', async () => {
    const missing = setup();
    await expect(missing.store.assignOccurrence('tenant', actor, UUID_A, { assigneeId: UUID_B })).rejects.toMatchObject({ code: 'not_found' });
    const bad = setup();
    await expect(bad.store.assignOccurrence('tenant', actor, 'abc', { assigneeId: UUID_B })).rejects.toMatchObject({ code: 'not_found' });
    expect(bad.log).toHaveLength(0);
  });
});

describe('deleteSchedule: xoá lịch chưa sinh phiếu', () => {
  it('xoá một câu lệnh có điều kiện NOT EXISTS phiếu; xoá được thì xong', async () => {
    const { store, log } = setup((sql) => (sql.startsWith('DELETE') ? { rowCount: 1 } : undefined));
    await expect(store.deleteSchedule('tenant', UUID_A)).resolves.toBeUndefined();
    expect(log).toHaveLength(1);
    expect(log[0].sql).toContain('DELETE FROM maintenance_schema.schedules');
    expect(log[0].sql).toContain('NOT EXISTS (SELECT 1 FROM maintenance_schema.occurrences');
    expect(log[0].params).toEqual([UUID_A]);
  });

  it('lịch đã có phiếu: 409 với đúng câu hướng dẫn tạm dừng', async () => {
    const { store } = setup((sql) => (sql.startsWith('DELETE') ? { rowCount: 0 } : { rows: [{ '?column?': 1 }] }));
    await expect(store.deleteSchedule('tenant', UUID_A)).rejects.toMatchObject({
      code: 'conflict', message: 'Lịch đã sinh phiếu, không xoá được; hãy tạm dừng lịch',
    });
    expect(SCHEDULE_HAS_OCCURRENCES_MESSAGE).toBe('Lịch đã sinh phiếu, không xoá được; hãy tạm dừng lịch');
  });

  it('không có lịch: 404', async () => {
    const { store } = setup((sql) => (sql.startsWith('DELETE') ? { rowCount: 0 } : { rows: [] }));
    await expect(store.deleteSchedule('tenant', UUID_A)).rejects.toMatchObject({ code: 'not_found' });
  });

  it('phiếu chen vào giữa lúc xoá bị khoá ngoại chặn (23503) cũng thành 409', async () => {
    const { store, pool } = setup();
    pool.query.mockRejectedValueOnce(Object.assign(new Error('fk'), { code: '23503' }));
    await expect(store.deleteSchedule('tenant', UUID_A)).rejects.toMatchObject({ code: 'conflict' });
  });

  it('lỗi DB khác được ném nguyên; id không phải uuid là 404 không chạm DB', async () => {
    const { store, pool, log } = setup();
    pool.query.mockRejectedValueOnce(new Error('mất kết nối'));
    await expect(store.deleteSchedule('tenant', UUID_A)).rejects.toThrow('mất kết nối');
    log.length = 0;
    await expect(store.deleteSchedule('tenant', 'abc')).rejects.toMatchObject({ code: 'not_found' });
    expect(log).toHaveLength(0);
  });
});

describe('id không phải uuid', () => {
  it('đọc hoặc đóng phiếu với id lạ là 404, không phải 500 do DB từ chối kiểu uuid', async () => {
    const { store, log } = setup();
    await expect(store.findOccurrence('tenant', 'abc')).resolves.toBeUndefined();
    await expect(store.completeOccurrence('tenant', actor, 'abc', 'xong')).rejects.toMatchObject({ code: 'not_found' });
    expect(log).toHaveLength(0);
  });

  it('thông báo đóng phiếu lấy tiêu đề từ lịch cha khi phiếu định kỳ không có tiêu đề riêng', async () => {
    const { store, client } = setup((sql) => {
      if (sql.includes('FOR UPDATE OF o')) return { rows: [{ id: UUID_A, status: 'generated' }] };
      if (sql.includes("SET status = 'completed'")) {
        return { rows: [{ id: UUID_A, code: null, title: 'Bảo trì MBA-T1', assignee_id: null, created_by: null }], rowCount: 1 };
      }
      return sql.includes('WHERE o.id = $1') ? { rows: [occurrenceRow({ kind: 'preventive', status: 'completed' })] } : undefined;
    });
    await store.completeOccurrence('tenant', actor, UUID_A, 'Đã thay dầu');
    const update = client.query.mock.calls.find(([sql]) => String(sql).includes("SET status = 'completed'"));
    expect(String(update?.[0])).toContain('FROM maintenance_schema.schedules s WHERE s.id = maintenance_schema.occurrences.schedule_id');
    expect((update?.[1] as unknown[])[1]).toBe('Đã thay dầu');
  });
});
