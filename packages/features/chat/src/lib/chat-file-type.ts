/**
 * Loại tệp (MIME) của một tệp người dùng chọn/kéo vào chat, đã chuẩn hoá để máy chủ nhận:
 * - Windows (và WebView2 của trợ lý máy tính) báo tệp .zip là `application/x-zip-compressed` (hoặc `application/x-zip`), danh mục của chat công việc / tài liệu
 *   chỉ ghi `application/zip` nên bị từ chối dù là ZIP; quy về `application/zip`.
 * - Tệp không có loại hoặc loại chung `application/octet-stream` (tệp kéo từ Kho NAS, một số máy) thì suy từ đuôi tệp cho các loại chat nhận.
 * Loại đã rõ và không thuộc các trường hợp trên thì giữ nguyên.
 */
const ZIP_ALIASES: ReadonlySet<string> = new Set(['application/x-zip-compressed', 'application/x-zip', 'multipart/x-zip', 'application/zip-compressed']);

const TYPE_BY_EXTENSION: Readonly<Record<string, string>> = {
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  zip: 'application/zip',
  '7z': 'application/x-7z-compressed',
  rar: 'application/vnd.rar',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  csv: 'text/csv',
  txt: 'text/plain',
  mp4: 'video/mp4',
  m4v: 'video/x-m4v',
  mov: 'video/quicktime',
  webm: 'video/webm',
  '3gp': 'video/3gpp',
  heic: 'image/heic',
  heif: 'image/heif',
};

export function chatFileContentType(file: Pick<File, 'name' | 'type'>): string {
  const declared = (file.type ?? '').trim().toLowerCase();
  if (ZIP_ALIASES.has(declared)) return 'application/zip';
  if (declared && declared !== 'application/octet-stream') return declared;
  const extension = (file.name ?? '').split('.').pop()?.toLowerCase() ?? '';
  return TYPE_BY_EXTENSION[extension] ?? declared;
}
