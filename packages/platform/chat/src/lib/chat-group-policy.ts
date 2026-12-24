import { isChatGroupAdmin, type ChatGroupSettings, type ChatMemberRole } from '@enterprise-platform/contracts-chat';
import { isTenantAdmin, tenantActionHeld, type TenantUserPrincipal } from '@enterprise-platform/contracts-identity';

/** Quyền quản lý cuộc chung toàn công ty (đổi ảnh/tên, quản lý thành viên nhóm chung). Quản trị tenant có đủ mọi quyền. */
export const CHAT_COMPANY_MANAGE_ACTION = 'core.chat.company.manage';

export function mayManageCompany(principal: Pick<TenantUserPrincipal, 'roles' | 'permissions'>): boolean {
  return (
    isTenantAdmin(principal.roles) ||
    principal.permissions.includes('tenant.manage') ||
    tenantActionHeld(principal.permissions, CHAT_COMPANY_MANAGE_ACTION)
  );
}

/**
 * Vai trò hiệu lực trong nhóm: ở NHÓM CHUNG toàn công ty (`companyWide`), thành viên thường có quyền quản lý cuộc chung (cấp trên web)
 * được coi như phó nhóm (thêm người không cần duyệt, mời ra, duyệt yêu cầu, đổi thiết lập); không thành trưởng nhóm nên không giải tán,
 * không nhường quyền, không bổ nhiệm phó nhóm. Không phải thành viên (hoặc đã rời) thì không có gì thêm.
 */
export function effectiveGroupRole(
  principal: Pick<TenantUserPrincipal, 'roles' | 'permissions'>,
  conversation: { readonly companyWide: boolean },
  role: ChatMemberRole,
): ChatMemberRole {
  return conversation.companyWide && role === 'member' && mayManageCompany(principal) ? 'deputy' : role;
}

/** Thành viên với vai trò hiệu lực (xem `effectiveGroupRole`); null và người đã rời giữ nguyên. */
export function effectiveMembership<T extends { readonly role: ChatMemberRole; readonly leftAt: string | null }>(
  principal: Pick<TenantUserPrincipal, 'roles' | 'permissions'>,
  conversation: { readonly companyWide: boolean },
  member: T | null,
): T | null {
  if (!member || member.leftAt) return member;
  const role = effectiveGroupRole(principal, conversation, member.role);
  return role === member.role ? member : { ...member, role };
}

/**
 * Đổi tên/ảnh NHÓM CHUNG toàn công ty: người có quyền quản lý cuộc chung, hoặc trưởng nhóm (vai trò lưu trong DB). Phó nhóm và thành
 * viên không đổi được dù thiết lập nhóm cho phép (mọi người trong công ty đều thấy).
 */
export function mayEditCompanyIdentity(principal: Pick<TenantUserPrincipal, 'roles' | 'permissions'>, storedRole: ChatMemberRole | null | undefined): boolean {
  return mayManageCompany(principal) || storedRole === 'owner';
}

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
