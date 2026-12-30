import { fixtureDetail, fixtureVersion, fixtureLine } from '../quote-layout/quote-layout.fixtures';
import { compareSheet, customerSheet, parseSheet, readQuoteExcel } from './quote-sheet.model';
import { QUOTE_LINES_MAX } from '@enterprise-platform/contracts-crm';
import { utils, write } from 'xlsx';

const first = fixtureLine({
  id: 'a',
  materialName: 'Cáp M70',
  unit: 'Mét',
  unitPrice: 260000,
  quantity: 100,
  estUnitCost: 177777,
});
const other = fixtureLine({ id: 'b', materialName: 'Mối hàn', unit: 'Lọ', quantity: 8 });
const detail = fixtureDetail(
  fixtureVersion({ lines: [first, other], priceParts: { a: { origin: 'Việt Nam', material: 235000, labor: 25000 } } }),
);

function parsed(grid = customerSheet(detail)) {
  const sheet = parseSheet('Lần 1', grid);
  if (!sheet) throw new Error('Không đọc được bảng mẫu.');
  return sheet;
}

describe('Excel báo giá', () => {
  it('chỉ xuất thông tin chào khách, giữ hai thành phần giá và ghép được khi đảo dòng', () => {
    const grid = customerSheet(detail);
    expect(JSON.stringify(grid)).not.toContain('177777');
    const sheet = parsed(grid);
    expect(sheet.rows[0]).toMatchObject({ material: 235000, labor: 25000 });
    sheet.rows.reverse();
    expect(compareSheet(detail, sheet)).toEqual([]);
    sheet.rows[1].material = 210000;
    sheet.rows[1].quantity = 90;
    expect(compareSheet(detail, sheet)).toMatchObject([{ lineId: 'a', quantity: true, price: false }]);
  });
  it('không tự xoá, thêm hoặc áp giá khi đổi tên, Sales ghép lại đúng dòng gốc', () => {
    const sheet = parsed();
    sheet.rows[1] = { ...sheet.rows[1], name: 'Thuốc hàn', quantity: 12, key: undefined, code: undefined };
    expect(compareSheet(detail, sheet)).toMatchObject([
      { lineId: null, add: false },
      { lineId: 'b', remove: false },
    ]);
    expect(compareSheet(detail, sheet, { 1: 'b' })).toMatchObject([{ lineId: 'b', quantity: true, price: false }]);
  });
  it('trùng tên và mất mã phải được xác nhận, không ghép theo thứ tự', () => {
    const sheet = parsed();
    sheet.rows = [sheet.rows[0], sheet.rows[0]].map((r) => ({ ...r, key: undefined }));
    expect(compareSheet(detail, sheet).filter((r) => r.lineId === null)).toHaveLength(2);
  });
  it.each(['Tổng cộng nhóm A', 'Cộng tiền', 'Tổng tiền', 'Subtotal', 'Total'])(
    'giữ đúng mã dòng khi gặp "%s" giữa hai nhóm của báo giá đã gửi',
    (label) => {
      const grid = customerSheet(detail);
      grid.splice(6, 0, [null, label, null, null, null, null, null, first.lineAmount]);
      const sheet = parsed(grid);
      expect(sheet.rows.map((row) => row.key)).toEqual(['a', 'b']);
      expect(compareSheet(detail, sheet)).toEqual([]);
    },
  );
  it('không bỏ vật tư có tên bắt đầu bằng Total và có đủ đơn vị, số lượng', () => {
    const grid = customerSheet(detail);
    grid[5][1] = 'Total Quartz 9000';
    expect(parsed(grid).rows[0].name).toBe('Total Quartz 9000');
  });
  it('nhận lại cả hai dòng tiêu đề lặp giữa các nhóm khi khách sao chép bảng đã gửi', () => {
    const grid = customerSheet(detail);
    grid.splice(6, 0, [null, 'TỔNG CỘNG NHÓM A', null, ' ', null, null, null, first.lineAmount],
      ['II', 'Nhóm B'], ...grid.slice(3, 5));
    expect(compareSheet(detail, parsed(grid))).toEqual([]);
  });
  it('đọc đúng tệp xlsx nhiều trang và từ chối dữ liệu không hợp lệ', async () => {
    const book = utils.book_new();
    for (const name of ['Lần 2', 'Lần 1']) utils.book_append_sheet(book, utils.aoa_to_sheet(customerSheet(detail)), name);
    const data = write(book, { type: 'array', bookType: 'xlsx' });
    const sheets = await readQuoteExcel({ name: 'test.xlsx', size: data.byteLength, arrayBuffer: async () => data } as File);
    expect(sheets.map((s) => s.name)).toEqual(['Lần 2', 'Lần 1']);
    expect(compareSheet(detail, sheets[0])).toEqual([]);
    const grid = customerSheet(detail);
    grid[5][4] = 'nhiều';
    expect(() => parseSheet('Lần 1', grid)).toThrow('số lượng');
  });
  it('nhận tới giới hạn, không tự cắt bỏ dòng thừa', () => {
    const head = customerSheet(detail).slice(0, 5);
    const rows = Array.from({ length: QUOTE_LINES_MAX }, (_, i) => [i + 1, 'Cáp', '', 'm', 100, 20000, 0]);
    expect(parseSheet('Bảng', [...head, ...rows])?.rows).toHaveLength(QUOTE_LINES_MAX);
    expect(() => parseSheet('Bảng', [...head, ...rows, rows[0]])).toThrow('vượt giới hạn');
    const groups = [...head, ...rows, [null, 'Tổng cộng nhóm A']];
    expect(parseSheet('Bảng', groups)?.rows).toHaveLength(QUOTE_LINES_MAX);
    expect(() => parseSheet('Bảng', [...groups, rows[0]])).toThrow('vượt giới hạn');
  });
});
