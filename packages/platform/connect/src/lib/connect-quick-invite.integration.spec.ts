import { ADMIN_URL, buildHarness, CTX, type Harness, type TestTenant } from '../test-support/connect-harness.js';
import type { IssuedSession } from './connect-auth.service.js';
import type { CustomerPrincipal } from './connect-deps.js';
import { customerViewer } from './connect-customer.service.js';
import { sha256 } from './connect-store.js';
import { NoopFileScanner } from './connect-files.js';
import { ConnectStaffService, type StaffPrincipal, type StaffZaloPort } from './connect-staff.service.js';

const integration = ADMIN_URL ? describe : describe.skip;

async function rejects(promise: Promise<unknown>, status: number, message?: RegExp) {
  const error = await promise.then(() => null, (e: { getStatus?: () => number; message?: string }) => e);
  expect(error).not.toBeNull();
  expect(error?.getStatus?.()).toBe(status);
  if (message) expect(error?.message).toMatch(message);
}

/**
 * "Mời khách nhanh" ở khung chat (nhân viên chỉ cần quyền `connect.invite.manage`): SĐT → khách "chờ tham gia" do người mời phụ trách → khách mở link / xác minh số
 * → vào ĐÚNG hội thoại đó → hiện trong danh sách chat của người mời. Phạm vi của người chỉ có quyền mời: chỉ khách của mình.
 */
