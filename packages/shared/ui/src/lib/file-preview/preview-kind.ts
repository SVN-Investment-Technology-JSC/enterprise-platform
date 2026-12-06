/**
 * Xác định cách xem trước một tệp đính kèm của hồ sơ, và các trần dung lượng.
 *
 * Quy tắc cùng kiểu với khung xem trước của Workspace nhưng chỉ dựa trên thông tin có sẵn ở nơi gọi (tên tệp, loại nội
 * dung, dung lượng): đuôi tệp quyết định trước, loại nội dung chỉ dùng khi tên không có đuôi quen. Danh sách loại được
 * xem inline này khớp với `PREVIEW_INLINE_*` ở server (`procedure-attachment.service.ts`); đổi một bên thì đổi bên kia.
 */

export type PreviewKind = 'pdf' | 'image' | 'docx' | 'spreadsheet' | 'csv' | 'text' | 'video' | 'audio';

const MB = 1024 * 1024;

/**
 * Trần dung lượng theo loại: các loại này phải tải trọn tệp về rồi dựng ngay trong trình duyệt, tệp quá lớn sẽ làm
 * treo trang. PDF, ảnh, video, âm thanh do trình duyệt tự mở dần nên không đặt trần.
 */
export const PREVIEW_MAX_BYTES: Partial<Record<PreviewKind, number>> = {
  docx: 25 * MB,
  spreadsheet: 15 * MB,
  csv: 5 * MB,
  text: 5 * MB,
};

/**
 * PDF, ảnh, video, âm thanh được tải bytes về rồi hiện bằng URL `blob:` đúng loại (xem `file-preview-dialog.tsx`) khi không lớn hơn chừng
 * này; lớn hơn thì trình duyệt mở thẳng URL của kho (mở dần, không giữ cả tệp trong bộ nhớ).
 */
export const MEDIA_BLOB_MAX_BYTES: Readonly<Record<'pdf' | 'image' | 'video' | 'audio', number>> = {
  pdf: 60 * MB,
  image: 30 * MB,
  video: 120 * MB,
  audio: 60 * MB,
};

const MEDIA_TYPES_BY_EXTENSION: Readonly<Record<string, string>> = {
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
  ogv: 'video/ogg',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  m4a: 'audio/mp4',
  ogg: 'audio/ogg',
  aac: 'audio/aac',
};

const MEDIA_FALLBACK: Readonly<Record<'pdf' | 'image' | 'video' | 'audio', string>> = {
  pdf: 'application/pdf',
  image: 'image/png',
  video: 'video/mp4',
  audio: 'audio/mpeg',
};

/**
 * Loại nội dung cho URL `blob:` của bản xem trước: PDF luôn `application/pdf`; loại khác lấy theo đuôi tệp, rồi theo loại máy chủ báo
 * nếu đúng nhóm (`image/…`, `video/…`, `audio/…`). Loại chung chung (`application/octet-stream`, rỗng) không bao giờ được dùng: nó làm
 * trình duyệt tải tệp xuống thay vì xem.
 */
export function mediaTypeOf(kind: 'pdf' | 'image' | 'video' | 'audio', fileName: string | undefined, contentType?: string): string {
  if (kind === 'pdf') return 'application/pdf';
  const byExtension = MEDIA_TYPES_BY_EXTENSION[extensionOf(fileName)];
  if (byExtension && byExtension.startsWith(`${kind}/`)) return byExtension;
  const declared = (contentType ?? '').split(';')[0].trim().toLowerCase();
  if (declared.startsWith(`${kind}/`)) return declared;
  return MEDIA_FALLBACK[kind];
}

/** Văn bản thuần chỉ hiện chừng này byte đầu. */
export const TEXT_PREVIEW_BYTES = 1 * MB;

const DOCX_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

const EXTENSION_KINDS: Readonly<Record<string, PreviewKind>> = {
  pdf: 'pdf',
  png: 'image',
  jpg: 'image',
  jpeg: 'image',
  gif: 'image',
  webp: 'image',
  bmp: 'image',
  avif: 'image',
  docx: 'docx',
  xlsx: 'spreadsheet',
  csv: 'csv',
  txt: 'text',
  md: 'text',
  log: 'text',
  json: 'text',
  xml: 'text',
  mp4: 'video',
  m4v: 'video',
  webm: 'video',
  mov: 'video',
  ogv: 'video',
  mp3: 'audio',
  wav: 'audio',
  m4a: 'audio',
  ogg: 'audio',
  aac: 'audio',
};

/**
 * Tệp Office đời cũ mà MÁY CHỦ chuyển được sang PDF để xem trước (Gotenberg/LibreOffice, docs/office-preview.md). Khớp
 * `OFFICE_PREVIEW_EXTENSIONS` của `adapter-storage`; không có docx/xlsx (trình duyệt tự dựng) và tệp nén. Chỉ nơi dùng có đường cấp
 * bản PDF mới bật (`convertOffice`), nơi khác vẫn coi là tải về.
 */
export const OFFICE_PREVIEW_EXTENSIONS: readonly string[] = ['doc', 'xls', 'ppt', 'pptx', 'odt', 'ods', 'odp', 'rtf'];
/** Tệp nguồn lớn hơn mức này máy chủ không chuyển (khớp `OFFICE_PREVIEW_MAX_BYTES` của `adapter-storage`). */
export const OFFICE_PREVIEW_MAX_BYTES = 20 * MB;

/** Có thể xem trước bằng cách để máy chủ chuyển sang PDF (theo đuôi tệp). */
export function isOfficeConvertible(fileName: string | undefined): boolean {
  return OFFICE_PREVIEW_EXTENSIONS.includes(extensionOf(fileName));
}

