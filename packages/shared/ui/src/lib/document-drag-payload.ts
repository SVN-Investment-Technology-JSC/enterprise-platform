/**
 * Dữ liệu kéo thả một TÀI LIỆU của Workspace từ nơi này sang nơi khác (dòng tài liệu → ô soạn chat, chi tiết công việc → chat...).
 *
 * Dạng chữ `ep-doc:<id dự án>:<id tài liệu>` đặt vào `text/plain`: chữ là thứ DUY NHẤT chắc chắn đi qua được giữa hai WebView2 riêng
 * của trợ lý (chat | chi tiết công việc). Id dự án rỗng là tài liệu của kho dùng chung. Tên, loại, dung lượng đi kèm trong MIME riêng
 * (`DOCUMENT_DRAG_MIME`) chỉ để hiển thị; nơi nhận luôn tự hỏi máy chủ nếu cần, không tin phần này.
 */

export const DOCUMENT_DRAG_PREFIX = 'ep-doc:';

/** MIME riêng: có mặt trong `dataTransfer.types` lúc kéo qua (khi chưa đọc được nội dung) để ô nhận biết đây là tài liệu. */
export const DOCUMENT_DRAG_MIME = 'application/x-ep-document';

export interface DraggedDocument {
  /** Dự án chứa tài liệu; rỗng là kho dùng chung. */
  readonly projectId: string;
  readonly documentId: string;
  readonly name?: string;
  readonly contentType?: string;
  readonly sizeBytes?: number;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PAYLOAD = /^ep-doc:([0-9a-f-]{36})?:([0-9a-f-]{36})$/i;

/** Chuỗi kéo thả của một tài liệu; id sai dạng thì `null` (không gắn gì vào lượt kéo). */
export function encodeDocumentDrag(document: Pick<DraggedDocument, 'projectId' | 'documentId'>): string | null {
  const projectId = document.projectId.trim().toLowerCase();
  const documentId = document.documentId.trim().toLowerCase();
  if (!UUID.test(documentId) || (projectId !== '' && !UUID.test(projectId))) return null;
  return `${DOCUMENT_DRAG_PREFIX}${projectId}:${documentId}`;
}

/** Đọc lại chuỗi trên (chữ lạ, sai id, thừa ký tự đều `null`); thông tin hiển thị gắn thêm ở nơi gọi. */
export function parseDocumentDrag(text: string | null | undefined): Pick<DraggedDocument, 'projectId' | 'documentId'> | null {
  const match = PAYLOAD.exec((text ?? '').trim());
  if (!match) return null;
  const projectId = (match[1] ?? '').toLowerCase();
  const documentId = (match[2] ?? '').toLowerCase();
  if (!UUID.test(documentId) || (projectId !== '' && !UUID.test(projectId))) return null;
  return { projectId, documentId };
}
