import { CHAT_EDIT_WINDOW_MINUTES, type ChatMessage } from '@enterprise-platform/contracts-workspace';

/**
 * Luật sửa và xoá tin nhắn trao đổi, dùng chung cho mọi màn có nút "Sửa" / "Xoá" (khung trao đổi của công việc, dòng thời gian
 * của dự án, trao đổi theo công việc). Khớp đúng với server (`ChatService.edit` / `remove`): chỉ người gửi, tin chưa xoá; sửa còn
 * thêm cửa sổ `CHAT_EDIT_WINDOW_MINUTES` kể từ lúc gửi; xoá thì lúc nào cũng được, kể cả quản lý hay chủ dự án cũng không xoá hộ
 * người khác. Server vẫn kiểm lại, đây chỉ để ẩn nút người dùng không bấm được.
 *
 * Tin đã xoá không hiện ở đâu cả (không có dòng "đã thu hồi"): server không còn trả về, và client vẫn lọc bằng
 * `withoutDeletedMessages` để chắc chắn dù gặp server cũ hay dữ liệu đã nạp trước lúc xoá.
 */
const MINUTE_MS = 60_000;

/** Thời điểm hết cửa sổ sửa của một tin (ms). */
export function chatEditDeadline(message: Pick<ChatMessage, 'createdAt'>): number {
  return new Date(message.createdAt).getTime() + CHAT_EDIT_WINDOW_MINUTES * MINUTE_MS;
}

/** Cửa sổ sửa của tin còn mở không (chưa quá `CHAT_EDIT_WINDOW_MINUTES` kể từ lúc gửi). */
export function chatEditWindowOpen(message: Pick<ChatMessage, 'createdAt'>, now: number = Date.now()): boolean {
  return now <= chatEditDeadline(message);
}

/** Người xem có xoá được tin này không: đúng người gửi và tin chưa xoá. */
export function canDeleteChatMessage(
  message: Pick<ChatMessage, 'createdBy' | 'isDeleted'>,
  userId: string | undefined,
): boolean {
  return Boolean(userId) && !message.isDeleted && message.createdBy === userId;
}

/** Người xem có sửa được tin này không: như xoá, và còn trong cửa sổ sửa. */
export function canEditChatMessage(
  message: Pick<ChatMessage, 'createdBy' | 'isDeleted' | 'createdAt'>,
  userId: string | undefined,
  now: number = Date.now(),
): boolean {
  return canDeleteChatMessage(message, userId) && chatEditWindowOpen(message, now);
}

/** Bỏ các tin đã xoá (và tin có id trong `deletedIds`: vừa xoá tại chỗ, danh sách nạp từ trước chưa kịp cập nhật). */
export function withoutDeletedMessages<T extends { readonly id: string; readonly isDeleted: boolean }>(
  messages: readonly T[],
  deletedIds?: ReadonlySet<string>,
): T[] {
  return messages.filter((message) => !message.isDeleted && !deletedIds?.has(message.id));
}
