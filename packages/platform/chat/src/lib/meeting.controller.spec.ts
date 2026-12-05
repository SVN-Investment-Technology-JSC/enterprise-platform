import type { Request } from 'express';
import { MeetingController } from './meeting.controller.js';

jest.mock('@enterprise-platform/platform-identity', () => ({
  TenantCoreAccess: class TenantCoreAccess {},
}));

describe('MeetingController', () => {
  const principal = { userId: 'u', tenantId: 't' };
  function make(csrfFails = false) {
    const access = {
      principal: jest.fn().mockResolvedValue(principal),
      requireCsrf: jest.fn(() => {
        if (csrfFails) throw new Error('csrf');
      }),
    };
    const meetings = {
      create: jest.fn().mockResolvedValue({ id: 'm' }),
      mine: jest.fn().mockResolvedValue({ items: [] }),
      byCode: jest.fn().mockResolvedValue({ id: 'm' }),
      revoke: jest.fn().mockResolvedValue({ id: 'm', revoked: true }),
    };
    return { access, meetings, controller: new MeetingController(access as never, meetings as never) };
  }
  const request = {} as Request;

  it('đọc (mine, by-code) chỉ cần đăng nhập, không cần CSRF; người dùng lấy từ phiên', async () => {
    const { access, meetings, controller } = make(true);
    await controller.mine(request);
    await controller.byCode(request, 'k3m9x2tq7d4h');
    expect(access.requireCsrf).not.toHaveBeenCalled();
    expect(meetings.mine).toHaveBeenCalledWith(principal);
    expect(meetings.byCode).toHaveBeenCalledWith(principal, 'k3m9x2tq7d4h');
  });

  it('tạo và thu hồi (ghi) phải qua CSRF trước khi chạm dịch vụ', async () => {
    const failing = make(true);
    await expect(failing.controller.create(request, { title: 'x' })).rejects.toThrow('csrf');
    await expect(failing.controller.revoke(request, 'id')).rejects.toThrow('csrf');
    expect(failing.meetings.create).not.toHaveBeenCalled();
    expect(failing.meetings.revoke).not.toHaveBeenCalled();
    const good = make();
    await good.controller.create(request, { title: 'x' });
    await good.controller.revoke(request, 'id');
    expect(good.meetings.create).toHaveBeenCalledWith(principal, { title: 'x' });
    expect(good.meetings.revoke).toHaveBeenCalledWith(principal, 'id');
  });
});
