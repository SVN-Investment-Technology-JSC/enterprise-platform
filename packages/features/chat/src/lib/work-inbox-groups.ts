import { isMutedNow } from './conversation-prefs';
import type { WorkInboxGroup, WorkInboxItem } from './work-chat-types';

/** Số công việc con hiện ban đầu trong một dự án đã bung; bấm "Xem thêm" thì hiện thêm chừng này. */
export const GROUP_CHILD_STEP = 15;

const hasUnread = (item: Pick<WorkInboxItem, 'unread' | 'markedUnread'>) => item.unread > 0 || item.markedUnread;

/** Thứ tự công việc con trong dự án: ghim trước, rồi kênh có tin chưa đọc, rồi mới nhất trước. */
export function orderChildren(items: readonly WorkInboxItem[]): WorkInboxItem[] {
  return [...items].sort((a, b) => {
    if (a.pinnedAt && b.pinnedAt && a.pinnedAt !== b.pinnedAt) return a.pinnedAt < b.pinnedAt ? 1 : -1;
    if (Boolean(a.pinnedAt) !== Boolean(b.pinnedAt)) return a.pinnedAt ? -1 : 1;
    if (hasUnread(a) !== hasUnread(b)) return hasUnread(a) ? -1 : 1;
    return a.lastMessageAt < b.lastMessageAt ? 1 : a.lastMessageAt > b.lastMessageAt ? -1 : 0;
  });
}

/** Mọi kênh của nhóm: "Trao đổi chung" (nếu có) rồi các công việc. */
export function channelsOf(group: Pick<WorkInboxGroup, 'general' | 'items'>): WorkInboxItem[] {
  return group.general ? [group.general, ...group.items] : [...group.items];
}

/**
 * Dựng lại nhóm từ danh sách kênh (cùng luật với máy chủ `groupInboxByProject`): tổng chưa đọc (kênh tắt thông báo chỉ tính tin nhắc đích danh),
 * ghim mới nhất, tin mới nhất. Dùng khi sửa tại chỗ một kênh (đọc, ghim, tắt thông báo) để dòng dự án đổi ngay, không đợi tải lại.
 */
export function buildGroup(base: Pick<WorkInboxGroup, 'projectId' | 'projectCode' | 'projectName'>, channels: readonly WorkInboxItem[], now: Date = new Date()): WorkInboxGroup | null {
  if (channels.length === 0) return null;
  let latest = channels[0] as WorkInboxItem;
  let pinnedAt: string | null = null;
  let unread = 0;
  let unreadMentions = 0;
  let markedUnread = false;
  let allMuted = true;
  for (const channel of channels) {
    if (channel.lastMessageAt > latest.lastMessageAt) latest = channel;
    if (channel.pinnedAt && (pinnedAt === null || channel.pinnedAt > pinnedAt)) pinnedAt = channel.pinnedAt;
    const muted = isMutedNow(channel, now);
    if (!muted) allMuted = false;
    unread += muted ? channel.unreadMentions : channel.unread;
    unreadMentions += channel.unreadMentions;
    markedUnread ||= channel.markedUnread;
  }
  return {
    projectId: base.projectId,
    projectCode: base.projectCode,
    projectName: base.projectName,
    lastMessageAt: latest.lastMessageAt,
    lastMessage: latest.lastMessage,
    lastChannel: { kind: latest.kind === 'project' ? 'project' : 'work_item', workItemId: latest.workItemId, workItemCode: latest.workItemCode, workItemTitle: latest.workItemTitle },
    unread,
    unreadMentions,
    markedUnread,
    muted: allMuted,
    pinnedAt,
    channelCount: channels.length,
    general: channels.find((channel) => channel.kind === 'project') ?? null,
    items: orderChildren(channels.filter((channel) => channel.kind !== 'project')),
  };
}

/** Thứ tự các dự án: dự án có kênh ghim trên cùng (ghim sau trước), còn lại mới nhất trước. */
export function orderGroups(groups: readonly WorkInboxGroup[]): WorkInboxGroup[] {
  return [...groups].sort((a, b) => {
    if (a.pinnedAt && b.pinnedAt && a.pinnedAt !== b.pinnedAt) return a.pinnedAt < b.pinnedAt ? 1 : -1;
    if (Boolean(a.pinnedAt) !== Boolean(b.pinnedAt)) return a.pinnedAt ? -1 : 1;
    return a.lastMessageAt < b.lastMessageAt ? 1 : a.lastMessageAt > b.lastMessageAt ? -1 : 0;
  });
}

