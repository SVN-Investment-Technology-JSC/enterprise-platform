import {
  PROCEDURE_COMMENT_EDIT_WINDOW_MINUTES,
  isProcedureHistoryInstance,
  isProcedureUserComment,
  type ProcedureActivity,
  type ProcedureInstance,
} from '@enterprise-platform/contracts-procedure-engine';
import type { ProcedureActor } from './procedure-authorization.js';

/** Kết quả kiểm quyền sửa / xoá một trao đổi: cho phép, hoặc lý do và loại lỗi để trả cho người dùng. */
export type ProcedureCommentVerdict =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly code: 'forbidden' | 'conflict'; readonly message: string };

const refuse = (code: 'forbidden' | 'conflict', message: string): ProcedureCommentVerdict => ({ allowed: false, code, message });

/** Hồ sơ đã xoá hoặc là hồ sơ lịch sử 1Office (chỉ xem): không sửa, không xoá trao đổi. */
function frozen(instance: ProcedureInstance): ProcedureCommentVerdict | undefined {
  if (instance.deletion) return refuse('forbidden', 'Hồ sơ đã bị xoá nên không sửa được trao đổi.');
  if (isProcedureHistoryInstance(instance)) return refuse('forbidden', 'Hồ sơ lịch sử chỉ xem, không sửa được trao đổi.');
  return undefined;
}

/**
 * Sửa trao đổi: chỉ NGƯỜI VIẾT, trong `PROCEDURE_COMMENT_EDIT_WINDOW_MINUTES` phút kể từ lúc gửi (sửa mãi mãi nghĩa là người khác đã
 * đọc và trả lời dựa trên một nội dung có thể bị viết lại). Quản trị quy trình không sửa hộ, chỉ xoá được. Không sửa được dòng hệ thống
 * hay dòng nhật ký không phải trao đổi của người dùng.
 */
export function evaluateProcedureCommentEdit(
  instance: ProcedureInstance,
  actor: Pick<ProcedureActor, 'userId'>,
  entry: ProcedureActivity,
  nowMs: number,
): ProcedureCommentVerdict {
  const blocked = frozen(instance);
  if (blocked) return blocked;
  if (!isProcedureUserComment(entry)) return refuse('forbidden', 'Chỉ sửa được trao đổi do người dùng gửi.');
  if (entry.actorId !== actor.userId) return refuse('forbidden', 'Chỉ người viết mới sửa được trao đổi của mình.');
  const sentAt = Date.parse(entry.createdAt);
  if (!Number.isFinite(sentAt) || nowMs - sentAt > PROCEDURE_COMMENT_EDIT_WINDOW_MINUTES * 60_000) {
    return refuse('conflict', `Chỉ sửa được trao đổi trong ${PROCEDURE_COMMENT_EDIT_WINDOW_MINUTES} phút sau khi gửi.`);
  }
  return { allowed: true };
}

/** Xoá trao đổi: người viết (bất cứ lúc nào) hoặc quản trị quy trình (`isOverride`). Người khác thì không. */
export function evaluateProcedureCommentDelete(
  instance: ProcedureInstance,
  actor: Pick<ProcedureActor, 'userId' | 'isOverride'>,
  entry: ProcedureActivity,
): ProcedureCommentVerdict {
  const blocked = frozen(instance);
  if (blocked) return blocked;
  if (!isProcedureUserComment(entry)) return refuse('forbidden', 'Chỉ xoá được trao đổi do người dùng gửi.');
  if (entry.actorId === actor.userId || actor.isOverride) return { allowed: true };
  return refuse('forbidden', 'Chỉ người viết hoặc quản trị quy trình mới xoá được trao đổi này.');
}

/**
 * Điền cờ `canEdit` / `canDelete` theo người xem lên các trao đổi của người dùng trong bản trả về (bản sao: không bao giờ ghi lên
 * state). Dòng nhật ký khác giữ nguyên, không có hai cờ này.
 */
export function withCommentPermissions(
  instance: ProcedureInstance,
  actor: Pick<ProcedureActor, 'userId' | 'isOverride'>,
  nowMs: number,
): ProcedureActivity[] {
  return instance.activity.map((entry) =>
    isProcedureUserComment(entry)
      ? {
          ...entry,
          canEdit: evaluateProcedureCommentEdit(instance, actor, entry, nowMs).allowed,
          canDelete: evaluateProcedureCommentDelete(instance, actor, entry).allowed,
        }
      : entry,
  );
}
