import { CONNECT_ACCOUNT_ERRORS, CONNECT_PARTNER_ERRORS } from '@enterprise-platform/contracts-connect';
import { NotFoundException, UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';
import type { CustomerPrincipal } from './connect-deps.js';
import { ConnectPartnerBridge, type PartnerStaff } from './connect-partner.service.js';
import { sha256 } from './connect-store.js';

const A = { id: '11111111-1111-4111-8111-111111111111', slug: 'cty-a', name: 'Công ty A' };
const B = { id: '22222222-2222-4222-8222-222222222222', slug: 'cty-b', name: 'Công ty B' };
const C = { id: '33333333-3333-4333-8333-333333333333', slug: 'cty-c', name: 'Công ty C' };
const IDENTITY = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ACCOUNT_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ACCOUNT_C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const DIRECT = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const STAFF: PartnerStaff = { tenantId: A.id, tenantSlug: A.slug, userId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', displayName: 'Hồ Thọ' };
const CTX = { ip: '203.0.113.9', userAgent: 'jest' };

async function rejects(promise: Promise<unknown>, status: number, code?: string) {
  const error = await promise.then(() => null, (e: { getStatus?: () => number; getResponse?: () => unknown }) => e);
  expect(error).not.toBeNull();
  expect(error?.getStatus?.()).toBe(status);
  if (code) expect((error?.getResponse?.() as { code?: string })?.code).toBe(code);
}

interface Session { id: string; account_id: string; user_agent: string; revoked: boolean }

/** DB tenant giả: trả lời đúng những câu SQL cầu nối dùng (khớp theo đoạn chữ). */
function tenantDb(state: { accounts: Record<string, { display_name: string; status: string; identity_id: string | null }>; sessions: Session[]; invitations: Record<string, { kind: string }>; direct: string | null; updates: string[] }) {
  let seq = 0;
  return {
    query: jest.fn(async (sql: string, params: unknown[] = []) => {
      const p = params as string[];
      if (sql.includes('FROM connect_schema.customer_accounts WHERE id = $1 AND identity_id = $2')) {
        const a = state.accounts[p[0]];
        return { rows: a && a.identity_id === p[1] ? [{ status: a.status }] : [] };
      }
      if (sql.includes('SELECT display_name, status, identity_id, created_by_user_id FROM connect_schema.customer_accounts')) return { rows: state.accounts[p[0]] ? [state.accounts[p[0]]] : [] };
      if (sql.includes('SELECT id FROM connect_schema.customer_sessions WHERE account_id = $1 AND user_agent = $2') || sql.includes('SELECT id FROM connect_schema.customer_sessions WHERE account_id = $1 AND user_agent = $2 AND identity_session_id IS NULL AND revoked_at IS NULL')) {
        return { rows: state.sessions.filter((s) => s.account_id === p[0] && s.user_agent === p[1] && !s.revoked).map((s) => ({ id: s.id })) };
      }
      if (sql.includes('information_schema.columns')) return { rows: [{ ready: true }] };
      if (sql.includes('INSERT INTO connect_schema.customer_sessions')) {
        const id = `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`;
        state.sessions.push({ id, account_id: p[0], user_agent: p[3], revoked: false });
        state.updates.push(`session:${sql.includes(', source') ? p[9] : 'no-source'}`);
        return { rows: [{ id }] };
      }
      if (sql.includes('UPDATE connect_schema.customer_sessions SET revoked_at')) {
        for (const s of state.sessions) if (s.id === p[0]) s.revoked = true;
        return { rows: [] };
      }
      if (sql.includes('FROM connect_schema.customer_invitations WHERE code_hash = $1')) return { rows: state.invitations[p[0]] ? [{ id: 'inv', ...state.invitations[p[0]] }] : [] };
      if (sql.includes("FROM connect_schema.conversations WHERE kind = 'direct'")) return { rows: state.direct ? [{ id: state.direct, assigned_user_id: null }] : [] };
      if (sql.includes("SET verification = 'verified'")) {
        state.updates.push(`verified:${p[0]}`);
        return { rows: [] };
      }
      if (sql.includes('count(*)::int AS n')) return { rows: [{ n: 3 }] };
      return { rows: [] };
    }),
  };
}

function setup(overrides: { link?: boolean; members?: Array<{ tenant: typeof B; account: string }>; accountStatus?: string; featureA?: boolean; featureOff?: string[]; ready?: boolean } = {}) {
  const state = {
    accounts: {
      [ACCOUNT_B]: { display_name: 'Hồ Thọ', status: overrides.accountStatus ?? 'active', identity_id: IDENTITY },
      [ACCOUNT_C]: { display_name: 'Hồ Thọ', status: 'active', identity_id: IDENTITY },
    } as Record<string, { display_name: string; status: string; identity_id: string | null }>,
    sessions: [] as Session[],
    invitations: {} as Record<string, { kind: string }>,
    direct: DIRECT as string | null,
    updates: [] as string[],
  };
  const db = tenantDb(state);
  let linked = overrides.link ?? true;
  const members = overrides.members ?? [{ tenant: B, account: ACCOUNT_B }];
  const links = {
    isReady: jest.fn(async () => overrides.ready ?? true),
    activeByUser: jest.fn(async (tenantId: string, userId: string) => (linked && tenantId === A.id && userId === STAFF.userId ? { id: 'l1', identity_id: IDENTITY, tenant_id: A.id, user_id: STAFF.userId, created_at: new Date() } : null)),
    ensure: jest.fn(async () => {
      const created = !linked;
      linked = true;
      return { link: { id: 'l1', identity_id: IDENTITY, tenant_id: A.id, user_id: STAFF.userId, created_at: new Date() }, created };
    }),
    revoke: jest.fn(async () => {
      const was = linked;
      linked = false;
      return was ? IDENTITY : null;
    }),
  };
  const platform = {
    membership: jest.fn(async (identityId: string, tenantId: string) => {
      const m = members.find((x) => x.tenant.id === tenantId);
      return identityId === IDENTITY && m ? { customer_account_id: m.account } : null;
    }),
    memberships: jest.fn(async () => [{ tenant_id: A.id, slug: A.slug, name: A.name, customer_account_id: 'ffffffff-ffff-4fff-8fff-ffffffffffff' }, ...members.map((m) => ({ tenant_id: m.tenant.id, slug: m.tenant.slug, name: m.tenant.name, customer_account_id: m.account }))]),
    audit: jest.fn(async () => undefined),
    accessLog: { record: jest.fn(async () => undefined) },
  };
  const otp = {
    tenantOrThrow: jest.fn(async (code: unknown) => {
      const tenant = [A, B, C].find((t) => t.slug === code);
      if (!tenant || overrides.featureOff?.includes(tenant.slug)) throw new NotFoundException('Không tìm thấy doanh nghiệp.');
      return tenant;
    }),
    throttle: jest.fn(async () => undefined),
    hashIp: (ip: string) => sha256(ip),
  };
  const auth = {
    assertFeatureOn: jest.fn(async (tenantId: string) => {
      if (overrides.featureOff?.includes([A, B, C].find((t) => t.id === tenantId)?.slug ?? '')) throw new NotFoundException();
    }),
    portal: jest.fn(async () => ({ tenantCode: B.slug, tenantName: B.name, invitation: { kind: 'tenant', label: 'Link', inviterName: 'Lan', requireApproval: false } })),
  };
  const accounts = {
    joinCompany: jest.fn(async () => ({ accountId: ACCOUNT_B, joinedConversationId: DIRECT as string | null, created: true })),
    limitShortCode: jest.fn(async () => undefined),
    resolveInviteCode: jest.fn(async () => ({ tenantCode: B.slug, kind: 'tenant', path: '/cty-b/moi/ABC-7K2Q' })),
  };
  const accountStore = { byId: jest.fn(async () => ({ id: IDENTITY, status: 'active', phone_e164: null, display_name: 'Hồ Thọ' })) };
  const customers = { list: jest.fn(async (p: CustomerPrincipal) => ({ items: [{ id: `conv-${p.tenantId}`, lastMessageAt: '2026-12-29T01:00:00.000Z', createdAt: '2026-12-29T00:00:00.000Z', unreadCount: 2, muted: false }], unreadTotal: 2 })) };
  const access = {
    authorizedPrincipal: jest.fn(async (request: Request) => {
      if (request.headers.authorization !== 'Bearer ok') throw new UnauthorizedException();
      return { kind: 'tenant-user', tenantId: A.id, tenantSlug: A.slug, userId: STAFF.userId, displayName: 'Hồ Thọ', sessionId: 's', membershipId: 'm', email: 'tho@a.vn', roles: [], permissions: [] };
    }),
    requireCsrf: jest.fn(),
  };
  const staffLimits = { assertFeature: jest.fn(async () => { if (overrides.featureA === false) throw new Error('off'); }), assertWithin: jest.fn() };
  const databases = { pool: jest.fn(async () => db), transaction: jest.fn(async (_tenantId: string, work: (client: typeof db) => Promise<unknown>) => work(db)) };
  const bridge = new ConnectPartnerBridge(access as never, staffLimits, links as never, platform as never, auth as never, accounts as never, accountStore as never, databases as never, otp as never, customers as never);
  return { bridge, state, links, platform, otp, auth, accounts, customers, access, db };
}

describe('ConnectPartnerBridge: nhân viên ERP làm khách của doanh nghiệp khác', () => {
  it('staff(): đòi JWT nhân viên; công ty mình tắt Khách hàng → 403; DB nền tảng chưa có 0043 → 503', async () => {
    const ok = setup();
    await expect(ok.bridge.staff({ headers: { authorization: 'Bearer ok' } } as Request)).resolves.toEqual(STAFF);
    await rejects(ok.bridge.staff({ headers: { authorization: 'Bearer cx1.x' } } as Request), 401);
    await rejects(setup({ featureA: false }).bridge.staff({ headers: { authorization: 'Bearer ok' } } as Request), 403);
    await rejects(setup({ ready: false }).bridge.staff({ headers: { authorization: 'Bearer ok' } } as Request), 503, CONNECT_PARTNER_ERRORS.notReady);
  });

  it('principalFor(): dựng principal của B với phiên khách THẬT (nguồn erp), lần sau dùng lại đúng phiên đó', async () => {
    const { bridge, state, platform } = setup();
    const first = await bridge.principalFor(STAFF, 'cty-b', CTX);
    expect(first).toMatchObject({ kind: 'customer', tenantId: B.id, accountId: ACCOUNT_B, displayName: 'Hồ Thọ' });
    expect(state.sessions).toHaveLength(1);
    expect(state.updates).toContain('session:erp');
    expect(platform.accessLog.record).toHaveBeenCalledWith(expect.objectContaining({ scope: 'company', event: 'login', tenantId: B.id, accountId: ACCOUNT_B, reason: 'erp' }));
    const again = await bridge.principalFor(STAFF, 'cty-b', CTX);
    expect(again.sessionId).toBe(first.sessionId);
    expect(state.sessions).toHaveLength(1);
    // B thu hồi phiên (vd. đăng xuất thiết bị): lần sau tạo phiên mới, không dùng lại phiên đã thu hồi.
    state.sessions[0].revoked = true;
    expect((await bridge.principalFor(STAFF, 'cty-b', CTX)).sessionId).not.toBe(first.sessionId);
  });

  it('principalFor(): công ty của chính mình, doanh nghiệp chưa liên kết, không liên kết, tắt Connect, vùng Cá nhân → 404', async () => {
    await rejects(setup().bridge.principalFor(STAFF, 'cty-a', CTX), 404);
    await rejects(setup().bridge.principalFor(STAFF, 'cty-c', CTX), 404);
    await rejects(setup({ link: false }).bridge.principalFor(STAFF, 'cty-b', CTX), 404);
    await rejects(setup({ featureOff: ['cty-b'] }).bridge.principalFor(STAFF, 'cty-b', CTX), 404);
    await rejects(setup().bridge.principalFor(STAFF, 'ca-nhan', CTX), 404);
  });

  it('principalFor(): B khoá khách → 403 company_blocked; khách đã rời → 404; tài khoản khách của danh tính khác → 404', async () => {
    await rejects(setup({ accountStatus: 'blocked' }).bridge.principalFor(STAFF, 'cty-b', CTX), 403, CONNECT_ACCOUNT_ERRORS.companyBlocked);
    await rejects(setup({ accountStatus: 'left' }).bridge.principalFor(STAFF, 'cty-b', CTX), 404);
    const other = setup();
    other.state.accounts[ACCOUNT_B] = { display_name: 'Người khác', status: 'active', identity_id: '99999999-9999-4999-8999-999999999999' };
    await rejects(other.bridge.principalFor(STAFF, 'cty-b', CTX), 404);
  });

  it('liên kết bị thu hồi: mọi request sau đó 404 và phiên cầu nối ở B bị thu hồi', async () => {
    const { bridge, state } = setup();
    await bridge.principalFor(STAFF, 'cty-b', CTX);
    expect(await bridge.revokeLink(A.id, STAFF.userId, A.slug)).toBe(1);
    expect(state.sessions.every((s) => s.revoked)).toBe(true);
    await rejects(bridge.principalFor(STAFF, 'cty-b', CTX), 404);
  });

  it('join(): lần đầu tạo liên kết, vào B bằng đúng luồng tài khoản chung với tên ERP, đánh dấu đã xác minh, trả hội thoại mở ngay', async () => {
    const { bridge, state, links, accounts, platform } = setup({ link: false, members: [] });
    state.invitations[sha256('ma-moi-dai-0123456789')] = { kind: 'tenant' };
    const result = await bridge.join(STAFF, { tenantCode: 'cty-b', invitationCode: 'ma-moi-dai-0123456789', via: 'qr' }, CTX);
    expect(result).toEqual({ tenantCode: 'cty-b', tenantName: 'Công ty B', conversationId: DIRECT, directConversationId: DIRECT, pending: false, pendingKind: null, customerId: ACCOUNT_B, created: true });
    expect(links.ensure).toHaveBeenCalledWith(A.id, STAFF.userId, 'Hồ Thọ');
    expect(accounts.joinCompany).toHaveBeenCalledWith(expect.objectContaining({ id: IDENTITY }), B, sha256('ma-moi-dai-0123456789'), 'Hồ Thọ', 'qr', CTX);
    expect(state.updates).toContain(`verified:${ACCOUNT_B}`);
    expect(platform.audit).toHaveBeenCalledWith(IDENTITY, 'identity.erp-link', expect.anything(), expect.anything());
  });

  it('join(): link nhóm cần duyệt → pending group (đã có 1-1); link đồng nghiệp bật duyệt → pending colleague (chưa có hội thoại)', async () => {
    const group = setup({ members: [] });
    group.state.invitations[sha256('ma-nhom-0123456789')] = { kind: 'group' };
    group.accounts.joinCompany.mockResolvedValueOnce({ accountId: ACCOUNT_B, joinedConversationId: null, created: false });
    expect(await group.bridge.join(STAFF, { tenantCode: 'cty-b', invitationCode: 'ma-nhom-0123456789' }, CTX)).toMatchObject({ conversationId: null, directConversationId: DIRECT, pending: true, pendingKind: 'group' });
    const colleague = setup({ members: [] });
    colleague.state.invitations[sha256('ma-dong-nghiep-0123')] = { kind: 'colleague' };
    colleague.state.direct = null;
    colleague.accounts.joinCompany.mockResolvedValueOnce({ accountId: ACCOUNT_B, joinedConversationId: null, created: true });
    expect(await colleague.bridge.join(STAFF, { tenantCode: 'cty-b', invitationCode: 'ma-dong-nghiep-0123' }, CTX)).toMatchObject({ conversationId: null, pending: true, pendingKind: 'colleague' });
  });

  it('join(): lời mời của chính công ty mình → 409 own_company; vùng Cá nhân → 409 personal_invite; lời mời hết hạn và chưa là khách → 404', async () => {
    await rejects(setup().bridge.join(STAFF, { tenantCode: 'cty-a', invitationCode: 'ma-0123456789' }, CTX), 409, CONNECT_PARTNER_ERRORS.ownCompany);
    await rejects(setup().bridge.join(STAFF, { tenantCode: 'ca-nhan', invitationCode: 'ma-0123456789' }, CTX), 409, CONNECT_PARTNER_ERRORS.personalInvite);
    await rejects(setup({ link: false, members: [] }).bridge.join(STAFF, { tenantCode: 'cty-b', invitationCode: 'het-han-0123456789' }, CTX), 404);
    await rejects(setup().bridge.join(STAFF, { tenantCode: 'cty-b', invitationCode: '' }, CTX), 400);
  });

  it('join(): đã là khách mà lời mời hết hạn → mở lại hội thoại 1-1, không gọi luồng vào', async () => {
    const { bridge, accounts } = setup();
    expect(await bridge.join(STAFF, { tenantCode: 'cty-b', invitationCode: 'het-han-0123456789' }, CTX)).toMatchObject({ conversationId: DIRECT, pending: false, created: false });
    expect(accounts.joinCompany).not.toHaveBeenCalled();
  });

  it('join(): chỉ có mã gõ tay → tra doanh nghiệp theo mã; mã của vùng Cá nhân bị từ chối', async () => {
    const { bridge, accounts, state } = setup({ members: [] });
    state.invitations[sha256('ABC-7K2Q')] = { kind: 'tenant' };
    await bridge.join(STAFF, { invitationCode: 'abc7k2q' }, CTX);
    expect(accounts.resolveInviteCode).toHaveBeenCalledWith('abc7k2q', CTX);
    const personal = setup();
    personal.accounts.resolveInviteCode.mockResolvedValueOnce({ tenantCode: 'ca-nhan', kind: 'friend', path: '/ca-nhan/moi/x' });
    await rejects(personal.bridge.join(STAFF, { invitationCode: 'ABC-7K2Q' }, CTX), 409, CONNECT_PARTNER_ERRORS.personalInvite);
  });

  it('tenants()/rooms(): chỉ doanh nghiệp mình là khách đang hoạt động, Connect bật, KHÔNG gồm công ty của chính mình', async () => {
    const { bridge } = setup({ members: [{ tenant: B, account: ACCOUNT_B }, { tenant: C, account: ACCOUNT_C }], featureOff: ['cty-c'] });
    expect(await bridge.tenants(STAFF)).toEqual([{ tenantCode: 'cty-b', tenantName: 'Công ty B', logoUrl: null, unread: 3, customerId: ACCOUNT_B }]);
    expect(await bridge.rooms(A.id, STAFF.userId)).toEqual([{ tenantId: B.id, tenantCode: 'cty-b', customerId: ACCOUNT_B }]);
    expect(await setup({ link: false }).bridge.rooms(A.id, STAFF.userId)).toEqual([]);
    expect(await setup({ featureA: false }).bridge.rooms(A.id, STAFF.userId)).toEqual([]);
  });

  it('conversations(): gộp hội thoại phía khách của mọi doanh nghiệp, gắn mã doanh nghiệp và mã khách của mình', async () => {
    const { bridge, customers } = setup({ members: [{ tenant: B, account: ACCOUNT_B }, { tenant: C, account: ACCOUNT_C }] });
    const result = await bridge.conversations(STAFF, CTX);
    expect(result.items.map((c) => [c.tenantCode, c.customerId])).toEqual(expect.arrayContaining([['cty-b', ACCOUNT_B], ['cty-c', ACCOUNT_C]]));
    expect(result.unreadTotal).toBe(4);
    expect(customers.list).toHaveBeenCalledWith(expect.objectContaining({ tenantId: B.id, accountId: ACCOUNT_B }));
    expect(customers.list).not.toHaveBeenCalledWith(expect.objectContaining({ tenantId: A.id }));
  });

  it('preview(): tên doanh nghiệp và lời mời, đã là khách chưa', async () => {
    expect(await setup().bridge.preview(STAFF, 'cty-b', 'ma-0123456789', CTX)).toEqual({ tenantCode: 'cty-b', tenantName: 'Công ty B', invitation: { kind: 'tenant', label: 'Link', inviterName: 'Lan', requireApproval: false }, member: true, displayName: 'Hồ Thọ' });
    await rejects(setup().bridge.preview(STAFF, 'cty-a', 'ma-0123456789', CTX), 409, CONNECT_PARTNER_ERRORS.ownCompany);
  });
});
