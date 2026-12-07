import { TenantUsageService, vietnamMonth } from './tenant-usage';

const TENANT = '0f1e2d3c-4b5a-4987-8654-3210fedcba98';

function setup(handler: (sql: string, values?: unknown[]) => { rows: unknown[] } | Promise<{ rows: unknown[] }>) {
  const query = jest.fn(async (sql: string, values?: unknown[]) => {
    const result = await handler(sql, values);
    return { rows: result.rows, rowCount: result.rows.length };
  });
  let now = new Date('2026-12-07T03:00:00.000Z');
  const service = new TenantUsageService({ pool: async () => ({ query }) }, () => now);
  return { service, query, advance: (ms: number) => (now = new Date(now.getTime() + ms)) };
}

const count = (n: number) => ({ rows: [{ n }] });

describe('vietnamMonth', () => {
  it('tính tháng theo giờ Việt Nam (UTC+7), không phải UTC', () => {
    const edge = vietnamMonth(new Date('2026-11-30T17:00:00.000Z'));
    expect(edge.key).toBe('2026-12');
    expect(edge.start.toISOString()).toBe('2026-11-30T17:00:00.000Z');
    expect(edge.end.toISOString()).toBe('2026-12-31T17:00:00.000Z');
    expect(vietnamMonth(new Date('2026-11-30T16:59:59.000Z')).key).toBe('2026-11');
    expect(vietnamMonth(new Date('2026-12-31T17:00:00.000Z')).key).toBe('2027-01');
  });
});

