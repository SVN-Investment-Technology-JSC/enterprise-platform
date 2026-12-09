import { CHAT_MAX_ATTACHMENT_BYTES, CHAT_MAX_ATTACHMENTS_PER_MESSAGE } from '@enterprise-platform/contracts-chat';
import { chatApi } from './chat-api';
import { workAttachmentInfo, workAttachmentUrl } from './work-chat-attachments';

export interface WorkForwardInput {
  /** Nội dung chữ của tin; rỗng thì máy chủ không nhận tin chỉ có tệp mà không có tệp nào, nên có `fallbackBody`. */
  readonly body: string;
  /** Tài liệu Workspace đính kèm của tin. */
  readonly documentIds: readonly string[];
  /** Chữ thay thế khi tin không có chữ và tệp không chuyển được (vd "Tin có tệp đính kèm trong CV-045"). */
  readonly fallbackBody: string;
  readonly conversationIds: readonly string[];
}

export interface WorkForwardResult {
  /** Tên tệp không chuyển được (quá lớn, đã xoá, mất quyền xem, tải lỗi), để báo cho người dùng. */
  readonly skipped: readonly string[];
}

interface FetchedFile {
  readonly name: string;
  readonly file: File;
}

/** Tải một tài liệu Workspace về trình duyệt (một lần dùng cho mọi cuộc đích); null nếu không chuyển được. */
export async function fetchWorkDocument(documentId: string): Promise<{ file: FetchedFile | null; name: string }> {
  const info = await workAttachmentInfo(documentId).catch(() => null);
  const name = info?.fileName ?? 'Tài liệu đính kèm';
  if (!info || info.unavailable) return { file: null, name };
  if ((info.sizeBytes ?? 0) > CHAT_MAX_ATTACHMENT_BYTES) return { file: null, name };
  try {
    const url = await workAttachmentUrl(documentId, 'download');
    const response = await fetch(url);
    if (!response.ok) return { file: null, name };
    const blob = await response.blob();
    if (blob.size > CHAT_MAX_ATTACHMENT_BYTES) return { file: null, name };
    return { file: { name, file: new File([blob], name, { type: info.contentType || blob.type || 'application/octet-stream' }) }, name };
  } catch {
    return { file: null, name };
  }
}

/**
 * Chuyển tiếp một tin của trao đổi công việc/dự án sang chat nội bộ KÈM TỆP. Tệp là tài liệu của Workspace nằm ở kho riêng nên chat
 * nội bộ không đọc trực tiếp được (hai module không phụ thuộc nhau): trình duyệt tải tệp về một lần rồi tải lên từng cuộc đích bằng
 * luồng đính kèm của chat nội bộ, giống như người dùng tự đính kèm lại. Tệp nào không chuyển được (quá 100 MB của chat nội bộ, đã xoá,
 * không còn quyền xem, loại không nhận) thì bỏ qua và trả tên để báo; phần chữ và các tệp còn lại vẫn được chuyển.
 */
export async function forwardWorkMessage(input: WorkForwardInput): Promise<WorkForwardResult> {
  const wanted = input.documentIds.slice(0, CHAT_MAX_ATTACHMENTS_PER_MESSAGE);
  const skipped: string[] = input.documentIds.slice(CHAT_MAX_ATTACHMENTS_PER_MESSAGE).map(() => 'Tệp vượt số lượng cho phép');
  const fetched: FetchedFile[] = [];
  for (const documentId of wanted) {
    const result = await fetchWorkDocument(documentId);
    if (result.file) fetched.push(result.file);
    else skipped.push(result.name);
  }
  const hasText = input.body.trim().length > 0;
  for (const conversationId of input.conversationIds) {
    const attachmentIds: string[] = [];
    for (const entry of fetched) {
      try {
        attachmentIds.push((await chatApi.upload(conversationId, entry.file)).id);
      } catch {
        if (!skipped.includes(entry.name)) skipped.push(entry.name);
      }
    }
    const body = hasText ? input.body.trim() : attachmentIds.length > 0 ? '' : input.fallbackBody;
    await chatApi.send(conversationId, { body, ...(attachmentIds.length > 0 ? { attachmentIds } : {}) });
  }
  return { skipped };
}

/** Tải một tài liệu Workspace về thành `File` giữ NGUYÊN tên gốc (cho ô soạn nhận tài liệu kéo thả); không lấy được thì `file` là null. */
export async function fetchWorkDocumentFile(documentId: string): Promise<{ file: File | null; name: string }> {
  const result = await fetchWorkDocument(documentId);
  return { file: result.file?.file ?? null, name: result.name };
}
