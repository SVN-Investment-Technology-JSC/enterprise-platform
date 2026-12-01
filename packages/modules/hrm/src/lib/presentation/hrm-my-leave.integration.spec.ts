import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createPostgresPool } from '@enterprise-platform/adapter-database';
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import type { Request } from 'express';
import { adjustCompOff } from '../infrastructure/hrm-comp-off.js';
import { HrmContextService } from '../infrastructure/hrm-context.service';
import { readOvertimeCompSettings, saveOvertimeCompSettings } from '../infrastructure/hrm-overtime-comp-settings.js';
import { publishPolicyVersion } from '../infrastructure/hrm-policy-versions.js';
import { hrmTransaction } from '../infrastructure/hrm-transaction.js';
import { HrmMyLeaveController } from './hrm-my-leave.controller';

jest.mock('@enterprise-platform/platform-identity', () => ({ PlatformIdentityService: class {} }));
jest.mock('jose', () => ({ createRemoteJWKSet: jest.fn(), jwtVerify: jest.fn() }));

const integration = process.env.HRM_TEST_ADMIN_URL ? describe : describe.skip;

/**
 * "Phép của tôi" trên PostgreSQL thật: nhân viên chỉ thấy phép năm và quỹ nghỉ bù của CHÍNH MÌNH. Dùng HrmContextService
 * thật (kể cả `resolveEmployee`), chỉ thay bước hỏi quyền của Core bằng danh sách quyền của người gọi.
 */
