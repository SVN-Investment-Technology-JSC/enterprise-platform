import { CONNECT_PERSONAL_SPACE_NAME } from '@enterprise-platform/contracts-connect';
import { ADMIN_URL, buildHarness, CTX, type Harness } from '../test-support/connect-harness.js';
import type { IssuedAccount } from './connect-account.service.js';
import type { IdentityPrincipal } from './connect-auth.service.js';
import { ConnectCallService, type ConnectCallTargetResponse } from './connect-call.service.js';
import { writeCustomerCallPrefs } from './connect-call-settings.js';
import type { CustomerPrincipal } from './connect-deps.js';

const integration = ADMIN_URL ? describe : describe.skip;

/** HTTP status của một lời gọi (hoặc 200 khi thành công). */
async function status(promise: Promise<unknown>): Promise<number> {
  return promise.then(() => 200, (e: { getStatus?: () => number }) => e.getStatus?.() ?? -1);
}

/**
 * Gọi trong VÙNG CÁ NHÂN (khách ↔ khách), kiểm thử tích hợp (PostgreSQL tạm, chạy ở CI). Quyết "ai gọi được ai", "Thêm người" và danh sách người mời cho hội thoại cá
 * nhân (bạn bè 1-1 và nhóm), tôn trọng "Nhận cuộc gọi đến" theo tài khoản cá nhân, CÁCH LY với doanh nghiệp (khách công ty không chạm được, tenant công ty không trả
 * dạng personal), và công tắc Super admin tắt gọi.
 */
