import { Workbook } from 'exceljs';
import {
  buildWorksheetGrid,
  columnLetter,
  formatCellValue,
  parseCsvGrid,
  readWorkbookPreview,
} from './spreadsheet-preview';

const text = (value: Parameters<typeof formatCellValue>[0], numFmt?: string) => formatCellValue(value, numFmt).text;

async function toArrayBuffer(workbook: Workbook): Promise<ArrayBuffer> {
  const buffer = await workbook.xlsx.writeBuffer();
  const bytes = new Uint8Array(buffer as ArrayBuffer);
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

describe('columnLetter', () => {
  it('đánh chữ cột như Excel', () => {
    expect([1, 26, 27, 52, 703].map(columnLetter)).toEqual(['A', 'Z', 'AA', 'AZ', 'AAA']);
  });
});

describe('formatCellValue — số và ngày theo định dạng của ô, dấu kiểu Việt Nam', () => {
  it('General: số nguyên để nguyên, số lẻ gọn', () => {
    expect(text(1234567)).toBe('1234567');
    expect(text(0.1 + 0.2)).toBe('0,3');
    expect(text(-12.5, 'General')).toBe('-12,5');
  });

  it('nhóm hàng nghìn, số chữ số lẻ, phần trăm', () => {
    expect(text(1234567.891, '#,##0')).toBe('1.234.568');
    expect(text(1234567.891, '#,##0.00')).toBe('1.234.567,89');
    expect(text(0.125, '0.0%')).toBe('12,5%');
    expect(text(5, '0.00')).toBe('5,00');
    expect(text(7, '000')).toBe('007');
  });

  it('ký hiệu tiền, chữ trong ngoặc kép và mục số âm riêng', () => {
    expect(text(1500000, '#,##0 [$₫-42A]')).toBe('1.500.000 ₫');
    expect(text(1500000, '#,##0" đ"')).toBe('1.500.000 đ');
    expect(text(-2500, '#,##0_);(#,##0)')).toBe('(2.500)');
    expect(text(-2500, '#,##0')).toBe('-2.500');
    expect(text(0, '#,##0;-#,##0;"-"')).toBe('-');
  });

  it('ngày giờ: Date từ exceljs và số ngày kiểu Excel', () => {
    const date = new Date(Date.UTC(2026, 10, 30, 14, 5, 9));
    expect(text(date, 'dd/mm/yyyy')).toBe('30/11/2026');
    expect(text(date, 'mm-dd-yy')).toBe('30/11/2026');
    expect(text(date, 'dd/mm/yyyy hh:mm:ss')).toBe('30/11/2026 14:05:09');
    expect(text(date, 'h:mm AM/PM')).toBe('2:05 PM');
    expect(text(date, 'General')).toBe('30/11/2026 14:05');
    // 46000 = 09/12/2025 theo hệ 1900.
    expect(text(46000, 'dd/mm/yyyy')).toBe('09/12/2025');
    expect(text(46000, 'dd.mm.yyyy')).toBe('09.12.2025');
  });

  it('công thức lấy kết quả, chữ có định dạng, lỗi và đúng/sai', () => {
    expect(text({ formula: 'SUM(A1:A2)', result: 30000 } as never, '#,##0')).toBe('30.000');
    expect(text({ richText: [{ text: 'Xe ' }, { text: 'bồn' }] } as never)).toBe('Xe bồn');
    expect(text({ error: '#DIV/0!' } as never)).toBe('#DIV/0!');
    expect(text(true)).toBe('TRUE');
    expect(text('abc', '"Mã: "@')).toBe('Mã: abc');
  });
});

describe('buildWorksheetGrid', () => {
  it('giữ ô gộp, căn số sang phải, bỏ dòng/cột ẩn và phần chỉ có định dạng', async () => {
    const workbook = new Workbook();
    const sheet = workbook.addWorksheet('Báo giá');
    sheet.getCell('A1').value = 'BÁO GIÁ TRIỂN KHAI';
    sheet.mergeCells('A1:C1');
    sheet.getCell('A1').font = { bold: true };
    sheet.getRow(2).values = ['Hạng mục', 'Số lượng', 'Đơn giá'];
    sheet.getRow(3).values = ['Xe bồn', 5, 1250000];
    sheet.getCell('C3').numFmt = '#,##0';
    sheet.getRow(4).values = ['Dòng ẩn', 1, 1];
    sheet.getRow(4).hidden = true;
    sheet.getCell('A20').border = { top: { style: 'thin' } };

    const loaded = await new Workbook().xlsx.load(await toArrayBuffer(workbook));
    const grid = buildWorksheetGrid(loaded.worksheets[0], false);

    expect(grid.columns.map((column) => column.letter)).toEqual(['A', 'B', 'C']);
    expect(grid.rows.map((row) => row.number)).toEqual([1, 2, 3]);
    const [title, ...covered] = grid.rows[0].cells;
    expect(title).toMatchObject({ text: 'BÁO GIÁ TRIỂN KHAI', colSpan: 3, style: { bold: true } });
    expect(covered).toEqual([null, null]);
    expect(grid.rows[2].cells[2]).toMatchObject({ text: '1.250.000', align: 'right', numeric: true });
    expect(grid.rows[2].cells[0]).toMatchObject({ text: 'Xe bồn', align: 'left' });
    expect(grid.truncatedRows || grid.truncatedColumns).toBe(false);
  });

  it('cắt theo trần dòng/cột và báo tổng số', async () => {
    const workbook = new Workbook();
    const sheet = workbook.addWorksheet('Lớn');
    for (let r = 1; r <= 30; r += 1) sheet.getRow(r).values = Array.from({ length: 12 }, (_, c) => r * 100 + c);
    const [source] = await readWorkbookPreview(await toArrayBuffer(workbook), { maxRows: 10, maxColumns: 5 });
    const grid = source.build();
    expect(grid.rows).toHaveLength(10);
    expect(grid.columns).toHaveLength(5);
    expect(grid).toMatchObject({ totalRows: 30, totalColumns: 12, truncatedRows: true, truncatedColumns: true });
  });

  it('bỏ sheet ẩn', async () => {
    const workbook = new Workbook();
    workbook.addWorksheet('Hiện').getCell('A1').value = 1;
    workbook.addWorksheet('Ẩn', { state: 'hidden' }).getCell('A1').value = 2;
    const sheets = await readWorkbookPreview(await toArrayBuffer(workbook));
    expect(sheets.map((sheet) => sheet.name)).toEqual(['Hiện']);
  });
});

describe('parseCsvGrid', () => {
  it('tách ngoặc kép, xuống dòng trong ô, BOM và đoán dấu chấm phẩy', () => {
    const grid = parseCsvGrid('﻿Tên;Ghi chú;Tiền\r\n"Nguyễn ""A""";"dòng 1\ndòng 2";10.000\r\n');
    expect(grid.rows.map((row) => row.cells.map((cell) => cell?.text))).toEqual([
      ['Tên', 'Ghi chú', 'Tiền'],
      ['Nguyễn "A"', 'dòng 1\ndòng 2', '10.000'],
    ]);
    expect(grid.rows[1].cells[2]).toMatchObject({ align: 'right', numeric: true });
    expect(grid.totalRows).toBe(2);
  });

  it('cắt theo trần và giữ tổng số', () => {
    const csv = Array.from({ length: 25 }, (_, r) => Array.from({ length: 8 }, (_, c) => `${r}-${c}`).join(',')).join('\n');
    const grid = parseCsvGrid(csv, { maxRows: 20, maxColumns: 3 });
    expect(grid.rows).toHaveLength(20);
    expect(grid.columns).toHaveLength(3);
    expect(grid).toMatchObject({ totalRows: 25, totalColumns: 8, truncatedRows: true, truncatedColumns: true });
  });
});
