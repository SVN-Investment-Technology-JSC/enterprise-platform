import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { Pool } from 'pg';
import { verifyAuditChainIncremental, writeAuditEvents, type AuditRowInput } from '@enterprise-platform/adapter-database';
import { archiveAndPurgeAudit, detectAuditAnomalies, AUDIT_JOB_DEFAULTS, verifyAuditDaily, type AuditArchiveStorage } from './audit-jobs';

/** Việc nền của nhật ký hoạt động trên PostgreSQL thật. Bật bằng AUDIT_TEST_ADMIN_URL (tạo database tạm rồi xoá). */
const ADMIN_URL = process.env['AUDIT_TEST_ADMIN_URL'];
const integration = ADMIN_URL ? describe : describe.skip;

const TENANT = '11111111-2222-4333-8444-555555555555';
const USER = '6f1c2a7e-1111-4222-8333-944455556666';
const ADMIN = '7a2b3c4d-1111-4222-8333-944455556666';

class MemoryStorage implements AuditArchiveStorage {
  readonly objects = new Map<string, Buffer>();
  async uploadStream(key: string, body: AsyncIterable<Uint8Array | string>): Promise<{ sizeBytes: number }> {
    const parts: Buffer[] = [];
    for await (const chunk of body) parts.push(Buffer.from(chunk));
    const all = Buffer.concat(parts);
    this.objects.set(key, all);
    return { sizeBytes: all.length };
  }
  async deleteObjects(keys: readonly string[]): Promise<{ failed: readonly string[] }> {
    for (const key of keys) this.objects.delete(key);
    return { failed: [] };
  }
}

const login = (over: Partial<AuditRowInput>): AuditRowInput => ({
  actorId: USER,
  actorName: 'Nguyễn Văn A',
  actorEmail: 'a@savina.vn',
  category: 'auth',
  action: 'auth.login.success',
  label: 'Đăng nhập',
  module: 'auth',
  outcome: 'success',
  ip: '113.189.61.148',
  device: 'Web · Chrome · Windows',
  ...over,
});

