import { jwtVerify } from 'jose';
import type { ExecutionContext } from '@nestjs/common';
import type { TenantDatabaseRegistry } from '@enterprise-platform/adapter-database';
import {
  StorageSecrets,
  TenantStorageRouter,
  type StreamingStorage,
} from '@enterprise-platform/module-shared';
import { SharedAccessGuard } from './shared-access.guard';

const secrets = StorageSecrets.fromSecret('khoa-goc-du-dai-cho-test-0123456789abcdef');
const router = new TenantStorageRouter(
  { storageSettings: { get: async () => undefined, save: async () => undefined } },
  { secrets, platform: {} as StreamingStorage },
);

jest.mock('jose', () => ({
  createRemoteJWKSet: jest.fn(),
  jwtVerify: jest.fn(),
}));

describe('SharedAccessGuard route nội bộ', () => {
  const originalFetch = global.fetch;
  const originalToken = process.env.INTERNAL_SERVICE_TOKEN;
  beforeEach(() => {
    process.env.INTERNAL_SERVICE_TOKEN = 'dung';
  });
  afterEach(() => {
    global.fetch = originalFetch;
    if (originalToken === undefined) delete process.env.INTERNAL_SERVICE_TOKEN;
    else process.env.INTERNAL_SERVICE_TOKEN = originalToken;
  });

  function setup(headers: Record<string, string>, path = '/api/shared/v1/internal/storage/capacity-check') {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ database: { tenantId: 't1' } }),
    });
    const register = jest.fn();
    const guard = new SharedAccessGuard({ register } as unknown as TenantDatabaseRegistry, router);
    const request = {
      path,
      method: 'POST',
      headers,
      cookies: {},
      sharedActor: undefined as undefined | Record<string, unknown>,
    };
    const context = { switchToHttp: () => ({ getRequest: () => request }) } as unknown as ExecutionContext;
    return { guard, request, context, register };
  }

  it('thiếu hoặc sai service token thì 401', async () => {
    const missing = setup({ 'x-tenant-id': 't1' });
    await expect(missing.guard.canActivate(missing.context)).rejects.toMatchObject({ status: 401 });
    const wrong = setup({ 'x-service-token': 'sai', 'x-tenant-id': 't1' });
    await expect(wrong.guard.canActivate(wrong.context)).rejects.toMatchObject({ status: 401 });
  });

  it('chưa cấu hình INTERNAL_SERVICE_TOKEN thì từ chối cả header rỗng', async () => {
    delete process.env.INTERNAL_SERVICE_TOKEN;
    const { guard, context } = setup({ 'x-service-token': '', 'x-tenant-id': 't1' });
    await expect(guard.canActivate(context)).rejects.toMatchObject({ status: 401 });
  });

  it('thiếu tenant thì 403', async () => {
    const { guard, context } = setup({ 'x-service-token': 'dung' });
    await expect(guard.canActivate(context)).rejects.toMatchObject({ status: 403 });
  });

  it('token và tenant đúng thì cho qua với actor hệ thống không có quyền nào', async () => {
    const { guard, context, request, register } = setup({ 'x-service-token': 'dung', 'x-tenant-id': 't1' });
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(register).toHaveBeenCalledWith({ tenantId: 't1' });
    expect(request.sharedActor).toMatchObject({
      tenantId: 't1',
      isTenantAdmin: false,
      canManage: false,
      canWriteDocuments: false,
      canDeleteDocuments: false,
    });
  });

  it('route người dùng không nhận service token: thiếu CSRF thì 403', async () => {
    const { guard, context } = setup({ 'x-service-token': 'dung', 'x-tenant-id': 't1' }, '/api/shared/v1/folders');
    await expect(guard.canActivate(context)).rejects.toMatchObject({ status: 403 });
  });
});

