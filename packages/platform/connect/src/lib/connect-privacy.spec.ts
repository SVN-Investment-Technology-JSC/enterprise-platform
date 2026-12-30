import { CONNECT_AUTO_DELETED_TEXT, CONNECT_DEFAULT_ACCOUNT_PRIVACY } from '@enterprise-platform/contracts-connect';
import { ConnectChat } from './connect-chat.service.js';
import { ConnectCustomerService } from './connect-customer.service.js';
import { ConnectCustomerSettingsService } from './connect-customer-settings.service.js';
import type { ConnectDatabases } from './connect-deps.js';
import { buildConversationExport, exportFileName, exportText, renderConversationPdf } from './connect-export.js';
import { ConnectMessaging } from './connect-messaging.js';
import { ConnectPrivacy, liveMessageSql } from './connect-privacy.js';
import { MemoryRateStore } from './connect-rate-limiter.js';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const TENANT = uuid(1);
const CUSTOMER = uuid(2);
const OTHER = uuid(3);
const STAFF = uuid(4);
const CONV = uuid(10);

type Rule = [RegExp, (params: readonly unknown[]) => readonly unknown[]];

/** CSDL giả theo mẫu câu SQL: câu không khớp trả rỗng; ghi lại mọi câu đã chạy để kiểm điều kiện lọc. */
function fakeDb(rules: Rule[]) {
  const calls: Array<{ sql: string; params: readonly unknown[] }> = [];
  const db = {
    query: async (sql: string, params: readonly unknown[] = []) => {
      calls.push({ sql, params });
      for (const [re, rows] of rules) if (re.test(sql)) return { rows: rows(params), rowCount: rows(params).length };
      return { rows: [], rowCount: 0 };
    },
  };
  const databases: ConnectDatabases = { pool: async () => db as never, transaction: async (_t, work) => work(db as never) };
  return { db, databases, calls };
}

const columnsRule = (ready: { privacy: boolean; expires: boolean; switches?: boolean }): Rule => [/information_schema\.columns/, () => [{ privacy: ready.privacy, expires: ready.expires, switches: ready.switches ?? ready.expires }]];
const privacyRule = (byId: Record<string, unknown>): Rule => [/to_jsonb\(a\)->'privacy'/, (params) => ((params[0] as string[]) ?? []).filter((id) => id in byId).map((id) => ({ id, privacy: byId[id] }))];

describe('Quyền riêng tư của khách: đọc từ CSDL, chịu được thiếu cột', () => {
  it('điều kiện "tin còn hiệu lực": DB chưa có cột expires_at thì luôn đúng', () => {
    expect(liveMessageSql('m', { expires: true })).toBe('(m.expires_at IS NULL OR m.expires_at > now())');
    expect(liveMessageSql('m', { expires: false })).toBe('true');
  });

  it('thiếu cột privacy (chưa chạy 0072): mọi khách dùng mặc định, không đọc bảng tài khoản', async () => {
    const { databases, db, calls } = fakeDb([columnsRule({ privacy: false, expires: false })]);
    const privacy = new ConnectPrivacy(databases);
    const map = await privacy.of(TENANT, db as never, [CUSTOMER, OTHER]);
    expect(map.get(CUSTOMER)).toEqual(CONNECT_DEFAULT_ACCOUNT_PRIVACY);
    expect(calls.some((c) => /to_jsonb\(a\)/.test(c.sql))).toBe(false);
    expect(await privacy.tenantSwitches(TENANT, db as never)).toEqual({ autoDeleteAllowed: true, exportAllowed: true });
  });

  it('có cột: chuẩn hoá giá trị lạ về mặc định; khách không có dòng dùng mặc định; kiểm cột chỉ một lần khi đã đủ', async () => {
    const { databases, db, calls } = fakeDb([columnsRule({ privacy: true, expires: true }), privacyRule({ [CUSTOMER]: { readReceipts: false, historyRetention: '3m', autoDelete: 'mãi', typingIndicator: 'x' } })]);
    const privacy = new ConnectPrivacy(databases);
    const map = await privacy.of(TENANT, db as never, [CUSTOMER, OTHER]);
    expect(map.get(CUSTOMER)).toMatchObject({ readReceipts: false, historyRetention: '3m', autoDelete: 'off', typingIndicator: true });
    expect(map.get(OTHER)).toEqual(CONNECT_DEFAULT_ACCOUNT_PRIVACY);
    await privacy.of(TENANT, db as never, [CUSTOMER]);
    expect(calls.filter((c) => /information_schema/.test(c.sql))).toHaveLength(1);
  });

  it('mốc lưu lịch sử chỉ áp cho người xem là khách', async () => {
    const { databases, db } = fakeDb([columnsRule({ privacy: true, expires: true }), privacyRule({ [CUSTOMER]: { historyRetention: '1m' } })]);
    const privacy = new ConnectPrivacy(databases);
    const now = new Date('2026-12-23T10:00:00Z');
    expect((await privacy.cutoffFor(TENANT, db as never, { type: 'customer', id: CUSTOMER }, now))?.toISOString()).toBe('2026-11-23T10:00:00.000Z');
    expect(await privacy.cutoffFor(TENANT, db as never, { type: 'staff', id: CUSTOMER }, now)).toBeNull();
  });
});

