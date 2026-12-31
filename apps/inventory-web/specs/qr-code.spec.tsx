/* eslint-disable @nx/enforce-module-boundaries -- spec dùng thành phần nội bộ chưa export ra index */
import React from 'react';
import { TextEncoder as NodeTextEncoder } from 'util';

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import jsQR from 'jsqr';
import { buildQrMatrix, qrFileName, qrPixels, qrSvgMarkup, qrSvgPath } from '../../../packages/features/inventory/src/lib/qr-code.model';
import { clampCopies, clampSkip, expandLabels, layoutLabelPages, pageCountFor, paginateLabels, labelSizeOf, printCss, QR_LABEL_SIZES } from '../../../packages/features/inventory/src/lib/qr-label.model';
import { PrintQrDialog } from '../../../packages/features/inventory/src/lib/components/print-qr-dialog';

// jsdom không có TextEncoder (trình duyệt thật có).
if (typeof globalThis.TextEncoder === 'undefined') (globalThis as unknown as { TextEncoder: unknown }).TextEncoder = NodeTextEncoder;

function decode(text: string): string | undefined {
  const { data, width, height } = qrPixels(buildQrMatrix(text), 4, 4);
  return jsQR(data, width, height)?.data;
}

describe('bộ sinh mã QR', () => {
  it.each(['AST-MBA-KHO-01', 'VT-001', 'CAP-TT-3x70mm²', 'Bu lông M10', 'a'.repeat(80)])('QR của "%s" giải mã lại đúng mã', (code) => {
    expect(decode(code)).toBe(code);
  });

  it('mã ngắn dùng phiên bản nhỏ, mức sửa lỗi M', () => {
    const matrix = buildQrMatrix('AST-MBA-KHO-01');
    expect(matrix.errorLevel).toBe('M');
    expect(matrix.version).toBeLessThanOrEqual(3);
    expect(matrix.size).toBe(17 + 4 * matrix.version);
  });

  it('nội dung rỗng bị từ chối', () => {
    expect(() => buildQrMatrix('')).toThrow();
  });

  it('SVG có nền trắng, module đen và đúng viền', () => {
    const matrix = buildQrMatrix('VT-1');
    const svg = qrSvgMarkup('VT-1', 256, 4);
    expect(svg).toContain('fill="#000000"');
    expect(svg).toContain(`viewBox="0 0 ${matrix.size + 8} ${matrix.size + 8}"`);
    expect(qrSvgPath(matrix, 2).viewBox).toBe(matrix.size + 4);
  });

  it('tên tệp tải về an toàn', () => {
    expect(qrFileName('AST A/1', 'png')).toBe('QR-AST-A-1.png');
    expect(qrFileName('  ', 'svg')).toBe('QR-ma.svg');
  });
});

describe('khổ tem và chia trang', () => {
  const items = [
    { code: 'A', name: 'Một' },
    { code: 'B', name: 'Hai' },
    { code: 'A', name: 'Trùng' },
    { code: ' ', name: 'Rỗng' },
  ];

  it('nhân bản theo số bản, gộp mã trùng, bỏ mã rỗng', () => {
    expect(expandLabels(items, 3).map((item) => item.code)).toEqual(['A', 'A', 'A', 'B', 'B', 'B']);
  });

  it('số bản được kẹp từ 1 đến 99', () => {
    expect(clampCopies(0)).toBe(1);
    expect(clampCopies('abc')).toBe(1);
    expect(clampCopies(500)).toBe(99);
    expect(clampCopies(4.9)).toBe(4);
  });

  it('cuộn tem một tem mỗi trang, A4 24 tem mỗi trang', () => {
    const labels = Array.from({ length: 30 }, (_, index) => index);
    expect(paginateLabels(labels, labelSizeOf('50x30'))).toHaveLength(30);
    const a4 = paginateLabels(labels, labelSizeOf('a4-3x8'));
    expect(a4.map((page) => page.length)).toEqual([24, 6]);
  });

  it('nhiều lần chọn dồn chung một lô: 12 tem vào đúng một trang A4, ô bỏ qua để dùng lại tờ dở', () => {
    const a4 = labelSizeOf('a4-3x8');
    const labels = Array.from({ length: 12 }, (_, index) => index);
    expect(layoutLabelPages(labels, a4)).toHaveLength(1);
    expect(pageCountFor(12, a4)).toBe(1);
    expect(pageCountFor(12, labelSizeOf('50x30'))).toBe(12);
    // Bỏ 20 ô đầu: tờ đã in dở còn 4 ô, 12 tem tràn sang trang hai.
    const skipped = layoutLabelPages(labels, a4, 20);
    expect(skipped.map((page) => page.length)).toEqual([24, 8]);
    expect(skipped[0].slice(0, 20).every((cell) => cell === null)).toBe(true);
    expect(skipped[0].slice(20)).toEqual([0, 1, 2, 3]);
    expect(clampSkip(99, a4)).toBe(23);
    expect(clampSkip(-3, a4)).toBe(0);
    expect(clampSkip(5, labelSizeOf('50x30'))).toBe(0);
  });

  it('có ba khổ và CSS in chỉ in vùng tem đúng khổ giấy', () => {
    expect(QR_LABEL_SIZES.map((size) => size.id)).toEqual(['50x30', '70x40', 'a4-3x8']);
    const css = printCss(labelSizeOf('70x40'), 'root');
    expect(css).toContain('@page{size:70mm 40mm;margin:0}');
    expect(css).toContain('body>*:not(#root){display:none!important}');
    expect(printCss(labelSizeOf('a4-3x8'), 'root')).toContain('size:A4');
  });
});

