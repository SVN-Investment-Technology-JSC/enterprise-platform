import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createPostgresPool } from '@enterprise-platform/adapter-database';
import { BadRequestException, ConflictException } from '@nestjs/common';
import type { Request } from 'express';
import { HrmRequestTypeController } from '../presentation/hrm-request-type.controller';
import { createCustomRequest, transitionCustomRequest } from './hrm-custom-request';
import { DEFAULT_REMOTE_REASONS, DEFAULT_REMOTE_TYPE } from './hrm-request-types';
import { resolveRequestTime } from './hrm-request-time';
import { loadBoard } from './hrm-timesheet-board';
import { hrmTransaction } from './hrm-transaction';

jest.mock('./hrm-context.service.js', () => ({ HrmContextService: class {} }));

const integration = process.env.HRM_TEST_ADMIN_URL ? describe : describe.skip;
const TODAY = '2026-12-01';
const MIGRATION = 'tenant/hrm/0094-hrm-remote-work-request-type.sql';

async function registeredMigrations(): Promise<string[]> {
  const source = await readFile(
    resolve(process.cwd(), '../../../packages/platform/entitlement/src/lib/tenant-migrations.ts'),
    'utf8',
  );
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

integration('Làm việc từ xa (ON) trên PostgreSQL', () => {
  const databaseName = 'hrm_test_' + randomUUID().replace(/-/g, '');
  const actor = randomUUID();
  const req = { headers: {} } as Request;
  let admin: ReturnType<typeof createPostgresPool>;
  let pool: ReturnType<typeof createPostgresPool>;
  let controller: HrmRequestTypeController;
  let migrationSql: string;
  // Mỗi test một tenant riêng để dữ liệu không đụng nhau.
  let tenantId: string;
  let employeeId: string;
  let shiftId: string;

  const tx = <T>(work: Parameters<typeof hrmTransaction<T>>[1]) => hrmTransaction(pool, work);
  const q = async (sql: string, params: unknown[] = []) => (await pool.query(sql, params)).rows;
  const runMigration = () => pool.query(`BEGIN;\n${migrationSql}\nCOMMIT;`);

  const newTenantWithEmployee = async () => {
    tenantId = randomUUID();
    const userId = randomUUID();
    await pool.query(
      `INSERT INTO core_schema.users (id,username,full_name,email,password_hash) VALUES ($1,$2,$2,$3,'x')`,
      [userId, `u-${userId.slice(0, 8)}`, `${userId}@t.local`],
    );
    employeeId = randomUUID();
    await pool.query(
      `INSERT INTO core_schema.employees (id,tenant_id,user_id,full_name,work_email) VALUES ($1,$2,$3,'NV Thử',$4)`,
      [employeeId, tenantId, userId, `${userId}@t.local`],
    );
    await pool.query(
      `INSERT INTO hrm_schema.employee_profiles (employee_id,tenant_id,employee_code,join_date) VALUES ($1,$2,$3,'2020-01-01')`,
      [employeeId, tenantId, 'NV' + userId.slice(0, 6)],
    );
    shiftId = (
      await q(
        `INSERT INTO hrm_schema.shift_definitions (tenant_id,code,name,start_time,end_time,break_start_time,break_end_time,break_minutes) VALUES ($1,'HC','Hành chính','08:00','17:00','12:00','13:00',60) RETURNING id`,
        [tenantId],
      )
    )[0].id as string;
  };
  /** Lịch làm việc: thứ Hai đến thứ Sáu 07-11/09/2026 là ca hành chính, 12-13/09 là ngày nghỉ. */
  const schedule = async () => {
    for (const [date, type] of [
      ['2026-09-07', 'SHIFT'], ['2026-09-08', 'SHIFT'], ['2026-09-09', 'SHIFT'], ['2026-09-10', 'SHIFT'], ['2026-09-11', 'SHIFT'],
      ['2026-09-12', 'OFF'], ['2026-09-13', 'OFF'],
    ] as const)
      await pool.query(
        `INSERT INTO hrm_schema.employee_work_days (tenant_id,employee_id,work_date,day_type,shift_id,source,status)
         VALUES ($1,$2,$3,$4,$5,'TEMPLATE','ACTIVE')`,
        [tenantId, employeeId, date, type, type === 'SHIFT' ? shiftId : null],
      );
  };
  /** Loại REMOTE mặc định của tenant (tạo qua API quản trị: tenant mới được ensureSystemRequestTypes tạo sẵn). */
  const remoteType = async () => {
    const list = await controller.listForManage(req);
    return list.data.find((t) => t.code === 'REMOTE')!;
  };
  const reasonId = async (name: string) =>
    (await q(`SELECT id FROM hrm_schema.request_reasons WHERE tenant_id=$1 AND kind='REMOTE' AND name=$2`, [tenantId, name]))[0]
      .id as string;
  const submit = async (typeId: string, fromAt: string, toAt: string, extra: Record<string, unknown> = {}) =>
    tx(async (db) =>
      createCustomRequest(db, tenantId, actor, {
        employeeId,
        typeId,
        fromAt,
        toAt,
        reasonId: await reasonId('Công việc cần tập trung'),
        fields: { work_location: 'Tại nhà' },
        ...extra,
      } as never),
    );
  /** Đơn nhiều ngày theo giờ hành chính: từ 08:00 ngày đầu đến 17:00 ngày cuối (như nhập từ ... đến ... ở form đơn). */
  const submitDays = (typeId: string, fromDate: string, toDate: string, extra: Record<string, unknown> = {}) =>
    submit(typeId, `${fromDate}T08:00`, `${toDate}T17:00`, extra);
  const decide = (id: string, target: 'APPROVED' | 'REJECTED' | 'CANCELLED') =>
    tx((db) => transitionCustomRequest(db, tenantId, actor, id, target));
  const board = async () =>
    (await tx((db) => loadBoard(db, tenantId, { from: '2026-09-07', to: '2026-09-13', employeeIds: [employeeId], today: TODAY })))
      .employees[0]!.days;

  beforeAll(async () => {
    const url = new URL(process.env.HRM_TEST_ADMIN_URL!);
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Only local disposable PostgreSQL is allowed');
    admin = createPostgresPool(url.toString());
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    url.pathname = '/' + databaseName;
    pool = createPostgresPool(url.toString());
    for (const path of await registeredMigrations())
      await pool.query(`BEGIN;\n${await readFile(resolve(process.cwd(), '../../../migrations', path), 'utf8')}\nCOMMIT;`);
    migrationSql = await readFile(resolve(process.cwd(), '../../../migrations', MIGRATION), 'utf8');
    controller = Object.create(HrmRequestTypeController.prototype) as HrmRequestTypeController;
    Object.assign(controller, {
      ctx: {
        getContext: async () => ({
          pool,
          tenantId,
          principal: { userId: actor, permissions: ['hrm.read', 'hrm.leave.manage'] },
        }),
      },
    });
  }, 120_000);

  beforeEach(newTenantWithEmployee);

  afterAll(async () => {
    await pool?.end();
    if (admin) {
      if (!/^hrm_test_[a-f0-9]{32}$/.test(databaseName)) throw new Error('Invalid test database');
      await admin.query(`DROP DATABASE IF EXISTS "${databaseName}"`);
      await admin.end();
    }
  }, 60_000);

  it('migration 0094 seed loại REMOTE và lý do cho tenant đã có; chạy lại không tạo trùng; loại đã xoá mềm không sống lại', async () => {
    // Tenant "cũ": có dữ liệu HRM (loại nghỉ) trước khi migration chạy.
    await pool.query(`INSERT INTO hrm_schema.leave_types (tenant_id,code,name,paid) VALUES ($1,'AL','Phép năm',true)`, [tenantId]);
    await runMigration();
    await runMigration();
    const types = await q(`SELECT * FROM hrm_schema.request_reason_categories WHERE tenant_id=$1 AND upper(code)='REMOTE'`, [tenantId]);
    expect(types).toHaveLength(1);
    expect(types[0]).toMatchObject({
      name: DEFAULT_REMOTE_TYPE.name,
      engine: 'GENERIC',
      time_mode: 'RANGE_DATETIME',
      description: null,
      is_system: false,
      active: true,
      is_remote: true,
      sort_order: DEFAULT_REMOTE_TYPE.sortOrder,
    });
    expect(types[0].fields).toEqual(DEFAULT_REMOTE_TYPE.fields);
    const reasons = await q(`SELECT code, name, requires_description, sort_order FROM hrm_schema.request_reasons WHERE tenant_id=$1 AND kind='REMOTE' ORDER BY sort_order`, [tenantId]);
    expect(reasons.map((r) => r.name)).toEqual(DEFAULT_REMOTE_REASONS.map((r) => r.name));
    expect(reasons.find((r) => r.name === 'Khác')!.requires_description).toBe(true);

    // Quản trị xoá mềm loại và lý do: chạy lại migration không làm chúng sống lại.
    await pool.query(`UPDATE hrm_schema.request_reason_categories SET deleted_at=now(), active=false WHERE tenant_id=$1 AND upper(code)='REMOTE'`, [tenantId]);
    await pool.query(`UPDATE hrm_schema.request_reasons SET deleted_at=now(), active=false WHERE tenant_id=$1 AND kind='REMOTE'`, [tenantId]);
    await runMigration();
    expect((await q(`SELECT count(*)::int n FROM hrm_schema.request_reason_categories WHERE tenant_id=$1 AND upper(code)='REMOTE' AND deleted_at IS NULL`, [tenantId]))[0].n).toBe(0);
    expect((await q(`SELECT count(*)::int n FROM hrm_schema.request_reasons WHERE tenant_id=$1 AND kind='REMOTE' AND deleted_at IS NULL`, [tenantId]))[0].n).toBe(0);
  });

  it('migration 0094 bỏ qua tenant đã tự tạo loại cùng tên; ràng buộc chặn cờ trên loại không hợp lệ', async () => {
    await pool.query(`INSERT INTO hrm_schema.leave_types (tenant_id,code,name,paid) VALUES ($1,'AL','Phép năm',true)`, [tenantId]);
    await pool.query(
      `INSERT INTO hrm_schema.request_reason_categories (tenant_id,code,name,engine,time_mode) VALUES ($1,'WFH','LÀM VIỆC TỪ XA','GENERIC','DATE_RANGE')`,
      [tenantId],
    );
    await runMigration();
    expect((await q(`SELECT code, is_remote FROM hrm_schema.request_reason_categories WHERE tenant_id=$1`, [tenantId]))).toEqual([
      { code: 'WFH', is_remote: false },
    ]);
    await expect(
      pool.query(`UPDATE hrm_schema.request_reason_categories SET is_remote=true, time_mode='NONE' WHERE tenant_id=$1`, [tenantId]),
    ).rejects.toThrow(/request_reason_categories_remote_check/);
    await expect(
      pool.query(
        `INSERT INTO hrm_schema.request_reason_categories (tenant_id,code,name,engine,time_mode,is_system,is_remote) VALUES ($1,'LEAVE','Nghỉ phép','LEAVE','RANGE_DATETIME',true,true)`,
        [tenantId],
      ),
    ).rejects.toThrow(/request_reason_categories_remote_check/);
  });

  it('tenant mới: đọc danh mục loại đơn tự tạo REMOTE kèm lý do mặc định, chỉ một lần', async () => {
    const first = await remoteType();
    expect(first).toMatchObject({ name: 'Làm việc từ xa', engine: 'GENERIC', kind: 'custom', timeMode: 'RANGE_DATETIME', description: null, isRemote: true, isSystem: false, active: true });
    expect(first.fields).toEqual(DEFAULT_REMOTE_TYPE.fields);
    await controller.listForManage(req);
    expect((await controller.listForManage(req)).data.filter((t) => t.code === 'REMOTE')).toHaveLength(1);
    expect((await q(`SELECT count(*)::int n FROM hrm_schema.request_reasons WHERE tenant_id=$1 AND kind='REMOTE'`, [tenantId]))[0].n).toBe(DEFAULT_REMOTE_REASONS.length);
  });

  it('API loại đơn: bật cờ cho loại GENERIC có thời gian (theo ngày giờ, theo ngày, một ngày); từ chối khi không có thời gian và với loại hệ thống', async () => {
    const created = await controller.create(req, { name: 'Trực online', timeMode: 'SINGLE_DATE', isRemote: true });
    expect(created.data.isRemote).toBe(true);
    await expect(controller.create(req, { name: 'Trực không ngày', timeMode: 'NONE', isRemote: true })).rejects.toBeInstanceOf(BadRequestException);
    // Mặc định (không nêu timeMode) là từ ... đến ... (RANGE_DATETIME): hợp lệ.
    expect((await controller.create(req, { name: 'Trực theo giờ', isRemote: true })).data).toMatchObject({ isRemote: true, timeMode: 'RANGE_DATETIME' });
    const plain = await controller.create(req, { name: 'Đề xuất khác', timeMode: 'DATE_RANGE' });
    expect(plain.data.isRemote).toBe(false);
    const on = await controller.update(req, plain.data.id, { isRemote: true, expectedUpdatedAt: plain.data.updatedAt });
    expect(on.data.isRemote).toBe(true);
    // Đổi cách nhập sang theo ngày giờ khi cờ đang bật: hợp lệ; đổi sang không có thời gian: không hợp lệ.
    const hourly = await controller.update(req, plain.data.id, { timeMode: 'RANGE_DATETIME', expectedUpdatedAt: on.data.updatedAt });
    expect(hourly.data).toMatchObject({ isRemote: true, timeMode: 'RANGE_DATETIME' });
    await expect(controller.update(req, plain.data.id, { timeMode: 'NONE', expectedUpdatedAt: hourly.data.updatedAt })).rejects.toBeInstanceOf(BadRequestException);
    const off = await controller.update(req, plain.data.id, { isRemote: false, timeMode: 'NONE', expectedUpdatedAt: hourly.data.updatedAt });
    expect(off.data).toMatchObject({ isRemote: false, timeMode: 'NONE' });
    const system = (await controller.listForManage(req)).data.find((t) => t.code === 'LEAVE')!;
    await expect(controller.update(req, system.id, { isRemote: true, expectedUpdatedAt: system.updatedAt })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('tạo đơn remote: chờ duyệt chưa ra cờ; duyệt xong ngày làm việc có cờ remote, ngày nghỉ tuần thì không', async () => {
    await schedule();
    const type = await remoteType();
    // Lý do bắt buộc (loại có danh mục lý do) và trường "Địa điểm làm việc" bắt buộc.
    await expect(submitDays(type.id, '2026-09-07', '2026-09-09', { reasonId: undefined })).rejects.toBeInstanceOf(BadRequestException);
    await expect(submitDays(type.id, '2026-09-07', '2026-09-09', { fields: {} })).rejects.toBeInstanceOf(BadRequestException);
    const created = await submitDays(type.id, '2026-09-09', '2026-09-13', { description: 'Làm việc tại nhà' });
    expect(created).toMatchObject({ status: 'PENDING', type_code: 'REMOTE', reason_name: 'Công việc cần tập trung' });

    let days = await board();
    expect(days['2026-09-09'].requests).toEqual([expect.objectContaining({ kind: 'CUSTOM', status: 'PENDING', label: 'Làm việc từ xa', remote: true })]);
    for (const d of Object.values(days)) expect(d.remote).toBeUndefined();

    await decide(created.id, 'APPROVED');
    days = await board();
    for (const date of ['2026-09-09', '2026-09-10', '2026-09-11']) {
      expect(days[date]).toMatchObject({ kind: 'WORK', remote: true, remoteShare: 1 });
      expect(days[date].requests?.[0]).toMatchObject({ status: 'APPROVED', remote: true });
    }
    expect(days['2026-09-12']).toMatchObject({ kind: 'OFF' });
    expect(days['2026-09-12'].remote).toBeUndefined();
    expect(days['2026-09-13'].remote).toBeUndefined();
    expect(days['2026-09-08'].remote).toBeUndefined();

    // Từ chối / huỷ thì không có cờ.
    const other = await submitDays(type.id, '2026-09-07', '2026-09-08');
    await decide(other.id, 'REJECTED');
    expect((await board())['2026-09-07'].remote).toBeUndefined();
  });

  it('chặn trùng: hai đơn remote chồng ngày (chờ duyệt hoặc đã duyệt), trùng nghỉ phép hoặc công tác; đơn đã huỷ và loại tuỳ chỉnh thường không chặn', async () => {
    await schedule();
    const type = await remoteType();
    const first = await submitDays(type.id, '2026-09-08', '2026-09-09');
    await expect(submitDays(type.id, '2026-09-09', '2026-09-10')).rejects.toThrow(/trùng thời gian.*không được chồng giờ/);
    await expect(submitDays(type.id, '2026-09-07', '2026-09-08')).rejects.toBeInstanceOf(ConflictException);
    await decide(first.id, 'APPROVED');
    await expect(submitDays(type.id, '2026-09-09', '2026-09-09')).rejects.toThrow(/đã duyệt/);
    // Ngày liền kề không trùng.
    const next = await submitDays(type.id, '2026-09-10', '2026-09-11');
    await decide(next.id, 'CANCELLED');
    await submitDays(type.id, '2026-09-10', '2026-09-10'); // đơn đã huỷ không chặn

    // Loại tuỳ chỉnh thường (không cờ remote) trùng ngày không bị chặn và không làm ra cờ.
    const plain = await controller.create(req, { name: 'Xin việc khác', timeMode: 'DATE_RANGE' });
    await tx((db) => createCustomRequest(db, tenantId, actor, { employeeId, typeId: plain.data.id, fromAt: '2026-09-08', toAt: '2026-09-09' } as never));

    // Nghỉ phép / công tác chờ duyệt hoặc đã duyệt: chặn đơn remote.
    const typeLeave = (await q(`INSERT INTO hrm_schema.leave_types (tenant_id,code,name,paid) VALUES ($1,'AL','Phép năm',true) RETURNING id`, [tenantId]))[0].id;
    await pool.query(
      `INSERT INTO hrm_schema.leave_requests (tenant_id,employee_id,leave_type_id,from_date,to_date,duration,reason,status) VALUES ($1,$2,$3,'2026-09-11','2026-09-11',1,'Nghỉ phép','APPROVED')`,
      [tenantId, employeeId, typeLeave],
    );
    await expect(submitDays(type.id, '2026-09-11', '2026-09-11')).rejects.toThrow(/nghỉ phép đã duyệt.*11\/09\/2026/);
    await pool.query(
      `INSERT INTO hrm_schema.business_trip_requests (tenant_id,employee_id,from_date,to_date,days_count,destination,reason,status) VALUES ($1,$2,'2026-09-07','2026-09-07',1,'Hà Nội','Công tác','PENDING')`,
      [tenantId, employeeId],
    );
    await expect(submitDays(type.id, '2026-09-07', '2026-09-07')).rejects.toThrow(/công tác đang chờ duyệt/);
  });

  it('nghỉ phép duyệt sau (đơn remote đã có) thì bảng công có cả leave và remote để báo cáo cho nghỉ phép thắng ON', async () => {
    await schedule();
    const type = await remoteType();
    const remote = await submitDays(type.id, '2026-09-08', '2026-09-08');
    await decide(remote.id, 'APPROVED');
    const typeLeave = (await q(`INSERT INTO hrm_schema.leave_types (tenant_id,code,name,paid) VALUES ($1,'AL','Phép năm',true) RETURNING id`, [tenantId]))[0].id;
    const leaveId = (
      await q(
        `INSERT INTO hrm_schema.leave_requests (tenant_id,employee_id,leave_type_id,from_date,to_date,duration,reason,status) VALUES ($1,$2,$3,'2026-09-08','2026-09-08',1,'Nghỉ phép','APPROVED') RETURNING id`,
        [tenantId, employeeId, typeLeave],
      )
    )[0].id;
    await pool.query(`INSERT INTO hrm_schema.leave_request_days (request_id,tenant_id,work_date,quantity,paid_minutes) VALUES ($1,$2,'2026-09-08',1,480)`, [leaveId, tenantId]);
    const day = (await board())['2026-09-08'];
    expect(day.remote).toBe(true);
    expect(day.remoteShare).toBe(1);
    expect(day.leave).toMatchObject({ paid: true, days: 1 });
    expect(day.status).toBe('PAID_LEAVE');
  });

  it('đơn theo giờ: một ngày giờ hành chính (08:00-17:00) đánh dấu đúng ngày đó, hiện từ ... đến ... của đơn', async () => {
    await schedule();
    const type = await remoteType();
    const created = await submit(type.id, '2026-09-09T08:00', '2026-09-09T17:00');
    expect(created).toMatchObject({ status: 'PENDING', duration_minutes: 540 });
    await decide(created.id, 'APPROVED');
    const days = await board();
    expect(days['2026-09-09']).toMatchObject({ kind: 'WORK', remote: true, remoteShare: 1 });
    expect(days['2026-09-09'].requests).toEqual([expect.objectContaining({ status: 'APPROVED', remote: true, fromAt: expect.any(String), toAt: expect.any(String) })]);
    expect(Date.parse(days['2026-09-09'].requests![0].toAt!) - Date.parse(days['2026-09-09'].requests![0].fromAt!)).toBe(540 * 60000);
    for (const date of ['2026-09-07', '2026-09-08', '2026-09-10', '2026-09-11']) expect(days[date].remote).toBeUndefined();
  });

  it('đơn nhiều ngày theo giờ: mọi ngày chạm tới (kể cả ngày đầu/cuối chỉ một phần) có cờ remote, ngày nghỉ tuần thì không; kết thúc đúng 00:00 không lan sang ngày sau', async () => {
    await schedule();
    const type = await remoteType();
    // Đến 00:00 thứ Tư: chỉ thứ Hai và thứ Ba, không tính thứ Tư.
    const untilMidnight = await submit(type.id, '2026-09-07T08:00', '2026-09-09T00:00');
    await decide(untilMidnight.id, 'APPROVED');
    // Từ 14:00 thứ Tư đến 10:00 thứ Sáu: ba ngày làm việc đều bị chạm.
    const multi = await submit(type.id, '2026-09-09T14:00', '2026-09-11T10:00');
    await decide(multi.id, 'APPROVED');
    const days = await board();
    expect(days['2026-09-07']).toMatchObject({ remote: true, remoteShare: 1 });
    expect(days['2026-09-08']).toMatchObject({ remote: true, remoteShare: 1 });
    for (const date of ['2026-09-09', '2026-09-10', '2026-09-11']) expect(days[date]).toMatchObject({ kind: 'WORK', remote: true });
    // Ngày đầu (từ 14:00) và ngày cuối (đến 10:00) chỉ một phần ca: nửa ngày; ngày giữa cả ngày.
    expect(days['2026-09-09'].remoteShare).toBe(0.5);
    expect(days['2026-09-10'].remoteShare).toBe(1);
    expect(days['2026-09-11'].remoteShare).toBe(0.5);
    expect(days['2026-09-12'].remote).toBeUndefined();
    expect(days['2026-09-13'].remote).toBeUndefined();
    // Ngày 09/09 chỉ do đơn thứ hai (từ 14:00) làm ra cờ: đơn thứ nhất kết thúc đúng 00:00 không lan sang.
    expect(days['2026-09-09'].requests).toHaveLength(1);
  });

  it('đơn nửa ngày theo ca 08:00-17:00 nghỉ trưa 12:00-13:00: sáng (08:00-12:00) và chiều (13:00-17:00) đều là 0.5; sáng + chiều hai đơn là cả ngày', async () => {
    await schedule();
    const type = await remoteType();
    const morning = await submit(type.id, '2026-09-10T08:00', '2026-09-10T12:00');
    expect(morning.duration_minutes).toBe(240);
    await decide(morning.id, 'APPROVED');
    const afternoon = await submit(type.id, '2026-09-09T13:00', '2026-09-09T17:00');
    await decide(afternoon.id, 'APPROVED');
    // Ngày 08/09: sáng và chiều ở hai đơn riêng cùng ngày (không chồng giờ) cộng thành cả ngày.
    for (const [from, to] of [['08:00', '12:00'], ['13:00', '17:00']] as const)
      await decide((await submit(type.id, `2026-09-08T${from}`, `2026-09-08T${to}`)).id, 'APPROVED');
    // Đơn ngoài giờ ca (17:30-20:00) và đơn rơi đúng giờ nghỉ trưa không tạo phần remote.
    await decide((await submit(type.id, '2026-09-11T17:30', '2026-09-11T20:00')).id, 'APPROVED');
    await decide((await submit(type.id, '2026-09-07T12:00', '2026-09-07T13:00')).id, 'APPROVED');
    const days = await board();
    expect(days['2026-09-10']).toMatchObject({ kind: 'WORK', remote: true, remoteShare: 0.5 });
    expect(days['2026-09-10'].requests?.[0]).toMatchObject({ status: 'APPROVED', remote: true });
    expect(days['2026-09-09']).toMatchObject({ remote: true, remoteShare: 0.5 });
    expect(days['2026-09-08']).toMatchObject({ remote: true, remoteShare: 1 });
    expect(days['2026-09-11'].remote).toBeUndefined();
    expect(days['2026-09-11'].remoteShare).toBeUndefined();
    expect(days['2026-09-07'].remote).toBeUndefined();
  });

  it('số ngày xem trước của đơn (cùng hàm tính theo ca) khớp phần ngày board ghi ON / ON/2; ngày nghỉ tuần không tính', async () => {
    await schedule();
    const type = await remoteType();
    // Thứ Tư 13:00 đến thứ Sáu 17:00: 09/09 chiều (0.5), 10/09 và 11/09 cả ngày (1 + 1).
    const range = ['2026-09-09T13:00', '2026-09-11T17:00'] as const;
    const preview = await tx((db) => resolveRequestTime(db, tenantId, employeeId, range[0], range[1], 'DAYS', 'REMOTE'));
    expect(preview.result.totalDays).toBe(2.5);
    expect(preview.result.totalMinutes).toBe(240 + 480 + 480);
    expect(preview.result.errors).toEqual([]);
    const weekend = await tx((db) => resolveRequestTime(db, tenantId, employeeId, '2026-09-11T13:00', '2026-09-14T00:00', 'DAYS', 'REMOTE'));
    expect(weekend.result.totalDays).toBe(0.5);
    expect(weekend.result.warnings.join(' ')).toContain('2026-09-12');
    // Đơn thật tạo xong, duyệt xong: board cộng phần ngày đúng bằng số xem trước.
    await decide((await submit(type.id, range[0], range[1])).id, 'APPROVED');
    const days = await board();
    const total = Object.values(days).reduce((n, d) => n + (d.remoteShare ?? 0), 0);
    expect(total).toBe(preview.result.totalDays);
    expect(days['2026-09-12'].remoteShare).toBeUndefined();
  });

  it('chống trùng theo giờ: chồng giờ bị chặn; liền kề hoặc cùng ngày khác giờ được phép; đơn đã huỷ không chặn', async () => {
    await schedule();
    const type = await remoteType();
    const morning = await submit(type.id, '2026-09-09T08:00', '2026-09-09T12:00');
    await expect(submit(type.id, '2026-09-09T11:00', '2026-09-09T15:00')).rejects.toThrow(/đang chờ duyệt.*trùng thời gian/);
    await expect(submit(type.id, '2026-09-08T17:00', '2026-09-09T09:00')).rejects.toBeInstanceOf(ConflictException);
    await expect(submit(type.id, '2026-09-09T09:00', '2026-09-09T10:00')).rejects.toBeInstanceOf(ConflictException);
    // Đầu mút khoảng [từ, đến): đơn sau bắt đầu đúng lúc đơn trước kết thúc thì không chồng.
    const afternoon = await submit(type.id, '2026-09-09T12:00', '2026-09-09T17:00');
    await decide(morning.id, 'APPROVED');
    await expect(submit(type.id, '2026-09-09T08:00', '2026-09-09T13:00')).rejects.toThrow(/đã duyệt/);
    await decide(afternoon.id, 'CANCELLED');
    await submit(type.id, '2026-09-09T12:00', '2026-09-09T17:00'); // đơn đã huỷ không chặn
    // Sáng đã duyệt, chiều mới chờ duyệt: board chỉ tính phần đã duyệt (nửa ngày).
    expect((await board())['2026-09-09']).toMatchObject({ remote: true, remoteShare: 0.5 });
  });

  it('chống trùng nghỉ phép nửa ngày: đơn remote theo giờ cùng ngày với nghỉ phép bị chặn (so sánh theo ngày)', async () => {
    await schedule();
    const type = await remoteType();
    const typeLeave = (await q(`INSERT INTO hrm_schema.leave_types (tenant_id,code,name,paid) VALUES ($1,'AL','Phép năm',true) RETURNING id`, [tenantId]))[0].id;
    await pool.query(
      `INSERT INTO hrm_schema.leave_requests (tenant_id,employee_id,leave_type_id,from_date,to_date,duration,reason,status) VALUES ($1,$2,$3,'2026-09-10','2026-09-10',0.5,'Nghỉ nửa ngày','APPROVED')`,
      [tenantId, employeeId, typeLeave],
    );
    await expect(submit(type.id, '2026-09-10T13:00', '2026-09-10T17:00')).rejects.toThrow(/nghỉ phép đã duyệt.*10\/09\/2026/);
  });
});
