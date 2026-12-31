import type { AddressInfo } from 'node:net';
import { Body, Controller, ForbiddenException, Get, Inject, Module, NotFoundException, Param, Post, Query, Req, UnauthorizedException, type MiddlewareConsumer, type NestModule } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import type { Request } from 'express';
import { ConnectAuthService } from './connect-auth.service.js';
import type { CustomerPrincipal } from './connect-deps.js';
import { configurePartnerRouter, ConnectPartnerController } from './connect-partner.controller.js';
import { ConnectPartnerGroupInvites } from './connect-partner-invite.service.js';
import { isPartnerUrl, partnerPrincipalOf, splitPartnerPath } from './connect-partner-request.js';
import { ConnectPartnerBridge } from './connect-partner.service.js';
import { CustomerTokens, IdentityTokens } from './customer-tokens.js';

const TENANT_B = '22222222-2222-4222-8222-222222222222';
const TENANT_C = '33333333-3333-4333-8333-333333333333';
const ACCOUNT = '44444444-4444-4444-8444-444444444444';
const SESSION = '55555555-5555-4555-8555-555555555555';
const STAFF = { tenantId: '11111111-1111-4111-8111-111111111111', tenantSlug: 'cty-a', userId: '66666666-6666-4666-8666-666666666666', displayName: 'Hồ Thọ' };
const PRINCIPAL: CustomerPrincipal = { kind: 'customer', tenantId: TENANT_B, accountId: ACCOUNT, sessionId: SESSION, displayName: 'Hồ Thọ' };

const bridge = {
  staff: jest.fn(async (request: Request) => {
    if (request.headers['authorization'] !== 'Bearer staff-jwt' && !String(request.headers['cookie'] ?? '').includes('ep_access=staff-jwt')) throw new UnauthorizedException('Vui lòng đăng nhập.');
    return STAFF;
  }),
  requireCsrf: jest.fn((request: Request) => {
    if (request.headers['authorization']?.startsWith('Bearer ')) return;
    if (request.headers['x-csrf-token'] !== 'csrf-ok') throw new ForbiddenException('Thiếu mã chống giả mạo yêu cầu.');
  }),
  principalFor: jest.fn(async (_staff: unknown, tenantCode: string): Promise<CustomerPrincipal> => {
    if (tenantCode === 'cty-b') return PRINCIPAL;
    if (tenantCode === 'bi-khoa') throw new ForbiddenException('Tài khoản đã bị khoá');
    throw new NotFoundException('Bạn chưa là khách của doanh nghiệp này.');
  }),
  tenants: jest.fn(async () => [{ tenantCode: 'cty-b', tenantName: 'Công ty B', logoUrl: null, unread: 2, customerId: ACCOUNT }]),
  join: jest.fn(),
  preview: jest.fn(),
  conversations: jest.fn(),
};

const invites = {
  options: jest.fn(async () => ({ canInvite: true, requireApproval: true, groupTitle: 'Dự án kho', tenantName: 'Công ty B', companyName: 'Công ty A', colleagues: [] })),
  invite: jest.fn(async () => ({ invited: 2, skipped: 0, requireApproval: true, expiresAt: '2027-01-07T00:00:00.000Z' })),
};

const customerTokens = new CustomerTokens('partner-router-test-secret-0123456789abcdef');
// ConnectAuthService THẬT (chỉ phần nhận diện): request cầu nối trả principal đã dựng, request khách thường đọc thẻ khách.
const auth = new ConnectAuthService({ pool: async () => ({ query: async () => ({ rows: [] }) }), transaction: async () => undefined } as never, {} as never, { assertFeature: async () => undefined, assertWithin: async () => undefined }, {} as never, customerTokens, new IdentityTokens('partner-router-test-secret-0123456789abcdef'), null);
const handled: string[] = [];

@Controller('connect/v1')
class FakeCustomerController {
  constructor(@Inject(ConnectAuthService) private readonly authService: ConnectAuthService) {}

  @Get('chat/conversations')
  async list(@Req() request: Request, @Query() query: Record<string, string>) {
    handled.push('list');
    return { principal: await this.authService.principal(request), query, url: request.url };
  }

  @Post('chat/conversations/:id/messages')
  async send(@Req() request: Request, @Param('id') id: string, @Body() body: unknown) {
    handled.push('send');
    const principal = await this.authService.principal(request);
    this.authService.requireCsrf(request);
    return { principal, id, body };
  }

  @Get('account/me')
  accountMe() {
    handled.push('account');
    return { leaked: true };
  }

  @Post('auth/otp/request')
  otp() {
    handled.push('otp');
    return { leaked: true };
  }
}

