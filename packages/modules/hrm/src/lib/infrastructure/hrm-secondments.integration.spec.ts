import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createPostgresPool } from '@enterprise-platform/adapter-database';
import { loadOrgFacts, managerUserIdsOf, superiorUserIdsOf } from './hrm-chief-fallback';
import { requestOnDate } from './hrm-request-date';
import {
  cancelSecondment,
  changeSecondmentDates,
  changeSecondmentProjects,
  createSecondment,
  endSecondmentEarly,
  getSecondment,
  handleSecondmentProcedureEvent,
  listSecondments,
  resetSecondmentProjectsProbe,
  type SecondmentDeps,
} from './hrm-secondments';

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

integration('Lệnh điều động và quản lý trực tiếp tạm thời (PostgreSQL)', () => {
  const databaseName = 'hrm_test_' + randomUUID().replace(/-/g, '');
  let admin: ReturnType<typeof createPostgresPool>;
  let pool: ReturnType<typeof createPostgresPool>;
  let tenantId: string;
  let staff: { employeeId: string; userId: string };
  let lead: { employeeId: string; userId: string };
  let pm: { employeeId: string; userId: string };
  let hr: { employeeId: string; userId: string };
  let started: Record<string, unknown>[];
  let cancelled: string[];
  let procedureStatus: Map<string, string>;
  let instanceSeq = 0;
  const today = '2026-12-02';
  const allowed = async () => [DEFINITION];
  const DEFINITION = randomUUID();

  /** Core giả: ghi thẳng bảng core_schema.acting_managers như API nội bộ của Core (cùng DB trong test). */
  const deps = (): SecondmentDeps => ({
    today: () => today,
    core: {
      apply: async (_tenant, command) => {
        await pool.query(
          `INSERT INTO core_schema.acting_managers (user_id, manager_user_id, from_date, to_date, source_type, source_id, status)
           VALUES ($1,$2,$3,$4,$5,$6,$7)
           ON CONFLICT (source_type, source_id) DO UPDATE SET from_date = EXCLUDED.from_date, to_date = EXCLUDED.to_date,
             status = EXCLUDED.status, manager_user_id = EXCLUDED.manager_user_id`,
          [command.userId, command.managerUserId, command.fromDate, command.toDate, command.sourceType, command.sourceId, command.status],
        );
      },
    },
    procedure: {
      start: async (_tenant, body) => {
        started.push(body);
        instanceSeq += 1;
        const id = randomUUID();
        procedureStatus.set(id, 'running');
        return { id, code: `QT-DD-${instanceSeq}` };
      },
      cancel: async (_tenant, instanceId) => {
        cancelled.push(instanceId);
        procedureStatus.set(instanceId, 'cancelled');
      },
      statuses: async (_tenant, ids) => ids.map((id) => ({ instanceId: id, status: procedureStatus.get(id) ?? 'running' })),
    },
  });

  const person = async (name: string, positionId: string) => {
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

  const newTenant = async () => {
    tenantId = randomUUID();
    started = [];
    cancelled = [];
    procedureStatus = new Map();
    const tree = randomUUID();
    const unit = randomUUID();
    const [posStaff, posLead, posPm, posHr] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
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
      [posPm, 'Chủ nhiệm dự án'],
      [posHr, 'HCNS'],
    ])
      await pool.query(
        `INSERT INTO core_schema.organization_nodes (id, tree_id, parent_id, category, code, name) VALUES ($1, $2, $3, 'position', $4, $5)`,
        [id, tree, unit, `p-${id.slice(0, 8)}`, name],
      );
    await pool.query(`UPDATE core_schema.organization_nodes SET reports_to_position_id = $1 WHERE id = $2`, [posLead, posStaff]);
    staff = await person('Nhân viên A', posStaff);
    lead = await person('Trưởng phòng B', posLead);
    pm = await person('Chủ nhiệm C', posPm);
    hr = await person('HCNS D', posHr);
  };

  const create = (over: Record<string, unknown> = {}) =>
    createSecondment(
      pool as never,
      tenantId,
      { userId: hr.userId, name: 'HCNS D' },
      {
        employeeId: staff.employeeId,
        destination: 'Dự án EVN Miền Trung',
        fromDate: '2026-12-05',
        toDate: '2026-12-20',
        actingManagerUserId: pm.userId,
        reason: 'Hỗ trợ dự án',
        definitionId: DEFINITION,
        ...over,
      },
      deps(),
      allowed,
    );
  const complete = async (orderId: string, instanceId: string, status = 'completed') => {
    procedureStatus.set(instanceId, status);
    await handleSecondmentProcedureEvent(
      pool as never,
      tenantId,
      { type: 'procedure.instance.completed', payload: { sourceType: 'hrm_secondment', sourceId: orderId, instanceId, status } },
      deps(),
    );
  };
  const managersOn = async (day: string) => managerUserIdsOf(await loadOrgFacts(pool as never, tenantId), staff.employeeId, day);

  beforeAll(async () => {
    const url = new URL(process.env.HRM_TEST_ADMIN_URL!);
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Only local disposable PostgreSQL is allowed');
    admin = createPostgresPool(url.toString());
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    url.pathname = '/' + databaseName;
    pool = createPostgresPool(url.toString());
    for (const path of await registeredMigrations())
      await pool.query(`BEGIN;\n${await readFile(resolve(process.cwd(), '../../../migrations', path), 'utf8')}\nCOMMIT;`);
  }, 180_000);
  beforeEach(newTenant);
  afterAll(async () => {
    await pool?.end();
    if (admin) {
      if (!/^hrm_test_[a-f0-9]{32}$/.test(databaseName)) throw new Error('Invalid test database');
      await admin.query(`DROP DATABASE IF EXISTS "${databaseName}"`);
      await admin.end();
    }
  }, 60_000);

  it('gửi duyệt: mở hồ sơ THAY nhân viên (người khởi tạo = nhân viên, HCNS là người tạo thay, bước S tự xong)', async () => {
    const order = await create();
    expect(order).toMatchObject({ status: 'PENDING', displayStatus: 'PENDING', code: 'DD-2026-0001', procedureInstanceCode: 'QT-DD-1' });
    expect(started).toHaveLength(1);
    expect(started[0]).toMatchObject({
      definitionId: DEFINITION,
      sourceType: 'hrm_secondment',
      sourceId: order.id,
      initiatedBy: staff.userId,
      autoCompleteInitiatorStep: true,
      createdOnBehalfBy: { userId: hr.userId, name: 'HCNS D' },
    });
    // Chưa duyệt: quản lý vẫn là trưởng phòng cũ.
    expect(await managersOn('2026-12-10')).toEqual([lead.userId]);
  });

  it('hồ sơ hoàn thành: lệnh có hiệu lực, QLTT theo ngày (trong khoảng là QLTT, ngoài khoảng là quản lý cũ)', async () => {
    const order = await create();
    await complete(order.id, order.procedureInstanceId as string);
    const after = await getSecondment(pool as never, tenantId, order.id, deps());
    expect(after.status).toBe('EFFECTIVE');
    expect(after.coreSyncError).toBeUndefined();
    expect(await managersOn('2026-12-05')).toEqual([pm.userId]);
    expect(await managersOn('2026-12-20')).toEqual([pm.userId]);
    expect(await managersOn('2026-12-04')).toEqual([lead.userId]);
    expect(await managersOn('2026-12-21')).toEqual([lead.userId]);
    // Trong thời gian điều động chỉ QLTT được báo (quản lý cũ không nhận thông báo đơn từ).
    const facts = await loadOrgFacts(pool as never, tenantId);
    expect(superiorUserIdsOf(facts, staff.employeeId, '2026-12-10')).toEqual([pm.userId]);
    expect(superiorUserIdsOf(facts, staff.employeeId, '2026-12-30')).toContain(lead.userId);
    // Thông báo có hiệu lực tới nhân viên, QLTT, quản lý cũ và người lập (trừ người thao tác).
    const event = (
      await pool.query(`SELECT payload FROM integration_schema.outbox_events WHERE aggregate_id = $1 AND event_type = 'hrm.secondment.updated'`, [
        order.id,
      ])
    ).rows[0]?.payload as { payload: { recipientUserIds: string[] } };
    expect(new Set(event.payload.recipientUserIds)).toEqual(new Set([staff.userId, pm.userId, lead.userId, hr.userId]));
  });

  it('đơn từ duyệt theo NGÀY CỦA ĐƠN: ngày bắt đầu đơn trong khoảng → QLTT; ngoài khoảng → quản lý cũ', async () => {
    const order = await create();
    await complete(order.id, order.procedureInstanceId as string);
    const leaveType = (
      await pool.query(
        `INSERT INTO hrm_schema.leave_types (tenant_id, code, name) VALUES ($1, 'PN', 'Phép năm') RETURNING id`,
        [tenantId],
      ).catch(() => ({ rows: [] as { id: string }[] }))
    ).rows[0]?.id;
    const insertLeave = async (from: string, to: string) =>
      (
        await pool.query(
          `INSERT INTO hrm_schema.leave_requests (tenant_id, employee_id, leave_type_id, from_date, to_date, duration, status, reason)
           VALUES ($1, $2, $3, $4, $5, 1, 'PENDING', 'Nghỉ') RETURNING id`,
          [tenantId, staff.employeeId, leaveType ?? null, from, to],
        )
      ).rows[0].id as string;
    const inside = await insertLeave('2026-12-12', '2026-12-12');
    const before = await insertLeave('2026-12-03', '2026-12-06'); // vắt qua mốc: tính theo ngày bắt đầu
    const facts = await loadOrgFacts(pool as never, tenantId);
    expect(managerUserIdsOf(facts, staff.employeeId, await requestOnDate(pool as never, tenantId, 'leave', inside))).toEqual([pm.userId]);
    expect(managerUserIdsOf(facts, staff.employeeId, await requestOnDate(pool as never, tenantId, 'leave', before))).toEqual([lead.userId]);
  });

  it('sửa ngày sau khi duyệt: không cần duyệt lại, ghi lịch sử, QLTT ở Core cập nhật ngay', async () => {
    const order = await create();
    await complete(order.id, order.procedureInstanceId as string);
    const changed = await changeSecondmentDates(
      pool as never,
      tenantId,
      { userId: hr.userId, name: 'HCNS D' },
      order.id,
      { fromDate: '2026-12-05', toDate: '2027-01-15', reason: 'Dự án kéo dài' },
      deps(),
    );
    expect(changed).toMatchObject({ status: 'EFFECTIVE', toDate: '2027-01-15' });
    expect(started).toHaveLength(1); // không mở hồ sơ duyệt mới
    expect(changed.history?.find((entry) => entry.action === 'DATES_CHANGED')).toMatchObject({
      oldToDate: '2026-12-20',
      newToDate: '2027-01-15',
      note: 'Dự án kéo dài',
      actorName: 'HCNS D',
    });
    expect(await managersOn('2027-01-10')).toEqual([pm.userId]);
    // Kết thúc sớm.
    const ended = await endSecondmentEarly(
      pool as never,
      tenantId,
      { userId: hr.userId, name: 'HCNS D' },
      order.id,
      { endDate: '2026-12-15', reason: 'Xong việc' },
      deps(),
    );
    expect(ended.toDate).toBe('2026-12-15');
    expect(await managersOn('2026-12-16')).toEqual([lead.userId]);
  });

  it('không cho hai lệnh chờ duyệt/có hiệu lực chồng ngày cho cùng nhân viên', async () => {
    await create();
    await expect(create({ fromDate: '2026-12-18', toDate: '2026-12-30' })).rejects.toMatchObject({ status: 409 });
    await expect(create({ fromDate: '2026-12-21', toDate: '2026-12-30' })).resolves.toMatchObject({ status: 'PENDING' });
  });

  it('hồ sơ bị từ chối → lệnh Không duyệt; huỷ lệnh đang chờ → huỷ luôn hồ sơ Quy trình', async () => {
    const rejected = await create();
    await complete(rejected.id, rejected.procedureInstanceId as string, 'rejected');
    expect((await getSecondment(pool as never, tenantId, rejected.id, deps())).status).toBe('REJECTED');
    const pending = await create({ fromDate: '2027-02-01', toDate: '2027-02-10' });
    const result = await cancelSecondment(pool as never, tenantId, { userId: hr.userId, name: 'HCNS D' }, pending.id, { reason: 'Đổi kế hoạch' }, deps());
    expect(result).toMatchObject({ status: 'CANCELLED', cancelReason: 'Đổi kế hoạch' });
    expect(cancelled).toEqual([pending.procedureInstanceId]);
  });

  it('hồ sơ mở lại → lệnh quay về chờ duyệt và gỡ QLTT; huỷ hiệu lực → về nháp', async () => {
    const order = await create();
    await complete(order.id, order.procedureInstanceId as string);
    expect(await managersOn('2026-12-10')).toEqual([pm.userId]);
    await handleSecondmentProcedureEvent(
      pool as never,
      tenantId,
      { type: 'procedure.instance.reopened', payload: { sourceType: 'hrm_secondment', sourceId: order.id, instanceId: order.procedureInstanceId } },
      deps(),
    );
    procedureStatus.set(order.procedureInstanceId as string, 'running');
    expect((await getSecondment(pool as never, tenantId, order.id, deps())).status).toBe('PENDING');
    expect(await managersOn('2026-12-10')).toEqual([lead.userId]);
    await complete(order.id, order.procedureInstanceId as string);
    await handleSecondmentProcedureEvent(
      pool as never,
      tenantId,
      { type: 'procedure.instance.reversed', payload: { sourceType: 'hrm_secondment', sourceId: order.id, instanceId: order.procedureInstanceId } },
      deps(),
    );
    const reversed = await getSecondment(pool as never, tenantId, order.id, deps());
    expect(reversed).toMatchObject({ status: 'DRAFT' });
    expect(reversed.procedureInstanceId).toBeUndefined();
    expect(await managersOn('2026-12-10')).toEqual([lead.userId]);
  });

  it('đối soát khi mở danh sách (không có worker): hồ sơ đã hoàn thành thì lệnh tự có hiệu lực', async () => {
    const order = await create();
    procedureStatus.set(order.procedureInstanceId as string, 'completed');
    const list = await listSecondments(pool as never, tenantId, {}, deps());
    expect(list.find((item) => item.id === order.id)?.status).toBe('EFFECTIVE');
    expect(await managersOn('2026-12-10')).toEqual([pm.userId]);
  });

  it('QLTT không thể là chính nhân viên; quy trình không được phép thì không gửi', async () => {
    await expect(create({ actingManagerUserId: staff.userId })).rejects.toMatchObject({ status: 400 });
    await expect(create({ definitionId: randomUUID() })).rejects.toMatchObject({ status: 400 });
  });

  describe('nhiều dự án liên quan (thông tin lưu trữ)', () => {
    const PA = randomUUID();
    const PB = randomUUID();
    const PC = randomUUID();
    const actor = () => ({ userId: hr.userId, name: 'HCNS D' });

    it('lập lệnh với nhiều dự án: lưu theo thứ tự, bỏ trùng, dự án đầu ở cột cũ, tìm theo nhãn dự án, hồ sơ mở thay liệt kê tất cả', async () => {
      const order = await create({
        projects: [
          { id: PA, label: 'DA-001 - Điện mặt trời' },
          { id: PB, label: 'DA-002 - Trạm biến áp' },
          { id: PA, label: 'trùng' },
        ],
      });
      expect(order.projects).toEqual([
        { id: PA, label: 'DA-001 - Điện mặt trời' },
        { id: PB, label: 'DA-002 - Trạm biến áp' },
      ]);
      expect(order.projectId).toBe(PA);
      expect(order.projectLabel).toBe('DA-001 - Điện mặt trời');
      const legacy = (await pool.query(`SELECT project_id, project_label FROM hrm_schema.secondment_orders WHERE id = $1`, [order.id])).rows[0];
      expect(legacy).toMatchObject({ project_id: PA, project_label: 'DA-001 - Điện mặt trời' });
      const items = (started[0]['sourceSummary'] as { items: { label: string; value: string }[] }).items;
      expect(items.find((item) => item.label === 'Dự án liên quan')?.value).toBe('DA-001 - Điện mặt trời; DA-002 - Trạm biến áp');
      // Tìm theo nhãn của dự án KHÔNG phải dự án đầu.
      const found = await listSecondments(pool as never, tenantId, { q: 'trạm biến áp' }, deps());
      expect(found.map((row) => row.id)).toEqual([order.id]);
      expect(await listSecondments(pool as never, tenantId, { q: 'không có dự án này' }, deps())).toEqual([]);
    });

    it('không bắt buộc: lệnh không có dự án cho mảng rỗng; id sai và quá 20 dự án bị từ chối', async () => {
      const none = await create();
      expect(none.projects).toEqual([]);
      expect(none.projectId).toBeUndefined();
      await expect(create({ fromDate: '2027-01-05', toDate: '2027-01-06', projects: [{ id: 'sai', label: 'x' }] })).rejects.toMatchObject({ status: 400 });
      const many = Array.from({ length: 21 }, () => ({ id: randomUUID(), label: 'DA' }));
      await expect(create({ fromDate: '2027-01-05', toDate: '2027-01-06', projects: many })).rejects.toMatchObject({ status: 400 });
    });

    it('đổi dự án liên quan sau khi duyệt: không cần duyệt lại, không đổi trạng thái / QLTT / người duyệt, ghi lịch sử, không báo ai', async () => {
      const order = await create({ projects: [{ id: PA, label: 'DA-001' }] });
      await complete(order.id, order.procedureInstanceId as string);
      const before = (await pool.query(`SELECT count(*)::int AS n FROM integration_schema.outbox_events`)).rows[0].n as number;
      const changed = await changeSecondmentProjects(
        pool as never,
        tenantId,
        actor(),
        order.id,
        { projects: [{ id: PB, label: 'DA-002' }, { id: PC, label: 'DA-003' }, { id: PA, label: 'DA-001' }], reason: 'Bổ sung dự án' },
        deps(),
      );
      expect(changed.status).toBe('EFFECTIVE');
      expect(changed.projects?.map((p) => p.id)).toEqual([PB, PC, PA]);
      expect(changed.projectId).toBe(PB);
      expect((await managersOn('2026-12-10'))).toEqual([pm.userId]);
      const entry = changed.history?.find((item) => item.action === 'PROJECTS_CHANGED');
      expect(entry?.note).toContain('DA-001 → DA-002; DA-003; DA-001');
      expect(entry?.note).toContain('Bổ sung dự án');
      expect(entry?.actorName).toBe('HCNS D');
      expect((await pool.query(`SELECT count(*)::int AS n FROM integration_schema.outbox_events`)).rows[0].n).toBe(before);
      // Không đổi gì thì không ghi thêm lịch sử.
      const again = await changeSecondmentProjects(pool as never, tenantId, actor(), order.id, { projects: changed.projects }, deps());
      expect(again.history?.filter((item) => item.action === 'PROJECTS_CHANGED')).toHaveLength(1);
      // Xoá hết dự án.
      const cleared = await changeSecondmentProjects(pool as never, tenantId, actor(), order.id, { projects: [] }, deps());
      expect(cleared.projects).toEqual([]);
      expect(cleared.projectId).toBeUndefined();
      // Cả lệnh đã huỷ vẫn sửa được (chỉ là thông tin lưu trữ).
      await cancelSecondment(pool as never, tenantId, actor(), order.id, { reason: 'Nhầm' }, deps());
      const afterCancel = await changeSecondmentProjects(pool as never, tenantId, actor(), order.id, { projects: [{ id: PA, label: 'DA-001' }] }, deps());
      expect(afterCancel.status).toBe('CANCELLED');
      expect(afterCancel.projects).toHaveLength(1);
      await expect(changeSecondmentProjects(pool as never, tenantId, actor(), randomUUID(), { projects: [] }, deps())).rejects.toMatchObject({ status: 404 });
    });

    it('tenant chưa chạy migration 0096 (chưa có cột projects): danh sách và lập lệnh vẫn chạy (lùi về dự án đầu), đổi danh sách báo 503', async () => {
      await pool.query(`ALTER TABLE hrm_schema.secondment_orders DROP COLUMN projects`);
      resetSecondmentProjectsProbe();
      try {
        const legacy = await create({ projects: [{ id: PA, label: 'DA-001' }, { id: PB, label: 'DA-002' }] });
        expect(legacy.projects).toEqual([{ id: PA, label: 'DA-001' }]);
        const list = await listSecondments(pool as never, tenantId, {}, deps());
        expect(list).toHaveLength(1);
        expect(list[0].projects).toEqual([{ id: PA, label: 'DA-001' }]);
        expect((await listSecondments(pool as never, tenantId, { q: 'da-001' }, deps())).map((row) => row.id)).toEqual([legacy.id]);
        await expect(
          changeSecondmentProjects(pool as never, tenantId, actor(), legacy.id, { projects: [{ id: PB, label: 'DA-002' }] }, deps()),
        ).rejects.toMatchObject({ status: 503 });
      } finally {
        const sql = await readFile(resolve(process.cwd(), '../../../migrations/tenant/hrm/0096-hrm-secondment-projects.sql'), 'utf8');
        await pool.query(`BEGIN;\n${sql}\nCOMMIT;`);
        resetSecondmentProjectsProbe();
      }
    });

    it('migration 0096 chép dự án cũ (một dự án) sang projects và chạy lại không đổi gì', async () => {
      const order = await create({ projects: [{ id: PA, label: 'DA-001' }] });
      await pool.query(`UPDATE hrm_schema.secondment_orders SET projects = '[]'::jsonb WHERE id = $1`, [order.id]);
      const sql = await readFile(resolve(process.cwd(), '../../../migrations/tenant/hrm/0096-hrm-secondment-projects.sql'), 'utf8');
      for (let i = 0; i < 2; i += 1) await pool.query(`BEGIN;\n${sql}\nCOMMIT;`);
      const row = (await pool.query(`SELECT projects FROM hrm_schema.secondment_orders WHERE id = $1`, [order.id])).rows[0];
      expect(row.projects).toEqual([{ id: PA, label: 'DA-001' }]);
    });
  });

  it('lệnh lập muộn, ngày bắt đầu trong quá khứ: đơn đã duyệt giữ nguyên; đơn đang chờ trong khoảng chuyển sang QLTT và QLTT được báo', async () => {
    const leaveType = (
      await pool.query(`INSERT INTO hrm_schema.leave_types (tenant_id, code, name) VALUES ($1, 'PN2', 'Phép năm') RETURNING id`, [tenantId])
    ).rows[0].id as string;
    const leave = async (day: string, status: string) =>
      (
        await pool.query(
          `INSERT INTO hrm_schema.leave_requests (tenant_id, employee_id, leave_type_id, from_date, to_date, duration, status, reason)
           VALUES ($1, $2, $3, $4, $4, 1, $5, 'Nghỉ') RETURNING id`,
          [tenantId, staff.employeeId, leaveType, day, status],
        )
      ).rows[0].id as string;
    const approved = await leave('2026-11-01', 'APPROVED');
    const pending = await leave('2026-11-02', 'PENDING');
    const outside = await leave('2026-11-10', 'PENDING');
    // Nhân sự lập ngày 03/11 cho khoảng 01/11 → 05/11.
    const order = await create({ fromDate: '2026-11-01', toDate: '2026-11-05' });
    await complete(order.id, order.procedureInstanceId as string);
    const facts = await loadOrgFacts(pool as never, tenantId);
    const managerFor = async (id: string) => managerUserIdsOf(facts, staff.employeeId, await requestOnDate(pool as never, tenantId, 'leave', id));
    expect(await managerFor(pending)).toEqual([pm.userId]);
    expect(await managerFor(outside)).toEqual([lead.userId]);
    // Đơn đã duyệt không bị đổi gì.
    const kept = (await pool.query(`SELECT status, updated_at FROM hrm_schema.leave_requests WHERE id = $1`, [approved])).rows[0];
    expect(kept.status).toBe('APPROVED');
    // QLTT được báo đúng 1 đơn chờ vừa chuyển sang; quản lý cũ không nằm trong người nhận.
    const moved = (
      await pool.query(
        `SELECT payload FROM integration_schema.outbox_events WHERE aggregate_id = $1 AND payload->'payload'->>'title' = 'Đơn chờ duyệt chuyển sang bạn'`,
        [order.id],
      )
    ).rows.map((row) => row.payload.payload as { recipientUserIds: string[]; summary: string });
    expect(moved).toHaveLength(1);
    expect(moved[0].recipientUserIds).toEqual([pm.userId]);
    expect(moved[0].summary).toContain('1 đơn');
    // Huỷ lệnh: đơn đang chờ tự quay lại quản lý cũ.
    await cancelSecondment(pool as never, tenantId, { userId: hr.userId, name: 'HCNS D' }, order.id, { reason: 'Nhầm' }, deps());
    expect(managerUserIdsOf(await loadOrgFacts(pool as never, tenantId), staff.employeeId, '2026-11-02')).toEqual([lead.userId]);
  });
});
