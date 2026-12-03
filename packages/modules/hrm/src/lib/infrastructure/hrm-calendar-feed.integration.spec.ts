import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createPostgresPool } from '@enterprise-platform/adapter-database';
import type { Request } from 'express';
import { HrmInternalController } from '../presentation/hrm-internal.controller';
import type { HrmContextService } from './hrm-context.service';

jest.mock('./hrm-context.service.js', () => ({ HrmContextService: class {} }));
jest.mock('@enterprise-platform/platform-identity', () => ({
  PlatformIdentityService: class {},
}));
jest.mock('jose', () => ({
  createRemoteJWKSet: jest.fn(),
  jwtVerify: jest.fn(),
}));

const integration = process.env.HRM_TEST_ADMIN_URL ? describe : describe.skip;

async function registeredMigrations(): Promise<string[]> {
  const source = await readFile(
    resolve(
      process.cwd(),
      '../../../packages/platform/entitlement/src/lib/tenant-migrations.ts',
    ),
    'utf8',
  );
  const pathsBetween = (from: string, to: string) => {
    const start = source.indexOf(from);
    const end = source.indexOf(to, start + 1);
    return [
      ...source
        .slice(start, end === -1 ? undefined : end)
        .matchAll(/path:\s*'([^']+)'/g),
    ].map((m) => m[1]);
  };
  return [
    ...pathsBetween(
      'export const TENANT_CORE_MIGRATIONS',
      'export const TENANT_MODULE_MIGRATIONS',
    ),
    'tenant/0001-integration.sql',
    ...pathsBetween('  hrm: [', '  inventory: ['),
  ];
}

