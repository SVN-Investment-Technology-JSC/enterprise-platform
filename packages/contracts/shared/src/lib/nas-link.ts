/**
 * Liên kết tới một tệp hay thư mục của Kho NAS, để dán vào tin chat, trao đổi công việc.
 *
 * Dạng liên kết (nội bộ, KHÔNG phải liên kết chia sẻ công khai và không cấp thêm quyền nào; người mở phải đăng nhập và được NAS cho vào
 * thư mục chia sẻ đó):
 *
 *   `<gốc ERP>/modules/shared/nas?share=<thư mục chia sẻ>&path=<đường dẫn trong thư mục chia sẻ>`
 *
 * `path` là đường dẫn đầy đủ của mục được trỏ tới (tệp hay thư mục), các đoạn cách nhau bằng `/` (chữ có dấu, dấu cách mã hoá %). Bỏ `path`
 * là gốc của thư mục chia sẻ. Liên kết dựa trên ĐƯỜNG DẪN: tệp, thư mục đổi tên hay chuyển chỗ thì liên kết cũ không còn trỏ đúng (trang báo
 * "không còn ở vị trí cũ" và đưa về thư mục cha gần nhất còn tồn tại).
 *
 * Phần thuần (không phụ thuộc React, trình duyệt): dựng, đọc, kiểm tra.
 */

/** Đường dẫn trang mở một liên kết Kho NAS. */
export const SHARED_NAS_LINK_PATH = '/modules/shared/nas';

/** Giới hạn khớp với máy chủ (`normalizeNasPath`): tên một đoạn 255 ký tự, cả đường dẫn 4000 ký tự. */
export const SHARED_NAS_LINK_MAX_SHARE = 255;
export const SHARED_NAS_LINK_MAX_PATH = 4000;
const MAX_SEGMENT = 255;

export interface SharedNasLinkTarget {
  /** Tên thư mục chia sẻ trên NAS ("SAVINA"). */
  readonly share: string;
  /** Đường dẫn trong thư mục chia sẻ, không có "/" đầu và cuối ("01. HỢP ĐỒNG 2025/HĐ 01.pdf"); trống là gốc. */
  readonly path: string;
}

/** Kết quả hỏi nhanh một liên kết (`GET /api/shared/v1/nas/link-preview`). Mọi trường hợp đều trả 200 để thẻ liên kết không sinh lỗi. */
export const SHARED_NAS_LINK_STATUSES = ['ok', 'no_access', 'missing', 'disabled', 'unavailable'] as const;
export type SharedNasLinkStatus = (typeof SHARED_NAS_LINK_STATUSES)[number];

export interface SharedNasLinkPreview {
  readonly status: SharedNasLinkStatus;
  /** Câu tiếng Việt hiển thị thẳng khi `status` khác `ok`. */
  readonly message?: string;
  /** Chỉ có khi `status = ok`. */
  readonly share?: string;
  readonly shareLabel?: string;
  /** Đường dẫn chuẩn hoá của mục (gốc là ""). */
  readonly path?: string;
  /** Tên tệp/thư mục; gốc thư mục chia sẻ thì là tên hiển thị của thư mục chia sẻ. */
  readonly name?: string;
  readonly isDir?: boolean;
  readonly sizeBytes?: number;
  readonly modifiedAt?: string;
  /** Thư mục chứa mục (tệp: thư mục cha để mở rồi bôi sáng tệp; thư mục: chính nó). */
  readonly folderPath?: string;
  /** Chỉ khi `status = missing`: thư mục cha gần nhất còn tồn tại ("" là gốc thư mục chia sẻ). Người xem đã được xác nhận có quyền vào thư mục chia sẻ. */
  readonly nearestFolder?: string;
}

