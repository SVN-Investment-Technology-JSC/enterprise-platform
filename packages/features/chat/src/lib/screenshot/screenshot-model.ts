/**
 * Công cụ chụp / cắt / chú thích ảnh màn hình trong chat (web và trợ lý máy tính): phần thuần (hình học, mô hình nét vẽ, vẽ ra canvas, tên tệp).
 * Mọi toạ độ của nét vẽ tính theo ĐIỂM ẢNH GỐC của ảnh chụp, nên đổi vùng cắt hay phóng to màn hình soạn không làm lệch nét vẽ.
 */

export interface Point {
  readonly x: number;
  readonly y: number;
}

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export type Tool = 'pen' | 'rect' | 'arrow' | 'highlight' | 'text' | 'mosaic';

export type Shape =
  | { readonly kind: 'pen'; readonly color: string; readonly width: number; readonly points: readonly Point[] }
  | { readonly kind: 'rect'; readonly color: string; readonly width: number; readonly a: Point; readonly b: Point }
  | { readonly kind: 'arrow'; readonly color: string; readonly width: number; readonly a: Point; readonly b: Point }
  | { readonly kind: 'highlight'; readonly color: string; readonly a: Point; readonly b: Point }
  | { readonly kind: 'text'; readonly color: string; readonly size: number; readonly at: Point; readonly text: string }
  | { readonly kind: 'mosaic'; readonly a: Point; readonly b: Point };

/** Vùng cắt nhỏ nhất (điểm ảnh gốc): nhỏ hơn thì coi như lỡ tay, giữ vùng cũ. */
export const MIN_CROP = 8;
/** Cạnh ô vuông khi làm mờ (điểm ảnh gốc). */
export const MOSAIC_BLOCK = 12;
export const HIGHLIGHT_ALPHA = 0.35;
/** Màu có sẵn trong thanh công cụ. */
export const PALETTE: readonly string[] = ['#ef4444', '#f59e0b', '#22c55e', '#2563eb', '#111827', '#ffffff'];
/** Độ dày nét theo điểm màn hình (đổi sang điểm ảnh gốc khi tạo nét: dày như nhau dù ảnh chụp lớn hay nhỏ). */
export const WIDTHS_CSS: readonly number[] = [3, 6, 10];

/** Hình chữ nhật chuẩn hoá (w, h >= 0) từ hai điểm bất kỳ. */
export function rectFromPoints(a: Point, b: Point): Rect {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) };
}

/** Kẹp hình chữ nhật vào khung 0..width x 0..height. */
export function clampRect(rect: Rect, width: number, height: number): Rect {
  const x = Math.min(Math.max(rect.x, 0), width);
  const y = Math.min(Math.max(rect.y, 0), height);
  const right = Math.min(Math.max(rect.x + rect.w, 0), width);
  const bottom = Math.min(Math.max(rect.y + rect.h, 0), height);
  return { x, y, w: Math.max(0, right - x), h: Math.max(0, bottom - y) };
}

export function clampPoint(point: Point, width: number, height: number): Point {
  return { x: Math.min(Math.max(point.x, 0), width), y: Math.min(Math.max(point.y, 0), height) };
}

/** Hai đầu cánh của mũi tên tại điểm `b` (từ `a` tới `b`), cánh dài `size`, mở góc `spread` rad. */
export function arrowHead(a: Point, b: Point, size: number, spread = Math.PI / 7): readonly [Point, Point] {
  const angle = Math.atan2(b.y - a.y, b.x - a.x);
  return [
    { x: b.x - size * Math.cos(angle - spread), y: b.y - size * Math.sin(angle - spread) },
    { x: b.x - size * Math.cos(angle + spread), y: b.y - size * Math.sin(angle + spread) },
  ];
}

/** Có đủ lớn để giữ làm một nét (kéo quá ngắn thì bỏ, tránh để lại chấm li ti). */
export function isMeaningful(shape: Shape): boolean {
  switch (shape.kind) {
    case 'pen':
      return shape.points.length >= 2;
    case 'text':
      return shape.text.trim().length > 0;
    case 'rect':
    case 'arrow':
    case 'highlight':
    case 'mosaic':
      return Math.hypot(shape.b.x - shape.a.x, shape.b.y - shape.a.y) >= 4;
  }
}

/** `man-hinh-20261210-142530.png` theo giờ địa phương. */
export function screenshotFileName(date: Date): string {
  const two = (value: number) => String(value).padStart(2, '0');
  return `man-hinh-${date.getFullYear()}${two(date.getMonth() + 1)}${two(date.getDate())}-${two(date.getHours())}${two(date.getMinutes())}${two(date.getSeconds())}.png`;
}

/** Cỡ chữ (điểm ảnh gốc) theo độ dày đã chọn. */
export function textSizeFor(width: number): number {
  return Math.max(14, Math.round(width * 5));
}

/** Nguồn ảnh vẽ được lên canvas và biết kích thước (canvas, ảnh, bitmap). */
export type SourceImage = CanvasImageSource & { readonly width: number; readonly height: number };

