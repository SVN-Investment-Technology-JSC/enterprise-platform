import {
  CONNECT_STAFF_PUSH_MESSAGE_TYPE,
  CONNECT_STAFF_PUSH_MISSED_CALL_TYPE,
  ConnectStaffPushDispatcher,
  connectMentions,
  connectNoticeText,
  connectPushText,
  connectStaffPushText,
  parseConnectMessage,
  type ConnectPushDb,
} from '../push.js';

const CONV = '3f2a9c1e-0000-4000-8000-000000000001';
const MSG = '3f2a9c1e-0000-4000-8000-0000000000aa';
const CUSTOMER = '3f2a9c1e-0000-4000-8000-0000000000c1';
const AGENT = '3f2a9c1e-0000-4000-8000-0000000000a1';
const SHARED_1 = '3f2a9c1e-0000-4000-8000-0000000000b1';
const SHARED_2 = '3f2a9c1e-0000-4000-8000-0000000000b2';
const MUTED = '3f2a9c1e-0000-4000-8000-0000000000d1';

/** DB giả: trả lời theo câu SQL (bảng sẵn sàng, tin còn sống, người giữ quyền, ai tắt thông báo hội thoại). */
function fakeDb(opts: { ready?: boolean; alive?: boolean; holders?: Record<string, string[]>; muted?: string[]; members?: string[] } = {}): ConnectPushDb & { sql: string[] } {
  const sql: string[] = [];
  return {
    sql,
    async query<R>(text: string, values: unknown[] = []) {
      sql.push(text);
      let rows: unknown[] = [];
      if (text.includes('to_regclass')) rows = [{ relation: opts.ready === false ? null : 'connect_schema.conversation_prefs' }];
      else if (text.includes('FROM connect_schema.messages')) rows = [{ n: opts.alive === false ? 0 : 1 }];
      else if (text.includes('FROM connect_schema.participants')) rows = (opts.members ?? []).filter((id) => (values[1] as string[]).includes(id)).map((participant_id) => ({ participant_id }));
      else if (text.includes('core_schema.users')) rows = (opts.holders?.[String(values[0])] ?? []).map((id) => ({ id }));
      else if (text.includes('connect_schema.conversation_prefs')) rows = (opts.muted ?? []).filter((id) => (values[1] as string[]).includes(id)).map((participant_id) => ({ participant_id }));
      return { rows: rows as R[], rowCount: rows.length };
    },
  };
}

function channels() {
  const fcm: Array<{ userIds: readonly string[]; message: { notification: { title: string; body: string }; data: Record<string, string>; tag?: string } }> = [];
  const web: Array<{ userIds: readonly string[]; topic: string; message: Record<string, unknown> }> = [];
  return {
    fcm,
    web,
    dispatcher: new ConnectStaffPushDispatcher({
      fcm: { sendToUsers: async (_db, userIds, message) => (fcm.push({ userIds, message: message as never }), { sent: userIds.length, removed: 0, failed: 0 }) },
      web: { sendToUsers: async (_db, userIds, topic, message) => (web.push({ userIds, topic, message: message as never }), { sent: userIds.length, removed: 0, failed: 0 }) },
    }),
  };
}

const payload = (extra: Record<string, unknown> = {}) => ({
  conversationId: CONV,
  messageId: MSG,
  conversationKind: 'direct',
  conversationTitle: null,
  senderType: 'customer',
  senderId: CUSTOMER,
  senderName: 'Anh Nam',
  excerpt: 'Báo giá giúp em',
  hasAttachments: false,
  customerRecipientIds: [],
  mentionedIds: [],
  staffRecipientIds: [AGENT],
  recipientPermissions: [],
  deepLink: `/connect/${CONV}`,
  ...extra,
});

