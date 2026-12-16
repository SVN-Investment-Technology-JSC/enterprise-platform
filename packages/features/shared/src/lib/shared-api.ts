import {
  SHARED_FOLDER_ASSISTANT_SEGMENT,
  SHARED_NAS_LINK_PATH,
  SHARED_TRASH_PATHS,
  type CreateSharedDocumentRequest,
  type CreateSharedDocumentResponse,
  type CreateSharedFolderRequest,
  type CreateSharedVersionRequest,
  type EmptySharedTrashResult,
  type RestoreSharedTrashRequest,
  type SaveSharedExternalStorageRequest,
  type SaveSharedNasConnectionRequest,
  type CreateSharedNasUploadRequest,
  type SharedNasAccount,
  type SharedNasConnectionSettings,
  type SharedNasLinkPreview,
  type SharedNasListing,
  type SharedNasOverview,
  type SharedNasPermission,
  type SharedNasSearchResult,
  type SharedNasSyncResult,
  type SharedNasTestResult,
  type SharedNasUploadTicket,
  type SharedExternalStorageSettings,
  type SharedStorageTestResult,
  type SharedStorageTransferResult,
  type SharedDocumentDetail,
  type SharedDocumentQuery,
  type SharedDocumentSummary,
  type SharedDirectory,
  type SharedDocumentVersion,
  type SharedDownloadMode,
  type SharedDownloadTicket,
  type SharedFolder,
  type SharedFolderAssistantRequest,
  type SharedFolderDeleteResult,
  type SharedFolderSharing,
  type SharedShareGrant,
  type SharedStatus,
  type SharedTrashItem,
  type SharedTrashRestoreResult,
  type SharedUploadTicket,
  type StorageUsage,
  type UpdateSharedDocumentRequest,
  type UpdateSharedFolderRequest,
} from '@enterprise-platform/contracts-shared';
import { authFetch } from '@enterprise-platform/shared-ui';
import { contentTypeOf } from './library.model';

const API = '/api/shared/v1';

/** Lỗi API: thân lỗi đã có `code` và `message` tiếng Việt. */
export interface SharedApiError {
  readonly code?: string;
  readonly message?: string;
  /** Tải lên hỏng sau khi đã tạo tài liệu: tài liệu đó đang chờ tệp. */
  readonly documentId?: string;
}

/**
 * Hết phiên: về trang chủ; riêng khi đang mở một LIÊN KẾT KHO NAS (`/modules/shared/nas?share=…`, dán trong chat) thì sang trang đăng nhập kèm
 * đường dẫn để đăng nhập xong quay lại đúng liên kết.
 */
export function loginUrlForCurrentPage(): string {
  const { pathname, search } = window.location;
  return pathname.replace(/\/+$/, '') === SHARED_NAS_LINK_PATH && search.length > 1
    ? `/login?next=${encodeURIComponent(`${pathname.replace(/\/+$/, '')}${search}`)}`
    : '/';
}

