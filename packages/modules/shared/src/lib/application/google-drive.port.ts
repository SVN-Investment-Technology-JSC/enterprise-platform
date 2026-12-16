import type {
  GoogleDriveAppConfig,
  GoogleDriveFile,
  GoogleDriveListing,
} from '@enterprise-platform/contracts-shared';
import type { Readable } from 'node:stream';

/** Thông tin mã truy cập Google cấp. */
export interface GoogleTokenSet {
  readonly accessToken: string;
  readonly expiresInSeconds: number;
  /** Chỉ có ở lần đổi mã đầu tiên (hoặc khi xin lại quyền). */
  readonly refreshToken?: string;
  /** Các phạm vi Google thực sự cấp (người dùng có thể bỏ chọn một phần). */
  readonly scope: string;
}

/** Lỗi gọi Google: `status` là mã HTTP (0 khi không kết nối được), `reason` là mã lý do của Google nếu có. */
export class GoogleApiError extends Error {
  constructor(
    readonly status: number,
    readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = 'GoogleApiError';
  }

  /** Mã làm mới bị thu hồi hoặc hết hạn: phải kết nối lại. */
  get isRevoked(): boolean {
    return this.reason === 'invalid_grant';
  }

  get isNotFound(): boolean {
    return this.status === 404;
  }

  get isForbidden(): boolean {
    return this.status === 403;
  }

  get isUnauthorized(): boolean {
    return this.status === 401;
  }

  /** Lỗi tạm (mạng, 5xx, hạn mức Google): thử lại được. */
  get isTransient(): boolean {
    return this.status === 0 || this.status === 429 || this.status >= 500;
  }
}

export interface GoogleBrowseQuery {
  readonly view: 'mine' | 'shared' | 'recent';
  readonly parentId?: string;
  readonly search?: string;
  readonly pageToken?: string;
  readonly pageSize?: number;
}

export interface GoogleOpenedContent {
  /** 200 hoặc 206 (khi có `Range`). */
  readonly status: number;
  readonly body: Readable;
  readonly contentType: string;
  readonly contentLength?: number;
  readonly contentRange?: string;
}

export interface GoogleUploadInput {
  readonly name: string;
  readonly mimeType: string;
  readonly parentId?: string;
  readonly sizeBytes: number;
  /** Luồng nguồn (kho ERP, bộ nhớ...); đọc dần từng đoạn, không đọc cả vào bộ nhớ. */
  readonly body: AsyncIterable<Uint8Array | string>;
  readonly signal?: AbortSignal;
}

/**
 * Cổng nói chuyện với Google (OAuth và Drive API v3). Bản thật gọi HTTP; test dùng Google giả.
 * Mọi hàm ném `GoogleApiError` khi Google từ chối hoặc không kết nối được.
 */
export interface GoogleDriveGateway {
  authorizationUrl(
    config: Pick<GoogleDriveAppConfig, 'clientId' | 'redirectUri'>,
    params: { readonly state: string; readonly codeChallenge: string; readonly scopes: readonly string[]; readonly loginHint?: string },
  ): string;
  exchangeCode(config: GoogleDriveAppConfig, input: { readonly code: string; readonly codeVerifier: string }): Promise<GoogleTokenSet>;
  refresh(config: GoogleDriveAppConfig, refreshToken: string): Promise<Omit<GoogleTokenSet, 'refreshToken'>>;
  /** Thu hồi mã (mã làm mới hoặc mã truy cập) ở Google. Lỗi không quan trọng với người gọi. */
  revoke(token: string): Promise<void>;
  userInfo(accessToken: string): Promise<{ readonly sub: string; readonly email: string; readonly name?: string }>;
  list(accessToken: string, query: GoogleBrowseQuery): Promise<GoogleDriveListing>;
  /** Ném `GoogleApiError` 404 khi không có tệp hoặc tài khoản này không được thấy nó. */
  getFile(accessToken: string, fileId: string): Promise<GoogleDriveFile>;
  /** Tải nội dung (hoặc xuất, khi có `exportMimeType`) thành luồng; hỗ trợ `Range` cho tệp thường. */
  open(
    accessToken: string,
    fileId: string,
    options: { readonly exportMimeType?: string; readonly range?: string; readonly signal?: AbortSignal },
  ): Promise<GoogleOpenedContent>;
  /** Thư mục do ứng dụng tạo (tìm theo tên ở gốc Drive, chưa có thì tạo). */
  ensureFolder(accessToken: string, name: string): Promise<{ readonly id: string }>;
  /** Tải lên theo phiên có thể nối lại, từng đoạn; đứt mạng giữa chừng thì hỏi lại vị trí và gửi tiếp. */
  upload(accessToken: string, input: GoogleUploadInput): Promise<{ readonly id: string; readonly webViewLink?: string }>;
}

/** Cấu hình ứng dụng Google của SVN (Super admin). `undefined`: chưa cấu hình. */
export interface GoogleDriveAppConfigReader {
  config(): Promise<GoogleDriveAppConfig | undefined>;
}

/** Tính năng bật cho công ty (`feature.google_drive`). Không hỏi được Platform thì coi như tắt. */
export interface GoogleDriveFeatureReader {
  enabled(tenantId: string): Promise<boolean>;
}

export const GOOGLE_DRIVE_GATEWAY = Symbol('GOOGLE_DRIVE_GATEWAY');
