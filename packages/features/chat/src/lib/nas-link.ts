/**
 * Liên kết Kho NAS dán trong tin chat (`<gốc ERP>/modules/shared/nas?share=<thư mục chia sẻ>&path=<đường dẫn>`): nhận diện và hỏi nhanh tên, loại
 * để hiện thẻ. Bản đọc liên kết này khớp `parseNasLink` của `@enterprise-platform/contracts-shared` (chat không phụ thuộc gói đó); hai bản dùng chung
 * bộ ca thử trong `nas-link.spec.ts`. Quyền do MÁY CHỦ kiểm: thẻ chỉ hiện tên khi API trả `ok` cho người đang xem.
 */
import { authFetch } from '@enterprise-platform/shared-ui';

export const NAS_LINK_PATH = '/modules/shared/nas';
const MAX_PATH = 4000;
const MAX_SEGMENT = 255;

export interface NasLinkTarget {
  readonly share: string;
  /** Đường dẫn trong thư mục chia sẻ, "a/b/c"; trống là gốc. */
  readonly path: string;
}

/** Trả lời của `GET /api/shared/v1/nas/link-preview` (khớp `SharedNasLinkPreview`). */
export interface NasLinkPreview {
  readonly status: 'ok' | 'no_access' | 'missing' | 'disabled' | 'unavailable';
  readonly message?: string;
  readonly shareLabel?: string;
  readonly path?: string;
  readonly name?: string;
  readonly isDir?: boolean;
  readonly sizeBytes?: number;
  readonly folderPath?: string;
}

// eslint-disable-next-line no-control-regex
const BAD_CHARS = /[\u0000-\u001f\u007f�]/;

function cleanPath(value: string | null): string | undefined {
  if (!value) return '';
  if (value.length > MAX_PATH || value.includes('\\') || BAD_CHARS.test(value)) return undefined;
  const segments = value.split('/').filter((segment) => segment !== '');
  if (segments.some((segment) => segment === '.' || segment === '..' || segment.length > MAX_SEGMENT)) return undefined;
  return segments.join('/');
}

/** Địa chỉ trong tin có phải liên kết Kho NAS của chính ERP đang mở (cùng gốc) không; không thì `undefined`. */
export function parseNasLink(href: string, origin: string): NasLinkTarget | undefined {
  const raw = href.trim();
  if (!raw || raw.length > 12_000) return undefined;
  let url: URL;
  try {
    url = new URL(raw, `${origin}/`);
  } catch {
    return undefined;
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.origin !== new URL(origin).origin) return undefined;
  if (url.pathname.replace(/\/+$/, '') !== NAS_LINK_PATH) return undefined;
  const share = url.searchParams.get('share');
  const path = cleanPath(url.searchParams.get('path'));
  if (!share || share.length > 255 || /[/\\]/.test(share) || BAD_CHARS.test(share) || share === '.' || share === '..' || path === undefined) return undefined;
  return { share, path };
}

/** "SAVINA › 01. HỢP ĐỒNG 2025": thư mục chia sẻ và thư mục chứa mục, rút gọn còn `maxSegments` đoạn cuối. */
export function nasTrail(shareLabel: string, folderPath: string, maxSegments = 2): string {
  const segments = folderPath ? folderPath.split('/') : [];
  if (segments.length <= maxSegments) return [shareLabel, ...segments].join(' › ');
  return [shareLabel, '…', ...segments.slice(-maxSegments)].join(' › ');
}

const TTL_MS = 60_000;
const MAX_PARALLEL = 3;
const cache = new Map<string, { at: number; value: Promise<NasLinkPreview | undefined> }>();
const waiting: (() => void)[] = [];
let running = 0;

function schedule<T>(task: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const start = () => {
      running += 1;
      task()
        .then(resolve, reject)
        .finally(() => {
          running -= 1;
          waiting.shift()?.();
        });
    };
    if (running < MAX_PARALLEL) start();
    else waiting.push(start);
  });
}

/**
 * Hỏi nhanh liên kết (kiểm quyền người xem ở máy chủ). Kết quả nhớ ngắn (60 giây) theo từng liên kết và gộp các lần hỏi trùng; tối đa 3 lần hỏi
 * cùng lúc để cuộn qua nhiều tin có liên kết không dội máy chủ. Lỗi mạng/máy chủ trả `undefined` (thẻ rơi về liên kết thường, không nói "không có quyền").
 */
export function previewNasLink(target: NasLinkTarget): Promise<NasLinkPreview | undefined> {
  const key = `${target.share}\u0000${target.path}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
  const value = schedule(async () => {
    try {
      const response = await authFetch(`/api/shared/v1/nas/link-preview?${new URLSearchParams({ share: target.share, path: target.path })}`, { cache: 'no-store' });
      if (!response.ok) return undefined;
      const body = (await response.json()) as NasLinkPreview;
      return body && typeof body.status === 'string' ? body : undefined;
    } catch {
      return undefined;
    }
  });
  cache.set(key, { at: Date.now(), value });
  // Lỗi không nhớ: lần sau hỏi lại.
  void value.then((result) => {
    if (!result && cache.get(key)?.value === value) cache.delete(key);
  });
  return value;
}

/** Chỉ cho bài kiểm thử. */
export function resetNasLinkCache(): void {
  cache.clear();
}
