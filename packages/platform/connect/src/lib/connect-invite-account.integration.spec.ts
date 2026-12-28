import { CONNECT_ACCOUNT_ERRORS } from '@enterprise-platform/contracts-connect';
import type { Request } from 'express';
import { ADMIN_URL, buildHarness, CTX, type Harness, type TestTenant } from '../test-support/connect-harness.js';
import type { IssuedSession } from './connect-auth.service.js';
import type { StaffPrincipal } from './connect-staff.service.js';

const integration = ADMIN_URL ? describe : describe.skip;

async function rejects(promise: Promise<unknown>, status: number, code?: string) {
  const error = await promise.then(() => null, (e: { getStatus?: () => number; getResponse?: () => unknown }) => e);
  expect(error).not.toBeNull();
  expect(error?.getStatus?.()).toBe(status);
  if (code) expect((error?.getResponse?.() as { code?: string })?.code).toBe(code);
}

/** Request tối thiểu cho `auth.principal`: thẻ doanh nghiệp qua Bearer + đường dẫn route (cổng chặn phiên chưa gắn tài khoản dựa vào đường dẫn). */
const requestFor = (issued: IssuedSession, path: string): Request => ({ headers: { authorization: `Bearer ${issued.accessToken}` }, cookies: {}, originalUrl: `/api/connect/v1/${path}`, url: `/api/connect/v1/${path}` }) as unknown as Request;

/**
 * Luồng khách vào bằng link (24/12): xác nhận số → nhập/đặt mật khẩu → mới vào chat. Harness dựng như bản thật (`legacyGuestEntry: false`): không còn vào nhanh,
 * phiên doanh nghiệp chưa gắn tài khoản bị chặn ở máy chủ trừ các route để đặt mật khẩu.
 */
