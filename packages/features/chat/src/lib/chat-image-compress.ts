/**
 * Nén ảnh gửi trong chat ngay trên trình duyệt, TRƯỚC khi tải lên (chat nội bộ, chat công việc, ERP Connect phía nhân viên và khách,
 * cửa sổ chat của trợ lý máy tính — đều dùng chung ô soạn). Ảnh vẽ lại qua canvas nên mất hết siêu dữ liệu (EXIF, vị trí GPS) và được
 * xoay đúng chiều theo EXIF (trình duyệt tự áp hướng khi giải mã).
 *
 * Không nén: GIF (có thể động), SVG, PNG/WebP động, ảnh đã nhỏ (dưới `CHAT_IMAGE_SKIP_BYTES`),
 * ảnh không giải mã được (HEIC trên Chrome...). PNG có nền trong suốt giữ PNG (chỉ thu kích thước). Nén xong mà không nhỏ hơn bản gốc
 * thì gửi bản gốc. Gửi bằng nút "Đính kèm tệp" thì giữ nguyên bản gốc (không qua hàm này).
 */

/** Cạnh dài tối đa sau khi nén. */
export const CHAT_IMAGE_MAX_EDGE = 2048;
/** Chất lượng JPEG khi nén. */
export const CHAT_IMAGE_QUALITY = 0.8;
/** Ảnh nhỏ hơn mức này thì gửi nguyên. */
export const CHAT_IMAGE_SKIP_BYTES = 300 * 1024;
/** Ảnh quá lớn (vd ảnh vệ tinh 200 MP) thì không giải mã trên trình duyệt (dễ treo tab): gửi nguyên, máy chủ vẫn giữ giới hạn cũ. */
const MAX_SOURCE_BYTES = 60 * 1024 * 1024;
const MAX_SOURCE_PIXELS = 80_000_000;
const DECODE_TIMEOUT_MS = 15_000;

const COMPRESSIBLE = new Set(['image/jpeg', 'image/png', 'image/webp']);

/** Kích thước sau khi thu sao cho cạnh dài không quá `maxEdge` (giữ tỉ lệ, không phóng to). */
export function fitWithin(width: number, height: number, maxEdge = CHAT_IMAGE_MAX_EDGE): { width: number; height: number } {
  const longest = Math.max(width, height);
  if (longest <= maxEdge) return { width, height };
  const scale = maxEdge / longest;
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

function ascii(bytes: Uint8Array, start: number, length: number): string {
  return String.fromCharCode(...bytes.subarray(start, start + length));
}

/** PNG động (APNG: khúc `acTL` trước `IDAT`) hoặc WebP động (cờ ANIM trong `VP8X`), đọc từ phần đầu tệp. */
export function isAnimatedImage(head: Uint8Array, contentType: string): boolean {
  if (contentType === 'image/webp') {
    // RIFF....WEBPVP8X + 4 byte độ dài + 1 byte cờ; bit 0x02 = có hoạt ảnh.
    return head.length >= 21 && ascii(head, 0, 4) === 'RIFF' && ascii(head, 8, 4) === 'WEBP' && ascii(head, 12, 4) === 'VP8X' && (head[20] & 0x02) !== 0;
  }
  if (contentType === 'image/png') {
    let offset = 8;
    while (offset + 8 <= head.length) {
      const length = ((head[offset] << 24) | (head[offset + 1] << 16) | (head[offset + 2] << 8) | head[offset + 3]) >>> 0;
      const type = ascii(head, offset + 4, 4);
      if (type === 'acTL') return true;
      if (type === 'IDAT') return false;
      offset += 12 + length;
    }
  }
  return false;
}

/** Có điểm ảnh nào trong suốt (alpha < 255). */
export function hasTransparency(rgba: Uint8ClampedArray): boolean {
  for (let index = 3; index < rgba.length; index += 4) {
    if (rgba[index] < 255) return true;
  }
  return false;
}

/** Đổi đuôi tệp theo định dạng mới (`IMG_01.png` → `IMG_01.jpg`). */
export function renameForType(fileName: string, contentType: string): string {
  const extension = contentType === 'image/png' ? 'png' : 'jpg';
  const base = fileName.replace(/\.[^./\\]{1,5}$/, '') || 'anh';
  return `${base}.${extension}`;
}

interface DecodedImage {
  readonly source: CanvasImageSource;
  readonly width: number;
  readonly height: number;
  close(): void;
}

async function decode(file: Blob): Promise<DecodedImage> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
      return { source: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() };
    } catch {
      // Trình duyệt cũ không nhận tuỳ chọn: thử bằng thẻ <img> (cũng tự xoay theo EXIF).
    }
  }
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    const done = () => {
      clearTimeout(timer);
      URL.revokeObjectURL(url);
    };
    // Không giải mã được mà trình duyệt cũng không báo lỗi: thôi, gửi bản gốc.
    const timer = setTimeout(() => {
      done();
      reject(new Error('decode'));
    }, DECODE_TIMEOUT_MS);
    image.onload = () => {
      done();
      resolve({ source: image, width: image.naturalWidth, height: image.naturalHeight, close: () => undefined });
    };
    image.onerror = () => {
      done();
      reject(new Error('decode'));
    };
    image.src = url;
  });
}

function toBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

/**
 * Tệp có đáng thử nén không (ảnh JPEG/PNG/WebP, không quá nhỏ, không quá lớn). Ảnh nhỏ hơn ngưỡng gửi nguyên luôn, khỏi giải mã
 * (ảnh cỡ này hiếm khi có cạnh dài quá 2048, nén lại cũng chẳng bớt bao nhiêu).
 */
export function worthCompressing(file: Pick<File, 'type' | 'size'>): boolean {
  return COMPRESSIBLE.has((file.type || '').toLowerCase()) && file.size >= CHAT_IMAGE_SKIP_BYTES && file.size <= MAX_SOURCE_BYTES;
}

/**
 * Bản nén của ảnh `file` để gửi trong chat, hoặc chính `file` khi không cần/không nên nén. Không bao giờ ném lỗi: lỗi gì cũng gửi
 * bản gốc (máy chủ vẫn giữ giới hạn dung lượng như cũ).
 */
export async function compressChatImage(file: File): Promise<File> {
  if (!worthCompressing(file)) return file;
  const type = file.type.toLowerCase();
  let decoded: DecodedImage | null = null;
  try {
    const head = new Uint8Array(await file.slice(0, 256 * 1024).arrayBuffer());
    if (isAnimatedImage(head, type)) return file;
    decoded = await decode(file);
    const { width, height } = decoded;
    if (width <= 0 || height <= 0 || width * height > MAX_SOURCE_PIXELS) return file;
    const target = fitWithin(width, height);
    const resized = target.width !== width || target.height !== height;

    const canvas = document.createElement('canvas');
    canvas.width = target.width;
    canvas.height = target.height;
    const context = canvas.getContext('2d');
    if (!context) return file;
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = 'high';
    context.drawImage(decoded.source, 0, 0, target.width, target.height);

    // PNG/WebP có nền trong suốt: giữ PNG (JPEG làm nền đen); không cần thu nhỏ thì gửi nguyên.
    const transparent = type !== 'image/jpeg' && hasTransparency(context.getImageData(0, 0, target.width, target.height).data);
    if (transparent && !resized) return file;
    const outType = transparent ? 'image/png' : 'image/jpeg';
    const blob = await toBlob(canvas, outType, transparent ? undefined : CHAT_IMAGE_QUALITY);
    if (!blob || blob.type !== outType || blob.size === 0 || blob.size >= file.size) return file;
    return new File([blob], renameForType(file.name || 'anh', outType), { type: outType, lastModified: file.lastModified });
  } catch {
    return file;
  } finally {
    decoded?.close();
  }
}
