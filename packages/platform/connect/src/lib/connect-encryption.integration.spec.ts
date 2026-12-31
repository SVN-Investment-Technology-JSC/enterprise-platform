import { randomBytes, randomUUID } from 'node:crypto';
import {
  MESSAGE_ENCRYPTION_TARGETS,
  messageCipher,
  openOutboxEnvelope,
  parseMessageCryptoConfig,
  runMessageEncryptionJob,
  setMessageCryptoConfigForTests,
  type MessageEncryptionJobOptions,
} from '@enterprise-platform/platform-chat/message-crypto';
import { ADMIN_URL, buildHarness, CTX, type Harness } from '../test-support/connect-harness.js';
import type { CustomerPrincipal } from './connect-deps.js';
import { customerViewer } from './connect-customer.service.js';
import { ConnectMessageActions } from './connect-message-actions.service.js';
import { ConnectModeration } from './connect-moderation.service.js';
import { sweepConnectReminders } from './connect-reminders-sweep.js';

const integration = ADMIN_URL ? describe : describe.skip;
const KEK1 = randomBytes(32).toString('base64');
const KEK2 = randomBytes(32).toString('base64');
const on = (keys = `v1:${KEK1}`) => setMessageCryptoConfigForTests(parseMessageCryptoConfig({ CHAT_ENCRYPTION: 'on', CHAT_ENCRYPTION_KEYS: keys }));
const off = (keys = `v1:${KEK1}`) => setMessageCryptoConfigForTests(parseMessageCryptoConfig({ CHAT_ENCRYPTION: 'off', CHAT_ENCRYPTION_KEYS: keys }));

/**
 * Mã hoá tin nhắn khi lưu, ERP Connect, migration THẬT trên PostgreSQL tạm: mọi đường ghi chỉ để bản mã (thân tin, xem trước hội thoại, tên tệp, ghi chú
 * nội bộ, ghi chú nhóm, bình chọn, nhắc hẹn, bản gốc tin bị gỡ); mọi đường đọc trả bản rõ như cũ; tìm trong cuộc, tìm chung, tìm hộp thư; job chuyển dữ liệu
 * cũ, xoay khoá, giải mã ngược.
 */
