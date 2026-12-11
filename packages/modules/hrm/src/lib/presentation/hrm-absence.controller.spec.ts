import 'reflect-metadata';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import type { Request } from 'express';
import { HRM_REQUIRED_PERMISSION } from '../infrastructure/hrm-access.guard';
import { approverPermissions } from '../infrastructure/hrm-approval-policy';
import { HrmAbsenceController } from './hrm-absence.controller';
import { HrmOperationsController } from './hrm-operations.controller';
import { HrmTimesheetBoardController } from './hrm-timesheet-board.controller';
import { HrmTimeSettingsController } from './hrm-time-settings.controller';

jest.mock('../infrastructure/hrm-context.service.js', () => ({ HrmContextService: class {} }));
jest.mock('../infrastructure/hrm-procedure-bridge.service.js', () => ({ HrmProcedureBridgeService: class {} }));
jest.mock('@enterprise-platform/platform-identity', () => ({ PlatformIdentityService: class {} }));
jest.mock('jose', () => ({ createRemoteJWKSet: jest.fn(), jwtVerify: jest.fn() }));

const req = { headers: {} } as Request;
const OWN = '11111111-1111-4111-8111-111111111111';
const ROW = {
  id: '22222222-2222-4222-8222-222222222222',
  tenant_id: 't',
  employee_id: '33333333-3333-4333-8333-333333333333',
  work_date: '2026-12-01',
  from_at: '2026-12-01T01:00:00.000Z',
  to_at: '2026-12-01T02:00:00.000Z',
  duration_minutes: 60,
  status: 'PENDING',
  paid: true,
  counts_as_work: true,
  created_at: '2026-12-01T00:00:00.000Z',
  updated_at: '2026-12-01T00:00:00.000Z',
};

/** Dựng controller với ngữ cảnh giả: `has` cho biết người gọi có quyền xem đơn toàn tenant hay không. */
function build(context: { employeeId?: string }, hasRead: boolean) {
  const queries: { sql: string; params: unknown[] }[] = [];
  const pool = {
    query: jest.fn(async (sql: string, params: unknown[]) => {
      queries.push({ sql, params });
      return { rows: [ROW] };
    }),
  };
  const ctx = {
    scoped: jest.fn(async () => ({ pool, tenantId: 't', principal: { userId: 'u', permissions: [] }, ...context })),
    has: jest.fn(() => hasRead),
  };
  const approvals = { listFilter: jest.fn(async () => ({ sql: 'FILTERED', params: ['p'] })) };
  const controller = new HrmAbsenceController(ctx as never, {} as never, approvals as never);
  return { controller, ctx, approvals, queries };
}

describe('GET absence-requests/:id không lộ đơn của người khác', () => {
  it('người xem được đơn toàn tenant đọc mọi đơn', async () => {
    const { controller, queries, approvals } = build({}, true);
    await controller.get(req, ROW.id);
    expect(queries[0].sql).toContain('AND TRUE');
    expect(queries[0].params).toEqual(['t', ROW.id]);
    expect(approvals.listFilter).not.toHaveBeenCalled();
  });

  it('nhân viên thường (chỉ xem của mình) chỉ đọc đơn của chính mình', async () => {
    const { controller, queries } = build({ employeeId: OWN }, false);
    await controller.get(req, ROW.id);
    expect(queries[0].sql).toContain('employee_id = $3');
    expect(queries[0].params).toEqual(['t', ROW.id, OWN]);
  });

  it('người duyệt (không có quyền xem toàn tenant) chỉ đọc đơn trong phạm vi được giao', async () => {
    const { controller, queries, approvals } = build({}, false);
    await controller.get(req, ROW.id);
    expect(approvals.listFilter).toHaveBeenCalledWith(expect.anything(), 'absence', 'absence_requests', 3);
    expect(queries[0].sql).toContain('FILTERED');
    expect(queries[0].params).toEqual(['t', ROW.id, 'p']);
  });

  it('đơn không thuộc phạm vi thì 404 như không có đơn', async () => {
    const { controller, ctx } = build({ employeeId: OWN }, false);
    const pool = { query: jest.fn(async () => ({ rows: [] })) };
    ctx.scoped.mockResolvedValueOnce({ pool, tenantId: 't', principal: { userId: 'u', permissions: [] }, employeeId: OWN } as never);
    await expect(controller.get(req, ROW.id)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('thiếu quyền xem của mình (không có hrm.self.read) thì bị từ chối ngay ở ngữ cảnh', async () => {
    const { controller, ctx } = build({}, false);
    ctx.scoped.mockRejectedValueOnce(new ForbiddenException('no'));
    await expect(controller.get(req, ROW.id)).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('danh sách đơn vắng mặt đọc theo phạm vi', () => {
  it('chỉ mở quyền duyệt khi xem danh sách chờ duyệt; còn lại cần hrm.request.read', async () => {
    let captured: unknown[] = [];
    const ctx = {
      scoped: jest.fn(async (...a: unknown[]) => {
        captured = a;
        throw new Error('STOP');
      }),
    };
    const controller = new HrmAbsenceController(ctx as never, {} as never, {} as never);
    await controller.list(req, undefined, undefined, '1').catch(() => undefined);
    expect(captured[1]).toBe('hrm.request.read');
    expect(captured[3]).toEqual(approverPermissions('absence'));
    await controller.list(req).catch(() => undefined);
    expect(captured[3]).toEqual([]);
  });
});

describe('khai báo quyền route của đơn vắng mặt và các thao tác đi kèm', () => {
  const required = (target: object, key: string) => Reflect.getMetadata(HRM_REQUIRED_PERMISSION, (target as Record<string, unknown>)[key] as object);

  it('đơn vắng mặt: mọi route qua hrm.read rồi kiểm quyền cụ thể trong handler', () => {
    for (const method of ['create', 'list', 'approve', 'reject', 'cancel', 'get'])
      expect(required(HrmAbsenceController.prototype, method)).toBe('hrm.read');
  });

  it('xem, xác nhận, mở lại ngày vắng cả ca đều đòi hrm.timesheet.calculate (như chốt công)', () => {
    for (const method of ['absentDays', 'confirmAbsentDays', 'reopenAbsentDays', 'calculate', 'close', 'closeRequests'])
      expect(required(HrmTimesheetBoardController.prototype, method)).toBe('hrm.timesheet.calculate');
  });

  it('cấu hình hạn mức trễ / sớm và ngưỡng vắng nửa ca đòi hrm.time.configure', () => {
    expect(required(HrmTimeSettingsController.prototype, 'lateEarly')).toBe('hrm.time.configure');
  });

  it('đảo duyệt đơn đã duyệt có đơn vắng mặt trong bản đồ quyền (hrm.request.approve)', async () => {
    const getContext = jest.fn(async () => {
      throw new Error('STOP');
    });
    const controller = Object.assign(Object.create(HrmOperationsController.prototype), { ctx: { getContext } });
    await controller.reverseRequest(req, 'absence', '22222222-2222-4222-8222-222222222222', { expectedUpdatedAt: '', reason: 'x' }).catch(() => undefined);
    expect(getContext).toHaveBeenCalledWith(req, 'hrm.request.approve');
  });
});
