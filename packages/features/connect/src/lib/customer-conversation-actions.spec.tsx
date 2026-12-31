/** @jest-environment jsdom */
import { customerConversationMenu, shownTitle } from './customer-conversation-actions';
import { readTypingSignal } from './connect-realtime';

jest.mock('./connect-api', () => ({ customerApi: {} }));
jest.mock('socket.io-client', () => ({ io: jest.fn() }));

const base = { id: 'c1', kind: 'direct', title: null, alias: null, muted: false, mutedUntil: null, pinnedAt: null, markedUnread: false, unreadCount: 0, myRole: 'member', dissolvedAt: null } as never;
const handlers = () => ({ onPrefs: jest.fn(), onMarkRead: jest.fn(), onRename: jest.fn(), onConfirm: jest.fn() });
const labels = (items: ReturnType<typeof customerConversationMenu>) => items.map((item) => item.label);

describe('Menu cuộc trò chuyện của khách', () => {
  it('1-1: mục của chat nội bộ + xoá lịch sử/xoá hội thoại; đang tắt thì "Bật thông báo" kèm hạn', () => {
    const h = handlers();
    const items = customerConversationMenu(base, h);
    expect(labels(items)).toEqual(['Ghim hội thoại', 'Đánh dấu chưa đọc', 'Đổi tên gợi nhớ', 'Tắt thông báo', 'Ẩn trò chuyện', 'Xoá lịch sử trò chuyện', 'Xoá hội thoại']);
    items.find((item) => item.id === 'hide')?.onSelect?.();
    expect(h.onPrefs).toHaveBeenCalledWith({ hidden: true });
    items.find((item) => item.id === 'unread')?.onSelect?.();
    expect(h.onPrefs).toHaveBeenCalledWith({ markedUnread: true });
    items.find((item) => item.id === 'mute')?.children?.find((child) => child.id === 'mute-forever')?.onSelect?.();
    expect(h.onPrefs).toHaveBeenCalledWith({ muted: true, mutedUntil: null });
    items.find((item) => item.id === 'delete')?.onSelect?.();
    expect(h.onConfirm).toHaveBeenCalledWith('delete');

    const now = new Date('2026-12-23T08:00:00');
    const muted = customerConversationMenu({ ...(base as object), muted: true, mutedUntil: new Date('2026-12-23T09:30:00').toISOString(), unreadCount: 3 } as never, h, now);
    expect(muted.find((item) => item.id === 'unmute')).toMatchObject({ label: 'Bật thông báo', note: 'đến 09:30' });
    expect(muted.find((item) => item.id === 'unread')?.label).toBe('Đánh dấu đã đọc');
  });

  it('nhóm (đúng thứ tự chuẩn mục 4): không có tên gợi nhớ; Đổi tên nhóm khi được đổi; Rời nhóm cho thành viên, Giải tán chỉ trưởng nhóm, Xoá hội thoại cuối; nhóm đã giải tán thì không còn các mục này', () => {
    const group = { ...(base as object), kind: 'group', title: 'Nhóm A', groupSettings: { membersEditInfo: false } };
    expect(labels(customerConversationMenu(group as never, handlers()))).toEqual(['Ghim hội thoại', 'Đánh dấu chưa đọc', 'Tắt thông báo', 'Ẩn trò chuyện', 'Xoá lịch sử trò chuyện', 'Rời nhóm', 'Xoá hội thoại']);
    expect(labels(customerConversationMenu({ ...group, myRole: 'owner' } as never, { ...handlers(), onRenameGroup: jest.fn() }))).toEqual([
      'Ghim hội thoại',
      'Đánh dấu chưa đọc',
      'Đổi tên nhóm',
      'Tắt thông báo',
      'Ẩn trò chuyện',
      'Xoá lịch sử trò chuyện',
      'Rời nhóm',
      'Giải tán nhóm',
      'Xoá hội thoại',
    ]);
    expect(labels(customerConversationMenu({ ...group, myRole: 'owner', dissolvedAt: '2026-12-22T00:00:00Z' } as never, { ...handlers(), onRenameGroup: jest.fn() }))).not.toContain('Đổi tên nhóm');
    expect(labels(customerConversationMenu({ ...group, myRole: 'owner', dissolvedAt: '2026-12-22T00:00:00Z' } as never, handlers()))).not.toContain('Rời nhóm');
  });

  it('tên hiện: tên gợi nhớ (chỉ 1-1) hoặc tên thật', () => {
    expect(shownTitle({ kind: 'direct', alias: '  Chị An ' }, 'Công ty A')).toBe('Chị An');
    expect(shownTitle({ kind: 'direct', alias: null }, 'Công ty A')).toBe('Công ty A');
    expect(shownTitle({ kind: 'group', alias: 'x' }, 'Nhóm A')).toBe('Nhóm A');
  });

  it('"đang nhập": đọc `ConnectTypingSignal` (khách, nhân viên có/không lộ mã), chỉ đúng hội thoại', () => {
    expect(readTypingSignal({ data: { conversationId: 'c1', actorType: 'customer', actorId: 'K2', customerId: 'K2', name: '', typing: true } }, 'c1')).toEqual({ key: 'customer:k2', actorType: 'customer', actorId: 'k2', name: '' });
    expect(readTypingSignal({ data: { conversationId: 'c1', actorType: 'staff', actorId: 's1', customerId: null, name: 'Chị Hoa', typing: true } }, 'C1')).toEqual({ key: 'staff:s1', actorType: 'staff', actorId: 's1', name: 'Chị Hoa' });
    expect(readTypingSignal({ data: { conversationId: 'c1', actorType: 'staff', actorId: null, customerId: null, name: '', typing: true } }, 'c1')).toEqual({ key: 'staff:?', actorType: 'staff', actorId: null, name: '' });
    // Máy chủ cũ (không có actorType/actorId): khách gõ, mã ở customerId.
    expect(readTypingSignal({ data: { conversationId: 'c1', customerId: 'k2', typing: true } }, 'c1')?.key).toBe('customer:k2');
    expect(readTypingSignal({ data: { conversationId: 'c2', customerId: 'k2' } }, 'c1')).toBeNull();
    expect(readTypingSignal({ data: { conversationId: 'c1' } }, 'c1')).toBeNull();
    expect(readTypingSignal(null, 'c1')).toBeNull();
  });
});