describe('SharedAccessGuard chia sẻ thư mục', () => {
  const originalFetch = global.fetch;
  afterEach(() => { global.fetch = originalFetch; });

  it('quyền chia sẻ chỉ mở PUT chia sẻ và không cấp quyền ghi tài liệu', async () => {
    jest.mocked(jwtVerify).mockResolvedValue({
      payload: { principal: { kind: 'tenant-user', userId: 'u1', sessionId: 's1', tenantId: 't1' } },
    } as unknown as Awaited<ReturnType<typeof jwtVerify>>);
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        allowed: true,
        database: { tenantId: 't1' },
        principal: { tenantId: 't1', userId: 'u1', roles: [], permissions: ['shared.folder.share'] },
      }),
    });
    const guard = new SharedAccessGuard({ register: jest.fn() } as unknown as TenantDatabaseRegistry, router);
    const request = {
      method: 'PUT', path: '/api/shared/v1/folders/f1/shares',
      headers: { authorization: 'Bearer token', 'x-csrf-token': 'csrf' },
      cookies: { ep_csrf: 'csrf' },
      sharedActor: undefined,
    };
    const context = { switchToHttp: () => ({ getRequest: () => request }) } as unknown as ExecutionContext;
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(request.sharedActor).toMatchObject({ canShareFolders: true, canWriteDocuments: false });
    request.path = '/api/shared/v1/folders/f1';
    await expect(guard.canActivate(context)).rejects.toMatchObject({ status: 403 });
  });
});

describe('SharedAccessGuard route chuyển tiếp tệp', () => {
  const originalFetch = global.fetch;
  const originalToken = process.env.INTERNAL_SERVICE_TOKEN;
  beforeEach(() => {
    process.env.INTERNAL_SERVICE_TOKEN = 'dung';
  });
  afterEach(() => {
    global.fetch = originalFetch;
    if (originalToken === undefined) delete process.env.INTERNAL_SERVICE_TOKEN;
    else process.env.INTERNAL_SERVICE_TOKEN = originalToken;
  });

  const ticket = (operation: 'get' | 'put', expiresIn = 300) =>
    secrets.signTicket({ t: 't9', k: 'tenants/t9/shared/a/v1-x.pdf', o: operation, e: Math.floor(Date.now() / 1000) + expiresIn });

  function setup(method: string, token: string, registered = false) {
    global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ database: { tenantId: 't9' } }) });
    const register = jest.fn();
    const require = jest.fn(() => {
      if (!registered) throw new Error('chưa đăng ký');
      return { tenantId: 't9' };
    });
    const guard = new SharedAccessGuard({ register, require } as unknown as TenantDatabaseRegistry, router);
    const request = { path: `/api/shared/v1/files/${token}`, method, headers: {}, cookies: {}, sharedActor: undefined };
    const context = { switchToHttp: () => ({ getRequest: () => request }) } as unknown as ExecutionContext;
    return { guard, context, request, register };
  }

  it('phiếu hợp lệ thì mở DB của tenant trong phiếu, không cần phiên đăng nhập hay CSRF, không gắn actor', async () => {
    const { guard, context, request, register } = setup('PUT', ticket('put'));
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(register).toHaveBeenCalledWith({ tenantId: 't9' });
    expect(request.sharedActor).toBeUndefined();
  });

  it('DB đã đăng ký thì không hỏi lại Platform', async () => {
    const { guard, context, register } = setup('GET', ticket('get'), true);
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(global.fetch).not.toHaveBeenCalled();
    expect(register).not.toHaveBeenCalled();
  });

  it('phiếu sai chữ ký, hết hạn, hay dùng sai thao tác thì 403', async () => {
    // Đổi ký tự ĐẦU của chữ ký (6 bit có nghĩa). Không đổi ký tự cuối: chữ ký HMAC-SHA256 dài 43 ký tự base64url và ký
    // tự cuối chỉ có 4 bit có nghĩa, nên đổi A/B/C/D cho nhau vẫn giải mã ra đúng chuỗi byte cũ và phiếu vẫn hợp lệ
    // (khoảng 6% số lần chạy), làm test lúc đỏ lúc xanh.
    const [payload, signature] = ticket('get').split('.');
    const forged = `${payload}.${signature[0] === 'A' ? 'B' : 'A'}${signature.slice(1)}`;
    for (const [method, token] of [
      ['GET', forged],
      ['GET', ticket('get', -10)],
      ['GET', ticket('put')],
      ['DELETE', ticket('get')],
    ] as const) {
      const { guard, context } = setup(method, token);
      await expect(guard.canActivate(context)).rejects.toMatchObject({ status: 403 });
    }
  });
});