@Module({ controllers: [FakeCustomerController, ConnectPartnerController], providers: [{ provide: ConnectPartnerBridge, useValue: bridge }, { provide: ConnectPartnerGroupInvites, useValue: invites }, { provide: ConnectAuthService, useValue: auth }] })
class PartnerTestModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    configurePartnerRouter(consumer);
  }
}

describe('ConnectPartnerRouter: đổi đường cầu nối sang route khách (Nest + Express thật, tiền tố api)', () => {
  let app: INestApplication;
  let base = '';
  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [PartnerTestModule] }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.setGlobalPrefix('api');
    await app.listen(0, '127.0.0.1');
    base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
  }, 60_000);
  afterAll(async () => app?.close());
  beforeEach(() => {
    handled.length = 0;
    jest.clearAllMocks();
  });

  const call = (path: string, init: RequestInit = {}) => fetch(`${base}${path}`, { ...init, headers: { 'content-type': 'application/json', ...(init.headers as Record<string, string> | undefined) } });

  it('GET hội thoại qua cầu nối: route khách nhận principal của doanh nghiệp B do máy chủ dựng, giữ truy vấn', async () => {
    const response = await call('/api/platform/v1/connect/partner/cty-b/chat/conversations?before=abc', { headers: { authorization: 'Bearer staff-jwt' } });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { principal: CustomerPrincipal; query: Record<string, string>; url: string };
    expect(body.principal).toEqual(PRINCIPAL);
    expect(body.query).toEqual({ before: 'abc' });
    expect(body.url).toBe('/api/connect/v1/chat/conversations?before=abc');
    expect(bridge.principalFor).toHaveBeenCalledWith(STAFF, 'cty-b', expect.objectContaining({ userAgent: expect.any(String) }));
    expect(bridge.requireCsrf).not.toHaveBeenCalled();
  });

  it('POST cần CSRF của NHÂN VIÊN (cookie); Bearer của app miễn; thân và tham số đường giữ nguyên', async () => {
    const id = '77777777-7777-4777-8777-777777777777';
    const denied = await call(`/api/platform/v1/connect/partner/cty-b/chat/conversations/${id}/messages`, { method: 'POST', headers: { cookie: 'ep_access=staff-jwt' }, body: JSON.stringify({ body: 'Chào' }) });
    expect(denied.status).toBe(403);
    expect(handled).toEqual([]);
    const ok = await call(`/api/platform/v1/connect/partner/cty-b/chat/conversations/${id}/messages`, { method: 'POST', headers: { cookie: 'ep_access=staff-jwt', 'x-csrf-token': 'csrf-ok' }, body: JSON.stringify({ body: 'Chào' }) });
    expect(ok.status).toBe(201);
    expect(await ok.json()).toEqual({ principal: PRINCIPAL, id, body: { body: 'Chào' } });
    const app = await call(`/api/platform/v1/connect/partner/cty-b/chat/conversations/${id}/messages`, { method: 'POST', headers: { authorization: 'Bearer staff-jwt' }, body: JSON.stringify({ body: 'Từ app' }) });
    expect(app.status).toBe(201);
  });

  it('chưa đăng nhập ERP (kể cả cầm thẻ khách cx1 hợp lệ của doanh nghiệp khác) → 401, route khách không chạy', async () => {
    const cx1 = customerTokens.issue({ tenantId: TENANT_C, accountId: ACCOUNT, sessionId: SESSION }).token;
    for (const headers of [{}, { authorization: `Bearer ${cx1}` }, { cookie: `ep_connect=${cx1}` }] as Array<Record<string, string>>) {
      const response = await call('/api/platform/v1/connect/partner/cty-b/chat/conversations', { headers });
      expect(response.status).toBe(401);
    }
    expect(handled).toEqual([]);
    expect(bridge.principalFor).not.toHaveBeenCalled();
  });

  it('đường ngoài danh sách cho phép (tài khoản, OTP, danh tính, ghép máy, vùng Cá nhân) → 404, route khách không chạy', async () => {
    for (const [method, path] of [['GET', 'account/me'], ['POST', 'auth/otp/request'], ['GET', 'identity/tenants'], ['POST', 'pairing/start'], ['GET', 'personal/home'], ['GET', 'sessions'], ['GET', 'chat/../account/me']] as const) {
      const response = await call(`/api/platform/v1/connect/partner/cty-b/${path}`, { method, headers: { authorization: 'Bearer staff-jwt' }, ...(method === 'POST' ? { body: '{}' } : {}) });
      expect([404]).toContain(response.status);
    }
    expect(handled).toEqual([]);
  });

  it('không có liên kết với doanh nghiệp (hoặc công ty của chính mình, doanh nghiệp tắt Connect) → 404; bị doanh nghiệp khoá → 403', async () => {
    expect((await call('/api/platform/v1/connect/partner/cty-khac/chat/conversations', { headers: { authorization: 'Bearer staff-jwt' } })).status).toBe(404);
    expect((await call('/api/platform/v1/connect/partner/bi-khoa/chat/conversations', { headers: { authorization: 'Bearer staff-jwt' } })).status).toBe(403);
    expect(handled).toEqual([]);
  });

  it('mã doanh nghiệp/tenant id do client gửi kèm (truy vấn, header) không đổi principal: chỉ mã trên đường dẫn + liên kết quyết định', async () => {
    const response = await call(`/api/platform/v1/connect/partner/cty-b/chat/conversations?tenantId=${TENANT_C}&tenantCode=cty-c`, { headers: { authorization: 'Bearer staff-jwt', 'x-tenant-id': TENANT_C } });
    const body = (await response.json()) as { principal: CustomerPrincipal };
    expect(body.principal.tenantId).toBe(TENANT_B);
    expect(bridge.principalFor).toHaveBeenCalledTimes(1);
    expect(bridge.principalFor.mock.calls[0][1]).toBe('cty-b');
  });

  it('route riêng `partner/tenants` không bị bộ định tuyến chặn', async () => {
    const response = await call('/api/platform/v1/connect/partner/tenants', { headers: { authorization: 'Bearer staff-jwt' } });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ tenants: [expect.objectContaining({ tenantCode: 'cty-b' })] });
  });

  it('mời đồng nghiệp vào nhóm: `group-invite-options` (GET) và `group-invite` (POST, CSRF nhân viên) là route riêng, không bị đổi sang route khách', async () => {
    const conversationId = '77777777-7777-4777-8777-777777777777';
    const options = await call(`/api/platform/v1/connect/partner/group-invite-options?tenantCode=cty-b&conversationId=${conversationId}`, { headers: { authorization: 'Bearer staff-jwt' } });
    expect(options.status).toBe(200);
    expect(await options.json()).toEqual(expect.objectContaining({ canInvite: true, groupTitle: 'Dự án kho' }));
    expect(invites.options).toHaveBeenCalledWith(STAFF, 'cty-b', conversationId, expect.objectContaining({ userAgent: expect.any(String) }));
    const body = { tenantCode: 'cty-b', conversationId, userIds: ['88888888-8888-4888-8888-888888888888'] };
    const denied = await call('/api/platform/v1/connect/partner/group-invite', { method: 'POST', headers: { cookie: 'ep_access=staff-jwt' }, body: JSON.stringify(body) });
    expect(denied.status).toBe(403);
    expect(invites.invite).not.toHaveBeenCalled();
    const ok = await call('/api/platform/v1/connect/partner/group-invite', { method: 'POST', headers: { cookie: 'ep_access=staff-jwt', 'x-csrf-token': 'csrf-ok' }, body: JSON.stringify(body) });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual(expect.objectContaining({ invited: 2 }));
    expect(invites.invite).toHaveBeenCalledWith(STAFF, body, expect.anything());
    expect((await call('/api/platform/v1/connect/partner/group-invite-options', {})).status).toBe(401);
    expect(handled).toEqual([]);
  });

  it('route khách gọi thẳng (không qua cầu nối) vẫn đòi thẻ khách như cũ', async () => {
    expect((await call('/api/connect/v1/chat/conversations', { headers: { authorization: 'Bearer staff-jwt' } })).status).toBe(401);
  });
});