integration('việc nền nhật ký hoạt động (worker)', () => {
  let admin: Pool;
  let pool: Pool;
  const dbName = `audit_jobs_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;

  beforeAll(async () => {
    admin = new Pool({ connectionString: ADMIN_URL, max: 1 });
    await admin.query(`CREATE DATABASE ${dbName}`);
    const url = new URL(ADMIN_URL as string);
    url.pathname = `/${dbName}`;
    pool = new Pool({ connectionString: url.toString(), max: 4 });
    await pool.query(`
      CREATE SCHEMA core_schema; CREATE SCHEMA integration_schema;
      CREATE TABLE core_schema.users (id uuid PRIMARY KEY, status text NOT NULL DEFAULT 'active', is_active boolean NOT NULL DEFAULT true);
      CREATE TABLE core_schema.roles (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), key text NOT NULL);
      CREATE TABLE core_schema.user_roles (user_id uuid NOT NULL, role_id uuid NOT NULL);
      CREATE TABLE integration_schema.outbox_events (id uuid PRIMARY KEY, aggregate_type text, aggregate_id text, event_type text, event_version int,
        payload jsonb, occurred_at timestamptz);
      INSERT INTO core_schema.users (id) VALUES ('${USER}'), ('${ADMIN}');
      INSERT INTO core_schema.roles (key) VALUES ('tenant-admin');
      INSERT INTO core_schema.user_roles SELECT '${ADMIN}', id FROM core_schema.roles WHERE key = 'tenant-admin';
    `);
    const sql = readFileSync(resolve(process.cwd(), '../../migrations/tenant/core/0093-nhat-ky-hoat-dong.sql'), 'utf8');
    await pool.query(`BEGIN; ${sql}; COMMIT;`);
  }, 60_000);

  afterAll(async () => {
    await pool?.end();
    await admin?.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
    await admin?.end();
  });

  const outbox = async () =>
    (await pool.query<{ payload: { payload: { kind: string; userIds: string[]; title: string } } }>(`SELECT payload FROM integration_schema.outbox_events ORDER BY occurred_at`)).rows.map(
      (r) => r.payload.payload,
    );

  it('đăng nhập sai đủ ngưỡng → một cảnh báo cho chính người đó và quản trị; chạy lại không báo trùng', async () => {
    await writeAuditEvents(pool, Array.from({ length: 5 }, () => login({ action: 'auth.login.failed', outcome: 'failed', reason: 'wrong_password' })));
    expect(await detectAuditAnomalies(pool, TENANT, AUDIT_JOB_DEFAULTS)).toBe(1);
    const sent = await outbox();
    expect(sent[0]).toMatchObject({ kind: 'failed_logins' });
    expect(new Set(sent[0]?.userIds)).toEqual(new Set([USER, ADMIN]));
    expect(await detectAuditAnomalies(pool, TENANT, AUDIT_JOB_DEFAULTS)).toBe(0);
  });

  it('đăng nhập từ thiết bị và IP mới → báo riêng người đó; lần đầu của tài khoản mới không báo; cùng IP không báo', async () => {
    const old = new Date(Date.now() - 3 * 24 * 3600_000).toISOString();
    await writeAuditEvents(pool, [login({ occurredAt: old })]);
    await writeAuditEvents(pool, [login({ ip: '113.189.61.148', device: 'App Android' })]);
    expect(await detectAuditAnomalies(pool, TENANT, AUDIT_JOB_DEFAULTS)).toBe(0);
    await writeAuditEvents(pool, [login({ ip: '42.118.236.130', device: 'Web · Firefox · Linux' })]);
    expect(await detectAuditAnomalies(pool, TENANT, AUDIT_JOB_DEFAULTS)).toBe(1);
    const sent = await outbox();
    expect(sent[sent.length - 1]).toMatchObject({ kind: 'new_device', userIds: [USER] });
    expect(await detectAuditAnomalies(pool, TENANT, AUDIT_JOB_DEFAULTS)).toBe(0);
    // Tắt cảnh báo thiết bị mới thì không báo.
    await writeAuditEvents(pool, [login({ ip: '1.2.3.4', device: 'App iOS' })]);
    expect(await detectAuditAnomalies(pool, TENANT, { ...AUDIT_JOB_DEFAULTS, newDeviceAlert: false })).toBe(0);
  });

  it('xuất dữ liệu nhiều trong 1 giờ → báo quản trị', async () => {
    await writeAuditEvents(pool, Array.from({ length: 3 }, () => login({ category: 'export', action: 'GET /api/hrm/v1/payroll/export', label: 'Xuất bảng lương' })));
    expect(await detectAuditAnomalies(pool, TENANT, { ...AUDIT_JOB_DEFAULTS, exportThresholdPerHour: 3, newDeviceAlert: false })).toBe(1);
    const sent = await outbox();
    expect(sent[sent.length - 1]).toMatchObject({ kind: 'mass_export', userIds: [ADMIN] });
  });

  it('kiểm chuỗi hằng ngày: chuỗi đúng thì không báo', async () => {
    const before = (await outbox()).length;
    expect(await verifyAuditDaily(pool, TENANT)).toMatchObject({ ok: true });
    expect((await outbox()).length).toBe(before);
  });

  it('tháng cũ hơn số tháng giữ trong DB → nén lên kho, gỡ khỏi DB, chuỗi vẫn kiểm được qua bản lưu trữ', async () => {
    const storage = new MemoryStorage();
    const total = Number((await pool.query<{ n: string }>(`SELECT count(*) AS n FROM core_schema.audit_events`)).rows[0]?.n);
    const future = new Date();
    future.setUTCMonth(future.getUTCMonth() + 4);
    const result = await archiveAndPurgeAudit(pool, TENANT, { ...AUDIT_JOB_DEFAULTS, hotMonths: 3, retentionMonths: 24 }, storage, future);
    const thisMonth = new Date().toISOString().slice(0, 7);
    expect(result.archived).toContain(thisMonth);
    const key = `tenants/${TENANT}/audit/${thisMonth}.jsonl.gz`;
    const lines = gunzipSync(storage.objects.get(key) as Buffer).toString('utf8').trim().split('\n');
    expect(lines).toHaveLength(total);
    expect(JSON.parse(lines[0] as string)).toMatchObject({ seq: 1 });
    const archive = await pool.query<{ row_count: string; last_seq: string }>(`SELECT row_count, last_seq FROM core_schema.audit_archives WHERE month = date_trunc('month', now())::date`);
    expect(Number(archive.rows[0]?.row_count)).toBe(total);
    // Ghi tiếp sau khi lưu trữ: chuỗi nối tiếp từ hash cuối của bản lưu trữ.
    await writeAuditEvents(pool, [login({ ip: '9.9.9.9', occurredAt: future.toISOString() })]).catch(() => writeAuditEvents(pool, [login({ ip: '9.9.9.9' })]));
    const after = await verifyAuditChainIncremental(pool);
    expect(after.ok).toBe(true);
  });

  it('quá thời hạn lưu → gỡ thẳng khỏi DB và xoá bản lưu trữ khỏi kho', async () => {
    const storage = new MemoryStorage();
    const thisMonth = new Date().toISOString().slice(0, 7);
    storage.objects.set(`tenants/${TENANT}/audit/${thisMonth}.jsonl.gz`, Buffer.from('x'));
    const far = new Date();
    far.setUTCMonth(far.getUTCMonth() + 30);
    const result = await archiveAndPurgeAudit(pool, TENANT, { ...AUDIT_JOB_DEFAULTS, hotMonths: 24, retentionMonths: 24 }, storage, far);
    expect(result.archivesDeleted).toContain(thisMonth);
    expect(storage.objects.size).toBe(0);
    const purged = await pool.query<{ purged_at: Date | null }>(`SELECT purged_at FROM core_schema.audit_archives WHERE month = date_trunc('month', now())::date`);
    expect(purged.rows[0]?.purged_at).not.toBeNull();
  });
});
