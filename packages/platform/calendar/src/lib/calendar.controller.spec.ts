// platform-identity kéo theo các gói ESM (jose) mà jest không biên dịch; controller chỉ cần token để tiêm.
jest.mock('@enterprise-platform/platform-identity', () => ({ TenantCoreAccess: class TenantCoreAccess {} }));

import type { TenantUserPrincipal } from '@enterprise-platform/contracts-identity';
import type { TenantCoreAccess } from '@enterprise-platform/platform-identity';
import type { Request } from 'express';
import { CalendarController } from './calendar.controller.js';
import type { CalendarFleetRequestService } from './calendar-fleet-requests.service.js';
import type { CalendarFleetService } from './calendar-fleet.service.js';
import type { CalendarService } from './calendar.service.js';

const principal = { userId: 'u1', tenantId: 't1' } as unknown as TenantUserPrincipal;

function setup() {
  const csrf = jest.fn();
  const access = { authorizedPrincipal: jest.fn(async () => principal), requireCsrf: csrf } as unknown as TenantCoreAccess;
  const fns = new Map<string | symbol, jest.Mock>();
  const service = new Proxy({}, {
    get: (_target, name) => {
      if (!fns.has(name)) fns.set(name, jest.fn(async () => ({})));
      return fns.get(name);
    },
  }) as unknown as CalendarService;
  const fleet = new Proxy({}, { get: () => jest.fn(async () => ({})) }) as unknown as CalendarFleetService;
  const fleetRequests = new Proxy({}, { get: () => jest.fn(async () => ({})) }) as unknown as CalendarFleetRequestService;
  return { controller: new CalendarController(access, service, fleet, fleetRequests), csrf, service };
}
const request = {} as Request;

describe('CalendarController', () => {
  it('route điều xe: ghi đòi CSRF, đọc không đòi', async () => {
    const { controller, csrf } = setup();
    await controller.fleetCatalog(request);
    await controller.dispatches(request, 'a', 'b');
    expect(csrf).not.toHaveBeenCalled();
    await controller.createDispatch(request, {} as never);
    await controller.updateDispatch(request, 'id', {} as never);
    await controller.cancelDispatch(request, 'id');
    await controller.createVehicle(request, {} as never);
    await controller.deleteDriver(request, 'id');
    expect(csrf).toHaveBeenCalledTimes(5);
  });

  it('route đăng ký xe: ghi (đăng ký, sửa, huỷ, duyệt, từ chối, trả lại, cấu hình) đòi CSRF, đọc không đòi', async () => {
    const { controller, csrf } = setup();
    await controller.fleetRequestList(request, 'mine');
    await controller.fleetRequest(request, 'id');
    await controller.fleetRequestSettings(request);
    await controller.fleetPermissionHolders(request);
    await controller.dispatchHistory(request, 'id');
    expect(csrf).not.toHaveBeenCalled();
    const writes: (() => Promise<unknown>)[] = [
      () => controller.createFleetRequest(request, {} as never),
      () => controller.updateFleetRequest(request, 'id', {} as never),
      () => controller.cancelFleetRequest(request, 'id'),
      () => controller.approveFleetRequest(request, 'id', {} as never),
      () => controller.approveFleetRequests(request, {} as never),
      () => controller.rejectFleetRequest(request, 'id', {} as never),
      () => controller.returnFleetRequest(request, 'id', {} as never),
      () => controller.updateFleetRequestSettings(request, {}),
      () => controller.setFleetPermission(request, {} as never),
      () => controller.restoreDispatch(request, 'id', {}),
    ];
    for (const write of writes) await write();
    expect(csrf).toHaveBeenCalledTimes(writes.length);
  });

  it('route đọc không đòi CSRF', async () => {
    const { controller, csrf } = setup();
    await controller.scope(request);
    await controller.peopleTree(request);
    await controller.items(request, 'a', 'b');
    await controller.pending(request, 'a', 'b');
    await controller.roomBookings(request, 'a', 'b');
    await controller.event(request, 'id');
    await controller.settings(request);
    await controller.groups(request);
    expect(csrf).not.toHaveBeenCalled();
  });

  it('mọi route ghi đều đòi CSRF', async () => {
    const { controller, csrf } = setup();
    const writes: (() => Promise<unknown>)[] = [
      () => controller.createEvent(request, {} as never),
      () => controller.updateEvent(request, 'id', {} as never),
      () => controller.deleteEvent(request, 'id'),
      () => controller.respond(request, 'id', {} as never),
      () => controller.updateSettings(request, {}),
      () => controller.createEventType(request, {} as never),
      () => controller.saveEventType(request, {} as never),
      () => controller.updateEventType(request, 'id', {} as never),
      () => controller.deleteEventType(request, 'id'),
      () => controller.createRoom(request, {} as never),
      () => controller.saveRoom(request, {} as never),
      () => controller.updateRoom(request, 'id', {} as never),
      () => controller.deleteRoom(request, 'id'),
      () => controller.createTool(request, {} as never),
      () => controller.saveTool(request, {} as never),
      () => controller.updateTool(request, 'id', {} as never),
      () => controller.deleteTool(request, 'id'),
      () => controller.createGroup(request, {} as never),
      () => controller.saveGroup(request, {} as never),
      () => controller.updateGroup(request, 'id', {} as never),
      () => controller.deleteGroup(request, 'id'),
    ];
    for (const write of writes) await write();
    expect(csrf).toHaveBeenCalledTimes(writes.length);
  });

  it('POST tạo mới bỏ id do client gửi', async () => {
    const { controller, service } = setup();
    await controller.createRoom(request, { id: 'attacker-chosen', name: 'Phòng' } as never);
    expect((service.saveRoom as jest.Mock).mock.calls[0]?.[1]).toMatchObject({ name: 'Phòng', id: undefined });
  });
});
