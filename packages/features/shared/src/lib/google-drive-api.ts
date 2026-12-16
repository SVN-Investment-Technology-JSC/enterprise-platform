import {
  GOOGLE_DRIVE_API_PATH,
  type AddGoogleDriveShortcutsRequest,
  type AddGoogleDriveShortcutsResult,
  type ExportToGoogleDriveRequest,
  type GoogleDriveConnectRequest,
  type GoogleDriveConnectResult,
  type GoogleDriveExportFormat,
  type GoogleDriveFile,
  type GoogleDriveListing,
  type GoogleDrivePickerSession,
  type GoogleDriveShortcut,
  type GoogleDriveStatus,
  type GoogleDriveTransfer,
  type GoogleDriveTransferBatch,
  type GoogleDriveViewAccess,
  type ImportGoogleDriveRequest,
} from '@enterprise-platform/contracts-shared';
import { request } from './shared-api';

const BASE = `/${GOOGLE_DRIVE_API_PATH}`;
const API_ROOT = '/api/shared/v1';

export const loadDriveStatus = () => request<GoogleDriveStatus>(`${BASE}/status`, { cache: 'no-store' });
export const startDriveConnect = (body: GoogleDriveConnectRequest = {}) =>
  request<GoogleDriveConnectResult>(`${BASE}/connect`, { method: 'POST', body: JSON.stringify(body) });
export const disconnectDrive = () => request<void>(`${BASE}/connection`, { method: 'DELETE' });
export const loadPickerSession = () => request<GoogleDrivePickerSession>(`${BASE}/picker-session`, { method: 'POST' });

export const browseDrive = (params: { view: string; parentId?: string; q?: string; pageToken?: string }) => {
  const query = new URLSearchParams({ view: params.view });
  if (params.parentId) query.set('parentId', params.parentId);
  if (params.q) query.set('q', params.q);
  if (params.pageToken) query.set('pageToken', params.pageToken);
  return request<GoogleDriveListing>(`${BASE}/files?${query}`, { cache: 'no-store' });
};
export const browseDriveFolders = (parentId?: string) =>
  request<{ items: GoogleDriveFile[] }>(`${BASE}/folders${parentId ? `?${new URLSearchParams({ parentId })}` : ''}`, { cache: 'no-store' });

export const loadShortcuts = (params: { folderId?: string; q?: string } = {}) => {
  const query = new URLSearchParams();
  if (params.folderId) query.set('folderId', params.folderId);
  if (params.q) query.set('q', params.q);
  const text = query.toString();
  return request<{ items: GoogleDriveShortcut[] }>(`${BASE}/shortcuts${text ? `?${text}` : ''}`, { cache: 'no-store' });
};
export const addShortcuts = (body: AddGoogleDriveShortcutsRequest) =>
  request<AddGoogleDriveShortcutsResult>(`${BASE}/shortcuts`, { method: 'POST', body: JSON.stringify(body) });
export const moveShortcut = (id: string, folderId: string | null) =>
  request<GoogleDriveShortcut>(`${BASE}/shortcuts/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ folderId }) });
export const removeShortcut = (id: string) => request<void>(`${BASE}/shortcuts/${encodeURIComponent(id)}`, { method: 'DELETE' });
export const refreshShortcuts = (ids?: readonly string[]) =>
  request<{ items: GoogleDriveShortcut[] }>(`${BASE}/shortcuts/refresh`, { method: 'POST', body: JSON.stringify({ ids }) });
export const shortcutAccess = (id: string) =>
  request<GoogleDriveViewAccess>(`${BASE}/shortcuts/${encodeURIComponent(id)}/access`, { cache: 'no-store' });

/** Địa chỉ nội dung tệp (luồng chuyển tiếp bằng token Google của chính người xem; không có bản sao ở ERP). */
export function shortcutContentUrl(id: string, mode: 'preview' | 'download', format?: GoogleDriveExportFormat): string {
  const query = new URLSearchParams({ mode });
  if (format) query.set('format', format);
  return `${API_ROOT}${BASE}/shortcuts/${encodeURIComponent(id)}/content?${query}`;
}

/** Tải tệp về máy (trình duyệt tự lưu theo `Content-Disposition`). */
export function downloadShortcut(id: string, format?: GoogleDriveExportFormat): void {
  const link = document.createElement('a');
  link.href = shortcutContentUrl(id, 'download', format);
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
}

export const importFromDrive = (body: ImportGoogleDriveRequest) =>
  request<GoogleDriveTransferBatch>(`${BASE}/imports`, { method: 'POST', body: JSON.stringify(body) });
export const exportToDrive = (body: ExportToGoogleDriveRequest) =>
  request<GoogleDriveTransferBatch>(`${BASE}/exports`, { method: 'POST', body: JSON.stringify(body) });
export const loadTransfers = (batchId?: string) =>
  request<{ items: GoogleDriveTransfer[] }>(`${BASE}/transfers${batchId ? `?${new URLSearchParams({ batchId })}` : ''}`, { cache: 'no-store' });
export const retryTransfer = (id: string) => request<void>(`${BASE}/transfers/${encodeURIComponent(id)}/retry`, { method: 'POST' });
export const removeTransfer = (id: string) => request<void>(`${BASE}/transfers/${encodeURIComponent(id)}`, { method: 'DELETE' });
