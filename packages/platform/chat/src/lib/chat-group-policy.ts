import { isChatGroupAdmin, type ChatGroupSettings, type ChatMemberRole } from '@enterprise-platform/contracts-chat';

/**
 * Quyền trong NHÓM chat (không liên quan quyền catalog): trưởng nhóm và phó nhóm quản lý nhóm; thành viên thường chỉ làm những việc
 * mà thiết lập nhóm cho phép (mặc định cho phép hết như trước khi có vai trò phó nhóm).
 */
export function mayEditInfo(role: ChatMemberRole | null | undefined, settings: ChatGroupSettings): boolean {
  return isChatGroupAdmin(role) || settings.membersEditInfo;
}

/** Ghim tin nhắn, tạo/sửa ghi chú, tạo bình chọn. */
export function mayPin(role: ChatMemberRole | null | undefined, settings: ChatGroupSettings): boolean {
  return isChatGroupAdmin(role) || settings.membersPin;
}

export function mayPost(role: ChatMemberRole | null | undefined, settings: ChatGroupSettings): boolean {
  return isChatGroupAdmin(role) || settings.membersPost;
}

/** Mời ra khỏi nhóm: trưởng nhóm mời được mọi người; phó nhóm chỉ mời được thành viên thường. */
export function mayRemove(actor: ChatMemberRole | null | undefined, target: ChatMemberRole): boolean {
  if (actor === 'owner') return target !== 'owner';
  if (actor === 'deputy') return target === 'member';
  return false;
}