export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  // `authFetch` tự gắn cookie phiên, `x-csrf-token` và làm mới phiên một lần khi gặp 401.
  const response = await authFetch(`${API}${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
  });
  if (response.status === 401) {
    window.location.assign(loginUrlForCurrentPage());
    throw { code: 'UNAUTHENTICATED', message: 'Phiên đăng nhập đã hết.' } satisfies SharedApiError;
  }
  if (response.status === 204) return undefined as T;
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw body as SharedApiError;
  return body as T;
}

/** Lời nhắn lỗi để hiện thẳng cho người dùng. */
export function errorMessage(cause: unknown, fallback: string): string {
  const message = (cause as SharedApiError | undefined)?.message;
  return typeof message === 'string' && message ? message : fallback;
}

export const loadSharedStatus = () => request<SharedStatus>('/status', { cache: 'no-store' });

export const loadStorageUsage = () => request<StorageUsage>('/storage', { cache: 'no-store' });

/* Kho lưu trữ ngoài của tenant (NAS, S3 riêng). */
export const loadExternalStorage = () =>
  request<SharedExternalStorageSettings>('/settings/storage', { cache: 'no-store' });
export const saveExternalStorage = (body: SaveSharedExternalStorageRequest) =>
  request<SharedExternalStorageSettings>('/settings/storage', { method: 'PUT', body: JSON.stringify(body) });
export const testExternalStorage = (body: Partial<SaveSharedExternalStorageRequest>) =>
  request<SharedStorageTestResult>('/settings/storage/test', { method: 'POST', body: JSON.stringify(body) });
export const transferToExternalStorage = (body: { limit?: number; removePlatformCopy?: boolean }) =>
  request<SharedStorageTransferResult>('/settings/storage/transfer', { method: 'POST', body: JSON.stringify(body) });

/* Kết nối NAS (quản trị). */
export const loadNasSettings = () => request<SharedNasConnectionSettings>('/settings/nas', { cache: 'no-store' });
export const saveNasSettings = (body: SaveSharedNasConnectionRequest) =>
  request<SharedNasConnectionSettings>('/settings/nas', { method: 'PUT', body: JSON.stringify(body) });
export const testNasConnection = (body: Partial<SaveSharedNasConnectionRequest>) =>
  request<SharedNasTestResult>('/settings/nas/test', { method: 'POST', body: JSON.stringify(body) });
export const syncNas = () => request<SharedNasSyncResult>('/settings/nas/sync', { method: 'POST' });
export const loadNasAccounts = () => request<SharedNasAccount[]>('/settings/nas/accounts', { cache: 'no-store' });
export const linkNasAccount = (name: string, erpUserId: string | null) =>
  request<SharedNasAccount[]>(`/settings/nas/accounts/${encodeURIComponent(name)}`, {
    method: 'PUT',
    body: JSON.stringify({ erpUserId }),
  });

/* Kho NAS (người dùng). */
const nasShare = (share: string) => `/nas/shares/${encodeURIComponent(share)}`;
export const loadNasOverview = () => request<SharedNasOverview>('/nas', { cache: 'no-store' });
/** Hỏi nhanh một liên kết Kho NAS (kiểm quyền người xem ở máy chủ). */
export const previewNasLink = (share: string, path: string) =>
  request<SharedNasLinkPreview>(`/nas/link-preview?${new URLSearchParams({ share, path })}`, { cache: 'no-store' });
export const listNasEntries = (share: string, path: string, offset = 0) =>
  request<SharedNasListing>(`${nasShare(share)}/entries?${new URLSearchParams({ path, offset: String(offset) })}`, {
    cache: 'no-store',
  });
export const searchNasEntries = (share: string, path: string, query: string, signal?: AbortSignal) =>
  request<SharedNasSearchResult>(`${nasShare(share)}/search?${new URLSearchParams({ path, q: query })}`, { cache: 'no-store', signal });
export const nasDownloadTicket = (share: string, path: string, mode: SharedDownloadMode = 'download') =>
  request<SharedDownloadTicket>(`${nasShare(share)}/download?${new URLSearchParams({ path, mode })}`, { cache: 'no-store' });
export const loadNasPermissions = (share: string) =>
  request<SharedNasPermission[]>(`${nasShare(share)}/permissions`, { cache: 'no-store' });
export const createNasFolder = (share: string, path: string, name: string) =>
  request<void>(`${nasShare(share)}/folders`, { method: 'POST', body: JSON.stringify({ path, name }) });
export const renameNasEntry = (share: string, path: string, name: string) =>
  request<void>(`${nasShare(share)}/rename`, { method: 'POST', body: JSON.stringify({ path, name }) });
export const moveNasEntries = (share: string, paths: readonly string[], to: string) =>
  request<{ moved: number }>(`${nasShare(share)}/move`, { method: 'POST', body: JSON.stringify({ paths, to }) });
export const deleteNasEntry = (share: string, path: string) =>
  request<void>(`${nasShare(share)}/delete`, { method: 'POST', body: JSON.stringify({ path }) });

/** Tải một tệp lên NAS: xin phiếu, rồi `PUT` thân tệp qua route chuyển tiếp của máy chủ. */
export async function uploadToNas(share: string, path: string, file: File, fileName = file.name): Promise<void> {
  const body: CreateSharedNasUploadRequest = { path, fileName, sizeBytes: file.size };
  const ticket = await request<SharedNasUploadTicket>(`${nasShare(share)}/uploads`, { method: 'POST', body: JSON.stringify(body) });
  const response = await fetch(ticket.uploadUrl, { method: 'PUT', body: file, headers: { 'content-type': 'application/octet-stream' } });
  if (!response.ok) {
    const failure = (await response.json().catch(() => ({}))) as SharedApiError;
    throw { code: failure.code ?? 'UPLOAD_FAILED', message: failure.message ?? `Tải tệp lên NAS thất bại (${response.status}).` } satisfies SharedApiError;
  }
}

/** Tải tệp trên NAS về máy. */
export async function openNasFile(share: string, path: string): Promise<void> {
  const ticket = await nasDownloadTicket(share, path, 'download');
  const link = document.createElement('a');
  link.href = ticket.downloadUrl;
  link.download = ticket.fileName;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
}

/** Đường về Tenant Portal cho nút Trang chủ trên thanh bên. */
export async function loadTenantHomePath(): Promise<string> {
  try {
    const response = await authFetch('/api/auth/v1/me');
    return response.ok ? '/applications' : '/';
  } catch {
    return '/';
  }
}

/** Id người đang đăng nhập, để biết ai đang giữ khoá tài liệu. */
export async function loadCurrentUserId(): Promise<string> {
  try {
    const response = await authFetch('/api/auth/v1/me');
    if (!response.ok) return '';
    const principal = (await response.json()) as { userId?: string; id?: string };
    return principal.userId ?? principal.id ?? '';
  } catch {
    return '';
  }
}

/* ------------------------------------------------------------ thư mục */

export const listFolders = () =>
  request<{ items: SharedFolder[] }>('/folders', { cache: 'no-store' }).then((body) => body.items);

export const createFolder = (body: CreateSharedFolderRequest) =>
  request<SharedFolder>('/folders', { method: 'POST', body: JSON.stringify(body) });

export const updateFolder = (id: string, body: UpdateSharedFolderRequest) =>
  request<SharedFolder>(`/folders/${id}`, { method: 'PATCH', body: JSON.stringify(body) });

/** Bật tắt cờ Trợ lý được đọc (chỉ quản trị kho). */
export const setFolderAssistantReadable = (id: string, readable: boolean) =>
  request<SharedFolder>(`/folders/${id}/${SHARED_FOLDER_ASSISTANT_SEGMENT}`, {
    method: 'PUT',
    body: JSON.stringify({ readable } satisfies SharedFolderAssistantRequest),
  });

/** Chuyển cả nhánh vào Thùng rác; trả số thư mục con và tài liệu đã chuyển theo. */
export const deleteFolder = (id: string) =>
  request<SharedFolderDeleteResult>(`/folders/${id}`, { method: 'DELETE' });

/* ------------------------------------------------------------ chia sẻ */

export const loadFolderSharing = (id: string) =>
  request<SharedFolderSharing>(`/folders/${id}/shares`, { cache: 'no-store' });

/** Thay toàn bộ chia sẻ đặt trên thư mục. */
export const saveFolderSharing = (id: string, shares: readonly SharedShareGrant[]) =>
  request<SharedFolderSharing>(`/folders/${id}/shares`, { method: 'PUT', body: JSON.stringify({ shares }) });

/** Người dùng, phòng ban, chức danh để chọn khi chia sẻ. */
export const loadDirectory = () => request<SharedDirectory>('/directory', { cache: 'no-store' });

/* ----------------------------------------------------------- tài liệu */

export const listDocuments = (query: SharedDocumentQuery) => {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== '') params.set(key, String(value));
  }
  const suffix = params.size ? `?${params}` : '';
  return request<{ items: SharedDocumentSummary[] }>(`/documents${suffix}`, {
    cache: 'no-store',
  }).then((body) => body.items);
};

export const loadDocument = (id: string) =>
  request<SharedDocumentDetail>(`/documents/${id}`, { cache: 'no-store' });

export const createDocument = (body: CreateSharedDocumentRequest) =>
  request<CreateSharedDocumentResponse>('/documents', {
    method: 'POST',
    body: JSON.stringify(body),
  });

export const updateDocument = (id: string, body: UpdateSharedDocumentRequest) =>
  request<SharedDocumentSummary>(`/documents/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  });