/** Một tin thô của bảng messages (cột theo MESSAGE_COLUMNS). */
const message = (over: Record<string, unknown>) => ({
  id: uuid(100), seq: '1', conversation_id: CONV, sender_type: 'customer', sender_id: CUSTOMER, sender_name: 'Anh Nam', body: 'Số tài khoản 0123', created_at: new Date('2026-12-20T09:00:00Z'),
  deleted_at: null, kind: 'text', reply_to_id: null, mentions: [], system_event: null, edited_at: null, updated_at: new Date('2026-12-20T09:00:00Z'), sticker_id: null, location_meta: null, call_meta: null, ...over,
});

const chatWith = (databases: ConnectDatabases) => new ConnectChat(databases, new ConnectMessaging(databases), { createDownloadUrl: async () => 'u', deleteObjects: async () => undefined } as never, async () => 'Công ty A');

describe('Tin tự xoá: DTO không lộ nội dung khi đã hết hạn', () => {
  it('tin quá hạn: "Tin đã tự xoá", không nội dung/tệp/cảm xúc/nhắc tên; tin còn hạn mang expiresAt; trích dẫn tin đã tự xoá như đã thu hồi', async () => {
    const gone = message({ id: uuid(101), mentions: [STAFF] });
    const alive = message({ id: uuid(102), body: 'Còn hạn' });
    const reply = message({ id: uuid(103), sender_type: 'staff', sender_id: STAFF, sender_name: 'Chị Lan', body: 'Dạ', reply_to_id: uuid(101) });
    const past = new Date(Date.now() - 60_000);
    const future = new Date(Date.now() + 3_600_000);
    const { databases } = fakeDb([
      columnsRule({ privacy: true, expires: true }),
      [/FROM connect_schema\.message_reactions/, () => [{ message_id: uuid(101), participant_id: STAFF, reaction: 'like' }]],
      [/FROM connect_schema\.messages m WHERE m\.id = ANY/, () => [gone]],
      [/FROM connect_schema\.attachments/, () => [{ id: uuid(200), message_id: uuid(101), file_name: 'hoa-don.pdf', content_type: 'application/pdf', size_bytes: '10', is_image: false }]],
      [/SELECT id, expires_at FROM connect_schema\.messages/, () => [{ id: uuid(101), expires_at: past }, { id: uuid(102), expires_at: future }]],
    ]);
    const views = await chatWith(databases).messageViews(TENANT, { type: 'staff', id: STAFF, name: 'Chị Lan' }, [gone, alive, reply] as never);
    expect(views[0]).toMatchObject({ body: CONNECT_AUTO_DELETED_TEXT, autoDeleted: true, attachments: [], reactions: [], mentions: [], replyTo: null, isDeleted: false });
    expect(JSON.stringify(views[0])).not.toContain('0123');
    expect(JSON.stringify(views[0])).not.toContain('hoa-don');
    expect(views[1]).toMatchObject({ body: 'Còn hạn', expiresAt: future.toISOString() });
    expect(views[1].autoDeleted).toBeUndefined();
    expect(views[2].replyTo).toMatchObject({ isDeleted: true, excerpt: '' });
  });

  it('DB chưa có cột expires_at: không hỏi hạn, DTO như cũ', async () => {
    const { databases, calls } = fakeDb([columnsRule({ privacy: false, expires: false })]);
    const views = await chatWith(databases).messageViews(TENANT, { type: 'customer', id: CUSTOMER, name: 'Anh Nam' }, [message({})] as never);
    expect(views[0].body).toBe('Số tài khoản 0123');
    expect(calls.some((c) => /expires_at FROM/.test(c.sql))).toBe(false);
  });
});