/** Hợp đồng với ứng dụng nhân viên (đối chiếu `ConnectLink.staffInboxConversationId` / `fromPushData` ở erp-mobile lib/features/connect/domain/connect_links.dart; chỉ đọc). */
const mobileStaffInbox = (data: Record<string, string>) => (data.type.startsWith('connect.inbox.') ? data.conversationId || null : null);
const mobileCustomerLink = (data: Record<string, string>) => data.type.startsWith('connect.') && !data.type.startsWith('connect.inbox.') && !data.type.startsWith('connect.call.');

describe('thông báo đẩy cho NHÂN VIÊN khi khách nhắn (thay chuông)', () => {
  it('khách nhắn: điện thoại (FCM) và trình duyệt (Web Push) của người phụ trách; gói mở tab Khách hàng đúng hội thoại trên app', async () => {
    const c = channels();
    const outcome = await c.dispatcher.handle(fakeDb(), payload());
    expect(outcome).toEqual({ recipients: 1, fcm: 1, webpush: 1 });
    expect(c.fcm[0].userIds).toEqual([AGENT]);
    expect(c.fcm[0].message.notification).toEqual({ title: 'Anh Nam · Khách hàng', body: 'Báo giá giúp em' });
    expect(c.fcm[0].message.data).toMatchObject({ type: CONNECT_STAFF_PUSH_MESSAGE_TYPE, module: 'connect', conversationId: CONV, targetId: CONV, messageId: MSG, deepLink: `/connect/${CONV}`, webLink: `/customers?conversation=${CONV}` });
    expect(c.fcm[0].message.tag).toBe(`ep-chat-x:connect:${CONV}`);
    expect(Buffer.byteLength(c.fcm[0].message.tag ?? '', 'utf8')).toBeLessThanOrEqual(64);
    expect(mobileStaffInbox(c.fcm[0].message.data)).toBe(CONV);
    expect(mobileCustomerLink(c.fcm[0].message.data)).toBe(false);
    expect(c.web[0]).toMatchObject({ userIds: [AGENT], topic: CONV, message: { type: 'chat.message', external: true, conversationId: CONV, url: `/customers?conversation=${CONV}`, tag: `ep-chat-x:connect:${CONV}`, title: 'Anh Nam · Khách hàng' } });
  });

  it('chưa ai phụ trách: người giữ quyền Hộp thư chung nhận; trùng người chỉ một lần', async () => {
    const c = channels();
    const db = fakeDb({ holders: { 'connect.inbox.shared': [SHARED_1, SHARED_2, AGENT] } });
    await c.dispatcher.handle(db, payload({ recipientPermissions: ['connect.inbox.shared'] }));
    expect([...c.fcm[0].userIds].sort()).toEqual([AGENT, SHARED_1, SHARED_2].sort());
  });

  it('người đã tắt thông báo hội thoại không nhận, trừ khi được @nhắc tên', async () => {
    const c = channels();
    await c.dispatcher.handle(fakeDb({ muted: [MUTED] }), payload({ staffRecipientIds: [AGENT, MUTED] }));
    expect(c.fcm[0].userIds).toEqual([AGENT]);
    const d = channels();
    await d.dispatcher.handle(fakeDb({ muted: [MUTED] }), payload({ staffRecipientIds: [AGENT, MUTED], mentionedIds: [MUTED] }));
    expect([...d.fcm[0].userIds].sort()).toEqual([AGENT, MUTED].sort());
  });

  it('nhắc tên: đích danh (không phân biệt hoa thường) hoặc @all; không có ai thì không', () => {
    expect(connectMentions([AGENT.toUpperCase()], AGENT)).toBe(true);
    expect(connectMentions(['00000000-0000-0000-0000-000000000000'], CUSTOMER)).toBe(true);
    expect(connectMentions([SHARED_1], AGENT)).toBe(false);
    expect(connectMentions(undefined, AGENT)).toBe(false);
  });

  it('@all nhắc cả nhóm: người đã tắt thông báo vẫn nhận (như chat nội bộ)', async () => {
    const c = channels();
    await c.dispatcher.handle(fakeDb({ muted: [MUTED], members: [AGENT, MUTED] }), payload({ conversationKind: 'group', conversationTitle: 'Nhóm A', staffRecipientIds: [AGENT, MUTED], mentionedIds: ['00000000-0000-0000-0000-000000000000'] }));
    expect([...c.fcm[0].userIds].sort()).toEqual([AGENT, MUTED].sort());
  });

  it('nhóm khách: tin của ĐỒNG NGHIỆP cũng báo các thành viên khác (như nhóm nội bộ), không báo chính người gửi; người không còn trong nhóm (kể cả người phụ trách) không nhận', async () => {
    const c = channels();
    const raw = payload({ conversationKind: 'group', conversationTitle: 'Đại lý miền Bắc', senderType: 'staff', senderId: SHARED_1, senderName: 'Chị Hoa', staffRecipientIds: [AGENT, SHARED_2, SHARED_1] });
    const outcome = await c.dispatcher.handle(fakeDb({ members: [AGENT, SHARED_1] }), raw);
    expect(outcome.recipients).toBe(1);
    expect(c.fcm[0].userIds).toEqual([AGENT]);
    expect(c.fcm[0].message.notification).toEqual({ title: 'Chị Hoa · Đại lý miền Bắc', body: 'Báo giá giúp em' });
    // Tin của khách trong nhóm: cũng chỉ thành viên đang trong nhóm.
    const d = channels();
    await d.dispatcher.handle(fakeDb({ members: [SHARED_2] }), payload({ conversationKind: 'group', conversationTitle: 'Nhóm', staffRecipientIds: [AGENT, SHARED_2] }));
    expect(d.fcm[0].userIds).toEqual([SHARED_2]);
  });

  it('người tắt thông báo hội thoại: không banner nhưng nhận gói im lặng chỉ đổi số (cùng thẻ của hội thoại khách)', async () => {
    const badges: Array<{ userIds: readonly string[]; conversationId: string; tag: string }> = [];
    const fcm: Array<readonly string[]> = [];
    const dispatcher = new ConnectStaffPushDispatcher({
      fcm: {
        sendToUsers: async (_db, userIds) => (fcm.push(userIds), { sent: userIds.length, removed: 0, failed: 0 }),
        sendBadgeToUsers: async (_db, userIds, conversationId, tag) => (badges.push({ userIds, conversationId, tag }), { sent: userIds.length, removed: 0, failed: 0 }),
      },
    });
    await dispatcher.handle(fakeDb({ muted: [MUTED] }), payload({ staffRecipientIds: [AGENT, MUTED] }));
    expect(fcm).toEqual([[AGENT]]);
    expect(badges).toEqual([{ userIds: [MUTED], conversationId: CONV, tag: `ep-chat-x:connect:${CONV}` }]);
    // Chỉ còn người tắt thông báo: vẫn có gói đổi số, không có banner.
    badges.length = 0;
    fcm.length = 0;
    await dispatcher.handle(fakeDb({ muted: [MUTED] }), payload({ staffRecipientIds: [MUTED] }));
    expect(fcm).toEqual([]);
    expect(badges.map((b) => b.userIds)).toEqual([[MUTED]]);
  });

  it('nhân viên đọc hội thoại khách ở nơi khác: gói "đã đọc" gỡ thông báo cùng thẻ trên điện thoại của chính người đó; khách đọc / thay đổi khác thì không', async () => {
    const reads: Array<{ userId: string; conversationId: string; tag: string }> = [];
    const dispatcher = new ConnectStaffPushDispatcher({
      fcm: {
        sendToUsers: async () => ({ sent: 0, removed: 0, failed: 0 }),
        sendReadToUser: async (_db, userId, conversationId, tag) => (reads.push({ userId, conversationId, tag }), { sent: 1, removed: 0, failed: 0 }),
      },
    });
    expect(await dispatcher.handleRead(fakeDb(), { conversationId: CONV.toUpperCase(), change: 'read', actorType: 'staff', actorId: AGENT })).toBe(1);
    expect(reads).toEqual([{ userId: AGENT, conversationId: CONV, tag: `ep-chat-x:connect:${CONV}` }]);
    expect(await dispatcher.handleRead(fakeDb(), { conversationId: CONV, change: 'read', actorType: 'customer', actorId: CUSTOMER })).toBe(0);
    expect(await dispatcher.handleRead(fakeDb(), { conversationId: CONV, change: 'members', actorType: 'staff', actorId: AGENT })).toBe(0);
    expect(reads).toHaveLength(1);
  });

  it('khách gọi nhỡ: "Cuộc gọi nhỡ từ <khách>", type riêng cho app', async () => {
    const c = channels();
    await c.dispatcher.handle(fakeDb(), payload({ messageKind: 'call', excerpt: 'Cuộc gọi thoại nhỡ' }));
    expect(c.fcm[0].message.notification.title).toBe('Cuộc gọi nhỡ từ Anh Nam');
    expect(c.fcm[0].message.data.type).toBe(CONNECT_STAFF_PUSH_MISSED_CALL_TYPE);
    expect(mobileStaffInbox(c.fcm[0].message.data)).toBe(CONV);
  });

  it('doanh nghiệp bật "Ẩn nội dung trong thông báo đẩy": nhân viên và khách chỉ thấy "Tin nhắn mới từ <tên>"', async () => {
    const c = channels();
    await c.dispatcher.handle(fakeDb(), payload({ excerpt: '', hidePreview: true }));
    expect(c.fcm[0].message.notification).toEqual({ title: 'Tin nhắn mới từ Anh Nam', body: '' });
    const message = parseConnectMessage(payload({ hidePreview: true }))!;
    expect(connectStaffPushText(message)).toEqual({ title: 'Tin nhắn mới từ Anh Nam', body: '' });
    const customer = connectPushText({ ...message, conversationKind: 'group', conversationTitle: 'Nhóm dự án' }, { id: 't', code: 'svn', name: 'SVN' }, { unread: 3 });
    expect(customer).toEqual({ title: 'SVN', body: 'Tin nhắn mới từ Anh Nam (3 tin mới)' });
    expect(connectNoticeText({ conversationId: CONV, kind: 'reminder', actorName: 'A', groupTitle: null, text: 'Gọi lại báo công nợ', customerRecipientIds: [], hidePreview: true }, { id: 't', code: 'svn', name: 'SVN' }).body).toBe('Bạn có thông báo mới');
  });

  it('không báo: tin của nhân viên trong hội thoại 1-1, tin hệ thống, tin đã thu hồi, tenant chưa bật Connect, không ai nhận', async () => {
    for (const [db, raw] of [
      [fakeDb(), payload({ senderType: 'staff', senderId: AGENT, staffRecipientIds: [SHARED_1] })],
      [fakeDb(), payload({ senderType: 'system' })],
      [fakeDb({ alive: false }), payload()],
      [fakeDb({ ready: false }), payload()],
      [fakeDb(), payload({ staffRecipientIds: [] })],
    ] as const) {
      const c = channels();
      expect(await c.dispatcher.handle(db, raw)).toEqual({ recipients: 0, fcm: 0, webpush: 0 });
      expect(c.fcm).toHaveLength(0);
      expect(c.web).toHaveLength(0);
    }
  });

  it('chữ thông báo: nhóm ghi tên nhóm, tệp đính kèm không chữ ghi "Đã gửi tệp đính kèm"', () => {
    const group = parseConnectMessage(payload({ conversationKind: 'group', conversationTitle: 'Đại lý miền Bắc' }));
    expect(group && connectStaffPushText(group).title).toBe('Anh Nam · Đại lý miền Bắc');
    const file = parseConnectMessage(payload({ excerpt: '', hasAttachments: true }));
    expect(file && connectStaffPushText(file).body).toBe('Đã gửi tệp đính kèm');
  });
});