describe('SharedAccessGuard route đọc sẵn của Trợ lý', () => {
  const originalFetch = global.fetch;
  const original = { internal: process.env.INTERNAL_SERVICE_TOKEN, index: process.env.ASSISTANT_INDEX_TOKEN };
  beforeEach(() => {
    process.env.INTERNAL_SERVICE_TOKEN = 'chung';
    process.env.ASSISTANT_INDEX_TOKEN = 'rieng-cho-tro-ly';
  });
  afterEach(() => {
    global.fetch = originalFetch;
    for (const [name, value] of [
      ['INTERNAL_SERVICE_TOKEN', original.internal],
      ['ASSISTANT_INDEX_TOKEN', original.index],
    ] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  const INDEX_PATH = '/api/shared/v1/internal/assistant-index/documents';

  function setup(headers: Record<string, string>, path = INDEX_PATH, method = 'GET') {
    global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ database: { tenantId: 't1' } }) });
    const register = jest.fn();
    const guard = new SharedAccessGuard({ register } as unknown as TenantDatabaseRegistry, router);
    const request = { path, method, headers, cookies: {}, sharedActor: undefined as undefined | Record<string, unknown> };
    const context = { switchToHttp: () => ({ getRequest: () => request }) } as unknown as ExecutionContext;
    return { guard, request, context, register };
  }

  it('token riêng và tenant đúng thì cho qua với actor đọc sẵn không có quyền người dùng nào', async () => {
    const { guard, context, request, register } = setup({ 'x-service-token': 'rieng-cho-tro-ly', 'x-tenant-id': 't1' });
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(register).toHaveBeenCalledWith({ tenantId: 't1' });
    expect(request.sharedActor).toMatchObject({
      tenantId: 't1',
      assistantIndex: true,
      isTenantAdmin: false,
      canManage: false,
      canWriteDocuments: false,
      canDeleteDocuments: false,
    });
  });

  it('token nội bộ chung không mở được route đọc sẵn', async () => {
    for (const path of [INDEX_PATH, '/api/shared/v1/internal/assistant-index/folders', '/api/shared/V1/Internal/Assistant-Index/folders']) {
      const { guard, context, register } = setup({ 'x-service-token': 'chung', 'x-tenant-id': 't1' }, path);
      // Phải bị chặn ở nhánh đọc sẵn (sai token), không phải ở nhánh người dùng (thiếu phiên), kể cả khi viết hoa.
      await expect(guard.canActivate(context)).rejects.toMatchObject({ status: 401, response: { code: 'SERVICE_IDENTITY_INVALID' } });
      expect(register).not.toHaveBeenCalled();
    }
  });

  it('token riêng không mở được route nội bộ nào khác', async () => {
    for (const [path, method] of [
      ['/api/shared/v1/internal/storage/capacity-check', 'POST'],
      ['/api/shared/v1/internal/filings/documents', 'POST'],
      ['/api/shared/v1/internal/filings/documents/d1/download', 'GET'],
    ] as const) {
      const { guard, context, register } = setup({ 'x-service-token': 'rieng-cho-tro-ly', 'x-tenant-id': 't1' }, path, method);
      await expect(guard.canActivate(context)).rejects.toMatchObject({ status: 401 });
      expect(register).not.toHaveBeenCalled();
    }
  });

  it('chưa đặt ASSISTANT_INDEX_TOKEN (hay đặt rỗng) thì từ chối hết, kể cả header rỗng và token chung', async () => {
    for (const value of [undefined, '']) {
      if (value === undefined) delete process.env.ASSISTANT_INDEX_TOKEN;
      else process.env.ASSISTANT_INDEX_TOKEN = value;
      for (const token of ['', 'chung', 'rieng-cho-tro-ly']) {
        const { guard, context } = setup({ 'x-service-token': token, 'x-tenant-id': 't1' });
        await expect(guard.canActivate(context)).rejects.toMatchObject({ status: 401 });
      }
    }
  });

  it('cấu hình nhầm hai token giống nhau thì route đọc sẵn đóng', async () => {
    process.env.ASSISTANT_INDEX_TOKEN = 'chung';
    const { guard, context } = setup({ 'x-service-token': 'chung', 'x-tenant-id': 't1' });
    await expect(guard.canActivate(context)).rejects.toMatchObject({ status: 401 });
  });

  it('thiếu tenant thì 403', async () => {
    const { guard, context } = setup({ 'x-service-token': 'rieng-cho-tro-ly' });
    await expect(guard.canActivate(context)).rejects.toMatchObject({ status: 403 });
  });

  it('token chung vẫn mở route nội bộ cũ, actor không mang cờ đọc sẵn', async () => {
    const { guard, context, request } = setup(
      { 'x-service-token': 'chung', 'x-tenant-id': 't1' },
      '/api/shared/v1/internal/storage/capacity-check',
      'POST',
    );
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(request.sharedActor?.['assistantIndex']).toBeUndefined();
  });
});

