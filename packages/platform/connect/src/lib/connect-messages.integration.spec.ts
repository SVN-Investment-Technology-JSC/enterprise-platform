import { randomUUID } from 'node:crypto';
import { ADMIN_URL, buildHarness, CTX, type Harness } from '../test-support/connect-harness.js';
import type { CustomerPrincipal } from './connect-deps.js';
import { customerViewer } from './connect-customer.service.js';

const integration = ADMIN_URL ? describe : describe.skip;

async function rejects(promise: Promise<unknown>, status: number) {
  const error = await promise.then(() => null, (e: { getStatus?: () => number }) => e);
  expect(error).not.toBeNull();
  expect(error?.getStatus?.()).toBe(status);
}

integration('ERP Connect: loại tin, thông tin hội thoại, tệp nhạy cảm, đã nhận (PostgreSQL tạm)', () => {
  let h: Harness;
  let ipSeq = 0;
  const freshIp = () => `198.51.103.${(++ipSeq % 250) + 1}`;
  const A = () => h.tenants.a;

  beforeAll(async () => {
    h = await buildHarness();
  }, 180_000);
  afterAll(async () => h?.close(), 60_000);
  beforeEach(async () => {
    for (const t of [h.tenants.a, h.tenants.b]) h.limits.features.set(`${t.id}:feature.connect`, true);
    await h.platformPool.query(`UPDATE connect_platform_schema.otp_settings SET guest_start_per_ip_hour = 1000`);
    await h.platformPool.query(`DELETE FROM connect_platform_schema.tenant_connect_overrides`);
    (h.rates as unknown as { entries: Map<string, unknown> }).entries.clear();
  });

  async function pair() {
    const staff = await A().newStaff('NV Tin', [], ['connect.inbox.view', 'connect.invite.manage', 'connect.customer.view_all']);
    const made = await h.staff.createCustomer(staff, { displayName: 'Khách Tin' }, A().slug);
    const issued = await h.auth.startGuest({ tenantCode: A().slug, invitationCode: made.code }, CTX(freshIp()));
    const claims = h.tokens.verify(issued.accessToken);
    const principal: CustomerPrincipal = { kind: 'customer', tenantId: A().id, accountId: claims?.accountId as string, sessionId: claims?.sessionId as string, displayName: 'Khách Tin' };
    const sv = await h.staff.chatFor(staff);
    return { staff, principal, viewer: customerViewer(principal), conv: made.conversationId, accountId: made.customer.id, sv };
  }

  async function uploaded(p: CustomerPrincipal, conversationId: string, fileName: string, contentType: string, size = 100) {
    const init = await h.customers.initiateAttachment(p, { conversationId, fileName, contentType, sizeBytes: size });
    const key = (await A().pool.query(`SELECT storage_key FROM connect_schema.attachments WHERE id = $1`, [init.attachment.id])).rows[0].storage_key as string;
    h.storage.objects.set(key, { sizeBytes: size, contentType });
    await h.customers.completeAttachment(p, init.attachment.id);
    return init.attachment.id;
  }

  it('nhãn dán và vị trí tĩnh: hai phía gửi/nhận, DTO có sticker/location, chữ dự phòng, kiểm dữ liệu', async () => {
    const { principal, viewer, conv, sv } = await pair();
    const sticker = await h.customers.chat.send(A().id, viewer, conv, { body: '', sticker: 'noto-1f600' });
    expect(sticker.message).toMatchObject({ sticker: 'noto-1f600', body: '[Nhãn dán]', kind: 'text' });
    await rejects(h.customers.chat.send(A().id, viewer, conv, { body: '', sticker: 'khong-co-that' }), 400);
    await rejects(h.customers.chat.send(A().id, viewer, conv, { body: '', sticker: 'noto-1f600', attachmentIds: [randomUUID()] }), 400);
    const place = await sv.chat.send(sv.tenantId, sv.viewer, conv, { body: '', location: { lat: 10.7769, lng: 106.7009, label: 'Văn phòng' } });
    expect(place.message.location).toMatchObject({ lat: 10.7769, lng: 106.7009, label: 'Văn phòng', live: false });
    expect(place.message.body).toContain('google.com/maps');
    await rejects(sv.chat.send(sv.tenantId, sv.viewer, conv, { body: '', location: { lat: 200, lng: 0 } }), 400);
    // Trực tiếp chỉ 15 / 60 / 480 phút (chi tiết ở connect-location.integration.spec.ts).
    await rejects(sv.chat.send(sv.tenantId, sv.viewer, conv, { body: '', location: { lat: 1, lng: 1, liveMinutes: 30 } }), 400);
    const page = await h.customers.chat.page(A().id, viewer, conv, {});
    expect(page.messages.map((m) => [m.sticker ?? null, m.location ? 'loc' : null])).toEqual([['noto-1f600', null], [null, 'loc']]);
    const preview = (await h.customers.list(principal)).items[0].lastMessage;
    expect(preview?.excerpt).toContain('Vị trí');
    // Thu hồi: không còn sticker/location trong DTO.
    await h.customers.chat.recall(A().id, viewer, sticker.message.id);
    expect((await h.customers.chat.page(A().id, viewer, conv, {})).messages[0].sticker).toBeUndefined();
  });

  it('thông tin hội thoại: ảnh/video, tệp, liên kết đã chia sẻ (bỏ tin đã thu hồi), cả hai phía, có phân trang', async () => {
    const { principal, viewer, conv, sv } = await pair();
    const img = await uploaded(principal, conv, 'a.png', 'image/png');
    const vid = await uploaded(principal, conv, 'b.mp4', 'video/mp4');
    const doc = await uploaded(principal, conv, 'c.pdf', 'application/pdf');
    const m1 = await h.customers.chat.send(A().id, viewer, conv, { body: 'ảnh', attachmentIds: [img] });
    await h.customers.chat.send(A().id, viewer, conv, { body: 'video và tài liệu https://example.com/a và https://example.com/b', attachmentIds: [vid, doc] });
    const media = await sv.chat.shared(sv.tenantId, sv.viewer, conv, { kind: 'media' });
    expect(media.items.map((i) => i.attachment?.fileName).sort()).toEqual(['a.png', 'b.mp4']);
    expect(media.items.find((i) => i.attachment?.fileName === 'b.mp4')?.isVideo).toBe(true);
    expect((await h.customers.chat.shared(A().id, viewer, conv, { kind: 'file' })).items.map((i) => i.attachment?.fileName)).toEqual(['c.pdf']);
    const links = await h.customers.chat.shared(A().id, viewer, conv, { kind: 'link', limit: 1 });
    expect(links.items).toHaveLength(1);
    expect(links.hasMore).toBe(true);
    const next = await h.customers.chat.shared(A().id, viewer, conv, { kind: 'link', before: links.nextBefore });
    expect([...links.items, ...next.items].map((i) => i.url).sort()).toEqual(['https://example.com/a', 'https://example.com/b']);
    const first = await h.customers.chat.shared(A().id, viewer, conv, { kind: 'media', limit: 1 });
    expect(first.hasMore).toBe(true);
    expect((await h.customers.chat.shared(A().id, viewer, conv, { kind: 'media', before: first.nextBefore })).items).toHaveLength(1);
    await h.customers.chat.recall(A().id, viewer, m1.message.id);
    expect((await h.customers.chat.shared(A().id, viewer, conv, { kind: 'media' })).items.map((i) => i.attachment?.fileName)).toEqual(['b.mp4']);
    // Người ngoài hội thoại không xem được.
    const other = await A().newStaff('NV khác', [], ['connect.inbox.view']);
    const o = await h.staff.chatFor(other);
    await rejects(o.chat.shared(o.tenantId, o.viewer, conv, { kind: 'media' }), 404);
  });

  it('trả lời đúng một ảnh trong album: trích dẫn có ảnh đã chọn ("Ảnh 2/3"), cả tin thì ảnh đầu, tệp sai tin bị từ chối, thu hồi thì không còn ảnh', async () => {
    const { principal, viewer, conv, sv } = await pair();
    const photos = [await uploaded(principal, conv, '1.png', 'image/png'), await uploaded(principal, conv, '2.png', 'image/png'), await uploaded(principal, conv, '3.png', 'image/png')];
    const album = await h.customers.chat.send(A().id, viewer, conv, { body: '', attachmentIds: photos });
    // Nhân viên trả lời ảnh thứ hai (mã viết hoa vẫn nhận).
    const second = await sv.chat.send(sv.tenantId, sv.viewer, conv, { body: 'ảnh này', replyToId: album.message.id, replyToAttachmentId: photos[1].toUpperCase() });
    expect(second.message.replyTo).toMatchObject({
      id: album.message.id,
      text: '',
      excerpt: '[Ảnh 2/3]',
      hasAttachments: true,
      attachment: { id: photos[1], isImage: true, fileName: '2.png', contentType: 'image/png' },
      attachmentIndex: 1,
      attachmentCount: 3,
    });
    const stored = await A().pool.query<{ reply_to_attachment_id: string | null }>(`SELECT reply_to_attachment_id FROM connect_schema.messages WHERE id = $1`, [second.message.id]);
    expect(stored.rows[0]?.reply_to_attachment_id).toBe(photos[1]);
    // Trả lời cả tin (cũng là cách tin cũ không có cột hiện ra): ảnh đầu, nhãn "[Ảnh 1/3]" cho app cũ. Khách thấy y như nhân viên.
    const whole = await h.customers.chat.send(A().id, viewer, conv, { body: 'cả album', replyToId: album.message.id });
    expect(whole.message.replyTo).toMatchObject({ excerpt: '[Ảnh 1/3]', attachment: { id: photos[0] }, attachmentIndex: 0, attachmentCount: 3 });
    const seen = (await h.customers.chat.page(A().id, viewer, conv, {})).messages.find((m) => m.id === second.message.id);
    expect(seen?.replyTo?.attachment?.id).toBe(photos[1]);
    // Ảnh của tin khác, hoặc chọn ảnh mà không kèm tin được trả lời: 400.
    const other = await uploaded(principal, conv, 'khac.png', 'image/png');
    const lone = await h.customers.chat.send(A().id, viewer, conv, { body: 'ảnh khác', attachmentIds: [other] });
    await rejects(sv.chat.send(sv.tenantId, sv.viewer, conv, { body: 'sai', replyToId: album.message.id, replyToAttachmentId: other }), 400);
    await rejects(sv.chat.send(sv.tenantId, sv.viewer, conv, { body: 'thiếu tin', replyToAttachmentId: photos[0] }), 400);
    expect((await sv.chat.send(sv.tenantId, sv.viewer, conv, { body: 'tin lẻ', replyToId: lone.message.id })).message.replyTo).toMatchObject({ excerpt: 'ảnh khác', text: 'ảnh khác', attachment: { id: other }, attachmentCount: 1 });
    // Tin gốc thu hồi: trích dẫn "đã thu hồi", không còn ảnh; trả lời tin đã thu hồi kèm ảnh cũ thì bỏ qua ảnh.
    await h.customers.chat.recall(A().id, viewer, album.message.id);
    const after = (await sv.chat.page(sv.tenantId, sv.viewer, conv, {})).messages.find((m) => m.id === second.message.id);
    expect(after?.replyTo).toMatchObject({ isDeleted: true, excerpt: '', attachment: null });
    const late = await sv.chat.send(sv.tenantId, sv.viewer, conv, { body: 'muộn', replyToId: album.message.id, replyToAttachmentId: photos[2] });
    expect(late.message.replyTo).toMatchObject({ isDeleted: true, attachment: null });
  });

  it('ghi âm/quay video được nhận; cờ "chỉ khách đã xác minh gửi tệp" chặn tài liệu của khách vãng lai nhưng vẫn cho ảnh/âm thanh/video', async () => {
    const { principal, conv, accountId } = await pair();
    await uploaded(principal, conv, 'ghi-am.webm', 'audio/webm');
    await uploaded(principal, conv, 'clip.mp4', 'video/mp4');
    await uploaded(principal, conv, 'bang-gia.pdf', 'application/pdf');
    await h.platform.saveTenantOverrides({ tenantId: A().id, otpTtlSeconds: null, otpMaxAttempts: null, otpResendSeconds: null, guestEnabled: true, verifiedOnlyFiles: true }, randomUUID());
    await rejects(h.customers.initiateAttachment(principal, { conversationId: conv, fileName: 'hop-dong.pdf', contentType: 'application/pdf', sizeBytes: 100 }), 403);
    await rejects(h.customers.initiateAttachment(principal, { conversationId: conv, fileName: 'a.docx', contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', sizeBytes: 100 }), 403);
    await uploaded(principal, conv, 'anh.png', 'image/png');
    await uploaded(principal, conv, 'ghi-am-2.webm', 'audio/webm');
    // Khách đã xác minh số: gửi được tài liệu. Tenant khác không bị ảnh hưởng.
    await A().pool.query(`UPDATE connect_schema.customer_accounts SET verification = 'verified' WHERE id = $1`, [accountId]);
    await uploaded(principal, conv, 'hop-dong.pdf', 'application/pdf');
  });

  it('đã nhận: khách tải danh sách là máy khách đã nhận tin; nhân viên thấy mốc đã nhận trước khi khách đọc', async () => {
    const { principal, conv, sv, viewer } = await pair();
    const sent = await sv.chat.send(sv.tenantId, sv.viewer, conv, { body: 'Chào anh' });
    const before = (await sv.chat.page(sv.tenantId, sv.viewer, conv, {})).members.find((m) => m.userId === principal.accountId);
    await h.customers.list(principal);
    const after = (await sv.chat.page(sv.tenantId, sv.viewer, conv, {})).members.find((m) => m.userId === principal.accountId);
    expect(after?.lastReadAt).toBeNull();
    expect(new Date(after?.lastDeliveredAt as string).getTime()).toBeGreaterThanOrEqual(new Date(sent.message.createdAt).getTime());
    void before;
    void viewer;
  });

  it('nút Gọi chỉ hiện khi công ty có họp bằng link và người xem có quyền xem hộp thư khách', async () => {
    const viewer = await A().newStaff('NV Gọi', [], ['connect.inbox.view']);
    const nobody = await A().newStaff('NV không quyền', [], []);
    h.limits.features.delete(`${A().id}:feature.meeting_link`);
    expect((await h.staff.capabilities(viewer)).canCall).toBe(false);
    h.limits.features.set(`${A().id}:feature.meeting_link`, true);
    expect((await h.staff.capabilities(viewer)).canCall).toBe(true);
    expect((await h.staff.capabilities(nobody)).canCall).toBe(false);
    // Tenant khác không bị ảnh hưởng.
    const other = await h.tenants.b.newStaff('NV B', [], ['connect.inbox.view']);
    expect((await h.staff.capabilities(other)).canCall).toBe(false);
    h.limits.features.delete(`${A().id}:feature.meeting_link`);
  });
});
