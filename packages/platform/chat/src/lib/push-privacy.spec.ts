import { CHAT_PUSH_HIDE_PREVIEW_FEATURE, parseMessagePayload, parseWorkspacePushPayload, pushMessageFor, workspacePushMessageFor } from '@enterprise-platform/contracts-chat';
import { createPushPrivacy, withHiddenPreview } from './push-privacy.js';

// platform-identity kéo `jose` (chỉ có bản ESM); ở đây chỉ cần chỗ đặt, `limits` được truyền vào.
jest.mock('@enterprise-platform/platform-identity', () => ({ TenantLimitsService: class {} }));

const chatPayload = {
  conversationId: 'c1',
  conversationKind: 'group',
  conversationTitle: 'Phòng Kinh doanh',
  messageId: 'm1',
  actorUserId: 'u1',
  actorName: 'Nguyễn An',
  excerpt: 'Báo giá hợp đồng tháng 12',
  attachmentCount: 0,
  hasImage: false,
  mentionedUserIds: ['u2'],
  recipientUserIds: ['u2'],
};

describe('ẩn nội dung trong thông báo đẩy', () => {
  it('chat nội bộ: bật thì chỉ "Tin nhắn mới từ <tên>", không nơi gửi, không đoạn trích; tắt thì như cũ', () => {
    const normal = pushMessageFor(parseMessagePayload(chatPayload)!, 'u2');
    expect(normal.body).toBe('Báo giá hợp đồng tháng 12');
    const hidden = pushMessageFor(parseMessagePayload(withHiddenPreview(chatPayload))!, 'u2');
    expect(hidden).toMatchObject({ title: 'Tin nhắn mới từ Nguyễn An', body: '', conversationId: 'c1' });
    expect(JSON.stringify(hidden)).not.toMatch(/Báo giá|Kinh doanh|nhắc/);
  });

  it('chat công việc: bật thì chỉ "Tin nhắn mới từ <tên>"', () => {
    const raw = { messageId: 'm1', threadId: 't1', entityId: 'w1', entityType: 'work_item', entityLabel: 'CV-01 Lắp đặt', actorUserId: 'u1', excerpt: 'Đã lắp xong tủ điện', recipientUserIds: ['u2'] };
    const hidden = workspacePushMessageFor(parseWorkspacePushPayload('workspace.chat.message.created', withHiddenPreview(raw))!, 'Trần Bình');
    expect(hidden).toMatchObject({ title: 'Tin nhắn mới từ Trần Bình', body: '' });
    expect(JSON.stringify(hidden)).not.toMatch(/tủ điện|Lắp đặt/);
  });

  it('đọc tính năng theo doanh nghiệp, giữ 60 giây, lỗi thì dùng kết quả cũ hoặc coi như tắt', async () => {
    let at = 0;
    let enabled = true;
    let fail = false;
    let calls = 0;
    const limits = {
      limits: async () => {
        calls += 1;
        if (fail) throw new Error('db');
        return { features: [{ featureKey: CHAT_PUSH_HIDE_PREVIEW_FEATURE, enabled }] } as never;
      },
    };
    const privacy = createPushPrivacy({} as never, { limits, now: () => at });
    expect(await privacy.hidePreview('t1')).toBe(true);
    enabled = false;
    at = 30_000;
    expect(await privacy.hidePreview('t1')).toBe(true);
    expect(calls).toBe(1);
    at = 61_000;
    expect(await privacy.hidePreview('t1')).toBe(false);
    fail = true;
    at = 200_000;
    expect(await privacy.hidePreview('t1')).toBe(false);
    expect(await privacy.hidePreview('t2')).toBe(false);
  });
});
