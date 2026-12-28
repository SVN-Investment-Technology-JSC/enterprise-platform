import { invalidSheetAmount, QUOTE_LINES_MAX, quoteExcelProblem } from '@enterprise-platform/contracts-crm';
import { utils, write } from 'xlsx';
import { fixtureDetail, fixtureVersion, fixtureLine } from '../quote-layout/quote-layout.fixtures';
import { layoutFromGrid, matchingLayouts, type SheetGrid } from './quote-excel-layout';
import { mappedWorkbook } from './quote-excel-export';
import { compareSheet, customerSheet, readGrid, readQuoteExcel } from './quote-sheet.model';

const line = fixtureLine({
  id: 'a', materialName: 'Cáp điện', unit: 'm', materialCode: '0012',
  unitPrice: 120, quantity: 3, lineAmount: 360, estUnitCost: 84,
});
const detail = fixtureDetail(fixtureVersion({
  lines: [line], priceParts: { a: { origin: 'Việt Nam', material: 100, labor: 20 } },
}));
const grid: SheetGrid = {
  name: 'Vật tư', merges: [], widths: [18, 26, 24, 12, 10, 20],
  cells: [
    ['Thông tin cũ'], ['Mã hàng', 'Mô tả', 'Đơn giá', 'Số lượng', 'ĐVT', 'Thành tiền'],
    ['0012', 'Cáp điện', 120, 3, 'm', 360],
  ],
};
const template = { ...layoutFromGrid(grid), id: 't1', heading: 'Gửi {khach_hang}', footer: 'Lần {lan}' };

function workbookFile(cells: unknown[][]): File {
  const book = utils.book_new();
  utils.book_append_sheet(book, utils.aoa_to_sheet(cells), 'Phản hồi');
  const bytes = write(book, { type: 'array', bookType: 'xlsx' });
  return { name: 'phan-hoi.xlsx', size: bytes.byteLength, arrayBuffer: async () => bytes } as File;
}