/** Tuỳ chọn nơi dùng: `convertOffice` = nơi này cấp được bản PDF của tệp Office đời cũ (khung hiện "đang chuẩn bị" rồi dựng PDF). */
export interface PreviewOptions {
  readonly convertOffice?: boolean;
}

/** Đuôi tệp mà ta biết rõ là chưa dựng được trong trình duyệt, kèm lời giải thích riêng. */
const KNOWN_UNSUPPORTED: Readonly<Record<string, string>> = {
  xls: 'Tệp Excel đời cũ (.xls) chưa xem trước được, hãy tải về để mở bằng Excel.',
  doc: 'Tệp Word đời cũ (.doc) chưa xem trước được, hãy tải về để mở bằng Word.',
  ppt: 'Tệp PowerPoint chưa xem trước được, hãy tải về để mở.',
  pptx: 'Tệp PowerPoint chưa xem trước được, hãy tải về để mở.',
  zip: 'Tệp nén (.zip) không xem trước được, hãy tải về rồi giải nén để mở.',
  rar: 'Tệp nén (.rar) không xem trước được, hãy tải về rồi giải nén để mở.',
  '7z': 'Tệp nén (.7z) không xem trước được, hãy tải về rồi giải nén để mở.',
};

export const UNSUPPORTED_MESSAGE = 'Định dạng này chưa xem trước được, hãy tải về để mở.';

export function extensionOf(fileName: string | undefined): string {
  const dot = fileName?.lastIndexOf('.') ?? -1;
  return fileName && dot > 0 ? fileName.slice(dot + 1).toLowerCase() : '';
}

const IMAGE_SUBTYPES = ['png', 'jpeg', 'gif', 'webp', 'bmp', 'avif'];
const TEXT_TYPES = ['text/plain', 'text/markdown', 'application/json', 'application/xml', 'text/xml'];

function kindOfContentType(contentType: string | undefined, extension: string): PreviewKind | undefined {
  const type = (contentType ?? '').split(';')[0].trim().toLowerCase();
  if (!type) return undefined;
  if (type === 'application/pdf') return 'pdf';
  if (type === DOCX_TYPE) return 'docx';
  if (type === XLSX_TYPE) return 'spreadsheet';
  // Windows gắn nhãn này cho cả .csv lẫn .xls; không có đuôi để phân biệt thì không đoán.
  if (type === 'application/vnd.ms-excel') return extension === 'csv' ? 'csv' : undefined;
  if (type === 'text/csv') return 'csv';
  if (type.startsWith('image/')) return IMAGE_SUBTYPES.includes(type.slice(6)) ? 'image' : undefined;
  if (TEXT_TYPES.includes(type)) return 'text';
  if (type.startsWith('video/')) return 'video';
  if (type.startsWith('audio/')) return 'audio';
  return undefined;
}

/**
 * Cách xem trước một tệp; rỗng là phải tải về. Với `convertOffice`, tệp Office đời cũ (.doc, .xls, .ppt...) cũng xem được: máy chủ
 * chuyển sang PDF nên loại là `pdf`.
 */
export function previewKindOf(fileName: string | undefined, contentType?: string, options?: PreviewOptions): PreviewKind | undefined {
  const extension = extensionOf(fileName);
  if (options?.convertOffice && isOfficeConvertible(fileName)) return 'pdf';
  if (extension in KNOWN_UNSUPPORTED) return undefined;
  return EXTENSION_KINDS[extension] ?? kindOfContentType(contentType, extension);
}

/** Lời báo cho tệp không xem trước được. */
export function unsupportedMessage(fileName: string | undefined): string {
  return KNOWN_UNSUPPORTED[extensionOf(fileName)] ?? UNSUPPORTED_MESSAGE;
}

export function officeTooLargeMessage(): string {
  return `Tệp lớn hơn ${OFFICE_PREVIEW_MAX_BYTES / MB} MB, quá nặng để chuyển thành bản xem trước. Hãy tải về để mở.`;
}

export function tooLargeMessage(limit: number): string {
  return `Tệp lớn hơn ${Math.round(limit / MB)} MB, quá nặng để xem trước trong trình duyệt. Hãy tải về để mở.`;
}

/**
 * Trả về lời báo nếu tệp đã biết trước là không xem trước được (loại lạ, hoặc dung lượng khai báo quá trần), để khỏi xin
 * URL cho một lần xem không thành. Không có lỗi thì trả `undefined`.
 */
export function previewBlocker(
  file: {
    readonly fileName: string;
    readonly contentType?: string;
    readonly sizeBytes?: number;
  },
  options?: PreviewOptions,
): string | undefined {
  if (options?.convertOffice && isOfficeConvertible(file.fileName)) {
    return file.sizeBytes != null && file.sizeBytes > OFFICE_PREVIEW_MAX_BYTES ? officeTooLargeMessage() : undefined;
  }
  const kind = previewKindOf(file.fileName, file.contentType);
  if (!kind) return unsupportedMessage(file.fileName);
  const limit = PREVIEW_MAX_BYTES[kind];
  if (limit && file.sizeBytes != null && file.sizeBytes > limit) return tooLargeMessage(limit);
  return undefined;
}

/**
 * Vị trí tệp kế tiếp khi bấm mũi tên; hết danh sách thì đứng yên (không vòng lại) để người dùng biết đã tới đầu/cuối.
 */
export function stepIndex(index: number, count: number, delta: -1 | 1): number {
  if (count <= 0) return 0;
  return Math.min(count - 1, Math.max(0, index + delta));
}
