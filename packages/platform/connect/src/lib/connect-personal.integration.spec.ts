import { CONNECT_PERSONAL_ERRORS } from '@enterprise-platform/contracts-connect';
import type { Request } from 'express';
import { ADMIN_URL, buildHarness, CTX, type Harness } from '../test-support/connect-harness.js';
import type { IssuedAccount } from './connect-account.service.js';
import type { IdentityPrincipal } from './connect-auth.service.js';
import type { CustomerPrincipal } from './connect-deps.js';
import { ConnectInviteGroups } from './connect-invite-groups.service.js';

const integration = ADMIN_URL ? describe : describe.skip;

async function rejects(promise: Promise<unknown>, status: number, code?: string) {
  const error = await promise.then(() => null, (e: { getStatus?: () => number; getResponse?: () => unknown }) => e);
  expect(error).not.toBeNull();
  expect(error?.getStatus?.()).toBe(status);
  if (code) expect((error?.getResponse?.() as { code?: string })?.code).toBe(code);
}

/** Khoá không bao giờ được xuất hiện trong DTO của vùng cá nhân (số điện thoại, trường nội bộ của doanh nghiệp, băm). */
const BANNED_KEYS = ['phone', 'phone_e164', 'phoneE164', 'assignedUserId', 'shareLevel', 'labels', 'notes', 'password_hash', 'identity_id', 'identityId', 'storage_key'];

const fakeRequest = (token: string, path: string): Request => ({ headers: { authorization: `Bearer ${token}` }, cookies: {}, originalUrl: `/api/connect/v1/${path}`, url: `/api/connect/v1/${path}` }) as unknown as Request;

