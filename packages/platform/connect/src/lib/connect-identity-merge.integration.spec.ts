import { CONNECT_PARTNER_ERRORS } from '@enterprise-platform/contracts-connect';
import { ADMIN_URL, buildHarness, CTX, type Harness, type TestTenant } from '../test-support/connect-harness.js';
import { customerViewer } from './connect-customer.service.js';
import { ConnectErpLinks } from './connect-erp-links.js';
import { ConnectIdentityMerge, PgIdentityMergeRepo } from './connect-identity-merge.js';
import { ConnectPartnerBridge, type PartnerStaff } from './connect-partner.service.js';

const integration = ADMIN_URL ? describe : describe.skip;

async function rejects(promise: Promise<unknown>, status: number, code?: string): Promise<Record<string, unknown>> {
  const error = await promise.then(() => null, (e: { getStatus?: () => number; getResponse?: () => unknown }) => e);
  expect(error).not.toBeNull();
  expect(error?.getStatus?.()).toBe(status);
  const body = (error?.getResponse?.() ?? {}) as Record<string, unknown>;
  if (code) expect(body['code']).toBe(code);
  return body;
}

/**
 * Gộp tài khoản khách bằng SĐT vào tài khoản ERP (`partner/merge*`) trên DB thật (nền tảng + hai doanh nghiệp): tài khoản ERP-khách ở B chuyển sang tài khoản SĐT,
 * hội thoại/tin giữ nguyên, liên kết trỏ tài khoản SĐT, số không chép sang B, trùng doanh nghiệp thì từ chối và không đổi gì, gọi lại thì không đổi gì.
 */
