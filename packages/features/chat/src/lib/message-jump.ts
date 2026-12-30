/**
 * Xin khung chat nội bộ cuộn tới một tin sau khi mở hội thoại (từ "Tin nhắn đã lưu"). Nơi xin chỉ cần mở hội thoại (`setActiveId`) rồi gọi
 * {@link requestMessageJump}; khung đang mở đúng hội thoại đó nhận ngay, khung mở sau thì nhận khi tải xong trang tin đầu.
 */
let pending: { readonly conversationId: string; readonly messageId: string } | null = null;
const listeners = new Set<() => void>();

export function requestMessageJump(conversationId: string, messageId: string): void {
  pending = { conversationId, messageId };
  for (const listener of [...listeners]) listener();
}

/** Lấy (và xoá) tin cần cuộn tới của một hội thoại; không có thì `null`. */
export function takeMessageJump(conversationId: string): string | null {
  if (!pending || pending.conversationId !== conversationId) return null;
  const { messageId } = pending;
  pending = null;
  return messageId;
}

export function onMessageJump(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
