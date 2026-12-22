import { authFetch } from '@enterprise-platform/shared-ui';
import { chatFileContentType } from './chat-file-type';
import { ChatApiError } from './chat-api';

/**
 * Tệp đính kèm của tin trao đổi công việc. Tệp là TÀI LIỆU của Workspace (cùng kho với tab Tài liệu của dự án):
 * tải lên đi qua đúng bốn bước của kho tài liệu, tin chỉ giữ id tài liệu. Feature chat là phần lõi nên không import
 * feature Workspace; các kiểu dưới đây khai lại đúng hình dạng hợp đồng `contracts-workspace`.
 */

const ROOT = '/api/workspace/v1';

/** Một tin đính kèm tối đa chừng này tệp (khớp `MAX_CHAT_ATTACHMENTS`). */
export const WORK_CHAT_MAX_ATTACHMENTS = 10;
/** Dung lượng tối đa của một tệp (khớp `DOCUMENT_MAX_BYTES`: 50 MB). */
export const WORK_CHAT_MAX_FILE_BYTES = 50 * 1024 * 1024;

/** Khớp `ALLOWED_DOCUMENT_CONTENT_TYPES` của Workspace: máy chủ từ chối loại khác, nên chặn sớm ở đây cho dễ hiểu. */
const ALLOWED_TYPES: readonly string[] = [
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/zip',
  'image/jpeg',
  'image/png',
  'image/webp',
  'text/csv',
  'text/plain',
];

/** Trình duyệt đôi khi không điền loại tệp (Windows với .csv, .docx lạ): suy từ đuôi tệp. */
const TYPE_BY_EXTENSION: Readonly<Record<string, string>> = {
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  zip: 'application/zip',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  csv: 'text/csv',
  txt: 'text/plain',
};

export function contentTypeOf(file: Pick<File, 'name' | 'type'>): string {
  // ZIP trên Windows/WebView2 là `application/x-zip-compressed`: quy về `application/zip` (loại duy nhất Workspace nhận).
  const normalized = chatFileContentType(file);
  if (normalized) return normalized;
  const extension = file.name.split('.').pop()?.toLowerCase() ?? '';
  return TYPE_BY_EXTENSION[extension] ?? '';
}

/** Lý do tệp không gửi được (đã chặn ở trình duyệt), hoặc null nếu hợp lệ. */
export function problemOfWorkFile(file: Pick<File, 'name' | 'type' | 'size'>): string | null {
  const label = file.name || 'Tệp';
  if (!ALLOWED_TYPES.includes(contentTypeOf(file))) {
    return `${label}: loại tệp này không đính kèm được (nhận PDF, Word, Excel, PowerPoint, ảnh, CSV, TXT, ZIP).`;
  }
  if (file.size > WORK_CHAT_MAX_FILE_BYTES) {
    return `${label}: vượt quá ${Math.round(WORK_CHAT_MAX_FILE_BYTES / 1024 / 1024)} MB.`;
  }
  return null;
}

export interface WorkAttachmentInfo {
  readonly id: string;
  readonly fileName: string;
  readonly contentType: string;
  readonly sizeBytes?: number;
  readonly isImage: boolean;
  /** Tài liệu đã bị xoá hoặc người xem không có quyền: chỉ hiện nhãn, không mở được. */
  readonly unavailable: boolean;
}

/** Tên hiện khi không đọc được thông tin tài liệu (khớp `UNKNOWN_ATTACHMENT_NAME` của Workspace). */
export const UNKNOWN_WORK_ATTACHMENT = 'Tài liệu đính kèm';

interface DocumentDetailLike {
  readonly id: string;
  readonly name: string;
  readonly currentVersionId?: string;
  readonly versions: readonly { id: string; fileName: string; contentType: string; sizeBytes?: number }[];
}

