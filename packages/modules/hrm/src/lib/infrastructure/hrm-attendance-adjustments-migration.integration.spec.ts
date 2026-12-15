import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createPostgresPool } from '@enterprise-platform/adapter-database';
import { countApprovedInMonth } from './hrm-request-quota';

const integration = process.env.HRM_TEST_ADMIN_URL ? describe : describe.skip;
const MIGRATION = 'tenant/hrm/0112-hrm-attendance-adjustments.sql';
const DAY = '2026-12-08';
const HR_LABEL = 'Điều chỉnh của HR';

async function registeredMigrations(): Promise<string[]> {
  const source = await readFile(resolve(process.cwd(), '../../../packages/platform/entitlement/src/lib/tenant-migrations.ts'), 'utf8');
  const between = (from: string, to: string) => {
    const start = source.indexOf(from);
    const end = source.indexOf(to, start + 1);
    return [...source.slice(start, end === -1 ? undefined : end).matchAll(/path:\s*'([^']+)'/g)].map((m) => m[1]);
  };
  return [
    ...between('export const TENANT_CORE_MIGRATIONS', 'export const TENANT_MODULE_MIGRATIONS'),
    'tenant/0001-integration.sql',
    ...between('  hrm: [', '  inventory: ['),
  ];
}

/**
 * Migration 0112: chuyển điều chỉnh chấm công cũ của HR (ghi nhầm thành đơn giải trình công) sang attendance_adjustments.
 * Dữ liệu trộn: đơn HR cũ và đơn nhân viên tự tạo cùng người, cùng ngày (kể cả đơn nhân viên trùng chữ 'Điều chỉnh của HR').
 */
