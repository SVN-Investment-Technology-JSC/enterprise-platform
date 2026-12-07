import { authFetch } from './auth-fetch';
import {
  canOpenPlanPage,
  parseTenantLimitError,
  reportTenantLimitResponse,
  TENANT_LIMIT_BLOCKED_EVENT,
  tenantLimitToastId,
  tenantLimitToastTitle,
  type TenantLimitNotice,
} from './tenant-limit-notice';

const LIMIT_BODY = {
  statusCode: 402,
  code: 'TENANT_LIMIT_EXCEEDED',
  resourceKey: 'active_users',
  limitValue: 5,
  used: 5,
  message: 'Công ty đã dùng 5/5 người dùng. Đã hết hạn mức.',
};
const FEATURE_BODY = {
  statusCode: 403,
  code: 'TENANT_FEATURE_DISABLED',
  featureKey: 'feature.video_call',
  message: 'Gói hiện tại chưa bật gọi video.',
};

function fakeResponse(status: number, body: unknown, contentType = 'application/json') {
  const make = (): Response =>
    ({
      status,
      ok: status >= 200 && status < 300,
      headers: new Headers({ 'content-type': contentType }),
      json: jest.fn().mockResolvedValue(body),
      clone: () => make(),
    }) as unknown as Response;
  return make();
}

describe('parseTenantLimitError', () => {
  it('nhận diện 402 vượt hạn mức', () => {
    expect(parseTenantLimitError(402, LIMIT_BODY)).toEqual({
      kind: 'limit',
      status: 402,
      code: 'TENANT_LIMIT_EXCEEDED',
      message: LIMIT_BODY.message,
      resourceKey: 'active_users',
    });
  });

  it('nhận diện 403 tính năng bị tắt', () => {
    expect(parseTenantLimitError(403, FEATURE_BODY)).toEqual({
      kind: 'feature',
      status: 403,
      code: 'TENANT_FEATURE_DISABLED',
      message: FEATURE_BODY.message,
      featureKey: 'feature.video_call',
    });
  });

  it('không nhận nhầm 403 thiếu quyền, 402 sai mã, hay thân không hợp lệ', () => {
    expect(parseTenantLimitError(403, { statusCode: 403, message: 'Bạn không có quyền.' })).toBeNull();
    expect(parseTenantLimitError(403, LIMIT_BODY)).toBeNull();
    expect(parseTenantLimitError(402, FEATURE_BODY)).toBeNull();
    expect(parseTenantLimitError(400, LIMIT_BODY)).toBeNull();
    expect(parseTenantLimitError(402, { code: 'TENANT_LIMIT_EXCEEDED', message: '  ' })).toBeNull();
    expect(parseTenantLimitError(402, { code: 'TENANT_LIMIT_EXCEEDED', message: ['a'] })).toBeNull();
    expect(parseTenantLimitError(402, null)).toBeNull();
    expect(parseTenantLimitError(402, 'lỗi')).toBeNull();
  });
});

describe('tiêu đề, khoá gộp và quyền mở trang gói', () => {
  const limit = parseTenantLimitError(402, LIMIT_BODY) as TenantLimitNotice;
  const feature = parseTenantLimitError(403, FEATURE_BODY) as TenantLimitNotice;

  it('tiêu đề theo loại', () => {
    expect(tenantLimitToastTitle(limit)).toBe('Đã hết hạn mức của gói');
    expect(tenantLimitToastTitle(feature)).toBe('Tính năng chưa được bật cho công ty');
  });

  it('khoá gộp theo mã và tài nguyên/tính năng', () => {
    expect(tenantLimitToastId(limit)).toBe('tenant-limit:TENANT_LIMIT_EXCEEDED:active_users');
    expect(tenantLimitToastId(feature)).toBe('tenant-limit:TENANT_FEATURE_DISABLED:feature.video_call');
  });

  it('chỉ quản trị tenant mở được trang gói', () => {
    expect(canOpenPlanPage({ kind: 'tenant-user', permissions: ['tenant.manage'] })).toBe(true);
    expect(canOpenPlanPage({ kind: 'tenant-user', permissions: ['core.users.read'] })).toBe(false);
    expect(canOpenPlanPage({ kind: 'platform-admin', permissions: ['tenant.manage'] })).toBe(false);
    expect(canOpenPlanPage(null)).toBe(false);
  });
});

describe('reportTenantLimitResponse và authFetch', () => {
  const originalFetch = global.fetch;
  const events: TenantLimitNotice[] = [];
  const listener = (event: Event) => events.push((event as CustomEvent<TenantLimitNotice>).detail);

  beforeEach(() => {
    events.length = 0;
    window.addEventListener(TENANT_LIMIT_BLOCKED_EVENT, listener);
  });
  afterEach(() => {
    window.removeEventListener(TENANT_LIMIT_BLOCKED_EVENT, listener);
    global.fetch = originalFetch;
  });

  it('phát sự kiện khi 402 hạn mức', async () => {
    await reportTenantLimitResponse(fakeResponse(402, LIMIT_BODY));
    expect(events).toHaveLength(1);
    expect(events[0].message).toBe(LIMIT_BODY.message);
  });

  it('không phát với 403 thường, 200, thân không phải JSON', async () => {
    await reportTenantLimitResponse(fakeResponse(403, { message: 'Không có quyền' }));
    await reportTenantLimitResponse(fakeResponse(200, LIMIT_BODY));
    await reportTenantLimitResponse(fakeResponse(402, LIMIT_BODY, 'text/html'));
    expect(events).toHaveLength(0);
  });

  it('không ném lỗi khi thân JSON hỏng hoặc phản hồi giả không có clone', async () => {
    const broken = {
      status: 402,
      headers: new Headers(),
      clone: () => ({ json: () => Promise.reject(new Error('hỏng')) }),
    } as unknown as Response;
    await expect(reportTenantLimitResponse(broken)).resolves.toBeNull();
    await expect(reportTenantLimitResponse({ status: 402 } as unknown as Response)).resolves.toBeNull();
  });

  it('authFetch trả nguyên phản hồi để màn hình vẫn đọc được message, đồng thời phát sự kiện', async () => {
    const original = fakeResponse(402, LIMIT_BODY);
    global.fetch = jest.fn().mockResolvedValue(original);
    const response = await authFetch('/api/hrm/v1/employees', { method: 'POST' });
    expect(response).toBe(original);
    await expect(response.json()).resolves.toMatchObject({ message: LIMIT_BODY.message });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(events).toHaveLength(1);
    expect(events[0].resourceKey).toBe('active_users');
  });

  it('authFetch không phát sự kiện với lỗi thường', async () => {
    global.fetch = jest.fn().mockResolvedValue(fakeResponse(500, { message: 'Lỗi' }));
    await authFetch('/api/x');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(events).toHaveLength(0);
  });
});