interface DownloadTicketLike {
  readonly downloadUrl: string;
  readonly expiresInSeconds: number;
  readonly fileName: string;
  readonly contentType: string;
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await authFetch(path, { cache: 'no-store', ...init });
  if (!response.ok) {
    const payload = (await response.json().catch(() => ({}))) as { message?: string | string[] };
    const message = Array.isArray(payload.message) ? payload.message[0] : payload.message;
    if (response.status === 401) throw new ChatApiError('Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.', 401);
    throw new ChatApiError(message || `Máy chủ trả về lỗi (HTTP ${response.status}).`, response.status);
  }
  return (await response.json()) as T;
}

const post = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

/** Việc nhận tệp: dự án và công việc của luồng đang mở. */
export interface WorkUploadTarget {
  readonly projectId: string;
  /** Bỏ trống với trao đổi chung của dự án (tệp nằm ở thư mục cấp dự án). */
  readonly workItemId?: string;
}

/**
 * Tải một tệp lên kho tài liệu của dự án và gắn vào công việc; trả về id tài liệu để gửi kèm tin.
 *
 * Tệp nằm ở thư mục của công việc trong dự án (`ensure-path`, tự tạo nếu chưa có) và hiện luôn ở tab Tài liệu. Quyền theo
 * máy chủ: chỉ thành viên dự án ghi được; người chỉ xem bị từ chối ở bước đầu nên báo lại bằng câu dễ hiểu.
 */
export async function uploadWorkFile(target: WorkUploadTarget, file: File): Promise<WorkAttachmentInfo> {
  const problem = problemOfWorkFile(file);
  if (problem) throw new ChatApiError(problem, 400);
  const contentType = contentTypeOf(file);
  try {
    const folder = await request<{ id: string }>(
      `${ROOT}/folders/ensure-path`,
      post({ projectId: target.projectId, ...(target.workItemId ? { workItemId: target.workItemId } : {}) }),
    );
    const created = await request<{
      document: { id: string };
      uploadUrl: string;
      version: { id: string };
    }>(
      `${ROOT}/documents`,
      post({
        folderId: folder.id,
        name: file.name,
        fileName: file.name,
        contentType,
        sizeBytes: file.size,
        ...(target.workItemId ? { linkTo: { entityType: 'work_item', entityId: target.workItemId } } : {}),
      }),
    );
    // URL ký sẵn trỏ thẳng vào kho lưu trữ: không gửi cookie, chỉ cần đúng loại nội dung.
    const stored = await fetch(created.uploadUrl, { method: 'PUT', body: file, headers: { 'content-type': contentType } });
    // Lỗi của kho lưu trữ (URL hết hạn, mất kết nối): không phải chuyện phân quyền nên không dùng mã 403 ở đây.
    if (!stored.ok) throw new ChatApiError(`Tải tệp lên thất bại (HTTP ${stored.status}).`, 502);
    await request(`${ROOT}/documents/${created.document.id}/versions/${created.version.id}/complete`, post({ sizeBytes: file.size }));
    const info: WorkAttachmentInfo = {
      id: created.document.id,
      fileName: file.name,
      contentType,
      sizeBytes: file.size,
      isImage: contentType.startsWith('image/'),
      unavailable: false,
    };
    infos.set(info.id, info);
    return info;
  } catch (cause) {
    if (cause instanceof ChatApiError && cause.status === 403) {
      throw new ChatApiError('Bạn chỉ có quyền xem dự án này nên không đính kèm tệp được.', 403);
    }
    if (cause instanceof ChatApiError) throw cause;
    throw new ChatApiError('Không tải được tệp lên. Kiểm tra mạng rồi thử lại.', 0);
  }
}

const infos = new Map<string, WorkAttachmentInfo>();
const infoInFlight = new Map<string, Promise<WorkAttachmentInfo>>();

/**
 * Bỏ các tệp đã tải lên nhưng KHÔNG gửi (người dùng bấm "Bỏ", đóng khung soạn, đổi sang việc khác) để không để tệp mồ côi trong
 * thư mục công việc. Máy chủ chỉ chấp nhận tệp do chính người này vừa tải lên và chưa nằm trong tin nào; lỗi (đã bỏ, hết hạn, mất
 * mạng) bị bỏ qua vì đây chỉ là dọn dẹp. Không chờ kết quả, nên dùng được cả khi gỡ khung chat.
 */