integration('Migration 0112 điều chỉnh chấm công của HR (PostgreSQL)', () => {
  const databaseName = 'hrm_test_' + randomUUID().replace(/-/g, '');
  const hr = randomUUID();
  const manager = randomUUID();
  let admin: ReturnType<typeof createPostgresPool>;
  let pool: ReturnType<typeof createPostgresPool>;
  let migrationSql: string;
  const tenantId = randomUUID();
  const employeeId = randomUUID();
  const employeeUser = randomUUID();
  const q = async (sql: string, params: unknown[] = []) => (await pool.query(sql, params)).rows;
  const at = (time: string) => new Date(`${DAY}T${time}:00+07:00`).toISOString();
  const runMigration = () => pool.query(`BEGIN;\n${migrationSql}\nCOMMIT;`);

  const user = (id: string, name: string) =>
    pool.query(`INSERT INTO core_schema.users (id,username,full_name,email,password_hash) VALUES ($1,$2,$3,$4,'x')`, [
      id,
      `u-${id.slice(0, 8)}`,
      name,
      `${id}@t.local`,
    ]);
  const correction = async (fields: {
    reasonName: string | null;
    reasonId?: string | null;
    status?: string;
    submittedBy: string;
    approvedBy: string | null;
    reason?: string;
    sessions?: unknown[];
    procedureInstanceId?: string | null;
  }) =>
    (
      await q(
        `INSERT INTO hrm_schema.attendance_corrections
           (tenant_id,employee_id,request_date,reason,status,submitted_by,approved_by,approved_at,applied_at,reason_id,reason_name,corrected_sessions,procedure_instance_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,CASE WHEN $7::uuid IS NULL THEN NULL ELSE now() END,now(),$8,$9,$10,$11) RETURNING id`,
        [
          tenantId,
          employeeId,
          DAY,
          fields.reason ?? 'lý do',
          fields.status ?? 'APPROVED',
          fields.submittedBy,
          fields.approvedBy,
          fields.reasonId ?? null,
          fields.reasonName,
          JSON.stringify(fields.sessions ?? []),
          fields.procedureInstanceId ?? null,
        ],
      )
    )[0].id as string;
  const event = async (kind: 'IN' | 'OUT', time: string, extra: { evidence?: unknown; voidedBy?: string; source?: string } = {}) =>
    (
      await q(
        `INSERT INTO hrm_schema.attendance_events (tenant_id,employee_id,work_date,event_kind,occurred_at,source,external_event_id,evidence,voided_by_correction_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
        [tenantId, employeeId, DAY, kind, at(time), extra.source ?? 'WEB', randomUUID(), JSON.stringify(extra.evidence ?? {}), extra.voidedBy ?? null],
      )
    )[0].id as string;
  const audit = (entityId: string) =>
    pool.query(`INSERT INTO hrm_schema.audit_log (tenant_id,actor_id,action,entity_id,detail) VALUES ($1,$2,'ATTENDANCE_HR_ADJUSTED',$3,'{}')`, [
      tenantId,
      hr,
      entityId,
    ]);

  beforeAll(async () => {
    const url = new URL(process.env.HRM_TEST_ADMIN_URL!);
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Only local disposable PostgreSQL is allowed');
    admin = createPostgresPool(url.toString());
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    url.pathname = '/' + databaseName;
    pool = createPostgresPool(url.toString());
    const paths = await registeredMigrations();
    expect(paths).toContain(MIGRATION);
    // Dựng cơ sở dữ liệu như trước khi có 0112 (dữ liệu cũ được ghi vào đây), rồi mới chạy 0112.
    for (const path of paths.filter((p) => p !== MIGRATION))
      await pool.query(`BEGIN;\n${await readFile(resolve(process.cwd(), '../../../migrations', path), 'utf8')}\nCOMMIT;`);
    migrationSql = await readFile(resolve(process.cwd(), '../../../migrations', MIGRATION), 'utf8');
    await user(hr, 'HR Thử');
    await user(manager, 'Quản lý Thử');
    await user(employeeUser, 'NV Thử');
    await pool.query(`INSERT INTO core_schema.employees (id,tenant_id,user_id,full_name,work_email) VALUES ($1,$2,$3,'NV Thử',$4)`, [
      employeeId,
      tenantId,
      employeeUser,
      `${employeeUser}@t.local`,
    ]);
    await pool.query(`INSERT INTO hrm_schema.employee_profiles (employee_id,tenant_id,employee_code,join_date) VALUES ($1,$2,'NV01','2020-01-01')`, [
      employeeId,
      tenantId,
    ]);
  }, 180_000);
  afterAll(async () => {
    await pool?.end();
    if (admin) {
      if (!/^hrm_test_[a-f0-9]{32}$/.test(databaseName)) throw new Error('Invalid test database');
      await admin.query(`DROP DATABASE IF EXISTS "${databaseName}"`);
      await admin.end();
    }
  }, 60_000);

  it('chỉ chuyển điều chỉnh do HR sinh ra; đơn nhân viên giữ nguyên; lượt chấm vẫn trỏ đúng; chạy 2 lần không lỗi', async () => {
    // 1) Điều chỉnh HR: huỷ một lượt chấm thừa (có audit).
    const hrVoid = await correction({ reasonName: HR_LABEL, submittedBy: hr, approvedBy: hr, reason: 'Chấm hai lần' });
    const duplicate = await event('IN', '07:56', { voidedBy: hrVoid });
    await audit(hrVoid);
    // 2) Điều chỉnh HR: thêm giờ ra (lượt MANUAL_CORRECTION adjustedByHr), có một bình luận lỡ gắn vào "đơn".
    const hrAdd = await correction({
      reasonName: HR_LABEL,
      submittedBy: hr,
      approvedBy: hr,
      reason: 'Quên chấm ra',
      sessions: [{ kind: 'OUT', at: at('17:05') }],
    });
    const added = await event('OUT', '17:05', { source: 'MANUAL_CORRECTION', evidence: { correctionId: hrAdd, adjustedByHr: true } });
    await pool.query(
      `INSERT INTO hrm_schema.request_comments (tenant_id,request_kind,request_id,author_user_id,author_name,body) VALUES ($1,'correction',$2,$3,'HR Thử','ghi chú')`,
      [tenantId, hrAdd, hr],
    );
    // 3) Điều chỉnh HR chỉ có audit (lượt đã bị xử lý khác), vẫn nhận ra.
    const hrAuditOnly = await correction({ reasonName: HR_LABEL, submittedBy: hr, approvedBy: hr });
    await audit(hrAuditOnly);
    // Đơn nhân viên tự tạo cùng người cùng ngày:
    // a) đơn thường đã duyệt, huỷ một lượt chấm.
    const own = await correction({ reasonName: 'Quên chấm công', reasonId: randomUUID(), submittedBy: employeeUser, approvedBy: manager });
    await event('IN', '08:30', { voidedBy: own });
    // b) đơn chọn lý do trong danh mục trùng chữ 'Điều chỉnh của HR' (có reason_id), người duyệt cũng là người gửi.
    const ownSameLabel = await correction({ reasonName: HR_LABEL, reasonId: randomUUID(), submittedBy: employeeUser, approvedBy: employeeUser });
    await event('OUT', '17:30', { voidedBy: ownSameLabel });
    // c) trùng chữ, không có reason_id, tự duyệt nhưng không có dấu vết điều chỉnh của HR.
    const ownNoTrace = await correction({ reasonName: HR_LABEL, submittedBy: employeeUser, approvedBy: employeeUser });
    // d) trùng chữ nhưng đang chờ duyệt.
    const ownPending = await correction({ reasonName: HR_LABEL, status: 'PENDING', submittedBy: employeeUser, approvedBy: null });
    // e) giống HR nhưng đã đi qua luồng quy trình (có liên kết quy trình): không đụng.
    const viaProcedure = await correction({ reasonName: HR_LABEL, submittedBy: hr, approvedBy: hr });
    await audit(viaProcedure);
    await pool.query(
      `INSERT INTO hrm_schema.procedure_links (tenant_id,request_kind,request_id,employee_id,initiated_by,title,source_id,start_idempotency_key)
       VALUES ($1,'correction',$2,$3,$4,'Đơn giải trình công',$2,$5)`,
      [tenantId, viaProcedure, employeeId, hr, randomUUID()],
    );
    const eventsBefore = await q(`SELECT id, voided_by_correction_id, evidence FROM hrm_schema.attendance_events WHERE tenant_id=$1 ORDER BY id`, [tenantId]);
    expect(await countApprovedInMonth(pool, tenantId, employeeId, 'correction', 'ATTENDANCE_CORRECTION', DAY)).toBe(7);

    await runMigration();
    await runMigration();

    const remaining = (await q(`SELECT id FROM hrm_schema.attendance_corrections WHERE tenant_id=$1`, [tenantId])).map((r) => r.id).sort();
    expect(remaining).toEqual([own, ownSameLabel, ownNoTrace, ownPending, viaProcedure].sort());
    const moved = await q(
      `SELECT id, reason, adjusted_by, voided_event_ids::text[] AS voided, added_punches, legacy_correction, legacy_dependents
         FROM hrm_schema.attendance_adjustments WHERE tenant_id=$1`,
      [tenantId],
    );
    expect(moved.map((r) => r.id).sort()).toEqual([hrVoid, hrAdd, hrAuditOnly].sort());
    const byId = new Map(moved.map((r) => [r.id, r]));
    expect(byId.get(hrVoid)).toMatchObject({ reason: 'Chấm hai lần', adjusted_by: hr, voided: [duplicate] });
    expect(byId.get(hrVoid)!.legacy_correction).toMatchObject({ id: hrVoid, status: 'APPROVED', reason_name: HR_LABEL });
    expect(byId.get(hrAdd)).toMatchObject({ voided: [], added_punches: [{ kind: 'OUT', at: at('17:05') }] });
    expect(byId.get(hrAdd)!.legacy_dependents.requestComments).toHaveLength(1);
    // Bình luận gắn vào "đơn" đã chuyển được gỡ (bản sao nằm trong legacy_dependents), không còn mồ côi.
    expect((await q(`SELECT count(*)::int n FROM hrm_schema.request_comments WHERE request_id=$1`, [hrAdd]))[0].n).toBe(0);
    // attendance_events không đổi: lượt huỷ và lượt HR thêm vẫn trỏ đúng id (giờ là id điều chỉnh).
    expect(await q(`SELECT id, voided_by_correction_id, evidence FROM hrm_schema.attendance_events WHERE tenant_id=$1 ORDER BY id`, [tenantId])).toEqual(
      eventsBefore,
    );
    expect((await q(`SELECT voided_by_correction_id FROM hrm_schema.attendance_events WHERE id=$1`, [duplicate]))[0].voided_by_correction_id).toBe(hrVoid);
    expect((await q(`SELECT evidence FROM hrm_schema.attendance_events WHERE id=$1`, [added]))[0].evidence.correctionId).toBe(hrAdd);
    // Audit giữ nguyên.
    expect((await q(`SELECT count(*)::int n FROM hrm_schema.audit_log WHERE tenant_id=$1 AND action='ATTENDANCE_HR_ADJUSTED'`, [tenantId]))[0].n).toBe(3);
    // Hạn mức: chỉ còn đơn nhân viên đã duyệt (own, ownSameLabel, ownNoTrace) và đơn qua quy trình.
    expect(await countApprovedInMonth(pool, tenantId, employeeId, 'correction', 'ATTENDANCE_CORRECTION', DAY)).toBe(4);
  });
});
