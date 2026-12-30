import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createPostgresPool } from '@enterprise-platform/adapter-database';
import type { AuditEventInput } from '@enterprise-platform/contracts-identity';
import { AuditService } from './audit.service.js';

/** Dịch vụ nhật ký hoạt động trên PostgreSQL thật (core 0093 + platform 0044). Bật bằng AUDIT_TEST_ADMIN_URL (database tạm). */
const ADMIN_URL = process.env['AUDIT_TEST_ADMIN_URL'];
const integration = ADMIN_URL ? describe : describe.skip;

const TENANT = '11111111-2222-4333-8444-555555555555';
const OTHER_TENANT = '99999999-2222-4333-8444-555555555555';
const A = '6f1c2a7e-1111-4222-8333-944455556666';
const B = '7a2b3c4d-1111-4222-8333-944455556666';

const ev = (over: Partial<AuditEventInput>): AuditEventInput => ({
  tenantId: TENANT,
  occurredAt: new Date().toISOString(),
  actorId: A,
  actorKind: 'tenant-user',
  actorName: 'Nguyễn Văn A',
  actorEmail: 'a@savina.vn',
  category: 'update',
  action: 'POST /api/hrm/v1/leave-requests/:id/approve',
  module: 'hrm',
  service: 'hrm-api',
  method: 'POST',
  route: '/api/hrm/v1/leave-requests/:id/approve',
  path: '/api/hrm/v1/leave-requests/L-1/approve',
  targetType: 'leave-requests',
  targetId: 'L-1',
  outcome: 'success',
  status: 200,
  ip: '113.189.61.148',
  ...over,
});

