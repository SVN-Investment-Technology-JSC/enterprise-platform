/** @jest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react';
import { cellStyle, placeImage, SheetPreview } from './sheet-preview';
import type { SheetCell, SheetGrid, SheetSource } from './spreadsheet-preview';

const grid = (over: Partial<SheetGrid> = {}): SheetGrid => ({
  columns: [
    { letter: 'A', width: 80 },
    { letter: 'B', width: 120 },
  ],
  rows: [],
  totalRows: 0,
  totalColumns: 2,
  truncatedRows: false,
  truncatedColumns: false,
  showGridLines: true,
  defaultRowHeight: 20,
  images: [],
  ...over,
});

const source = (name: string, value: SheetGrid): SheetSource => ({ name, build: () => value });
const cell = (over: Partial<SheetCell> = {}): SheetCell => ({ text: 'a', align: 'left', numeric: false, ...over });

describe('SheetPreview', () => {
  it('dựng ô theo tệp: ô gộp, chữ xuống dòng hay không, viền, font, chiều cao dòng, đường lưới', () => {
    const value = grid({
      rows: [
        {
          number: 1,
          height: 40,
          cells: [
            cell({ text: 'Chuyển khoản', colSpan: 2, style: { bold: true, fontFamily: "'Arial', sans-serif", fontSize: 13.3, color: '#123456', background: '#ffeeee' } }),
            null,
          ],
        },
        { number: 2, cells: [cell({ text: 'Dài dài dài', wrap: true, border: { bottom: { width: 2, style: 'dashed', color: '#ff0000' } } }), cell({ text: '5', align: 'right', numeric: true })] },
      ],
    });
    render(<SheetPreview sheets={[source('Sheet1', value)]} />);
    const table = screen.getByRole('table', { name: 'Sheet1' });
    expect(table.className).toMatch(/sheetGrid/);
    const merged = screen.getByText('Chuyển khoản') as HTMLTableCellElement;
    expect(merged.colSpan).toBe(2);
    expect(merged.className).toMatch(/cellNowrap/);
    expect(merged.style.fontWeight).toBe('700');
    expect(merged.style.fontFamily).toContain('Arial');
    expect(merged.style.fontSize).toBe('13.3px');
    expect(merged.style.color).toBe('rgb(18, 52, 86)');
    expect(merged.closest('tr')?.style.height).toBe('40px');
    const wrapped = screen.getByText('Dài dài dài') as HTMLTableCellElement;
    expect(wrapped.className).toMatch(/cellWrap/);
    expect(wrapped.style.borderBottom).toContain('2px dashed');
    expect(wrapped.closest('tr')?.style.height).toBe('20px');
    expect((screen.getByText('5') as HTMLElement).style.textAlign).toBe('right');
  });

  it('sheet tắt đường lưới thì không có lớp lưới', () => {
    render(<SheetPreview sheets={[source('S', grid({ showGridLines: false, rows: [{ number: 1, cells: [cell(), cell({ text: 'b' })] }] }))]} />);
    expect(screen.getByRole('table').className).not.toMatch(/sheetGrid/);
  });

  it('rich text hiện từng đoạn với kiểu riêng', () => {
    const value = grid({
      rows: [{ number: 1, cells: [cell({ text: 'Phần dành', runs: [{ text: 'Phần ', bold: true }, { text: 'dành', italic: true, underline: true, color: '#ff0000' }] }), cell({ text: 'b' })] }],
    });
    render(<SheetPreview sheets={[source('S', value)]} />);
    expect((screen.getByText('Phần') as HTMLElement).style.fontWeight).toBe('700');
    const second = screen.getByText('dành') as HTMLElement;
    expect(second.style.fontStyle).toBe('italic');
    expect(second.style.textDecoration).toBe('underline');
  });

  it('nhiều sheet có tab chuyển; cắt bớt thì có lời báo; sheet trống có thông báo', () => {
    const one = grid({ rows: [{ number: 1, cells: [cell({ text: 'một' }), cell({ text: 'x' })] }], truncatedRows: true, totalRows: 5000 });
    render(<SheetPreview sheets={[source('Một', one), source('Hai', grid())]} />);
    expect(screen.getByRole('note').textContent).toContain('5.000');
    fireEvent.click(screen.getByRole('tab', { name: 'Hai' }));
    expect(screen.getByText('Sheet này trống.')).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Hai' }).getAttribute('aria-selected')).toBe('true');
  });

  it('ảnh nhúng: vẽ ảnh khi đo được dòng neo (jsdom không có bố cục nên chỉ kiểm ảnh có mặt)', () => {
    const value = grid({
      rows: [{ number: 1, cells: [cell(), cell({ text: 'b' })] }],
      images: [{ src: 'data:image/png;base64,AAAA', col: 1, row: 0, colOffset: 4, rowOffset: 2, width: 100, height: 30 }],
    });
    const { container } = render(<SheetPreview sheets={[source('S', value)]} />);
    const img = container.querySelector('img');
    expect(img?.getAttribute('src')).toBe('data:image/png;base64,AAAA');
    expect(img?.style.width).toBe('100px');
    expect(img?.style.height).toBe('30px');
    // Cột B bắt đầu sau cột tiêu đề (44) + cột A (80), cộng lệch 4.
    expect(img?.style.left).toBe('128px');
  });
});

describe('placeImage', () => {
  const left = (index: number) => 44 + index * 100;
  const top = (index: number) => 20 + index * 25;

  it('có kích thước thì dùng kích thước; neo cuối thì tính theo hai ô neo', () => {
    expect(placeImage({ src: 's', col: 1, row: 1, colOffset: 5, rowOffset: 3, width: 60, height: 20 }, left, top)).toEqual([
      { src: 's', left: 149, top: 48, width: 60, height: 20 },
    ]);
    expect(placeImage({ src: 's', col: 0, row: 0, colOffset: 0, rowOffset: 0, toCol: 2, toRow: 2, toColOffset: 10, toRowOffset: 5 }, left, top)).toEqual([
      { src: 's', left: 44, top: 20, width: 210, height: 55 },
    ]);
  });

  it('không đo được dòng neo hoặc kích thước không hợp lệ thì bỏ', () => {
    expect(placeImage({ src: 's', col: 0, row: 9, colOffset: 0, rowOffset: 0, width: 10, height: 10 }, left, () => undefined)).toEqual([]);
    expect(placeImage({ src: 's', col: 0, row: 0, colOffset: 0, rowOffset: 0, width: 0, height: 10 }, left, top)).toEqual([]);
  });
});

describe('cellStyle', () => {
  it('ô thường không có kiểu; thụt lề đẩy theo bên căn; viền bốn cạnh', () => {
    expect(cellStyle(cell())).toBeUndefined();
    expect(cellStyle(cell({ indent: 2 }))).toMatchObject({ paddingLeft: 21 });
    expect(cellStyle(cell({ indent: 1, align: 'right' }))).toMatchObject({ paddingRight: 12 });
    const css = cellStyle(cell({ border: { top: { width: 1, style: 'solid', color: '#000000' }, left: { width: 3, style: 'double', color: '#111111' } } }));
    expect(css).toMatchObject({ borderTop: '1px solid #000000', borderLeft: '3px double #111111' });
  });
});