integration('ERP Connect: gộp tài khoản SĐT vào tài khoản ERP (PostgreSQL tạm)', () => {
  let h: Harness;
  let links: ConnectErpLinks;
  let bridge: ConnectPartnerBridge;
  let merges: ConnectIdentityMerge;
  let termsVersion = '';
  let ipSeq = 0;
  let phoneSeq = 0;
  const freshIp = () => `198.51.121.${(++ipSeq % 250) + 1}`;
  const freshPhone = () => `09${String(52000000 + ++phoneSeq).padStart(8, '0')}`;
  const resetRates = () => (h.rates as unknown as { entries: Map<string, unknown> }).entries.clear();
  const PASSWORD = 'mat-khau-chung-1';

  beforeAll(async () => {
    h = await buildHarness({ legacyGuestEntry: false });
    links = new ConnectErpLinks(h.platformPool);
    const access = { authorizedPrincipal: async () => { throw new Error('không dùng'); }, requireCsrf: () => undefined };
    bridge = new ConnectPartnerBridge(access as never, h.limits, links, h.platform, h.auth, h.accounts, h.accountStore, h.databases, h.otp, h.customers);
    merges = new ConnectIdentityMerge(h.accounts, new PgIdentityMergeRepo(h.platformPool, h.databases), h.otp);
    termsVersion = (await h.accounts.publicTerms()).version;
  }, 180_000);
  afterAll(async () => h?.close(), 60_000);
  beforeEach(async () => {
    for (const t of [h.tenants.a, h.tenants.b]) h.limits.features.set(`${t.id}:feature.connect`, true);
    await h.platformPool.query(`UPDATE connect_platform_schema.otp_settings SET guest_start_per_ip_hour = 1000`);
    resetRates();
  });

  const partnerStaff = async (t: TestTenant, label: string): Promise<PartnerStaff> => {
    const s = await t.newStaff(label, [], []);
    return { tenantId: s.tenantId, tenantSlug: t.slug, userId: s.userId, displayName: label };
  };
  const sharedLink = async (t: TestTenant) => h.staff.createInvitation(t.staff.manager, { shared: true, expiresInHours: 24 }, t.slug);
  const registerPhone = async (t: TestTenant, phone: string, name: string) => {
    const issued = await h.accounts.register({ tenantCode: t.slug, invitationCode: (await sharedLink(t)).code, displayName: name, phone, password: PASSWORD, acceptTermsVersion: termsVersion, via: 'link' }, CTX(freshIp()));
    return issued.response.identity.id;
  };
  const accountIdentity = async (t: TestTenant, accountId: string) =>
    (await t.pool.query<{ identity_id: string | null }>(`SELECT identity_id FROM connect_schema.customer_accounts WHERE id = $1`, [accountId])).rows[0]?.identity_id ?? null;

  it('gộp: tài khoản ERP-khách ở B chuyển sang tài khoản SĐT (cùng mã khách, tin cũ còn, số không chép sang B), liên kết trỏ SĐT, đăng nhập SĐT thấy B; gọi lại không đổi gì', async () => {
    const a = h.tenants.a;
    const b = h.tenants.b;
    const tho = await partnerStaff(a, 'Hồ Thọ');
    const joined = await bridge.join(tho, { tenantCode: b.slug, invitationCode: (await sharedLink(b)).code }, CTX(freshIp()));
    const before = await bridge.principalFor(tho, b.slug, CTX(freshIp()));
    await h.customers.chat.send(b.id, customerViewer(before), joined.conversationId as string, { body: 'Tin trước khi gộp' });
    const erpIdentity = (await links.activeByUser(a.id, tho.userId))?.identity_id as string;
    // Tài khoản SĐT cũ của chính người này là khách của công ty A (công ty của mình).
    const phone = freshPhone();
    const phoneIdentity = await registerPhone(a, phone, 'Thọ SĐT');

    await rejects(merges.preview(tho, { phone, password: 'sai-mat-khau-1' }, CTX(freshIp())), 400, CONNECT_PARTNER_ERRORS.mergeLoginFailed);
    const preview = await merges.preview(tho, { phone, password: PASSWORD }, CTX(freshIp()));
    expect(preview).toMatchObject({ status: 'ready', displayName: 'Thọ SĐT', companies: [{ tenantCode: a.slug, ownCompany: true }], conflicts: [] });
    expect(await accountIdentity(b, joined.customerId)).toBe(erpIdentity);

    const merged = await merges.merge(tho, { phone, password: PASSWORD }, CTX(freshIp()));
    expect(merged).toMatchObject({ already: false, movedTenants: 1 });
    expect(merged.companies.map((c) => c.tenantCode).sort()).toEqual([a.slug, b.slug].sort());
    expect(await accountIdentity(b, joined.customerId)).toBe(phoneIdentity);
    expect((await links.activeByUser(a.id, tho.userId))?.identity_id).toBe(phoneIdentity);
    const retired = (await h.platformPool.query<{ status: string }>(`SELECT status FROM connect_platform_schema.connect_identities WHERE id = $1`, [erpIdentity])).rows[0];
    expect(retired.status).toBe('left');
    expect((await h.platform.memberships(erpIdentity))).toEqual([]);
    const audit = await h.platformPool.query<{ action: string }>(`SELECT action FROM connect_platform_schema.identity_audit WHERE identity_id = ANY($1::uuid[]) AND action LIKE 'identity.%merge%'`, [[erpIdentity, phoneIdentity]]);
    expect(audit.rows.map((r) => r.action).sort()).toEqual(['identity.erp-merge', 'identity.merged-into']);
    expect((await b.pool.query(`SELECT 1 FROM connect_schema.audit_logs WHERE action = 'customer.identity-merge' AND target_id = $1`, [joined.customerId])).rowCount).toBe(1);

    // Cầu nối vẫn vào đúng khách ở B (cùng phiên cầu nối), tin cũ còn; công ty của mình không hiện trong ERP.
    const after = await bridge.principalFor(tho, b.slug, CTX(freshIp()));
    expect(after).toMatchObject({ accountId: joined.customerId, sessionId: before.sessionId });
    const page = await h.customers.chat.page(b.id, customerViewer(after), joined.conversationId as string, {});
    expect(page.messages.some((m) => m.body === 'Tin trước khi gộp')).toBe(true);
    expect((await bridge.tenants(tho)).map((t) => t.tenantCode)).toEqual([b.slug]);
    // B không nhận được số điện thoại.
    const inbox = await h.staff.conversations(b.staff.manager, {});
    expect(inbox.find((c) => c.id === joined.conversationId)?.customer).toMatchObject({ phone: '' });
    // Đăng nhập bằng SĐT như cũ: thấy cả A và B.
    const login = await h.accounts.login({ phone, password: PASSWORD }, CTX(freshIp()));
    expect('response' in login && login.response.companies.map((c) => c.tenantCode).sort()).toEqual([a.slug, b.slug].sort());

    expect(await merges.merge(tho, { phone, password: PASSWORD }, CTX(freshIp()))).toMatchObject({ already: true, movedTenants: 0 });
    expect((await merges.preview(tho, { phone, password: PASSWORD }, CTX(freshIp()))).status).toBe('already');
  });

  it('cả hai đều là khách của B: preview conflict, merge 409 merge_conflict và KHÔNG đổi gì ở B lẫn nền tảng', async () => {
    const a = h.tenants.a;
    const b = h.tenants.b;
    const lan = await partnerStaff(a, 'Lê Lan');
    const joined = await bridge.join(lan, { tenantCode: b.slug, invitationCode: (await sharedLink(b)).code }, CTX(freshIp()));
    const erpIdentity = (await links.activeByUser(a.id, lan.userId))?.identity_id as string;
    const phone = freshPhone();
    const phoneIdentity = await registerPhone(b, phone, 'Lan SĐT');
    const preview = await merges.preview(lan, { phone, password: PASSWORD }, CTX(freshIp()));
    expect(preview).toMatchObject({ status: 'conflict', conflicts: [{ tenantCode: b.slug, tenantName: b.name }] });
    const body = await rejects(merges.merge(lan, { phone, password: PASSWORD }, CTX(freshIp())), 409, CONNECT_PARTNER_ERRORS.mergeConflict);
    expect(body['conflicts']).toEqual([{ tenantCode: b.slug, tenantName: b.name, ownCompany: false }]);
    expect(await accountIdentity(b, joined.customerId)).toBe(erpIdentity);
    expect((await links.activeByUser(a.id, lan.userId))?.identity_id).toBe(erpIdentity);
    expect((await h.platform.membership(phoneIdentity, b.id))).not.toBeNull();
    expect((await h.platform.membership(erpIdentity, b.id))?.customer_account_id).toBe(joined.customerId);
  });

  it('chưa từng vào bằng ERP: gộp = tạo liên kết tới tài khoản SĐT, ERP mở được hội thoại của SĐT ở B; người ERP khác dùng cùng tài khoản SĐT: 409 merge_linked', async () => {
    const a = h.tenants.a;
    const b = h.tenants.b;
    const minh = await partnerStaff(a, 'Trần Minh');
    const phone = freshPhone();
    const phoneIdentity = await registerPhone(b, phone, 'Minh SĐT');
    expect(await merges.merge(minh, { phone, password: PASSWORD }, CTX(freshIp()))).toMatchObject({ already: false, movedTenants: 0, companies: [{ tenantCode: b.slug, ownCompany: false }] });
    expect((await links.activeByUser(a.id, minh.userId))?.identity_id).toBe(phoneIdentity);
    const principal = await bridge.principalFor(minh, b.slug, CTX(freshIp()));
    expect(principal.accountId).toBe((await h.platform.membership(phoneIdentity, b.id))?.customer_account_id);
    expect((await bridge.conversations(minh, CTX(freshIp()))).items.length).toBeGreaterThan(0);

    const other = await partnerStaff(a, 'Người Khác');
    expect((await merges.preview(other, { phone, password: PASSWORD }, CTX(freshIp()))).status).toBe('linked');
    await rejects(merges.merge(other, { phone, password: PASSWORD }, CTX(freshIp())), 409, CONNECT_PARTNER_ERRORS.mergeLinked);
    expect(await links.activeByUser(a.id, other.userId)).toBeNull();
  });

  it('nhân viên B (công ty khác) gộp tài khoản SĐT là khách của A: doanh nghiệp A mở được bằng ERP của B, B là công ty của mình', async () => {
    const a = h.tenants.a;
    const b = h.tenants.b;
    const vy = await partnerStaff(b, 'Đỗ Vy');
    const phone = freshPhone();
    await registerPhone(a, phone, 'Vy SĐT');
    await registerPhoneJoin(b, phone);
    const preview = await merges.preview(vy, { phone, password: PASSWORD }, CTX(freshIp()));
    expect(preview.companies).toEqual(expect.arrayContaining([{ tenantCode: a.slug, tenantName: a.name, ownCompany: false }, { tenantCode: b.slug, tenantName: b.name, ownCompany: true }]));
    await merges.merge(vy, { phone, password: PASSWORD }, CTX(freshIp()));
    expect((await bridge.tenants(vy)).map((t) => t.tenantCode)).toEqual([a.slug]);
  });

  /** Tài khoản SĐT đã có vào thêm doanh nghiệp `t` bằng link chung (đăng nhập bằng lời mời). */
  async function registerPhoneJoin(t: TestTenant, phone: string) {
    await h.accounts.inviteLogin({ tenantCode: t.slug, invitationCode: (await sharedLink(t)).code, phone, password: PASSWORD }, CTX(freshIp()));
  }
});
