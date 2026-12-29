import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createPostgresPool } from '@enterprise-platform/adapter-database';
import { resolveRuleDays, resolveRuleDaysOnDates, type RuleDay } from './hrm-work-schedule-resolve';

const integration = process.env.HRM_TEST_ADMIN_URL ? describe : describe.skip;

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
 * Tính công cả kỳ tra lịch định kỳ bằng MỘT truy vấn (`resolveRuleDaysOnDates`) thay cho một truy vấn mỗi ngày. Kết quả phải
 * giống hệt gọi `resolveRuleDays(d, d)` cho từng ngày, kể cả khi nhân viên chuyển phòng ban giữa kỳ (phòng ban tính theo
 * chính ngày đó), lịch nhân viên đè lịch đơn vị đè lịch công ty, đơn vị cha, ngày trước khi vào làm và từ ngày nghỉ việc.
 */
integration('lịch định kỳ theo từng ngày gom một truy vấn (PostgreSQL)', () => {
  const databaseName = 'hrm_test_' + randomUUID().replace(/-/g, '');
  const tenantId = randomUUID();
  let admin: ReturnType<typeof createPostgresPool>;
  let pool: ReturnType<typeof createPostgresPool>;
  const ids = {
    tree: randomUUID(),
    company: randomUUID(),
    sales: randomUUID(),
    salesSouth: randomUUID(),
    lab: randomUUID(),
    posSouth: randomUUID(),
    posLab: randomUUID(),
    moving: randomUUID(),
    movingUser: randomUUID(),
    labOnly: randomUUID(),
    labOnlyUser: randomUUID(),
    personal: randomUUID(),
    personalUser: randomUUID(),
    late: randomUUID(),
    lateUser: randomUUID(),
  };
  const dates = Array.from({ length: 21 }, (_, i) => {
    const d = new Date(Date.UTC(2026, 9, 1 + i));
    return d.toISOString().slice(0, 10);
  });
  const q = (sql: string, params: unknown[] = []) => pool.query(sql, params);

  async function person(employeeId: string, userId: string, code: string, joinDate: string, inactiveFrom: string | null = null) {
    await q(`INSERT INTO core_schema.users (id,username,full_name,email,password_hash) VALUES ($1,$2,$2,$3,'x')`, [userId, code, `${code}@t.local`]);
    await q(`INSERT INTO core_schema.employees (id,tenant_id,user_id,full_name) VALUES ($1,$2,$3,$4)`, [employeeId, tenantId, userId, code]);
    await q(`INSERT INTO hrm_schema.employee_profiles (employee_id,tenant_id,employee_code,join_date) VALUES ($1,$2,$3,$4)`, [
      employeeId,
      tenantId,
      code,
      joinDate,
    ]);
    if (inactiveFrom) await q(`UPDATE hrm_schema.employee_profiles SET inactive_from = $2 WHERE employee_id = $1`, [employeeId, inactiveFrom]);
  }
  async function node(id: string, parent: string | null, category: 'unit' | 'position', code: string) {
    await q(`INSERT INTO core_schema.organization_nodes (id,tree_id,parent_id,category,code,name) VALUES ($1,$2,$3,$4,$5,$5)`, [
      id,
      ids.tree,
      parent,
      category,
      code,
    ]);
  }
  async function assign(position: string, userId: string, from: string | null, to: string | null) {
    await q(
      `INSERT INTO core_schema.organization_node_assignments (id,node_id,user_id,is_primary,status,start_date,end_date) VALUES ($1,$2,$3,true,'active',$4,$5)`,
      [randomUUID(), position, userId, from, to],
    );
  }
  async function rule(scope: 'EMPLOYEE' | 'UNIT' | 'COMPANY', target: string | null, from: string, to: string | null, days: Record<number, string | null>) {
    const id = randomUUID();
    await q(
      `INSERT INTO hrm_schema.work_schedule_rules (id,tenant_id,scope_type,employee_id,unit_id,effective_from,effective_to) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [id, tenantId, scope, scope === 'EMPLOYEE' ? target : null, scope === 'UNIT' ? target : null, from, to],
    );
    for (const [weekday, shift] of Object.entries(days))
      await q(`INSERT INTO hrm_schema.work_schedule_rule_days (rule_id,tenant_id,weekday,day_type,shift_id) VALUES ($1,$2,$3,$4,$5)`, [
        id,
        tenantId,
        Number(weekday),
        shift ? 'SHIFT' : 'OFF',
        shift,
      ]);
    return id;
  }

  beforeAll(async () => {
    const url = new URL(process.env.HRM_TEST_ADMIN_URL!);
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Only local disposable PostgreSQL is allowed');
    admin = createPostgresPool(url.toString());
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    url.pathname = '/' + databaseName;
    pool = createPostgresPool(url.toString());
    for (const path of await registeredMigrations())
      await pool.query(`BEGIN;\n${await readFile(resolve(process.cwd(), '../../../migrations', path), 'utf8')}\nCOMMIT;`);

    await q(`INSERT INTO core_schema.organization_trees (id,code,name,is_primary) VALUES ($1,'T','Cây',true)`, [ids.tree]);
    await node(ids.company, null, 'unit', 'CTY');
    await node(ids.sales, ids.company, 'unit', 'KD');
    await node(ids.salesSouth, ids.sales, 'unit', 'KD-NAM');
    await node(ids.lab, ids.company, 'unit', 'TN');
    await node(ids.posSouth, ids.salesSouth, 'position', 'CV-KD-NAM');
    await node(ids.posLab, ids.lab, 'position', 'CV-TN');
    const shift = async (code: string) =>
      (
        await q(
          `INSERT INTO hrm_schema.shift_definitions (tenant_id,code,name,start_time,end_time,break_minutes) VALUES ($1,$2,$2,'08:00','17:00',60) RETURNING id`,
          [tenantId, code],
        )
      ).rows[0].id as string;
    const office = await shift('HC');
    const sales = await shift('KD');
    const lab = await shift('TN');
    const own = await shift('RIENG');

    // Chuyển từ KD miền Nam sang Thí nghiệm ngày 11/10.
    await person(ids.moving, ids.movingUser, 'NV-CHUYEN', '2020-01-01');
    await assign(ids.posSouth, ids.movingUser, '2026-01-01', '2026-10-10');
    await assign(ids.posLab, ids.movingUser, '2026-10-11', null);
    await person(ids.labOnly, ids.labOnlyUser, 'NV-TN', '2020-01-01');
    await assign(ids.posLab, ids.labOnlyUser, null, null);
    // Lịch riêng từ 08/10 tới 15/10, không ở phòng nào.
    await person(ids.personal, ids.personalUser, 'NV-RIENG', '2020-01-01', '2026-10-18');
    // Vào làm giữa kỳ.
    await person(ids.late, ids.lateUser, 'NV-MOI', '2026-10-06');
    await assign(ids.posSouth, ids.lateUser, null, null);

    await rule('COMPANY', null, '2026-01-01', null, { 1: office, 2: office, 3: office, 4: office, 5: office, 6: null, 7: null });
    // Đơn vị cha (KD) phủ thứ 2–6; KD miền Nam chỉ phủ thứ 7 (thứ khác rơi lên cha).
    await rule('UNIT', ids.sales, '2026-01-01', null, { 1: sales, 2: sales, 3: sales, 4: sales, 5: sales });
    await rule('UNIT', ids.salesSouth, '2026-10-01', '2026-10-20', { 6: sales });
    await rule('UNIT', ids.lab, '2026-10-05', null, { 1: lab, 3: lab, 5: lab, 7: null });
    await rule('EMPLOYEE', ids.personal, '2026-10-08', '2026-10-15', { 1: own, 2: own, 3: own, 4: own, 5: own, 6: own, 7: own });
  }, 180_000);

  afterAll(async () => {
    await pool?.end();
    if (admin) {
      if (!/^hrm_test_[a-f0-9]{32}$/.test(databaseName)) throw new Error('Invalid test database');
      await admin.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      await admin.end();
    }
  }, 60_000);

  const sortKey = (r: RuleDay) => `${r.employeeId}|${r.date}`;
  const sorted = (rows: RuleDay[]) => [...rows].sort((a, b) => sortKey(a).localeCompare(sortKey(b)));

  it('cho đúng kết quả như tra từng ngày, kể cả khi chuyển phòng ban giữa kỳ', async () => {
    const employees = [ids.moving, ids.labOnly, ids.personal, ids.late];
    const perDay: RuleDay[] = [];
    for (const date of dates) perDay.push(...(await resolveRuleDays(pool, tenantId, employees, date, date)));
    const batched = await resolveRuleDaysOnDates(pool, tenantId, employees, dates);
    expect(perDay.length).toBeGreaterThan(40);
    expect(sorted(batched)).toEqual(sorted(perDay));

    const of = (employeeId: string, date: string) => batched.find((r) => r.employeeId === employeeId && r.date === date);
    // Trước khi chuyển: thứ 7 (10/10) theo KD miền Nam; sau khi chuyển: thứ 2 (12/10) theo Thí nghiệm.
    expect(of(ids.moving, '2026-10-10')?.scopeType).toBe('UNIT');
    expect(of(ids.moving, '2026-10-12')?.scopeType).toBe('UNIT');
    expect(of(ids.moving, '2026-10-12')?.ruleId).not.toBe(of(ids.moving, '2026-10-05')?.ruleId);
    // Ngày trước khi vào làm không có lịch; từ ngày nghỉ việc cũng không.
    expect(of(ids.late, '2026-10-05')).toBeUndefined();
    expect(of(ids.late, '2026-10-06')).toBeDefined();
    expect(of(ids.personal, '2026-10-18')).toBeUndefined();
    expect(of(ids.personal, '2026-10-09')?.scopeType).toBe('EMPLOYEE');
  });

  it('khác cách tra theo khoảng (phòng ban lấy tại ngày đầu) đúng ở những ngày sau khi chuyển', async () => {
    const range = await resolveRuleDays(pool, tenantId, [ids.moving], dates[0], dates[dates.length - 1]);
    const batched = await resolveRuleDaysOnDates(pool, tenantId, [ids.moving], dates);
    const rangeOn = (date: string) => range.find((r) => r.date === date)?.ruleId;
    const batchedOn = (date: string) => batched.find((r) => r.date === date)?.ruleId;
    expect(batchedOn('2026-10-02')).toBe(rangeOn('2026-10-02'));
    expect(batchedOn('2026-10-12')).not.toBe(rangeOn('2026-10-12'));
  });

  it('rỗng khi không có nhân viên hoặc không có ngày', async () => {
    expect(await resolveRuleDaysOnDates(pool, tenantId, [], dates)).toEqual([]);
    expect(await resolveRuleDaysOnDates(pool, tenantId, [ids.moving], [])).toEqual([]);
  });
});
