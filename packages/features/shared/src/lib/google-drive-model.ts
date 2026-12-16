import {
  isGoogleAppMime,
  type GoogleDriveShortcut,
  type GoogleDriveShortcutStatus,
  type GoogleDriveStatus,
  type GoogleDriveTransfer,
  type SharedCapabilities,
  type SharedFolder,
} from '@enterprise-platform/contracts-shared';
import { rightsOf } from './context-menu.model';

export type DriveTab = 'shortcuts' | 'mine' | 'shared' | 'recent' | 'transfers';

/** Các mục duyệt toàn Drive: chỉ hiện khi kết nối có quyền đọc rộng (chế độ duyệt đầy đủ). */
export const BROWSE_TABS: readonly DriveTab[] = ['mine', 'shared', 'recent'];

export const TAB_LABELS: Readonly<Record<DriveTab, string>> = {
  shortcuts: 'Lối tắt',
  mine: 'Của tôi',
  shared: 'Được chia sẻ với tôi',
  recent: 'Gần đây',
  transfers: 'Việc nhập, xuất',
};

/** Các tab đang dùng được theo trạng thái kết nối. Chưa kết nối thì chỉ còn trang kết nối (không tab). */
export function visibleTabs(status: GoogleDriveStatus | undefined, transferCount: number): DriveTab[] {
  if (!status?.enabled || !status.connected) return [];
  const tabs: DriveTab[] = ['shortcuts'];
  if (status.canBrowse) tabs.push(...BROWSE_TABS);
  if (transferCount > 0) tabs.push('transfers');
  return tabs;
}

/** Đọc hash `google-drive/<tab>` hay `google-drive/add`, `google-drive/connect` (từ tìm nhanh, liên kết). */
export function parseDriveHash(sub: string | undefined): { tab?: DriveTab; action?: 'add' | 'connect' } {
  if (sub === 'add') return { action: 'add' };
  if (sub === 'connect') return { action: 'connect' };
  const tab = (['shortcuts', 'mine', 'shared', 'recent', 'transfers'] as const).find((item) => item === sub);
  return tab ? { tab } : {};
}

export function shortcutStatusLabel(status: GoogleDriveShortcutStatus): string {
  switch (status) {
    case 'ok':
      return 'Mở được';
    case 'no_access':
    case 'missing':
      return 'Không còn truy cập được';
    default:
      return 'Chưa kiểm tra';
  }
}

export function transferStatusLabel(item: Pick<GoogleDriveTransfer, 'status' | 'direction'>): string {
  if (item.status === 'queued') return 'Đang chờ';
  if (item.status === 'running') return item.direction === 'import' ? 'Đang nhập' : 'Đang xuất';
  return item.status === 'done' ? 'Xong' : 'Lỗi';
}

/** Thư mục Tài liệu mà người dùng được thêm lối tắt hay nhập bản sao vào (quyền ghi như tải tài liệu lên). */
export function writableFolders(folders: readonly SharedFolder[], capabilities: SharedCapabilities): SharedFolder[] {
  return folders.filter((folder) => folder.isActive !== false && rightsOf(capabilities, folder.access).write);
}

/** Tệp Google Docs/Sheets/Slides cần chọn định dạng khi nhập bản sao. */
export function needsExportFormat(files: readonly { readonly mimeType: string }[]): boolean {
  return files.some((file) => isGoogleAppMime(file.mimeType));
}

export function isInFolder(shortcut: Pick<GoogleDriveShortcut, 'folderId'>, folderId: string | undefined): boolean {
  return (shortcut.folderId ?? undefined) === folderId;
}

/** Tên vị trí của lối tắt: thư mục Tài liệu hoặc "Chỉ của tôi". */
export function shortcutPlace(shortcut: Pick<GoogleDriveShortcut, 'folderId'>, folders: readonly SharedFolder[]): string {
  if (!shortcut.folderId) return 'Chỉ của tôi';
  return folders.find((folder) => folder.id === shortcut.folderId)?.name ?? 'Thư mục Tài liệu';
}
