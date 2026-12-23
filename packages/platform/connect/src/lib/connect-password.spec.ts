import { HttpException } from '@nestjs/common';
import type { ConnectAuthService, IssuedSession } from './connect-auth.service.js';
import type { ConnectDatabases, CustomerPrincipal } from './connect-deps.js';
import type { ConnectOtpService } from './connect-otp.service.js';
import type { ConnectPlatformStore, TenantRef } from './connect-platform-store.js';
import { CONNECT_PASSWORD_LOCK_ATTEMPTS, ConnectPasswordService, type PasswordHasher } from './connect-password.service.js';
import { sha256 } from './connect-store.js';

/**
 * Luật đăng nhập/đặt mật khẩu của khách KHÔNG cần PostgreSQL: DB doanh nghiệp, DB nền tảng, OTP và cấp phiên là bản giả trong bộ nhớ (truy vấn được nhận theo câu SQL).
 * Bản chạy với PostgreSQL thật (bảng, chỉ mục duy nhất, khoá, mã chuyển dùng một lần) ở `connect-password.integration.spec.ts`.
 */

const CTX = { ip: '203.0.113.9', userAgent: 'jest' };
const A: TenantRef = { id: '00000000-0000-4000-8000-00000000000a', slug: 'cty-a', name: 'Công ty A' };
const B: TenantRef = { id: '00000000-0000-4000-8000-00000000000b', slug: 'cty-b', name: 'Bếp B' };
const ACC_A = '00000000-0000-4000-8000-0000000000a1';
const ACC_B = '00000000-0000-4000-8000-0000000000b1';
const PHONE = '+84901234567';

interface Credential {
  login_phone: string;
  password_hash: string;
  failed_count: number;
  locked_until: Date | null;
  status: string;
}

class FakeTenantDb {
  readonly credentials = new Map<string, Credential>();
  readonly audits: Array<{ action: string; actorId: string; detail: Record<string, unknown> }> = [];
  readonly sessions = new Map<string, { account: string; source: string | null; createdAt: number; revoked: boolean }>();
  phones = new Map<string, string>();

  async query(sql: string, params: unknown[] = []): Promise<{ rows: unknown[]; rowCount: number }> {
    const ok = (rows: unknown[]) => ({ rows, rowCount: rows.length });
    if (sql.includes('SELECT c.password_hash')) {
      const c = this.credentials.get(params[0] as string);
      return ok(c && c.login_phone === params[1] ? [{ password_hash: c.password_hash, locked: Boolean(c.locked_until && c.locked_until.getTime() > Date.now()), status: c.status }] : []);
    }
    if (sql.includes('SET locked_until = CASE')) {
      const c = this.credentials.get(params[0] as string);
      if (!c) return ok([]);
      if (c.failed_count + 1 >= Number(params[1])) {
        c.failed_count = 0;
        c.locked_until = new Date(Date.now() + Number(params[2]) * 60_000);
      } else c.failed_count += 1;
      return ok([{ locked: Boolean(c.locked_until && c.locked_until.getTime() > Date.now()) }]);
    }
    if (sql.includes('SET failed_count = 0, locked_until = NULL')) {
      const c = this.credentials.get(params[0] as string);
      if (c) Object.assign(c, { failed_count: 0, locked_until: null });
      return ok([]);
    }
    if (sql.includes('INSERT INTO connect_schema.audit_logs')) {
      this.audits.push({ action: params[2] as string, actorId: params[1] as string, detail: JSON.parse(params[5] as string) });
      return ok([]);
    }
    if (sql.includes('FROM connect_schema.customer_credentials WHERE account_id = $1')) {
      const c = this.credentials.get(params[0] as string);
      return ok(c ? [{ account_id: params[0], login_phone: c.login_phone, password_hash: c.password_hash, password_set_at: new Date(), failed_count: c.failed_count, locked_until: c.locked_until }] : []);
    }
    if (sql.includes('SELECT subject FROM connect_schema.customer_identities')) {
      const phone = this.phones.get(params[0] as string);
      return ok(phone ? [{ subject: phone }] : []);
    }
    if (sql.includes("to_jsonb(s)->>'source'")) {
      const s = this.sessions.get(params[0] as string);
      if (!s || s.account !== params[1] || s.revoked) return ok([]);
      return ok([{ source: s.source, recent: Date.now() - s.createdAt <= Number(params[2]) * 60_000 }]);
    }
    if (sql.includes('WHERE login_phone = $1 AND account_id <> $2')) {
      return ok([...this.credentials.entries()].filter(([id, c]) => c.login_phone === params[0] && id !== params[1]).map(() => ({ '?column?': 1 })));
    }
    if (sql.includes('INSERT INTO connect_schema.customer_credentials')) {
      const existing = this.credentials.get(params[0] as string);
      this.credentials.set(params[0] as string, { login_phone: params[1] as string, password_hash: params[2] as string, failed_count: 0, locked_until: null, status: existing?.status ?? 'active' });
      return ok([]);
    }
    if (sql.includes('UPDATE connect_schema.customer_sessions SET revoked_at = now() WHERE account_id = $1 AND id <> $2')) {
      const ids = [...this.sessions.entries()].filter(([id, s]) => s.account === params[0] && id !== params[1] && !s.revoked).map(([id]) => id);
      for (const id of ids) (this.sessions.get(id) as { revoked: boolean }).revoked = true;
      return ok(ids.map((id) => ({ id })));
    }
    if (sql.includes('UPDATE connect_schema.customer_devices')) return ok([]);
    throw new Error(`SQL chưa giả: ${sql.slice(0, 80)}`);
  }
}

