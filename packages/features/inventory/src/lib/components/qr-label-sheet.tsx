'use client';

import { Fragment } from 'react';
import { layoutLabelPages, type QrLabelItem, type QrLabelSize } from '../qr-label.model';
import { QrCodeSvg } from './qr-code-svg';

const MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';

/**
 * Một tem: mã QR bên trái; bên phải mã (chữ đậm, đơn cách), tên (xuống dòng), ĐVT và vị trí kệ nếu có.
 * Kích thước tính bằng mm và pt theo khổ tem (không dùng cỡ chữ của giao diện) để in ra đúng cỡ thật.
 */
export function QrLabel({ item, size }: { readonly item: QrLabelItem; readonly size: QrLabelSize }) {
  const meta = [item.unit ? `ĐVT: ${item.unit}` : '', item.location ? `Kệ: ${item.location}` : ''].filter(Boolean).join(' · ');
  return (
    <div
      data-testid="qr-label"
      data-code={item.code}
      style={{
        width: `${size.widthMm}mm`,
        height: `${size.heightMm}mm`,
        boxSizing: 'border-box',
        display: 'flex',
        alignItems: 'center',
        gap: '1.5mm',
        padding: '1.5mm',
        overflow: 'hidden',
        background: '#ffffff',
        color: '#000000',
        pageBreakInside: 'avoid',
        breakInside: 'avoid',
      }}
    >
      <QrCodeSvg value={item.code} style={{ width: `${size.qrMm}mm`, height: `${size.qrMm}mm`, flex: 'none' }} />
      <div style={{ minWidth: 0, flex: 1, display: 'flex', flexDirection: 'column', gap: '0.6mm' }}>
        <div style={{ fontFamily: MONO, fontWeight: 700, fontSize: `${size.codePt}pt`, lineHeight: 1.15, overflowWrap: 'anywhere' }}>{item.code}</div>
        <div style={{ fontSize: `${size.namePt}pt`, lineHeight: 1.2, overflowWrap: 'anywhere' }}>{item.name}</div>
        {meta ? <div style={{ fontSize: `${size.metaPt}pt`, lineHeight: 1.2, color: '#333333', overflowWrap: 'anywhere' }}>{meta}</div> : null}
      </div>
    </div>
  );
}

/**
 * Các trang tem theo khổ đã chọn: cuộn tem một tem một trang; A4 xếp lưới cột × hàng rồi sang trang mới.
 * Dùng cho cả xem trước (có thể thu nhỏ bằng `zoom` của nơi gọi) lẫn in thật (đặt trong `#qr-print-root`).
 */
export function QrLabelSheet({
  labels,
  size,
  skip = 0,
}: {
  readonly labels: readonly QrLabelItem[];
  readonly size: QrLabelSize;
  /** Số ô đầu trang đầu để trống (dùng lại tờ A4 đã in dở). */
  readonly skip?: number;
}) {
  const pages = layoutLabelPages(labels, size, skip);
  return (
    <Fragment>
      {pages.map((page, index) => (
        <div
          key={index}
          data-testid="qr-page"
          style={{
            width: `${size.pageWidthMm}mm`,
            height: `${size.pageHeightMm}mm`,
            display: 'grid',
            gridTemplateColumns: `repeat(${size.columns}, ${size.widthMm}mm)`,
            gridAutoRows: `${size.heightMm}mm`,
            alignContent: 'start',
            background: '#ffffff',
            overflow: 'hidden',
            breakAfter: index === pages.length - 1 ? 'auto' : 'page',
            pageBreakAfter: index === pages.length - 1 ? 'auto' : 'always',
          }}
        >
          {page.map((item, position) =>
            item ? (
              <QrLabel key={`${item.code}-${position}`} item={item} size={size} />
            ) : (
              <div key={`blank-${position}`} data-testid="qr-blank" aria-hidden="true" />
            ),
          )}
        </div>
      ))}
    </Fragment>
  );
}
