import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Pool } from 'pg';
import { auditHash, ensureAuditPartitions, normalizeAuditRow, stableJson, verifyAuditChain, verifyAuditChainIncremental, writeAuditEvents, type AuditRowInput } from './audit-trail.js';

/**
 * Nhật ký hoạt động trên PostgreSQL thật (migration core 0093). Bật bằng AUDIT_TEST_ADMIN_URL=postgres://user:pass@host:port/postgres
 * (tài khoản tạo được database); mỗi lần chạy tạo một database tạm rồi xoá.
 */
const ADMIN_URL = process.env['AUDIT_TEST_ADMIN_URL'];
const integration = ADMIN_URL ? describe : describe.skip;

const event = (over: Partial<AuditRowInput> = {}): AuditRowInput => ({
  actorId: '6f1c2a7e-1111-4222-8333-944455556666',
  actorName: 'Nguyễn Văn A',
  actorEmail: 'a@savina.vn',
  category: 'update',
  action: 'POST /api/hrm/v1/leave-requests/:id/approve',
  label: 'Duyệt đơn nghỉ phép',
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
  userAgent: 'Mozilla/5.0',
  device: 'Web · Chrome · Windows',
  detail: { fields: ['note'], nested: { b: 1, a: 'x' } },
  ...over,
});

