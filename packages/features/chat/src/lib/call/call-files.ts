import { CALL_FILE_MAX_BYTES, CALL_FILE_MAX_COUNT } from '@enterprise-platform/contracts-realtime';

/**
 * Luật cho tệp gửi trong chat cuộc gọi (kiểm ở người gửi VÀ người nhận: người nhận không tin người gửi). Tệp đi thẳng qua phòng LiveKit,
 * chỉ nằm trong bộ nhớ trình duyệt của những người đang trong cuộc; không bao giờ tự mở.
 */

/** Tổng dung lượng tệp một trình duyệt giữ trong bộ nhớ cho MỘT cuộc gọi (gửi + nhận); quá thì từ chối tệp mới. */
export const CALL_FILE_TOTAL_MAX_BYTES = 200 * 1024 * 1024;

const MB = 1024 * 1024;
export const CALL_FILE_MAX_LABEL = `${CALL_FILE_MAX_BYTES / MB} MB`;

/** Tệp chạy được / có kịch bản: không nhận, không gửi (khớp tinh thần luật tệp của chat công việc: chặn .exe, .html, .svg). */
const BLOCKED_EXTENSIONS: ReadonlySet<string> = new Set([
  'exe', 'msi', 'bat', 'cmd', 'com', 'scr', 'pif', 'dll', 'lnk', 'reg', 'hta', 'cpl', 'msc',
  'js', 'mjs', 'cjs', 'vbs', 'vbe', 'wsf', 'wsh', 'ps1', 'psm1', 'sh', 'jar', 'apk', 'appimage',
  'html', 'htm', 'xhtml', 'svg', 'swf',
]);

const TYPE_BY_EXTENSION: Readonly<Record<string, string>> = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  avif: 'image/avif',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  m4a: 'audio/mp4',
  ogg: 'audio/ogg',
  txt: 'text/plain',
  csv: 'text/csv',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  zip: 'application/zip',
  rar: 'application/vnd.rar',
  '7z': 'application/x-7z-compressed',
};

const GENERIC_TYPE = 'application/octet-stream';
const SAFE_TYPE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,60}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,100}$/;
const SCRIPTABLE_TYPE = /(html|xml|javascript|ecmascript|svg|x-sh|x-msdownload|x-msdos)/;

export function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 && dot < name.length - 1 ? name.slice(dot + 1).toLowerCase() : '';
}

/** Tên tệp an toàn để hiện và để đặt tên khi tải về: bỏ đường dẫn, ký tự điều khiển/cấm, cắt độ dài nhưng giữ đuôi. */
export function sanitizeFileName(raw: unknown): string {
  const text = typeof raw === 'string' ? raw : '';
  // Bỏ phần thư mục (cả / lẫn \), ký tự điều khiển, ký tự bị cấm trong tên tệp Windows và ký tự đảo chiều chữ (RLO) hay dùng để giả đuôi tệp.
  // eslint-disable-next-line no-control-regex
  const base = (text.split(/[\\/]/).pop() ?? '').replace(/[\u0000-\u001f\u007f<>:"|?*‪-‮⁦-⁩]/g, '').replace(/\s+/g, ' ').trim().replace(/^\.+/, '');
  if (!base) return 'tep';
  if (base.length <= 120) return base;
  const extension = extensionOf(base);
  const tail = extension && extension.length <= 12 ? `.${extension}` : '';
  return `${base.slice(0, 120 - tail.length)}${tail}`;
}

/** Loại nội dung: theo đuôi tệp nếu biết, không thì theo loại người gửi khai nếu hợp lệ và không chạy được/kịch bản, còn lại là loại chung. */
export function fileTypeOf(name: string, declared?: string): string {
  const byExtension = TYPE_BY_EXTENSION[extensionOf(name)];
  if (byExtension) return byExtension;
  const type = (declared ?? '').split(';')[0].trim().toLowerCase();
  return SAFE_TYPE.test(type) && !SCRIPTABLE_TYPE.test(type) ? type : GENERIC_TYPE;
}

/** Lý do một tệp không gửi/nhận được, hoặc `null` nếu hợp lệ. `name` là tên đã làm sạch. */
export function problemOfCallFile(file: { readonly name: string; readonly size: number }): string | null {
  const label = file.name || 'Tệp';
  if (!Number.isFinite(file.size) || file.size <= 0) return `${label}: tệp rỗng, không gửi được.`;
  if (file.size > CALL_FILE_MAX_BYTES) return `${label}: vượt quá ${CALL_FILE_MAX_LABEL}, không gửi được.`;
  if (BLOCKED_EXTENSIONS.has(extensionOf(label))) return `${label}: loại tệp này không gửi được trong cuộc gọi.`;
  return null;
}

export const CALL_FILE_TOO_MANY = `Mỗi lượt chỉ gửi tối đa ${CALL_FILE_MAX_COUNT} tệp.`;
export const CALL_FILE_MEMORY_FULL = 'Bộ nhớ chứa tệp của cuộc gọi này đã đầy, không nhận/gửi thêm được.';
