/**
 * Ứng dụng đối tác MISA dùng chung của SVN cho "Kết nối AMIS Kế toán" (Kho), cấu hình ở Super admin (chỉ web).
 * Thiết kế: docs/amis-ke-toan.md.
 */
export const PLATFORM_AMIS_ENDPOINT = '/api/platform/v1/platform-settings/amis';

/** Địa chỉ Open API của MISA theo tài liệu V1.0.0. */
export const AMIS_DEFAULT_BASE_URL = 'https://developer.misa.vn/apis';

export interface PlatformAmisSettings {
  /** Client ID chỉ ghi, không bao giờ trả lại; chỉ báo đã đặt và 4 ký tự cuối để nhận ra. */
  readonly clientIdSet: boolean;
  readonly clientIdHint: string | null;
  readonly baseUrl: string;
  /** Khoá mã hoá `AMIS_SECRET_KEY` đã đặt trên máy chủ chưa (chưa có thì không lưu được Client ID). */
  readonly encryptionAvailable: boolean;
  readonly configured: boolean;
  readonly updatedAt: string | null;
}

export interface SavePlatformAmisRequest {
  /** Vắng: giữ nguyên. Chuỗi rỗng: xoá. */
  readonly clientId?: string;
  readonly baseUrl?: string | null;
}

/** Cấu hình đã giải mã cấp cho `inventory-api` qua route nội bộ (service token). */
export interface PlatformAmisInternalConfig {
  readonly configured: true;
  readonly clientId: string;
  readonly baseUrl: string;
}

export function isPlatformAmisSettings(value: unknown): value is PlatformAmisSettings {
  return typeof value === 'object' && value !== null && typeof (value as { configured?: unknown }).configured === 'boolean'
    && typeof (value as { clientIdSet?: unknown }).clientIdSet === 'boolean';
}
