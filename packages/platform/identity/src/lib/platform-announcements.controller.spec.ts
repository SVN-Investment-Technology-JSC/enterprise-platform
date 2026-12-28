import type { AuthenticatedPrincipal } from '@enterprise-platform/contracts-identity';
import { PlatformAnnouncementsController } from './platform-announcements.controller';
import type { PlatformAnnouncementsService } from './platform-announcements.service';
import type { PlatformIdentityService } from './platform-identity.service';

jest.mock('./platform-identity.service', () => ({
  PlatformIdentityService: class PlatformIdentityService {},
}));

const ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const TENANT = '11111111-1111-4111-8111-111111111111';
const admin = { kind: 'platform-admin', userId: 'admin-1', sessionId: 's', email: 'root@platform.local' } as AuthenticatedPrincipal;
const tenantUser = { ...admin, kind: 'tenant-user', tenantId: TENANT, tenantSlug: 'x', membershipId: 'm' } as AuthenticatedPrincipal;

function setup(principal: AuthenticatedPrincipal = admin) {
  const identity = { verifyAccessToken: jest.fn().mockResolvedValue(principal) } as unknown as PlatformIdentityService;
  const sent = { id: ID, tenantCount: 2 };
  const service = {
    list: jest.fn().mockResolvedValue([]),
    targets: jest.fn().mockResolvedValue([]),
    send: jest.fn().mockResolvedValue(sent),
    viewForTenant: jest.fn().mockResolvedValue({ id: ID }),
  };
  return { controller: new PlatformAnnouncementsController(identity, service as unknown as PlatformAnnouncementsService), service };
}

const request = (csrf = 'csrf') => ({ headers: { 'x-csrf-token': csrf }, cookies: { ep_access: 'access', ep_csrf: 'csrf' } }) as never;
const body = { id: ID, kind: 'holiday', title: ' Nghỉ Tết ', body: 'Nghỉ từ 28/1.', scope: 'all' };

describe('PlatformAnnouncementsController', () => {
  it('xem lịch sử, danh sách doanh nghiệp và gửi chỉ dành cho super admin; gửi cần CSRF và dữ liệu hợp lệ', async () => {
    const { controller, service } = setup();
    await expect(controller.list(request())).resolves.toEqual({ items: [] });
    await expect(controller.targets(request())).resolves.toEqual({ tenants: [] });
    await expect(controller.send(request('sai'), body)).rejects.toMatchObject({ status: 403 });
    await expect(controller.send(request(), { ...body, title: '' })).rejects.toMatchObject({ status: 400 });
    expect(service.send).not.toHaveBeenCalled();
    await expect(controller.send(request(), body)).resolves.toMatchObject({ id: ID });
    expect(service.send).toHaveBeenCalledWith({ id: ID, kind: 'holiday', title: 'Nghỉ Tết', body: 'Nghỉ từ 28/1.', scope: 'all' }, admin);

    const user = setup(tenantUser).controller;
    await expect(user.list(request())).rejects.toMatchObject({ status: 403 });
    await expect(user.targets(request())).rejects.toMatchObject({ status: 403 });
    await expect(user.send(request(), body)).rejects.toMatchObject({ status: 403 });
    await expect(setup().controller.list({ headers: {}, cookies: {} } as never)).rejects.toMatchObject({ status: 401 });
  });

  it('người dùng doanh nghiệp đọc thông báo theo doanh nghiệp của mình; super admin không dùng đường này', async () => {
    const { controller, service } = setup(tenantUser);
    await expect(controller.view(request(), ID)).resolves.toEqual({ id: ID });
    expect(service.viewForTenant).toHaveBeenCalledWith(ID, TENANT);
    await expect(controller.view(request(), 'khong-phai-uuid')).rejects.toMatchObject({ status: 404 });
    await expect(setup(admin).controller.view(request(), ID)).rejects.toMatchObject({ status: 403 });
  });
});
