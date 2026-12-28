import { CONNECT_ACCOUNT_ERRORS, CONNECT_ACCOUNT_LOGIN_LIMITS, normalizeInviteShortCode } from '@enterprise-platform/contracts-connect';
import { ADMIN_URL, buildHarness, CTX, type Harness, type TestTenant } from '../test-support/connect-harness.js';
import type { IssuedAccount } from './connect-account.service.js';
import type { IdentityPrincipal, IssuedSession } from './connect-auth.service.js';
import type { CustomerPrincipal } from './connect-deps.js';
import type { StaffPrincipal } from './connect-staff.service.js';

const integration = ADMIN_URL ? describe : describe.skip;

async function rejects(promise: Promise<unknown>, status: number, code?: string) {
  const error = await promise.then(() => null, (e: { getStatus?: () => number; getResponse?: () => unknown }) => e);
  expect(error).not.toBeNull();
  expect(error?.getStatus?.()).toBe(status);
  if (code) expect((error?.getResponse?.() as { code?: string })?.code).toBe(code);
}

/** Khoá chỉ có ở DTO NHÂN VIÊN: không bao giờ được xuất hiện trong phản hồi tài khoản của khách. */
const STAFF_ONLY_KEYS = ['assignedUserId', 'assigned_user_id', 'ownerUserId', 'ownerName', 'shareLevel', 'share_level', 'labels', 'notes', 'internalNote', 'canShare', 'reach', 'created_by_user_id', 'createdByUserId', 'password_hash', 'passwordHash', 'phone_hash', 'refreshHash'];

