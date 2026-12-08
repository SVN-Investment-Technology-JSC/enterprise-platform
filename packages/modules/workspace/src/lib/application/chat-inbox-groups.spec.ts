import type { ChatInboxItem } from '@enterprise-platform/contracts-workspace';
import { groupInboxByProject } from './chat-inbox-groups.js';

const NOW = Date.parse('2026-12-08T10:00:00.000Z');

function item(over: Partial<ChatInboxItem> & { channelId: string; projectId: string }): ChatInboxItem {
  return {
    kind: 'work_item',
    workItemId: `w-${over.channelId}`,
    workItemCode: 'CV001',
    workItemTitle: 'Việc',
    projectCode: `P-${over.projectId}`,
    projectName: `Dự án ${over.projectId}`,
    lastMessage: null,
    lastMessageAt: '2026-12-01T00:00:00.000Z',
    unread: 0,
    unreadMentions: 0,
    muted: false,
    mutedUntil: null,
    pinnedAt: null,
    markedUnread: false,
    ...over,
  };
}

describe('groupInboxByProject', () => {
  it('mỗi dự án một nhóm, kênh chung tách khỏi kênh công việc', () => {
    const groups = groupInboxByProject(
      [
        item({ channelId: 'a', projectId: 'p1', lastMessageAt: '2026-12-03T00:00:00.000Z' }),
        item({ channelId: 'g', projectId: 'p1', kind: 'project', workItemId: 'p1', lastMessageAt: '2026-12-02T00:00:00.000Z' }),
        item({ channelId: 'b', projectId: 'p2', lastMessageAt: '2026-12-04T00:00:00.000Z' }),
      ],
      NOW,
    );
    expect(groups.map((g) => g.projectId)).toEqual(['p2', 'p1']);
    const p1 = groups[1]!;
    expect(p1.channelCount).toBe(2);
    expect(p1.general?.channelId).toBe('g');
    expect(p1.items.map((i) => i.channelId)).toEqual(['a']);
    expect(p1.lastChannel.workItemId).toBe('w-a');
  });

  it('cộng dồn chưa đọc; kênh tắt thông báo chỉ tính tin nhắc đích danh', () => {
    const [group] = groupInboxByProject(
      [
        item({ channelId: 'a', projectId: 'p1', unread: 3, unreadMentions: 1 }),
        item({ channelId: 'b', projectId: 'p1', unread: 5, unreadMentions: 2, muted: true, mutedUntil: null }),
        item({ channelId: 'c', projectId: 'p1', unread: 4, muted: true, mutedUntil: '2026-12-01T00:00:00.000Z' }),
      ],
      NOW,
    );
    expect(group?.unread).toBe(3 + 2 + 4);
    expect(group?.unreadMentions).toBe(3);
    expect(group?.muted).toBe(false);
  });

  it('dự án chỉ tắt hết kênh mới là muted; đánh dấu chưa đọc tay được giữ', () => {
    const [group] = groupInboxByProject(
      [item({ channelId: 'a', projectId: 'p1', muted: true, markedUnread: true }), item({ channelId: 'b', projectId: 'p1', muted: true })],
      NOW,
    );
    expect(group?.muted).toBe(true);
    expect(group?.markedUnread).toBe(true);
  });

  it('dự án có kênh ghim đứng trên, ghim sau trên ghim trước; còn lại mới nhất trước', () => {
    const groups = groupInboxByProject(
      [
        item({ channelId: 'a', projectId: 'p1', lastMessageAt: '2026-12-07T00:00:00.000Z' }),
        item({ channelId: 'b', projectId: 'p2', lastMessageAt: '2026-12-01T00:00:00.000Z', pinnedAt: '2026-12-02T00:00:00.000Z' }),
        item({ channelId: 'c', projectId: 'p3', lastMessageAt: '2026-12-01T00:00:00.000Z', pinnedAt: '2026-12-05T00:00:00.000Z' }),
      ],
      NOW,
    );
    expect(groups.map((g) => g.projectId)).toEqual(['p3', 'p2', 'p1']);
    expect(groups[0]?.pinnedAt).toBe('2026-12-05T00:00:00.000Z');
  });

  it('rỗng thì không có nhóm', () => {
    expect(groupInboxByProject([], NOW)).toEqual([]);
  });
});