describe('SharedAccessGuard bật tắt cờ Trợ lý được đọc', () => {
  const originalFetch = global.fetch;
  afterEach(() => { global.fetch = originalFetch; });

  function setup(permissions: string[], roles: string[] = []) {
    jest.mocked(jwtVerify).mockResolvedValue({
      payload: { principal: { kind: 'tenant-user', userId: 'u1', sessionId: 's1', tenantId: 't1' } },
    } as unknown as Awaited<ReturnType<typeof jwtVerify>>);
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        allowed: true,
        database: { tenantId: 't1' },
        principal: { tenantId: 't1', userId: 'u1', roles, permissions },
      }),
    });
    const guard = new SharedAccessGuard({ register: jest.fn() } as unknown as TenantDatabaseRegistry, router);
    const request = {
      method: 'PUT', path: '/api/shared/v1/folders/f1/assistant-readable',
      headers: { authorization: 'Bearer token', 'x-csrf-token': 'csrf' } as Record<string, string>,
      cookies: { ep_csrf: 'csrf' },
      sharedActor: undefined as undefined | Record<string, unknown>,
    };
    const context = { switchToHttp: () => ({ getRequest: () => request }) } as unknown as ExecutionContext;
    return { guard, request, context };
  }

  it('quản trị kho (chỉ shared.manage) qua guard, actor mang canManage để tầng application cho đổi cờ', async () => {
    const { guard, context, request } = setup(['shared.manage']);
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(request.sharedActor).toMatchObject({ canManage: true });
    expect(request.sharedActor?.['assistantIndex']).toBeUndefined();
  });

  it('thiếu CSRF thì 403 như mọi lời gọi ghi', async () => {
    const { guard, context, request } = setup(['shared.manage']);
    request.headers = { authorization: 'Bearer token' };
    await expect(guard.canActivate(context)).rejects.toMatchObject({ status: 403 });
  });

  it('người chỉ có quyền đọc bị chặn ngay ở guard', async () => {
    const { guard, context } = setup(['shared.read']);
    await expect(guard.canActivate(context)).rejects.toMatchObject({ status: 403 });
  });
});

describe('SharedAccessGuard: Google Drive cá nhân', () => {
  const originalFetch = global.fetch;
  afterEach(() => { global.fetch = originalFetch; });

  function setup(permissions: string[], method: string, path: string) {
    jest.mocked(jwtVerify).mockResolvedValue({
      payload: { principal: { kind: 'tenant-user', userId: 'u1', sessionId: 's1', tenantId: 't1' } },
    } as unknown as Awaited<ReturnType<typeof jwtVerify>>);
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        allowed: true,
        database: { tenantId: 't1' },
        principal: { tenantId: 't1', userId: 'u1', roles: [], permissions },
      }),
    });
    const guard = new SharedAccessGuard({ register: jest.fn() } as unknown as TenantDatabaseRegistry, router);
    const request = {
      method, path,
      headers: { authorization: 'Bearer token', 'x-csrf-token': 'csrf' } as Record<string, string>,
      cookies: { ep_csrf: 'csrf' },
      sharedActor: undefined as undefined | Record<string, unknown>,
    };
    const context = { switchToHttp: () => ({ getRequest: () => request }) } as unknown as ExecutionContext;
    return { guard, request, context };
  }

  it('người chỉ có quyền xem vẫn kết nối, ngắt kết nối và thêm lối tắt Google Drive của chính mình (quyền chi tiết kiểm ở tầng application)', async () => {
    for (const [method, path] of [
      ['POST', '/api/shared/v1/google-drive/connect'],
      ['DELETE', '/api/shared/v1/google-drive/connection'],
      ['POST', '/api/shared/v1/google-drive/shortcuts'],
      ['GET', '/api/shared/v1/google-drive/status'],
    ] as const) {
      const { guard, context, request } = setup(['shared.read'], method, path);
      await expect(guard.canActivate(context)).resolves.toBe(true);
      expect(request.sharedActor).toMatchObject({ userId: 'u1', canWriteDocuments: false, canDownloadDocuments: false });
    }
  });

  it('ngoại lệ chỉ áp cho đường Google Drive: các thao tác ghi khác của người chỉ xem vẫn bị chặn', async () => {
    for (const path of ['/api/shared/v1/documents', '/api/shared/v1/google-drive-gia/x', '/api/shared/v1/folders/f1/google-drive', '/api/shared/v1/documents/v1/google-drive/x']) {
      const { guard, context } = setup(['shared.read'], 'POST', path);
      await expect(guard.canActivate(context)).rejects.toMatchObject({ status: 403 });
    }
  });

  it('vẫn đòi CSRF với thao tác ghi Google Drive và đòi đăng nhập quyền shared.read', async () => {
    const { guard, context, request } = setup(['shared.read'], 'POST', '/api/shared/v1/google-drive/connect');
    request.headers = { authorization: 'Bearer token' };
    await expect(guard.canActivate(context)).rejects.toMatchObject({ status: 403 });
  });
});

