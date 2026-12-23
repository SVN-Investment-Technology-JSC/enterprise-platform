import {
  CONNECT_DIARY_BODY_MAX,
  CONNECT_DIARY_COMMENT_MAX,
  CONNECT_DIARY_IMAGE_TYPES,
  CONNECT_PERSONAL_SPACE_SLUG,
  type ConnectAccountPrivacy,
  type ConnectDiaryVisibility,
} from '@enterprise-platform/contracts-connect';

/**
 * Luật thuần của vùng Cá nhân (không đụng DB): cặp bạn bè, ai gửi được lời mời kết bạn, ai xem được bài nhật ký, khi nào xoá tệp chuyển tạm. Có kiểm thử đơn vị
 * (`connect-personal.spec.ts`); dịch vụ (`connect-personal.service.ts`) chỉ gọi các hàm này.
 */

/** Cặp có thứ tự (khoá của `personal_direct_chats`). */
export function pairOf(a: string, b: string): { readonly low: string; readonly high: string } {
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  if (x === y) throw new Error('Không thể kết bạn với chính mình.');
  return x < y ? { low: x, high: y } : { low: y, high: x };
}

export type FriendRequestDecision = 'ok' | 'not_found' | 'blocked_by_me' | 'already_friends' | 'accept_theirs' | 'self';

/**
 * Gửi lời mời kết bạn tới một người được không. `found` = có tài khoản đang hoạt động. Người kia tắt "cho tìm bằng số" (chỉ áp khi tìm BẰNG SỐ), tắt nhận lời mời
 * kết bạn, hay đã chặn mình: CÙNG kết quả `not_found` như khi không có tài khoản (không dò được). Mình đã chặn họ: báo rõ để mình bỏ chặn.
 */
export function friendRequestDecision(input: {
  readonly selfId: string;
  readonly targetId: string | null;
  readonly found: boolean;
  readonly byPhone: boolean;
  readonly targetPrivacy: Pick<ConnectAccountPrivacy, 'discoverableByPhone' | 'friendRequests'> | null;
  readonly blockedByMe: boolean;
  readonly blockedByThem: boolean;
  readonly alreadyFriends: boolean;
  readonly theyAskedMe: boolean;
}): FriendRequestDecision {
  if (!input.found || !input.targetId) return 'not_found';
  if (input.targetId.toLowerCase() === input.selfId.toLowerCase()) return 'self';
  if (input.blockedByThem) return 'not_found';
  if (input.blockedByMe) return 'blocked_by_me';
  if (input.alreadyFriends) return 'already_friends';
  if (input.theyAskedMe) return 'accept_theirs';
  const privacy = input.targetPrivacy;
  if (privacy && input.byPhone && !privacy.discoverableByPhone) return 'not_found';
  if (privacy && privacy.friendRequests === 'nobody') return 'not_found';
  return 'ok';
}

/** Xem được một bài nhật ký: của mình; hoặc bài "Cộng đồng" của BẠN BÈ (không ai chặn ai). Bài đã xoá không ai xem được. */
export function canSeePost(input: { readonly viewerId: string; readonly authorId: string; readonly visibility: ConnectDiaryVisibility; readonly deleted: boolean; readonly friends: boolean; readonly blocked: boolean }): boolean {
  if (input.deleted) return false;
  if (input.viewerId.toLowerCase() === input.authorId.toLowerCase()) return true;
  return input.visibility === 'community' && input.friends && !input.blocked;
}

/** Quyền riêng tư của bài mới: chọn rõ thì theo đó, vắng thì theo `diaryDefaultVisibility` của tài khoản. Giá trị lạ → lỗi. */
export function diaryVisibilityOf(requested: unknown, fallback: ConnectDiaryVisibility): ConnectDiaryVisibility {
  if (requested === undefined || requested === null) return fallback;
  if (requested === 'private' || requested === 'community') return requested;
  throw new DiaryInputError('Chế độ hiển thị phải là "Riêng tư" hoặc "Cộng đồng".');
}

export class DiaryInputError extends Error {}

/** Nội dung bài: cắt khoảng trắng hai đầu, tối đa {@link CONNECT_DIARY_BODY_MAX}; bài không chữ thì phải có ảnh. */
export function diaryBodyOf(raw: unknown, hasImages: boolean): string {
  const body = typeof raw === 'string' ? raw.replace(/\r\n/g, '\n').trim() : '';
  if (body.length > CONNECT_DIARY_BODY_MAX) throw new DiaryInputError(`Bài viết tối đa ${CONNECT_DIARY_BODY_MAX} ký tự.`);
  if (!body && !hasImages) throw new DiaryInputError('Bài viết cần có nội dung hoặc ảnh.');
  return body;
}

export function diaryCommentOf(raw: unknown): string {
  const body = typeof raw === 'string' ? raw.replace(/\r\n/g, '\n').trim() : '';
  if (!body) throw new DiaryInputError('Bình luận không được trống.');
  if (body.length > CONNECT_DIARY_COMMENT_MAX) throw new DiaryInputError(`Bình luận tối đa ${CONNECT_DIARY_COMMENT_MAX} ký tự.`);
  return body;
}

export function isDiaryImageType(contentType: string): boolean {
  return (CONNECT_DIARY_IMAGE_TYPES as readonly string[]).includes(contentType);
}

/**
 * Tệp chuyển tạm ("chỉ lưu điện thoại") đã tới lúc xoá khỏi kho chưa: quá hạn; hoặc MỌI người nhận (thành viên lúc gửi, trừ người gửi) đã tải và lần tải cuối đã qua
 * `graceMs` (URL tải ký sẵn còn sống một lúc: không xoá giữa chừng lượt tải). Không còn người nhận nào (mọi người đã rời) → xoá.
 */
export function relayPurgeDue(input: {
  readonly now: Date;
  readonly expiresAt: Date;
  readonly recipients: readonly string[];
  readonly downloads: ReadonlyMap<string, Date>;
  readonly graceMs: number;
}): boolean {
  if (input.now.getTime() >= input.expiresAt.getTime()) return true;
  let last = 0;
  for (const id of input.recipients) {
    const at = input.downloads.get(id.toLowerCase());
    if (!at) return false;
    last = Math.max(last, at.getTime());
  }
  return input.now.getTime() - last >= input.graceMs;
}

/** Đường dẫn trong cổng khách cho lời mời của vùng cá nhân. */
export const personalFriendInvitePath = (code: string): string => `/${CONNECT_PERSONAL_SPACE_SLUG}/moi/${code}`;
export const personalGroupInvitePath = (code: string): string => `/${CONNECT_PERSONAL_SPACE_SLUG}/nhom/${code}`;

/** Thiết lập nhóm của chat 1-1 giữa bạn bè (nhóm 2 người): không ai đổi tên/ảnh, không mời thêm. */
export const PERSONAL_DIRECT_GROUP_SETTINGS = { personalDirect: true, membersEditInfo: false, membersInvite: false, joinApproval: true, membersPin: true, membersPost: true } as const;

export function isPersonalDirect(groupSettings: unknown): boolean {
  return Boolean(groupSettings && typeof groupSettings === 'object' && (groupSettings as { personalDirect?: unknown }).personalDirect === true);
}

/** Số nguyên trong khoảng (vắng → mặc định); dùng cho hạn/số lượt của link mời. */
export function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = Math.floor(Number(value ?? fallback));
  if (!Number.isFinite(n)) return Math.min(Math.max(fallback, min), max);
  return Math.min(Math.max(n, min), max);
}