export const createVersion = (id: string, body: CreateSharedVersionRequest) =>
  request<SharedUploadTicket>(`/documents/${id}/versions`, {
    method: 'POST',
    body: JSON.stringify(body),
  });

export const completeUpload = (id: string, versionId: string, sizeBytes: number) =>
  request<SharedDocumentVersion>(`/documents/${id}/versions/${versionId}/complete`, {
    method: 'POST',
    body: JSON.stringify({ sizeBytes }),
  });

export const downloadTicket = (id: string, versionId?: string, mode: SharedDownloadMode = 'download') => {
  const params = new URLSearchParams();
  if (versionId) params.set('versionId', versionId);
  if (mode === 'preview') params.set('mode', 'preview');
  const suffix = params.size ? `?${params}` : '';
  return request<SharedDownloadTicket>(`/documents/${id}/download${suffix}`, { cache: 'no-store' });
};

export const lockDocument = (id: string) =>
  request<SharedDocumentSummary>(`/documents/${id}/lock`, { method: 'POST' });

export const unlockDocument = (id: string) =>
  request<SharedDocumentSummary>(`/documents/${id}/lock`, { method: 'DELETE' });

export const archiveDocument = (id: string) =>
  request<SharedDocumentSummary>(`/documents/${id}/archive`, { method: 'POST' });