export function discardWorkUploads(documentIds: readonly string[]): void {
  for (const id of new Set(documentIds)) {
    infos.delete(id);
    void authFetch(`${ROOT}/documents/${encodeURIComponent(id)}/discard-chat-upload`, { method: 'POST', cache: 'no-store' }).catch(() => undefined);
  }
}

/** Thông tin hiển thị của một tài liệu đính kèm; nhớ trong trang để cuộn qua lại không hỏi lại. */
export function workAttachmentInfo(id: string): Promise<WorkAttachmentInfo> {
  const known = infos.get(id);
  if (known) return Promise.resolve(known);
  const pending = infoInFlight.get(id);
  if (pending) return pending;
  const request_ = request<DocumentDetailLike>(`${ROOT}/documents/${encodeURIComponent(id)}`)
    .then((detail): WorkAttachmentInfo => {
      const version = detail.versions.find((candidate) => candidate.id === detail.currentVersionId) ?? detail.versions[detail.versions.length - 1];
      const contentType = version?.contentType ?? '';
      return {
        id,
        fileName: version?.fileName || detail.name || UNKNOWN_WORK_ATTACHMENT,
        contentType,
        sizeBytes: version?.sizeBytes,
        isImage: contentType.startsWith('image/'),
        unavailable: false,
      };
    })
    .catch((cause: unknown): WorkAttachmentInfo => {
      // Đã xoá hoặc không còn quyền xem: nhớ kết quả để không gọi lại mỗi lần vẽ.
      if (cause instanceof ChatApiError && (cause.status === 403 || cause.status === 404)) {
        return { id, fileName: UNKNOWN_WORK_ATTACHMENT, contentType: '', isImage: false, unavailable: true };
      }
      throw cause;
    })
    .then((info) => {
      infos.set(id, info);
      return info;
    })
    .finally(() => infoInFlight.delete(id));
  infoInFlight.set(id, request_);
  return request_;
}

interface CachedUrl {
  readonly url: string;
  readonly expiresAt: number;
}
const urls = new Map<string, CachedUrl>();
const urlInFlight = new Map<string, Promise<string>>();

/**
 * URL ký sẵn có hạn ngắn. `preview` mở ngay trong trình duyệt (nhật ký ghi là "xem"), `download` tải về, `pdf` là bản PDF do máy chủ
 * chuyển từ tệp Office đời cũ (.doc, .xls, .ppt...; lỗi tiếng Việt của máy chủ được ném ra khi chưa bật hoặc không chuyển được). Nhớ tới gần
 * lúc hết hạn để ảnh trong luồng không xin lại ở mỗi lần cuộn.
 */
/** Bỏ URL đã nhớ của một tài liệu (mọi chế độ): lần xin sau lấy URL mới. */
export function forgetWorkAttachmentUrl(id: string): void {
  for (const mode of ['preview', 'download', 'pdf']) urls.delete(`${id}:${mode}`);
}

export function workAttachmentUrl(id: string, mode: 'preview' | 'download' | 'pdf'): Promise<string> {
  const key = `${id}:${mode}`;
  const cached = urls.get(key);
  if (cached && cached.expiresAt - 30_000 > Date.now()) return Promise.resolve(cached.url);
  const pending = urlInFlight.get(key);
  if (pending) return pending;
  const query = mode === 'preview' ? '?mode=preview' : mode === 'pdf' ? '?mode=pdf' : '';
  const next = request<DownloadTicketLike>(`${ROOT}/documents/${encodeURIComponent(id)}/download${query}`)
    .then((ticket) => {
      urls.set(key, { url: ticket.downloadUrl, expiresAt: Date.now() + ticket.expiresInSeconds * 1000 });
      return ticket.downloadUrl;
    })
    .finally(() => urlInFlight.delete(key));
  urlInFlight.set(key, next);
  return next;
}

/** Loại tệp trình duyệt tự mở xem được ngay (PDF, văn bản thuần, ảnh); loại khác "xem" tức là tải về. */
export function canPreviewInBrowser(contentType: string): boolean {
  return contentType === 'application/pdf' || contentType === 'text/plain' || contentType.startsWith('image/');
}