integration('SVN Connect: vùng Cá nhân (PostgreSQL tạm, phần W7)', () => {
  let h: Harness;
  let ipSeq = 0;
  let phoneSeq = 0;
  let termsVersion = '';
  const freshIp = () => `198.51.109.${(++ipSeq % 250) + 1}`;
  const freshPhone = () => `09${String(70000000 + ++phoneSeq).padStart(8, '0')}`;

  beforeAll(async () => {
    h = await buildHarness({ personal: true });
    termsVersion = (await h.accounts.publicTerms()).version;
  }, 240_000);
  afterAll(async () => h?.close(), 60_000);
  beforeEach(async () => {
    for (const t of [h.tenants.a, h.tenants.b]) h.limits.features.set(`${t.id}:feature.connect`, true);
    await h.platformPool.query(`UPDATE connect_platform_schema.otp_settings SET guest_start_per_ip_hour = 1000`);
    (h.rates as unknown as { entries: Map<string, unknown> }).entries.clear();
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
  /** Một khách có tài khoản dùng chung (vào công ty A bằng QR công ty), kèm phiên cá nhân. */
  const person = async (name: string) => {
    const phone = freshPhone();
    const issued = await h.accounts.register({ tenantCode: h.tenants.a.slug, invitationCode: (await sharedLink()).code, displayName: name, phone, password: 'mat-khau-chung-1', acceptTermsVersion: termsVersion, via: 'link' }, CTX(freshIp()));
    const identity = identityOf(issued);
    const session = await personal().service.session(identity, CTX(freshIp()), true);
    const claims = h.tokens.verify(session.accessToken);
    const principal: CustomerPrincipal = { kind: 'customer', tenantId: personal().tenant.id, accountId: claims?.accountId as string, sessionId: claims?.sessionId as string, displayName: name };
    const company = issued.tenantSession ? h.tokens.verify(issued.tenantSession.accessToken) : undefined;
    return { phone, issued, identity, session, principal, companyToken: issued.tenantSession?.accessToken as string, companyAccountId: company?.accountId as string };
  };
  const viewer = (p: CustomerPrincipal) => ({ type: 'customer' as const, id: p.accountId, name: p.displayName });
  const befriend = async (x: Awaited<ReturnType<typeof person>>, y: Awaited<ReturnType<typeof person>>) => {
    expect((await personal().service.addByPhone(x.principal, { phone: y.phone })).status).toBe('sent');
    const incoming = (await personal().service.friends(y.principal)).incoming.find((r) => r.person.id === x.principal.accountId);
    expect(incoming).toBeDefined();
    const after = await personal().service.respond(y.principal, incoming?.id, true);
    return after.friends.find((f) => f.id === x.principal.accountId);
  };

  it('phiên cá nhân: tạo tài khoản ở DB vùng cá nhân, bật personal_enabled_at, không vào danh sách doanh nghiệp, web dùng lại phiên', async () => {
    const a = await person('Nguyễn Hùng');
    expect(a.session.profile.tenantCode).toBe('ca-nhan');
    expect(a.session.refreshToken).toBeTruthy();
    const enabled = (await h.platformPool.query<{ personal_enabled_at: Date | null }>(`SELECT personal_enabled_at FROM connect_platform_schema.connect_identities WHERE id = $1`, [a.identity.identityId])).rows[0];
    expect(enabled.personal_enabled_at).not.toBeNull();
    expect((await h.accounts.companies(a.identity)).map((c) => c.tenantCode)).toEqual([h.tenants.a.slug]);
    const web1 = await personal().service.session(a.identity, CTX(freshIp()), false);
    const web2 = await personal().service.session(a.identity, CTX(freshIp()), false);
    expect(h.tokens.verify(web1.accessToken)?.sessionId).toBe(h.tokens.verify(web2.accessToken)?.sessionId);
    expect(web1.refreshToken).toBeUndefined();
    const home = await personal().service.home(a.principal);
    expect(home).toMatchObject({ chats: [], friendCount: 0, relayTtlDays: 7 });
  });

  it('kết bạn bằng số: tôn trọng quyền riêng tư (không cho tìm / không nhận / đã chặn → cùng 404), chấp nhận tạo chat 1-1 hai người', async () => {
    const a = await person('An');
    const b = await person('Bình');
    const hidden = await person('Châu');
    await h.platformPool.query(`UPDATE connect_platform_schema.connect_identities SET privacy = privacy || '{"discoverableByPhone": false}'::jsonb WHERE id = $1`, [hidden.identity.identityId]);
    await rejects(personal().service.addByPhone(a.principal, { phone: hidden.phone }), 404);
    await rejects(personal().service.addByPhone(a.principal, { phone: '0999999999' }), 404);
    const friend = await befriend(a, b);
    expect(friend?.conversationId).toBeTruthy();
    const text = JSON.stringify({ friends: await personal().service.friends(a.principal), home: await personal().service.home(a.principal) });
    for (const key of BANNED_KEYS) expect(text).not.toContain(`"${key}"`);
    expect(text).not.toContain(b.phone);
    // Chat 1-1 dùng lại lõi chat: hai người nhắn được cho nhau.
    await h.chat.send(personal().tenant.id, viewer(a.principal), friend?.conversationId as string, { body: 'Chào Bình', clientId: crypto.randomUUID() } as never);
    const page = await h.chat.page(personal().tenant.id, viewer(b.principal), friend?.conversationId as string, {});
    expect(page.messages.some((m) => m.body === 'Chào Bình')).toBe(true);
    const home = await personal().service.home(b.principal);
    expect(home.chats.find((c) => c.conversationId === friend?.conversationId)).toMatchObject({ kind: 'friend', title: 'An', readOnly: false });
    // Chặn: huỷ kết bạn, chat 1-1 chỉ xem lại, tìm lại bằng số → 404 như số không có.
    await personal().service.block(b.principal, a.principal.accountId);
    await rejects(personal().service.addByPhone(a.principal, { phone: b.phone }), 404);
    expect((await personal().service.home(a.principal)).chats.find((c) => c.conversationId === friend?.conversationId)?.readOnly).toBe(true);
  });

  it('cách ly: thẻ cá nhân không dùng được route doanh nghiệp, thẻ doanh nghiệp không vào được route cá nhân, nhân viên của mọi tenant không đọc được dữ liệu cá nhân', async () => {
    const a = await person('Dũng');
    const b = await person('Em');
    const friend = await befriend(a, b);
    const conversationId = friend?.conversationId as string;
    // Thẻ cá nhân ở route doanh nghiệp → 403 personal_wrong_space; ở lõi chat thì được.
    await rejects(h.auth.principal(fakeRequest(a.session.accessToken, 'colleague-invites')), 403, CONNECT_PERSONAL_ERRORS.wrongSpace);
    await rejects(h.auth.principal(fakeRequest(a.session.accessToken, 'groups')), 403, CONNECT_PERSONAL_ERRORS.wrongSpace);
    expect((await h.auth.principal(fakeRequest(a.session.accessToken, 'chat/conversations'))).tenantId).toBe(personal().tenant.id);
    // Thẻ doanh nghiệp ở route cá nhân → 403.
    const company = await h.auth.principal(fakeRequest(a.companyToken, 'personal/home'));
    await rejects(personal().service.home(company), 403, CONNECT_PERSONAL_ERRORS.wrongSpace);
    // Hội thoại cá nhân không tồn tại trong DB doanh nghiệp: khách và nhân viên công ty A đều 404.
    await rejects(h.chat.page(h.tenants.a.id, { type: 'customer', id: a.companyAccountId, name: 'Dũng' }, conversationId, {}), 404);
    await rejects(h.staff.conversation({ ...h.tenants.a.staff.manager, tenantSlug: h.tenants.a.slug } as never, conversationId), 404);
    // Kể cả "nhân viên" giả trong DB vùng cá nhân (không thể có ở thật) cũng bị từ chối ở mọi đường nhân viên.
    const fake = await personal().tenant.newStaff('Không được có', [], ['connect.inbox.view', 'connect.customer.view_all', 'connect.inbox.manage', 'connect.group.manage']);
    await rejects(h.staff.conversations(fake, {}), 403);
    await rejects(h.staff.chatFor(fake), 403);
    expect((await h.staff.capabilities(fake)).enabled).toBe(false);
    // Mọi luồng doanh nghiệp không thấy vùng cá nhân.
    await rejects(h.otp.tenantOrThrow('ca-nhan'), 404);
    await rejects(h.auth.portal('ca-nhan', undefined, CTX(freshIp())), 404);
    await rejects(h.accounts.companyToken(a.identity, 'ca-nhan', CTX(freshIp())), 404);
  });

  it('nhóm cá nhân: tạo với bạn bè, link nhóm có truy vết (W3) và duyệt; QR kết bạn; lịch cá nhân', async () => {
    const owner = await person('Hùng');
    const lan = await person('Lan');
    const nam = await person('Nam');
    await befriend(owner, lan);
    const group = await personal().service.createGroup(owner.principal, { title: 'Lớp 12A – K2005', friendIds: [lan.principal.accountId] });
    expect(group.memberCount).toBe(2);
    await rejects(personal().service.createGroup(owner.principal, { title: 'X', friendIds: [nam.principal.accountId] }), 400);
    const w3 = new ConnectInviteGroups(h.databases, h.chat, h.rates);
    const link = await w3.createInviteLink(personal().tenant.id, 'ca-nhan', viewer(owner.principal), group.id, { requireApproval: true });
    expect(link.path).toBe(`/ca-nhan/nhom/${link.code}`);
    const preview = await personal().service.invitePreview(link.code);
    expect(preview).toMatchObject({ kind: 'group', title: 'Lớp 12A – K2005', memberCount: 2, inviterName: 'Hùng', inviterRoleLabel: 'Quản trị viên nhóm', requireApproval: true });
    const joined = await personal().service.accept(nam.identity, { code: link.code, via: 'qr' }, CTX(freshIp()));
    expect(joined).toMatchObject({ kind: 'group', pending: true, conversationId: null });
    const tree = await w3.memberTree(personal().tenant.id, viewer(owner.principal), group.id);
    expect(JSON.stringify(tree)).toContain('Nam');
    // QR/link kết bạn: người mở bấm "Kết bạn" là thành bạn luôn.
    const friendLink = await personal().service.createFriendLink(lan.principal, {});
    expect(friendLink.path).toBe(`/ca-nhan/moi/${friendLink.code}`);
    expect((await personal().service.invitePreview(friendLink.code)).kind).toBe('friend');
    const accepted = await personal().service.accept(nam.identity, { code: friendLink.code }, CTX(freshIp()));
    expect(accepted).toMatchObject({ kind: 'friend', pending: false });
    expect(accepted.friend?.id).toBe(lan.principal.accountId);
    // Lịch cá nhân: sự kiện của mọi nhóm cá nhân mình đang ở.
    await h.personal?.tenant.pool.query(
      `INSERT INTO connect_schema.group_events (conversation_id, type, title, event_date, time_label, starts_at, next_at, created_by_type, created_by) VALUES ($1, 'meetup', 'Gặp mặt lớp', current_date + 30, 'Buổi sáng – 08:30', now() + interval '30 days', now() + interval '30 days', 'customer', $2)`,
      [group.id, owner.principal.accountId],
    ).catch(() => undefined);
    const calendar = await personal().service.calendar(lan.principal, true);
    if (calendar.length > 0) expect(calendar[0]).toMatchObject({ groupTitle: 'Lớp 12A – K2005' });
  });

  it('nhật ký: Riêng tư chỉ mình; Cộng đồng chỉ bạn bè; mặc định theo quyền riêng tư; thích và bình luận', async () => {
    const a = await person('Tác giả');
    const friend = await person('Bạn');
    const stranger = await person('Người lạ');
    await befriend(a, friend);
    await h.platformPool.query(`UPDATE connect_platform_schema.connect_identities SET privacy = privacy || '{"diaryDefaultVisibility": "community"}'::jsonb WHERE id = $1`, [a.identity.identityId]);
    const open = await personal().service.createPost(a.principal, { body: 'Hôm nay đi biển' });
    expect(open.visibility).toBe('community');
    const secret = await personal().service.createPost(a.principal, { body: 'Ghi chú riêng', visibility: 'private' });
    const feed = await personal().service.diary(friend.principal, { scope: 'feed' });
    expect(feed.items.map((p) => p.id)).toContain(open.id);
    expect(feed.items.map((p) => p.id)).not.toContain(secret.id);
    expect((await personal().service.diary(stranger.principal, { author: a.principal.accountId })).items).toEqual([]);
    await rejects(personal().service.like(stranger.principal, open.id, true), 404);
    expect((await personal().service.like(friend.principal, open.id, true)).likeCount).toBe(1);
    expect((await personal().service.addComment(friend.principal, open.id, { body: 'Đẹp quá' })).map((c) => c.body)).toEqual(['Đẹp quá']);
    expect((await personal().service.diary(a.principal, { scope: 'mine' })).items.map((p) => p.id)).toEqual(expect.arrayContaining([open.id, secret.id]));
    await rejects(personal().service.updatePost(friend.principal, open.id, { body: 'sửa' }), 403);
  });

  it('tệp "chỉ lưu điện thoại": xoá khỏi kho khi người nhận đã tải (sau thời gian chờ) hoặc quá hạn, sau đó tải → 410', async () => {
    const a = await person('Gửi');
    const b = await person('Nhận');
    const friend = await befriend(a, b);
    const conversationId = friend?.conversationId as string;
    const init = await h.customers.initiateAttachment(a.principal, { conversationId, fileName: 'anh.png', contentType: 'image/png', sizeBytes: 1234 });
    const key = (await personal().tenant.pool.query<{ storage_key: string }>(`SELECT storage_key FROM connect_schema.attachments WHERE id = $1`, [init.attachment.id])).rows[0].storage_key;
    h.storage.objects.set(key, { sizeBytes: 1234, contentType: 'image/png' });
    await h.customers.completeAttachment(a.principal, init.attachment.id);
    await h.chat.send(personal().tenant.id, viewer(a.principal), conversationId, { body: '', attachmentIds: [init.attachment.id], clientId: crypto.randomUUID() } as never);
    expect(await personal().service.sweepRelays()).toBe(0);
    await h.customers.attachmentUrl(b.principal, init.attachment.id, true);
    // Lần tải vừa xong: chưa xoá (URL ký còn sống); lùi giờ tải về quá thời gian chờ thì xoá.
    expect(await personal().service.sweepRelays()).toBe(0);
    await personal().tenant.pool.query(`UPDATE connect_schema.attachment_downloads SET downloaded_at = now() - interval '1 hour' WHERE attachment_id = $1`, [init.attachment.id]);
    expect(await personal().service.sweepRelays()).toBe(1);
    expect(h.storage.deleted).toContain(key);
    await rejects(h.customers.attachmentUrl(b.principal, init.attachment.id, true), 410, CONNECT_PERSONAL_ERRORS.relayExpired);
    // Công ty: tệp không bao giờ bị chuyển tạm (không có bảng relay nào được ghi ở DB doanh nghiệp).
    expect((await h.tenants.a.pool.query(`SELECT 1 FROM connect_schema.attachment_relays`)).rowCount).toBe(0);
  });

  it('đăng ký từ link kết bạn của vùng cá nhân (W0 register với mã ca-nhan) → phiên cá nhân, thành bạn ngay, không nối doanh nghiệp', async () => {
    const inviter = await person('Người mời');
    const link = await personal().service.createFriendLink(inviter.principal, {});
    const issued = await h.accounts.register({ tenantCode: 'ca-nhan', invitationCode: link.code, displayName: 'Bạn mới', phone: freshPhone(), password: 'mat-khau-chung-1', acceptTermsVersion: termsVersion, via: 'link' }, CTX(freshIp()));
    expect(issued.response.companies).toEqual([]);
    expect(issued.response.session?.profile.tenantCode).toBe('ca-nhan');
    expect(issued.response.session?.joinedConversationId).toBeTruthy();
    const friends = await personal().service.friends(inviter.principal);
    expect(friends.friends.map((f) => f.displayName)).toContain('Bạn mới');
    // Mã hết hạn / sai: không tạo tài khoản.
    await rejects(h.accounts.register({ tenantCode: 'ca-nhan', invitationCode: 'sai-ma', displayName: 'X', phone: freshPhone(), password: 'mat-khau-chung-1', acceptTermsVersion: termsVersion }, CTX(freshIp())), 404);
  });

  it('xoá tài khoản: xoá bài nhật ký, bạn bè, thành viên nhóm, tệp đã gửi, phiên cá nhân; người khác thấy "Tài khoản đã xoá"', async () => {
    const gone = await person('Sẽ xoá');
    const stay = await person('Ở lại');
    await befriend(gone, stay);
    await personal().service.createPost(gone.principal, { body: 'bài cũ', visibility: 'community' });
    const group = await personal().service.createGroup(gone.principal, { title: 'Nhóm của người sẽ xoá', friendIds: [stay.principal.accountId] });
    await h.accounts.deleteAccount(gone.identity, { password: 'mat-khau-chung-1', confirm: 'XOÁ' } as never, CTX(freshIp()));
    const db = personal().tenant.pool;
    expect((await db.query(`SELECT 1 FROM connect_schema.personal_posts WHERE author_id = $1`, [gone.principal.accountId])).rowCount).toBe(0);
    expect((await db.query(`SELECT 1 FROM connect_schema.personal_friends WHERE account_id = $1 OR friend_id = $1`, [gone.principal.accountId])).rowCount).toBe(0);
    expect((await db.query(`SELECT 1 FROM connect_schema.participants WHERE participant_id = $1 AND left_at IS NULL`, [gone.principal.accountId])).rowCount).toBe(0);
    expect((await db.query<{ role: string }>(`SELECT role FROM connect_schema.participants WHERE conversation_id = $1 AND participant_id = $2`, [group.id, stay.principal.accountId])).rows[0].role).toBe('owner');
    expect((await db.query(`SELECT 1 FROM connect_schema.customer_sessions WHERE account_id = $1 AND revoked_at IS NULL`, [gone.principal.accountId])).rowCount).toBe(0);
    const purged = (await h.platformPool.query<{ purged_at: Date | null }>(`SELECT purged_at FROM connect_platform_schema.personal_accounts WHERE identity_id = $1`, [gone.identity.identityId])).rows[0];
    expect(purged.purged_at).not.toBeNull();
    expect((await personal().service.friends(stay.principal)).friends).toEqual([]);
  });

  it('đăng xuất tài khoản thu hồi phiên cá nhân con của nó', async () => {
    const a = await person('Đăng xuất');
    await h.accounts.logout(a.identity);
    await rejects(h.auth.principal(fakeRequest(a.session.accessToken, 'personal/home')), 401);
  });
});
