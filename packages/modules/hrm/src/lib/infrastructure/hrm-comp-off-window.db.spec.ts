/**
 * Test tích hợp thời gian dùng quỹ nghỉ bù (lũy kế tắt, cho dùng thêm đầu năm sau) trên schema thật. MẶC ĐỊNH BỊ BỎ QUA.
 *
 * Chạy khi cần xác minh SQL và luồng giữ chỗ trên DB thật (cần DB đang mở):
 *   PowerShell:  $env:HRM_COMP_OFF_DB_TEST_TENANT = 'savina'; pnpm nx test module-hrm --testPathPatterns=comp-off-window.db --skip-nx-cache
 *
 * Mọi thao tác (đổi cấu hình chính sách OT, tạo lô quỹ giả, giữ chỗ, hết hạn) nằm trong MỘT transaction và luôn ROLLBACK
 * ở cuối, kể cả khi lỗi.
 */
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { compOffAvailability, expireCompOffLots, reserveCompOff } from './hrm-comp-off';

const TENANT_SLUG = process.env.HRM_COMP_OFF_DB_TEST_TENANT;
const ACTOR = '00000000-0000-4000-8000-0000000000f2';
const ROOT = process.cwd().includes('packages') ? `${process.cwd()}/../../..` : process.cwd();

