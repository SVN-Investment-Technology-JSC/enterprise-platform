import type { SocialReactionType } from '@enterprise-platform/contracts-social';
import type { ReactionSummaryRow, ReactorRow, SocialOutboxEvent } from './social-store.port.js';

/** Token DI của store phản ứng trên bình luận. */
export const SOCIAL_COMMENT_REACTION_STORE = Symbol('SOCIAL_COMMENT_REACTION_STORE');

/** Phản ứng trên bình luận: mỗi người một phản ứng cho mỗi bình luận. */
export interface SocialCommentReactionStore {
  /**
   * Đặt hoặc đổi phản ứng. `events` ghi vào outbox cùng transaction. Trả về phản ứng trước đó của người này
   * (`undefined` nếu chưa có) để biết đây có phải phản ứng mới không.
   */
  set(
    tenantId: string,
    commentId: string,
    userId: string,
    type: SocialReactionType,
    events?: readonly SocialOutboxEvent[],
  ): Promise<SocialReactionType | undefined>;
  remove(tenantId: string, commentId: string, userId: string): Promise<void>;
  /** Người đã phản ứng, mới nhất trước; tối đa `limit`. */
  list(tenantId: string, commentId: string, limit: number): Promise<ReactorRow[]>;
  /** Số phản ứng theo loại và phản ứng của `viewerId`, cho mọi bình luận trong `commentIds`. */
  summaries(
    tenantId: string,
    commentIds: readonly string[],
    viewerId: string,
  ): Promise<ReadonlyMap<string, ReactionSummaryRow>>;
}
