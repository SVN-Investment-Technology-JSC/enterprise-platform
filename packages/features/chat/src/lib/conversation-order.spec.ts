import type { ChatConversationView } from '@enterprise-platform/contracts-chat';
import { compareConversations } from './chat-context';

const view = (id: string, over: Partial<ChatConversationView> = {}): ChatConversationView =>
  ({
    id,
    kind: 'direct',
    title: null,
    peerUserId: `u-${id}`,
    memberIds: [],
    memberCount: 2,
    myRole: 'member',
    muted: false,
    unreadCount: 0,
    unreadMentionCount: 0,
    lastMessage: null,
    lastMessageAt: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    avatarVersion: null,
    ...over,
  }) as ChatConversationView;

const order = (list: ChatConversationView[]) => [...list].sort(compareConversations).map((item) => item.id);

describe('Thứ tự danh sách chat: lượt chat gần nhất lên đầu', () => {
  it('theo tin mới nhất giảm dần', () => {
    const list = [
      view('cu', { lastMessageAt: '2026-12-02T08:00:00.000Z' }),
      view('moi', { lastMessageAt: '2026-12-08T01:31:00.000Z' }),
      view('giua', { lastMessageAt: '2026-12-05T10:00:00.000Z' }),
    ];
    expect(order(list)).toEqual(['moi', 'giua', 'cu']);
  });

  it('cuộc chưa có tin nào (vừa mở từ danh bạ) xếp SAU mọi cuộc đã có tin, dù tạo gần đây hơn', () => {
    const list = [
      view('rong-moi-tao', { createdAt: '2026-12-08T00:30:00.000Z' }),
      view('cu-nhung-co-tin', { lastMessageAt: '2026-12-02T08:00:00.000Z', createdAt: '2026-11-01T00:00:00.000Z' }),
      view('rong-cu', { createdAt: '2026-12-03T00:00:00.000Z' }),
    ];
    expect(order(list)).toEqual(['cu-nhung-co-tin', 'rong-moi-tao', 'rong-cu']);
  });

  it('cuộc chung toàn công ty đứng đầu, rồi cuộc ghim (ghim sau trên), rồi mới tới tin mới nhất', () => {
    const list = [
      view('moi', { lastMessageAt: '2026-12-08T01:31:00.000Z' }),
      view('ghim-cu', { pinnedAt: '2026-12-01T00:00:00.000Z', lastMessageAt: '2026-11-20T00:00:00.000Z' }),
      view('ghim-moi', { pinnedAt: '2026-12-04T00:00:00.000Z', lastMessageAt: '2026-11-10T00:00:00.000Z' }),
      view('cty', { kind: 'company', peerUserId: null, lastMessageAt: '2026-11-01T00:00:00.000Z' }),
    ];
    expect(order(list)).toEqual(['cty', 'ghim-moi', 'ghim-cu', 'moi']);
  });

  it('nhóm chung công ty (companyWide) đứng đầu như cuộc chung cũ', () => {
    const list = [
      view('moi', { lastMessageAt: '2026-12-08T01:31:00.000Z' }),
      view('ghim', { pinnedAt: '2026-12-04T00:00:00.000Z', lastMessageAt: '2026-11-10T00:00:00.000Z' }),
      view('nhom-thuong', { kind: 'group', peerUserId: null, lastMessageAt: '2026-12-07T00:00:00.000Z' }),
      view('nhom-chung', { kind: 'group', companyWide: true, peerUserId: null, lastMessageAt: '2026-11-01T00:00:00.000Z' }),
    ];
    expect(order(list)).toEqual(['nhom-chung', 'ghim', 'moi', 'nhom-thuong']);
  });
});