describe('Trang tin: lọc theo quyền riêng tư', () => {
  const conversationRow = { id: CONV, kind: 'group', title: 'Nhóm', customer_id: null, status: 'open', assigned_user_id: null, last_message_at: null, last_message_preview: null, created_at: new Date(), group_settings: {}, avatar_version: null, dissolved_at: null, peer_staff_id: null };
  const participants = [
    { participant_type: 'customer', participant_id: CUSTOMER, role: 'member', display_name: 'Anh Nam' },
    { participant_type: 'customer', participant_id: OTHER, role: 'member', display_name: 'Chị Hoa' },
    { participant_type: 'staff', participant_id: STAFF, role: 'owner', display_name: null },
  ];
  const rules = (privacy: Record<string, unknown>): Rule[] => [
    columnsRule({ privacy: true, expires: true }),
    privacyRule(privacy),
    [/FROM connect_schema\.conversations c WHERE c\.id = \$1/, () => [conversationRow]],
    [/FROM connect_schema\.participants p LEFT JOIN connect_schema\.customer_accounts a ON p\.participant_type = 'customer' AND a\.id = p\.participant_id\s+WHERE p\.conversation_id = \$1/, () => participants],
    [/FROM connect_schema\.reads WHERE conversation_id = \$1/, () => participants.map((p) => ({ participant_id: p.participant_id, participant_type: p.participant_type, last_read_seq: '5', updated_at: new Date('2026-12-20T10:00:00Z'), delivered_at: new Date('2026-12-20T10:00:00Z') }))],
  ];

  it('khách tắt "Đã xem": người khác (khách và nhân viên) không thấy lastReadAt của khách đó, vẫn thấy "Đã nhận"', async () => {
    const { databases } = fakeDb(rules({ [OTHER]: { readReceipts: false } }));
    const staffPage = await chatWith(databases).page(TENANT, { type: 'staff', id: STAFF, name: 'Chị Lan', groupAdmin: true }, CONV, {});
    const other = staffPage.members.find((m) => m.userId === OTHER);
    expect(other?.lastReadAt).toBeNull();
    expect(other?.lastDeliveredAt).toBe('2026-12-20T10:00:00.000Z');
    expect(staffPage.members.find((m) => m.userId === CUSTOMER)?.lastReadAt).toBe('2026-12-20T10:00:00.000Z');
  });

  it('nhân viên có quyền quản lý nhóm nhưng không ở trong nhóm: không mở được nhóm khách', async () => {
    const { databases } = fakeDb(rules({}));
    await expect(chatWith(databases).page(TENANT, { type: 'staff', id: '99999999-9999-4999-8999-999999999999', name: 'Ban lãnh đạo', groupAdmin: true }, CONV, {})).rejects.toThrow('Không tìm thấy hội thoại.');
  });

  it('khách xem: tin ngoài mốc "Lưu lịch sử chat" và tin đã tự xoá bị bỏ ngay trong câu truy vấn trang tin', async () => {
    const { databases, calls } = fakeDb(rules({ [CUSTOMER]: { historyRetention: '6m' } }));
    await chatWith(databases).page(TENANT, { type: 'customer', id: CUSTOMER, name: 'Anh Nam' }, CONV, {});
    const pageQuery = calls.find((c) => /ORDER BY seq DESC LIMIT \$3/.test(c.sql));
    expect(pageQuery?.sql).toContain('expires_at IS NULL OR expires_at > now()');
    expect(pageQuery?.params[4]).toBeInstanceOf(Date);
    const cutoff = pageQuery?.params[4] as Date;
    expect(Math.abs(Date.now() - cutoff.getTime() - 183 * 86_400_000)).toBeLessThan(5 * 86_400_000);
  });

  it('nhân viên xem: không lọc tin tự xoá trong trang (thấy dòng giữ chỗ), không áp mốc của khách', async () => {
    const { databases, calls } = fakeDb(rules({ [CUSTOMER]: { historyRetention: '6m' } }));
    await chatWith(databases).page(TENANT, { type: 'staff', id: STAFF, name: 'Chị Lan', groupAdmin: true }, CONV, {});
    const pageQuery = calls.find((c) => /ORDER BY seq DESC LIMIT \$3/.test(c.sql));
    expect(pageQuery?.sql).not.toContain('expires_at');
    expect(pageQuery?.params[4]).toBeNull();
  });
});

