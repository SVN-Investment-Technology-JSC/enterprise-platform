import { create as createQr } from 'qrcode';

/**
 * Sinh mã QR phía client (gói `qrcode`, chế độ byte). Nội dung mã QR của Kho là CHÍNH mã sản phẩm
 * (`qrContentForCode`), nên chuỗi đưa vào đây là mã thuần, thường dưới 30 ký tự: phiên bản 1-3, mức sửa lỗi M.
 */
export type QrErrorLevel = 'L' | 'M' | 'Q' | 'H';

export interface QrMatrix {
  /** Số module mỗi cạnh (chưa tính viền yên tĩnh). */
  readonly size: number;
  /** Phiên bản QR (1-40). */
  readonly version: number;
  readonly errorLevel: QrErrorLevel;
  isDark(x: number, y: number): boolean;
}

/** Mức sửa lỗi M (15%) đủ cho tem in sạch, vẫn giữ mã nhỏ để quét được ở tem 50×30 mm. */
export const DEFAULT_QR_ERROR_LEVEL: QrErrorLevel = 'M';

/** Viền yên tĩnh (module). Chuẩn là 4; tem nhỏ dùng 2 vì quanh QR đã có nền trắng của tem. */
export const QR_QUIET_ZONE = 2;

export function buildQrMatrix(text: string, errorLevel: QrErrorLevel = DEFAULT_QR_ERROR_LEVEL): QrMatrix {
  if (!text) throw new Error('Không có nội dung để tạo mã QR.');
  const qr = createQr(text, { errorCorrectionLevel: errorLevel });
  const size = qr.modules.size;
  const data = qr.modules.data;
  return {
    size,
    version: qr.version,
    errorLevel,
    isDark: (x, y) => x >= 0 && y >= 0 && x < size && y < size && Boolean(data[y * size + x]),
  };
}

/** Đường vẽ SVG: mỗi dãy module tối liên tiếp trên một hàng là một hình chữ nhật (nhỏ gọn, sắc nét khi in). */
export function qrSvgPath(matrix: QrMatrix, margin = QR_QUIET_ZONE): { readonly path: string; readonly viewBox: number } {
  const parts: string[] = [];
  for (let y = 0; y < matrix.size; y += 1) {
    let x = 0;
    while (x < matrix.size) {
      if (!matrix.isDark(x, y)) {
        x += 1;
        continue;
      }
      let end = x;
      while (end < matrix.size && matrix.isDark(end, y)) end += 1;
      parts.push(`M${x + margin} ${y + margin}h${end - x}v1h${-(end - x)}z`);
      x = end;
    }
  }
  return { path: parts.join(''), viewBox: matrix.size + margin * 2 };
}

/** SVG đầy đủ (nền trắng, module đen) để tải về hoặc nhúng. `px` là cạnh ảnh. */
export function qrSvgMarkup(text: string, px = 512, margin = 4): string {
  const matrix = buildQrMatrix(text);
  const { path, viewBox } = qrSvgPath(matrix, margin);
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}" viewBox="0 0 ${viewBox} ${viewBox}" shape-rendering="crispEdges">` +
    `<rect width="${viewBox}" height="${viewBox}" fill="#ffffff"/><path d="${path}" fill="#000000"/></svg>`
  );
}

/**
 * Điểm ảnh RGBA của mã QR (nền trắng, module đen) với `scale` điểm ảnh mỗi module: để vẽ PNG và để kiểm thử giải mã
 * lại bằng thư viện đọc QR.
 */
export function qrPixels(
  matrix: QrMatrix,
  scale = 4,
  margin = 4,
): { readonly data: Uint8ClampedArray<ArrayBuffer>; readonly width: number; readonly height: number } {
  const width = (matrix.size + margin * 2) * scale;
  const data = new Uint8ClampedArray(width * width * 4).fill(255);
  for (let y = 0; y < matrix.size; y += 1) {
    for (let x = 0; x < matrix.size; x += 1) {
      if (!matrix.isDark(x, y)) continue;
      for (let dy = 0; dy < scale; dy += 1) {
        for (let dx = 0; dx < scale; dx += 1) {
          const index = (((y + margin) * scale + dy) * width + (x + margin) * scale + dx) * 4;
          data[index] = 0;
          data[index + 1] = 0;
          data[index + 2] = 0;
        }
      }
    }
  }
  return { data, width, height: width };
}

/** Tên tệp tải về từ mã sản phẩm: bỏ ký tự không hợp lệ cho tên tệp. */
export function qrFileName(code: string, extension: 'png' | 'svg'): string {
  const safe = code.trim().replace(/[\\/:*?"<>|\s]+/g, '-').replace(/^-+|-+$/g, '') || 'ma';
  return `QR-${safe}.${extension}`;
}

function download(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadQrSvg(code: string): void {
  download(new Blob([qrSvgMarkup(code)], { type: 'image/svg+xml' }), qrFileName(code, 'svg'));
}

export function downloadQrPng(code: string, scale = 12): void {
  const matrix = buildQrMatrix(code);
  const { data, width, height } = qrPixels(matrix, scale, 4);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Trình duyệt không vẽ được ảnh PNG.');
  context.putImageData(new ImageData(data, width, height), 0, 0);
  canvas.toBlob((blob) => {
    if (blob) download(blob, qrFileName(code, 'png'));
  }, 'image/png');
}