describe('connect-partner-request', () => {
  it('tách đường cầu nối và dựng đường khách', () => {
    expect(splitPartnerPath('/api/platform/v1/connect/partner/cty-b/chat/conversations/abc/messages?before=x')).toEqual({ tenantCode: 'cty-b', rest: 'chat/conversations/abc/messages', rewritten: '/api/connect/v1/chat/conversations/abc/messages?before=x' });
    expect(splitPartnerPath('/api/platform/v1/connect/partner/tenants')).toBeNull();
    expect(splitPartnerPath('/api/platform/v1/connect/partner/join')).toBeNull();
    expect(splitPartnerPath('/api/platform/v1/connect/partner/group-invite-options?tenantCode=cty-b')).toBeNull();
    expect(splitPartnerPath('/api/platform/v1/connect/chat/conversations')).toBeNull();
    expect(isPartnerUrl('/api/platform/v1/connect/partner/cty-b/chat/conversations')).toBe(true);
    expect(isPartnerUrl('/api/connect/v1/chat/conversations')).toBe(false);
  });

  it('principal của cầu nối chỉ đọc được từ chính request đã đánh dấu (không từ thuộc tính client đặt)', () => {
    const request = { headers: {}, bridged: PRINCIPAL } as object;
    expect(partnerPrincipalOf(request)).toBeNull();
  });
});
