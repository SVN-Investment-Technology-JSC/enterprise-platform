import 'reflect-metadata';
import { HttpException, RequestMethod } from '@nestjs/common';
import { MaintenanceError } from '../domain/maintenance.error.js';
import type { MaintenanceApplication } from '../application/maintenance.application.js';
import type { OccurrenceAttachmentService } from '../application/occurrence-attachment.service.js';
import type { MaintenanceActor } from '../application/maintenance-store.port.js';
import { MaintenanceController } from './maintenance.controller.js';

const actor: MaintenanceActor = { tenantId: 'tenant', userId: 'user', displayName: 'Admin', canManage: true };
const request = { maintenanceActor: actor };

function controllerWith(app: Record<string, unknown>) {
  return new MaintenanceController(app as unknown as MaintenanceApplication, {} as OccurrenceAttachmentService);
}

/** Đọc khai báo route của một phương thức: đường dẫn, động từ HTTP, mã trả về. */
function routeOf(method: keyof MaintenanceController) {
  const handler = MaintenanceController.prototype[method] as unknown as object;
  return {
    path: Reflect.getMetadata('path', handler) as string,
    verb: Reflect.getMetadata('method', handler) as RequestMethod,
    status: Reflect.getMetadata('__httpCode__', handler) as number | undefined,
  };
}

describe('MaintenanceController: route mới', () => {
  it('PATCH v1/occurrences/:id/assignee', () => {
    expect(routeOf('assignOccurrence')).toMatchObject({ path: 'occurrences/:id/assignee', verb: RequestMethod.PATCH });
  });

  it('DELETE v1/schedules/:id trả 204', () => {
    expect(routeOf('deleteSchedule')).toMatchObject({ path: 'schedules/:id', verb: RequestMethod.DELETE, status: 204 });
  });

  it('giao người: chuyển actor, id và body cho tầng ứng dụng, trả về phiếu', async () => {
    const assignOccurrence = jest.fn().mockResolvedValue({ id: 'occ-1', assigneeId: 'u' });
    const result = await controllerWith({ assignOccurrence }).assignOccurrence(request, 'occ-1', { assigneeId: 'u', assigneeName: 'Tài' });
    expect(assignOccurrence).toHaveBeenCalledWith(actor, 'occ-1', { assigneeId: 'u', assigneeName: 'Tài' });
    expect(result).toEqual({ id: 'occ-1', assigneeId: 'u' });
  });

  it('xoá lịch: chuyển actor và id', async () => {
    const deleteSchedule = jest.fn().mockResolvedValue(undefined);
    await controllerWith({ deleteSchedule }).deleteSchedule(request, 'sch-1');
    expect(deleteSchedule).toHaveBeenCalledWith(actor, 'sch-1');
  });

  it.each([
    ['conflict', 409],
    ['validation', 400],
    ['not_found', 404],
    ['forbidden', 403],
  ] as const)('lỗi %s của module thành HTTP %i kèm lời báo tiếng Việt', async (code, status) => {
    const deleteSchedule = jest.fn().mockRejectedValue(new MaintenanceError(code, 'Lịch đã sinh phiếu, không xoá được; hãy tạm dừng lịch'));
    const error = await controllerWith({ deleteSchedule }).deleteSchedule(request, 'sch-1').catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(HttpException);
    expect((error as HttpException).getStatus()).toBe(status);
    expect((error as HttpException).getResponse()).toMatchObject({ statusCode: status, message: expect.stringContaining('tạm dừng lịch') });
  });

  it('thiếu ngữ cảnh người dùng tin cậy: 401', async () => {
    const error = await controllerWith({ deleteSchedule: jest.fn() }).deleteSchedule({}, 'sch-1').catch((caught: unknown) => caught);
    expect((error as HttpException).getStatus()).toBe(401);
  });
});

describe('MaintenanceController: lịch sử có tham số q', () => {
  it('chuyển q cùng các bộ lọc khác; limit chuỗi thành số', async () => {
    const readHistory = jest.fn().mockResolvedValue({ items: [] });
    await controllerWith({ readHistory }).history(request, 'MBA', 'incident', 'completed', '2026-11-01', '2026-11-30', 'dầu', '20', 'cur');
    expect(readHistory).toHaveBeenCalledWith(actor, {
      assetCode: 'MBA', kind: 'incident', status: 'completed', from: '2026-11-01', to: '2026-11-30', q: 'dầu', cursor: 'cur', limit: 20,
    });
  });

  it('?q=a&q=b (mảng) bị bỏ qua thay vì làm vỡ truy vấn', async () => {
    const readHistory = jest.fn().mockResolvedValue({ items: [] });
    await controllerWith({ readHistory }).history(request, undefined, undefined, undefined, undefined, undefined, ['a', 'b'] as unknown as string);
    expect(readHistory.mock.calls[0][1].q).toBeUndefined();
  });
});

