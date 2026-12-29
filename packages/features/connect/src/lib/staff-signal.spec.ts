import type { StaffConversation } from '@enterprise-platform/contracts-connect';
import { signalMatches } from './connect-realtime';
import { applyStaffSignal, signalAffectsCounts } from './staff-signal';

jest.mock('@enterprise-platform/shared-ui', () => ({ subscribeRealtime: () => () => undefined, subscribeRealtimeStatus: () => () => undefined, getRealtimeStatus: () => undefined, sendRealtime: () => false }));
jest.mock('./connect-api', () => ({ currentCustomerApiBridge: () => null }));

const row = (id: string, over: Partial<StaffConversation> = {}) => ({ id, unreadCount: 0, unreadMentionCount: 0, lastMessage: null, lastMessageAt: null, ...over }) as unknown as StaffConversation;
const preview = (over: Record<string, unknown> = {}) => ({ excerpt: 'Chào', senderType: 'customer' as const, senderId: 'k', hasAttachments: false, at: '2026-12-29T10:00:00.000Z', mentionsMe: false, ...over });

describe('Tín hiệu Connect phía nhân viên', () => {
  it('tin khách có dòng xem trước: sửa tại chỗ (+1 chưa đọc), đang mở cuộc thì không tăng; tin mình gửi ở tab khác về 0', () => {
    const list = [row('a', { unreadCount: 2 }), row('b')];
    const r = applyStaffSignal(list, { conversationId: 'A', messageId: 'm', change: 'message', actorType: 'customer', actorId: 'k', preview: preview() }, 'me', () => false);
    expect(r).toMatchObject({ changed: true, reload: false });
    expect(r.items[0]).toMatchObject({ unreadCount: 3, lastMessageAt: '2026-12-29T10:00:00.000Z', lastMessage: { excerpt: 'Chào', senderId: 'k' } });
    expect(list[0].unreadCount).toBe(2);
    expect(applyStaffSignal(list, { conversationId: 'a', change: 'message', preview: preview() }, 'me', () => true).items[0].unreadCount).toBe(2);
    expect(applyStaffSignal(list, { conversationId: 'a', change: 'message', preview: preview({ senderType: 'staff', senderId: 'ME' }) }, 'me', () => false).items[0].unreadCount).toBe(0);
  });

  it('nhóm khách: tin của đồng nghiệp cũng tăng chưa đọc và @nhắc (cùng luật máy chủ); 1-1 thì tin đồng nghiệp không tính', () => {
    const group = [row('g', { kind: 'group', unreadCount: 1 } as Partial<StaffConversation>)];
    const colleague = preview({ senderType: 'staff', senderId: 'dong-nghiep', mentionsMe: true });
    const r = applyStaffSignal(group, { conversationId: 'g', messageId: 'm2', change: 'message', actorType: 'staff', actorId: 'dong-nghiep', preview: colleague }, 'me', () => false);
    expect(r.items[0]).toMatchObject({ unreadCount: 2, unreadMentionCount: 1 });
    const direct = [row('d', { kind: 'direct', unreadCount: 1 } as Partial<StaffConversation>)];
    expect(applyStaffSignal(direct, { conversationId: 'd', change: 'message', preview: colleague }, 'me', () => false).items[0]).toMatchObject({ unreadCount: 1, unreadMentionCount: 0 });
    expect(applyStaffSignal(group, { conversationId: 'g', change: 'message', preview: colleague }, 'me', () => true).items[0].unreadCount).toBe(1);
  });

  it('cần tải lại: bản không mã, cuộc chưa có, tin không có xem trước, đổi thành viên; đọc của người khác thì không', () => {
    const list = [row('a')];
    expect(applyStaffSignal(list, { conversationId: '', change: 'message' }, 'me', () => false).reload).toBe(true);
    expect(applyStaffSignal(list, { conversationId: 'x', change: 'message', preview: preview() }, 'me', () => false).reload).toBe(true);
    expect(applyStaffSignal(list, { conversationId: 'a', change: 'message' }, 'me', () => false).reload).toBe(true);
    expect(applyStaffSignal(list, { conversationId: 'a', change: 'members' }, 'me', () => false).reload).toBe(true);
    expect(applyStaffSignal(list, { conversationId: 'a', change: 'read', actorType: 'customer', actorId: 'k' }, 'me', () => false)).toMatchObject({ changed: false, reload: false });
    expect(applyStaffSignal([row('a', { unreadCount: 4 })], { conversationId: 'a', change: 'read', actorType: 'staff', actorId: 'me' }, 'me', () => false).items[0].unreadCount).toBe(0);
  });

  it('số đếm chỉ tải lại khi có thể đổi; khung chat chỉ nhận tín hiệu của cuộc mình (hoặc bản không mã)', () => {
    expect(signalAffectsCounts({ conversationId: 'a', change: 'message' })).toBe(false);
    expect(signalAffectsCounts({ conversationId: 'a', change: 'assignment' })).toBe(true);
    expect(signalAffectsCounts({ conversationId: '', change: 'message' })).toBe(true);
    expect(signalMatches({ data: { conversationId: 'A' } }, 'a')).toBe(true);
    expect(signalMatches({ data: { conversationId: 'b' } }, 'a')).toBe(false);
    expect(signalMatches({ data: { conversationId: '' } }, 'a')).toBe(true);
    expect(signalMatches({ data: { conversationId: 'b' } })).toBe(true);
  });
});
