import { randomUUID } from 'node:crypto';
import { ADMIN_URL, buildHarness, CTX, type Harness } from '../test-support/connect-harness.js';
import type { CustomerPrincipal } from './connect-deps.js';
import { customerViewer } from './connect-customer.service.js';
import { ConnectMessageActions, staffMessageContext } from './connect-message-actions.service.js';

const integration = ADMIN_URL ? describe : describe.skip;

async function rejects(promise: Promise<unknown>, status: number) {
  const error = await promise.then(() => null, (e: { getStatus?: () => number }) => e);
  expect(error).not.toBeNull();
  expect(error?.getStatus?.()).toBe(status);
}

/**
 * Thao tác tin nhắn theo mẫu màn 12 (lưu tin, xoá với tôi, đánh dấu chưa đọc từ một tin, thu hồi có hạn), tìm trên mọi hội thoại (màn 3) và mẫu trả lời nhanh
 * (màn 7), chạy với migration THẬT (gồm core 0074) trên PostgreSQL tạm. Mọi thao tác chỉ đổi dữ liệu của chính người gọi; khác hội thoại/khác tenant là 404.
 */
integration('ERP Connect: thao tác tin nhắn và mẫu trả lời nhanh (PostgreSQL tạm)', () => {
  let h: Harness;
  let actions: ConnectMessageActions;
  let ipSeq = 0;
  const freshIp = () => `198.51.104.${(++ipSeq % 250) + 1}`;
  const A = () => h.tenants.a;
  const B = () => h.tenants.b;

  beforeAll(async () => {
    h = await buildHarness();
    actions = new ConnectMessageActions(h.databases, h.chat, h.rates, { action: { limit: 5000, windowSeconds: 60 }, search: { limit: 5000, windowSeconds: 60 }, template: { limit: 5000, windowSeconds: 3600 } });
  }, 180_000);
  afterAll(async () => h?.close(), 60_000);
  beforeEach(async () => {
    for (const t of [h.tenants.a, h.tenants.b]) h.limits.features.set(`${t.id}:feature.connect`, true);
    await h.platformPool.query(`UPDATE connect_platform_schema.otp_settings SET guest_start_per_ip_hour = 1000`);
    (h.rates as unknown as { entries: Map<string, unknown> }).entries.clear();
    for (const t of [h.tenants.a, h.tenants.b]) await t.pool.query(`UPDATE connect_schema.settings SET recall_window_minutes = 15, quick_reply_personal_max = 100, quick_reply_shared_max = 300, saved_messages_max = 1000 WHERE id = 1`);
  });

  async function pair(t = A(), name = 'Khách Lưu') {
    const staff = await t.newStaff('NV Lưu', [], ['connect.inbox.view', 'connect.invite.manage', 'connect.customer.view_all']);
    const made = await h.staff.createCustomer(staff, { displayName: name }, t.slug);
    const issued = await h.auth.startGuest({ tenantCode: t.slug, invitationCode: made.code }, CTX(freshIp()));
    const claims = h.tokens.verify(issued.accessToken);
    const principal: CustomerPrincipal = { kind: 'customer', tenantId: t.id, accountId: claims?.accountId as string, sessionId: claims?.sessionId as string, displayName: name };
    const sv = await h.staff.chatFor(staff);
    return { staff, principal, viewer: customerViewer(principal), conv: made.conversationId, sv };
  }

  /** Tín hiệu `connect.conversation.changed` (change 'conversation') của một hội thoại do `actorId` phát. */
  const selfSignals = async (conversationId: string, actorId: string, t = A()) =>
    (await t.pool.query<{ payload: { payload: { change: string; actorType: string; customerRecipientIds: string[] } } }>(
      `SELECT payload FROM integration_schema.outbox_events WHERE event_type = 'connect.conversation.changed' AND payload->'payload'->>'conversationId' = $1 AND payload->'payload'->>'actorId' = $2 AND payload->'payload'->>'change' = 'conversation'`,
      [conversationId, actorId],
    )).rows.map((row) => row.payload.payload);

  it('⭐ lưu tin: hai phía lưu riêng, dấu `saved` trên tin, màn "Tin nhắn đã lưu" có hội thoại + phân trang, bỏ lưu; tín hiệu chỉ tới chính mình', async () => {
    const { principal, viewer, conv, sv } = await pair();
    const m1 = (await h.customers.chat.send(A().id, viewer, conv, { body: 'Cho mình xin hoá đơn VAT nhé.' })).message;
    const m2 = (await sv.chat.send(sv.tenantId, sv.viewer, conv, { body: 'Dạ, em gửi ngay ạ.' })).message;
    const m3 = (await sv.chat.send(sv.tenantId, sv.viewer, conv, { body: 'Hoá đơn INV-2210' })).message;

    expect(await actions.save(A().id, viewer, m2.id, true)).toMatchObject({ messageId: m2.id, saved: true });
    expect(await selfSignals(conv, principal.accountId)).toEqual([{ conversationId: conv, change: 'conversation', actorType: 'customer', actorId: principal.accountId, customerRecipientIds: [principal.accountId] }]);
    await actions.save(A().id, viewer, m3.id, true);
    // Lưu lại lần nữa: không đổi thời điểm lưu, không trùng.
    const again = await actions.save(A().id, viewer, m2.id, true);
    expect(again.saved).toBe(true);

    const page = await h.customers.chat.page(A().id, viewer, conv, {});
    expect(page.messages.filter((m) => m.saved).map((m) => m.id).sort()).toEqual([m2.id, m3.id].sort());
    // Nhân viên chưa lưu gì: không thấy dấu lưu của khách.
    expect((await sv.chat.page(sv.tenantId, sv.viewer, conv, {})).messages.some((m) => m.saved)).toBe(false);

    const first = await actions.savedPage(A().id, viewer, { limit: '1' });
    expect(first.items).toHaveLength(1);
    expect(first.items[0].message.id).toBe(m3.id);
    expect(first.items[0].conversation).toMatchObject({ id: conv, kind: 'direct' });
    // DTO của khách: không có trường nội bộ (phụ trách, nhãn, ghi chú, trạng thái hộp thư...).
    expect(Object.keys(first.items[0]).sort()).toEqual(['conversation', 'message', 'savedAt']);
    expect(Object.keys(first.items[0].conversation).sort()).toEqual(['id', 'kind', 'title']);
    expect(first.items[0].message).not.toHaveProperty('assignedUserId');
    expect(first.items[0].message).not.toHaveProperty('labels');
    expect(first.hasMore).toBe(true);
    const second = await actions.savedPage(A().id, viewer, { limit: '1', before: first.nextBefore ?? undefined });
    expect(second.items.map((i) => i.message.id)).toEqual([m2.id]);
    expect(second.hasMore).toBe(false);
    expect((await actions.savedPage(A().id, viewer, { conversationId: conv })).items).toHaveLength(2);

    await actions.save(sv.tenantId, sv.viewer, m1.id, true);
    expect((await actions.savedPage(sv.tenantId, sv.viewer, {})).items.map((i) => i.message.id)).toEqual([m1.id]);
    expect((await actions.savedPage(sv.tenantId, sv.viewer, {})).items[0].conversation.title).toBe('Khách Lưu');

    expect(await actions.save(A().id, viewer, m2.id, false)).toMatchObject({ saved: false, savedAt: null });
    expect((await actions.savedPage(A().id, viewer, {})).items.map((i) => i.message.id)).toEqual([m3.id]);
  });

  it('lưu tin: tin đã thu hồi / thẻ cuộc gọi không lưu được; tin đã lưu bị thu hồi thì biến khỏi danh sách; hạn mức theo công ty', async () => {
    const { viewer, conv, sv } = await pair();
    const mine = (await h.customers.chat.send(A().id, viewer, conv, { body: 'sẽ thu hồi' })).message;
    await actions.save(A().id, viewer, mine.id, true);
    await h.customers.chat.recall(A().id, viewer, mine.id);
    expect((await actions.savedPage(A().id, viewer, {})).items).toHaveLength(0);
    await rejects(actions.save(A().id, viewer, mine.id, true), 409);

    await A().pool.query(`UPDATE connect_schema.settings SET saved_messages_max = 10 WHERE id = 1`);
    const ids: string[] = [];
    for (let i = 0; i < 11; i += 1) ids.push((await sv.chat.send(sv.tenantId, sv.viewer, conv, { body: `tin ${i}` })).message.id);
    // Tin đã thu hồi không tính vào hạn mức (dòng lưu cũ còn nhưng không hiện).
    for (const id of ids.slice(0, 10)) await actions.save(A().id, viewer, id, true);
    await rejects(actions.save(A().id, viewer, ids[10], true), 409);
    expect((await actions.savedPage(A().id, viewer, {})).items).toHaveLength(10);
  });

  it('IDOR: tin của hội thoại khác, khách khác, tenant khác đều 404 (lưu, xoá với tôi, chưa đọc); mã sai 400', async () => {
    const one = await pair(A(), 'Khách Một');
    const two = await pair(A(), 'Khách Hai');
    const other = await pair(B(), 'Khách B');
    const secret = (await two.sv.chat.send(two.sv.tenantId, two.sv.viewer, two.conv, { body: 'riêng của khách hai' })).message;
    const foreign = (await other.sv.chat.send(other.sv.tenantId, other.sv.viewer, other.conv, { body: 'tenant B' })).message;
    for (const id of [secret.id, foreign.id, randomUUID()]) {
      await rejects(actions.save(A().id, one.viewer, id, true), 404);
      await rejects(actions.hide(A().id, one.viewer, id), 404);
      await rejects(actions.markUnreadFrom(A().id, one.viewer, id), 404);
    }
    await rejects(actions.save(A().id, one.viewer, 'khong-phai-uuid', true), 400);
    await rejects(actions.savedPage(A().id, one.viewer, { conversationId: two.conv }), 404);
    // Nhân viên ngoài phạm vi (chỉ có quyền xem khách của mình) không lưu được tin của khách người khác.
    const outsider = await A().newStaff('NV ngoài', [], ['connect.inbox.view']);
    const outsiderChat = await h.staff.chatFor(outsider);
    await rejects(actions.save(A().id, outsiderChat.viewer, secret.id, true), 404);
  });

  it('🗑 xoá với tôi: chỉ ẩn với người gọi (trang tin, tìm, ghim, tin cuối, chưa đọc), người khác vẫn thấy; bỏ lưu luôn; dòng hệ thống không xoá được', async () => {
    const { principal, viewer, conv, sv } = await pair();
    const keep = (await sv.chat.send(sv.tenantId, sv.viewer, conv, { body: 'giữ lại' })).message;
    const gone = (await sv.chat.send(sv.tenantId, sv.viewer, conv, { body: 'báo giá cũ cần ẩn' })).message;
    await sv.chat.pin(sv.tenantId, sv.viewer, gone.id, true);
    await actions.save(A().id, viewer, gone.id, true);
    const before = (await h.customers.list(principal)).items.find((c) => c.id === conv);
    expect(before?.unreadCount).toBe(2);

    await actions.hide(A().id, viewer, gone.id);
    const page = await h.customers.chat.page(A().id, viewer, conv, {});
    expect(page.messages.map((m) => m.id)).toEqual([keep.id]);
    expect(page.pins ?? []).toHaveLength(0);
    expect((await h.customers.chat.search(A().id, viewer, conv, { q: 'báo giá' })).messages).toHaveLength(0);
    const after = (await h.customers.list(principal)).items.find((c) => c.id === conv);
    expect(after?.unreadCount).toBe(1);
    expect(after?.lastMessage?.id).toBe(keep.id);
    expect((await actions.savedPage(A().id, viewer, {})).items).toHaveLength(0);
    // Nhân viên vẫn thấy đủ.
    expect((await sv.chat.page(sv.tenantId, sv.viewer, conv, {})).messages.map((m) => m.id)).toEqual([keep.id, gone.id]);
    // Tin đã ẩn: thao tác tiếp là 404 như không tồn tại.
    await rejects(actions.save(A().id, viewer, gone.id, true), 404);
    await rejects(actions.hide(A().id, viewer, gone.id), 404);

    const system = (await A().pool.query<{ id: string }>(`INSERT INTO connect_schema.messages (conversation_id, sender_type, sender_name, body, kind, system_event) VALUES ($1, 'system', '', '', 'system', '{"type":"member.joined"}'::jsonb) RETURNING id`, [conv])).rows[0].id;
    await rejects(actions.hide(A().id, viewer, system), 409);
  });

  it('✔ đánh dấu chưa đọc từ một tin: chưa đọc tính từ tin đó, chỉ với người gọi; "Đã xem" của người kia không lùi; mở lại là hết', async () => {
    const { principal, viewer, conv, sv } = await pair();
    const a = (await sv.chat.send(sv.tenantId, sv.viewer, conv, { body: 'tin 1' })).message;
    const b = (await sv.chat.send(sv.tenantId, sv.viewer, conv, { body: 'tin 2' })).message;
    await sv.chat.send(sv.tenantId, sv.viewer, conv, { body: 'tin 3' });
    await h.customers.chat.markRead(A().id, viewer, conv);
    const seenBefore = (await sv.chat.page(sv.tenantId, sv.viewer, conv, {})).members.find((m) => m.userId === principal.accountId)?.lastReadAt;
    expect(seenBefore).toBeTruthy();

    expect(await actions.markUnreadFrom(A().id, viewer, b.id)).toEqual({ conversationId: conv, unreadCount: 2 });
    const listed = (await h.customers.list(principal)).items.find((c) => c.id === conv);
    expect(listed).toMatchObject({ unreadCount: 2, markedUnread: true });
    expect((await selfSignals(conv, principal.accountId)).every((signal) => signal.customerRecipientIds.length === 1 && signal.customerRecipientIds[0] === principal.accountId)).toBe(true);
    expect(await selfSignals(conv, principal.accountId)).toHaveLength(1);
    // Người kia (nhân viên) vẫn thấy khách đã xem như trước.
    expect((await sv.chat.page(sv.tenantId, sv.viewer, conv, {})).members.find((m) => m.userId === principal.accountId)?.lastReadAt).toBe(seenBefore);
    // Chỉ lùi, không tiến: đánh dấu từ tin muộn hơn sau đó không làm giảm số chưa đọc.
    expect((await actions.markUnreadFrom(A().id, viewer, a.id)).unreadCount).toBe(3);
    await h.customers.chat.markRead(A().id, viewer, conv);
    expect((await h.customers.list(principal)).items.find((c) => c.id === conv)).toMatchObject({ unreadCount: 0, markedUnread: false });
    // Nhân viên đánh dấu chưa đọc từ tin của khách.
    const cust = (await h.customers.chat.send(A().id, viewer, conv, { body: 'khách hỏi' })).message;
    await sv.chat.markRead(sv.tenantId, sv.viewer, conv);
    expect((await actions.markUnreadFrom(sv.tenantId, sv.viewer, cust.id)).unreadCount).toBe(1);
  });

  it('thu hồi có hạn: trong 15 phút được, quá hạn 409; công ty đổi 0 = không giới hạn; nhân viên có quyền thu hồi quá hạn (có nhật ký)', async () => {
    const { viewer, conv, sv } = await pair();
    const fresh = (await h.customers.chat.send(A().id, viewer, conv, { body: 'mới gửi' })).message;
    await h.customers.chat.recall(A().id, viewer, fresh.id);
    const old = (await h.customers.chat.send(A().id, viewer, conv, { body: 'gửi lâu rồi' })).message;
    await A().pool.query(`UPDATE connect_schema.messages SET created_at = now() - interval '16 minutes' WHERE id = $1`, [old.id]);
    await rejects(h.customers.chat.recall(A().id, viewer, old.id), 409);
    expect(await actions.customerSettings(A().id)).toEqual({ recallWindowMinutes: 15 });
    await A().pool.query(`UPDATE connect_schema.settings SET recall_window_minutes = 0 WHERE id = 1`);
    await h.customers.chat.recall(A().id, viewer, old.id);
    const page = await h.customers.chat.page(A().id, viewer, conv, {});
    expect(page.messages.find((m) => m.id === old.id)?.isDeleted).toBe(true);

    await A().pool.query(`UPDATE connect_schema.settings SET recall_window_minutes = 15 WHERE id = 1`);
    const staffOld = (await sv.chat.send(sv.tenantId, sv.viewer, conv, { body: 'nhân viên gửi lâu' })).message;
    await A().pool.query(`UPDATE connect_schema.messages SET created_at = now() - interval '2 hours' WHERE id = $1`, [staffOld.id]);
    await rejects(sv.chat.recall(sv.tenantId, sv.viewer, staffOld.id), 409);
    const late = await A().newStaff('NV thu hồi quá hạn', [], ['connect.inbox.view', 'connect.customer.view_all', 'connect.message.recall_late']);
    const lateChat = await h.staff.chatFor(late);
    expect(lateChat.viewer.recallLate).toBe(true);
    const lateMsg = (await lateChat.chat.send(lateChat.tenantId, lateChat.viewer, conv, { body: 'tin cũ của NV có quyền' })).message;
    await A().pool.query(`UPDATE connect_schema.messages SET created_at = now() - interval '2 hours' WHERE id = $1`, [lateMsg.id]);
    await lateChat.chat.recall(lateChat.tenantId, lateChat.viewer, lateMsg.id);
    const audit = await A().pool.query(`SELECT action FROM connect_schema.audit_logs WHERE action = 'message.recall-late' AND target_id = $1`, [lateMsg.id]);
    expect(audit.rowCount).toBe(1);
  });

  it('cấu hình tin nhắn: chỉ quản trị đổi; ngoài khoảng 400; khách chỉ thấy thời hạn thu hồi', async () => {
    const admin = await A().newStaff('Quản trị', ['tenant-admin'], ['tenant.manage']);
    const adminChat = await h.staff.chatFor(admin);
    const ctx = staffMessageContext(admin, adminChat.viewer);
    expect(ctx).toMatchObject({ canConfigure: true, canManageShared: true, canRecallLate: true });
    const saved = await actions.updateSettings(ctx, { recallWindowMinutes: 30, savedMessagesMax: 50 });
    expect(saved).toMatchObject({ recallWindowMinutes: 30, savedMessagesMax: 50, quickReplyPersonalMax: 100, canConfigure: true });
    await rejects(actions.updateSettings(ctx, { recallWindowMinutes: -5 }), 400);
    const agent = await A().newStaff('NV', [], ['connect.inbox.view']);
    const agentChat = await h.staff.chatFor(agent);
    await rejects(actions.updateSettings(staffMessageContext(agent, agentChat.viewer), { recallWindowMinutes: 1 }), 403);
    expect(await actions.staffSettings(staffMessageContext(agent, agentChat.viewer))).toMatchObject({ recallWindowMinutes: 30, canConfigure: false, canManageSharedQuickReplies: false });
    expect(Object.keys(await actions.customerSettings(A().id))).toEqual(['recallWindowMinutes']);
    expect((await A().pool.query(`SELECT 1 FROM connect_schema.audit_logs WHERE action = 'settings.messages'`)).rowCount).toBeGreaterThan(0);
  });

  it('tìm trên mọi hội thoại: không dấu, chỉ hội thoại của người gọi, bỏ tin đã thu hồi/đã ẩn, có phân trang và tên hội thoại', async () => {
    const one = await pair(A(), 'Khách Tìm');
    const two = await pair(A(), 'Khách Khác');
    const hit1 = (await one.sv.chat.send(one.sv.tenantId, one.sv.viewer, one.conv, { body: 'Đơn SO-1042 đã xuất kho' })).message;
    const hit2 = (await one.sv.chat.send(one.sv.tenantId, one.sv.viewer, one.conv, { body: 'Báo giá đơn mới' })).message;
    await two.sv.chat.send(two.sv.tenantId, two.sv.viewer, two.conv, { body: 'Đơn của khách khác' });
    const ids = await h.customers.conversationIds(one.principal);
    const found = await actions.search(A().id, one.viewer, ids, { q: 'don' });
    expect(found.hits.map((x) => x.message.id)).toEqual([hit2.id, hit1.id]);
    expect(found.hits[0].conversation).toMatchObject({ id: one.conv, kind: 'direct' });
    const paged = await actions.search(A().id, one.viewer, ids, { q: 'ĐƠN', limit: '1' });
    expect(paged.hasMore).toBe(true);
    expect((await actions.search(A().id, one.viewer, ids, { q: 'don', before: paged.nextBefore ?? undefined })).hits.map((x) => x.message.id)).toEqual([hit1.id]);
    await actions.hide(A().id, one.viewer, hit2.id);
    expect((await actions.search(A().id, one.viewer, ids, { q: 'bao gia' })).hits).toHaveLength(0);
    // Nhân viên: phạm vi = danh sách chat của mình + nhóm mình tham gia.
    const scope = await actions.staffSearchScope(A().id, one.staff.userId, (await h.staff.chatList(one.staff)).map((c) => c.id));
    expect(scope).toContain(one.conv);
    expect((await actions.search(A().id, one.sv.viewer, scope, { q: 'xuat kho' })).hits.map((x) => x.message.id)).toEqual([hit1.id]);
  });

  it('tìm tệp trên mọi hội thoại (tab File): tên không dấu, so theo từ; chỉ hội thoại của người gọi; bỏ tin đã thu hồi / đã ẩn; nhân viên cùng phạm vi', async () => {
    const one = await pair(A(), 'Khách Tệp');
    const two = await pair(A(), 'Khách Tệp Khác');
    const attach = async (conv: string, messageId: string, fileName: string) => {
      const id = randomUUID();
      await A().pool.query(
        `INSERT INTO connect_schema.attachments (id, conversation_id, message_id, uploaded_by_type, uploaded_by, file_name, content_type, size_bytes, storage_key, is_image, completed)
         VALUES ($1, $2, $3, 'staff', $4, $5, 'application/pdf', 2048, $6, false, true)`,
        [id, conv, messageId, one.staff.userId, fileName, `k/${id}`],
      );
      return id;
    };
    const m1 = (await one.sv.chat.send(one.sv.tenantId, one.sv.viewer, one.conv, { body: 'gửi anh tệp' })).message;
    const f1 = await attach(one.conv, m1.id, 'Thong_Bao_Cong_No.pdf');
    const m2 = (await one.sv.chat.send(one.sv.tenantId, one.sv.viewer, one.conv, { body: 'tệp 2' })).message;
    const f2 = await attach(one.conv, m2.id, 'Giấy thông báo nộp thuế.PDF');
    const m3 = (await two.sv.chat.send(two.sv.tenantId, two.sv.viewer, two.conv, { body: 'tệp khách khác' })).message;
    await attach(two.conv, m3.id, 'Thông báo riêng.pdf');
    const ids = await h.customers.conversationIds(one.principal);
    const found = await actions.searchFiles(A().id, one.viewer, ids, { q: 'thong bao' });
    expect(found.hits.map((x) => x.attachment.id).sort()).toEqual([f1, f2].sort());
    expect(found.hits.find((x) => x.attachment.id === f1)).toMatchObject({ conversation: { id: one.conv }, messageId: m1.id, senderType: 'staff', attachment: { fileName: 'Thong_Bao_Cong_No.pdf', sizeBytes: 2048 } });
    expect((await actions.searchFiles(A().id, one.viewer, ids, { q: 'NỘP THUẾ' })).hits.map((x) => x.attachment.id)).toEqual([f2]);
    expect(await actions.searchFiles(A().id, one.viewer, ids, { q: 't' })).toEqual({ hits: [], hasMore: false });
    expect((await actions.searchFiles(A().id, one.viewer, ids, { q: 'thong bao', limit: '1' })).hasMore).toBe(true);
    // Ẩn với mình / thu hồi: tệp không tìm ra nữa.
    await actions.hide(A().id, one.viewer, m2.id);
    expect((await actions.searchFiles(A().id, one.viewer, ids, { q: 'thong bao' })).hits.map((x) => x.attachment.id)).toEqual([f1]);
    // Nhân viên: cùng phạm vi với tìm tin (danh sách chat của mình + nhóm mình tham gia).
    const scope = await actions.staffSearchScope(A().id, one.staff.userId, (await h.staff.chatList(one.staff)).map((c) => c.id));
    expect((await actions.searchFiles(A().id, one.sv.viewer, scope, { q: 'cong no' })).hits.map((x) => x.attachment.id)).toEqual([f1]);
    await one.sv.chat.recall(one.sv.tenantId, one.sv.viewer, m1.id);
    expect((await actions.searchFiles(A().id, one.sv.viewer, scope, { q: 'cong no' })).hits).toEqual([]);
  });

  it('mẫu trả lời nhanh: mẫu riêng của mình, mẫu chung cần quyền, trùng từ gõ tắt 409, hạn mức theo công ty, người khác không sửa được (404/403), xoá mềm, nhật ký mẫu chung', async () => {
    const lan = await A().newStaff('Lan', [], ['connect.inbox.view']);
    const binh = await A().newStaff('Bình', [], ['connect.inbox.view']);
    const boss = await A().newStaff('Trưởng nhóm', [], ['connect.inbox.view', 'connect.quick_reply.manage']);
    const ctxOf = async (p: typeof lan) => staffMessageContext(p, (await h.staff.chatFor(p)).viewer);
    const lanCtx = await ctxOf(lan);
    const binhCtx = await ctxOf(binh);
    const bossCtx = await ctxOf(boss);

    const mine = await actions.createQuickReply(lanCtx, { title: 'Chào khách', body: 'Chào {ten_khach}, em là {ten_nhan_vien}.', shortcut: '/Chào' });
    expect(mine).toMatchObject({ scope: 'personal', shortcut: 'chao', canEdit: true });
    await rejects(actions.createQuickReply(lanCtx, { title: 'Trùng', body: 'x', shortcut: 'chao' }), 409);
    await rejects(actions.createQuickReply(lanCtx, { title: 'Chung', body: 'x', shared: true }), 403);
    const shared = await actions.createQuickReply(bossCtx, { title: 'Báo giá', body: 'Em gửi báo giá ạ', shortcut: 'baogia', shared: true });
    expect(shared).toMatchObject({ scope: 'shared', canEdit: true });
    // Bình cùng từ gõ tắt "chao" cho mẫu riêng của mình: được (riêng theo người).
    await actions.createQuickReply(binhCtx, { title: 'Chào', body: 'Xin chào', shortcut: 'chao' });

    const lanList = await actions.quickReplies(lanCtx);
    expect(lanList.canManageShared).toBe(false);
    expect(lanList.items.map((i) => [i.title, i.scope, i.canEdit])).toEqual([['Chào khách', 'personal', true], ['Báo giá', 'shared', false]]);
    expect((await actions.quickReplies(lanCtx, 'bao gia')).items.map((i) => i.id)).toEqual([shared.id]);

    await rejects(actions.updateQuickReply(binhCtx, mine.id, { title: 'Sửa trộm' }), 404);
    await rejects(actions.updateQuickReply(lanCtx, shared.id, { title: 'Sửa mẫu chung' }), 403);
    expect(await actions.updateQuickReply(lanCtx, mine.id, { shortcut: null })).toMatchObject({ shortcut: null, title: 'Chào khách' });
    await actions.deleteQuickReply(lanCtx, mine.id);
    expect((await actions.quickReplies(lanCtx)).items.map((i) => i.id)).toEqual([shared.id]);
    await rejects(actions.deleteQuickReply(lanCtx, mine.id), 404);

    await A().pool.query(`UPDATE connect_schema.settings SET quick_reply_personal_max = 1 WHERE id = 1`);
    await actions.createQuickReply(lanCtx, { title: 'Một', body: '1' });
    await rejects(actions.createQuickReply(lanCtx, { title: 'Hai', body: '2' }), 409);
    expect((await A().pool.query(`SELECT action FROM connect_schema.audit_logs WHERE action LIKE 'quick-reply.%' AND target_id = $1`, [shared.id])).rows.map((r) => r.action)).toEqual(['quick-reply.create']);
    // Tenant khác không thấy mẫu chung của A.
    const other = await B().newStaff('NV B', [], ['connect.inbox.view', 'connect.quick_reply.manage']);
    expect((await actions.quickReplies(await ctxOf(other))).items).toHaveLength(0);
  });
});