integration('ERP Connect: mã hoá tin nhắn khi lưu (PostgreSQL tạm)', () => {
  let h: Harness;
  let actions: ConnectMessageActions;
  let ipSeq = 0;
  const freshIp = () => `198.51.107.${(++ipSeq % 250) + 1}`;
  const A = () => h.tenants.a;

  beforeAll(async () => {
    h = await buildHarness();
    actions = new ConnectMessageActions(h.databases, h.chat, h.rates, { action: { limit: 5000, windowSeconds: 60 }, search: { limit: 5000, windowSeconds: 60 }, template: { limit: 5000, windowSeconds: 3600 } });
  }, 180_000);
  afterAll(async () => {
    setMessageCryptoConfigForTests(null);
    await h?.close();
  }, 60_000);
  beforeEach(async () => {
    await h.platformPool.query(`UPDATE connect_platform_schema.otp_settings SET guest_start_per_ip_hour = 1000`);
    (h.rates as unknown as { entries: Map<string, unknown> }).entries.clear();
  });

  async function pair(name = 'Khách Mã Hoá') {
    const staff = await A().newStaff('NV Mã hoá', [], ['connect.inbox.view', 'connect.inbox.manage', 'connect.invite.manage', 'connect.customer.view_all', 'connect.group.manage', 'connect.moderate']);
    const made = await h.staff.createCustomer(staff, { displayName: name }, A().slug);
    const issued = await h.auth.startGuest({ tenantCode: A().slug, invitationCode: made.code }, CTX(freshIp()));
    const claims = h.tokens.verify(issued.accessToken);
    const principal: CustomerPrincipal = { kind: 'customer', tenantId: A().id, accountId: claims?.accountId as string, sessionId: claims?.sessionId as string, displayName: name };
    const sv = await h.staff.chatFor(staff);
    return { staff, principal, viewer: customerViewer(principal), conv: made.conversationId, sv, customerId: made.customer.id };
  }
  const message = async (id: string) =>
    (await A().pool.query<{ body: string; search_tokens: string[] | null }>(`SELECT body, search_tokens FROM connect_schema.messages WHERE id = $1`, [id])).rows[0];
  const conversationRow = async (id: string) =>
    (await A().pool.query<{ last_message_preview: string | null; preview_tokens: string[] | null }>(`SELECT last_message_preview, preview_tokens FROM connect_schema.conversations WHERE id = $1`, [id])).rows[0];
  const runUntilDone = async (options: Omit<MessageEncryptionJobOptions, 'targets'>) => {
    for (let i = 0; i < 300; i += 1) {
      const result = await runMessageEncryptionJob(A().pool, { targets: MESSAGE_ENCRYPTION_TARGETS, batchSize: 9, ...options });
      if (result.state === 'done') return result;
      if (result.state === 'skipped') throw new Error(result.reason);
    }
    throw new Error('Job không xong');
  };

  it('gửi, trả lời, sửa, ghim, tìm (trong cuộc, mọi cuộc, hộp thư), thu hồi: DB chỉ có bản mã, API trả bản rõ', async () => {
    on();
    const { staff, viewer, conv, sv } = await pair();
    const fromCustomer = (await h.customers.chat.send(A().id, viewer, conv, { body: 'Cho mình xin báo giá máy bơm 3 pha' })).message;
    expect(fromCustomer.body).toBe('Cho mình xin báo giá máy bơm 3 pha');
    const stored = await message(fromCustomer.id);
    expect(stored.body.startsWith('enc:v1:1:')).toBe(true);
    expect(stored.body).not.toMatch(/báo giá|máy bơm/);
    expect(stored.search_tokens?.length).toBeGreaterThan(5);
    const preview = await conversationRow(conv);
    expect(preview.last_message_preview?.startsWith('enc:v1:1:')).toBe(true);
    expect(preview.preview_tokens?.length).toBeGreaterThan(5);

    const reply = (await sv.chat.send(sv.tenantId, sv.viewer, conv, { body: 'Dạ em gửi báo giá ngay https://erp.vn/bg', replyToId: fromCustomer.id })).message;
    expect(reply.replyTo).toMatchObject({ id: fromCustomer.id, excerpt: 'Cho mình xin báo giá máy bơm 3 pha' });
    const page = await h.customers.chat.page(A().id, viewer, conv, {});
    expect(page.messages.map((m) => m.body)).toEqual(expect.arrayContaining(['Cho mình xin báo giá máy bơm 3 pha', 'Dạ em gửi báo giá ngay https://erp.vn/bg']));
    expect(page.conversation.lastMessage?.excerpt).toBe('Dạ em gửi báo giá ngay https://erp.vn/bg');
    const links = await h.customers.chat.shared(A().id, viewer, conv, { kind: 'link' });
    expect(links.items.map((item) => item.url)).toEqual(['https://erp.vn/bg']);

    const edited = await h.customers.chat.edit(A().id, viewer, fromCustomer.id, 'Cho mình xin báo giá máy bơm 2 pha', []);
    expect(edited.body).toBe('Cho mình xin báo giá máy bơm 2 pha');
    expect((await message(fromCustomer.id)).body.startsWith('enc:v1:1:')).toBe(true);
    const pinned = await sv.chat.pin(sv.tenantId, sv.viewer, fromCustomer.id, true);
    expect(pinned.pins[0]?.message.body).toBe('Cho mình xin báo giá máy bơm 2 pha');

    // Tìm trong một cuộc: không phân biệt hoa thường và dấu.
    const inConversation = async (q: string) => (await h.customers.chat.search(A().id, viewer, conv, { q })).messages.map((m) => m.id);
    expect(await inConversation('báo giá')).toEqual([reply.id, fromCustomer.id]);
    expect(await inConversation('MÁY BƠM 2')).toEqual([fromCustomer.id]);
    // Tìm trong cuộc không phân biệt dấu (như Zalo, góp ý 31/12; cùng kiểu với chat nội bộ).
    expect(await inConversation('bao gia')).toEqual([reply.id, fromCustomer.id]);
    // Tìm trên mọi cuộc: bỏ dấu ("bao gia" ra "báo giá").
    const everywhere = await actions.search(A().id, viewer, [conv], { q: 'bao gia may bom' });
    expect(everywhere.hits.map((hit) => hit.message.body)).toEqual(['Cho mình xin báo giá máy bơm 2 pha']);
    // Hộp thư nhân viên: tìm theo tin cuối của hội thoại (đã mã hoá).
    const inbox = await h.staff.conversations(staff, { q: 'gửi báo' });
    expect(inbox.map((c) => c.id)).toContain(conv);
    expect((await h.staff.conversations(staff, { q: 'không có chữ này' })).map((c) => c.id)).not.toContain(conv);

    await sv.chat.recall(sv.tenantId, sv.viewer, reply.id);
    expect(await message(reply.id)).toMatchObject({ body: '', search_tokens: null });
    expect(await inConversation('báo giá')).toEqual([fromCustomer.id]);
  });

  it('tệp, ghi chú nội bộ, ghi chú nhóm, bình chọn, nhắc hẹn, kiểm duyệt: bản mã trong DB, bản rõ ở API', async () => {
    on();
    const { staff, principal, viewer, conv, sv, customerId } = await pair('Khách Tệp');
    const upload = await h.customers.initiateAttachment(principal, { conversationId: conv, fileName: 'Bảng kê công nợ.xlsx', contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', sizeBytes: 12 });
    const key = upload.uploadUrl.replace('https://storage.test/upload/', '');
    expect(key.endsWith('/file.xlsx')).toBe(true);
    h.storage.objects.set(key, { sizeBytes: 12, contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    await h.customers.completeAttachment(principal, upload.attachment.id);
    const withFile = (await h.customers.chat.send(A().id, viewer, conv, { body: 'Gửi anh bảng kê', attachmentIds: [upload.attachment.id] })).message;
    expect(withFile.attachments[0]?.fileName).toBe('Bảng kê công nợ.xlsx');
    const fileRow = (await A().pool.query<{ file_name: string; storage_key: string }>(`SELECT file_name, storage_key FROM connect_schema.attachments WHERE id = $1`, [upload.attachment.id])).rows[0];
    expect(fileRow.file_name.startsWith('enc:v1:')).toBe(true);
    expect(fileRow.storage_key).not.toMatch(/Bang|cong/i);
    expect((await h.customers.chat.shared(A().id, viewer, conv, { kind: 'file' })).items[0]?.attachment?.fileName).toBe('Bảng kê công nợ.xlsx');

    const note = await h.staff.addNote(staff, conv, 'Khách hay hỏi công nợ cuối tháng');
    expect(note.body).toBe('Khách hay hỏi công nợ cuối tháng');
    expect((await A().pool.query<{ body: string }>(`SELECT body FROM connect_schema.internal_notes WHERE id = $1`, [note.id])).rows[0].body.startsWith('enc:v1:')).toBe(true);
    expect((await h.staff.notes(staff, conv))[0]?.body).toBe('Khách hay hỏi công nợ cuối tháng');

    const group = await h.staff.createGroup(staff, { title: 'Nhóm công trình', staffUserIds: [], customerIds: [customerId] });
    const groupNote = await sv.chat.groups.createNote(sv.tenantId, sv.viewer, group.id, { title: 'Nội quy', body: 'Báo cáo trước 17h' });
    expect(groupNote).toMatchObject({ title: 'Nội quy', body: 'Báo cáo trước 17h' });
    const noteRow = (await A().pool.query<{ title: string; body: string }>(`SELECT title, body FROM connect_schema.group_notes WHERE id = $1`, [groupNote.id])).rows[0];
    expect(noteRow.title.startsWith('enc:v1:') && noteRow.body.startsWith('enc:v1:')).toBe(true);
    expect((await sv.chat.groups.updateNote(sv.tenantId, sv.viewer, group.id, groupNote.id, { body: 'Báo cáo trước 16h' }))).toMatchObject({ title: 'Nội quy', body: 'Báo cáo trước 16h' });
    expect((await h.customers.chat.groups.notes(A().id, viewer, group.id))[0]).toMatchObject({ title: 'Nội quy', body: 'Báo cáo trước 16h' });
    const poll = await sv.chat.groups.createPoll(sv.tenantId, sv.viewer, group.id, { question: 'Họp ngày nào?', options: ['Thứ hai', 'Thứ ba'] });
    expect(poll.question).toBe('Họp ngày nào?');
    expect(poll.options.map((o) => o.label)).toEqual(['Thứ hai', 'Thứ ba']);
    const pollRows = await A().pool.query<{ question: string; label: string }>(`SELECT p.question, o.label FROM connect_schema.polls p JOIN connect_schema.poll_options o ON o.poll_id = p.id WHERE p.id = $1`, [poll.id]);
    expect(pollRows.rows.every((row) => row.question.startsWith('enc:v1:') && row.label.startsWith('enc:v1:'))).toBe(true);

    const reminder = await sv.chat.reminders.create(sv.tenantId, sv.viewer, conv, { title: 'Gọi lại báo công nợ', remindAt: new Date(Date.now() + 60_000).toISOString(), audience: 'ALL' });
    expect(reminder.title).toBe('Gọi lại báo công nợ');
    expect((await A().pool.query<{ title: string }>(`SELECT title FROM connect_schema.reminders WHERE id = $1`, [reminder.id])).rows[0].title.startsWith('enc:v1:')).toBe(true);
    expect((await h.customers.chat.reminders.list(A().id, viewer, conv)).reminders.map((r) => r.title)).toContain('Gọi lại báo công nợ');
    await A().pool.query(`DELETE FROM integration_schema.outbox_events`);
    await sweepConnectReminders(A().pool, A().id, new Date(Date.now() + 120_000));
    const notices = (await A().pool.query<{ payload: { payload: { body?: string; text?: string } } }>(`SELECT payload FROM integration_schema.outbox_events WHERE event_type IN ('connect.staff.notice', 'connect.notice')`)).rows;
    // Bản sao nội dung trong outbox là bản mã; relay giải mã trước khi phát.
    expect(notices.length).toBeGreaterThan(0);
    expect(notices.every((row) => (row.payload.payload.body ?? row.payload.payload.text ?? '').startsWith('enc:v1:'))).toBe(true);
    const cipher = await messageCipher(A().pool);
    const opened = notices.map((row) => openOutboxEnvelope(cipher, row.payload).payload as { body?: string; text?: string });
    expect(opened.map((p) => p.body ?? p.text).join(' ')).toContain('Gọi lại báo công nợ');
    const sent = (await A().pool.query<{ e: string | null }>(`SELECT payload->'payload'->>'excerpt' AS e FROM integration_schema.outbox_events WHERE event_type = 'connect.message.sent'`)).rows;
    expect(sent.every((row) => !row.e || row.e.startsWith('enc:v1:'))).toBe(true);

    const moderation = new ConnectModeration(h.databases, h.staff, h.platform);
    const bad = (await h.customers.chat.send(A().id, viewer, conv, { body: 'Nội dung vi phạm' })).message;
    await moderation.removeMessage(staff, bad.id, 'Spam');
    const audit = (await A().pool.query<{ detail: Record<string, unknown> }>(`SELECT detail FROM connect_schema.audit_logs WHERE action = 'message.moderate' AND target_id = $1`, [bad.id])).rows[0];
    expect(typeof audit.detail.original).toBe('string');
    expect(String(audit.detail.original).startsWith('enc:v1:')).toBe(true);
    expect(audit.detail.reason).toBe('Spam');
    const log = await moderation.moderationLog(staff, {});
    expect(log.entries.find((entry) => entry.messageId === bad.id)?.original?.body).toBe('Nội dung vi phạm');
  });

  it('vị trí: toạ độ và nhãn chỉ có bản mã (location_meta.sealed, location_points.coords); trang tin, cập nhật, hành trình như cũ', async () => {
    on();
    const { viewer, conv, sv } = await pair('Khách Vị Trí');
    const sent = await h.customers.chat.send(A().id, viewer, conv, { body: '', location: { lat: 21.0285, lng: 105.8542, accuracy: 10, label: 'Cổng nhà máy', liveMinutes: 15 }, clientId: randomUUID() });
    const mid = sent.message.id;
    expect(sent.message.location).toMatchObject({ lat: 21.0285, lng: 105.8542, label: 'Cổng nhà máy', live: true });
    const meta = (await A().pool.query<{ m: Record<string, unknown>; t: string }>(`SELECT location_meta AS m, location_meta::text AS t FROM connect_schema.messages WHERE id = $1`, [mid])).rows[0];
    expect(String(meta.m.sealed).startsWith('enc:v1:')).toBe(true);
    expect(meta.t).not.toMatch(/21\.02|105\.85|Cổng/);
    const points = async () =>
      (await A().pool.query<{ lat: number | null; coords: string | null }>(`SELECT lat, coords FROM connect_schema.location_points WHERE message_id = $1 ORDER BY seq`, [mid])).rows;
    expect(await points()).toEqual([{ lat: null, coords: expect.stringMatching(/^enc:v1:/) }]);
    await A().pool.query(`UPDATE connect_schema.messages SET location_meta = jsonb_set(location_meta, '{updatedAt}', to_jsonb((now() - interval '2 minutes')::text)) WHERE id = $1`, [mid]);
    await expect(h.customers.chat.locations.update(A().id, viewer, conv, mid, { lat: 21.0385, lng: 105.8542, accuracy: 6 })).resolves.toEqual({ live: true });
    const trail = await sv.chat.locations.trail(sv.tenantId, sv.viewer, conv, mid);
    expect(trail.points.map((p) => p.lat)).toEqual([21.0285, 21.0385]);
    expect(trail.location).toMatchObject({ lat: 21.0385, label: 'Cổng nhà máy', live: true });
    expect((await points()).every((p) => p.lat === null && p.coords?.startsWith('enc:v1:'))).toBe(true);
    const page = await h.customers.chat.page(A().id, viewer, conv, {});
    expect(page.messages.find((m) => m.id === mid)?.location).toMatchObject({ lat: 21.0385, label: 'Cổng nhà máy' });
    // Bản rõ cũ vẫn đọc được; job ở bước sau mã hoá nó, giải mã ngược đưa về bản rõ.
    off();
    const legacy = await h.customers.chat.send(A().id, viewer, conv, { body: '', location: { lat: 10.5, lng: 106.5, liveMinutes: 15 }, clientId: randomUUID() });
    on();
    expect((await h.customers.chat.page(A().id, viewer, conv, {})).messages.find((m) => m.id === legacy.message.id)?.location).toMatchObject({ lat: 10.5 });
  });

  it('job chuyển dữ liệu cũ (dừng giữa chừng rồi chạy tiếp), xoay khoá, giải mã ngược', async () => {
    off();
    const { staff, viewer, conv } = await pair('Khách Cũ');
    const legacy: string[] = [];
    for (let i = 0; i < 22; i += 1) legacy.push((await h.customers.chat.send(A().id, viewer, conv, { body: `Tin cũ ${i} hỏi về bảo hành` })).message.id);
    expect((await message(legacy[0])).body).toBe('Tin cũ 0 hỏi về bảo hành');
    on();
    expect((await h.customers.chat.search(A().id, viewer, conv, { q: 'bảo hành' })).messages.length).toBeGreaterThan(0);

    let tick = 0;
    const partial = await runMessageEncryptionJob(A().pool, { targets: MESSAGE_ENCRYPTION_TARGETS, mode: 'encrypt', batchSize: 5, budgetMs: 3, now: () => (tick += 1) });
    expect(partial.state).toBe('working');
    await runUntilDone({ mode: 'encrypt' });
    const plainLeft = await A().pool.query<{ n: string }>(
      `SELECT (SELECT count(*) FROM connect_schema.messages WHERE body <> '' AND body NOT LIKE 'enc:%')
            + (SELECT count(*) FROM connect_schema.conversations WHERE coalesce(last_message_preview, '') <> '' AND last_message_preview NOT LIKE 'enc:%') AS n`,
    );
    expect(Number(plainLeft.rows[0].n)).toBe(0);
    const plainLocations = await A().pool.query<{ n: string }>(
      `SELECT (SELECT count(*) FROM connect_schema.messages WHERE location_meta IS NOT NULL AND (location_meta ? 'lat' OR NOT location_meta ? 'sealed'))
            + (SELECT count(*) FROM connect_schema.location_points WHERE lat IS NOT NULL OR coords IS NULL) AS n`,
    );
    expect(Number(plainLocations.rows[0].n)).toBe(0);
    const page = await h.customers.chat.page(A().id, viewer, conv, { limit: '50' });
    expect(page.messages.filter((m) => m.body.startsWith('Tin cũ')).length).toBe(22);
    expect((await h.customers.chat.search(A().id, viewer, conv, { q: 'Tin cũ 7 hỏi' })).messages.map((m) => m.body)).toEqual(['Tin cũ 7 hỏi về bảo hành']);
    expect((await h.staff.conversations(staff, { q: 'Tin cũ 21' })).map((c) => c.id)).toContain(conv);

    on(`v1:${KEK1},v2:${KEK2}`);
    await runUntilDone({ mode: 'rotate', rotateId: 'r2', rotationDelayMs: 0 });
    const versions = await A().pool.query<{ v: string }>(`SELECT DISTINCT split_part(body, ':', 3) AS v FROM connect_schema.messages WHERE body LIKE 'enc:%'`);
    expect(versions.rows.map((row) => row.v)).toEqual(['2']);
    expect((await A().pool.query<{ kek_version: string }>(`SELECT DISTINCT kek_version FROM connect_schema.messages m, core_schema.message_encryption_keys k LIMIT 5`)).rows.map((r) => r.kek_version)).toEqual(['v2']);
    on(`v2:${KEK2}`);
    expect((await h.customers.chat.search(A().id, viewer, conv, { q: 'Tin cũ 7 hỏi' })).messages.map((m) => m.body)).toEqual(['Tin cũ 7 hỏi về bảo hành']);

    off(`v2:${KEK2}`);
    await runUntilDone({ mode: 'decrypt' });
    const encLeft = await A().pool.query<{ n: string }>(
      `SELECT (SELECT count(*) FROM connect_schema.messages WHERE body LIKE 'enc:%' OR search_tokens IS NOT NULL)
            + (SELECT count(*) FROM connect_schema.conversations WHERE last_message_preview LIKE 'enc:%' OR preview_tokens IS NOT NULL)
            + (SELECT count(*) FROM connect_schema.attachments WHERE file_name LIKE 'enc:%')
            + (SELECT count(*) FROM connect_schema.internal_notes WHERE body LIKE 'enc:%')
            + (SELECT count(*) FROM connect_schema.group_notes WHERE title LIKE 'enc:%' OR body LIKE 'enc:%')
            + (SELECT count(*) FROM connect_schema.polls WHERE question LIKE 'enc:%')
            + (SELECT count(*) FROM connect_schema.poll_options WHERE label LIKE 'enc:%')
            + (SELECT count(*) FROM connect_schema.reminders WHERE title LIKE 'enc:%')
            + (SELECT count(*) FROM connect_schema.audit_logs WHERE detail->>'original' LIKE 'enc:%')
            + (SELECT count(*) FROM connect_schema.messages WHERE location_meta ? 'sealed')
            + (SELECT count(*) FROM connect_schema.location_points WHERE coords IS NOT NULL OR lat IS NULL) AS n`,
    );
    expect(Number(encLeft.rows[0].n)).toBe(0);
    setMessageCryptoConfigForTests(parseMessageCryptoConfig({}));
    expect((await h.customers.chat.search(A().id, viewer, conv, { q: 'Tin cũ 7 hỏi' })).messages.map((m) => m.body)).toEqual(['Tin cũ 7 hỏi về bảo hành']);
    const audit = (await A().pool.query<{ detail: { original?: { body?: string } } }>(`SELECT detail FROM connect_schema.audit_logs WHERE action = 'message.moderate' LIMIT 1`)).rows[0];
    expect(audit.detail.original?.body).toBe('Nội dung vi phạm');
  });
});
