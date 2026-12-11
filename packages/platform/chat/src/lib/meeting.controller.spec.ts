import { ForbiddenException } from '@nestjs/common';
import type { Request } from 'express';
import { MeetingController } from './meeting.controller.js';

jest.mock('@enterprise-platform/platform-identity', () => ({
  TenantCoreAccess: class TenantCoreAccess {},
  TenantLimitGate: class TenantLimitGate {},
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
      update: jest.fn().mockResolvedValue({ id: 'm', allowGuests: true }),
      guestLookup: jest.fn().mockResolvedValue({ id: 'm' }),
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

  it('tạo phòng họp cần feature.meeting_link: tắt thì 403 và không ghi gì; bật hoặc không có cổng thì tạo như cũ', async () => {
    const { access, meetings } = make();
    const forbidden = Object.assign(new Error('Tính năng họp bằng link chưa bật'), { status: 403 });
    const blocked = new MeetingController(access as never, meetings as never, { assertFeature: jest.fn().mockRejectedValue(forbidden) });
    await expect(blocked.create(request, { title: 'x' })).rejects.toMatchObject({ status: 403 });
    expect(meetings.create).not.toHaveBeenCalled();

    const assertFeature = jest.fn().mockResolvedValue(undefined);
    const allowed = new MeetingController(access as never, meetings as never, { assertFeature });
    await allowed.create(request, { title: 'x' });
    expect(assertFeature).toHaveBeenCalledWith('t', 'feature.meeting_link');
    expect(meetings.create).toHaveBeenCalledTimes(1);

    await new MeetingController(access as never, meetings as never).create(request, { title: 'y' });
    expect(meetings.create).toHaveBeenCalledTimes(2);
  });

  it('bật/tắt khách (PATCH) là thao tác ghi: qua CSRF và kiểm feature.meeting_link trước khi chạm dịch vụ', async () => {
    const failing = make(true);
    await expect(failing.controller.update(request, 'id', { allowGuests: true })).rejects.toThrow('csrf');
    expect(failing.meetings.update).not.toHaveBeenCalled();
    const { access, meetings } = make();
    const assertFeature = jest.fn().mockResolvedValue(undefined);
    await new MeetingController(access as never, meetings as never, { assertFeature }).update(request, 'id', { allowGuests: true });
    expect(assertFeature).toHaveBeenCalledWith('t', 'feature.meeting_link');
    expect(meetings.update).toHaveBeenCalledWith(principal, 'id', { allowGuests: true });
  });

  it('tắt cho khách luôn được phép dù gói mất tính năng; bật thì phải qua cổng feature.meeting_link', async () => {
    const { access, meetings } = make();
    const forbidden = Object.assign(new Error('Tính năng họp bằng link chưa bật'), { status: 403 });
    const assertFeature = jest.fn().mockRejectedValue(forbidden);
    const blocked = new MeetingController(access as never, meetings as never, { assertFeature });
    await expect(blocked.update(request, 'id', { allowGuests: true })).rejects.toMatchObject({ status: 403 });
    expect(meetings.update).not.toHaveBeenCalled();
    await blocked.update(request, 'id', { allowGuests: false });
    expect(assertFeature).toHaveBeenCalledTimes(1);
    expect(meetings.update).toHaveBeenCalledWith(principal, 'id', { allowGuests: false });
  });

  it('link khách của gói đã mất feature.meeting_link không còn vào được (404 chung)', async () => {
    const saved = process.env['INTERNAL_SERVICE_TOKEN'];
    try {
      process.env['INTERNAL_SERVICE_TOKEN'] = 'svc-secret';
      const { access, meetings } = make();
      const request = { headers: { 'x-service-token': 'svc-secret' } } as unknown as Request;
      const off = new MeetingController(access as never, meetings as never, {
        assertFeature: jest.fn().mockRejectedValue(new ForbiddenException('tắt')),
      });
      await expect(off.guest(request, 't', 'c')).rejects.toMatchObject({ status: 404 });
      expect(meetings.guestLookup).not.toHaveBeenCalled();
      const on = new MeetingController(access as never, meetings as never, { assertFeature: jest.fn().mockResolvedValue(undefined) });
      await on.guest(request, 't', 'c');
      expect(meetings.guestLookup).toHaveBeenCalledWith('t', 'c');
    } finally {
      if (saved === undefined) delete process.env['INTERNAL_SERVICE_TOKEN'];
      else process.env['INTERNAL_SERVICE_TOKEN'] = saved;
    }
  });

  it('đường nội bộ tra cuộc họp cho khách: bắt buộc x-service-token khớp INTERNAL_SERVICE_TOKEN; thiếu biến môi trường thì từ chối hết', async () => {
    const saved = process.env['INTERNAL_SERVICE_TOKEN'];
    try {
      const { meetings, controller } = make();
      const withToken = (token?: string) => ({ headers: token === undefined ? {} : { 'x-service-token': token } }) as unknown as Request;
      delete process.env['INTERNAL_SERVICE_TOKEN'];
      await expect(controller.guest(withToken('bất kỳ'), 't', 'c')).rejects.toMatchObject({ status: 401 });
      process.env['INTERNAL_SERVICE_TOKEN'] = 'svc-secret';
      await expect(controller.guest(withToken(), 't', 'c')).rejects.toMatchObject({ status: 401 });
      await expect(controller.guest(withToken('sai'), 't', 'c')).rejects.toMatchObject({ status: 401 });
      expect(meetings.guestLookup).not.toHaveBeenCalled();
      await controller.guest(withToken('svc-secret'), 't', 'c');
      expect(meetings.guestLookup).toHaveBeenCalledWith('t', 'c');
    } finally {
      if (saved === undefined) delete process.env['INTERNAL_SERVICE_TOKEN'];
      else process.env['INTERNAL_SERVICE_TOKEN'] = saved;
    }
  });
});
