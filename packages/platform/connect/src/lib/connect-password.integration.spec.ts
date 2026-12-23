import { ADMIN_URL, buildHarness, CTX, type Harness, type TestTenant } from '../test-support/connect-harness.js';
import type { IssuedSession } from './connect-auth.service.js';
import type { CustomerPrincipal } from './connect-deps.js';
import { CONNECT_PASSWORD_LOCK_ATTEMPTS } from './connect-password.service.js';
import type { StaffPrincipal } from './connect-staff.service.js';

const integration = ADMIN_URL ? describe : describe.skip;

async function rejects(promise: Promise<unknown>, status: number, message?: RegExp) {
  const error = await promise.then(() => null, (e: { getStatus?: () => number; message?: string }) => e);
  expect(error).not.toBeNull();
  expect(error?.getStatus?.()).toBe(status);
  if (message) expect(error?.message).toMatch(message);
}

integration('SVN Connect: khách đăng nhập bằng số điện thoại + mật khẩu (PostgreSQL tạm)', () => {
  let h: Harness;
  let ipSeq = 0;
  let phoneSeq = 0;
  const freshIp = () => `198.51.106.${(++ipSeq % 250) + 1}`;
  const freshPhone = () => `09${String(30000000 + ++phoneSeq).padStart(8, '0')}`;
  const e164 = (local: string) => `+84${local.slice(1)}`;
  const resetRates = () => (h.rates as unknown as { entries: Map<string, unknown> }).entries.clear();

  beforeAll(async () => {
    h = await buildHarness();
  }, 180_000);
  afterAll(async () => h?.close(), 60_000);
  beforeEach(async () => {
    for (const t of [h.tenants.a, h.tenants.b]) h.limits.features.set(`${t.id}:feature.connect`, true);
    await h.platformPool.query(`UPDATE connect_platform_schema.otp_settings SET guest_start_per_ip_hour = 1000`);
    resetRates();
  });

  const staff = (t: TestTenant, label: string): Promise<StaffPrincipal> => t.newStaff(label, [], ['connect.inbox.view', 'connect.invite.manage', 'connect.customer.view_all', 'connect.inbox.manage']);
  const principalOf = (t: TestTenant, issued: IssuedSession, name: string): CustomerPrincipal => {
    const claims = h.tokens.verify(issued.accessToken);
    return { kind: 'customer', tenantId: t.id, accountId: claims?.accountId as string, sessionId: claims?.sessionId as string, displayName: name };
  };

  /** Khách nhân viên tạo trước (có số), vào bằng link cá nhân: phiên "mới" (nguồn `link`). */
  async function joined(t: TestTenant, owner: StaffPrincipal, name: string, phone?: string) {
    const made = await h.staff.createCustomer(owner, { displayName: name, ...(phone ? { phone } : {}) }, t.slug);
    const issued = await h.auth.startGuest({ tenantCode: t.slug, invitationCode: made.code }, CTX(freshIp()));
    return { id: made.customer.id, principal: principalOf(t, issued, name) };
  }

  const sourceOf = async (t: TestTenant, sessionId: string) => (await t.pool.query<{ source: string | null }>(`SELECT source FROM connect_schema.customer_sessions WHERE id = $1`, [sessionId])).rows[0]?.source;

  it('đặt lần đầu ngay sau khi vào bằng link (gợi ý số đang gắn), đăng nhập đúng doanh nghiệp, phiên mới có nguồn "password"; nhân viên thấy hasPassword', async () => {
    const t = h.tenants.a;
    const owner = await staff(t, 'Sale Mật Khẩu');
    const phone = freshPhone();
    const c = await joined(t, owner, 'Khách Có Mật Khẩu', phone);
    expect(await sourceOf(t, c.principal.sessionId)).toBe('link');
    expect(await h.passwords.status(c.principal)).toEqual({ hasPassword: false, loginPhone: null, suggestedPhone: e164(phone), canResetWithoutCurrent: true });
    await rejects(h.passwords.set(c.principal, { newPassword: 'ngan' }, CTX()), 400);
    expect(await h.passwords.set(c.principal, { phone, newPassword: 'mat-khau-cua-toi' }, CTX())).toMatchObject({ hasPassword: true, loginPhone: e164(phone) });
    // Mật khẩu lưu băm scrypt, không có bản rõ ở đâu cả; nhật ký không có số.
    const stored = (await t.pool.query<{ password_hash: string }>(`SELECT password_hash FROM connect_schema.customer_credentials WHERE account_id = $1`, [c.id])).rows[0].password_hash;
    expect(stored).toMatch(/^scrypt\$/);
    expect(JSON.stringify((await t.pool.query(`SELECT detail FROM connect_schema.audit_logs WHERE actor_id = $1`, [c.id])).rows)).not.toContain(phone.slice(1));
    expect((await h.platformPool.query(`SELECT count(*)::int AS n FROM connect_platform_schema.customer_login_index WHERE tenant_id = $1 AND account_id = $2`, [t.id, c.id])).rows[0].n).toBe(1);

    const result = await h.passwords.login({ phone, password: 'mat-khau-cua-toi' }, CTX(freshIp()));
    expect(result.status).toBe('ok');
    if (result.status !== 'ok') throw new Error('phải đăng nhập được');
    expect(result.tenantCode).toBe(t.slug);
    const session = principalOf(t, result.issued, 'Khách Có Mật Khẩu');
    expect(session.accountId).toBe(c.id);
    expect(await sourceOf(t, session.sessionId)).toBe('password');
    expect((await h.passwords.status(session)).canResetWithoutCurrent).toBe(false);
    expect((await h.staff.customers(owner, {})).find((x) => x.id === c.id)?.hasPassword).toBe(true);
    expect((await h.staff.access(owner, c.id)).hasPassword).toBe(true);
    // Sai mật khẩu / số chưa có mật khẩu: cùng 401.
    await rejects(h.passwords.login({ phone, password: 'sai-mat-khau' }, CTX(freshIp())), 401, /Số điện thoại hoặc mật khẩu không đúng/);
    await rejects(h.passwords.login({ phone: freshPhone(), password: 'mat-khau-cua-toi' }, CTX(freshIp())), 401, /Số điện thoại hoặc mật khẩu không đúng/);
  });

  it('đổi mật khẩu cần mật khẩu hiện tại (phiên đăng nhập bằng mật khẩu), đổi xong thu hồi phiên khác; quên mật khẩu: "Cấp lại link vào" cho đặt lại không cần mật khẩu cũ', async () => {
    const t = h.tenants.a;
    const owner = await staff(t, 'Sale Đổi');
    const phone = freshPhone();
    const c = await joined(t, owner, 'Khách Đổi Mật Khẩu', phone);
    await h.passwords.set(c.principal, { phone, newPassword: 'mat-khau-mot' }, CTX());
    const login = await h.passwords.login({ phone, password: 'mat-khau-mot' }, CTX(freshIp()));
    if (login.status !== 'ok') throw new Error('phải đăng nhập được');
    const byPassword = principalOf(t, login.issued, 'Khách Đổi Mật Khẩu');
    await rejects(h.passwords.set(byPassword, { newPassword: 'mat-khau-hai' }, CTX()), 400, /mật khẩu hiện tại/);
    await rejects(h.passwords.set(byPassword, { newPassword: 'mat-khau-hai', currentPassword: 'doan-bua' }, CTX()), 400, /không đúng/);
    await h.passwords.set(byPassword, { newPassword: 'mat-khau-hai', currentPassword: 'mat-khau-mot' }, CTX());
    const revoked = (await t.pool.query<{ id: string; revoked: boolean }>(`SELECT id, revoked_at IS NOT NULL AS revoked FROM connect_schema.customer_sessions WHERE account_id = $1`, [c.id])).rows;
    expect(revoked.find((s) => s.id === c.principal.sessionId)?.revoked).toBe(true);
    expect(revoked.find((s) => s.id === byPassword.sessionId)?.revoked).toBe(false);
    await rejects(h.passwords.login({ phone, password: 'mat-khau-mot' }, CTX(freshIp())), 401);
    // Quên: nhân viên cấp lại link (dùng một lần) → phiên "reentry" đặt mật khẩu mới không cần mật khẩu cũ.
    const reentry = await h.staff.reentryLink(owner, c.id, t.slug);
    const issued = await h.auth.startGuest({ tenantCode: t.slug, invitationCode: reentry.code }, CTX(freshIp()));
    const fresh = principalOf(t, issued, 'Khách Đổi Mật Khẩu');
    expect(await sourceOf(t, fresh.sessionId)).toBe('reentry');
    expect((await h.passwords.status(fresh)).canResetWithoutCurrent).toBe(true);
    await h.passwords.set(fresh, { newPassword: 'mat-khau-ba' }, CTX());
    expect((await h.passwords.login({ phone, password: 'mat-khau-ba' }, CTX(freshIp()))).status).toBe('ok');
    // Quá 30 phút thì phiên link không còn "mới".
    await t.pool.query(`UPDATE connect_schema.customer_sessions SET created_at = now() - interval '31 minutes' WHERE id = $1`, [fresh.sessionId]);
    expect((await h.passwords.status(fresh)).canResetWithoutCurrent).toBe(false);
  });

  it('số duy nhất trong doanh nghiệp (409); cùng số ở doanh nghiệp khác là mật khẩu riêng; trùng mật khẩu ở hai nơi thì "choose", chọn thì vào đúng nơi; chặn khách thì không vào được', async () => {
    const a = h.tenants.a;
    const b = h.tenants.b;
    const phone = freshPhone();
    const ownerA = await staff(a, 'Sale A');
    const ownerB = await staff(b, 'Sale B');
    const inA = await joined(a, ownerA, 'Khách ở A', phone);
    const otherA = await joined(a, ownerA, 'Khách khác ở A');
    const inB = await joined(b, ownerB, 'Khách ở B', phone);
    await h.passwords.set(inA.principal, { phone, newPassword: 'chung-mat-khau' }, CTX());
    await rejects(h.passwords.set(otherA.principal, { phone, newPassword: 'mat-khau-khac' }, CTX()), 409, /đã dùng để đăng nhập/);
    await h.passwords.set(inB.principal, { phone, newPassword: 'chung-mat-khau' }, CTX());
    const choose = await h.passwords.login({ phone, password: 'chung-mat-khau' }, CTX(freshIp()));
    expect(choose).toEqual({ status: 'choose', tenants: expect.arrayContaining([{ tenantCode: a.slug, tenantName: a.name }, { tenantCode: b.slug, tenantName: b.name }]) });
    const picked = await h.passwords.login({ phone, password: 'chung-mat-khau', tenantCode: b.slug }, CTX(freshIp()));
    if (picked.status !== 'ok') throw new Error('phải vào được B');
    expect(principalOf(b, picked.issued, 'x').accountId).toBe(inB.id);
    // Đổi mật khẩu ở B không chạm A.
    await h.passwords.set(principalOf(b, picked.issued, 'x'), { newPassword: 'chi-rieng-b', currentPassword: 'chung-mat-khau' }, CTX());
    expect(await h.passwords.login({ phone, password: 'chung-mat-khau' }, CTX(freshIp()))).toMatchObject({ status: 'ok', tenantCode: a.slug });
    // Nhân viên chặn khách ở A: A không vào được nữa.
    await h.staff.setCustomerStatus(ownerA, inA.id, 'blocked');
    resetRates();
    await rejects(h.passwords.login({ phone, password: 'chung-mat-khau' }, CTX(freshIp())), 401);
  });

  it(`khoá 15 phút sau ${CONNECT_PASSWORD_LOCK_ATTEMPTS} lần sai (đúng mật khẩu cũng 401); giới hạn tốc độ theo số trả 429`, async () => {
    const t = h.tenants.a;
    const owner = await staff(t, 'Sale Khoá');
    const phone = freshPhone();
    const c = await joined(t, owner, 'Khách Bị Khoá', phone);
    await h.passwords.set(c.principal, { phone, newPassword: 'mat-khau-dung' }, CTX());
    for (let i = 0; i < CONNECT_PASSWORD_LOCK_ATTEMPTS; i += 1) await rejects(h.passwords.login({ phone, password: `sai-${i}` }, CTX(freshIp())), 401);
    await rejects(h.passwords.login({ phone, password: 'mat-khau-dung' }, CTX(freshIp())), 429);
    resetRates();
    await rejects(h.passwords.login({ phone, password: 'mat-khau-dung' }, CTX(freshIp())), 401);
    expect((await t.pool.query(`SELECT count(*)::int AS n FROM connect_schema.audit_logs WHERE actor_id = $1 AND action = 'customer.password-login-failed'`, [c.id])).rows[0].n).toBe(CONNECT_PASSWORD_LOCK_ATTEMPTS);
    await t.pool.query(`UPDATE connect_schema.customer_credentials SET locked_until = now() - interval '1 second' WHERE account_id = $1`, [c.id]);
    expect((await h.passwords.login({ phone, password: 'mat-khau-dung' }, CTX(freshIp()))).status).toBe('ok');
  });

  it('trang đăng nhập ERP: handoff không cấp phiên, trả link cổng khách + mã một lần; đổi mã ra phiên đúng tài khoản, lần hai 401; mã hết hạn 401', async () => {
    const t = h.tenants.a;
    const owner = await staff(t, 'Sale Chuyển');
    const phone = freshPhone();
    const c = await joined(t, owner, 'Khách Chuyển Trang', phone);
    await h.passwords.set(c.principal, { phone, newPassword: 'mat-khau-dung' }, CTX());
    const sessionsBefore = (await t.pool.query(`SELECT count(*)::int AS n FROM connect_schema.customer_sessions WHERE account_id = $1`, [c.id])).rows[0].n;
    const result = await h.passwords.login({ phone, password: 'mat-khau-dung', handoff: true }, CTX(freshIp()));
    if (result.status !== 'handoff') throw new Error('phải trả mã chuyển');
    expect(result.handoffUrl).toMatch(/^https:\/\/connect\.svndts\.com\/dang-nhap#[A-Za-z0-9_-]{43}$/);
    expect((await t.pool.query(`SELECT count(*)::int AS n FROM connect_schema.customer_sessions WHERE account_id = $1`, [c.id])).rows[0].n).toBe(sessionsBefore);
    const code = result.handoffUrl.split('#')[1];
    expect(JSON.stringify((await h.platformPool.query(`SELECT * FROM connect_platform_schema.customer_login_handoffs`)).rows)).not.toContain(code);
    const issued = await h.passwords.exchangeHandoff(code, CTX(freshIp()));
    expect(principalOf(t, issued, 'x').accountId).toBe(c.id);
    expect(issued.response.profile.tenantCode).toBe(t.slug);
    await rejects(h.passwords.exchangeHandoff(code, CTX(freshIp())), 401);
    const again = await h.passwords.login({ phone, password: 'mat-khau-dung', handoff: true }, CTX(freshIp()));
    if (again.status !== 'handoff') throw new Error('phải trả mã chuyển');
    await h.platformPool.query(`UPDATE connect_platform_schema.customer_login_handoffs SET expires_at = now() - interval '1 second' WHERE used_at IS NULL`);
    await rejects(h.passwords.exchangeHandoff(again.handoffUrl.split('#')[1], CTX(freshIp())), 401);
  });
});