function setup(options: { portalOrigin?: string | null } = {}) {
  const dbs = new Map([[A.id, new FakeTenantDb()], [B.id, new FakeTenantDb()]]);
  const databases: ConnectDatabases = {
    pool: async (tenantId) => dbs.get(tenantId) as never,
    transaction: async (tenantId, work) => work(dbs.get(tenantId) as never),
  };
  const index: Array<{ phone_hash: string; tenant_id: string; account_id: string }> = [];
  const handoffs = new Map<string, { tenant_id: string; account_id: string; used: boolean }>();
  const platform = {
    loginIndex: async (hash: string) => index.filter((row) => row.phone_hash === hash).map(({ tenant_id, account_id }) => ({ tenant_id, account_id })),
    addLoginIndex: async (phone_hash: string, tenant_id: string, account_id: string) => {
      if (!index.some((r) => r.phone_hash === phone_hash && r.tenant_id === tenant_id && r.account_id === account_id)) index.push({ phone_hash, tenant_id, account_id });
    },
    removeLoginIndex: async (phone_hash: string, tenant_id: string, account_id: string) => {
      const at = index.findIndex((r) => r.phone_hash === phone_hash && r.tenant_id === tenant_id && r.account_id === account_id);
      if (at >= 0) index.splice(at, 1);
    },
    tenantById: async (id: string) => [A, B].find((t) => t.id === id) ?? null,
    createLoginHandoff: async (input: { codeHash: string; tenantId: string; accountId: string }) => void handoffs.set(input.codeHash, { tenant_id: input.tenantId, account_id: input.accountId, used: false }),
    consumeLoginHandoff: async (hash: string) => {
      const row = handoffs.get(hash);
      if (!row || row.used) return null;
      row.used = true;
      return { tenant_id: row.tenant_id, account_id: row.account_id };
    },
  };
  const throttles: string[] = [];
  const otp = { throttle: async (key: string) => void throttles.push(key), hashIp: (ip: string) => `ip:${ip}`, hashPhone: (phone: string) => `ph:${phone}` };
  const disabled = new Set<string>();
  const issued: Array<{ tenant: string; accountId: string; options: Record<string, unknown> }> = [];
  const auth = {
    assertFeatureOn: async (id: string) => {
      if (disabled.has(id)) throw new Error('tắt');
    },
    issueForAccount: async (tenant: TenantRef, accountId: string, _ctx: unknown, _identity: unknown, opts: Record<string, unknown>): Promise<IssuedSession> => {
      issued.push({ tenant: tenant.slug, accountId, options: opts });
      return { sessionDays: 30, accessToken: 'at', refreshToken: 'rt', response: { profile: { tenantCode: tenant.slug } } as never };
    },
  };
  let verifications = 0;
  const hasher: PasswordHasher = { hash: async (p) => `h:${p}`, verify: async (stored, p) => ((verifications += 1), stored === `h:${p}`) };
  const captcha = { siteKey: null, check: jest.fn(async () => undefined) };
  const service = new ConnectPasswordService(databases, platform as unknown as ConnectPlatformStore, otp as unknown as ConnectOtpService, auth as unknown as ConnectAuthService, captcha, hasher, options.portalOrigin === undefined ? 'https://connect.example.test' : options.portalOrigin);
  const give = (tenant: TenantRef, accountId: string, password: string, status = 'active') => {
    (dbs.get(tenant.id) as FakeTenantDb).credentials.set(accountId, { login_phone: PHONE, password_hash: `h:${password}`, failed_count: 0, locked_until: null, status });
    index.push({ phone_hash: `ph:${PHONE}`, tenant_id: tenant.id, account_id: accountId });
  };
  return { service, dbs, index, issued, disabled, throttles, captcha, give, verifications: () => verifications, db: (t: TenantRef) => dbs.get(t.id) as FakeTenantDb };
}

