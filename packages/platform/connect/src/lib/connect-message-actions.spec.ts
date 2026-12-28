import { DEFAULT_CONNECT_MESSAGE_SETTINGS } from '@enterprise-platform/contracts-connect';
import { BadRequestException, ForbiddenException, HttpException, ServiceUnavailableException } from '@nestjs/common';
import type { ConnectChat, Viewer } from './connect-chat.service.js';
import type { ConnectDatabases } from './connect-deps.js';
import { mergeMessageSettings, MessageActionsSchema, notHiddenSql } from './connect-message-actions.store.js';
import { cleanQuickReplyInput, ConnectMessageActions, searchPattern, VN_ACCENTED, VN_PLAIN, type StaffMessageContext } from './connect-message-actions.service.js';
import { MemoryRateStore } from './connect-rate-limiter.js';

const customer: Viewer = { type: 'customer', id: '11111111-1111-4111-8111-111111111111', name: 'Anh Nam' };
const staff: Viewer = { type: 'staff', id: '22222222-2222-4222-8222-222222222222', name: 'Lan' };
const ctx = (over: Partial<StaffMessageContext> = {}): StaffMessageContext => ({ tenantId: 't1', viewer: staff, canConfigure: false, canManageShared: false, canRecallLate: false, ...over });

describe('tìm không dấu', () => {
  it('bảng bỏ dấu SQL: mỗi ký tự có dấu (thường và HOA) ứng đúng một ký tự không dấu', () => {
    expect([...VN_ACCENTED]).toHaveLength([...VN_PLAIN].length);
    expect(VN_ACCENTED).toContain('ạ');
    expect(VN_ACCENTED).toContain('Ữ');
    expect(VN_PLAIN[[...VN_ACCENTED].indexOf('Đ')]).toBe('d');
    expect(VN_PLAIN[[...VN_ACCENTED].indexOf('ợ')]).toBe('o');
    expect(VN_ACCENTED).not.toMatch(/'/);
  });
  it('mẫu LIKE: bỏ dấu, gọn khoảng trắng, thoát % _ \\; ngắn hơn 2 ký tự thì không tìm', () => {
    expect(searchPattern('  Báo   GIÁ ')).toBe('%bao gia%');
    expect(searchPattern('50%_x\\')).toBe('%50\\%\\_x\\\\%');
    expect(searchPattern('a')).toBeNull();
    expect(searchPattern(undefined)).toBeNull();
    expect(searchPattern('x'.repeat(500))?.length).toBe(102);
  });
});

describe('lọc tin "Xoá với tôi" trong SQL', () => {
  it('DB chưa có bảng thì không thêm điều kiện; có bảng thì loại tin của đúng người xem', () => {
    expect(notHiddenSql(false, 'm', '$1', '$2')).toBe('');
    expect(notHiddenSql(true, 'm', '$1', '$2')).toBe(' AND NOT EXISTS (SELECT 1 FROM connect_schema.message_hides mh WHERE mh.message_id = m.id AND mh.participant_type = $1 AND mh.participant_id = $2)');
  });
  it('nhớ "đã có bảng" theo tenant, chưa có thì hỏi lại sau', async () => {
    const schema = new MessageActionsSchema();
    const db = { query: jest.fn().mockResolvedValueOnce({ rows: [{ ready: false }] }).mockResolvedValue({ rows: [{ ready: true }] }) };
    expect(await schema.ready('t1', db as never)).toBe(false);
    expect(await schema.ready('t1', db as never)).toBe(false);
    expect(db.query).toHaveBeenCalledTimes(1);
    expect(await schema.ready('t2', db as never)).toBe(true);
    expect(await schema.ready('t2', db as never)).toBe(true);
    expect(db.query).toHaveBeenCalledTimes(2);
  });
});

describe('cấu hình tin nhắn theo công ty', () => {
  it('giữ giá trị cũ khi vắng, nhận số trong khoảng, báo trường sai', () => {
    const merged = mergeMessageSettings(DEFAULT_CONNECT_MESSAGE_SETTINGS, { recallWindowMinutes: 30, savedMessagesMax: '500' });
    expect(merged).toEqual({ settings: { ...DEFAULT_CONNECT_MESSAGE_SETTINGS, recallWindowMinutes: 30, savedMessagesMax: 500 }, invalid: [] });
    expect(mergeMessageSettings(DEFAULT_CONNECT_MESSAGE_SETTINGS, { recallWindowMinutes: -1, quickReplyPersonalMax: 1.5, quickReplySharedMax: 'abc', savedMessagesMax: 1 }).invalid).toEqual([
      'recallWindowMinutes', 'quickReplyPersonalMax', 'quickReplySharedMax', 'savedMessagesMax',
    ]);
    expect(mergeMessageSettings(DEFAULT_CONNECT_MESSAGE_SETTINGS, { recallWindowMinutes: 0 }).settings.recallWindowMinutes).toBe(0);
  });
});

describe('đầu vào mẫu trả lời nhanh', () => {
  it('bắt buộc tên và nội dung khi tạo; chuẩn hoá từ gõ tắt', () => {
    expect(cleanQuickReplyInput({ title: '  Chào  khách ', body: ' Chào {ten_khach} ', shortcut: '/Chào' }, false)).toEqual({ title: 'Chào khách', body: 'Chào {ten_khach}', shortcut: 'chao' });
    expect(() => cleanQuickReplyInput({ title: '', body: 'x' }, false)).toThrow(BadRequestException);
    expect(() => cleanQuickReplyInput({ title: 'x', body: '   ' }, false)).toThrow(BadRequestException);
    expect(() => cleanQuickReplyInput({ title: 'x', body: 'y'.repeat(2001) }, false)).toThrow('tối đa 2000');
    expect(() => cleanQuickReplyInput({ title: 'x', body: 'y', shortcut: 5 as never }, false)).toThrow(BadRequestException);
  });
  it('sửa một phần: chỉ trường được gửi', () => {
    expect(cleanQuickReplyInput({ shortcut: null }, true)).toEqual({ shortcut: null });
    expect(cleanQuickReplyInput({ title: 'Mới' }, true)).toEqual({ title: 'Mới' });
  });
});

describe('ConnectMessageActions: quyền và giới hạn trước khi chạm dữ liệu', () => {
  const databases = { pool: jest.fn(), transaction: jest.fn() } as unknown as jest.Mocked<ConnectDatabases>;
  const chat = { actionsSchema: { ready: jest.fn().mockResolvedValue(true) }, access: jest.fn() } as unknown as ConnectChat;
  beforeEach(() => jest.clearAllMocks());

  it('mẫu dùng chung cần quyền quản lý mẫu', async () => {
    const actions = new ConnectMessageActions(databases, chat);
    await expect(actions.createQuickReply(ctx(), { title: 'A', body: 'B', shared: true })).rejects.toBeInstanceOf(ForbiddenException);
    expect(databases.transaction).not.toHaveBeenCalled();
  });

  it('chỉ quản trị đổi được cấu hình tin nhắn', async () => {
    const actions = new ConnectMessageActions(databases, chat);
    await expect(actions.updateSettings(ctx(), { recallWindowMinutes: 30 })).rejects.toBeInstanceOf(ForbiddenException);
    expect(databases.transaction).not.toHaveBeenCalled();
  });

  it('khách thao tác quá nhanh bị 429 (theo tenant + người)', async () => {
    const rates = new MemoryRateStore();
    const actions = new ConnectMessageActions(databases, chat, rates, { action: { limit: 2, windowSeconds: 60 }, search: { limit: 1, windowSeconds: 60 }, template: { limit: 1, windowSeconds: 60 } });
    (databases.transaction as jest.Mock).mockResolvedValue(undefined);
    await actions.hide('t1', customer, 'x');
    await actions.hide('t1', customer, 'x');
    await expect(actions.hide('t1', customer, 'x')).rejects.toBeInstanceOf(HttpException);
    // Người khác, tenant khác: bộ đếm riêng.
    await expect(actions.hide('t2', customer, 'x')).resolves.toBeUndefined();
  });

  it('tìm quá ngắn hoặc không có hội thoại thì không truy vấn', async () => {
    const actions = new ConnectMessageActions(databases, chat);
    expect(await actions.search('t1', customer, ['c1'], { q: 'a' })).toEqual({ hits: [], hasMore: false, nextBefore: null });
    expect(await actions.search('t1', customer, [], { q: 'báo giá' })).toEqual({ hits: [], hasMore: false, nextBefore: null });
    expect(databases.pool).not.toHaveBeenCalled();
  });

  it('DB chưa chạy 0074: danh sách tin đã lưu và mẫu trả lời rỗng, thao tác ghi báo 503', async () => {
    const notReady = { actionsSchema: { ready: jest.fn().mockResolvedValue(false) }, access: jest.fn() } as unknown as ConnectChat;
    const db = { query: jest.fn() };
    (databases.pool as jest.Mock).mockResolvedValue(db);
    (databases.transaction as jest.Mock).mockImplementation(async (_tenant: string, work: (client: unknown) => Promise<unknown>) => work(db));
    const actions = new ConnectMessageActions(databases, notReady);
    expect(await actions.savedPage('t1', customer, {})).toEqual({ items: [], hasMore: false, nextBefore: null });
    expect(await actions.quickReplies(ctx({ canManageShared: true }))).toEqual({ items: [], canManageShared: true });
    await expect(actions.save('t1', customer, '33333333-3333-4333-8333-333333333333', true)).rejects.toBeInstanceOf(ServiceUnavailableException);
    await expect(actions.hide('t1', customer, '33333333-3333-4333-8333-333333333333')).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(db.query).not.toHaveBeenCalled();
  });
});
