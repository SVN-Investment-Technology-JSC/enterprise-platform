import { CHAT_EDIT_WINDOW_MINUTES, type ChatMessage } from '@enterprise-platform/contracts-workspace';
import {
  canDeleteChatMessage,
  canEditChatMessage,
  chatEditDeadline,
  chatEditWindowOpen,
  withoutDeletedMessages,
} from './chat-message-rules';

const NOW = Date.parse('2026-12-02T09:00:00.000Z');
const minutesAgo = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
const message = (patch: Partial<ChatMessage> = {}): ChatMessage =>
  ({
    id: 'm1',
    channelId: 'c1',
    body: 'nội dung',
    mentions: [],
    isEdited: false,
    isDeleted: false,
    createdBy: 'u1',
    createdAt: minutesAgo(1),
    updatedAt: minutesAgo(1),
    ...patch,
  }) as ChatMessage;

describe('cửa sổ sửa tin', () => {
  it('còn mở tới đúng CHAT_EDIT_WINDOW_MINUTES kể từ lúc gửi, quá một mili giây là đóng', () => {
    const sent = message({ createdAt: minutesAgo(CHAT_EDIT_WINDOW_MINUTES) });
    expect(chatEditDeadline(sent)).toBe(NOW);
    expect(chatEditWindowOpen(sent, NOW)).toBe(true);
    expect(chatEditWindowOpen(sent, NOW + 1)).toBe(false);
    expect(chatEditWindowOpen(message({ createdAt: minutesAgo(CHAT_EDIT_WINDOW_MINUTES + 1) }), NOW)).toBe(false);
  });
});

describe('ai sửa và xoá được (khớp server: chỉ người gửi)', () => {
  it('người gửi sửa được trong cửa sổ, hết cửa sổ thì không sửa nhưng vẫn xoá được', () => {
    const fresh = message();
    const old = message({ createdAt: minutesAgo(60) });
    expect(canEditChatMessage(fresh, 'u1', NOW)).toBe(true);
    expect(canDeleteChatMessage(fresh, 'u1')).toBe(true);
    expect(canEditChatMessage(old, 'u1', NOW)).toBe(false);
    expect(canDeleteChatMessage(old, 'u1')).toBe(true);
  });

  it('người khác (kể cả quản lý) không sửa, không xoá được tin của người gửi', () => {
    expect(canEditChatMessage(message(), 'u2', NOW)).toBe(false);
    expect(canDeleteChatMessage(message(), 'u2')).toBe(false);
  });

  it('chưa biết người xem thì không có nút nào; tin đã xoá thì không sửa, không xoá nữa', () => {
    expect(canEditChatMessage(message(), undefined, NOW)).toBe(false);
    expect(canDeleteChatMessage(message(), undefined)).toBe(false);
    const gone = message({ isDeleted: true, body: '' });
    expect(canEditChatMessage(gone, 'u1', NOW)).toBe(false);
    expect(canDeleteChatMessage(gone, 'u1')).toBe(false);
  });
});

describe('withoutDeletedMessages', () => {
  it('bỏ tin đã xoá và tin có id trong danh sách vừa xoá tại chỗ, giữ nguyên thứ tự', () => {
    const list = [message({ id: 'a' }), message({ id: 'b', isDeleted: true, body: '' }), message({ id: 'c' }), message({ id: 'd' })];
    expect(withoutDeletedMessages(list).map((m) => m.id)).toEqual(['a', 'c', 'd']);
    expect(withoutDeletedMessages(list, new Set(['c'])).map((m) => m.id)).toEqual(['a', 'd']);
  });
});