export const restoreDocument = (id: string) =>
  request<SharedDocumentSummary>(`/documents/${id}/restore`, { method: 'POST' });

/** Chuyển tài liệu vào Thùng rác. */
export const deleteDocument = (id: string) => request<void>(`/documents/${id}`, { method: 'DELETE' });

/** Nhân bản vào cùng thư mục; tệp sao chép ngay trong kho. */
export const duplicateDocument = (id: string) =>
  request<SharedDocumentSummary>(`/documents/${id}/duplicate`, { method: 'POST' });

/* ---------------------------------------------------------- Thùng rác */

export const listTrash = () =>
  request<{ items: SharedTrashItem[] }>('/trash', { cache: 'no-store' }).then((body) => body.items);

type TrashRef = Pick<SharedTrashItem, 'kind' | 'id'>;

/** Về chỗ cũ, hoặc vào `targetFolderId` khi chỗ cũ không còn. */
export const restoreFromTrash = (item: TrashRef, body: RestoreSharedTrashRequest = {}) =>
  request<SharedTrashRestoreResult>(`/trash/${SHARED_TRASH_PATHS[item.kind]}/${item.id}/restore`, {
    method: 'POST',
    body: JSON.stringify(body),
  });

/** Xoá vĩnh viễn một mục: dòng dữ liệu và tệp trong kho. */
export const purgeFromTrash = (item: TrashRef) =>
  request<void>(`/trash/${SHARED_TRASH_PATHS[item.kind]}/${item.id}`, { method: 'DELETE' });

export const emptyTrash = () => request<EmptySharedTrashResult>('/trash', { method: 'DELETE' });

/** Chặng 2 của tải lên: trình duyệt `PUT` thẳng vào kho đối tượng qua URL ký sẵn. */
export async function uploadToStorage(uploadUrl: string, file: File): Promise<void> {
  const response = await fetch(uploadUrl, {
    method: 'PUT',
    body: file,
    headers: { 'content-type': contentTypeOf(file) },
  });
  if (!response.ok) {
    throw {
      code: 'UPLOAD_FAILED',
      message: `Tải tệp lên thất bại (${response.status}).`,
    } satisfies SharedApiError;
  }
}

/** Tải lên trọn ba chặng: xin URL, `PUT` tệp, báo xong. */
export async function uploadDocument(
  body: Omit<CreateSharedDocumentRequest, 'fileName' | 'contentType' | 'sizeBytes'>,
  file: File,
): Promise<CreateSharedDocumentResponse> {
  const created = await createDocument({
    ...body,
    fileName: file.name,
    contentType: contentTypeOf(file),
    sizeBytes: file.size,
  });
  try {
    await uploadToStorage(created.uploadUrl, file);
    // Chỉ báo xong sau khi PUT thành công; hỏng giữa chừng thì phiên bản ở lại
    // trạng thái "chưa tải lên xong" và không ai tải xuống được một tệp rỗng.
    await completeUpload(created.document.id, created.version.id, file.size);
  } catch (cause) {
    // Kèm id tài liệu đã tạo: lần tải lại điền tệp vào đúng tài liệu này, không tạo thêm.
    // Lấy từng trường: lỗi mạng là `Error`, `message` của nó không trải ra được.
    const error = cause as SharedApiError | undefined;
    throw { code: error?.code, message: error?.message, documentId: created.document.id } satisfies SharedApiError;
  }
  return created;
}

export async function uploadVersion(documentId: string, file: File, changeNote: string) {
  const ticket = await createVersion(documentId, {
    fileName: file.name,
    contentType: contentTypeOf(file),
    sizeBytes: file.size,
    changeNote,
  });
  await uploadToStorage(ticket.uploadUrl, file);
  return completeUpload(documentId, ticket.version.id, file.size);
}

/** Mở tệp: xem tại chỗ (`preview`) hoặc tải về. */
export async function openDocumentFile(
  id: string,
  versionId?: string,
  mode: SharedDownloadMode = 'download',
): Promise<SharedDownloadTicket> {
  const ticket = await downloadTicket(id, versionId, mode);
  if (mode === 'download') {
    const link = document.createElement('a');
    link.href = ticket.downloadUrl;
    link.download = ticket.fileName;
    link.rel = 'noopener';
    document.body.appendChild(link);
    link.click();
    link.remove();
  }
  return ticket;
}
