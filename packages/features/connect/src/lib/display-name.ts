import type { ConnectConversationView } from '@enterprise-platform/contracts-connect';

/**
 * Tên hiện của một hội thoại khách cho NHÂN VIÊN (danh sách, đầu khung chat, cột thông tin): tên gợi nhớ mình đặt (chỉ 1-1, chỉ mình thấy) nếu có,
 * không thì tên hội thoại, không có nữa thì `fallback`.
 */
export function connectDisplayName(conversation: Pick<ConnectConversationView, 'kind' | 'title' | 'alias'>, fallback = 'Khách'): string {
  const alias = conversation.kind === 'direct' ? conversation.alias?.trim() : '';
  return alias || conversation.title || fallback;
}

/** Tên thật (tên hội thoại) khi đang hiện tên gợi nhớ, để tooltip "tên gợi nhớ (tên thật)"; null khi không có tên gợi nhớ. */
export function connectRealName(conversation: Pick<ConnectConversationView, 'kind' | 'title' | 'alias'>, fallback = 'Khách'): string | null {
  const alias = conversation.kind === 'direct' ? conversation.alias?.trim() : '';
  return alias ? conversation.title || fallback : null;
}