integration('ERP Connect: vào bằng link phải có số + mật khẩu (PostgreSQL tạm)', () => {
  let h: Harness;
  let ipSeq = 0;
  let phoneSeq = 0;
  const freshIp = () => `198.51.109.${(++ipSeq % 250) + 1}`;
  const freshPhone = () => `09${String(50000000 + ++phoneSeq).padStart(8, '0')}`;
  const e164 = (phone: string) => `+84${phone.slice(1)}`;
  const resetRates = () => (h.rates as unknown as { entries: Map<string, unknown> }).entries.clear();
  let termsVersion = '';

  beforeAll(async () => {
    h = await buildHarness({ legacyGuestEntry: false });
    termsVersion = (await h.accounts.publicTerms()).version;
  }, 180_000);
  afterAll(async () => h?.close(), 60_000);
  beforeEach(async () => {
    for (const t of [h.tenants.a, h.tenants.b]) h.limits.features.set(`${t.id}:feature.connect`, true);
    resetRates();
  });

  const staff = (t: TestTenant, label: string): Promise<StaffPrincipal> => t.newStaff(label, [], ['connect.inbox.view', 'connect.invite.manage', 'connect.customer.view_all', 'connect.inbox.manage']);
  const sharedLink = async (t: TestTenant) => h.staff.createInvitation(t.staff.manager, { shared: true, expiresInHours: 24 }, t.slug);

  it('`guest/start` (vào chat không mật khẩu) bị từ chối 403 account_required với mọi loại link', async () => {
    const t = h.tenants.a;
    const owner = await staff(t, 'Sale Bỏ Vào Nhanh');
    const personal = await h.staff.createCustomer(owner, { displayName: 'Khách Cá Nhân' }, t.slug);
    for (const code of [personal.code, (await sharedLink(t)).code]) {
      await rejects(h.auth.startGuest({ tenantCode: t.slug, invitationCode: code, displayName: 'Khách' }, CTX(freshIp())), 403, CONNECT_ACCOUNT_ERRORS.accountRequired);
    }
  });

  it('link chung: số chưa có tài khoản → đặt mật khẩu (register) vào luôn; lần sau số đã có tài khoản → invite/login sai 401, đúng thì áp lời mời', async () => {
    const a = h.tenants.a;
    const b = h.tenants.b;
    const phone = freshPhone();
    const shared = await sharedLink(a);
    expect(await h.accounts.invitePhone({ tenantCode: a.slug, invitationCode: shared.code, phone }, CTX(freshIp()))).toMatchObject({ fixed: false, hasAccount: false, otpRequired: false, canReset: false });
    const issued = await h.accounts.register({ tenantCode: a.slug, invitationCode: shared.code, displayName: 'Chị Hoa', phone, password: 'mat-khau-hoa-1', acceptTermsVersion: termsVersion }, CTX(freshIp()));
    expect(issued.tenantSession?.response.profile.tenantCode).toBe(a.slug);
    expect(await h.accounts.invitePhone({ tenantCode: b.slug, invitationCode: (await sharedLink(b)).code, phone }, CTX(freshIp()))).toMatchObject({ hasAccount: true });
    const linkB = await sharedLink(b);
    await rejects(h.accounts.inviteLogin({ tenantCode: b.slug, invitationCode: linkB.code, phone, password: 'sai-mat-khau-1' }, CTX(freshIp())), 401);
    const joined = await h.accounts.inviteLogin({ tenantCode: b.slug, invitationCode: linkB.code, phone, password: 'mat-khau-hoa-1' }, CTX(freshIp()));
    expect(joined.tenantSession?.response.profile.tenantCode).toBe(b.slug);
    expect(joined.response.companies.map((c) => c.tenantCode).sort()).toEqual([a.slug, b.slug].sort());
    // Phiên doanh nghiệp vừa cấp gọi được API chat.
    await expect(h.auth.principal(requestFor(joined.tenantSession as IssuedSession, 'chat/conversations'))).resolves.toMatchObject({ tenantId: b.id });
  });

  it('link cá nhân gắn sẵn số: điền sẵn (che), không đổi được số; đăng ký bỏ trống số thì dùng số của lời mời; tài khoản khác số mở link → 409', async () => {
    const t = h.tenants.a;
    const owner = await staff(t, 'Sale Gắn Số');
    const phone = freshPhone();
    const made = await h.staff.createCustomer(owner, { displayName: 'Anh Gắn Số', phone }, t.slug);
    expect((await h.auth.portal(t.slug, made.code)).invitation?.phoneMasked).toBeTruthy();
    expect(await h.accounts.invitePhone({ tenantCode: t.slug, invitationCode: made.code }, CTX(freshIp()))).toMatchObject({ fixed: true, hasAccount: false });
    await rejects(h.accounts.invitePhone({ tenantCode: t.slug, invitationCode: made.code, phone: freshPhone() }, CTX(freshIp())), 409, CONNECT_ACCOUNT_ERRORS.invitePhoneMismatch);
    await rejects(
      h.accounts.register({ tenantCode: t.slug, invitationCode: made.code, displayName: '', phone: freshPhone(), password: 'mat-khau-gan-so', acceptTermsVersion: termsVersion }, CTX(freshIp())),
      409,
      CONNECT_ACCOUNT_ERRORS.invitePhoneMismatch,
    );
    // Tài khoản của số KHÁC (đang đăng nhập) mở link này: không chiếm được khách nhân viên tạo sẵn.
    const other = await h.accounts.register({ tenantCode: t.slug, invitationCode: (await sharedLink(t)).code, displayName: 'Người Khác', phone: freshPhone(), password: 'mat-khau-khac-1', acceptTermsVersion: termsVersion }, CTX(freshIp()));
    const claims = h.identityTokens.verify(other.accessToken);
    await rejects(
      h.accounts.link({ kind: 'customer-identity', identityId: claims?.identityId as string, sessionId: claims?.sessionId as string, displayName: 'Người Khác' }, { tenantCode: t.slug, invitationCode: made.code }, CTX(freshIp())),
      409,
      CONNECT_ACCOUNT_ERRORS.invitePhoneMismatch,
    );
    const issued = await h.accounts.register({ tenantCode: t.slug, invitationCode: made.code, displayName: '', password: 'mat-khau-gan-so', acceptTermsVersion: termsVersion }, CTX(freshIp()));
    expect(issued.response.account.phone).toBe(e164(phone));
    const bound = (await t.pool.query<{ identity_id: string }>(`SELECT identity_id FROM connect_schema.customer_accounts WHERE id = $1`, [made.customer.id])).rows[0];
    expect(bound.identity_id).toBe(issued.response.account.id);
  });

  it('quên mật khẩu bằng link nhân viên cấp lại: đặt mật khẩu mới, máy khác bị đăng xuất, vào luôn; nối doanh nghiệp thứ 2 thì 403 reset_not_allowed', async () => {
    const a = h.tenants.a;
    const owner = await staff(a, 'Sale Đặt Lại');
    const phone = freshPhone();
    const made = await h.staff.createCustomer(owner, { displayName: 'Khách Quên', phone }, a.slug);
    const first = await h.accounts.register({ tenantCode: a.slug, invitationCode: made.code, displayName: '', password: 'mat-khau-cu-12', acceptTermsVersion: termsVersion }, CTX(freshIp()));
    const firstClaims = h.identityTokens.verify(first.accessToken);
    const resent = await h.staff.resendLink(owner, made.customer.id, a.slug);
    expect(await h.accounts.invitePhone({ tenantCode: a.slug, invitationCode: resent.code }, CTX(freshIp()))).toMatchObject({ fixed: true, hasAccount: true, canReset: true });
    const reset = await h.accounts.inviteResetPassword({ tenantCode: a.slug, invitationCode: resent.code, newPassword: 'mat-khau-moi-12' }, CTX(freshIp()));
    expect(reset.tenantSession?.response.profile.tenantCode).toBe(a.slug);
    expect(await h.platform.liveIdentitySession(firstClaims?.sessionId as string, first.response.account.id)).toBeNull();
    await rejects(h.accounts.login({ phone, password: 'mat-khau-cu-12' }, CTX(freshIp())), 401);
    expect('handoffUrl' in (await h.accounts.login({ phone, password: 'mat-khau-moi-12' }, CTX(freshIp())))).toBe(false);
    // Thêm doanh nghiệp B: link của A không còn đặt lại được.
    await h.accounts.inviteLogin({ tenantCode: h.tenants.b.slug, invitationCode: (await sharedLink(h.tenants.b)).code, phone, password: 'mat-khau-moi-12' }, CTX(freshIp()));
    const resent2 = await h.staff.resendLink(owner, made.customer.id, a.slug);
    expect((await h.accounts.invitePhone({ tenantCode: a.slug, invitationCode: resent2.code }, CTX(freshIp()))).canReset).toBe(false);
    await rejects(h.accounts.inviteResetPassword({ tenantCode: a.slug, invitationCode: resent2.code, newPassword: 'chiem-tai-khoan' }, CTX(freshIp())), 403, CONNECT_ACCOUNT_ERRORS.resetNotAllowed);
  });

  it('khách vào nhanh kiểu cũ (phiên chưa gắn tài khoản): chat bị chặn 403 account_required, vẫn xem mình/nhận tài khoản; nhận xong giữ nguyên khách + hội thoại cũ', async () => {
    const t = h.tenants.a;
    const owner = await staff(t, 'Sale Khách Cũ');
    const made = await h.staff.createCustomer(owner, { displayName: 'Khách Cũ' }, t.slug);
    // Mô phỏng phiên cũ: phiên doanh nghiệp của khách chưa có tài khoản chung.
    const legacy = await h.auth.issueForAccount({ id: t.id, slug: t.slug, name: t.name }, made.customer.id, CTX(freshIp()), null, { platform: 'web', source: 'link', action: 'customer.guest-start' });
    await rejects(h.auth.principal(requestFor(legacy, 'chat/conversations')), 403, CONNECT_ACCOUNT_ERRORS.accountRequired);
    await rejects(h.auth.principal(requestFor(legacy, 'chat/conversations/x/messages')), 403, CONNECT_ACCOUNT_ERRORS.accountRequired);
    expect(await h.auth.sessionAlive(t.id, made.customer.id, h.tokens.verify(legacy.accessToken)?.sessionId as string)).toBe(false);
    await expect(h.auth.principal(requestFor(legacy, 'me'))).resolves.toMatchObject({ accountId: made.customer.id });
    const principal = await h.auth.principal(requestFor(legacy, 'account/claim'));
    const claimed = await h.accounts.claim(principal, { phone: freshPhone(), password: 'mat-khau-nhan-1', acceptTermsVersion: termsVersion }, CTX(freshIp()));
    expect(claimed.response.companies.map((c) => c.tenantCode)).toEqual([t.slug]);
    // Cùng phiên, cùng khách (không tạo khách mới): giờ chat được.
    await expect(h.auth.principal(requestFor(legacy, 'chat/conversations'))).resolves.toMatchObject({ accountId: made.customer.id });
  });

  it('tài khoản đã gắn nhưng CHƯA có mật khẩu (danh tính OTP cũ): chat bị chặn 403 password_required; đặt mật khẩu đầu tiên không cần mật khẩu cũ rồi chat được', async () => {
    const t = h.tenants.a;
    const phone = freshPhone();
    const issued = await h.accounts.register({ tenantCode: t.slug, invitationCode: (await sharedLink(t)).code, displayName: 'Chị OTP', phone, password: 'mat-khau-tam-1', acceptTermsVersion: termsVersion }, CTX(freshIp()));
    // Giả lập danh tính tạo qua OTP cũ: không có mật khẩu.
    await h.platformPool.query(`UPDATE connect_platform_schema.connect_identities SET password_hash = NULL, password_set_at = NULL WHERE id = $1`, [issued.response.account.id]);
    const claims = h.identityTokens.verify(issued.accessToken);
    const identity = { kind: 'customer-identity' as const, identityId: claims?.identityId as string, sessionId: claims?.sessionId as string, displayName: 'Chị OTP' };
    const company = await h.accounts.companyToken(identity, t.slug, CTX(freshIp()));
    await rejects(h.auth.principal(requestFor(company, 'chat/conversations')), 403, CONNECT_ACCOUNT_ERRORS.passwordRequired);
    expect(await h.auth.sessionAlive(t.id, h.tokens.verify(company.accessToken)?.accountId as string, h.tokens.verify(company.accessToken)?.sessionId as string)).toBe(false);
    const principal = await h.auth.principal(requestFor(company, 'account/password'));
    expect(await h.auth.accountState(principal)).toEqual({ hasAccount: true, hasPassword: false });
    const actor = { identityId: identity.identityId, accountSessionId: null, company: principal };
    expect(await h.accounts.passwordStatus(actor)).toMatchObject({ hasPassword: false });
    await h.accounts.setPassword(actor, { newPassword: 'mat-khau-dau-tien' }, CTX(freshIp()));
    await expect(h.auth.principal(requestFor(company, 'chat/conversations'))).resolves.toMatchObject({ tenantId: t.id });
    expect('handoffUrl' in (await h.accounts.login({ phone, password: 'mat-khau-dau-tien' }, CTX(freshIp())))).toBe(false);
  });
});