async function status(promise: Promise<unknown>): Promise<{ status: number; message: string }> {
  const error = await promise.then(() => null, (e: unknown) => e);
  expect(error).toBeInstanceOf(HttpException);
  const http = error as HttpException;
  return { status: http.getStatus(), message: http.message };
}

describe('đăng nhập khách bằng số điện thoại + mật khẩu', () => {
  it('đúng số + mật khẩu ở MỘT doanh nghiệp: cấp phiên (nguồn "password", không phải phiên "mới"), số nhập dạng 0… cũng được', async () => {
    const h = setup();
    h.give(A, ACC_A, 'mat-khau-dung');
    const result = await h.service.login({ phone: '0901 234 567', password: 'mat-khau-dung' }, CTX);
    expect(result).toMatchObject({ status: 'ok', tenantCode: 'cty-a', platform: 'web' });
    expect(h.issued).toEqual([{ tenant: 'cty-a', accountId: ACC_A, options: { platform: 'web', source: 'password', action: 'customer.password-login' } }]);
    expect(h.throttles).toEqual([`pw:login:ip:ip:${CTX.ip}`, `pw:login:phone:ph:${PHONE}`]);
    const app = await h.service.login({ phone: PHONE, password: 'mat-khau-dung', platform: 'ios' }, CTX);
    expect(app).toMatchObject({ status: 'ok', platform: 'ios' });
  });

  it('mọi thất bại trả CÙNG 401 và luôn so ít nhất một bản băm (số lạ, số sai dạng, mật khẩu trống/quá dài)', async () => {
    const h = setup();
    h.give(A, ACC_A, 'mat-khau-dung');
    const cases = [{ phone: '0987 654 321', password: 'x12345678' }, { phone: 'không phải số', password: 'x12345678' }, { phone: PHONE, password: '' }, { phone: PHONE, password: 'a'.repeat(129) }, { phone: PHONE, password: 'sai-mat-khau' }];
    for (const body of cases) {
      const before = h.verifications();
      expect(await status(h.service.login(body, CTX))).toEqual({ status: 401, message: 'Số điện thoại hoặc mật khẩu không đúng.' });
      expect(h.verifications()).toBeGreaterThan(before);
    }
    expect(h.issued).toHaveLength(0);
  });

  it(`sai ${CONNECT_PASSWORD_LOCK_ATTEMPTS} lần thì khoá 15 phút (đúng mật khẩu cũng 401), có nhật ký; đăng nhập đúng xoá bộ đếm`, async () => {
    const h = setup();
    h.give(A, ACC_A, 'mat-khau-dung');
    for (let i = 0; i < 3; i += 1) await status(h.service.login({ phone: PHONE, password: 'sai' }, CTX));
    expect(h.db(A).credentials.get(ACC_A)?.failed_count).toBe(3);
    await h.service.login({ phone: PHONE, password: 'mat-khau-dung' }, CTX);
    expect(h.db(A).credentials.get(ACC_A)?.failed_count).toBe(0);
    for (let i = 0; i < CONNECT_PASSWORD_LOCK_ATTEMPTS; i += 1) await status(h.service.login({ phone: PHONE, password: 'sai' }, CTX));
    expect(h.db(A).credentials.get(ACC_A)?.locked_until).not.toBeNull();
    expect(h.db(A).audits.filter((a) => a.action === 'customer.password-login-failed').at(-1)?.detail).toEqual({ locked: true });
    expect(await status(h.service.login({ phone: PHONE, password: 'mat-khau-dung' }, CTX))).toMatchObject({ status: 401 });
    expect(h.issued).toHaveLength(1);
    // Nhật ký không chứa số điện thoại hay mật khẩu.
    expect(JSON.stringify(h.db(A).audits)).not.toMatch(/901234567|mat-khau|sai/);
  });

  it('nhiều doanh nghiệp cùng số + mật khẩu: trả "choose" (không cấp phiên); gửi lại kèm mã doanh nghiệp thì vào đúng nơi đó', async () => {
    const h = setup();
    h.give(A, ACC_A, 'chung-mot-mat-khau');
    h.give(B, ACC_B, 'chung-mot-mat-khau');
    expect(await h.service.login({ phone: PHONE, password: 'chung-mot-mat-khau' }, CTX)).toEqual({ status: 'choose', tenants: [{ tenantCode: 'cty-b', tenantName: 'Bếp B' }, { tenantCode: 'cty-a', tenantName: 'Công ty A' }] });
    expect(h.issued).toHaveLength(0);
    expect(await h.service.login({ phone: PHONE, password: 'chung-mot-mat-khau', tenantCode: 'CTY-B' }, CTX)).toMatchObject({ status: 'ok', tenantCode: 'cty-b' });
    expect(h.issued.map((i) => i.accountId)).toEqual([ACC_B]);
  });

  it('mật khẩu riêng từng doanh nghiệp: vào được A không làm tăng bộ đếm sai của B; doanh nghiệp tắt Connect hay khách bị chặn thì bỏ qua; dòng chỉ mục của khách đã xoá bị dọn', async () => {
    const h = setup();
    h.give(A, ACC_A, 'mat-khau-cua-a');
    h.give(B, ACC_B, 'mat-khau-cua-b');
    expect(await h.service.login({ phone: PHONE, password: 'mat-khau-cua-a' }, CTX)).toMatchObject({ status: 'ok', tenantCode: 'cty-a' });
    expect(h.db(B).credentials.get(ACC_B)?.failed_count).toBe(0);
    h.disabled.add(A.id);
    expect(await status(h.service.login({ phone: PHONE, password: 'mat-khau-cua-a' }, CTX))).toMatchObject({ status: 401 });
    h.disabled.clear();
    (h.db(A).credentials.get(ACC_A) as Credential).status = 'blocked';
    expect(await status(h.service.login({ phone: PHONE, password: 'mat-khau-cua-a' }, CTX))).toMatchObject({ status: 401 });
    expect(h.index.some((r) => r.account_id === ACC_A)).toBe(true);
    (h.db(A).credentials.get(ACC_A) as Credential).status = 'deleted';
    await status(h.service.login({ phone: PHONE, password: 'mat-khau-cua-a' }, CTX));
    expect(h.index.some((r) => r.account_id === ACC_A)).toBe(false);
  });

  it('trang đăng nhập ERP (handoff): không cấp phiên mà trả link cổng khách kèm mã một lần ở "#"; đổi mã được đúng MỘT lần; chưa cấu hình cổng khách thì 503', async () => {
    const h = setup();
    h.give(A, ACC_A, 'mat-khau-dung');
    const result = await h.service.login({ phone: PHONE, password: 'mat-khau-dung', handoff: true }, CTX);
    expect(result.status).toBe('handoff');
    const url = (result as { handoffUrl: string }).handoffUrl;
    expect(url).toMatch(/^https:\/\/connect\.example\.test\/dang-nhap#[A-Za-z0-9_-]{43}$/);
    expect(h.issued).toHaveLength(0);
    const code = url.split('#')[1];
    await h.service.exchangeHandoff(code, CTX);
    expect(h.issued).toEqual([{ tenant: 'cty-a', accountId: ACC_A, options: { platform: 'web', source: 'password', action: 'customer.password-login', detail: { handoff: true } } }]);
    expect(await status(h.service.exchangeHandoff(code, CTX))).toMatchObject({ status: 401 });
    expect(await status(h.service.exchangeHandoff('ngắn', CTX))).toMatchObject({ status: 401 });
    expect(sha256(code)).toHaveLength(64);
    const noPortal = setup({ portalOrigin: null });
    noPortal.give(A, ACC_A, 'mat-khau-dung');
    expect(await status(noPortal.service.login({ phone: PHONE, password: 'mat-khau-dung', handoff: true }, CTX))).toMatchObject({ status: 503 });
  });
});

describe('khách đặt / đổi mật khẩu', () => {
  const principal = (sessionId: string): CustomerPrincipal => ({ kind: 'customer', tenantId: A.id, accountId: ACC_A, sessionId, displayName: 'Khách' });
  const SESSION = '00000000-0000-4000-8000-0000000000c1';
  const OTHER = '00000000-0000-4000-8000-0000000000c2';

  it('đặt lần đầu: bắt buộc số (gợi ý số đang gắn), độ dài 8–128, số trùng tài khoản khác 409; xong thì có chỉ mục để đăng nhập', async () => {
    const h = setup();
    h.db(A).phones.set(ACC_A, PHONE);
    h.db(A).sessions.set(SESSION, { account: ACC_A, source: 'password', createdAt: Date.now() - 3_600_000, revoked: false });
    expect(await h.service.status(principal(SESSION))).toEqual({ hasPassword: false, loginPhone: null, suggestedPhone: PHONE, canResetWithoutCurrent: true });
    expect(await status(h.service.set(principal(SESSION), { newPassword: 'ngan' }, CTX))).toMatchObject({ status: 400 });
    expect(await status(h.service.set(principal(SESSION), { newPassword: 'du-dai-roi' }, CTX))).toEqual({ status: 400, message: 'Nhập số điện thoại dùng để đăng nhập.' });
    h.db(A).credentials.set('00000000-0000-4000-8000-0000000000a9', { login_phone: '+84912345678', password_hash: 'h:x', failed_count: 0, locked_until: null, status: 'active' });
    expect(await status(h.service.set(principal(SESSION), { phone: '0912345678', newPassword: 'du-dai-roi' }, CTX))).toEqual({ status: 409, message: 'Số này đã dùng để đăng nhập cho tài khoản khác.' });
    expect(await h.service.set(principal(SESSION), { phone: '0901234567', newPassword: 'du-dai-roi' }, CTX)).toMatchObject({ hasPassword: true, loginPhone: PHONE });
    expect(h.index).toEqual([{ phone_hash: `ph:${PHONE}`, tenant_id: A.id, account_id: ACC_A }]);
    expect(h.db(A).audits.map((a) => a.action)).toEqual(['customer.password-set']);
    expect(await h.service.login({ phone: PHONE, password: 'du-dai-roi' }, CTX)).toMatchObject({ status: 'ok' });
  });

  it('đổi mật khẩu cần mật khẩu hiện tại, TRỪ phiên vừa vào bằng link/QR/ghép máy (≤ 30 phút); đổi xong thu hồi các phiên khác; đổi số thì chuyển chỉ mục', async () => {
    const h = setup();
    h.give(A, ACC_A, 'mat-khau-cu');
    h.db(A).sessions.set(SESSION, { account: ACC_A, source: 'password', createdAt: Date.now() - 60_000, revoked: false });
    h.db(A).sessions.set(OTHER, { account: ACC_A, source: 'link', createdAt: Date.now() - 3_600_000, revoked: false });
    expect((await h.service.status(principal(SESSION))).canResetWithoutCurrent).toBe(false);
    expect(await status(h.service.set(principal(SESSION), { newPassword: 'mat-khau-moi' }, CTX))).toEqual({ status: 400, message: 'Nhập mật khẩu hiện tại.' });
    expect(await status(h.service.set(principal(SESSION), { newPassword: 'mat-khau-moi', currentPassword: 'doan-bua' }, CTX))).toEqual({ status: 400, message: 'Mật khẩu hiện tại không đúng.' });
    await h.service.set(principal(SESSION), { newPassword: 'mat-khau-moi', currentPassword: 'mat-khau-cu' }, CTX);
    expect(h.db(A).sessions.get(OTHER)?.revoked).toBe(true);
    expect(h.db(A).sessions.get(SESSION)?.revoked).toBe(false);
    expect(h.db(A).audits.at(-1)).toMatchObject({ action: 'customer.password-change', detail: { phoneChanged: false, withoutCurrent: false, revokedSessions: 1 } });
    // Quên mật khẩu: nhân viên "Cấp lại link vào" → phiên mới (reentry) đặt lại không cần mật khẩu cũ, kể cả đổi số.
    const REENTRY = '00000000-0000-4000-8000-0000000000c3';
    h.db(A).sessions.set(REENTRY, { account: ACC_A, source: 'reentry', createdAt: Date.now() - 5 * 60_000, revoked: false });
    expect((await h.service.status(principal(REENTRY))).canResetWithoutCurrent).toBe(true);
    await h.service.set(principal(REENTRY), { phone: '0987654321', newPassword: 'mat-khau-moi-2' }, CTX);
    expect(h.index).toEqual([{ phone_hash: 'ph:+84987654321', tenant_id: A.id, account_id: ACC_A }]);
    expect(h.db(A).audits.at(-1)?.detail).toMatchObject({ phoneChanged: true, withoutCurrent: true });
    // Phiên link quá 30 phút không còn "mới".
    const STALE = '00000000-0000-4000-8000-0000000000c4';
    h.db(A).sessions.set(STALE, { account: ACC_A, source: 'reentry', createdAt: Date.now() - 31 * 60_000, revoked: false });
    expect((await h.service.status(principal(STALE))).canResetWithoutCurrent).toBe(false);
  });
});