(TENANT_SLUG ? it : it.skip)('quỹ nghỉ bù: dùng thêm đầu năm sau và chặn đơn vắt qua hạn (luôn rollback)', async () => {
  jest.setTimeout(120_000);
  process.loadEnvFile(`${ROOT}/.env`);
  const platform = new Client({ connectionString: process.env.PLATFORM_DATABASE_URL, connectionTimeoutMillis: 10_000 });
  await platform.connect();
  const t = await platform.query(
    `select t.id, d.database_name from tenancy_schema.tenants t join tenancy_schema.tenant_db_configs d on d.tenant_id=t.id and d.status='active' where t.slug=$1`,
    [TENANT_SLUG],
  );
  await platform.end();
  if (!t.rows[0]) throw new Error(`Không thấy tenant ${TENANT_SLUG}`);
  const tenantId = t.rows[0].id as string;
  const client = new Client({
    connectionString: process.env.TENANT_DATABASE_URL_TEMPLATE!.replace('{databaseName}', t.rows[0].database_name),
    connectionTimeoutMillis: 10_000,
  });
  await client.connect();
  const db = client as never;
  const q = (sql: string, params: unknown[] = []) => client.query(sql, params);
  const reserve = (requestId: string, employeeId: string, from: string, to: string, days: number) =>
    reserveCompOff(db, tenantId, ACTOR, { employeeId, requestId, days, usageDate: from, usageEndDate: to });
  const fails = async (p: Promise<unknown>) => {
    // SAVEPOINT để lỗi nghiệp vụ không làm hỏng cả transaction.
    await q('SAVEPOINT s');
    try {
      await p;
      await q('RELEASE SAVEPOINT s');
      return '';
    } catch (e) {
      await q('ROLLBACK TO SAVEPOINT s');
      return (e as Error).message;
    }
  };
  const setPolicy = (carry: boolean, extra: number) =>
    q(
      `UPDATE hrm_schema.policy_versions pv SET config_json = jsonb_set(config_json, '{overtimeComp}',
         COALESCE(config_json->'overtimeComp','{}'::jsonb) || $1::jsonb)
       FROM hrm_schema.policies p WHERE p.id = pv.policy_id AND p.policy_type = 'OT'`,
      [JSON.stringify({ fundEnabled: true, carryoverAllowed: carry, expiryExtraMonths: extra, usageStepDays: 0.5 })],
    );
  try {
    await q('BEGIN');
    const emp = (
      await q(
        `SELECT employee_id FROM hrm_schema.employee_directory d WHERE d.tenant_id=$1
           AND NOT EXISTS (SELECT 1 FROM hrm_schema.comp_off_ledger l WHERE l.tenant_id=d.tenant_id AND l.employee_id=d.employee_id) LIMIT 1`,
        [tenantId],
      )
    ).rows[0]?.employee_id as string | undefined;
    if (!emp) throw new Error('Không có nhân viên chưa có sổ quỹ để làm dữ liệu giả');
    // Lô 12 ngày cộng 01/06/2026, không có hạn riêng: lũy kế tắt thì chỉ dùng trong năm 2026 (và đầu năm sau nếu cho dùng thêm).
    await q(
      `INSERT INTO hrm_schema.comp_off_ledger (id,tenant_id,employee_id,kind,days,occurred_on,lot_id,idempotency_key,created_by)
       VALUES ($4,$1,$2,'ACCRUAL',12,'2026-06-01',$4,'tmp-window-lot',$3)`,
      [tenantId, emp, ACTOR, randomUUID()],
    );

    // 1) Không cho dùng thêm: đơn tháng 01 bị chặn, đơn trong năm được giữ chỗ.
    await setPolicy(false, 0);
    expect(await fails(reserve('00000000-0000-4000-8000-00000000a001', emp, '2027-01-15', '2027-01-15', 1))).toContain('Quỹ nghỉ bù không đủ');
    expect(await fails(reserve('00000000-0000-4000-8000-00000000a002', emp, '2026-12-20', '2026-12-20', 1))).toBe('');

    // 2) Cho dùng thêm 1 tháng: tháng 01 dùng được quỹ cũ.
    await setPolicy(false, 1);
    expect(await fails(reserve('00000000-0000-4000-8000-00000000a003', emp, '2027-01-15', '2027-01-15', 1))).toBe('');
    // Đơn vắt qua hạn (29/01 đến 03/02) bị chặn kèm thông báo rõ.
    const spanning = await fails(reserve('00000000-0000-4000-8000-00000000a004', emp, '2027-01-29', '2027-02-03', 2));
    expect(spanning).toContain('kéo dài đến 03/02/2027');
    expect(spanning).toContain('31/01/2027');
    // Đơn tháng 02 bị chặn.
    expect(await fails(reserve('00000000-0000-4000-8000-00000000a005', emp, '2027-02-01', '2027-02-01', 1))).toContain('Quỹ nghỉ bù không đủ');
    // Số khả dụng hiển thị cùng quy tắc.
    expect((await compOffAvailability(db, tenantId, emp, '2027-01-20')).available).toBe(10);
    expect((await compOffAvailability(db, tenantId, emp, '2027-02-05')).available).toBe(0);

    // 3) Tác vụ hết hạn: ngày 15/01 chưa xoá phần còn lại của lô; ngày 01/02 mới xoá.
    const countExpire = async (asOf: string) => {
      const n = await expireCompOffLots(db, tenantId, ACTOR, asOf);
      const rows = await q(`SELECT count(*)::int n FROM hrm_schema.comp_off_ledger WHERE tenant_id=$1 AND employee_id=$2 AND kind='EXPIRE'`, [tenantId, emp]);
      return { n, mine: rows.rows[0].n as number };
    };
    expect((await countExpire('2027-01-15')).mine).toBe(0);
    expect((await countExpire('2027-02-01')).mine).toBe(1);

    // 4) Lũy kế bật: không còn giới hạn theo năm.
    await q(
      `INSERT INTO hrm_schema.comp_off_ledger (id,tenant_id,employee_id,kind,days,occurred_on,lot_id,idempotency_key,created_by)
       VALUES ($4,$1,$2,'ACCRUAL',3,'2026-07-01',$4,'tmp-window-lot2',$3)`,
      [tenantId, emp, ACTOR, randomUUID()],
    );
    expect(await fails(reserve('00000000-0000-4000-8000-00000000a007', emp, '2027-03-10', '2027-03-10', 1))).toContain('Quỹ nghỉ bù không đủ');
    await setPolicy(true, 0);
    expect(await fails(reserve('00000000-0000-4000-8000-00000000a006', emp, '2027-03-10', '2027-03-10', 1))).toBe('');
  } finally {
    await client.query('ROLLBACK');
    await client.end();
  }
});