integration('HRM Phép của tôi (me/leave-balances, me/comp-off): PostgreSQL integration', () => {
  const databaseName = 'hrm_test_' + randomUUID().replace(/-/g, '');
  const tenantId = randomUUID();
  const admin = randomUUID();
  const userA = randomUUID();
  const userB = randomUUID();
  const userNoProfile = randomUUID();
  const userNoRight = randomUUID();
  let employeeA: string;
  let employeeB: string;
  let annualTypeId: string;
  let sickTypeId: string;
  let adminPool: ReturnType<typeof createPostgresPool>;
  let pool: ReturnType<typeof createPostgresPool>;
  const year = Number(new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).slice(0, 4));

  /** Core thật chỉ khác ở chỗ này: người gọi có những quyền nào. */
  class AsUser extends HrmContextService {
    constructor(
      private readonly userId: string,
      private readonly permissions: readonly string[],
    ) {
      super({} as never, {} as never);
    }
    override async getContext(_request: Request, required = 'hrm.read') {
      if (!this.permissions.includes(required))
        throw new ForbiddenException({ code: 'PERMISSION_DENIED', message: 'You do not have required permissions' });
      return {
        principal: { kind: 'tenant-user', tenantId, userId: this.userId, sessionId: 's', permissions: this.permissions } as never,
        tenantId,
        pool: pool as never,
      };
    }
  }
  const self = (userId: string, permissions: string[] = ['hrm.read', 'hrm.self.read', 'hrm.self.leave']) =>
    new HrmMyLeaveController(new AsUser(userId, permissions));
  const req = { headers: {}, method: 'GET' } as unknown as Request;
  const tx = <T>(work: Parameters<typeof hrmTransaction<T>>[1]) => hrmTransaction(pool, work);

  const addEmployee = async (name: string, code: string, userId: string | null, profile = true) => {
    const id = randomUUID();
    await pool.query(
      `INSERT INTO core_schema.employees (id, tenant_id, full_name, work_email, user_id) VALUES ($1,$2,$3,$4,$5)`,
      [id, tenantId, name, `${id}@test.local`, userId],
    );
    if (profile)
      await pool.query(
        `INSERT INTO hrm_schema.employee_profiles (employee_id, tenant_id, employee_code, join_date) VALUES ($1,$2,$3,'2020-01-01')`,
        [id, tenantId, code],
      );
    return id;
  };

  beforeAll(async () => {
    const url = new URL(process.env.HRM_TEST_ADMIN_URL!);
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Only local disposable PostgreSQL is allowed');
    adminPool = createPostgresPool(url.toString());
    await adminPool.query(`CREATE DATABASE "${databaseName}"`);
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
    for (const [id, name] of [
      [userA, 'Nhân viên A'],
      [userB, 'Nhân viên B'],
      [userNoProfile, 'Chưa hồ sơ'],
      [userNoRight, 'Thiếu quyền'],
      [admin, 'Quản trị'],
    ] as const)
      await pool.query(`INSERT INTO core_schema.users (id, full_name, email, password_hash) VALUES ($1,$2,$3,'test-only')`, [
        id,
        name,
        `${id}@test.local`,
      ]);
    employeeA = await addEmployee('Nhân viên A', 'NV-A', userA);
    employeeB = await addEmployee('Nhân viên B', 'NV-B', userB);
    // Tài khoản liên kết nhân sự Core nhưng HRM chưa khởi tạo hồ sơ.
    await addEmployee('Chưa hồ sơ', 'NV-C', userNoProfile, false);
    annualTypeId = (
      await pool.query(
        `INSERT INTO hrm_schema.leave_types (tenant_id, code, name, unit, paid, active, is_annual) VALUES ($1,'AL','Phép năm','DAYS',true,true,true) RETURNING id`,
        [tenantId],
      )
    ).rows[0].id;
    sickTypeId = (
      await pool.query(
        `INSERT INTO hrm_schema.leave_types (tenant_id, code, name, unit, paid, active, is_annual) VALUES ($1,'SK','Nghỉ ốm có quỹ','DAYS',true,true,false) RETURNING id`,
        [tenantId],
      )
    ).rows[0].id;
    const balance = (employee: string, type: string, o: number, a: number, u: number, adj: number, rem: number) =>
      pool.query(
        `INSERT INTO hrm_schema.leave_balances (tenant_id, employee_id, leave_type_id, year, opening_balance, accrued, used, adjusted, remaining)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [tenantId, employee, type, year, o, a, u, adj, rem],
      );
    await balance(employeeA, annualTypeId, 3, 8, 2, 1, 10);
    await balance(employeeA, sickTypeId, 0, 5, 1, 0, 4);
    await balance(employeeB, annualTypeId, 0, 99, 50, 0, 49);
    await pool.query(
      `UPDATE hrm_schema.leave_balances SET carryover_remaining = 1.5, carryover_expiry_date = '${year}-03-31' WHERE tenant_id=$1 AND employee_id=$2 AND leave_type_id=$3`,
      [tenantId, employeeA, annualTypeId],
    );
    // Một đơn nghỉ phép năm đang chờ duyệt của A (1 ngày): giữ chỗ quỹ.
    const pending = await pool.query(
      `INSERT INTO hrm_schema.leave_requests (tenant_id, employee_id, leave_type_id, from_date, to_date, duration, status, reason)
       VALUES ($1,$2,$3,'${year}-12-20','${year}-12-20',1,'PENDING','Việc riêng') RETURNING id`,
      [tenantId, employeeA, annualTypeId],
    );
    await pool.query(
      `INSERT INTO hrm_schema.leave_request_days (tenant_id, request_id, work_date, quantity, paid_minutes) VALUES ($1,$2,'${year}-12-20',1,480)`,
      [tenantId, pending.rows[0].id],
    );
    await tx((db) =>
      publishPolicyVersion(db, tenantId, 'OT', {
        effectiveFrom: '2019-01-01',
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
        actorId: admin,
        defaultCode: 'OT_DEFAULT',
        defaultName: 'Quy định tăng ca',
      }),
    );
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    if (adminPool) {
      if (!/^hrm_test_[a-f0-9]{32}$/.test(databaseName)) throw new Error('Invalid test database');
      await adminPool.query(`DROP DATABASE IF EXISTS "${databaseName}"`);
      await adminPool.end();
    }
  }, 30_000);

  describe('me/leave-balances', () => {
    it('chỉ trả quỹ phép của chính người gọi, kèm tóm tắt phép năm', async () => {
      const a = (await self(userA).myLeaveBalances(req, String(year))).data;
      expect(a.employeeId).toBe(employeeA);
      expect(a.year).toBe(year);
      expect(a.balances.every((b) => b.employeeId === employeeA)).toBe(true);
      expect(a.balances.map((b) => b.leaveTypeCode)).toEqual(['AL', 'SK']);
      expect(a.balances[0]).toMatchObject({ leaveTypeName: 'Phép năm', isAnnual: true, entitlement: 12, carryover: 3 });
      expect(a.summary).toMatchObject({
        openingBalance: 3,
        accrued: 8,
        adjusted: 1,
        entitlement: 12,
        used: 2,
        pending: 1,
        remaining: 10,
        carryoverRemaining: 1.5,
        carryoverExpiryDate: `${year}-03-31`,
      });
      // Loại phép khác không lẫn vào tóm tắt phép năm.
      expect(a.summary?.used).toBe(2);

      const b = (await self(userB).myLeaveBalances(req, String(year))).data;
      expect(b.employeeId).toBe(employeeB);
      expect(b.balances).toHaveLength(1);
      expect(b.summary).toMatchObject({ accrued: 99, used: 50, remaining: 49, pending: 0 });
      expect(JSON.stringify(b)).not.toContain(employeeA);
    });

    it('năm chưa có quỹ: vẫn có dòng phép năm mặc định (toàn 0); năm không hợp lệ bị từ chối', async () => {
      const data = (await self(userA).myLeaveBalances(req, String(year - 5))).data;
      expect(data.balances).toHaveLength(1);
      expect(data.balances[0]).toMatchObject({ leaveTypeCode: 'AL', accrued: 0, used: 0, remaining: 0 });
      await expect(self(userA).myLeaveBalances(req, 'abc')).rejects.toBeInstanceOf(BadRequestException);
      await expect(self(userA).myLeaveBalances(req, '1850')).rejects.toBeInstanceOf(BadRequestException);
    });

    it('không có hrm.self.leave: 403 tiếng Việt, kể cả khi có quyền xem toàn tenant', async () => {
      for (const permissions of [
        ['hrm.read', 'hrm.self.read'],
        ['hrm.read', 'hrm.self.read', 'hrm.leave.read', 'hrm.comp_off.view'],
      ]) {
        const error = await self(userNoRight, permissions)
          .myLeaveBalances(req)
          .catch((e) => e);
        expect(error).toBeInstanceOf(ForbiddenException);
        expect(error.getResponse()).toMatchObject({
          code: 'PERMISSION_DENIED',
          message: 'Bạn chưa được cấp quyền xem phép năm và quỹ nghỉ bù của chính mình.',
        });
      }
    });

    it('tài khoản chưa có hồ sơ nhân sự: 404 rõ ràng, không trả dữ liệu', async () => {
      await expect(self(userNoProfile).myLeaveBalances(req)).rejects.toMatchObject({
        response: { code: 'HRM_PROFILE_NOT_INITIALIZED' },
      });
      await expect(self(randomUUID()).myLeaveBalances(req)).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('me/comp-off', () => {
    it('quỹ chưa bật: enabled=false, không số dư, không lô, không dòng sổ', async () => {
      const data = (await self(userA).myCompOff(req)).data;
      expect(data).toMatchObject({ enabled: false, employeeId: employeeA, available: 0, reserved: 0, lots: [], entries: [] });
      expect(data.pagination.total).toBe(0);
    });

    it('thiếu quyền: 403 tiếng Việt; chưa liên kết hồ sơ: 404', async () => {
      await expect(self(userNoRight, ['hrm.read', 'hrm.comp_off.view']).myCompOff(req)).rejects.toMatchObject({
        response: { message: 'Bạn chưa được cấp quyền xem phép năm và quỹ nghỉ bù của chính mình.' },
      });
      await expect(self(userNoProfile).myCompOff(req)).rejects.toBeInstanceOf(NotFoundException);
    });

    it('quỹ bật: số dư, lô theo hạn dùng và sổ giao dịch chỉ của mình, phân trang mới nhất trước', async () => {
      await tx((db) =>
        saveOvertimeCompSettings(db, tenantId, admin, {
          effectiveFrom: '2021-01-01',
          config: { enabled: true, monthlyCapHours: 10, yearlyCapHours: 200, accrualMonthOffset: 1 as const },
          reason: 'Bật quy tắc để thử',
        }),
      );
      expect((await readOvertimeCompSettings(pool, tenantId)).current?.config.enabled).toBe(true);
      const next = (months: number) => {
        const d = new Date();
        d.setUTCMonth(d.getUTCMonth() + months);
        return d.toISOString().slice(0, 10);
      };
      await tx((db) => adjustCompOff(db, tenantId, admin, { employeeId: employeeA, days: 1, reason: 'Lô hạn xa', expiresOn: next(6) }));
      await tx((db) => adjustCompOff(db, tenantId, admin, { employeeId: employeeA, days: 2, reason: 'Lô hạn gần', expiresOn: next(1) }));
      await tx((db) => adjustCompOff(db, tenantId, admin, { employeeId: employeeA, days: 0.5, reason: 'Lô không hạn', expiresOn: null }));
      await tx((db) => adjustCompOff(db, tenantId, admin, { employeeId: employeeA, days: -0.5, reason: 'Trừ lô gần hạn' }));
      await tx((db) => adjustCompOff(db, tenantId, admin, { employeeId: employeeB, days: 9, reason: 'Của B', expiresOn: next(3) }));

      const a = (await self(userA).myCompOff(req)).data;
      expect(a).toMatchObject({ enabled: true, employeeId: employeeA, available: 3, reserved: 0 });
      expect(a.lots.map((l) => l.remaining)).toEqual([1.5, 1, 0.5]);
      expect(a.lots.map((l) => l.expiresOn)).toEqual([next(1), next(6), null]);
      expect(a.lots.every((l) => l.expired === false)).toBe(true);
      expect(a.nextExpiry).toEqual({ days: 1.5, on: next(1) });
      expect(a.pagination).toEqual({ page: 1, pageSize: 20, total: 4 });
      expect(a.entries).toHaveLength(4);
      expect(a.entries[0]).toMatchObject({ kind: 'ADJUST', days: -0.5, reason: 'Trừ lô gần hạn' });
      // Không lộ người thao tác hay dữ liệu của người khác.
      expect(JSON.stringify(a)).not.toContain(admin);
      expect(JSON.stringify(a)).not.toContain('Của B');
      expect(a.entries[0]).not.toHaveProperty('createdBy');
      expect(a.entries[0]).not.toHaveProperty('actorEmail');

      const b = (await self(userB).myCompOff(req)).data;
      expect(b).toMatchObject({ employeeId: employeeB, available: 9 });
      expect(b.entries).toHaveLength(1);
    });

    it('phân trang: trang 2 trả phần còn lại; cỡ trang bị chặn trần 100; tham số sai bị từ chối', async () => {
      const page1 = (await self(userA).myCompOff(req, '1', '3')).data;
      const page2 = (await self(userA).myCompOff(req, '2', '3')).data;
      expect(page1.entries).toHaveLength(3);
      expect(page2.entries).toHaveLength(1);
      expect(page2.pagination).toEqual({ page: 2, pageSize: 3, total: 4 });
      const ids = [...page1.entries, ...page2.entries].map((e) => e.id);
      expect(new Set(ids).size).toBe(4);
      expect((await self(userA).myCompOff(req, '1', '9999')).data.pagination.pageSize).toBe(100);
      expect((await self(userA).myCompOff(req, '9')).data.entries).toEqual([]);
      await expect(self(userA).myCompOff(req, '0')).rejects.toBeInstanceOf(BadRequestException);
      await expect(self(userA).myCompOff(req, '1', 'x')).rejects.toBeInstanceOf(BadRequestException);
    });
  });
});