/** Chuẩn hoá nhóm từ máy chủ: công việc con theo thứ tự hiển thị. */
export function normalizeGroup(group: WorkInboxGroup): WorkInboxGroup {
  return { ...group, items: orderChildren(group.items) };
}

/** Nối trang mới vào cuối, bỏ dự án trùng (tin mới đẩy dự án xuống nên cùng dự án có thể nằm ở hai trang). */
export function mergeGroups(base: readonly WorkInboxGroup[], more: readonly WorkInboxGroup[]): readonly WorkInboxGroup[] {
  const seen = new Set(base.map((group) => group.projectId));
  return [...base, ...more.filter((group) => !seen.has(group.projectId)).map(normalizeGroup)];
}

/** Sửa tại chỗ MỘT kênh (theo id công việc, hoặc id dự án với kênh chung) rồi dựng lại dòng dự án và xếp lại. Không có kênh đó thì trả nguyên. */
export function patchChannel(groups: readonly WorkInboxGroup[], workItemId: string, patch: (item: WorkInboxItem) => WorkInboxItem, now?: Date): readonly WorkInboxGroup[] {
  let changed = false;
  const next = groups.map((group) => {
    const channels = channelsOf(group);
    if (!channels.some((channel) => channel.workItemId === workItemId)) return group;
    changed = true;
    return buildGroup(group, channels.map((channel) => (channel.workItemId === workItemId ? patch(channel) : channel)), now) ?? group;
  });
  return changed ? orderGroups(next) : groups;
}

/** Bỏ một kênh (ẩn, xoá hội thoại); dự án hết kênh thì biến khỏi danh sách. */
export function removeChannel(groups: readonly WorkInboxGroup[], workItemId: string, now?: Date): readonly WorkInboxGroup[] {
  const next: WorkInboxGroup[] = [];
  for (const group of groups) {
    const channels = channelsOf(group);
    if (!channels.some((channel) => channel.workItemId === workItemId)) {
      next.push(group);
      continue;
    }
    const rebuilt = buildGroup(group, channels.filter((channel) => channel.workItemId !== workItemId), now);
    if (rebuilt) next.push(rebuilt);
  }
  return orderGroups(next);
}

/** Mọi kênh của mọi nhóm (để khung chat tra loại kênh khi mở). */
export function flattenGroups(groups: readonly WorkInboxGroup[]): WorkInboxItem[] {
  return groups.flatMap((group) => channelsOf(group));
}

/** Dự án chứa kênh `workItemId` (công việc hoặc kênh chung). */
export function projectOfChannel(groups: readonly WorkInboxGroup[], workItemId: string | null): string | undefined {
  if (!workItemId) return undefined;
  return groups.find((group) => channelsOf(group).some((channel) => channel.workItemId === workItemId))?.projectId;
}

/** Công việc con hiện ra: `shown` đầu tiên, nhưng luôn đủ tới kênh đang mở để không bị giấu sau "Xem thêm". */
export function visibleChildren(items: readonly WorkInboxItem[], shown: number, activeId: string | null): readonly WorkInboxItem[] {
  const activeIndex = activeId ? items.findIndex((item) => item.workItemId === activeId) : -1;
  return items.slice(0, Math.max(shown, activeIndex + 1));
}

/** Xem trước ở dòng dự án: "CV005: Bạn: nội dung" / "Trao đổi chung: ...". */
export function groupPreview(group: WorkInboxGroup, nameOf: (userId: string) => string, me: string): { readonly from: string; readonly text: string } {
  const last = group.lastMessage;
  const from = group.lastChannel.kind === 'project' ? 'Trao đổi chung' : group.lastChannel.workItemCode;
  if (!last) return { from, text: 'Chưa có tin nhắn' };
  const sender = last.senderId.toLowerCase() === me.toLowerCase() ? 'Bạn' : nameOf(last.senderId);
  const body = last.body.trim() || (last.hasAttachment ? 'Đã gửi tệp đính kèm' : 'Tin nhắn');
  return { from, text: `${sender}: ${body}` };
}