integration('Nguồn Lịch biểu của HRM (PostgreSQL)', () => {
  const databaseName = 'hrm_test_' + randomUUID().replace(/-/g, '');
  const tenantId = randomUUID();
  let admin: ReturnType<typeof createPostgresPool>;
  let pool: ReturnType<typeof createPostgresPool>;
  let controller: HrmInternalController;
  const request = { headers: { 'x-request-id': 'it-1' } } as unknown as Request;

  const person = async (
    code: string,
    opts: { dob?: string | null; status?: string } = {},
  ) => {
    const userId = randomUUID();
    await pool.query(
      `INSERT INTO core_schema.users (id,username,full_name,email,password_hash) VALUES ($1,$2,$2,$3,'x')`,
      [userId, `${code}-${userId.slice(0, 6)}`, `${userId}@t.local`],
    );
    const employeeId = randomUUID();
    await pool.query(
      `INSERT INTO core_schema.employees (id,tenant_id,user_id,full_name,work_email) VALUES ($1,$2,$3,$4,$5)`,
      [employeeId, tenantId, userId, code, `${userId}@t.local`],
    );
    await pool.query(
      `INSERT INTO hrm_schema.employee_profiles (employee_id,tenant_id,employee_code,join_date,date_of_birth,employment_status)
       VALUES ($1,$2,$3,'2020-01-01',$4,$5)`,
      [employeeId, tenantId, code, opts.dob ?? null, opts.status ?? 'OFFICIAL'],
    );
    return { userId, employeeId };
  };

  const leaveType = async (code: string, name: string, paid: boolean) =>
    (
      await pool.query(
        `INSERT INTO hrm_schema.leave_types (tenant_id,code,name,paid) VALUES ($1,$2,$3,$4) RETURNING id`,
        [tenantId, code, name, paid],
      )
    ).rows[0].id as string;

  const leave = async (
    employeeId: string,
    typeId: string,
    from: string,
    to: string,
    status: string,
    perDay: Record<string, number>,
    duration = 1,
  ) => {
    const id = (
      await pool.query(
        `INSERT INTO hrm_schema.leave_requests (tenant_id,employee_id,leave_type_id,from_date,to_date,duration,reason,status)
         VALUES ($1,$2,$3,$4,$5,$6,'Lý do riêng tư không được lộ',$7) RETURNING id`,
        [tenantId, employeeId, typeId, from, to, duration, status],
      )
    ).rows[0].id as string;
    for (const [date, quantity] of Object.entries(perDay))
      await pool.query(
        `INSERT INTO hrm_schema.leave_request_days (request_id,tenant_id,work_date,quantity,paid_minutes) VALUES ($1,$2,$3,$4,$5)`,
        [id, tenantId, date, quantity, Math.round(quantity * 480)],
      );
    return id;
  };

  const trip = async (
    employeeId: string,
    from: string,
    to: string,
    status: string,
    extra: {
      daysCount?: number;
      fromAt?: string;
      toAt?: string;
      projectName?: string | null;
    } = {},
  ) =>
    (
      await pool.query(
        `INSERT INTO hrm_schema.business_trip_requests
           (tenant_id,employee_id,destination,from_date,to_date,days_count,reason,status,from_at,to_at,project_name)
         VALUES ($1,$2,'Đà Nẵng',$3,$4,$5,'Mô tả công việc nội bộ',$6,$7,$8,$9) RETURNING id`,
        [
          tenantId,
          employeeId,
          from,
          to,
          extra.daysCount ?? 1,
          status,
          extra.fromAt ?? null,
          extra.toAt ?? null,
          extra.projectName ?? null,
        ],
      )
    ).rows[0].id as string;

  const feed = async (from: string, to: string, ...userIds: string[]) => {
    const response = await controller.calendarFeed(
      request,
      from,
      to,
      userIds.join(','),
    );
    return response.data;
  };

  beforeAll(async () => {
    const url = new URL(process.env.HRM_TEST_ADMIN_URL!);
    if (!['localhost', '127.0.0.1'].includes(url.hostname))
      throw new Error('Only local disposable PostgreSQL is allowed');
    admin = createPostgresPool(url.toString());
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    url.pathname = '/' + databaseName;
    pool = createPostgresPool(url.toString());
    for (const path of await registeredMigrations())
      await pool.query(
        await readFile(
          resolve(process.cwd(), '../../../migrations', path),
          'utf8',
        ),
      );
    const ctx = {
      serviceContext: jest.fn().mockResolvedValue({ tenantId, pool }),
    } as unknown as HrmContextService;
    controller = new HrmInternalController(ctx);
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    if (admin) {
      if (!/^hrm_test_[a-f0-9]{32}$/.test(databaseName))
        throw new Error('Invalid test database');
      await admin.query(`DROP DATABASE IF EXISTS "${databaseName}"`);
      await admin.end();
    }
  }, 60_000);

  it('nghỉ phép: chỉ đơn đã duyệt giao khoảng của đúng user được hỏi; nửa ngày; có lương hay không', async () => {
    const a = await person('LV-A');
    const b = await person('LV-B');
    const annual = await leaveType('AL', 'Phép năm', true);
    const unpaid = await leaveType('UL', 'Nghỉ không lương', false);
    const half = await leave(
      a.employeeId,
      annual,
      '2026-12-08',
      '2026-12-08',
      'APPROVED',
      { '2026-12-08': 0.5 },
      0.5,
    );
    const multi = await leave(
      a.employeeId,
      unpaid,
      '2026-12-14',
      '2026-12-16',
      'APPROVED',
      {
        '2026-12-14': 1,
        '2026-12-15': 1,
        '2026-12-16': 1,
      },
      3,
    );
    await leave(a.employeeId, annual, '2026-12-10', '2026-12-10', 'PENDING', {
      '2026-12-10': 1,
    });
    await leave(a.employeeId, annual, '2026-12-11', '2026-12-11', 'REJECTED', {
      '2026-12-11': 1,
    });
    await leave(a.employeeId, annual, '2026-12-12', '2026-12-12', 'CANCELLED', {
      '2026-12-12': 1,
    });
    await leave(a.employeeId, annual, '2027-02-01', '2027-02-01', 'APPROVED', {
      '2027-02-01': 1,
    });
    const other = await leave(
      b.employeeId,
      annual,
      '2026-12-09',
      '2026-12-09',
      'APPROVED',
      { '2026-12-09': 1 },
    );

    const onlyA = await feed('2026-12-01', '2026-12-31', a.userId);
    expect(onlyA.leaves).toEqual([
      {
        requestId: half,
        userId: a.userId,
        fromDate: '2026-12-08',
        toDate: '2026-12-08',
        halfDay: true,
        leaveTypeName: 'Phép năm',
        paid: true,
      },
      {
        requestId: multi,
        userId: a.userId,
        fromDate: '2026-12-14',
        toDate: '2026-12-16',
        halfDay: false,
        leaveTypeName: 'Nghỉ không lương',
        paid: false,
      },
    ]);
    // Không lộ lý do chi tiết.
    expect(JSON.stringify(onlyA)).not.toContain('riêng tư');

    const both = await feed('2026-12-01', '2026-12-31', a.userId, b.userId);
    expect(both.leaves.map((l) => l.requestId)).toContain(other);

    // Giao khoảng: đơn kéo dài qua biên vẫn tính; ngoài khoảng thì không.
    const edge = await feed('2026-12-16', '2026-12-20', a.userId);
    expect(edge.leaves.map((l) => l.requestId)).toEqual([multi]);
    expect((await feed('2026-12-17', '2026-12-20', a.userId)).leaves).toEqual(
      [],
    );
  });

  it('công tác: đơn đã duyệt, nửa ngày theo giờ, tên dự án, bỏ đơn chưa duyệt', async () => {
    const a = await person('TR-A');
    const full = await trip(
      a.employeeId,
      '2026-12-02',
      '2026-12-04',
      'APPROVED',
      { daysCount: 3, projectName: 'Dự án Alpha' },
    );
    const half = await trip(
      a.employeeId,
      '2026-12-09',
      '2026-12-09',
      'APPROVED',
      {
        daysCount: 1,
        fromAt: '2026-12-09T01:00:00Z',
        toAt: '2026-12-09T04:00:00Z',
      },
    );
    await trip(a.employeeId, '2026-12-10', '2026-12-10', 'PENDING');
    await trip(a.employeeId, '2026-12-11', '2026-12-11', 'CANCELLED');
    const result = await feed('2026-12-01', '2026-12-31', a.userId);
    expect(result.trips).toEqual([
      {
        requestId: full,
        userId: a.userId,
        fromDate: '2026-12-02',
        toDate: '2026-12-04',
        halfDay: false,
        destination: 'Đà Nẵng',
        projectName: 'Dự án Alpha',
      },
      {
        requestId: half,
        userId: a.userId,
        fromDate: '2026-12-09',
        toDate: '2026-12-09',
        halfDay: true,
        destination: 'Đà Nẵng',
        projectName: null,
      },
    ]);
    expect(JSON.stringify(result)).not.toContain('Mô tả công việc');
  });

  it('sinh nhật: nhân viên đang làm việc, qua năm, 29/02, không lộ năm sinh', async () => {
    const dec = await person('BD-DEC', { dob: '1990-12-15' });
    const jan = await person('BD-JAN', { dob: '1985-01-03' });
    const leapDay = await person('BD-LEAP', { dob: '1992-02-29' });
    const resigned = await person('BD-OFF', {
      dob: '1980-12-16',
      status: 'RESIGNED',
    });
    const noDob = await person('BD-NONE');
    const ids = [dec, jan, leapDay, resigned, noDob].map((p) => p.userId);

    const december = await feed('2026-12-01', '2026-12-31', ...ids);
    expect(december.birthdays).toEqual([
      { userId: dec.userId, date: '2026-12-15' },
    ]);

    const crossYear = await feed('2026-12-20', '2027-01-10', ...ids);
    expect(crossYear.birthdays).toEqual([
      { userId: jan.userId, date: '2027-01-03' },
    ]);

    expect((await feed('2027-02-20', '2027-03-05', ...ids)).birthdays).toEqual([
      { userId: leapDay.userId, date: '2027-02-28' },
    ]);
    expect((await feed('2028-02-20', '2028-03-05', ...ids)).birthdays).toEqual([
      { userId: leapDay.userId, date: '2028-02-29' },
    ]);
    // Không lộ năm sinh: bỏ mã người dùng (uuid ngẫu nhiên, có thể tình cờ chứa "1985") trước khi dò năm.
    const withoutIds = JSON.stringify(december, (key, value) => (key === 'userId' ? undefined : value));
    expect(withoutIds).not.toMatch(/1990|1985|1992/);
  });

  it('ngày lễ: theo khoảng, không phụ thuộc userIds; user không có hồ sơ nhân viên bị bỏ qua', async () => {
    await pool.query(
      `INSERT INTO hrm_schema.work_calendar (tenant_id,work_date,day_kind,name,paid) VALUES
         ($1,'2026-12-24','HOLIDAY','Nghỉ lễ thử',true),
         ($1,'2026-12-26','OFF','Nghỉ cuối tuần',false),
         ($1,'2027-01-01','HOLIDAY','Tết Dương lịch',true)`,
      [tenantId],
    );
    const stranger = randomUUID();
    const result = await feed('2026-12-20', '2026-12-31', stranger);
    expect(result).toEqual({
      leaves: [],
      trips: [],
      birthdays: [],
      holidays: [{ date: '2026-12-24', name: 'Nghỉ lễ thử', paid: true }],
    });
  });

  it('tenant khác không thấy dữ liệu', async () => {
    const a = await person('ISO-A', { dob: '1990-12-18' });
    const annual = await leaveType('AL-ISO', 'Phép cô lập', true);
    await leave(a.employeeId, annual, '2026-12-18', '2026-12-18', 'APPROVED', {
      '2026-12-18': 1,
    });
    const otherTenantCtx = {
      serviceContext: jest
        .fn()
        .mockResolvedValue({ tenantId: randomUUID(), pool }),
    } as unknown as HrmContextService;
    const response = await new HrmInternalController(
      otherTenantCtx,
    ).calendarFeed(request, '2026-12-01', '2026-12-31', a.userId);
    expect(response.data).toEqual({
      leaves: [],
      trips: [],
      birthdays: [],
      holidays: [],
    });
  });
});