describe('MaintenanceController: phiếu theo dõi hồ sơ Quy trình', () => {
  it('khai báo route: POST resubmit (200), GET events, GET procedure', () => {
    expect(routeOf('resubmitOccurrence')).toMatchObject({ path: 'occurrences/:id/resubmit', verb: RequestMethod.POST, status: 200 });
    expect(routeOf('occurrenceEvents')).toMatchObject({ path: 'occurrences/:id/events', verb: RequestMethod.GET });
    expect(routeOf('occurrenceProcedure')).toMatchObject({ path: 'occurrences/:id/procedure', verb: RequestMethod.GET });
  });

  it('đóng phiếu: chuyển cờ override khi và chỉ khi là true thật', async () => {
    const completeOccurrence = jest.fn().mockResolvedValue({ id: 'occ-1' });
    const controller = controllerWith({ completeOccurrence });
    await controller.completeOccurrence(request, 'occ-1', { note: 'xong' });
    expect(completeOccurrence).toHaveBeenLastCalledWith(actor, 'occ-1', 'xong', undefined);
    await controller.completeOccurrence(request, 'occ-1', { note: 'xong', override: 'true' as unknown as boolean });
    expect(completeOccurrence).toHaveBeenLastCalledWith(actor, 'occ-1', 'xong', undefined);
    await controller.completeOccurrence(request, 'occ-1', { note: 'Quy trình hỏng', override: true });
    expect(completeOccurrence).toHaveBeenLastCalledWith(actor, 'occ-1', 'Quy trình hỏng', { override: true });
  });

  it('gửi lại, lịch sử, tiến độ: chuyển actor, id và body cho tầng ứng dụng', async () => {
    const resubmitOccurrence = jest.fn().mockResolvedValue({ id: 'occ-1' });
    const getOccurrenceEvents = jest.fn().mockResolvedValue([{ id: 'e1' }]);
    const progress = { source: 'live', checklist: [{ id: 't1', title: 'A', done: false, status: 'open', assigneeName: 'Tài', weight: 50 }], plannedTasks: { stepName: 'Thực hiện', count: 2 } };
    const getProcedureProgress = jest.fn().mockResolvedValue(progress);
    const controller = controllerWith({ resubmitOccurrence, getOccurrenceEvents, getProcedureProgress });
    await controller.resubmitOccurrence(request, 'occ-1', { note: 'đã bổ sung' });
    expect(resubmitOccurrence).toHaveBeenCalledWith(actor, 'occ-1', { note: 'đã bổ sung' });
    await expect(controller.occurrenceEvents(request, 'occ-1')).resolves.toEqual([{ id: 'e1' }]);
    await expect(controller.occurrenceProcedure(request, 'occ-1')).resolves.toEqual(progress);
  });

  it.each([
    ['conflict', 'PROCEDURE_NOT_COMPLETED', 409],
    ['conflict', 'NOT_RESUBMITTABLE', 409],
    ['not_found', 'PROCEDURE_NOT_ATTACHED', 404],
  ] as const)('lỗi %s mã chi tiết %s trả HTTP %i với đúng mã', async (code, detail, status) => {
    const completeOccurrence = jest.fn().mockRejectedValue(new MaintenanceError(code, 'Lời báo tiếng Việt', detail));
    const error = await controllerWith({ completeOccurrence }).completeOccurrence(request, 'occ-1', { note: 'x' }).catch((caught: unknown) => caught);
    expect((error as HttpException).getStatus()).toBe(status);
    expect((error as HttpException).getResponse()).toMatchObject({ statusCode: status, code: detail, message: 'Lời báo tiếng Việt' });
  });

  it('lỗi không có mã chi tiết vẫn giữ mã chung như trước', async () => {
    const completeOccurrence = jest.fn().mockRejectedValue(new MaintenanceError('conflict', 'x'));
    const error = await controllerWith({ completeOccurrence }).completeOccurrence(request, 'occ-1', { note: 'x' }).catch((caught: unknown) => caught);
    expect((error as HttpException).getResponse()).toMatchObject({ code: 'CONFLICT' });
  });
});