describe('Mẫu Excel theo công ty', () => {
  it('đọc tệp mới có cột đảo thứ tự, giữ nguyên cơ cấu giá và xuất xứ khi chỉ có một đơn giá', () => {
    expect(template).toMatchObject({
      headerRow: 2, firstRow: 3, columns: { code: 0, name: 1, material: 2, quantity: 3, unit: 4, amount: 5 },
    });
    expect(quoteExcelProblem(template)).toBeUndefined();
    expect(JSON.stringify(template)).not.toContain('Thông tin cũ');
    const unknown = readGrid(grid, []);
    expect(unknown.error).toContain('Không nhận ra');
    expect(compareSheet(detail, readGrid(grid, [], layoutFromGrid(grid)))).toEqual([]);
    expect(compareSheet(detail, readGrid(grid, [template]))).toEqual([]);
  });

  it('đọc hai hàng tiêu đề POSO từ dòng 11, dừng đúng ở dòng tổng và giữ mã trên bản chuẩn', () => {
    const legacy = customerSheet(detail);
    const poso = {
      ...grid, widths: Array(16).fill(16), merges: [[10, 5, 10, 6]],
      cells: [...Array.from({ length: 10 }, () => []), ...legacy.slice(3).map((r) => r.slice(0, 9))],
    };
    const layout = layoutFromGrid(poso);
    expect(layout).toMatchObject({
      headerRow: 11, firstRow: 13, columns: { name: 1, origin: 2, unit: 3, quantity: 4, material: 5, labor: 6, amount: 7 },
      merges: [[0, 5, 0, 6]],
    });
    expect(layout.widths).toHaveLength(9);
    expect(quoteExcelProblem(layout)).toBeUndefined();
    expect(readGrid(poso, [layout]).rows).toHaveLength(1);
    expect(readGrid({ ...grid, cells: legacy }, []).rows[0]).toMatchObject({ key: 'a', code: '0012' });
  });

  it('đối chiếu đủ các nhóm trong tệp mới, không báo thiếu vật tư sau tổng nhóm', async () => {
    const file = workbookFile([
      ...grid.cells,
      ['', 'Tổng cộng nhóm A', null, null, null, 360],
      [], ['Nhóm B'], grid.cells[1],
      ['0023', 'Ống nhựa', 50, 4, 'm', 200],
      ['', 'Subtotal', null, 4, null, 200],
      ['0034', 'Kẹp', 10, 2, 'cái', 20],
      ['', 'TỔNG CỘNG', null, null, null, 580],
      ['', 'Thuế VAT (8%)', null, null, null, 46],
      ['', 'Tổng cộng sau thuế', null, null, null, 626],
      ['Ghi chú', 'Giao trong 7 ngày'], ['Đại diện bên mua', 'Đại diện bên bán'],
    ]);
    const second = fixtureLine({ id: 'b', materialName: 'Ống nhựa', materialCode: '0023', unit: 'm', unitPrice: 50, quantity: 3, lineAmount: 150 });
    const quote = fixtureDetail(fixtureVersion({ ...detail.version, lines: [line, second] }));
    const [sheet] = await readQuoteExcel(file, [template]);
    expect(sheet.error).toBeUndefined();
    expect(sheet.rows.map((r) => r.code)).toEqual(['0012', '0023', '0034']);
    expect(compareSheet(quote, sheet)).toMatchObject([
      { lineId: 'b', quantity: true, incoming: { quantity: 4, amount: 200 } },
      { lineId: null, incoming: { name: 'Kẹp' }, add: false },
    ]);
  });

  it('chặn toàn bộ trang nếu một vật tư sau tổng nhóm bị thiếu số lượng', () => {
    const cells = [...grid.cells, ['Tổng cộng', null, null, null, null, 360], ['0023', 'Ống nhựa', 50, null, 'm', 200]];
    const sheet = readGrid({ ...grid, cells }, [], layoutFromGrid(grid));
    expect(sheet.error).toContain('Dòng 5');
    expect(sheet.rows).toEqual([]);
  });

  it('tính giới hạn theo số vật tư, kể cả khi tệp có nhiều tiêu đề và tổng nhóm', async () => {
    const cells = grid.cells.slice(0, 2);
    for (let i = 0; i < QUOTE_LINES_MAX; i++) {
      if (i % 5 === 0) cells.push(['Nhóm ' + (i / 5 + 1)]);
      cells.push([String(i), 'Vật tư ' + i, 50, 2, 'm', 100]);
      if (i % 5 === 4) cells.push(['Tổng cộng nhóm', null, null, null, null, 500]);
    }
    const [sheet] = await readQuoteExcel(workbookFile(cells), [template]);
    expect(sheet.error).toBeUndefined();
    expect(sheet.rows).toHaveLength(QUOTE_LINES_MAX);
    expect(sheet.rows.at(-1)?.code).toBe(String(QUOTE_LINES_MAX - 1));
  });

  it('không coi ghi chú gộp ở cột số lượng là hạng mục sau khi xuất mẫu riêng', async () => {
    const quantityFirst = {
      ...template, columns: { ...template.columns, quantity: 0, code: 3 },
      headers: [['Số lượng', 'Mô tả', 'Đơn giá', 'Mã hàng', 'ĐVT', 'Thành tiền']],
    };
    const bytes = await mappedWorkbook(detail, quantityFirst);
    const file = { name: 'nhieu-nhom.xlsx', size: bytes.byteLength, arrayBuffer: async () => bytes } as File;
    const [sheet] = await readQuoteExcel(file, [quantityFirst]);
    expect(sheet.error).toBeUndefined();
    expect(compareSheet(detail, sheet)).toEqual([]);
  });

  it('cảnh báo khi còn vật tư sau dấu kết thúc ẩn của CRM', () => {
    const cells = [
      grid.cells[0], [...grid.cells[1], 'CRM-LINE-ID'], [...grid.cells[2], line.id],
      ['', 'Tổng cộng', null, null, null, 360, 'CRM-END'],
      ['0023', 'Ống nhựa', 50, 4, 'm', 200],
      ['CRM-QUOTE', detail.code, detail.version.versionNo, template.id],
    ];
    const sheet = readGrid({ ...grid, cells }, [template]);
    expect(sheet.error).toContain('Dòng 5');
    expect(sheet.rows).toEqual([]);
  });

  it('không đoán khi trùng mẫu, tiêu đề lệch hoặc cột trùng nhau', () => {
    const other = { ...template, id: 't2' };
    expect(readGrid(grid, [template, other]).candidates).toHaveLength(2);
    expect(readGrid(grid, [template, other], other).rows).toHaveLength(1);
    expect(matchingLayouts(grid, [{ ...template, active: false }])).toHaveLength(0);
    expect(matchingLayouts({ ...grid, cells: grid.cells.slice(1) }, [template])).toHaveLength(0);
    expect(quoteExcelProblem({ ...template, columns: { ...template.columns, amount: 0 } })).toContain('chỉ được');
    expect(quoteExcelProblem({ ...template, columns: { ...template.columns, unit: undefined } })).toContain('Đơn vị');
  });

  it('phát hiện cả mã mới, thành tiền trống, chỉ sửa thành tiền và mã dòng không đúng', () => {
    const sheet = readGrid(grid, [template]);
    const row = sheet.rows[0];
    const changed = (data: Partial<typeof row>) => compareSheet(detail, { ...sheet, rows: [{ ...row, ...data }] });
    expect(changed({ code: '0022' })).toMatchObject([{ lineId: 'a', incoming: { code: '0022' }, price: false, quantity: false }]);
    expect(changed({ key: 'unknown', quantity: 5 })).toMatchObject([{ keyChanged: true, quantity: false }]);
    for (const amount of [null, 359]) {
      const [diff] = changed({ amount });
      expect(diff.lineId).toBe('a');
      expect(invalidSheetAmount(diff.incoming, diff.original)).toBe(true);
    }
    expect(changed({ name: 'Cáp thay thế' })).toMatchObject([{ lineId: 'a', original: { code: '0012' } }]);
    expect(changed({ code: undefined, amount: undefined })).toEqual([]);
  });

  it('khi tên và mã trỏ tới hai vật tư khác nhau, chờ Sales chọn thay vì tự ghép', () => {
    const second = { ...line, id: 'b', materialName: 'Cáp khác', materialCode: '0023' };
    const quote = fixtureDetail(fixtureVersion({ lines: [line, second] }));
    const sheet = readGrid(grid, [template]);
    sheet.rows[0].code = second.materialCode;
    expect(compareSheet(quote, sheet)).toMatchObject([
      { lineId: null, add: false }, { lineId: 'a', remove: false }, { lineId: 'b', remove: false },
    ]);
    expect(compareSheet(quote, sheet, { 0: 'a' })[0]).toMatchObject({ lineId: 'a', incoming: { code: '0023' } });
  });

  it('xuất rồi đọc lại tệp thật bằng khóa ẩn, chọn đúng mẫu trong số các mẫu giống nhau', async () => {
    const bytes = await mappedWorkbook(detail, template);
    const file = { name: 'gop-y.xlsx', size: bytes.byteLength, arrayBuffer: async () => bytes } as File;
    const [sheet] = await readQuoteExcel(file, [{ ...template, id: 't2', name: 'Khác' }, template]);
    expect(sheet).toMatchObject({
      code: detail.code, version: detail.version.versionNo, templateName: template.name,
      rows: [{ code: '0012', key: line.id, material: 120, amount: 360 }],
    });
    expect(compareSheet(detail, sheet)).toEqual([]);
    const [stale] = await readQuoteExcel(file, [{ ...template, id: 'other' }]);
    expect(stale.error).toContain('lúc xuất');
    expect(stale.rows).toHaveLength(0);
  });
});
