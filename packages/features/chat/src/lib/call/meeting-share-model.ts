/**
 * Chia sẻ link họp vào chat (phần thuần, không React): dựng nội dung tin và gửi tới nhiều nơi nhận, ghi kết quả TỪNG nơi để thử lại riêng
 * nơi lỗi mà không gửi trùng nơi đã gửi được.
 */
import { meetingShareText } from './meeting-link';

/** Ghi chú ngắn người chia sẻ thêm vào đầu tin. */
export const MEETING_SHARE_NOTE_MAX = 300;
/** Số nơi nhận tối đa trong một lần chia sẻ (gửi lần lượt từng nơi). */
export const MEETING_SHARE_MAX_TARGETS = 20;

export interface ShareableMeeting {
  readonly title: string;
  readonly url: string;
  readonly scheduledAt?: string;
  /** Chỉ máy chủ trả cho chủ phòng khi phòng đang bật cho khách. */
  readonly guestUrl?: string;
}

/**
 * Nội dung tin: ghi chú (nếu có), lời mời + giờ bắt đầu + link nội bộ (`meetingShareText`), và link khách CHỈ khi chủ phòng tích
 * "Kèm link cho khách" và phòng đang có link khách. Người được mời không bao giờ gửi link khách (`own` = false thì bỏ qua).
 */
export function meetingShareMessage(meeting: ShareableMeeting, options: { readonly note?: string; readonly includeGuest?: boolean; readonly own: boolean }): string {
  const parts: string[] = [];
  const note = (options.note ?? '').replace(/\s+/g, ' ').trim().slice(0, MEETING_SHARE_NOTE_MAX);
  if (note) parts.push(note);
  parts.push(meetingShareText(meeting.title, meeting.url, meeting.scheduledAt));
  if (options.own && options.includeGuest && meeting.guestUrl) parts.push(`Link cho khách (người ngoài công ty, không cần tài khoản):\n${meeting.guestUrl}`);
  return parts.join('\n\n');
}

/** Một nơi nhận: hội thoại sẵn có, hoặc một người chưa có hội thoại 1-1 (mở rồi mới gửi). */
export interface ShareTarget {
  readonly key: string;
  readonly label: string;
  readonly conversationId?: string;
  readonly userId?: string;
}

export type ShareResult = { readonly status: 'sent'; readonly conversationId: string } | { readonly status: 'failed'; readonly error: string };

export interface ShareDeps {
  /** Mở (hoặc lấy) hội thoại 1-1 với một người. */
  readonly direct: (userId: string) => Promise<{ readonly id: string }>;
  readonly send: (conversationId: string, body: string) => Promise<unknown>;
}

const reason = (cause: unknown) => (cause instanceof Error && cause.message ? cause.message : 'Không gửi được.');

/**
 * Gửi lần lượt tới các nơi nhận CHƯA gửi được (`done` = kết quả các lần trước). Một hội thoại chỉ nhận một tin dù được chọn hai đường
 * (nhóm 1-1 đã có và chọn lại người đó). Lỗi một nơi không chặn nơi khác. Trả kết quả gộp (cũ + mới).
 */
export async function shareToTargets(
  targets: readonly ShareTarget[],
  body: string,
  deps: ShareDeps,
  done: ReadonlyMap<string, ShareResult> = new Map(),
): Promise<Map<string, ShareResult>> {
  const results = new Map(done);
  const sentConversations = new Set([...results.values()].flatMap((result) => (result.status === 'sent' ? [result.conversationId] : [])));
  for (const target of targets) {
    if (results.get(target.key)?.status === 'sent') continue;
    try {
      const conversationId = target.conversationId ?? (target.userId ? (await deps.direct(target.userId)).id : '');
      if (!conversationId) throw new Error('Nơi nhận không hợp lệ.');
      if (!sentConversations.has(conversationId)) {
        await deps.send(conversationId, body);
        sentConversations.add(conversationId);
      }
      results.set(target.key, { status: 'sent', conversationId });
    } catch (cause) {
      results.set(target.key, { status: 'failed', error: reason(cause) });
    }
  }
  return results;
}

/** Số HỘI THOẠI đã nhận tin (một hội thoại tính một lần). */
export function sentConversationCount(results: ReadonlyMap<string, ShareResult>): number {
  return new Set([...results.values()].flatMap((result) => (result.status === 'sent' ? [result.conversationId] : []))).size;
}
