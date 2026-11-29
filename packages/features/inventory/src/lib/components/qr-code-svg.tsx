'use client';

import { useMemo, type CSSProperties } from 'react';
import { buildQrMatrix, qrSvgPath } from '../qr-code.model';

/**
 * Mã QR thật dạng SVG, nội dung là `value` (mã sản phẩm). Nền trắng, module đen (không đổi màu: máy quét cần
 * tương phản tối đa). Kích thước theo `style`/CSS của nơi dùng (mặc định lấp đầy khung chứa).
 */
export function QrCodeSvg({
  value,
  margin = 2,
  className,
  style,
}: {
  readonly value: string;
  readonly margin?: number;
  readonly className?: string;
  readonly style?: CSSProperties;
}) {
  const drawing = useMemo(() => {
    try {
      return qrSvgPath(buildQrMatrix(value), margin);
    } catch {
      return null;
    }
  }, [value, margin]);
  if (!drawing) {
    return (
      <span role="alert" className="text-xs text-red-600">
        Không tạo được mã QR.
      </span>
    );
  }
  return (
    <svg
      role="img"
      aria-label={`Mã QR ${value}`}
      viewBox={`0 0 ${drawing.viewBox} ${drawing.viewBox}`}
      shapeRendering="crispEdges"
      className={className}
      style={{ display: 'block', ...style }}
    >
      <rect width={drawing.viewBox} height={drawing.viewBox} fill="#ffffff" />
      <path d={drawing.path} fill="#000000" />
    </svg>
  );
}