describe('SharedAccessGuard: callback OAuth của Google (không có phiên đăng nhập)', () => {
  const originalFetch = global.fetch;
  const originalToken = process.env.INTERNAL_SERVICE_TOKEN;
  beforeEach(() => {
    process.env.INTERNAL_SERVICE_TOKEN = 'dung';
  });
  afterEach(() => {
    global.fetch = originalFetch;
    if (originalToken === undefined) delete process.env.INTERNAL_SERVICE_TOKEN;
    else process.env.INTERNAL_SERVICE_TOKEN = originalToken;
  });

  const RANDOM = 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8S9t0';

  function setup(state: unknown, options: { known?: boolean; platformFails?: boolean } = {}) {
    global.fetch = jest.fn().mockImplementation(async () => {
      if (options.platformFails) throw new Error('Platform sập');
      return { ok: true, json: async () => ({ database: { tenantId: 'tenant-1' } }) };
    });
    const register = jest.fn();
    const require = jest.fn(() => {
      if (!options.known) throw new Error('chưa đăng ký');
      return {};
    });
    const guard = new SharedAccessGuard({ register, require } as unknown as TenantDatabaseRegistry, router);
    const request = {
      method: 'GET',
      path: '/api/shared/v1/google-drive/callback',
      query: { state, code: 'c' },
      headers: {} as Record<string, string>,
      cookies: {},
      sharedActor: undefined as undefined | Record<string, unknown>,
      googleCallbackTenant: undefined as undefined | string,
    };
    const context = { switchToHttp: () => ({ getRequest: () => request }) } as unknown as ExecutionContext;
    return { guard, request, context, register };
  }

  it('state đúng dạng: mở DB của tenant ghi trong state, KHÔNG cần cookie hay CSRF, không gắn danh tính', async () => {
    const { guard, context, request, register } = setup(`tenant-1.${RANDOM}`);
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(request.googleCallbackTenant).toBe('tenant-1');
    expect(register).toHaveBeenCalledWith({ tenantId: 'tenant-1' });
    expect(request.sharedActor).toBeUndefined();
  });

  it('DB đã đăng ký thì không hỏi lại Platform', async () => {
    const { guard, context, request, register } = setup(`tenant-1.${RANDOM}`, { known: true });
    await guard.canActivate(context);
    expect(request.googleCallbackTenant).toBe('tenant-1');
    expect(register).not.toHaveBeenCalled();
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('state sai dạng, thiếu, hay tenant không phân giải được: không gắn tenant (không hỏi Platform với giá trị lạ); không bao giờ gắn actor', async () => {
    for (const state of [undefined, '', 'khong-co-cham', `tenant-1.ngan`, `../etc.${RANDOM}`, `a b.${RANDOM}`, ['x']]) {
      const { guard, context, request } = setup(state);
      await expect(guard.canActivate(context)).resolves.toBe(true);
      expect(request.googleCallbackTenant).toBeUndefined();
      expect(request.sharedActor).toBeUndefined();
      expect(global.fetch).not.toHaveBeenCalled();
    }
    const down = setup(`tenant-1.${RANDOM}`, { platformFails: true });
    await expect(down.guard.canActivate(down.context)).resolves.toBe(true);
    expect(down.request.googleCallbackTenant).toBeUndefined();
  });

  it('chỉ GET mới là route callback: POST tới cùng đường dẫn vẫn đòi đăng nhập như thường', async () => {
    const { guard, context, request } = setup(`tenant-1.${RANDOM}`);
    request.method = 'POST';
    await expect(guard.canActivate(context)).rejects.toMatchObject({ status: 403 });
    expect(request.googleCallbackTenant).toBeUndefined();
  });
});
