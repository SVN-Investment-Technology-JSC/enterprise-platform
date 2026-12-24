import {
  DEFAULT_CHAT_GROUP_SETTINGS,
  chatInviteLink,
  isChatGroupAdmin,
  type ChatConversationView,
  type ChatGroupSettings,
  type ChatMemberRole,
  type ChatPollView,
} from '@enterprise-platform/contracts-chat';

/**
 * Luật quyền TRONG NHÓM phía giao diện (máy chủ vẫn kiểm lại): trưởng nhóm và phó nhóm quản lý nhóm; thành viên thường chỉ làm những gì
 * thiết lập nhóm cho phép. Chỉ áp cho nhóm (`kind: 'group'`); 1-1 và cuộc chung dùng luật riêng của chúng.
 */

export function roleLabel(role: ChatMemberRole): string | null {
  return role === 'owner' ? 'Trưởng nhóm' : role === 'deputy' ? 'Phó nhóm' : null;
}

export function groupSettingsOf(conversation: Pick<ChatConversationView, 'groupSettings'>): ChatGroupSettings {
  return conversation.groupSettings ?? DEFAULT_CHAT_GROUP_SETTINGS;
}

export function isGroupAdmin(conversation: Pick<ChatConversationView, 'kind' | 'myRole'>): boolean {
  return conversation.kind === 'group' && isChatGroupAdmin(conversation.myRole);
}

/**
 * Đổi tên và ảnh nhóm. Nhóm chung toàn công ty (`companyWide`): chỉ khi máy chủ báo `canManage` (người có quyền quản lý cuộc chung hoặc
 * trưởng nhóm), bất kể thiết lập nhóm.
 */
export function mayEditGroupInfo(conversation: Pick<ChatConversationView, 'kind' | 'myRole' | 'groupSettings' | 'companyWide' | 'canManage'>): boolean {
  if (conversation.kind !== 'group' || conversation.myRole === null) return false;
  if (conversation.companyWide) return conversation.canManage === true;
  return isChatGroupAdmin(conversation.myRole) || groupSettingsOf(conversation).membersEditInfo;
}

/** Ghim tin nhắn, tạo ghi chú, tạo bình chọn. */
export function mayPinInGroup(conversation: Pick<ChatConversationView, 'kind' | 'myRole' | 'groupSettings'>): boolean {
  return conversation.kind !== 'group' || (conversation.myRole !== null && (isChatGroupAdmin(conversation.myRole) || groupSettingsOf(conversation).membersPin));
}

/** Gửi tin: nhóm tắt quyền gửi tin của thành viên thì chỉ trưởng/phó nhóm gửi được. */
export function mayPostInGroup(conversation: Pick<ChatConversationView, 'kind' | 'myRole' | 'groupSettings'>): boolean {
  return conversation.kind !== 'group' || isChatGroupAdmin(conversation.myRole) || groupSettingsOf(conversation).membersPost;
}

/** Mời người ra: trưởng nhóm mời được mọi người (trừ chính mình); phó nhóm chỉ mời được thành viên thường. */
export function mayRemoveMember(actor: ChatMemberRole | null, target: ChatMemberRole): boolean {
  if (actor === 'owner') return target !== 'owner';
  if (actor === 'deputy') return target === 'member';
  return false;
}

const ROLE_ORDER: Readonly<Record<ChatMemberRole, number>> = { owner: 0, deputy: 1, member: 2 };

/** Trưởng nhóm, phó nhóm, rồi thành viên theo tên (có dấu). */
export function sortMembers<T extends { readonly role: ChatMemberRole; readonly userId: string }>(members: readonly T[], nameOf: (userId: string) => string): T[] {
  return [...members].sort((a, b) => ROLE_ORDER[a.role] - ROLE_ORDER[b.role] || nameOf(a.userId).localeCompare(nameOf(b.userId), 'vi'));
}

/** Đường dẫn đầy đủ của liên kết mời (dán vào tin nhắn / gửi người khác). */
export function inviteUrl(token: string, origin: string = typeof window !== 'undefined' ? window.location.origin : ''): string {
  return `${origin}${chatInviteLink(token)}`;
}

/** Mã mời trong `#chat/join/<mã>`; null nếu không phải. */
export function inviteTokenFromHash(hash: string): string | null {
  const match = /^#chat\/join\/([A-Za-z0-9_-]{16,48})$/.exec(hash);
  return match ? match[1] : null;
}

/** Tỉ lệ phiếu của một lựa chọn (0–100) theo số người đã bình chọn. */
export function pollPercent(poll: Pick<ChatPollView, 'voterCount'>, voteCount: number): number {
  return poll.voterCount > 0 ? Math.round((voteCount / poll.voterCount) * 100) : 0;
}

/** Hạn bình chọn đọc được: "Còn 2 giờ" / "Đã khoá". */
export function pollDeadline(poll: Pick<ChatPollView, 'closed' | 'endsAt'>, now: Date = new Date()): string | null {
  if (poll.closed) return 'Đã khoá';
  if (!poll.endsAt) return null;
  const minutes = Math.max(0, Math.round((Date.parse(poll.endsAt) - now.getTime()) / 60_000));
  if (minutes < 60) return `Còn ${Math.max(1, minutes)} phút`;
  if (minutes < 24 * 60) return `Còn ${Math.round(minutes / 60)} giờ`;
  return `Còn ${Math.round(minutes / 1440)} ngày`;
}
