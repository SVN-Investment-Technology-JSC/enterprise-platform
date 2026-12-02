/**
 * Tên gợi nhớ (kiểu Zalo): mỗi người tự đặt cho đồng nghiệp một tên riêng, chỉ mình thấy. Tên thật trong hệ thống giữ
 * nguyên (tag tên @, thông báo của máy chủ, người khác vẫn dùng tên thật).
 */

export const CHAT_ALIAS_MAX_LENGTH = 60;

/** Tên gợi nhớ mà người gọi đã đặt cho một người. */
export interface ChatContactAlias {
  readonly userId: string;
  readonly alias: string;
}

/** `GET /api/platform/v1/chat/aliases`: mọi tên gợi nhớ của chính người gọi. */
export interface ChatContactAliasList {
  readonly aliases: readonly ChatContactAlias[];
}

/** `PUT /api/platform/v1/chat/aliases/:userId`; `alias` rỗng hoặc null là xoá tên gợi nhớ. */
export interface SetChatContactAliasRequest {
  readonly alias: string | null;
}

/** Kết quả đặt/xoá: `alias` là null khi đã xoá. */
export interface SetChatContactAliasResponse {
  readonly userId: string;
  readonly alias: string | null;
}
