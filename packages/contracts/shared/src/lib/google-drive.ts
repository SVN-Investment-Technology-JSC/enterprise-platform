/**
 * Hợp đồng "Google Drive cá nhân" của khu Tài liệu: mỗi người dùng tự kết nối Google Drive của mình, thêm LỐI TẮT tới tệp
 * trên Drive (chỉ lưu thông tin tham chiếu, tệp vẫn ở Google), tuỳ chọn nhập bản sao vào Tài liệu và xuất tệp ERP lên Drive.
 * Chi tiết thiết kế: docs/google-drive-ca-nhan.md.
 */

/** Khoá tính năng theo tenant (Super admin bật/tắt; mặc định tắt). */
export const GOOGLE_DRIVE_FEATURE_KEY = 'feature.google_drive';

/** Đường dẫn gốc của API (sau `/api/shared/v1`). */
export const GOOGLE_DRIVE_API_PATH = 'google-drive';

/** Phạm vi OAuth của Google dùng cho từng mức. */
export const GOOGLE_DRIVE_SCOPES = {
  /** Chỉ tệp người dùng chọn qua Google Picker hoặc tệp ERP tạo ra. Không thuộc nhóm "restricted". */
  file: 'https://www.googleapis.com/auth/drive.file',
  /** Duyệt và đọc toàn bộ Drive (nhóm restricted: cần Google xác minh ứng dụng). */
  readonly: 'https://www.googleapis.com/auth/drive.readonly',
  email: 'https://www.googleapis.com/auth/userinfo.email',
  profile: 'https://www.googleapis.com/auth/userinfo.profile',
} as const;

/**
 * Chế độ do Super admin chọn cho cả hệ thống:
 * - `picker`: chọn tệp bằng Google Picker, scope `drive.file` (dùng ngay, không cần xác minh nặng);
 * - `browse`: duyệt đầy đủ Của tôi / Được chia sẻ / Gần đây, scope `drive.readonly` (cần ứng dụng Google đã xác minh).
 */
export type GoogleDriveAccessMode = 'picker' | 'browse';
export const GOOGLE_DRIVE_ACCESS_MODES: readonly GoogleDriveAccessMode[] = ['picker', 'browse'];

/** Mức quyền thực tế của một kết nối. */
export type GoogleDriveScopeLevel = 'file' | 'readonly';

export type GoogleDriveConnectionState = 'active' | 'revoked' | 'error';

export interface GoogleDriveStatus {
  /** Tính năng bật cho công ty VÀ ứng dụng Google đã cấu hình. Sai thì giao diện ẩn hoàn toàn. */
  readonly enabled: boolean;
  readonly mode: GoogleDriveAccessMode;
  readonly connected: boolean;
  readonly email?: string;
  readonly displayName?: string;
  readonly state?: GoogleDriveConnectionState;
  /** Mức quyền của kết nối hiện có. */
  readonly scopeLevel?: GoogleDriveScopeLevel;
  /** Duyệt được Drive trong ERP (chế độ `browse` và kết nối đã có `drive.readonly`). */
  readonly canBrowse: boolean;
  /** Chế độ `browse` đã bật nhưng kết nối cũ chỉ có quyền hẹp: hiện nút "Cấp thêm quyền". */
  readonly needsMorePermission: boolean;
  /** Chọn tệp bằng Google Picker dùng được (đã cấu hình khoá trình duyệt và mã ứng dụng). */
  readonly pickerAvailable: boolean;
  readonly lastError?: string;
}

export interface GoogleDriveFile {
  readonly id: string;
  readonly name: string;
  readonly mimeType: string;
  readonly isFolder: boolean;
  readonly sizeBytes?: number;
  readonly modifiedAt?: string;
  readonly webViewLink?: string;
  readonly iconLink?: string;
  readonly thumbnailLink?: string;
  readonly owner?: string;
  /** Tệp Google Docs/Sheets/Slides (không có kích thước, phải xuất sang định dạng khác khi nhập bản sao). */
  readonly isGoogleApp: boolean;
}

export type GoogleDriveBrowseView = 'mine' | 'shared' | 'recent';
export const GOOGLE_DRIVE_BROWSE_VIEWS: readonly GoogleDriveBrowseView[] = ['mine', 'shared', 'recent'];

export interface GoogleDriveListing {
  readonly items: readonly GoogleDriveFile[];
  readonly nextPageToken?: string;
}

/** Tình trạng truy cập đã biết lần kiểm tra gần nhất. */
export type GoogleDriveShortcutStatus = 'ok' | 'no_access' | 'missing' | 'unknown';

