import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createPostgresPool } from '@enterprise-platform/adapter-database';
import { decidedByUserRequestIds, decidedKindsOfUser, HrmApprovalPolicyService } from './hrm-approval-policy';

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
 * Tab "Đã xử lý" của màn Duyệt đơn (danh sách `forApproval=1`, phạm vi XEM): người duyệt — kể cả quản lý trực tiếp KHÔNG có
 * quyền duyệt HRM — vẫn thấy đơn của người khác mà chính mình đã duyệt / từ chối sau khi đơn rời trạng thái chờ. Người không
 * xử lý thì không thấy; "Chờ tôi duyệt" (decidableOnly) không đổi.
 */
integration('Phạm vi xem "Đã xử lý": đơn người khác mà mình đã xử lý (PostgreSQL)', () => {
  const databaseName = 'hrm_test_' + randomUUID().replace(/-/g, '');
  let admin: ReturnType<typeof createPostgresPool>;
  let pool: ReturnType<typeof createPostgresPool>;
  let tenantId: string;
  let leaveTypeId: string;
  type Person = { employeeId: string; userId: string };
  let staff: Person;
  let lead: Person;
  let rejecter: Person;
  let peer: Person;
  let peApprover: Person;
  let colleague: Person;
  let approvedByLead: string;
  let rejectedByRejecter: string;
  let peerPartThenApproved: string;
  let viaProcedure: string;
  let pendingOfStaff: string;
  let leadOwnApproved: string;
  let leadOwnCancelled: string;

  const service = () =>
    new HrmApprovalPolicyService({
      subordinateUserIds: async (_tenant: string, actor: string) => new Set(actor === lead.userId ? [staff.userId] : []),
    } as never);
  const ctxOf = (userId: string, permissions: string[]) => ({ pool: pool as never, tenantId, principal: { userId, permissions } });

  const person = async (name: string, positionId: string): Promise<Person> => {
    const userId = randomUUID();
    const employeeId = randomUUID();
    await pool.query(`INSERT INTO core_schema.users (id,username,full_name,email,password_hash) VALUES ($1,$2,$3,$4,'x')`, [
      userId,
      `u-${userId.slice(0, 8)}`,
      name,
      `${userId}@t.local`,
    ]);
    await pool.query(`INSERT INTO core_schema.employees (id,tenant_id,user_id,full_name,work_email) VALUES ($1,$2,$3,$4,$5)`, [
      employeeId,
      tenantId,
      userId,
      name,
      `${userId}@t.local`,
    ]);
    await pool.query(`INSERT INTO hrm_schema.employee_profiles (employee_id,tenant_id,employee_code,join_date) VALUES ($1,$2,$3,'2020-01-01')`, [
      employeeId,
      tenantId,
      'NV' + userId.slice(0, 6),
    ]);
    await pool.query(
      `INSERT INTO core_schema.organization_node_assignments (id,node_id,user_id,is_primary,status) VALUES (gen_random_uuid(),$1,$2,true,'active')`,
      [positionId, userId],
    );
    return { employeeId, userId };
  };

  const insertLeave = async (owner: Person, status: string, approvedBy: string | null) =>
    (
      await pool.query(
        `INSERT INTO hrm_schema.leave_requests (tenant_id, employee_id, leave_type_id, from_date, to_date, duration, status, reason, approved_by)
         VALUES ($1, $2, $3, '2026-12-10', '2026-12-10', 1, $4, 'Nghỉ', $5) RETURNING id`,
        [tenantId, owner.employeeId, leaveTypeId, status, approvedBy],
      )
    ).rows[0].id as string;

  const listedFor = async (userId: string, permissions: string[], decidableOnly = false): Promise<string[]> => {
    const scope = await service().listFilter(ctxOf(userId, permissions), 'leave', 'lr', 2, { decidableOnly });
    const res = await pool.query(`SELECT lr.id FROM hrm_schema.leave_requests lr WHERE lr.tenant_id = $1 AND ${scope.sql}`, [
      tenantId,
      ...scope.params,
    ]);
    return res.rows.map((row) => row.id as string).sort();
  };

  beforeAll(async () => {
    const url = new URL(process.env.HRM_TEST_ADMIN_URL!);
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Only local disposable PostgreSQL is allowed');
    admin = createPostgresPool(url.toString());
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    url.pathname = '/' + databaseName;
    pool = createPostgresPool(url.toString());
    for (const path of await registeredMigrations())
      await pool.query(`BEGIN;\n${await readFile(resolve(process.cwd(), '../../../migrations', path), 'utf8')}\nCOMMIT;`);
    // Nhật ký hành động của Procedure (cùng cơ sở dữ liệu tenant); chỉ cần các cột HRM đọc.
    await pool.query(`CREATE SCHEMA IF NOT EXISTS procedure_schema;
      CREATE TABLE IF NOT EXISTS procedure_schema.actions (
        id uuid PRIMARY KEY, instance_id uuid NOT NULL, step_instance_id uuid, actor_id uuid NOT NULL,
        action varchar(30) NOT NULL, comment text, metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
        idempotency_key varchar(180) NOT NULL UNIQUE, created_at timestamptz NOT NULL DEFAULT now())`);

    tenantId = randomUUID();
    const tree = randomUUID();
    const unit = randomUUID();
    const [posStaff, posLead, posOther] = [randomUUID(), randomUUID(), randomUUID()];
    await pool.query(`INSERT INTO core_schema.organization_trees (id, code, name, is_primary) VALUES ($1, $2, 'Chính', false)`, [
      tree,
      `t-${tree.slice(0, 8)}`,
    ]);
    await pool.query(`INSERT INTO core_schema.organization_nodes (id, tree_id, category, code, name) VALUES ($1, $2, 'unit', $3, 'Kỹ thuật')`, [
      unit,
      tree,
      `u-${unit.slice(0, 8)}`,
    ]);
    for (const [id, name] of [
      [posLead, 'Trưởng phòng'],
      [posStaff, 'Nhân viên'],
      [posOther, 'Quản lý khác'],
    ])
      await pool.query(
        `INSERT INTO core_schema.organization_nodes (id, tree_id, parent_id, category, code, name) VALUES ($1, $2, $3, 'position', $4, $5)`,
        [id, tree, unit, `p-${id.slice(0, 8)}`, name],
      );
    await pool.query(`UPDATE core_schema.organization_nodes SET reports_to_position_id = $1 WHERE id = $2`, [posLead, posStaff]);
    staff = await person('Nhân viên A', posStaff);
    lead = await person('Trưởng phòng B', posLead);
    rejecter = await person('Quản lý C', posOther);
    peer = await person('Quản lý D', posOther);
    peApprover = await person('Người duyệt quy trình E', posOther);
    colleague = await person('Đồng nghiệp F', posOther);
    leaveTypeId = (
      await pool.query(`INSERT INTO hrm_schema.leave_types (tenant_id, code, name) VALUES ($1, 'PN', 'Phép năm') RETURNING id`, [tenantId])
    ).rows[0].id as string;

    approvedByLead = await insertLeave(staff, 'APPROVED', lead.userId);
    rejectedByRejecter = await insertLeave(staff, 'REJECTED', rejecter.userId);
    // Chế độ "tất cả phải duyệt": D duyệt phần của mình ở phiên bản cũ, người khác chốt đơn sau.
    peerPartThenApproved = await insertLeave(staff, 'APPROVED', lead.userId);
    await pool.query(
      `INSERT INTO hrm_schema.direct_approval_decisions (tenant_id, request_kind, request_id, slot, request_version, user_id, user_name)
       VALUES ($1, 'leave', $2, 'FALLBACK', 'phien-ban-cu', $3, 'Quản lý D')`,
      [tenantId, peerPartThenApproved, peer.userId],
    );
    // Đơn qua Procedure: E duyệt bước giữa; người chốt cuối (approved_by) là người khác.
    viaProcedure = await insertLeave(staff, 'APPROVED', null);
    const instanceId = randomUUID();
    await pool.query(
      `INSERT INTO hrm_schema.procedure_links (tenant_id, request_kind, request_id, employee_id, initiated_by, title, instance_id, source_id,
         start_idempotency_key, sync_status)
       VALUES ($1, 'leave', $2, $3, $4, 'Nghỉ phép', $5, $2, $6, 'APPLIED')`,
      [tenantId, viaProcedure, staff.employeeId, staff.userId, instanceId, `start-${viaProcedure}`],
    );
    for (const [actor, action] of [
      [staff.userId, 'start'],
      [peApprover.userId, 'approve'],
      [colleague.userId, 'comment'],
    ])
      await pool.query(
        `INSERT INTO procedure_schema.actions (id, instance_id, actor_id, action, idempotency_key) VALUES (gen_random_uuid(), $1, $2, $3, gen_random_uuid()::text)`,
        [instanceId, actor, action],
      );
    pendingOfStaff = await insertLeave(staff, 'PENDING', null);
    // Đơn của B do C duyệt (C xử lý cho người khác), và đơn B tự rút (approved_by = chính B: không phải xử lý cho người khác).
    leadOwnApproved = await insertLeave(lead, 'APPROVED', rejecter.userId);
    leadOwnCancelled = await insertLeave(lead, 'CANCELLED', lead.userId);
  }, 180_000);

  afterAll(async () => {
    await pool?.end();
    if (admin) {
      if (!/^hrm_test_[a-f0-9]{32}$/.test(databaseName)) throw new Error('Invalid test database');
      await admin.query(`DROP DATABASE IF EXISTS "${databaseName}"`);
      await admin.end();
    }
  }, 60_000);

  const NO_APPROVE = ['hrm.read'];
  const APPROVE = ['hrm.read', 'hrm.request.approve'];

  it('quản lý trực tiếp không có quyền duyệt HRM thấy đơn đã duyệt cho nhân viên, cùng đơn đang chờ mình duyệt', async () => {
    const listed = await listedFor(lead.userId, NO_APPROVE);
    expect(listed).toEqual([approvedByLead, peerPartThenApproved, pendingOfStaff].sort());
    // "Chờ tôi duyệt" giữ nguyên: chỉ đơn đang chờ được giao.
    expect(await listedFor(lead.userId, NO_APPROVE, true)).toEqual([pendingOfStaff]);
  });

  it('người đã TỪ CHỐI đơn (không được giao đơn nào đang chờ) thấy đơn đó, kèm đơn của chính mình như cũ', async () => {
    expect(await listedFor(rejecter.userId, NO_APPROVE)).toEqual([rejectedByRejecter, leadOwnApproved].sort());
    expect(await listedFor(rejecter.userId, NO_APPROVE, true)).toEqual([]);
  });

  it('lượt duyệt "tất cả phải duyệt" ở phiên bản cũ vẫn tính khi đơn đã chốt', async () => {
    expect(await listedFor(peer.userId, NO_APPROVE)).toEqual([peerPartThenApproved]);
    expect(await listedFor(peer.userId, NO_APPROVE, true)).toEqual([]);
  });

  it('người duyệt một bước Procedure thấy đơn đã xong; bình luận không tính là xử lý', async () => {
    expect(await listedFor(peApprover.userId, NO_APPROVE)).toEqual([viaProcedure]);
    // Có quyền duyệt trong phạm vi nhưng nhân viên không phải cấp dưới: vẫn thấy đơn mình đã duyệt ở bước quy trình.
    expect(await listedFor(peApprover.userId, APPROVE)).toEqual([viaProcedure]);
    expect(await listedFor(peApprover.userId, APPROVE, true)).toEqual([]);
  });

  it('đồng nghiệp không xử lý đơn nào không thấy đơn của người khác', async () => {
    expect(await listedFor(colleague.userId, NO_APPROVE)).toEqual([]);
    expect(await listedFor(colleague.userId, APPROVE)).toEqual([]);
    expect(await decidedKindsOfUser(pool as never, tenantId, colleague.userId)).toEqual([]);
  });

  it('đơn của chính mình (người khác duyệt) không tính là "đã xử lý cho người khác"', async () => {
    expect((await decidedByUserRequestIds(pool as never, tenantId, 'leave', lead.userId)).sort()).toEqual(
      [approvedByLead, peerPartThenApproved].sort(),
    );
    expect(await listedFor(lead.userId, NO_APPROVE)).not.toContain(leadOwnCancelled);
    expect(await decidedKindsOfUser(pool as never, tenantId, peApprover.userId)).toEqual(['leave']);
    expect(await decidedKindsOfUser(pool as never, tenantId, peer.userId)).toEqual(['leave']);
    expect(await decidedByUserRequestIds(pool as never, tenantId, 'ot', lead.userId)).toEqual([]);
  });

  it('quản lý có quyền duyệt trong phạm vi: giữ nguyên mọi đơn của cấp dưới', async () => {
    expect(await listedFor(lead.userId, APPROVE)).toEqual(
      [approvedByLead, rejectedByRejecter, peerPartThenApproved, viaProcedure, pendingOfStaff].sort(),
    );
  });

  it('thiếu nhật ký Procedure (hoặc không có quyền đọc) thì bỏ qua phần đó, không làm hỏng danh sách', async () => {
    await pool.query(`ALTER TABLE procedure_schema.actions RENAME TO actions_tmp`);
    try {
      expect(await listedFor(peApprover.userId, NO_APPROVE)).toEqual([]);
      expect(await listedFor(rejecter.userId, NO_APPROVE)).toEqual([rejectedByRejecter, leadOwnApproved].sort());
    } finally {
      await pool.query(`ALTER TABLE procedure_schema.actions_tmp RENAME TO actions`);
    }
  });
});
