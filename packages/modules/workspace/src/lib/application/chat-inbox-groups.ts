import type { ChatInboxGroup, ChatInboxItem } from '@enterprise-platform/contracts-workspace';

/** Kênh đang tắt thông báo ngay lúc này (vô thời hạn hoặc còn trong `mutedUntil`). */
function mutedAt(item: ChatInboxItem, now: number): boolean {
  if (!item.muted) return false;
  return item.mutedUntil === null || Date.parse(item.mutedUntil) > now;
}

/**
 * Gom các dòng hộp thư theo DỰ ÁN: một nhóm cho mỗi dự án, kênh chung nằm ở `general`, kênh công việc ở `items` (giữ thứ tự đầu vào:
 * ghim trước, mới nhất trước). Nhóm có kênh ghim đứng trên cùng, còn lại mới nhất trước. Thuần, không đụng cơ sở dữ liệu.
 */
export function groupInboxByProject(items: readonly ChatInboxItem[], now: number = Date.now()): ChatInboxGroup[] {
  const byProject = new Map<string, ChatInboxItem[]>();
  for (const item of items) {
    const list = byProject.get(item.projectId);
    if (list) list.push(item);
    else byProject.set(item.projectId, [item]);
  }
  const groups: ChatInboxGroup[] = [];
  for (const [projectId, channels] of byProject) {
    let latest = channels[0] as ChatInboxItem;
    let pinnedAt: string | null = null;
    let unread = 0;
    let unreadMentions = 0;
    let markedUnread = false;
    let allMuted = true;
    for (const channel of channels) {
      if (channel.lastMessageAt > latest.lastMessageAt) latest = channel;
      if (channel.pinnedAt && (pinnedAt === null || channel.pinnedAt > pinnedAt)) pinnedAt = channel.pinnedAt;
      const muted = mutedAt(channel, now);
      if (!muted) allMuted = false;
      unread += muted ? channel.unreadMentions : channel.unread;
      unreadMentions += channel.unreadMentions;
      markedUnread ||= channel.markedUnread;
    }
    const general = channels.find((channel) => channel.kind === 'project') ?? null;
    groups.push({
      projectId,
      projectCode: latest.projectCode,
      projectName: latest.projectName,
      lastMessageAt: latest.lastMessageAt,
      lastMessage: latest.lastMessage,
      lastChannel: {
        kind: latest.kind === 'project' ? 'project' : 'work_item',
        workItemId: latest.workItemId,
        workItemCode: latest.workItemCode,
        workItemTitle: latest.workItemTitle,
      },
      unread,
      unreadMentions,
      markedUnread,
      muted: allMuted,
      pinnedAt,
      channelCount: channels.length,
      general,
      items: channels.filter((channel) => channel.kind !== 'project'),
    });
  }
  return groups.sort((a, b) => {
    if (a.pinnedAt && b.pinnedAt && a.pinnedAt !== b.pinnedAt) return a.pinnedAt < b.pinnedAt ? 1 : -1;
    if (a.pinnedAt && !b.pinnedAt) return -1;
    if (!a.pinnedAt && b.pinnedAt) return 1;
    return a.lastMessageAt < b.lastMessageAt ? 1 : a.lastMessageAt > b.lastMessageAt ? -1 : a.projectName.localeCompare(b.projectName, 'vi');
  });
}