export interface GoogleDriveShortcut {
  readonly id: string;
  readonly driveFileId: string;
  readonly name: string;
  readonly mimeType: string;
  readonly isFolder: boolean;
  readonly webViewLink: string | null;
  readonly iconLink: string | null;
  readonly thumbnailLink: string | null;
  /** Tên chủ tệp trên Drive (theo Google). */
  readonly driveOwner: string | null;
  readonly driveModifiedAt: string | null;
  readonly status: GoogleDriveShortcutStatus;
  readonly checkedAt: string | null;
  /** Thư mục Tài liệu chứa lối tắt; `null` là chỉ nằm trong "Google Drive của tôi". */
  readonly folderId: string | null;
  readonly ownerUserId: string;
  readonly ownerName: string;
  /** Lối tắt của chính người xem (được làm mới, chuyển, gỡ). */
  readonly mine: boolean;
  readonly createdAt: string;
}

export interface AddGoogleDriveShortcutsRequest {
  readonly fileIds: readonly string[];
  /** Thư mục Tài liệu muốn đặt lối tắt vào (cần quyền ghi ở thư mục đó). Trống là chỉ trong Google Drive của tôi. */
  readonly folderId?: string | null;
}

export interface AddGoogleDriveShortcutsResult {
  readonly added: readonly GoogleDriveShortcut[];
  readonly failed: readonly { readonly fileId: string; readonly message: string }[];
}

export interface UpdateGoogleDriveShortcutRequest {
  /** Chuyển sang thư mục khác; `null` là đưa về chỉ trong Google Drive của tôi. */
  readonly folderId: string | null;
}

/**
 * Tình trạng của NGƯỜI ĐANG XEM với một lối tắt, tính theo tài khoản Google của chính họ:
 * - `ok`: xem được ngay;
 * - `not_connected`: chưa kết nối Google ("Kết nối Google Drive để xem");
 * - `no_access`: đã kết nối nhưng tài khoản Google đó không có quyền trên tệp ("hãy nhờ chủ tệp chia sẻ");
 * - `needs_grant`: quyền hẹp (`drive.file`): người xem phải cho ERP mở tệp này bằng Google Picker (một chạm) rồi xem được;
 * - `unavailable`: Google không trả lời, hoặc tính năng chưa sẵn sàng.
 */
export type GoogleDriveViewState = 'ok' | 'not_connected' | 'no_access' | 'needs_grant' | 'unavailable';

export interface GoogleDriveViewAccess {
  readonly state: GoogleDriveViewState;
  /** Email Google của CHÍNH người xem (không bao giờ là của người tạo lối tắt). */
  readonly email?: string;
  readonly scopeLevel?: GoogleDriveScopeLevel;
  readonly mode: GoogleDriveAccessMode;
  readonly pickerAvailable: boolean;
  readonly shortcutId: string;
  readonly driveFileId: string;
  /** Có khi `ok`: tên, loại nội dung và dung lượng của tệp (hoặc của bản xuất khi là Google Docs/Sheets/Slides). */
  readonly preview?: {
    readonly fileName: string;
    readonly contentType: string;
    readonly sizeBytes?: number;
    readonly isFolder: boolean;
    /** Tệp Google Docs/Sheets/Slides: xem bằng bản xuất, tải về chọn định dạng. */
    readonly isGoogleApp: boolean;
  };
  readonly message: string | null;
}

/** Nhập bản sao: tệp thường tải nguyên bản; Google Docs/Sheets/Slides xuất sang định dạng chọn. */
export type GoogleDriveExportFormat = 'office' | 'pdf';

export interface ImportGoogleDriveRequest {
  readonly fileIds: readonly string[];
  readonly folderId: string;
  readonly exportFormat?: GoogleDriveExportFormat;
}

export interface ExportToGoogleDriveRequest {
  readonly documentIds: readonly string[];
  /** Thư mục đích trên Drive; trống là thư mục "SVN ERP" do ứng dụng tạo. */
  readonly destinationFolderId?: string | null;
}

export type GoogleDriveTransferDirection = 'import' | 'export';
export type GoogleDriveTransferStatus = 'queued' | 'running' | 'done' | 'failed';