integration('nhật ký hoạt động trên PostgreSQL thật (core 0093)', () => {
  let admin: Pool;
  let pool: Pool;
  const dbName = `audit_test_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;

  beforeAll(async () => {
    admin = new Pool({ connectionString: ADMIN_URL, max: 1 });
    await admin.query(`CREATE DATABASE ${dbName}`);
    const url = new URL(ADMIN_URL as string);
    url.pathname = `/${dbName}`;
    pool = new Pool({ connectionString: url.toString(), max: 4 });
    await pool.query('CREATE SCHEMA IF NOT EXISTS core_schema');
    const sql = readFileSync(resolve(process.cwd(), '../../../migrations/tenant/core/0093-nhat-ky-hoat-dong.sql'), 'utf8');
    // Như migrator: mỗi file một giao dịch.
    await pool.query(`BEGIN; ${sql}; COMMIT;`);
    // Chạy lại được (identity chạy lại core khi tạo tenant).
    await pool.query(`BEGIN; ${sql}; COMMIT;`);
  }, 60_000);

  afterAll(async () => {
    await pool?.end();
    await admin?.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
    await admin?.end();
  });

  it('tạo sẵn phân vùng tháng trước, tháng này và 24 tháng tới', async () => {
    const parts = await pool.query<{ n: string }>(
      `SELECT count(*) AS n FROM pg_inherits i JOIN pg_class p ON p.oid = i.inhparent WHERE p.relname = 'audit_events'`,
    );
    expect(Number(parts.rows[0]?.n)).toBeGreaterThanOrEqual(26);
  });

  it('ghi nối chuỗi: seq liên tục, prev_hash = hash dòng trước, hash tính lại khớp', async () => {
    const written = await writeAuditEvents(pool, [event(), event({ action: 'DELETE /api/workspace/v1/tasks/:id', category: 'delete', label: 'Xoá công việc' })]);
    const more = await writeAuditEvents(pool, [event({ category: 'export', label: 'Xuất bảng lương' })]);
    expect(written.map((r) => r.seq)).toEqual([1, 2]);
    expect(more[0]?.seq).toBe(3);
    expect(written[1]?.prevHash).toBe(written[0]?.hash);
    expect(more[0]?.prevHash).toBe(written[1]?.hash);
    const check = await verifyAuditChain(pool);
    expect(check).toMatchObject({ ok: true, checked: 3, fromSeq: 1, toSeq: 3 });
  });

  it('chi tiết jsonb đọc lại (khoá bị sắp xếp lại) vẫn cho đúng hash', async () => {
    const row = await pool.query<{ detail: Record<string, unknown> }>(`SELECT detail FROM core_schema.audit_events WHERE seq = 1`);
    expect(stableJson(row.rows[0]?.detail)).toBe(stableJson({ fields: ['note'], nested: { a: 'x', b: 1 } }));
  });

  it('chỉ cho thêm: UPDATE, DELETE, TRUNCATE (cả bảng cha và một tháng) đều bị chặn', async () => {
    await expect(pool.query(`UPDATE core_schema.audit_events SET label = 'sửa' WHERE seq = 1`)).rejects.toThrow(/chỉ được thêm/);
    await expect(pool.query(`DELETE FROM core_schema.audit_events WHERE seq = 1`)).rejects.toThrow(/chỉ được thêm/);
    await expect(pool.query(`TRUNCATE core_schema.audit_events`)).rejects.toThrow(/chỉ được thêm/);
    const month = new Date().toISOString().slice(0, 7).replace('-', '');
    await expect(pool.query(`TRUNCATE core_schema.audit_events_${month}`)).rejects.toThrow(/chỉ được thêm/);
  });

  it('phát hiện sửa thẳng trong DB (vượt trigger bằng phiên bảo trì) và xoá giữa chuỗi', async () => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SET LOCAL audit.maintenance = 'on'`);
      await client.query(`UPDATE core_schema.audit_events SET label = 'Đã bị sửa' WHERE seq = 2`);
      const tampered = await verifyAuditChain(client as unknown as Pool);
      expect(tampered).toMatchObject({ ok: false, firstBrokenSeq: 2, problem: 'hash_mismatch' });
      await client.query(`DELETE FROM core_schema.audit_events WHERE seq = 2`);
      const gap = await verifyAuditChain(client as unknown as Pool);
      expect(gap).toMatchObject({ ok: false, firstBrokenSeq: 2, problem: 'gap' });
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }
    expect((await verifyAuditChain(pool)).ok).toBe(true);
  });

  it('xoá dòng cuối cùng cũng bị phát hiện (đầu chuỗi trỏ dòng không còn)', async () => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SET LOCAL audit.maintenance = 'on'`);
      await client.query(`DELETE FROM core_schema.audit_events WHERE seq = (SELECT max(seq) FROM core_schema.audit_events)`);
      expect((await verifyAuditChain(client as unknown as Pool)).ok).toBe(false);
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }
  });

  it('hai lô ghi đồng thời không trùng/hở seq', async () => {
    await Promise.all(Array.from({ length: 8 }, (_, i) => writeAuditEvents(pool, [event({ targetId: `C-${i}` }), event({ targetId: `D-${i}` })])));
    const seqs = await pool.query<{ seq: string }>(`SELECT seq FROM core_schema.audit_events ORDER BY seq`);
    const list = seqs.rows.map((r) => Number(r.seq));
    expect(list).toEqual(Array.from({ length: list.length }, (_, i) => i + 1));
    expect((await verifyAuditChain(pool)).ok).toBe(true);
  });

  it('thiếu phân vùng tháng thì tự tạo rồi ghi lại', async () => {
    const client = await pool.connect();
    const month = new Date();
    const name = `audit_events_${month.toISOString().slice(0, 7).replace('-', '')}`;
    try {
      // Giả lập worker chưa tạo: gỡ phân vùng tháng này (trống ở DB khác thì không sao, ở đây có dữ liệu nên đổi tên giữ lại).
      await client.query('BEGIN');
      await client.query(`SET LOCAL audit.maintenance = 'on'`);
      await client.query(`ALTER TABLE core_schema.audit_events DETACH PARTITION core_schema.${name}`);
      await client.query(`ALTER TABLE core_schema.${name} RENAME TO ${name}_giu`);
      await client.query('COMMIT');
    } finally {
      client.release();
    }
    const written = await writeAuditEvents(pool, [event({ targetId: 'sau-khi-thieu' })]);
    expect(written).toHaveLength(1);
    expect(await ensureAuditPartitions(pool, 24)).toBe(0);
  });

  it('kiểm tăng dần: dời mốc, lần sau chỉ kiểm phần mới', async () => {
    // Bảng tháng này đã bị đổi tên ở test trước làm chuỗi hở → dựng DB sạch cho test này bằng một schema riêng thì phức tạp;
    // thay vào đó kiểm tăng dần trên dữ liệu mới ghi sau một mốc đặt tay ở dòng cuối hiện có.
    const last = await pool.query<{ seq: string; hash: string }>(`SELECT seq, hash FROM core_schema.audit_events ORDER BY seq DESC LIMIT 1`);
    await pool.query(`UPDATE core_schema.audit_chain SET verified_seq = $1, verified_hash = $2 WHERE id = 1`, [last.rows[0]?.seq, last.rows[0]?.hash]);
    await writeAuditEvents(pool, [event({ targetId: 'M-1' }), event({ targetId: 'M-2' })]);
    const first = await verifyAuditChainIncremental(pool);
    expect(first).toMatchObject({ ok: true, checked: 2 });
    const again = await verifyAuditChainIncremental(pool);
    expect(again).toMatchObject({ ok: true, checked: 0 });
  });

  it('chuẩn hoá: thời gian lệch xa lấy giờ máy chủ, uuid chữ thường, cắt độ dài theo ký tự, bỏ NUL', () => {
    const now = Date.parse('2026-12-30T03:00:00.000Z');
    const row = normalizeAuditRow(
      event({ occurredAt: '2030-01-01T00:00:00Z', actorId: '6F1C2A7E-1111-4222-8333-944455556666', label: `${'é'.repeat(299)}😀😀`, reason: 'a\u0000b' }),
      now,
    );
    expect(row.occurredAt).toBe('2026-12-30T03:00:00.000Z');
    expect(row.actorId).toBe('6f1c2a7e-1111-4222-8333-944455556666');
    expect(Array.from(row.label)).toHaveLength(300);
    expect(row.reason).toBe('ab');
    expect(auditHash(null, { ...row, seq: 1 })).toMatch(/^[0-9a-f]{64}$/);
  });
});
