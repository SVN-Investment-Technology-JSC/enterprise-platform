/**
 * Ứng dụng OAuth Google dùng chung của SVN cho "Google Drive cá nhân" (khu Tài liệu), cấu hình ở Super admin (chỉ web).
 * Thiết kế: docs/google-drive-ca-nhan.md.
 */
export const PLATFORM_GOOGLE_DRIVE_ENDPOINT = '/api/platform/v1/platform-settings/google-drive';

/**
 * - `picker`: chọn tệp bằng Google Picker, scope `drive.file` (dùng ngay, không cần xác minh nặng);
 * - `browse`: duyệt đầy đủ Của tôi / Được chia sẻ / Gần đây, scope `drive.readonly` (cần ứng dụng Google đã xác minh).
 */
export type PlatformGoogleDriveMode = 'picker' | 'browse';
export const PLATFORM_GOOGLE_DRIVE_MODES: readonly PlatformGoogleDriveMode[] = ['picker', 'browse'];

export interface PlatformGoogleDriveSettings {
  readonly clientId: string | null;
  /** Mã bí mật chỉ ghi, không bao giờ trả lại; chỉ báo đã đặt hay chưa. */
  readonly clientSecretSet: boolean;
  /** Khoá trình duyệt dùng cho Google Picker (hạn chế theo tên miền ở Google Cloud). */
  readonly pickerApiKey: string | null;
  /** Số dự án Google Cloud (App ID của Picker). */
  readonly pickerAppId: string | null;
  readonly mode: PlatformGoogleDriveMode;
  /** Địa chỉ chuyển hướng cuối cho ứng dụng di động (deep link). */
  readonly mobileReturnUrl: string | null;
  /** Địa chỉ ERP mà Google gọi lại sau khi đồng ý (phải khai ở Google Cloud). */
  readonly redirectUri: string | null;
  /** Khoá mã hoá `GOOGLE_DRIVE_SECRET_KEY` đã đặt trên máy chủ chưa (chưa có thì không lưu được mã bí mật). */
  readonly encryptionAvailable: boolean;
  readonly configured: boolean;
  readonly updatedAt: string | null;
}

export interface SavePlatformGoogleDriveRequest {
  readonly clientId?: string | null;
  /** Vắng: giữ nguyên. Chuỗi rỗng: xoá. */
  readonly clientSecret?: string;
  readonly pickerApiKey?: string | null;
  readonly pickerAppId?: string | null;
  readonly mode?: PlatformGoogleDriveMode;
  readonly mobileReturnUrl?: string | null;
  readonly redirectUri?: string | null;
}

export function isPlatformGoogleDriveSettings(value: unknown): value is PlatformGoogleDriveSettings {
  return typeof value === 'object' && value !== null && typeof (value as { configured?: unknown }).configured === 'boolean';
}
