import { generateKeyPairSync } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { CustomerTokens, IdentityTokens } from '@enterprise-platform/platform-connect';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import { SignJWT, importPKCS8 } from 'jose';

/**
 * NHẦM PRINCIPAL (ERP Connect): dựng ĐÚNG AppModule của `api`, DUYỆT TỰ ĐỘNG mọi route Express đã đăng ký, rồi gọi từng route bằng thẻ KHÁCH (Bearer và cookie
 * `ep_access`/`ep_connect`/`ep_connect_id`). Mọi route của nhân viên/nền tảng phải từ chối (401/403/404), không bao giờ 2xx và không bao giờ chạm tới DB (500 do kết nối
 * DB không có là dấu hiệu route đã đi qua cổng xác thực). Chiều ngược lại: thẻ nhân viên (JWT RS256 hợp lệ về chữ ký) không dùng được ở API khách.
 * Không cần DB: DB nền tảng trỏ tới cổng đóng nên mọi truy vấn lỗi kết nối.
 */
const PUBLIC_PREFIXES = ['/api/connect/v1/'];
/** Route công khai CÓ CHỦ ĐÍCH của nhân viên (đăng nhập, quên mật khẩu, JWKS, kiểm sống...): không yêu cầu thẻ nên thẻ khách không cần bị từ chối. */
const STAFF_PUBLIC = [/\/health/, /\/auth\/(login|refresh|logout|forgot|reset|password)/, /\/jwks/, /\/\.well-known\//, /\/login-theme/, /\/turnstile/, /\/internal\//, /^\/api$/, /\/auth\/.*(mobile|device|desktop)/, /\/desktop\//, /\/brand\/(icons|public)/, /\/limits\/support/, /\/identity\/(login|refresh)/, /\/platform\/v1\/(app|meetings\/guest|public\/mobile-app-version)/, /\/auth\/v1\/login-options/, /\/brand\/slots\/manifest/, /^\/api\/auth\/v1\/password\/forgot(\/(verify|resend))?$/];

interface RouteInfo {
  readonly method: string;
  readonly path: string;
}

function collectRoutes(app: NestExpressApplication): RouteInfo[] {
  const server = app.getHttpAdapter().getInstance() as { router?: { stack: unknown[] }; _router?: { stack: unknown[] } };
  const stack = (server.router ?? server._router)?.stack ?? [];
  const routes: RouteInfo[] = [];
  const walk = (layers: unknown[], prefix = '') => {
    for (const layer of layers as Array<{ route?: { path: string; methods: Record<string, boolean> }; handle?: { stack?: unknown[] } }>) {
      if (layer.route) {
        for (const method of Object.keys(layer.route.methods)) routes.push({ method: method.toUpperCase(), path: `${prefix}${layer.route.path}` });
      } else if (layer.handle?.stack) walk(layer.handle.stack, prefix);
    }
  };
  walk(stack);
  return routes;
}

describe('ERP Connect: nhầm principal ở toàn bộ route của api', () => {
  let app: NestExpressApplication;
  let base = '';
  const secret = 'principal-confusion-test-secret-0123456789abcdef';
  let customerToken = '';
  let identityToken = '';
  let staffJwt = '';

  beforeAll(async () => {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
    process.env['AUTH_PRIVATE_KEY'] = privateKey;
    process.env['AUTH_PUBLIC_KEY'] = publicKey;
    process.env['INTERNAL_SERVICE_TOKEN'] = secret;
    process.env['CONNECT_SESSION_SECRET'] = `${secret}-session`;
    process.env['PLATFORM_DATABASE_URL'] = 'postgresql://x:x@127.0.0.1:1/none';
    process.env['NODE_ENV'] = 'test';
    const { AppModule } = await import('./app.module.js');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>();
    app.use(cookieParser());
    app.setGlobalPrefix('api');
    await app.listen(0, '127.0.0.1');
    base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
    const uuid = '11111111-1111-4111-8111-111111111111';
    customerToken = (CustomerTokens.fromEnv() as CustomerTokens).issue({ tenantId: uuid, accountId: uuid, sessionId: uuid }).token;
    identityToken = (IdentityTokens.fromEnv() as IdentityTokens).issue({ identityId: uuid, sessionId: uuid }).token;
    staffJwt = await new SignJWT({ principal: { kind: 'tenant-user', userId: uuid, sessionId: uuid, tenantId: uuid, tenantSlug: 'x', membershipId: uuid, email: 'a@x.vn', displayName: 'A', roles: ['tenant-admin'], permissions: ['tenant.manage'] } })
      .setProtectedHeader({ alg: 'RS256' })
      .setSubject(uuid)
      .setIssuer('enterprise-platform')
      .setAudience('enterprise-platform-apps')
      .setIssuedAt()
      .setExpirationTime('10m')
      .sign(await importPKCS8(privateKey, 'RS256'));
  }, 120_000);
  afterAll(async () => app?.close());

  const call = async (route: RouteInfo, headers: Record<string, string>): Promise<number> => {
    const path = route.path.replace(/:[A-Za-z]+/g, '11111111-1111-4111-8111-111111111111');
    const response = await fetch(`${base}${path}`, { method: route.method, headers: { 'content-type': 'application/json', ...headers }, body: ['GET', 'HEAD', 'DELETE'].includes(route.method) ? undefined : '{}', signal: AbortSignal.timeout(8_000) }).catch(() => ({ status: 599 }));
    return response.status;
  };

  it('duyệt được danh sách route đầy đủ (gồm cả route nhân viên và route Connect)', () => {
    const routes = collectRoutes(app);
    // Quên mật khẩu là route công khai có chủ đích; email cá nhân và cấu hình thư Super admin thì vẫn phải bị kiểm như mọi route nhân viên/nền tảng.
    for (const path of ['/api/auth/v1/password/forgot', '/api/auth/v1/password/forgot/verify', '/api/auth/v1/password/forgot/resend'])
      expect(routes.some((r) => r.method === 'POST' && r.path === path)).toBe(true);
    expect(routes.some((r) => r.path === '/api/platform/v1/me/recovery-email')).toBe(true);
    expect(routes.some((r) => r.path === '/api/platform/v1/platform-settings/mail')).toBe(true);
    expect(routes.length).toBeGreaterThan(150);
    expect(routes.some((r) => r.path.startsWith('/api/platform/v1/chat'))).toBe(true);
    expect(routes.some((r) => r.path.startsWith('/api/platform/v1/connect/'))).toBe(true);
    expect(routes.some((r) => r.path.startsWith('/api/connect/v1/'))).toBe(true);
  });

  it('MỌI route nhân viên/nền tảng từ chối thẻ khách (tenant và danh tính), qua Bearer lẫn cookie', async () => {
    const routes = collectRoutes(app).filter((r) => !PUBLIC_PREFIXES.some((p) => r.path.startsWith(p)) && !STAFF_PUBLIC.some((re) => re.test(r.path)));
    expect(routes.length).toBeGreaterThan(100);
    const failures: string[] = [];
    for (const route of routes) {
      for (const [label, headers] of [
        ['bearer cx1', { authorization: `Bearer ${customerToken}` }],
        ['bearer cid1', { authorization: `Bearer ${identityToken}` }],
        ['cookie ep_access=cx1', { cookie: `ep_access=${customerToken}; ep_csrf=a`, 'x-csrf-token': 'a' }],
        ['cookie ep_connect', { cookie: `ep_connect=${customerToken}; ep_connect_id=${identityToken}; ep_csrf=a`, 'x-csrf-token': 'a' }],
      ] as Array<[string, Record<string, string>]>) {
        const status = await call(route, headers);
        if (![401, 403, 404, 400, 429].includes(status)) failures.push(`${route.method} ${route.path} [${label}] -> ${status}`);
      }
    }
    expect(failures).toEqual([]);
  }, 600_000);

  it('thẻ nhân viên (JWT RS256) và thẻ danh tính KHÔNG dùng được ở API dữ liệu của khách; thẻ tenant không dùng ở cổng danh tính', async () => {
    // Route dùng đúng thẻ TÀI KHOẢN/DANH TÍNH (cid1) hoặc công khai: account/*, personal/* (phiên, lời mời, xem trước), invite-preview — thẻ cid1 vào được là ĐÚNG,
    // nên không kiểm cid1 ở đây (thẻ nhân viên RS256 vẫn kiểm bị chặn ở khối riêng bên dưới).
    const identityAllowed = /\/(portal|guest\/start|auth\/(otp|refresh|logout|options)|pairing\/(start|claim)|identity\/(refresh|tenants|join|sessions|logout|phone|delete)|account\/|personal\/|invite-preview)/;
    const routes = collectRoutes(app).filter((r) => r.path.startsWith('/api/connect/v1/') && !identityAllowed.test(r.path));
    expect(routes.length).toBeGreaterThan(20);
    const failures: string[] = [];
    for (const route of routes) {
      for (const headers of [{ authorization: `Bearer ${staffJwt}` }, { cookie: `ep_connect=${staffJwt}` }, { authorization: `Bearer ${identityToken}` }] as Array<Record<string, string>>) {
        const status = await call(route, headers);
        if (![401, 403, 404, 400].includes(status)) failures.push(`${route.method} ${route.path} -> ${status}`);
      }
    }
    expect(failures).toEqual([]);

    // Thẻ NHÂN VIÊN (JWT RS256) không bao giờ dùng được ở route tài khoản/khách CÓ XÁC THỰC: phải bị từ chối, không chạm DB (không 500/2xx).
    // Trừ các route CÔNG KHAI của cổng khách (đăng nhập/đăng ký/chuyển tiếp/thoả thuận hiện hành/xem trước lời mời, trang mời `account/invite/*`): không có cổng xác thực nên trả 500 với mọi thẻ.
    const publicAccount = /\/(account\/(login|register|handoff|terms\/current|invite\/(phone|login|reset-password))|personal\/invite-preview|invite-preview)/;
    const staffFailures: string[] = [];
    const accountRoutes = collectRoutes(app).filter((r) => /\/api\/connect\/v1\/(account|personal)\//.test(r.path) && !publicAccount.test(r.path));
    expect(accountRoutes.length).toBeGreaterThan(8);
    for (const route of accountRoutes) {
      for (const headers of [{ authorization: `Bearer ${staffJwt}` }, { cookie: `ep_connect=${staffJwt}` }] as Array<Record<string, string>>) {
        const status = await call(route, headers);
        if (![401, 403, 404, 400].includes(status)) staffFailures.push(`${route.method} ${route.path} -> ${status}`);
      }
    }
    expect(staffFailures).toEqual([]);
    const identityRoutes = collectRoutes(app).filter((r) => /^\/api\/connect\/v1\/identity\/(tenants|sessions)/.test(r.path) && r.method === 'GET');
    for (const route of identityRoutes) {
      expect([401, 403]).toContain(await call(route, { authorization: `Bearer ${customerToken}` }));
      expect([401, 403]).toContain(await call(route, { authorization: `Bearer ${staffJwt}` }));
    }
  }, 300_000);
});