function drawShape(ctx: CanvasRenderingContext2D, source: SourceImage, shape: Shape): void {
  switch (shape.kind) {
    case 'pen': {
      if (shape.points.length === 0) return;
      ctx.beginPath();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = shape.color;
      ctx.lineWidth = shape.width;
      ctx.moveTo(shape.points[0]!.x, shape.points[0]!.y);
      for (const point of shape.points.slice(1)) ctx.lineTo(point.x, point.y);
      if (shape.points.length === 1) ctx.lineTo(shape.points[0]!.x + 0.01, shape.points[0]!.y);
      ctx.stroke();
      return;
    }
    case 'rect': {
      const rect = rectFromPoints(shape.a, shape.b);
      ctx.strokeStyle = shape.color;
      ctx.lineWidth = shape.width;
      ctx.lineJoin = 'round';
      ctx.strokeRect(rect.x, rect.y, rect.w, rect.h);
      return;
    }
    case 'arrow': {
      const [left, right] = arrowHead(shape.a, shape.b, Math.max(12, shape.width * 4));
      ctx.strokeStyle = shape.color;
      ctx.fillStyle = shape.color;
      ctx.lineWidth = shape.width;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(shape.a.x, shape.a.y);
      ctx.lineTo(shape.b.x, shape.b.y);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(shape.b.x, shape.b.y);
      ctx.lineTo(left.x, left.y);
      ctx.lineTo(right.x, right.y);
      ctx.closePath();
      ctx.fill();
      return;
    }
    case 'highlight': {
      const rect = rectFromPoints(shape.a, shape.b);
      ctx.save();
      ctx.globalAlpha = HIGHLIGHT_ALPHA;
      ctx.fillStyle = shape.color;
      ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
      ctx.restore();
      return;
    }
    case 'text': {
      ctx.fillStyle = shape.color;
      ctx.font = `600 ${shape.size}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
      ctx.textBaseline = 'top';
      // Viền trắng mảnh cho chữ dễ đọc trên mọi nền.
      ctx.lineWidth = Math.max(2, shape.size / 8);
      ctx.strokeStyle = shape.color === '#ffffff' ? '#111827' : '#ffffff';
      ctx.lineJoin = 'round';
      shape.text.split('\n').forEach((line, index) => {
        const y = shape.at.y + index * shape.size * 1.25;
        ctx.strokeText(line, shape.at.x, y);
        ctx.fillText(line, shape.at.x, y);
      });
      return;
    }
    case 'mosaic': {
      const rect = clampRect(rectFromPoints(shape.a, shape.b), source.width, source.height);
      if (rect.w < 1 || rect.h < 1) return;
      const small = typeof document === 'undefined' ? null : document.createElement('canvas');
      if (!small) return;
      small.width = Math.max(1, Math.ceil(rect.w / MOSAIC_BLOCK));
      small.height = Math.max(1, Math.ceil(rect.h / MOSAIC_BLOCK));
      const smallCtx = small.getContext('2d');
      if (!smallCtx) return;
      smallCtx.drawImage(source, rect.x, rect.y, rect.w, rect.h, 0, 0, small.width, small.height);
      ctx.save();
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(small, 0, 0, small.width, small.height, rect.x, rect.y, small.width * MOSAIC_BLOCK, small.height * MOSAIC_BLOCK);
      ctx.restore();
    }
  }
}

/**
 * Vẽ vùng `crop` của ảnh gốc kèm các nét lên canvas với tỉ lệ `scale` (điểm canvas trên điểm ảnh gốc). Xuất ảnh dùng `scale = 1` trên canvas cỡ
 * đúng vùng cắt; màn hình soạn dùng tỉ lệ vừa khung. Nét vẽ nằm ngoài vùng cắt bị cắt bỏ.
 */
export function renderScene(ctx: CanvasRenderingContext2D, source: SourceImage, crop: Rect, shapes: readonly Shape[], scale: number): void {
  ctx.save();
  ctx.scale(scale, scale);
  ctx.translate(-crop.x, -crop.y);
  ctx.beginPath();
  ctx.rect(crop.x, crop.y, crop.w, crop.h);
  ctx.clip();
  ctx.drawImage(source, 0, 0);
  for (const shape of shapes) {
    ctx.save();
    drawShape(ctx, source, shape);
    ctx.restore();
  }
  ctx.restore();
}

/** Ảnh gốc + vùng cắt + nét vẽ -> PNG đúng kích thước vùng cắt. `null` nếu trình duyệt không xuất được. */
export function exportScenePng(source: SourceImage, crop: Rect, shapes: readonly Shape[]): Promise<Blob | null> {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(crop.w));
  canvas.height = Math.max(1, Math.round(crop.h));
  const ctx = canvas.getContext('2d');
  if (!ctx) return Promise.resolve(null);
  renderScene(ctx, source, crop, shapes, 1);
  return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob), 'image/png'));
}
