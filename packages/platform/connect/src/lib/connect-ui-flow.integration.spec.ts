import { ADMIN_URL, buildHarness, CTX, type Harness, type TestTenant } from '../test-support/connect-harness.js';
import type { CustomerPrincipal } from './connect-deps.js';
import { customerViewer } from './connect-customer.service.js';
import type { StaffPrincipal } from './connect-staff.service.js';

const integration = ADMIN_URL ? describe : describe.skip;

async function rejects(promise: Promise<unknown>, status: number) {
  const error = await promise.then(() => null, (e: { getStatus?: () => number }) => e);
  expect(error).not.toBeNull();
  expect(error?.getStatus?.()).toBe(status);
}

/**
 * Luồng của màn "Khách hàng" làm lại (docs/svn-connect.md mục 4.3.13): tab Của tôi / Chờ nhận / Tất cả / Đã xong, nút Nhận / Xong, QR công ty cố định,
 * tin chào tự động, tên người mời ở trang mời, ảnh nhân viên cho khách.
 */
integration('ERP Connect: luồng màn Khách hàng làm lại (PostgreSQL tạm)', () => {
  let h: Harness;
  let ipSeq = 0;
  const freshIp = () => `198.51.102.${(++ipSeq % 250) + 1}`;

  beforeAll(async () => {
    h = await buildHarness();
  }, 180_000);
  afterAll(async () => h?.close(), 60_000);
  beforeEach(async () => {
    for (const t of [h.tenants.a, h.tenants.b]) h.limits.features.set(`${t.id}:feature.connect`, true);
    await h.platformPool.query(`UPDATE connect_platform_schema.otp_settings SET guest_start_per_ip_hour = 1000`);
    (h.rates as unknown as { entries: Map<string, unknown> }).entries.clear();
    await h.tenants.a.pool.query(`UPDATE connect_schema.settings SET welcome_enabled = false, welcome_message = ''`);
  });

  const A = () => h.tenants.a;
  const admin = () => A().newStaff('Quản trị', [], ['tenant.manage']);
  const sales = (label: string) => A().newStaff(label, [], ['connect.inbox.view', 'connect.invite.manage']);
  const ids = async (p: StaffPrincipal, tab: string) => (await h.staff.conversations(p, { tab })).map((c) => c.id);

  async function enter(tenant: TestTenant, code: string, name?: string) {
    const issued = await h.auth.startGuest({ tenantCode: tenant.slug, invitationCode: code, ...(name ? { displayName: name } : {}) }, CTX(freshIp()));
    const claims = h.tokens.verify(issued.accessToken);
    const principal: CustomerPrincipal = { kind: 'customer', tenantId: tenant.id, accountId: claims?.accountId as string, sessionId: claims?.sessionId as string, displayName: name ?? 'Khách' };
    return { issued, principal };
  }
  const codeOf = (path: string) => path.split('/').pop() as string;

  it('QR công ty cố định: luôn cùng một link; người mời được khách XEM được (cùng link), chỉ quản trị "Đổi mã" (thu hồi QR cũ); không có quyền mời thì 403', async () => {
    const boss = await admin();
    const first = await h.staff.companyLink(boss, A().slug);
    expect(first.path).toMatch(new RegExp(`^/${A().slug}/chung/[A-Za-z0-9_-]{20,}$`));
    expect((await h.staff.companyLink(boss, A().slug)).path).toBe(first.path);
    const seller = await sales('Thường');
    expect((await h.staff.companyLink(seller, A().slug)).path).toBe(first.path);
    await rejects(h.staff.companyLink(seller, A().slug, true), 403);
    await rejects(h.staff.companyLink(await A().newStaff('Chỉ xem hộp thư', [], ['connect.inbox.view']), A().slug), 403);
    const rotated = await h.staff.companyLink(boss, A().slug, true);
    expect(rotated.path).not.toBe(first.path);
    await rejects(enter(A(), codeOf(first.path), 'Khách cũ'), 404);
    const { principal } = await enter(A(), codeOf(rotated.path), 'Khách QR');
    expect((await h.customers.list(principal)).items).toHaveLength(1);
  });

  it('QR công ty: người mời được khách mở lần đầu (công ty chưa có QR) thì tạo luôn; quản trị sau đó thấy đúng link đó, khách vào được', async () => {
    const B = h.tenants.b;
    const seller = await B.newStaff('Bán hàng B', [], ['connect.inbox.view', 'connect.invite.manage']);
    const first = await h.staff.companyLink(seller, B.slug);
    expect(first.path).toMatch(new RegExp(`^/${B.slug}/chung/`));
    expect((await h.staff.companyLink(await B.newStaff('Quản trị B', [], ['tenant.manage']), B.slug)).path).toBe(first.path);
    const { principal } = await enter(B, codeOf(first.path), 'Khách QR B');
    expect((await h.customers.list(principal)).items).toHaveLength(1);
  });

  it('tab Chờ nhận → Nhận → Của tôi → Xong (người phụ trách tự bấm) → khách nhắn lại thì về Đang xử lý; số đếm khớp danh sách', async () => {
    const boss = await admin();
    const link = await h.staff.companyLink(boss, A().slug);
    const { principal } = await enter(A(), codeOf(link.path), 'Khách Chờ Nhận');
    const conv = (await h.customers.list(principal)).items[0];
    const desk = await A().newStaff('Trực hộp thư', [], ['connect.inbox.view', 'connect.inbox.shared']);
    expect(await ids(desk, 'waiting')).toContain(conv.id);
    expect(await ids(desk, 'mine')).not.toContain(conv.id);
    const before = await h.staff.inboxCounts(desk);
    expect(before.waiting).toBe((await ids(desk, 'waiting')).length);
    // Nhận: thành người phụ trách.
    const taken = await h.staff.assign(desk, conv.id, desk.userId);
    expect(taken.assignedUserId).toBe(desk.userId);
    expect(await ids(desk, 'mine')).toContain(conv.id);
    expect(await ids(desk, 'waiting')).not.toContain(conv.id);
    expect((await h.staff.inboxCounts(desk)).waiting).toBe(before.waiting - 1);
    // Xong: người phụ trách bấm được dù không có quyền quản lý hộp thư; người khác thì không.
    await rejects(h.staff.setStatus(await sales('Người khác'), conv.id, 'resolved'), 404);
    const viewAllNoManage = await A().newStaff('Xem hết', [], ['connect.customer.view_all']);
    await rejects(h.staff.setStatus(viewAllNoManage, conv.id, 'resolved'), 403);
    expect((await h.staff.setStatus(desk, conv.id, 'resolved')).status).toBe('resolved');
    expect(await ids(desk, 'done')).toContain(conv.id);
    expect(await ids(desk, 'mine')).not.toContain(conv.id);
    expect((await h.staff.conversations(desk, { status: 'active' })).map((c) => c.id)).not.toContain(conv.id);
    // Khách nhắn lại: tự về Đang xử lý của đúng người phụ trách.
    await h.customers.chat.send(A().id, customerViewer(principal), conv.id, { body: 'em hỏi thêm' });
    expect(await ids(desk, 'mine')).toContain(conv.id);
    expect(await ids(desk, 'done')).not.toContain(conv.id);
  });

  it('tin chào tự động: một lần khi khách vào lần đầu; người gửi là người phụ trách (QR công ty: tên công ty); bỏ qua khi đã có tin viết sẵn', async () => {
    const boss = await admin();
    const saved = await h.staff.updateScopeSettings(boss, { welcomeEnabled: true, welcomeMessage: '  Chào anh chị, em hỗ trợ ngay ạ  ' });
    expect(saved).toMatchObject({ welcomeEnabled: true, welcomeMessage: 'Chào anh chị, em hỗ trợ ngay ạ' });
    expect(await h.staff.scopeSettings(boss)).toMatchObject({ welcomeEnabled: true });
    const owner = await sales('Hồ Thọ');
    const created = await h.staff.createCustomer(owner, { displayName: 'Anh Hùng' }, A().slug);
    const { principal } = await enter(A(), created.code);
    const page = await h.customers.chat.page(A().id, customerViewer(principal), created.conversationId, {});
    const welcome = page.messages.filter((m) => m.body === 'Chào anh chị, em hỗ trợ ngay ạ');
    expect(welcome).toHaveLength(1);
    expect(welcome[0]).toMatchObject({ senderType: 'staff', senderId: owner.userId, senderName: 'Hồ Thọ' });
    // Khách thấy tên nhân viên đang chat (người đã nhắn) trong danh sách người của hội thoại.
    expect(page.people.some((p) => p.id === owner.userId && p.displayName === 'Hồ Thọ')).toBe(true);
    // Mở lại link (thiết bị đó hay máy khác): vào ĐÚNG tài khoản cũ, không chào lần nữa.
    expect((await enter(A(), created.code)).principal.accountId).toBe(principal.accountId);
    expect((await h.customers.chat.page(A().id, customerViewer(principal), created.conversationId, {})).messages.filter((m) => m.body.startsWith('Chào anh chị'))).toHaveLength(1);
    // QR công ty: chưa ai phụ trách, người gửi là tên công ty.
    const link = await h.staff.companyLink(boss, A().slug);
    const walkIn = await enter(A(), codeOf(link.path), 'Khách QR');
    const walkConv = (await h.customers.list(walkIn.principal)).items[0];
    const walkPage = await h.customers.chat.page(A().id, customerViewer(walkIn.principal), walkConv.id, {});
    expect(walkPage.messages.at(-1)).toMatchObject({ senderType: 'staff', senderName: A().name, body: 'Chào anh chị, em hỗ trợ ngay ạ' });
    // Nhân viên đã viết sẵn tin: không chào thêm.
    const prepared = await h.staff.createCustomer(owner, { displayName: 'Chị Lan', firstMessage: 'Em gửi báo giá ạ' }, A().slug);
    const lan = await enter(A(), prepared.code);
    const lanPage = await h.customers.chat.page(A().id, customerViewer(lan.principal), prepared.conversationId, {});
    expect(lanPage.messages.map((m) => m.body)).toEqual(['Em gửi báo giá ạ']);
    // Chỉ quản trị đổi được tin chào.
    await rejects(h.staff.updateScopeSettings(owner, { welcomeEnabled: false }), 403);
  });

  it('trang mời: tên người mời (link cá nhân), không có với QR công ty', async () => {
    const owner = await sales('Nguyễn Mời');
    const created = await h.staff.createCustomer(owner, { displayName: 'Khách Mời' }, A().slug);
    expect((await h.auth.portal(A().slug, created.code)).invitation).toMatchObject({ inviterName: 'Nguyễn Mời', inviteeName: 'Khách Mời', prepared: true });
    const link = await h.staff.companyLink(await admin(), A().slug);
    expect((await h.auth.portal(A().slug, codeOf(link.path))).invitation).toMatchObject({ inviterName: null });
  });

  it('ảnh nhân viên cho khách: chỉ nhân viên đã nhắn trong hội thoại của mình; không có ảnh thì 404', async () => {
    const owner = await sales('Có Ảnh');
    const silent = await sales('Im Lặng');
    const created = await h.staff.createCustomer(owner, { displayName: 'Khách Ảnh', firstMessage: 'Chào anh' }, A().slug);
    const { principal } = await enter(A(), created.code);
    const viewer = customerViewer(principal);
    await rejects(h.chat.staffAvatarUrl(A().id, viewer, created.conversationId, owner.userId), 404);
    await A().pool.query(`INSERT INTO core_schema.user_profiles (user_id, avatar_key, avatar_content_type, avatar_version) VALUES ($1, $2, 'image/png', 3)`, [owner.userId, `tenants/${A().id}/core/avatars/${owner.userId}.png`]);
    await A().pool.query(`INSERT INTO core_schema.user_profiles (user_id, avatar_key, avatar_content_type, avatar_version) VALUES ($1, $2, 'image/png', 1)`, [silent.userId, `tenants/${A().id}/core/avatars/${silent.userId}.png`]);
    const avatar = await h.chat.staffAvatarUrl(A().id, viewer, created.conversationId, owner.userId);
    expect(avatar).toMatchObject({ version: 3 });
    expect(avatar.url).toContain(`/core/avatars/${owner.userId}.png`);
    await rejects(h.chat.staffAvatarUrl(A().id, viewer, created.conversationId, silent.userId), 404);
    // Khách khác (khác hội thoại) không lấy được.
    const other = await enter(A(), (await h.staff.createCustomer(owner, { displayName: 'Khách Khác' }, A().slug)).code);
    await rejects(h.chat.staffAvatarUrl(A().id, customerViewer(other.principal), created.conversationId, owner.userId), 404);
  });
});