describe('TenantUsageService', () => {
  it('active_users: đếm người dùng đang bật và status active', async () => {
    const { service, query } = setup(() => count(7));
    await expect(service.usage(TENANT, 'active_users')).resolves.toEqual({ used: 7, periodKey: null });
    expect(query.mock.calls[0][0]).toMatch(/core_schema\.users WHERE status = 'active' AND is_active = true/);
  });

  it('projects_total: bỏ dự án đã xoá mềm và đã huỷ', async () => {
    const { service, query } = setup(() => count(4));
    await expect(service.usage(TENANT, 'projects_total')).resolves.toEqual({ used: 4, periodKey: null });
    expect(query.mock.calls[0][0]).toMatch(/deleted_at IS NULL AND status <> 'cancelled'/);
  });

  it('projects_total: chưa có cột deleted_at (42703) thì đếm mọi dự án chưa huỷ', async () => {
    const { service, query } = setup((sql) => {
      if (sql.includes('deleted_at')) throw Object.assign(new Error('no column'), { code: '42703' });
      return count(9);
    });
    await expect(service.usage(TENANT, 'projects_total')).resolves.toEqual({ used: 9, periodKey: null });
    expect(query).toHaveBeenCalledTimes(2);
  });

  it('projects_month: theo tháng giờ Việt Nam, kể cả dự án đã xoá (không lọc deleted_at, status)', async () => {
    const { service, query } = setup(() => count(3));
    await expect(service.usage(TENANT, 'projects_month')).resolves.toEqual({ used: 3, periodKey: '2026-12' });
    const [sql, values] = query.mock.calls[0];
    expect(sql).not.toMatch(/deleted_at|cancelled/);
    expect(values).toEqual([new Date('2026-11-30T17:00:00.000Z'), new Date('2026-12-31T17:00:00.000Z')]);
  });

  it('tháng chọn riêng: tài nguyên theo tháng đếm theo tháng đó', async () => {
    const { service, query } = setup(() => count(1));
    const result = await service.usage(TENANT, 'projects_month', new Date('2026-10-15T00:00:00.000Z'));
    expect(result.periodKey).toBe('2026-10');
    expect(query.mock.calls[0][1]).toEqual([new Date('2026-09-30T17:00:00.000Z'), new Date('2026-10-31T17:00:00.000Z')]);
  });

  it('bảng chưa tồn tại (42P01) coi là 0', async () => {
    const { service } = setup(() => {
      throw Object.assign(new Error('missing'), { code: '42P01' });
    });
    await expect(service.usage(TENANT, 'active_users')).resolves.toEqual({ used: 0, periodKey: null });
    await expect(service.usage(TENANT, 'projects_month')).resolves.toEqual({ used: 0, periodKey: '2026-12' });
    await expect(service.usage(TENANT, 'procedure_definitions')).resolves.toEqual({ used: 0, periodKey: null });
  });

  it('procedure_definitions: dùng bản chiếu khi có dữ liệu, trừ quy trình đã xoá và lịch sử 1Office', async () => {
    const { service, query } = setup((sql) => {
      if (sql.includes('FROM procedure_schema.definitions')) return { rows: [{ total: 5, live: 3 }] };
      if (sql.includes('FROM procedure_schema.instances')) return count(10);
      throw new Error(`không mong đợi: ${sql}`);
    });
    await expect(service.usage(TENANT, 'procedure_definitions')).resolves.toEqual({ used: 3, periodKey: null });
    const definitions = query.mock.calls.find(([sql]) => String(sql).includes('procedure_schema.definitions'));
    expect(definitions?.[0]).toContain("v.snapshot->>'deletedAt'");
    expect(definitions?.[1]).toEqual(['oneoffice_history']);
  });

  it('procedure_definitions: bản chiếu trống thì đếm từ trạng thái JSON legacy (bỏ quy trình đã xoá)', async () => {
    const { service, query } = setup((sql) => {
      if (sql.includes('FROM procedure_schema.definitions')) return { rows: [{ total: 0, live: 0 }] };
      if (sql.includes('FROM procedure_schema.instances')) return count(0);
      if (sql.includes('runtime_state')) return count(6);
      throw new Error(`không mong đợi: ${sql}`);
    });
    await expect(service.usage(TENANT, 'procedure_definitions')).resolves.toEqual({ used: 6, periodKey: null });
    expect(query.mock.calls.some(([sql]) => String(sql).includes("d->>'deletedAt'"))).toBe(true);
  });

  it('procedure_definitions: bản chiếu trống nhưng còn hồ sơ thì vẫn tin bản chiếu', async () => {
    const { service } = setup((sql) => {
      if (sql.includes('FROM procedure_schema.definitions')) return { rows: [{ total: 0, live: 0 }] };
      if (sql.includes('FROM procedure_schema.instances')) return count(2);
      throw new Error('không được rơi về legacy');
    });
    await expect(service.usage(TENANT, 'procedure_definitions')).resolves.toEqual({ used: 0, periodKey: null });
  });

  it('procedure_instances_month: bỏ lịch sử 1Office và hồ sơ bị thay thế khi đổi quy trình', async () => {
    const { service, query } = setup((sql) => {
      if (sql.includes('FROM procedure_schema.definitions')) return { rows: [{ total: 1, live: 1 }] };
      return count(4);
    });
    await expect(service.usage(TENANT, 'procedure_instances_month')).resolves.toEqual({ used: 4, periodKey: '2026-12' });
    const instances = query.mock.calls.find(([sql]) => String(sql).includes('started_at >='));
    expect(instances?.[0]).toContain('replacedByInstanceId');
    expect(instances?.[1]).toEqual(['oneoffice_history', new Date('2026-11-30T17:00:00.000Z'), new Date('2026-12-31T17:00:00.000Z')]);
  });

  it.each(['storage_gb', 'call_participants_max', 'customers_total', 'ai_requests_month', 'procedure_from_standard'])(
    '%s: Platform không đếm, trả 0 và không đụng DB',
    async (key) => {
      const { service, query } = setup(() => count(99));
      await expect(service.usage(TENANT, key)).resolves.toMatchObject({ used: 0 });
      expect(query).not.toHaveBeenCalled();
    },
  );

  it('cache 5 giây theo tenant + tài nguyên, hết hạn thì đếm lại', async () => {
    let n = 1;
    const { service, query, advance } = setup(() => count(n++));
    await service.usage(TENANT, 'active_users');
    await expect(service.usage(TENANT, 'active_users')).resolves.toMatchObject({ used: 1 });
    expect(query).toHaveBeenCalledTimes(1);
    await service.usage(TENANT, 'projects_total');
    expect(query).toHaveBeenCalledTimes(2);
    advance(4_999);
    await expect(service.usage(TENANT, 'active_users')).resolves.toMatchObject({ used: 1 });
    advance(2);
    await expect(service.usage(TENANT, 'active_users')).resolves.toMatchObject({ used: 3 });
  });

  it('lỗi không bị giữ trong cache; invalidate xoá cache của tenant', async () => {
    let fail = true;
    const { service, query } = setup(() => {
      if (fail) throw Object.assign(new Error('down'), { code: '57P01' });
      return count(5);
    });
    await expect(service.usage(TENANT, 'active_users')).rejects.toThrow('down');
    fail = false;
    await expect(service.usage(TENANT, 'active_users')).resolves.toMatchObject({ used: 5 });
    service.invalidate(TENANT);
    await service.usage(TENANT, 'active_users');
    expect(query).toHaveBeenCalledTimes(3);
  });
});
