import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createPostgresPool } from '@enterprise-platform/adapter-database';
import { adjustCompOff, ensureCompOffLeaveType } from './hrm-comp-off.js';
import { compOffMonthReport } from './hrm-comp-off-month-report.js';
import { createLeave, transitionLeave } from './hrm-leave-operations.js';
import { approveOvertime, createOvertime } from './hrm-overtime.js';
import { saveOvertimeCompSettings } from './hrm-overtime-comp-settings.js';
import { publishPolicyVersion } from './hrm-policy-versions.js';
import { hrmTransaction } from './hrm-transaction.js';

const integration = process.env.HRM_TEST_ADMIN_URL ? describe : describe.skip;

/**
 * Báo cáo làm thêm và quỹ nghỉ bù của tháng, và việc duyệt đơn nghỉ bù tạo từ trước khi bật quản lý quỹ (không có dòng giữ chỗ).
 * Mô phỏng đúng tình huống của Savina: đơn OT và đơn nghỉ bù có từ trước, sau đó mới bật quy tắc và quỹ.
 */
integration('HRM báo cáo tháng làm thêm và quỹ nghỉ bù: PostgreSQL integration', () => {
  const databaseName = 'hrm_test_' + randomUUID().replace(/-/g, '');
  const tenantId = randomUUID();
  const actor = randomUUID();
  let pool: ReturnType<typeof createPostgresPool>;
  let admin: ReturnType<typeof createPostgresPool>;
  let shiftId: string;
  let e1: string;
  let e2: string;
  let compTypeId: string;
  let leaveE1: string;
  let leaveE2Approved: string;
  let leaveE2Pending: string;

  const tx = <T>(work: Parameters<typeof hrmTransaction<T>>[1]) => hrmTransaction(pool, work);
  const employee = async (code: string) => {
    const id = randomUUID();
    await pool.query(`INSERT INTO core_schema.employees (id, tenant_id, full_name, work_email) VALUES ($1,$2,$3,$4)`, [id, tenantId, code, `${id}@test.local`]);
    await pool.query(
      `INSERT INTO hrm_schema.employee_profiles (employee_id, tenant_id, employee_code, join_date) VALUES ($1,$2,$3,'2010-01-01')`,
      [id, tenantId, code],
    );
    await pool.query(
      `INSERT INTO hrm_schema.employee_work_days (tenant_id,employee_id,work_date,day_type,shift_id,source)
       SELECT $1,$2,d::date,'SHIFT',$3,'MANUAL' FROM generate_series('2025-01-01'::date,'2027-12-31'::date,'1 day') d`,
      [tenantId, id, shiftId],
    );
    return id;
  };
  const leave = (employeeId: string, date: string) =>
    tx((db) => createLeave(db, tenantId, actor, { employeeId, leaveTypeId: compTypeId, fromDate: date, toDate: date, duration: 1, reason: 'Nghỉ bù' }));
  const ledger = async (employeeId: string) =>
    (await pool.query(`SELECT kind,days::float AS days FROM hrm_schema.comp_off_ledger WHERE tenant_id=$1 AND employee_id=$2 ORDER BY created_at,id`, [tenantId, employeeId])).rows;

  beforeAll(async () => {
    const url = new URL(process.env.HRM_TEST_ADMIN_URL!);
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Only local disposable PostgreSQL is allowed');
    admin = createPostgresPool(url.toString());
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    url.pathname = '/' + databaseName;
    pool = createPostgresPool(url.toString());
    const registry = await readFile(resolve(process.cwd(), '../../platform/entitlement/src/lib/tenant-migrations.ts'), 'utf8');
    const registered = [...registry.matchAll(/path:\s*'tenant\/((?:core|hrm)\/[^']+\.sql)'/g)].map((m) => m[1]);
    for (const path of [
      ...registered.filter((f) => f.startsWith('core/')),
      '0001-integration.sql',
      ...registered.filter((f) => f.startsWith('hrm/')),
    ]) {
      const sql = await readFile(resolve(process.cwd(), '../../../migrations/tenant', path), 'utf8');
      await pool.query(`BEGIN;\n${sql}\nCOMMIT;`);
    }
    shiftId = (
      await pool.query(
        `INSERT INTO hrm_schema.shift_definitions (tenant_id,code,name,start_time,end_time,cross_midnight,break_minutes,grace_late_minutes,grace_early_minutes)
         VALUES ($1,'DAY','Hành chính','08:00','17:00',false,60,0,0) RETURNING id`,
        [tenantId],
      )
    ).rows[0].id;
    e1 = await employee('NV-A');
    e2 = await employee('NV-B');
    await tx((db) =>
      publishPolicyVersion(db, tenantId, 'OT', {
        effectiveFrom: '2026-01-01',
        config: {
          dailyLimitMinutes: 1440,
          weeklyLimitMinutes: 10080,
          monthlyLimitMinutes: 44640,
          yearlyLimitMinutes: 527040,
          weekdayRate: 1.5,
          offRate: 2,
          holidayRate: 3,
          nightRate: 2,
        },
        reason: 'Thiết lập thử',
        actorId: actor,
        defaultCode: 'OT_DEFAULT',
        defaultName: 'Quy định tăng ca',
      }),
    );
    // Trước khi bật quy tắc: một đơn OT đã duyệt (không có ca phân loại), ba đơn nghỉ bù không có giữ chỗ.
    compTypeId = await tx((db) => ensureCompOffLeaveType(db, tenantId));
    const created = await tx((db) =>
      createOvertime(db, tenantId, { employeeId: e1, workDate: '2026-11-04', startTime: '18:00', endTime: '23:00', plannedMinutes: 300 }),
    );
    await tx((db) => approveOvertime(db, tenantId, actor, created.id));
    leaveE1 = (await leave(e1, '2026-11-10')).id;
    leaveE2Approved = (await leave(e2, '2026-11-11')).id;
    await tx((db) => transitionLeave(db, tenantId, actor, leaveE2Approved, 'APPROVED'));
    leaveE2Pending = (await leave(e2, '2026-11-12')).id;
    // Bật quy tắc làm thêm và quản lý quỹ từ 01/11 (trần tháng 10 giờ cho dữ liệu nhỏ).
    await tx((db) =>
      saveOvertimeCompSettings(db, tenantId, actor, {
        effectiveFrom: '2026-11-01',
        config: { enabled: true, monthlyCapHours: 10, yearlyCapHours: 200, accrualMonthOffset: 1 as const },
        reason: 'Bật quy tắc cho Savina',
      }),
    );
  });

  afterAll(async () => {
    await pool?.end();
    if (admin) {
      if (!/^hrm_test_[a-f0-9]{32}$/.test(databaseName)) throw new Error('Invalid DB');
      await admin.query(`DROP DATABASE IF EXISTS "${databaseName}"`);
      await admin.end();
    }
  });

  it('đơn OT duyệt trước khi bật quy tắc: báo cáo tự sinh ca phân loại nên không thiếu giờ', async () => {
    const before = await pool.query(`SELECT count(*)::int AS n FROM hrm_schema.overtime_blocks WHERE tenant_id=$1`, [tenantId]);
    expect(before.rows[0].n).toBe(0);
    const report = await tx((db) => compOffMonthReport(db, tenantId, actor, '2026-11'));
    expect(report.policyEnabled).toBe(true);
    expect(report.fundEnabled).toBe(true);
    const row = report.rows.find((r) => r.employeeId === e1)!;
    expect(row).toMatchObject({ actualOtHours: 5, countedOtHours: 5, excessOtHours: 0, nightHours: 0, payrollHours: 5 });
    const after = await pool.query(`SELECT count(*)::int AS n FROM hrm_schema.overtime_blocks WHERE tenant_id=$1`, [tenantId]);
    expect(after.rows[0].n).toBe(1);
    // Chạy lại cho cùng kết quả, không nhân đôi ca.
    const again = await tx((db) => compOffMonthReport(db, tenantId, actor, '2026-11'));
    expect(again.rows.find((r) => r.employeeId === e1)?.actualOtHours).toBe(5);
    expect((await pool.query(`SELECT count(*)::int AS n FROM hrm_schema.overtime_blocks WHERE tenant_id=$1`, [tenantId])).rows[0].n).toBe(1);
  });

  it('duyệt đơn nghỉ bù chưa có giữ chỗ thì quỹ bị trừ đúng số ngày; không đủ số dư thì không duyệt được', async () => {
    await tx((db) => adjustCompOff(db, tenantId, actor, { employeeId: e1, days: 2, reason: 'Số dư đầu kỳ' }));
    await tx((db) => transitionLeave(db, tenantId, actor, leaveE1, 'APPROVED'));
    const rows = await ledger(e1);
    // Các dòng cùng giao dịch có cùng thời điểm tạo nên không so thứ tự.
    expect(rows.map((r) => r.kind).sort()).toEqual(['ADJUST', 'RELEASE', 'RESERVE', 'USAGE']);
    expect(rows.filter((r) => r.kind !== 'ADJUST').reduce((n, r) => n + r.days, 0)).toBe(-1);

    await expect(tx((db) => transitionLeave(db, tenantId, actor, leaveE2Pending, 'APPROVED'))).rejects.toThrow('Quỹ nghỉ bù không đủ');
    const status = await pool.query(`SELECT status FROM hrm_schema.leave_requests WHERE id=$1`, [leaveE2Pending]);
    expect(status.rows[0].status).toBe('PENDING');
    expect(await ledger(e2)).toHaveLength(0);
  });

  it('báo cáo: ngày nghỉ bù đã nghỉ, ngày chưa trừ quỹ, ngày chờ duyệt và số dư quỹ', async () => {
    const report = await tx((db) => compOffMonthReport(db, tenantId, actor, '2026-11'));
    const a = report.rows.find((r) => r.employeeId === e1)!;
    expect(a).toMatchObject({ compOffDaysTaken: 1, compOffDaysNotInFund: 0, compOffDaysPending: 0, fundAvailable: 1, fundReserved: 0 });
    const b = report.rows.find((r) => r.employeeId === e2)!;
    // Đơn đã duyệt trước khi bật quỹ vẫn tính vào ngày đã nghỉ nhưng được đánh dấu chưa trừ quỹ.
    expect(b).toMatchObject({ compOffDaysTaken: 1, compOffDaysNotInFund: 1, compOffDaysPending: 1, fundAvailable: 0 });
    // Tháng không có phát sinh: không có dòng nào cho hai nhân viên này.
    const other = await tx((db) => compOffMonthReport(db, tenantId, actor, '2026-09'));
    expect(other.rows.find((r) => r.employeeId === e2)?.compOffDaysTaken ?? 0).toBe(0);
  });
});