describe('"Đang nhập" của khách', () => {
  it('khách tắt "Hiện trạng thái đang nhập": không ai nhận tín hiệu', async () => {
    const conversationRow = { id: CONV, kind: 'direct', dissolved_at: null, assigned_user_id: STAFF };
    const base: Rule[] = [
      columnsRule({ privacy: true, expires: true }),
      [/FROM connect_schema\.conversations c WHERE c\.id = \$1/, () => [conversationRow]],
      [/SELECT 1 FROM connect_schema\.participants/, () => [{}]],
      [/FROM connect_schema\.participants p LEFT JOIN/, () => [{ participant_type: 'customer', participant_id: CUSTOMER, role: 'member', display_name: 'A' }, { participant_type: 'staff', participant_id: STAFF, role: 'member', display_name: null }]],
    ];
    const off = fakeDb([...base, privacyRule({ [CUSTOMER]: { typingIndicator: false } })]);
    const on = fakeDb([...base, privacyRule({ [CUSTOMER]: { typingIndicator: true } })]);
    const service = (databases: ConnectDatabases) => new ConnectCustomerService(databases, {} as never, chatWith(databases), {} as never, {} as never);
    expect(await service(off.databases).typingRecipients(TENANT, CUSTOMER, CONV)).toEqual({ customers: [], staffUserIds: [] });
    expect(await service(on.databases).typingRecipients(TENANT, CUSTOMER, CONV)).toEqual({ customers: [], staffUserIds: [STAFF] });
  });
});

describe('Cài đặt của khách ở phía doanh nghiệp', () => {
  const principal = { kind: 'customer' as const, tenantId: TENANT, accountId: CUSTOMER, sessionId: uuid(9), displayName: 'Anh Nam' };

  it('PUT me/privacy: giá trị sai kiểu → 400; DB chưa có cột → 503; doanh nghiệp tắt tự xoá → 403; hợp lệ thì ghi và ghi nhật ký', async () => {
    const ready = fakeDb([columnsRule({ privacy: true, expires: true }), privacyRule({ [CUSTOMER]: {} }), [/customer_auto_delete_allowed AS auto_delete/, () => [{ auto_delete: false, export_allowed: true }]]]);
    const settings = new ConnectCustomerSettingsService(ready.databases, chatWith(ready.databases), { conversationIds: async () => [] }, null);
    await expect(settings.updatePrivacy(principal, { readReceipts: 'không' })).rejects.toMatchObject({ status: 400 });
    await expect(settings.updatePrivacy(principal, { autoDelete: '7d' })).rejects.toMatchObject({ status: 403 });
    const saved = await settings.updatePrivacy(principal, { readReceipts: false, historyRetention: '1y' });
    expect(saved.privacy).toMatchObject({ readReceipts: false, historyRetention: '1y', autoDelete: 'off' });
    const write = ready.calls.find((c) => /SET privacy = \$2::jsonb/.test(c.sql));
    expect(JSON.parse(write?.params[1] as string)).toMatchObject({ readReceipts: false, historyRetention: '1y' });
    expect(ready.calls.some((c) => /INSERT INTO connect_schema\.audit_logs/.test(c.sql) && String(c.params[2]) === 'customer.privacy')).toBe(true);

    const missing = fakeDb([columnsRule({ privacy: false, expires: false })]);
    const old = new ConnectCustomerSettingsService(missing.databases, chatWith(missing.databases), { conversationIds: async () => [] }, null);
    await expect(old.updatePrivacy(principal, { readReceipts: false })).rejects.toMatchObject({ status: 503 });
    expect((await old.privacyState(principal)).ready).toBe(false);
  });

  it('giới hạn tốc độ: quá số lần thì 429', async () => {
    const ready = fakeDb([columnsRule({ privacy: true, expires: true }), privacyRule({ [CUSTOMER]: {} })]);
    const rates = new MemoryRateStore();
    const settings = new ConnectCustomerSettingsService(ready.databases, chatWith(ready.databases), { conversationIds: async () => [] }, rates, {
      privacy: { limit: 1, windowSeconds: 60 }, export: { limit: 1, windowSeconds: 60 }, clearAll: { limit: 1, windowSeconds: 60 },
    });
    await settings.updatePrivacy(principal, { readReceipts: false });
    await expect(settings.updatePrivacy(principal, { readReceipts: true })).rejects.toMatchObject({ status: 429 });
  });

  it('xoá toàn bộ: xoá lịch sử + ẩn từng cuộc của CHÍNH khách, trả số cuộc', async () => {
    const ready = fakeDb([columnsRule({ privacy: true, expires: true })]);
    const chat = chatWith(ready.databases);
    const cleared: string[] = [];
    chat.clear = async (_t, viewer, id, hide) => {
      expect(viewer).toMatchObject({ type: 'customer', id: CUSTOMER });
      expect(hide).toBe(true);
      cleared.push(id);
    };
    const settings = new ConnectCustomerSettingsService(ready.databases, chat, { conversationIds: async () => [uuid(11), uuid(12)] }, null);
    expect(await settings.clearAll(principal)).toEqual({ count: 2 });
    expect(cleared).toEqual([uuid(11), uuid(12)]);
  });
});