describe('hộp thoại in mã QR', () => {
  const items = [
    { code: 'VT-001', name: 'Bu lông M10', unit: 'Cái', location: 'Kệ A / Ngăn 2' },
    { code: 'AST-MBA-KHO-01', name: 'Máy biến áp kho', unit: 'Cái' },
  ];
  beforeEach(() => {
    window.localStorage.clear();
    window.print = jest.fn();
  });
  afterEach(cleanup);

  it('xem trước có QR + mã + tên + ĐVT/kệ cho mỗi mã', () => {
    render(<PrintQrDialog items={items} onClose={jest.fn()} />);
    const preview = within(screen.getByTestId('qr-preview'));
    const labels = preview.getAllByTestId('qr-label');
    expect(labels.map((label) => label.getAttribute('data-code'))).toEqual(['VT-001', 'AST-MBA-KHO-01']);
    expect(within(labels[0]).getByText('Bu lông M10')).toBeTruthy();
    expect(within(labels[0]).getByText('ĐVT: Cái · Kệ: Kệ A / Ngăn 2')).toBeTruthy();
    expect(within(labels[0]).getByRole('img', { name: 'Mã QR VT-001' })).toBeTruthy();
  });

  it('đổi số bản và khổ A4 thì đổi số tem, số trang', () => {
    render(<PrintQrDialog items={items} onClose={jest.fn()} />);
    fireEvent.change(screen.getByLabelText('Số bản mỗi mã'), { target: { value: '15' } });
    expect(within(screen.getByTestId('qr-preview')).getAllByTestId('qr-label')).toHaveLength(30);
    expect(screen.getByText('Tổng 30 tem, 30 trang.')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Giấy A4, lưới 3 × 8 (24 tem)'));
    expect(screen.getByText('Tổng 30 tem, 2 trang.')).toBeTruthy();
  });

  it('khổ cuộn tem tốn nhiều trang: gợi ý dùng A4 và bấm là chuyển khổ', () => {
    render(<PrintQrDialog items={items} onClose={jest.fn()} />);
    fireEvent.change(screen.getByLabelText('Số bản mỗi mã'), { target: { value: '6' } });
    expect(screen.getByText('Tổng 12 tem, 12 trang.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Dùng Giấy A4/ }));
    expect(screen.getByText('Tổng 12 tem, 1 trang.')).toBeTruthy();
    expect(within(screen.getByTestId('qr-preview')).getAllByTestId('qr-page')).toHaveLength(1);
  });

  it('A4: đặt ô bắt đầu thì bỏ qua các ô đầu trang', () => {
    render(<PrintQrDialog items={items} onClose={jest.fn()} />);
    fireEvent.click(screen.getByLabelText('Giấy A4, lưới 3 × 8 (24 tem)'));
    fireEvent.change(screen.getByLabelText('Bắt đầu từ ô số'), { target: { value: '24' } });
    const preview = within(screen.getByTestId('qr-preview'));
    expect(preview.getAllByTestId('qr-blank')).toHaveLength(23);
    expect(screen.getByText('Tổng 2 tem, 2 trang.')).toBeTruthy();
  });

  it('In gọi window.print và có bản in riêng chỉ chứa tem', () => {
    render(<PrintQrDialog items={items} onClose={jest.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /In 2 tem/ }));
    expect(window.print).toHaveBeenCalledTimes(1);
    const root = document.getElementById('qr-print-root');
    expect(root).toBeTruthy();
    expect(root?.querySelectorAll('[data-testid="qr-label"]')).toHaveLength(2);
    expect(Array.from(document.querySelectorAll('style')).some((style) => (style.textContent ?? '').includes('@media print') && (style.textContent ?? '').includes('qr-print-root'))).toBe(true);
  });

  it('nhớ khổ tem đã chọn cho lần sau', () => {
    const { unmount } = render(<PrintQrDialog items={items} onClose={jest.fn()} />);
    fireEvent.click(screen.getByLabelText('Tem 70 × 40 mm'));
    fireEvent.click(screen.getByRole('button', { name: /In 2 tem/ }));
    unmount();
    render(<PrintQrDialog items={items} onClose={jest.fn()} />);
    expect((screen.getByLabelText('Tem 70 × 40 mm') as HTMLInputElement).checked).toBe(true);
  });

  it('có nút tải PNG và SVG cho một mã', () => {
    render(<PrintQrDialog items={items} onClose={jest.fn()} />);
    expect(screen.getByRole('button', { name: /Tải PNG/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Tải SVG/ })).toBeTruthy();
  });
});