integration('AuditService trên PostgreSQL thật', () => {
  let admin: ReturnType<typeof createPostgresPool>;
  let pool: ReturnType<typeof createPostgresPool>;
  let service: AuditService;
  const dbName = `audit_svc_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;

  beforeAll(async () => {
    admin = createPostgresPool(ADMIN_URL as string, { max: 1 });
    await admin.query(`CREATE DATABASE ${dbName}`);
    const url = new URL(ADMIN_URL as string);
    url.pathname = `/${dbName}`;
    pool = createPostgresPool(url.toString(), { max: 4 });
    // Phần tối thiểu của DB nền tảng mà 0044 dựa vào (0001, 0006) + core_schema cho 0093 (cùng một DB để test gọn).
    await pool.query(`
      CREATE SCHEMA core_schema; CREATE SCHEMA tenancy_schema; CREATE SCHEMA integration_schema; CREATE SCHEMA audit_schema;
      CREATE TABLE tenancy_schema.tenants (id uuid PRIMARY KEY);
      INSERT INTO tenancy_schema.tenants VALUES ('${TENANT}'), ('${OTHER_TENANT}');
      CREATE TABLE integration_schema.tenant_deletion_jobs (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid, status varchar(20));
      CREATE TABLE audit_schema.audit_logs (id uuid PRIMARY KEY, actor_id uuid, tenant_id uuid, action varchar(160) NOT NULL,
        metadata jsonb NOT NULL DEFAULT '{}'::jsonb, created_at timestamptz NOT NULL DEFAULT now());
    `);
    for (const file of ['tenant/core/0093-nhat-ky-hoat-dong.sql', 'platform/0044-nhat-ky-hoat-dong.sql']) {
      const sql = readFileSync(resolve(process.cwd(), '../../../migrations', file), 'utf8');
      await pool.query(`BEGIN; ${sql}; COMMIT;`);
      await pool.query(`BEGIN; ${sql}; COMMIT;`);
    }
    service = new AuditService(pool, async (tenantId) => {
      if (tenantId !== TENANT) throw new Error('không có tenant');
      return pool;
    });
  }, 60_000);

  afterAll(async () => {
    await pool?.end();
    await admin?.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
    await admin?.end();
  });

  it('nhận lô: chia theo tenant, Super admin/không tenant vào nhật ký nền tảng, sự kiện hỏng bị bỏ, tenant lỗi không chặn tenant khác', async () => {
    const result = await service.ingest({
      events: [
        ev({}),
        ev({ actorId: B, actorName: 'Trần Thị B', category: 'delete', action: 'DELETE /api/workspace/v1/tasks/:id', module: 'workspace', route: '/api/workspace/v1/tasks/:id', path: '/api/workspace/v1/tasks/T-9', targetType: 'tasks', targetId: 'T-9' }),
        ev({ category: 'export', action: 'GET /api/hrm/v1/payroll/export', route: '/api/hrm/v1/payroll/export', path: '/api/hrm/v1/payroll/export?month=2026-12' }),
        ev({ outcome: 'denied', status: 403 }),
        ev({ tenantId: null, actorKind: 'platform-admin', actorName: 'Super admin', category: 'admin', action: 'PUT /api/platform/v1/tenants/:tenantId/limits/:resourceKey', route: '/api/platform/v1/tenants/:tenantId/limits/:resourceKey' }),
        ev({ tenantId: OTHER_TENANT }),
        { foo: 'bar' },
      ],
    });
    expect(result).toEqual({ accepted: 5, rejected: 2 });
    const platform = await pool.query<{ actor_name: string; label: string; category: string }>(`SELECT actor_name, label, category FROM audit_schema.audit_logs`);
    expect(platform.rows).toEqual([{ actor_name: 'Super admin', label: 'Thay đổi hạn mức', category: 'admin' }]);
  });

  it('nhãn tiếng Việt tự dựng; lọc theo người, phân hệ, loại, kết quả, từ khoá', async () => {
    const all = await service.list(TENANT, {});
    expect(all.items.map((i) => i.label)).toEqual(expect.arrayContaining(['Duyệt đơn nghỉ phép', 'Xoá công việc', 'Xuất bảng lương']));
    expect((await service.list(TENANT, { actorId: B })).items).toHaveLength(1);
    expect((await service.list(TENANT, { module: 'workspace' })).items[0]?.moduleLabel).toBe('Dự án & Công việc');
    expect((await service.list(TENANT, { category: 'export' })).items).toHaveLength(1);
    expect((await service.list(TENANT, { outcome: 'denied' })).items[0]?.outcomeLabel).toBe('Bị từ chối');
    expect((await service.list(TENANT, { q: 'T-9' })).items).toHaveLength(1);
    expect((await service.list(TENANT, { q: '%' })).items).toHaveLength(0);
  });

  it('"Lịch sử của tôi" chỉ có dòng của chính người đó dù truyền actorId người khác', async () => {
    const mine = await service.list(TENANT, { actorId: B }, A);
    expect(mine.items.every((item) => item.actorId === A)).toBe(true);
    expect(mine.items.length).toBe(3);
  });

  it('phân trang bằng con trỏ, không trùng không sót', async () => {
    await service.recordTenant(TENANT, Array.from({ length: 7 }, (_, i) => ev({ targetId: `P-${i}` })));
    const seen: number[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 10; page += 1) {
      const result = await service.list(TENANT, { limit: 3, ...(cursor ? { cursor } : {}) });
      seen.push(...result.items.map((item) => item.seq));
      if (!result.nextCursor) break;
      cursor = result.nextCursor;
    }
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen.length).toBe(11);
  });

  it('xuất CSV: có BOM, tiêu đề tiếng Việt, chặn công thức Excel', async () => {
    await service.recordTenant(TENANT, [ev({ actorName: '=HYPERLINK("http://x")', targetId: '+cmd' })]);
    let csv = '';
    for await (const chunk of service.exportCsv(TENANT, {})) csv += chunk;
    expect(csv.startsWith('﻿Thời gian,Người thực hiện')).toBe(true);
    expect(csv).toContain(`"'=HYPERLINK(""http://x"")"`);
    expect(csv).toContain(`'+cmd`);
  });

  it('kiểm toàn vẹn qua dịch vụ', async () => {
    expect(await service.verify(TENANT)).toMatchObject({ ok: true, problem: null });
  });

  it('truy vấn sai bị từ chối rõ ràng', async () => {
    await expect(service.list(TENANT, { actorId: 'x' })).rejects.toThrow('Người dùng không hợp lệ.');
    await expect(service.list(TENANT, { from: '2026-12-31', to: '2026-01-01' })).rejects.toThrow('"Từ ngày" phải trước "Đến ngày".');
    await expect(service.list(TENANT, { category: 'abc' })).rejects.toThrow('Loại thao tác không hợp lệ.');
    await expect(service.list(TENANT, { cursor: 'rác' })).rejects.toThrow('Con trỏ trang không hợp lệ.');
  });

  it('cấu hình: mặc định 24 tháng; không cho dưới 24; ghi đè theo doanh nghiệp; số tháng giữ trong DB không vượt thời hạn lưu', async () => {
    expect(await service.defaults()).toMatchObject({ retentionMonths: 24, hotMonths: 24 });
    await expect(service.setDefaults({ retentionMonths: 12 }, A)).rejects.toThrow('từ 24 đến 120');
    await expect(service.setTenantSettings(TENANT, { hotMonths: 36 }, A)).rejects.toThrow('không được lớn hơn thời hạn lưu');
    const view = await service.setTenantSettings(TENANT, { retentionMonths: 36, hotMonths: 6 }, A);
    expect(view.effective).toMatchObject({ retentionMonths: 36, hotMonths: 6, failedLoginThreshold: 5 });
    const reset = await service.setTenantSettings(TENANT, { retentionMonths: null, hotMonths: null }, A);
    expect(reset.effective).toMatchObject({ retentionMonths: 24, hotMonths: 24 });
  });

  it('nhật ký nền tảng chỉ cho thêm; chỉ xoá được khi đang xoá hẳn tenant đó', async () => {
    await expect(pool.query(`UPDATE audit_schema.audit_logs SET action = 'x'`)).rejects.toThrow(/chỉ được thêm/);
    await expect(pool.query(`DELETE FROM audit_schema.audit_logs`)).rejects.toThrow(/chỉ được thêm/);
    await pool.query(`INSERT INTO audit_schema.audit_logs (id, tenant_id, action) VALUES (gen_random_uuid(), '${OTHER_TENANT}', 'x')`);
    await expect(pool.query(`DELETE FROM audit_schema.audit_logs WHERE tenant_id = '${OTHER_TENANT}'`)).rejects.toThrow(/chỉ được thêm/);
    await pool.query(`INSERT INTO integration_schema.tenant_deletion_jobs (tenant_id, status) VALUES ('${OTHER_TENANT}', 'processing')`);
    const removed = await pool.query(`DELETE FROM audit_schema.audit_logs WHERE tenant_id = '${OTHER_TENANT}'`);
    expect(removed.rowCount).toBe(1);
  });

  it('danh sách nhật ký nền tảng cho Super admin', async () => {
    const page = await service.platformList({});
    expect(page.items.some((item) => item.actorName === 'Super admin')).toBe(true);
  });
});