describe('Xuất cuộc trò chuyện (PDF)', () => {
  const rows = [
    { id: uuid(1), sender_type: 'staff' as const, sender_id: STAFF, sender_name: 'Chị Lan', body: 'Đơn SO-1042 đã xuất kho 👍', kind: 'text', created_at: new Date('2026-12-20T02:00:00Z'), deleted_at: null },
    { id: uuid(2), sender_type: 'customer' as const, sender_id: CUSTOMER, sender_name: 'Anh Nam', body: 'Cảm ơn, cho mình xin hoá đơn VAT', kind: 'text', created_at: new Date('2026-12-20T02:05:00Z'), deleted_at: null },
    { id: uuid(3), sender_type: 'staff' as const, sender_id: STAFF, sender_name: 'Chị Lan', body: 'bí mật', kind: 'text', created_at: new Date('2026-12-21T02:05:00Z'), deleted_at: new Date() },
    { id: uuid(4), sender_type: 'system' as const, sender_id: null, sender_name: '', body: 'Chị Lan đã thêm Anh Nam vào nhóm', kind: 'system', created_at: new Date('2026-12-21T03:00:00Z'), deleted_at: null },
  ];

  it('mô hình xuất chỉ có trường dành cho khách (không phụ trách, nhãn, ghi chú, số điện thoại, mã lưu trữ); tin thu hồi không lộ nội dung', () => {
    const model = buildConversationExport({ tenantName: 'ABC Logistics', title: 'ABC Logistics', customerId: CUSTOMER, customerName: 'Anh Nam', rows, files: new Map([[uuid(2), ['HoaDon_2210.pdf']]]), since: null, truncated: false, now: new Date('2026-12-23T00:00:00Z') });
    expect(Object.keys(model).sort()).toEqual(['customerName', 'exportedAt', 'lines', 'since', 'tenantName', 'title', 'truncated']);
    for (const line of model.lines) expect(Object.keys(line).sort()).toEqual(['at', 'files', 'kind', 'mine', 'sender', 'text']);
    expect(model.lines[1]).toMatchObject({ mine: true, sender: 'Anh Nam (bạn)', files: ['HoaDon_2210.pdf'] });
    expect(model.lines[2]).toMatchObject({ kind: 'deleted', text: 'Tin nhắn đã được thu hồi' });
    expect(JSON.stringify(model)).not.toContain('bí mật');
    expect(model.lines[3]).toMatchObject({ kind: 'system', sender: 'ABC Logistics' });
  });

  it('bỏ biểu tượng cảm xúc (font nhúng không có), tên tệp không dấu kèm ngày', () => {
    expect(exportText('Đã xuất kho 👍')).toBe('Đã xuất kho');
    expect(exportText('👍')).toBe('(biểu tượng cảm xúc)');
    expect(exportFileName('Kế toán – Công nợ', new Date('2026-12-23T00:00:00Z'))).toBe('tro-chuyen-ke-toan-cong-no-20261223.pdf');
  });

  it('dựng được PDF thật có chữ tiếng Việt', async () => {
    const model = buildConversationExport({ tenantName: 'ABC Logistics', title: 'Kênh chính', customerId: CUSTOMER, customerName: 'Anh Nam', rows, files: new Map(), since: new Date('2026-06-23T00:00:00Z'), truncated: true });
    const pdf = await renderConversationPdf(model);
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pdf.length).toBeGreaterThan(5_000);
  }, 30_000);
});