/** Đường dẫn hợp lệ trong thư mục chia sẻ: chuẩn hoá về dạng "a/b/c" ("" là gốc); sai thì `undefined`. Không nhận "..", ".", "\\", ký tự điều khiển. */
export function normalizeNasLinkPath(value: string | null | undefined): string | undefined {
  if (value === undefined || value === null || value === '') return '';
  if (value.length > SHARED_NAS_LINK_MAX_PATH || value.includes('\\')) return undefined;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\ufffd]/.test(value)) return undefined;
  const segments = value.split('/').filter((segment) => segment !== '');
  for (const segment of segments) {
    if (segment === '.' || segment === '..' || segment.length > MAX_SEGMENT) return undefined;
  }
  return segments.join('/');
}

/** Tên thư mục chia sẻ hợp lệ: không rỗng, không "/", "\\", ký tự điều khiển, tối đa 255 ký tự. */
export function validNasShareName(value: string | null | undefined): value is string {
  // eslint-disable-next-line no-control-regex
  return typeof value === 'string' && value.length > 0 && value.length <= SHARED_NAS_LINK_MAX_SHARE && !/[/\\\u0000-\u001f\u007f\ufffd]/.test(value) && value !== '.' && value !== '..';
}

/** `encodeURIComponent` thêm các ký tự `!'()*`: chúng làm tin chat cắt sai chỗ kết thúc liên kết (dấu ")" cuối). */
function encodePart(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
}

/** Đường dẫn + truy vấn tương đối của liên kết (không có gốc ERP). Dữ liệu sai thì ném lỗi: người gọi chỉ dựng từ mục đã có trên NAS. */
export function nasLinkPath(target: SharedNasLinkTarget): string {
  const path = normalizeNasLinkPath(target.path);
  if (!validNasShareName(target.share) || path === undefined) throw new Error('Mục NAS không hợp lệ để tạo liên kết.');
  const query = `share=${encodePart(target.share)}${path ? `&path=${path.split('/').map(encodePart).join('/')}` : ''}`;
  return `${SHARED_NAS_LINK_PATH}?${query}`;
}

/** Liên kết tuyệt đối: `origin` là gốc ERP của trang đang mở (cùng tên miền người dùng đang dùng). */
export function buildNasLink(origin: string, target: SharedNasLinkTarget): string {
  return `${origin.replace(/\/+$/, '')}${nasLinkPath(target)}`;
}

/**
 * Đọc một địa chỉ (tuyệt đối hay tương đối) có phải liên kết Kho NAS của ERP này không. `origin` là gốc ERP của trang: địa chỉ tuyệt đối khác
 * gốc không phải liên kết của mình. Trả `undefined` cho mọi thứ không đúng dạng (sai đường dẫn, thiếu `share`, mã hoá hỏng, `..`).
 */
export function parseNasLink(href: string, origin?: string): SharedNasLinkTarget | undefined {
  const raw = href.trim();
  if (!raw || raw.length > 12_000) return undefined;
  let url: URL;
  try {
    url = new URL(raw, `${origin ?? 'https://erp.invalid'}/`);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
  if (origin !== undefined && url.origin !== new URL(origin).origin) return undefined;
  if (url.pathname.replace(/\/+$/, '') !== SHARED_NAS_LINK_PATH) return undefined;
  const share = url.searchParams.get('share');
  const path = normalizeNasLinkPath(url.searchParams.get('path'));
  if (!validNasShareName(share) || path === undefined) return undefined;
  return { share, path };
}

/** Phần đường dẫn của thư mục chứa mục: tệp thì bỏ đoạn cuối. */
export function nasParentPath(path: string): string {
  return path.split('/').slice(0, -1).join('/');
}

/**
 * Dòng đường dẫn rút gọn cho thẻ liên kết: "SAVINA › 01. HỢP ĐỒNG 2025"; dài hơn `maxSegments` đoạn thì giữ các đoạn cuối: "SAVINA › … › A › B".
 * `folderPath` là thư mục chứa mục (không gồm tên mục).
 */
export function nasLinkTrail(shareLabel: string, folderPath: string, maxSegments = 2): string {
  const segments = folderPath ? folderPath.split('/') : [];
  if (segments.length <= maxSegments) return [shareLabel, ...segments].join(' › ');
  return [shareLabel, '…', ...segments.slice(-maxSegments)].join(' › ');
}