integration('ERP Connect: tài khoản khách dùng chung (PostgreSQL tạm)', () => {
  let h: Harness;
  let ipSeq = 0;
  let phoneSeq = 0;
  const freshIp = () => `198.51.107.${(++ipSeq % 250) + 1}`;
  const freshPhone = () => `09${String(40000000 + ++phoneSeq).padStart(8, '0')}`;
  const resetRates = () => (h.rates as unknown as { entries: Map<string, unknown> }).entries.clear();
  let termsVersion = '';

  beforeAll(async () => {
    h = await buildHarness();
    termsVersion = (await h.accounts.publicTerms()).version;
  }, 180_000);
  afterAll(async () => h?.close(), 60_000);
  beforeEach(async () => {
    for (const t of [h.tenants.a, h.tenants.b]) h.limits.features.set(`${t.id}:feature.connect`, true);
    await h.platformPool.query(`UPDATE connect_platform_schema.otp_settings SET guest_start_per_ip_hour = 1000`);
    resetRates();
  });

  const staff = (t: TestTenant, label: string): Promise<StaffPrincipal> => t.newStaff(label, [], ['connect.inbox.view', 'connect.invite.manage', 'connect.customer.view_all', 'connect.inbox.manage']);
  const identityOf = (issued: IssuedAccount): IdentityPrincipal => {
    const claims = h.identityTokens.verify(issued.accessToken);
    return { kind: 'customer-identity', identityId: claims?.identityId as string, sessionId: claims?.sessionId as string, displayName: issued.response.account.displayName };
  };
  const companyOf = (t: TestTenant, issued: IssuedSession): CustomerPrincipal => {
    const claims = h.tokens.verify(issued.accessToken);
    return { kind: 'customer', tenantId: t.id, accountId: claims?.accountId as string, sessionId: claims?.sessionId as string, displayName: issued.response.profile.displayName };
  };

  /** Nhân viên tạo khách (link cá nhân). */
  const personalLink = async (t: TestTenant, owner: StaffPrincipal, name: string) => h.staff.createCustomer(owner, { displayName: name }, t.slug);
  /** Link chung (QR) của doanh nghiệp. */
  const sharedLink = async (t: TestTenant) => h.staff.createInvitation(t.staff.manager, { shared: true, expiresInHours: 24 }, t.slug);

  const register = async (t: TestTenant, invitationCode: string, phone: string, name = 'Khách Tài Khoản') =>
    h.accounts.register({ tenantCode: t.slug, invitationCode, displayName: name, phone, password: 'mat-khau-chung-1', acceptTermsVersion: termsVersion, via: 'link' }, CTX(freshIp()));

  it('đăng ký từ lời mời: tạo tài khoản (số CHƯA xác minh), vào luôn doanh nghiệp, lưu vết người mời, bản sao quyền riêng tư; DTO khách không có trường nội bộ', async () => {
    const t = h.tenants.a;
    const owner = await staff(t, 'Sale Lan');
    const made = await personalLink(t, owner, 'Cty Minh Phát');
    const phone = freshPhone();
    const issued = await register(t, made.code, phone, 'Anh Minh');
    expect(issued.response.account).toMatchObject({ displayName: 'Anh Minh', phoneVerified: false, hasPassword: true });
    expect(issued.response.session?.profile.tenantCode).toBe(t.slug);
    expect(issued.response.companies.map((c) => c.tenantCode)).toEqual([t.slug]);
    expect(issued.response.companies[0].inviteTrace).toMatchObject({ invitedByKind: 'staff', invitedById: owner.userId, invitedByName: 'Sale Lan', via: 'link' });
    // Nhận ĐÚNG khách nhân viên tạo sẵn (cầm link cá nhân), không tạo trùng.
    const tenantAccount = (await t.pool.query<{ id: string; identity_id: string; invited_by_kind: string; privacy: unknown }>(`SELECT id, identity_id, invited_by_kind, privacy FROM connect_schema.customer_accounts WHERE id = $1`, [made.customer.id])).rows[0];
    expect(tenantAccount.identity_id).toBe(issued.response.account.id);
    expect(tenantAccount.invited_by_kind).toBe('staff');
    expect(tenantAccount.privacy).toMatchObject({ readReceipts: true });
    const me = await h.accounts.me(identityOf(issued));
    const text = JSON.stringify({ issued: issued.response, me });
    for (const key of STAFF_ONLY_KEYS) expect(text).not.toContain(`"${key}"`);
  });

  it('số đã có tài khoản: đăng ký 409 phone_taken; nhận tài khoản từ phiên doanh nghiệp cũng 409; `existing` + đúng mật khẩu thì nối vào tài khoản cũ', async () => {
    const phone = freshPhone();
    await register(h.tenants.a, (await sharedLink(h.tenants.a)).code, phone);
    await rejects(register(h.tenants.b, (await sharedLink(h.tenants.b)).code, phone), 409, CONNECT_ACCOUNT_ERRORS.phoneTaken);
    // Khách vào B bằng link (vãng lai) rồi muốn "Tạo tài khoản": số đã có → 409, đăng nhập để liên kết.
    const guest = await h.auth.startGuest({ tenantCode: h.tenants.b.slug, invitationCode: (await sharedLink(h.tenants.b)).code, displayName: 'Khách B' }, CTX(freshIp()));
    const principal = companyOf(h.tenants.b, guest);
    await rejects(h.accounts.claim(principal, { phone, password: 'mat-khau-moi-123', acceptTermsVersion: termsVersion }, CTX(freshIp())), 409, CONNECT_ACCOUNT_ERRORS.phoneTaken);
    await rejects(h.accounts.claim(principal, { phone, password: 'sai-mat-khau', acceptTermsVersion: '', existing: true }, CTX(freshIp())), 401);
    const linked = await h.accounts.claim(principal, { phone, password: 'mat-khau-chung-1', acceptTermsVersion: '', existing: true }, CTX(freshIp()));
    expect(linked.response.companies.map((c) => c.tenantCode).sort()).toEqual([h.tenants.a.slug, h.tenants.b.slug].sort());
    // Phiên doanh nghiệp đang dùng thành phiên con của phiên tài khoản.
    const session = (await h.tenants.b.pool.query<{ identity_session_id: string | null }>(`SELECT identity_session_id FROM connect_schema.customer_sessions WHERE id = $1`, [principal.sessionId])).rows[0];
    expect(session.identity_session_id).toBe(identityOf(linked).sessionId);
  });

  it('KHÔNG nối doanh nghiệp khi chưa mở lời mời của nó: link sai mã / mã của doanh nghiệp khác → 404; đổi thẻ doanh nghiệp chưa nối → 404; đăng ký cùng số ở doanh nghiệp khác không tự gộp', async () => {
    const a = h.tenants.a;
    const b = h.tenants.b;
    const issued = await register(a, (await sharedLink(a)).code, freshPhone());
    const identity = identityOf(issued);
    await rejects(h.accounts.link(identity, { tenantCode: b.slug, invitationCode: 'khong-co-ma-nay' }, CTX(freshIp())), 404);
    // Mã của A đưa sang B: lời mời tra trong DB của B nên không có.
    await rejects(h.accounts.link(identity, { tenantCode: b.slug, invitationCode: (await sharedLink(a)).code }, CTX(freshIp())), 404);
    await rejects(h.accounts.companyToken(identity, b.slug, CTX(freshIp())), 404);
    // Nhân viên B tạo khách có ĐÚNG số này: vẫn không nối (số chưa xác minh), cho tới khi khách tự mở lời mời của B.
    const prepared = await h.staff.createCustomer(b.staff.manager, { displayName: 'Khách trùng số', phone: issued.response.account.phone ?? undefined }, b.slug);
    expect((await h.accounts.me(identity)).companies.map((c) => c.tenantCode)).toEqual([a.slug]);
    const joined = await h.accounts.link(identity, { tenantCode: b.slug, invitationCode: prepared.code }, CTX(freshIp()));
    expect(joined.companies.map((c) => c.tenantCode).sort()).toEqual([a.slug, b.slug].sort());
    expect((await h.accounts.companyToken(identity, b.slug, CTX(freshIp()))).response.profile.tenantCode).toBe(b.slug);
  });

  it('quên mật khẩu: phiên vào bằng link nhân viên cấp (≤ 30 phút) đặt lại được khi chỉ 1 doanh nghiệp; nối doanh nghiệp thứ 2 thì bị từ chối', async () => {
    const a = h.tenants.a;
    const b = h.tenants.b;
    const owner = await staff(a, 'Sale Hùng');
    const made = await personalLink(a, owner, 'Khách Quên Mật Khẩu');
    const phone = freshPhone();
    const issued = await register(a, made.code, phone);
    // Nhân viên A gửi lại link; khách mở link (máy mới) → phiên doanh nghiệp nguồn `link`.
    const resent = await h.staff.resendLink(owner, made.customer.id, a.slug);
    const company = companyOf(a, await h.auth.startGuest({ tenantCode: a.slug, invitationCode: resent.code }, CTX(freshIp())));
    const actor = { identityId: issued.response.account.id, accountSessionId: null, company };
    expect(await h.accounts.passwordStatus(actor)).toMatchObject({ canResetWithoutCurrent: true, viaCompanySession: true });
    await h.accounts.setPassword(actor, { newPassword: 'mat-khau-dat-lai-1' }, CTX(freshIp()));
    // Đổi mật khẩu thu hồi phiên tài khoản cũ.
    expect(await h.platform.liveIdentitySession(identityOf(issued).sessionId, issued.response.account.id)).toBeNull();
    const again = await h.accounts.login({ phone, password: 'mat-khau-dat-lai-1' }, CTX(freshIp()));
    expect('handoffUrl' in again).toBe(false);
    // Nối thêm B: luật không còn cho đặt lại bằng link của A (nhân viên A không được chiếm tài khoản đang dùng ở B).
    await h.accounts.link(identityOf(again as IssuedAccount), { tenantCode: b.slug, invitationCode: (await sharedLink(b)).code }, CTX(freshIp()));
    const resent2 = await h.staff.resendLink(owner, made.customer.id, a.slug);
    const company2 = companyOf(a, await h.auth.startGuest({ tenantCode: a.slug, invitationCode: resent2.code }, CTX(freshIp())));
    const actor2 = { identityId: issued.response.account.id, accountSessionId: null, company: company2 };
    expect((await h.accounts.passwordStatus(actor2)).canResetWithoutCurrent).toBe(false);
    await rejects(h.accounts.setPassword(actor2, { newPassword: 'chiem-tai-khoan-1' }, CTX(freshIp())), 400, CONNECT_ACCOUNT_ERRORS.currentPasswordRequired);
    // Vùng Cá nhân đã bật cũng chặn (kể cả 1 doanh nghiệp).
    await h.platformPool.query(`UPDATE connect_platform_schema.connect_identities SET personal_enabled_at = now() WHERE id = $1`, [issued.response.account.id]);
    expect((await h.accounts.passwordStatus(actor2)).canResetWithoutCurrent).toBe(false);
  });

  it('đăng nhập: 401 chung (sai số, sai mật khẩu, chưa có tài khoản), khoá 15 phút sau 10 lần sai; mã chuyển từ trang ERP dùng một lần', async () => {
    const phone = freshPhone();
    await register(h.tenants.a, (await sharedLink(h.tenants.a)).code, phone);
    await rejects(h.accounts.login({ phone: freshPhone(), password: 'mat-khau-chung-1' }, CTX(freshIp())), 401);
    for (let i = 0; i < CONNECT_ACCOUNT_LOGIN_LIMITS.lockAttempts; i += 1) await rejects(h.accounts.login({ phone, password: `sai-${i}-mat-khau` }, CTX(freshIp())), 401);
    resetRates();
    await rejects(h.accounts.login({ phone, password: 'mat-khau-chung-1' }, CTX(freshIp())), 401);
    await h.platformPool.query(`UPDATE connect_platform_schema.connect_identities SET locked_until = now() - interval '1 second' WHERE phone_e164 = $1`, [`+84${phone.slice(1)}`]);
    const handoff = await h.accounts.login({ phone, password: 'mat-khau-chung-1', handoff: true }, CTX(freshIp()));
    expect('handoffUrl' in handoff && handoff.handoffUrl).toMatch(/^https:\/\/connect\.svndts\.com\/dang-nhap#[A-Za-z0-9_-]{43}$/);
    const code = (handoff as { handoffUrl: string }).handoffUrl.split('#')[1];
    expect((await h.accounts.exchangeHandoff(code, CTX(freshIp()))).response.companies).toHaveLength(1);
    await rejects(h.accounts.exchangeHandoff(code, CTX(freshIp())), 401);
  });

  it('mã mời gõ tay: mọi lời mời có mã ngắn, tra được qua `invite-code/resolve`, mở lời mời như mã dài; thu hồi thì 404', async () => {
    const t = h.tenants.a;
    const made = await sharedLink(t);
    expect(made.shortCode).toBeTruthy();
    const code = made.shortCode as string;
    expect(normalizeInviteShortCode(code.toLowerCase().replace('-', ' '))).toBe(code);
    expect(await h.accounts.resolveInviteCode(code.toLowerCase(), CTX(freshIp()))).toEqual({ tenantCode: t.slug, kind: 'tenant', path: `/${t.slug}/chung/${code}` });
    // Trang mời mở bằng mã dài hiện lại đúng mã ngắn; mở bằng mã ngắn cũng được.
    expect((await h.auth.portal(t.slug, made.code)).invitation?.shortCode).toBe(code);
    expect((await h.auth.portal(t.slug, code)).invitation).not.toBeNull();
    await h.staff.revokeInvitation(t.staff.manager, made.invitation.id);
    await rejects(h.accounts.resolveInviteCode(code, CTX(freshIp())), 404);
    await rejects(h.accounts.resolveInviteCode('ZZZ-ZZZZ', CTX(freshIp())), 404);
  });

  it('quyền riêng tư đồng bộ xuống mọi doanh nghiệp; xoá tài khoản rời mọi doanh nghiệp và giải phóng số', async () => {
    const phone = freshPhone();
    const issued = await register(h.tenants.a, (await sharedLink(h.tenants.a)).code, phone);
    const identity = identityOf(issued);
    await h.accounts.link(identity, { tenantCode: h.tenants.b.slug, invitationCode: (await sharedLink(h.tenants.b)).code }, CTX(freshIp()));
    await h.accounts.setPrivacy(identity, { readReceipts: false, autoDelete: '7d' }, CTX(freshIp()));
    for (const t of [h.tenants.a, h.tenants.b]) {
      const row = (await t.pool.query<{ privacy: Record<string, unknown> }>(`SELECT privacy FROM connect_schema.customer_accounts WHERE identity_id = $1`, [identity.identityId])).rows[0];
      expect(row.privacy).toMatchObject({ readReceipts: false, autoDelete: '7d', typingIndicator: true });
    }
    await rejects(h.accounts.setPrivacy(identity, { autoDelete: 'forever' }, CTX(freshIp())), 400);
    await rejects(h.accounts.deleteAccount(identity, { password: 'mat-khau-chung-1', confirm: 'xoa nhe' }, CTX(freshIp())), 400);
    await h.accounts.deleteAccount(identity, { password: 'mat-khau-chung-1', confirm: 'XOÁ' }, CTX(freshIp()));
    for (const t of [h.tenants.a, h.tenants.b]) {
      expect((await t.pool.query<{ status: string }>(`SELECT status FROM connect_schema.customer_accounts WHERE identity_id = $1`, [identity.identityId])).rows[0].status).toBe('left');
    }
    // Số được giải phóng: đăng ký lại bằng chính số đó được.
    expect((await register(h.tenants.a, (await sharedLink(h.tenants.a)).code, phone)).response.account.phone).toBe(`+84${phone.slice(1)}`);
  });
});