integration('ERP Connect: mời khách nhanh từ khung chat (PostgreSQL tạm)', () => {
  let h: Harness;
  let ipSeq = 0;
  let phoneSeq = 0;
  const freshIp = () => `198.51.103.${(++ipSeq % 250) + 1}`;
  const freshPhone = () => `09${String(30000000 + ++phoneSeq).padStart(8, '0')}`;
  const resetRates = () => (h.rates as unknown as { entries: Map<string, unknown> }).entries.clear();

  beforeAll(async () => {
    h = await buildHarness();
  }, 180_000);
  afterAll(async () => h?.close(), 60_000);
  beforeEach(async () => {
    h.fake.sent.length = 0;
    for (const t of [h.tenants.a, h.tenants.b]) h.limits.features.set(`${t.id}:feature.connect`, true);
    await h.platformPool.query(`UPDATE connect_platform_schema.otp_settings SET per_phone_hour = 50, per_ip_hour = 500, otp_resend_seconds = 10, guest_start_per_ip_hour = 1000`);
    resetRates();
    for (const t of [h.tenants.a, h.tenants.b]) await t.pool.query('DELETE FROM integration_schema.outbox_events');
  });

  const A = () => h.tenants.a;
  /** Vai trò "Nhân viên" của công ty thật: CHỈ có quyền mời khách (không có connect.inbox.view). */
  const inviter = (label: string) => A().newStaff(label, [], ['connect.invite.manage']);
  const codeOf = (path: string | null) => (path ?? '').split('/').pop() as string;
  const outbox = async (tenant: TestTenant, type: string) =>
    (await tenant.pool.query<{ payload: { payload: Record<string, unknown> } }>(`SELECT payload FROM integration_schema.outbox_events WHERE event_type = $1 ORDER BY occurred_at, id`, [type])).rows.map((row) => row.payload.payload);
  const listIds = async (p: StaffPrincipal) => (await h.staff.chatList(p)).map((c) => c.id);

  async function guestStart(tenant: TestTenant, code: string, name?: string): Promise<{ issued: IssuedSession; principal: CustomerPrincipal }> {
    const issued = await h.auth.startGuest({ tenantCode: tenant.slug, invitationCode: code, ...(name ? { displayName: name } : {}) }, CTX(freshIp()));
    const claims = h.tokens.verify(issued.accessToken);
    return { issued, principal: { kind: 'customer', tenantId: tenant.id, accountId: claims?.accountId as string, sessionId: claims?.sessionId as string, displayName: issued.response.profile.displayName } };
  }

  it('người chỉ có quyền mời: SĐT → khách do mình phụ trách, link 1 lần; khách mở link, tự nhập tên → hiện ngay trong danh sách chat của người mời, chat được hai chiều', async () => {
    const sale = await inviter('Sale Hoa');
    const caps = await h.staff.capabilities(sale);
    expect(caps).toMatchObject({ canChat: true, canView: false, canInvite: true });
    expect((await h.staff.capabilities(A().staff.nobody)).canChat).toBe(false);

    const phone = freshPhone();
    const res = await h.staff.quickInvite(sale, { phone }, A().slug);
    expect(res.outcome).toBe('created');
    expect(res.zalo).toBe('off');
    expect(res.path).toMatch(new RegExp(`^/${A().slug}/moi/[A-Za-z0-9_-]{20,}$`));
    expect(res.conversation.assignedUserId).toBe(sale.userId);
    // Tên tạm là số điện thoại (dạng dễ đọc) cho tới khi khách tự nhập tên.
    expect(res.conversation.title).toBe(`${phone.slice(0, 4)} ${phone.slice(4, 7)} ${phone.slice(7)}`);
    expect(res.conversation.customer?.pending).toBe(true);
    expect(await listIds(sale)).toContain(res.conversationId);

    // Trang mời: không điền sẵn tên (khách tự nhập), có tên người mời.
    const portal = await h.auth.portal(A().slug, codeOf(res.path));
    expect(portal.invitation).toMatchObject({ inviteeName: null, inviterName: 'Sale Hoa', prepared: true });

    const { principal, issued } = await guestStart(A(), codeOf(res.path), 'Chị Mai');
    expect(issued.response.profile.displayName).toBe('Chị Mai');
    expect(issued.response.joinedConversationId).toBe(res.conversationId);
    const registered = await outbox(A(), 'connect.customer.registered');
    expect(registered).toHaveLength(1);
    expect(registered[0]).toMatchObject({ conversationId: res.conversationId, assigneeUserId: sale.userId, displayName: 'Chị Mai', recipientPermissions: [] });

    const item = (await h.staff.chatList(sale)).find((c) => c.id === res.conversationId);
    expect(item?.title).toBe('Chị Mai');
    expect(item?.customer?.pending).toBe(false);

    // Khách nhắn → người mời thấy chưa đọc; người mời trả lời qua lõi chat (chatFor không cần connect.inbox.view).
    await h.customers.chat.send(A().id, customerViewer(principal), res.conversationId, { body: 'Chào em' });
    expect((await h.staff.chatList(sale)).find((c) => c.id === res.conversationId)?.unreadCount).toBe(1);
    const { tenantId, viewer, chat } = await h.staff.chatFor(sale);
    await chat.send(tenantId, viewer, res.conversationId, { body: 'Dạ em chào chị' });
    const page = await chat.page(tenantId, viewer, res.conversationId, {});
    expect(page.messages.map((m) => m.body)).toEqual(['Chào em', 'Dạ em chào chị']);
    // Link cá nhân mở được trên nhiều thiết bị cùng lúc (điện thoại + web): máy thứ hai vào ĐÚNG tài khoản và hội thoại đó, không tạo khách mới.
    const second = await guestStart(A(), codeOf(res.path), 'Tên khác');
    expect(second.principal.accountId).toBe(principal.accountId);
    expect((await h.customers.list(second.principal)).items.map((c) => c.id)).toContain(res.conversationId);
  });

  it('phạm vi người chỉ có quyền mời: chỉ khách của mình (không thấy khách "Toàn công ty" của người khác, không thấy Chờ nhận); người không có quyền nào bị chặn', async () => {
    const mine = await inviter('Sale Mình');
    const other = await A().newStaff('Sale Khác', [], ['connect.inbox.view', 'connect.invite.manage']);
    const theirs = await h.staff.quickInvite(other, { phone: freshPhone(), displayName: 'Khách của người khác' }, A().slug);
    await A().pool.query(`UPDATE connect_schema.customer_accounts SET share_level = 'company' WHERE id = $1`, [theirs.conversation.customer?.id]);
    // Người dùng Khách hàng đầy đủ thấy khách "Toàn công ty"; người chỉ có quyền mời thì không.
    const fullUser = await A().newStaff('Dùng đủ', [], ['connect.inbox.view']);
    expect((await h.staff.conversations(fullUser, {})).map((c) => c.id)).toContain(theirs.conversationId);
    expect((await h.staff.conversations(mine, {})).map((c) => c.id)).not.toContain(theirs.conversationId);
    await rejects(h.staff.conversation(mine, theirs.conversationId), 404);
    const { tenantId, viewer, chat } = await h.staff.chatFor(mine);
    await rejects(chat.page(tenantId, viewer, theirs.conversationId, {}), 404);
    expect(await listIds(mine)).not.toContain(theirs.conversationId);
    // Chờ nhận (QR công ty) không hiện với người chỉ có quyền mời.
    const boss = await A().newStaff('Quản trị', [], ['tenant.manage']);
    const company = await h.staff.companyLink(boss, A().slug);
    const walkIn = await guestStart(A(), codeOf(company.path), 'Khách vãng lai');
    const waitingId = (await h.customers.list(walkIn.principal)).items[0].id;
    expect((await h.staff.conversations(mine, { tab: 'waiting' })).map((c) => c.id)).not.toContain(waitingId);
    // Không quyền nào: không mời, không xem.
    await rejects(h.staff.quickInvite(A().staff.nobody, { phone: freshPhone() }, A().slug), 403);
    await rejects(h.staff.chatList(A().staff.nobody), 403);
    // Tính năng tắt cho công ty: bị chặn dù có quyền.
    h.limits.features.set(`${A().id}:feature.connect`, false);
    await rejects(h.staff.chatList(mine), 403);
    h.limits.features.set(`${A().id}:feature.connect`, true);
  });

  it('danh sách chat (luật 20/12): khách mình phụ trách hoặc được chia sẻ quyền; khách "Toàn công ty" không vào; thu hồi / chuyển phụ trách thì thôi hiện', async () => {
    const owner = await A().newStaff('Sale Chủ', [], ['connect.inbox.view', 'connect.invite.manage']);
    const helper = await inviter('Sale Được Chia Sẻ');
    const res = await h.staff.quickInvite(owner, { phone: freshPhone(), displayName: 'Chị Hạnh' }, A().slug);
    const customerId = res.conversation.customer?.id as string;
    expect(await listIds(owner)).toContain(res.conversationId);
    expect(await listIds(helper)).not.toContain(res.conversationId);

    // Mức "Toàn công ty" chỉ cho thấy ở màn Khách hàng (người đủ quyền), không đưa vào danh sách chat của ai.
    await A().pool.query(`UPDATE connect_schema.customer_accounts SET share_level = 'company' WHERE id = $1`, [customerId]);
    const fullUser = await A().newStaff('Dùng đủ 2', [], ['connect.inbox.view']);
    expect((await h.staff.conversations(fullUser, {})).map((c) => c.id)).toContain(res.conversationId);
    expect(await listIds(fullUser)).not.toContain(res.conversationId);

    // Được chia sẻ đích danh → hiện trong danh sách chat, mở và nhắn được.
    await h.staff.shareCustomer(owner, customerId, { userIds: [helper.userId] });
    expect(await listIds(helper)).toContain(res.conversationId);
    const { tenantId, viewer, chat } = await h.staff.chatFor(helper);
    await chat.send(tenantId, viewer, res.conversationId, { body: 'Em hỗ trợ chị ạ' });
    // Thu hồi → thôi hiện.
    const share = (await h.staff.shares(owner, customerId)).find((x) => x.granteeId === helper.userId);
    await A().pool.query(`UPDATE connect_schema.customer_shares SET revoked_at = now() WHERE id = $1`, [share?.id]);
    expect(await listIds(helper)).not.toContain(res.conversationId);

    // Chuyển phụ trách sang người khác → người cũ thôi thấy (trừ khi là thành viên hội thoại).
    await A().pool.query(`UPDATE connect_schema.conversations SET assigned_user_id = $1 WHERE id = $2`, [fullUser.userId, res.conversationId]);
    await A().pool.query(`UPDATE connect_schema.participants SET left_at = now() WHERE conversation_id = $1 AND participant_type = 'staff' AND participant_id = $2`, [res.conversationId, owner.userId]);
    expect(await listIds(owner)).not.toContain(res.conversationId);
    expect(await listIds(fullUser)).toContain(res.conversationId);
  });

  it('SĐT đã có: chưa vào → cấp link mới (link cũ hết hiệu lực); đã vào → link vào lại (dùng 1 lần) + mở trò chuyện; của người khác → 409; chưa ai phụ trách → người mời nhận', async () => {
    const sale = await inviter('Sale Lặp');
    const phone = freshPhone();
    const first = await h.staff.quickInvite(sale, { phone, displayName: 'Anh Tuấn' }, A().slug);
    const again = await h.staff.quickInvite(sale, { phone: `+84${phone.slice(1)}` }, A().slug);
    expect(again.outcome).toBe('relinked');
    expect(again.conversationId).toBe(first.conversationId);
    expect(again.path).not.toBe(first.path);
    await rejects(guestStart(A(), codeOf(first.path)), 404);
    // Lời mời có tên: trang mời điền sẵn tên, link mới giữ tên.
    expect((await h.auth.portal(A().slug, codeOf(again.path))).invitation).toMatchObject({ inviteeName: 'Anh Tuấn', prepared: true });
    await guestStart(A(), codeOf(again.path));
    const joined = await h.staff.quickInvite(sale, { phone }, A().slug);
    expect(joined).toMatchObject({ outcome: 'reentry', zalo: 'off', conversationId: first.conversationId });
    expect(joined.path).toMatch(new RegExp(`^/${A().slug}/moi/[A-Za-z0-9_-]{20,}$`));
    expect(await listIds(sale)).toContain(first.conversationId);

    await rejects(h.staff.quickInvite(await inviter('Sale Khác'), { phone }, A().slug), 409, /đồng nghiệp khác phụ trách/);

    // Khách vào bằng QR công ty rồi để lại số (chưa ai phụ trách): người có Hộp thư chung mời lại số đó thì thành người phụ trách.
    const boss = await A().newStaff('Quản trị', [], ['tenant.manage']);
    const company = await h.staff.companyLink(boss, A().slug);
    const walkIn = await guestStart(A(), codeOf(company.path), 'Khách QR');
    const walkPhone = freshPhone();
    await A().pool.query(`INSERT INTO connect_schema.customer_identities (account_id, tenant_id, provider, subject) VALUES ($1, $2, 'phone', $3)`, [walkIn.principal.accountId, A().id, `+84${walkPhone.slice(1)}`]);
    const desk = await A().newStaff('Trực', [], ['connect.inbox.view', 'connect.inbox.shared', 'connect.invite.manage']);
    const taken = await h.staff.quickInvite(desk, { phone: walkPhone }, A().slug);
    expect(taken.outcome).toBe('reentry');
    expect(taken.conversation.assignedUserId).toBe(desk.userId);
    expect(await listIds(desk)).toContain(taken.conversationId);
  });

  it('cấp lại link vào: khách đã vào mất phiên/đổi máy → link 1 lần vào lại ĐÚNG tài khoản và hội thoại cũ, không tạo trùng; link mới thay link cũ; ngoài phạm vi 404; bị chặn 409', async () => {
    const sale = await inviter('Sale Vào Lại');
    const phone = freshPhone();
    const res = await h.staff.quickInvite(sale, { phone, displayName: 'Chú Bảy' }, A().slug);
    const first = await guestStart(A(), codeOf(res.path));
    const accountId = first.principal.accountId;
    // Máy khác mở lại link cũ: vào được đúng tài khoản (link cá nhân không còn gắn một thiết bị).
    expect((await guestStart(A(), codeOf(res.path))).principal.accountId).toBe(accountId);

    const old = await h.staff.reentryLink(sale, accountId, A().slug);
    expect(old).toMatchObject({ zalo: 'off', path: expect.stringMatching(new RegExp(`^/${A().slug}/moi/[A-Za-z0-9_-]{20,}$`)) });
    expect(Date.parse(old.expiresAt) - Date.now()).toBeGreaterThan(6.9 * 86_400_000);
    // Cấp link mới: link trước chưa dùng hết hiệu lực.
    const link = await h.staff.reentryLink(sale, accountId, A().slug);
    await rejects(guestStart(A(), codeOf(old.path)), 404);
    const back = await guestStart(A(), codeOf(link.path));
    expect(back.principal.accountId).toBe(accountId);
    expect(back.issued.response.joinedConversationId).toBe(res.conversationId);
    expect(back.issued.response.profile.displayName).toBe('Chú Bảy');
    // Dùng một lần.
    await rejects(guestStart(A(), codeOf(link.path)), 404);
    const accounts = await A().pool.query(`SELECT count(*)::int AS n FROM connect_schema.customer_accounts a JOIN connect_schema.customer_identities i ON i.account_id = a.id WHERE i.subject = $1`, [`+84${phone.slice(1)}`]);
    expect(accounts.rows[0].n).toBe(1);
    // Ba phiên (máy đầu, máy thứ hai mở link cũ, máy vào bằng link vào lại) cùng tài khoản; nhật ký ghi cả việc cấp link và việc vào lại.
    expect((await A().pool.query(`SELECT count(*)::int AS n FROM connect_schema.customer_sessions WHERE account_id = $1 AND revoked_at IS NULL`, [accountId])).rows[0].n).toBe(3);
    const audit = (await A().pool.query<{ action: string }>(`SELECT action FROM connect_schema.audit_logs WHERE target_id::text = $1`, [accountId])).rows.map((r) => r.action);
    expect(audit).toEqual(expect.arrayContaining(['customer.reentry-link', 'customer.reentry']));
    // Hết hạn: không vào được.
    const expired = await h.staff.reentryLink(sale, accountId, A().slug);
    await A().pool.query(`UPDATE connect_schema.customer_invitations SET expires_at = now() - interval '1 minute' WHERE code_hash = $1`, [sha256(codeOf(expired.path))]);
    await rejects(guestStart(A(), codeOf(expired.path)), 404);

    // Khách đã xác minh số cũng vào lại được đúng tài khoản (link gắn tài khoản thường thì không).
    const vPhone = freshPhone();
    const invited = await h.staff.quickInvite(sale, { phone: vPhone }, A().slug);
    const ctx = CTX(freshIp());
    resetRates();
    const requested = await h.otp.request({ tenantCode: A().slug, phone: vPhone, invitationCode: codeOf(invited.path) }, ctx);
    const verified = (await h.auth.verify({ requestId: requested.requestId, code: h.fake.last()?.code ?? '', displayName: 'Chị Xác Minh' }, ctx)).tenantSession as IssuedSession;
    const vAccount = verified.response.profile.id;
    const vLink = await h.staff.quickInvite(sale, { phone: vPhone }, A().slug);
    expect(vLink.outcome).toBe('reentry');
    const app = await h.auth.startGuest({ tenantCode: A().slug, invitationCode: codeOf(vLink.path), platform: 'android' }, CTX(freshIp()));
    expect(app.response.profile).toMatchObject({ id: vAccount, verification: 'verified' });

    // Ngoài phạm vi: không thấy khách → 404; khách bị chặn → 409.
    await rejects(h.staff.reentryLink(await inviter('Sale Ngoài'), accountId, A().slug), 404);
    const boss = await A().newStaff('Quản trị Chặn', [], ['tenant.manage']);
    await h.staff.setCustomerStatus(boss, accountId, 'blocked', 'Vi phạm quy định');
    await rejects(h.staff.reentryLink(sale, accountId, A().slug), 409);
  });

  it('kiểm tra đầu vào: cần SĐT hoặc tên, SĐT sai bị từ chối; chỉ tên vẫn mời được (không có Zalo)', async () => {
    const sale = await inviter('Sale Nhập');
    await rejects(h.staff.quickInvite(sale, {}, A().slug), 400, /số điện thoại hoặc tên/);
    await rejects(h.staff.quickInvite(sale, { phone: '12345' }, A().slug), 400, /không hợp lệ/);
    const byName = await h.staff.quickInvite(sale, { displayName: 'Cô Lan' }, A().slug);
    expect(byName).toMatchObject({ outcome: 'created', zalo: 'off' });
    expect(byName.conversation.title).toBe('Cô Lan');
  });

  it('Zalo OA đã cấu hình mẫu lời mời: TỰ GỬI lời mời tới SĐT (cùng giao diện); Zalo lỗi vẫn trả link', async () => {
    const sent: Array<{ phoneE164: string; name: string; link: string }> = [];
    let fail = false;
    const zalo: StaffZaloPort = {
      noticeReady: async () => true,
      sendInvite: async (input) => {
        if (fail) throw new Error('zalo down');
        sent.push(input);
        return { messageId: 'z1' };
      },
    };
    const staff = new ConnectStaffService(h.databases, h.limits, h.chat, h.storage, new NoopFileScanner(), 'https://connect.svndts.com', zalo);
    const sale = await inviter('Sale Zalo');
    const phone = freshPhone();
    const res = await staff.quickInvite(sale, { phone }, A().slug);
    expect(res.zalo).toBe('sent');
    expect(sent).toEqual([{ phoneE164: `+84${phone.slice(1)}`, name: 'anh/chị', link: `https://connect.svndts.com${res.path}`, trackingId: expect.any(String) }]);
    fail = true;
    const broken = await staff.quickInvite(sale, { phone: freshPhone(), displayName: 'Bác Hai' }, A().slug);
    expect(broken.zalo).toBe('failed');
    expect(broken.path).toBeTruthy();
  });

  it('khách xác minh SĐT qua OTP bằng link mời: nhận LẠI đúng tài khoản nhân viên đã tạo (không tạo trùng), vào đúng hội thoại của người mời', async () => {
    const sale = await inviter('Sale OTP');
    const phone = freshPhone();
    const res = await h.staff.quickInvite(sale, { phone }, A().slug);
    const ctx = CTX(freshIp());
    const requested = await h.otp.request({ tenantCode: A().slug, phone, invitationCode: codeOf(res.path) }, ctx);
    const issued = await h.auth.verify({ requestId: requested.requestId, code: h.fake.last()?.code ?? '', displayName: 'Anh Bảo' }, ctx);
    const session = issued.tenantSession as IssuedSession;
    expect(session.response.profile).toMatchObject({ id: res.conversation.customer?.id, verification: 'verified', displayName: 'Anh Bảo' });
    expect(session.response.joinedConversationId).toBe(res.conversationId);
    const accounts = await A().pool.query(`SELECT a.id FROM connect_schema.customer_accounts a JOIN connect_schema.customer_identities i ON i.account_id = a.id WHERE i.subject = $1`, [`+84${phone.slice(1)}`]);
    expect(accounts.rows).toHaveLength(1);
    expect((await outbox(A(), 'connect.customer.registered'))[0]).toMatchObject({ conversationId: res.conversationId, assigneeUserId: sale.userId });
    const item = (await h.staff.chatList(sale)).find((c) => c.id === res.conversationId);
    expect(item?.customer).toMatchObject({ verification: 'verified', pending: false, phoneVerified: true });
  });

  it('khách đã vào (vãng lai) KHÔNG bị nhận bằng OTP từ link khác dù trùng số: người xác minh được tài khoản mới, lịch sử của khách cũ không lộ', async () => {
    const sale = await inviter('Sale Chặn');
    const phone = freshPhone();
    const res = await h.staff.quickInvite(sale, { phone, displayName: 'Khách thật' }, A().slug);
    const real = await guestStart(A(), codeOf(res.path));
    await h.customers.chat.send(A().id, customerViewer(real.principal), res.conversationId, { body: 'bí mật của khách thật' });
    const boss = await A().newStaff('Quản trị', [], ['tenant.manage']);
    const company = await h.staff.companyLink(boss, A().slug);
    const ctx = CTX(freshIp());
    resetRates();
    const requested = await h.otp.request({ tenantCode: A().slug, phone, invitationCode: codeOf(company.path) }, ctx);
    const issued = await h.auth.verify({ requestId: requested.requestId, code: h.fake.last()?.code ?? '', displayName: 'Người khác' }, ctx);
    const session = issued.tenantSession as IssuedSession;
    expect(session.response.profile.id).not.toBe(real.principal.accountId);
    expect(session.response.joinedConversationId).not.toBe(res.conversationId);
  });
});
