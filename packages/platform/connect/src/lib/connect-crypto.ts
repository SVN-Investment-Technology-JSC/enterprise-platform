import { MESSAGE_FIELDS, plainLength, type MessageCipher } from '@enterprise-platform/platform-chat/message-crypto';
import { BadRequestException } from '@nestjs/common';

/**
 * Mã hoá khi lưu cho ERP Connect (docs/ma-hoa-tin-nhan.md): tên cột (AAD) và các hàm GHI dùng chung, không kéo thêm phụ thuộc nặng
 * (worker, ghi thẻ cuộc gọi/cuộc họp/phiếu dùng được).
 */
export const CONNECT_FIELDS = {
  body: MESSAGE_FIELDS.connectMessageBody,
  preview: MESSAGE_FIELDS.connectPreview,
  fileName: MESSAGE_FIELDS.connectAttachmentName,
  internalNote: MESSAGE_FIELDS.connectInternalNote,
  noteTitle: MESSAGE_FIELDS.connectNoteTitle,
  noteBody: MESSAGE_FIELDS.connectNoteBody,
  pollQuestion: MESSAGE_FIELDS.connectPollQuestion,
  pollOption: MESSAGE_FIELDS.connectPollOption,
  reminderTitle: MESSAGE_FIELDS.connectReminderTitle,
  moderationOriginal: MESSAGE_FIELDS.connectModerationOriginal,
} as const;

/** Trần bản rõ của thân tin (trước đây là CHECK `char_length(body) <= 5000` trong DB, migration 0064; nay kiểm ở ứng dụng). */
export const CONNECT_STORED_BODY_MAX = 5000;

export class ConnectBodyTooLongError extends BadRequestException {
  constructor() {
    super(`Tin nhắn tối đa ${CONNECT_STORED_BODY_MAX} ký tự.`);
  }
}

/**
 * Thân tin để GHI: bản mã (khi tenant bật mã hoá) + HMAC tìm kiếm (chỉ tin chữ; null khi không mã hoá). Kiểm độ dài bản rõ như CHECK cũ.
 * Mọi chỗ ghi `connect_schema.messages.body` phải đi qua đây.
 */
export function sealMessageBody(cipher: MessageCipher, body: string, kind = 'text'): { body: string; tokens: string[] | null } {
  if (plainLength(body) > CONNECT_STORED_BODY_MAX) throw new ConnectBodyTooLongError();
  return { body: cipher.seal(CONNECT_FIELDS.body, body), tokens: kind === 'text' && body ? cipher.searchTokens(CONNECT_FIELDS.body, body) : null };
}

/**
 * Phần SET của bản xem trước ở danh sách hội thoại (cắt 200 ký tự như cũ): bản mã + HMAC tìm kiếm (`preview_tokens`, chỉ khi mã hoá, cột có
 * từ migration 0090). `firstParam` là số `$n` của giá trị đầu tiên. Mọi chỗ ghi `last_message_preview` phải đi qua đây.
 */
export function previewSet(cipher: MessageCipher, preview: string, firstParam: number): { sql: string; values: unknown[] } {
  const text = preview.slice(0, 200);
  const sealed = cipher.seal(CONNECT_FIELDS.preview, text);
  if (!cipher.encrypting) return { sql: `last_message_preview = $${firstParam}`, values: [sealed] };
  return {
    sql: `last_message_preview = $${firstParam}, preview_tokens = $${firstParam + 1}::bigint[]`,
    values: [sealed, text ? cipher.searchTokens(CONNECT_FIELDS.preview, text) : null],
  };
}
