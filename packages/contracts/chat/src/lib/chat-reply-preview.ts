import type { ChatAttachmentView, ChatReplyAttachment, ChatReplyPreview } from './contracts-chat.js';

/** Tin gốc để dựng trích dẫn: nội dung, đã thu hồi chưa, và các tệp của nó theo thứ tự gửi. */
export interface ChatReplySource {
  readonly id: string;
  readonly senderId: string;
  readonly body: string;
  readonly isDeleted: boolean;
  readonly attachments: readonly Pick<ChatAttachmentView, 'id' | 'isImage' | 'fileName' | 'contentType'>[];
}

type ReplyAttachmentPart = Pick<ChatReplyPreview, 'attachment' | 'attachmentIndex' | 'attachmentCount'>;

/** Nhãn ngắn của ảnh/tệp được trích: "Ảnh", "Ảnh 3/6" (album), tệp khác là tên tệp. Không có tệp thì rỗng. */
export function chatReplyAttachmentLabel(preview: ReplyAttachmentPart): string {
  const attachment = preview.attachment;
  if (!attachment) return '';
  if (!attachment.isImage) return attachment.fileName || 'Tệp đính kèm';
  const count = preview.attachmentCount ?? 1;
  const index = preview.attachmentIndex ?? 0;
  return count > 1 ? `Ảnh ${index + 1}/${count}` : 'Ảnh';
}

/**
 * Chữ thay cho `excerpt` khi tin gốc không có chữ, cho app bản cũ chỉ đọc `excerpt` (không thì trích dẫn là một ô trống):
 * "[Ảnh]", "[Ảnh 3/6]", "[Tệp] bao-gia.pdf"; không biết tệp nào thì "[Tệp đính kèm]".
 */
export function chatReplyFallbackExcerpt(preview: ReplyAttachmentPart): string {
  const attachment = preview.attachment;
  if (!attachment) return '[Tệp đính kèm]';
  return attachment.isImage ? `[${chatReplyAttachmentLabel(preview)}]` : `[Tệp] ${attachment.fileName || 'đính kèm'}`;
}

/**
 * Dựng trích dẫn tin gốc (máy chủ chat nội bộ, máy chủ Connect và tin "đang gửi" ở web dùng chung, để mọi nơi hiện giống nhau).
 * `chosenAttachmentId`: ảnh/tệp người trả lời đã chọn trong tin gốc; vắng là trả lời cả tin (lấy ảnh đầu, không có ảnh thì tệp đầu).
 * Ảnh đã chọn không còn trong tin thì không trích ảnh nào. `excerptOf`: cách rút gọn chữ của nơi gọi.
 */
export function buildChatReplyPreview(
  source: ChatReplySource,
  chosenAttachmentId: string | null | undefined,
  excerptOf: (body: string) => string,
): ChatReplyPreview {
  if (source.isDeleted) {
    return { id: source.id, senderId: source.senderId, excerpt: '', isDeleted: true, hasAttachments: false, text: '', attachment: null };
  }
  const text = excerptOf(source.body);
  const files = source.attachments;
  const chosen = chosenAttachmentId ? chosenAttachmentId.toLowerCase() : null;
  const picked = chosen ? files.find((file) => file.id.toLowerCase() === chosen) : (files.find((file) => file.isImage) ?? files[0]);
  if (!picked) {
    return {
      id: source.id,
      senderId: source.senderId,
      excerpt: text || (files.length > 0 ? chatReplyFallbackExcerpt({ attachment: null }) : ''),
      isDeleted: false,
      hasAttachments: files.length > 0,
      text,
      attachment: null,
    };
  }
  const sameKind = files.filter((file) => file.isImage === picked.isImage);
  const attachment: ChatReplyAttachment = { id: picked.id, isImage: picked.isImage, fileName: picked.fileName, contentType: picked.contentType };
  const part: ReplyAttachmentPart = { attachment, attachmentIndex: Math.max(0, sameKind.indexOf(picked)), attachmentCount: sameKind.length };
  return {
    id: source.id,
    senderId: source.senderId,
    excerpt: text || chatReplyFallbackExcerpt(part),
    isDeleted: false,
    hasAttachments: true,
    text,
    ...part,
  };
}