export interface GoogleDriveTransfer {
  readonly id: string;
  readonly batchId: string;
  readonly direction: GoogleDriveTransferDirection;
  readonly status: GoogleDriveTransferStatus;
  readonly name: string;
  readonly sizeBytes: number | null;
  readonly error: string | null;
  /** Nhập: tài liệu đã tạo. Xuất: tài liệu nguồn. */
  readonly documentId: string | null;
  readonly driveFileId: string | null;
  readonly webViewLink: string | null;
  readonly attempts: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface GoogleDriveTransferBatch {
  readonly batchId: string;
  readonly items: readonly GoogleDriveTransfer[];
}

/** Thông tin để trình duyệt mở Google Picker (mã truy cập ngắn hạn của chính người dùng). */
export interface GoogleDrivePickerSession {
  readonly accessToken: string;
  readonly expiresInSeconds: number;
  readonly clientId: string;
  readonly apiKey: string;
  readonly appId: string;
}

export interface GoogleDriveConnectRequest {
  /** Quay lại đâu sau khi Google xong: trang web (mặc định) hoặc ứng dụng di động qua deep link do Super admin cấu hình. */
  readonly returnTo?: 'web' | 'mobile';
  /** Chỉ xin quyền hẹp ngay cả khi chế độ `browse` bật (mặc định theo chế độ). */
  readonly level?: GoogleDriveScopeLevel;
}

export interface GoogleDriveConnectResult {
  readonly authUrl: string;
}

/* ---------- Cấu hình ứng dụng Google của SVN: kiểu phía Super admin ở contracts-identity (platform-google-drive.ts) ---------- */

/** Thân route nội bộ `GET /api/platform/internal/v1/google-drive/app` (service token): shared-api đọc cấu hình đã giải mã. */
export interface GoogleDriveAppConfig {
  readonly configured: boolean;
  readonly clientId: string;
  readonly clientSecret: string;
  readonly pickerApiKey: string | null;
  readonly pickerAppId: string | null;
  readonly mode: GoogleDriveAccessMode;
  readonly mobileReturnUrl: string | null;
  readonly redirectUri: string | null;
}

/* ------------------------------ Định dạng Google Apps ------------------------------ */

export const GOOGLE_FOLDER_MIME = 'application/vnd.google-apps.folder';
export const GOOGLE_SHORTCUT_MIME = 'application/vnd.google-apps.shortcut';

export interface GoogleAppExport {
  readonly mimeType: string;
  readonly extension: string;
}

/** Google Docs/Sheets/Slides/Drawings → định dạng xuất. `office` là docx/xlsx/pptx. */
const OFFICE = {
  'application/vnd.google-apps.document': {
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    extension: 'docx',
  },
  'application/vnd.google-apps.spreadsheet': {
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    extension: 'xlsx',
  },
  'application/vnd.google-apps.presentation': {
    mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    extension: 'pptx',
  },
  'application/vnd.google-apps.drawing': { mimeType: 'image/png', extension: 'png' },
} as const satisfies Record<string, GoogleAppExport>;

const PDF: GoogleAppExport = { mimeType: 'application/pdf', extension: 'pdf' };

export function isGoogleAppMime(mimeType: string): boolean {
  return mimeType.startsWith('application/vnd.google-apps.') && mimeType !== GOOGLE_FOLDER_MIME;
}

/** Định dạng xuất của một tệp Google Apps; `undefined` khi loại này không xuất được (Form, Site, ...). */
export function googleAppExport(mimeType: string, format: GoogleDriveExportFormat): GoogleAppExport | undefined {
  if (!(mimeType in OFFICE)) return undefined;
  return format === 'pdf' ? PDF : OFFICE[mimeType as keyof typeof OFFICE];
}

/** Tên tệp sau khi xuất: thêm đuôi nếu tên chưa có. */
export function exportedFileName(name: string, target: GoogleAppExport): string {
  const suffix = `.${target.extension}`;
  return name.toLowerCase().endsWith(suffix) ? name : `${name}${suffix}`;
}

/** Trần dung lượng một lượt xem hoặc tải qua ERP (tệp lớn hơn thì mở trực tiếp trên Google). */
export const GOOGLE_DRIVE_STREAM_MAX_BYTES = 1024 * 1024 * 1024;

/** Bản xuất để XEM trong ERP: Docs và Slides sang PDF (giữ bố cục), Sheets sang xlsx (xem dạng bảng), Drawings sang ảnh. */
export function googleAppPreviewExport(mimeType: string): GoogleAppExport | undefined {
  if (mimeType === 'application/vnd.google-apps.document' || mimeType === 'application/vnd.google-apps.presentation') return PDF;
  return googleAppExport(mimeType, 'office');
}