integration('SVN Connect: gọi vùng Cá nhân (PostgreSQL tạm)', () => {
  let h: Harness;
  let calls: ConnectCallService;
  let ipSeq = 0;
  let phoneSeq = 0;
  let termsVersion = '';
  const freshIp = () => `198.51.110.${(++ipSeq % 250) + 1}`;
  const freshPhone = () => `09${String(60000000 + ++phoneSeq).padStart(8, '0')}`;

  beforeAll(async () => {
    h = await buildHarness({ personal: true });
    termsVersion = (await h.accounts.publicTerms()).version;
    calls = new ConnectCallService(h.databases, h.limits, h.chat, h.staff, h.platform, h.personal!.registry);
  }, 240_000);
  afterAll(async () => h?.close(), 60_000);
  beforeEach(async () => {
    for (const t of [h.tenants.a, h.tenants.b]) h.limits.features.set(`${t.id}:feature.connect`, true);
    await h.platformPool.query(`UPDATE connect_platform_schema.otp_settings SET guest_start_per_ip_hour = 1000`);
    (h.rates as unknown as { entries: Map<string, unknown> }).entries.clear();
    // Mặc định: vùng cá nhân bật gọi.
    await h.personal!.registry.saveSettings({ ...(await h.personal!.registry.info()).settings, callsEnabled: true, callMax: 8 }, null);
    h.personal!.registry.invalidate();
  });

  const personal = () => {
    if (!h.personal) throw new Error('harness thiếu vùng cá nhân');
    return h.personal;
  };
  const sharedLink = () => h.staff.createInvitation(h.tenants.a.staff.manager, { shared: true, expiresInHours: 24 }, h.tenants.a.slug);
  const identityOf = (issued: IssuedAccount): IdentityPrincipal => {
    const claims = h.identityTokens.verify(issued.accessToken);
    return { kind: 'customer-identity', identityId: claims?.identityId as string, sessionId: claims?.sessionId as string, displayName: issued.response.account.displayName };
  };
  const person = async (name: string) => {
    const phone = freshPhone();
    const issued = await h.accounts.register({ tenantCode: h.tenants.a.slug, invitationCode: (await sharedLink()).code, displayName: name, phone, password: 'mat-khau-chung-1', acceptTermsVersion: termsVersion, via: 'link' }, CTX(freshIp()));
    const identity = identityOf(issued);
    const session = await personal().service.session(identity, CTX(freshIp()), true);
    const claims = h.tokens.verify(session.accessToken);
    const principal: CustomerPrincipal = { kind: 'customer', tenantId: personal().tenant.id, accountId: claims?.accountId as string, sessionId: claims?.sessionId as string, displayName: name };
    return { phone, identity, principal, accountId: principal.accountId };
  };
  const befriend = async (x: Awaited<ReturnType<typeof person>>, y: Awaited<ReturnType<typeof person>>) => {
    await personal().service.addByPhone(x.principal, { phone: y.phone });
    const incoming = (await personal().service.friends(y.principal)).incoming.find((r) => r.person.id === x.principal.accountId);
    await personal().service.respond(y.principal, incoming?.id, true);
    return (await personal().service.friends(x.principal)).friends.find((f) => f.id === y.principal.accountId)?.conversationId as string;
  };
  const okTarget = (t: ConnectCallTargetResponse) => {
    if (!t.ok) throw new Error(`mong đợi ok, nhận ${t.reason}: ${t.message}`);
    return t;
  };

  it('chat bạn bè 1-1: người gọi là một trong hai, đổ chuông bạn kia (dạng group, không nhân viên, cờ personal)', async () => {
    const a = await person('An');
    const b = await person('Bình');
    const conv = await befriend(a, b);
    const t = okTarget(await calls.customerTarget(personal().tenant.id, a.accountId, conv));
    expect(t).toMatchObject({ personal: true, group: true, staffIds: [], businessName: CONNECT_PERSONAL_SPACE_NAME });
    expect(t.customers?.map((c) => c.id).sort()).toEqual([a.accountId, b.accountId].sort());
  });

  it('nhóm cá nhân: đổ chuông mọi thành viên; người ngoài hội thoại gọi → 404', async () => {
    const a = await person('An');
    const b = await person('Bình');
    const c = await person('Cúc');
    const outsider = await person('Dũng');
    await befriend(a, b);
    await befriend(a, c);
    const group = await personal().service.createGroup(a.principal, { title: 'Nhóm lớp', friendIds: [b.accountId, c.accountId] });
    const t = okTarget(await calls.customerTarget(personal().tenant.id, a.accountId, group.id));
    expect(t.customers?.map((c2) => c2.id).sort()).toEqual([a.accountId, b.accountId, c.accountId].sort());
    expect(t.conversationTitle).toBe('Nhóm lớp');
    expect(await status(calls.customerTarget(personal().tenant.id, outsider.accountId, group.id))).toBe(404);
  });

  it('tôn trọng "Nhận cuộc gọi đến": thành viên tắt chuông bị loại khỏi đổ chuông', async () => {
    const a = await person('An');
    const b = await person('Bình');
    const conv = await befriend(a, b);
    const db = await h.databases.pool(personal().tenant.id);
    await writeCustomerCallPrefs(db, b.accountId, { ringEnabled: false });
    const t = okTarget(await calls.customerTarget(personal().tenant.id, a.accountId, conv));
    expect(t.customers?.map((c) => c.id)).toEqual([a.accountId]);
  });

  it('"Thêm người" và danh sách người mời: chỉ thành viên khác của chính hội thoại, không có nhân viên', async () => {
    const a = await person('An');
    const b = await person('Bình');
    const c = await person('Cúc');
    await befriend(a, b);
    await befriend(a, c);
    const group = await personal().service.createGroup(a.principal, { title: 'Nhóm', friendIds: [b.accountId, c.accountId] });
    const cands = await calls.customerCandidates(personal().tenant.id, a.accountId, group.id);
    expect(cands.enabled).toBe(true);
    expect(cands.staff).toEqual([]);
    expect(cands.customers.map((x) => x.id).sort()).toEqual([b.accountId, c.accountId].sort());
    const check = await calls.customerAddCheck(personal().tenant.id, a.accountId, group.id, [], [b.accountId, 'cccccccc-0000-4000-8000-0000000000ff']);
    if (!check.ok) throw new Error('mong đợi ok');
    expect(check.staff).toEqual([]);
    expect(check.customers.map((x) => x.id)).toEqual([b.accountId]);
  });

  it('CÁCH LY: khách công ty không chạm được hội thoại cá nhân; Super admin tắt gọi → feature_disabled', async () => {
    const a = await person('An');
    const b = await person('Bình');
    const conv = await befriend(a, b);
    // Hội thoại cá nhân không tồn tại trong DB công ty A → 404 (thẻ dịch vụ không vượt được ranh giới DB).
    expect(await status(calls.customerTarget(h.tenants.a.id, a.accountId, conv))).toBe(404);
    // Super admin tắt gọi cá nhân.
    await h.personal!.registry.saveSettings({ ...(await h.personal!.registry.info()).settings, callsEnabled: false }, null);
    h.personal!.registry.invalidate();
    expect(await calls.customerTarget(personal().tenant.id, a.accountId, conv)).toMatchObject({ ok: false, reason: 'feature_disabled' });
  });
});
