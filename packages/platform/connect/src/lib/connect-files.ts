import { isChatAllowedType, isChatImageType } from '@enterprise-platform/contracts-chat';

/** Tệp khách gửi vào: chặt hơn chat nội bộ (không nhận tệp nén, không nhận tệp không rõ loại). */
const CUSTOMER_TYPES: ReadonlySet<string> = new Set([
  'image/png', 'image/jpeg', 'image/webp', 'image/gif', 'application/pdf',
  'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-powerpoint', 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'text/plain', 'text/csv',
  // Ghi âm / quay video ngắn từ trình duyệt hoặc ứng dụng.
  'audio/webm', 'audio/ogg', 'audio/mp4', 'audio/mpeg', 'audio/aac', 'video/mp4', 'video/webm', 'video/quicktime',
]);

/** Tệp "nhạy cảm" (tài liệu, bảng tính, văn bản): khi công ty bật "chỉ khách đã xác minh gửi tệp", khách vãng lai chỉ gửi được ảnh, âm thanh và video. */
export function isSensitiveCustomerFile(contentType: string): boolean {
  const type = contentType.toLowerCase();
  return !(isChatImageType(type) || type.startsWith('audio/') || type.startsWith('video/'));
}

export const DEFAULT_CONNECT_FILE_MB = 25;

export function customerFileTypeAllowed(contentType: string): boolean {
  return CUSTOMER_TYPES.has(contentType.toLowerCase());
}

export function staffFileTypeAllowed(contentType: string): boolean {
  return isChatAllowedType(contentType);
}

export const isImageType = isChatImageType;

/** Tên tệp an toàn để làm khoá trong kho và để tải về. */
export function cleanFileName(value: unknown): string | null {
  const raw = typeof value === 'string' ? value : '';
  const base = raw.split(/[\\/]/).pop() ?? '';
  const printable = [...base].filter((char) => {
    const code = char.codePointAt(0) ?? 0;
    return code >= 32 && code !== 127 && !(code >= 0x200b && code <= 0x200f) && !(code >= 0x202a && code <= 0x202e);
  });
  const cleaned = printable.join('').replace(/\s+/g, ' ').trim();
  if (!cleaned) return null;
  return cleaned.length > 200 ? cleaned.slice(cleaned.length - 200) : cleaned;
}

export function storageSafeName(name: string): string {
  return name.normalize('NFKD').replace(/[^\w.-]+/g, '_').replace(/_+/g, '_').slice(-120) || 'file';
}

/**
 * Đoạn cuối của khoá object. Tenant mã hoá tin nhắn thì tên tệp gốc đã mã hoá trong DB, nên khoá (cột `storage_key` bản rõ, và trong kho)
 * chỉ giữ phần mở rộng (`file.pdf`) để không lộ tên tệp.
 */
export function connectStorageName(name: string, encrypting: boolean): string {
  if (!encrypting) return storageSafeName(name);
  const ext = /\.([A-Za-z0-9]{1,10})$/.exec(name)?.[1];
  return ext ? `file.${ext.toLowerCase()}` : 'file';
}

/**
 * Điểm móc quét virus. CHƯA CÓ hạ tầng quét (ClamAV...) nên bản mặc định không quét: tệp giữ `scan_status = 'not_scanned'`
 * và giao diện nhân viên ghi rõ. Cắm bộ quét thật bằng cách cung cấp `FileScanner` khác trong module (docs/svn-connect.md).
 */
export interface FileScanner {
  readonly enabled: boolean;
  scan(storageKey: string): Promise<'clean' | 'infected' | 'error' | 'not_scanned'>;
}

export class NoopFileScanner implements FileScanner {
  readonly enabled = false;
  async scan(): Promise<'not_scanned'> {
    return 'not_scanned';
  }
}

/** Kho đối tượng: tập con của S3ObjectStorage mà Connect dùng. */
export interface ConnectStorage {
  /** `sizeBytes`: ghim `content-length` vào chữ ký để URL chỉ nhận đúng số byte đã khai (không tải tệp lớn tuỳ ý). */
  createUploadUrl(input: { readonly key: string; readonly contentType: string; readonly expiresInSeconds?: number; readonly sizeBytes?: number }): Promise<string>;
  createDownloadUrl(
    key: string,
    expiresInSeconds?: number,
    options?: { readonly inline?: boolean; readonly attachment?: boolean; readonly contentType?: string; readonly fileName?: string },
  ): Promise<string>;
  objectMetadata(key: string): Promise<{ sizeBytes: number; contentType: string }>;
  deleteObjects(keys: readonly string[]): Promise<{ readonly failed: readonly string[] }>;
}
