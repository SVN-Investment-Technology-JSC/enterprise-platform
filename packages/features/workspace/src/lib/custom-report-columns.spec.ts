import type { CustomReportDocument } from '@enterprise-platform/contracts-workspace';
import { columnChoices, readHiddenColumns, withVisibleColumns, writeHiddenColumns } from './custom-report-columns';

const doc: CustomReportDocument = {
  key: 'savina-du-an',
  title: 'Báo cáo',
  generatedAt: 'now',
  blocks: [
    { type: 'kpis', items: [{ label: 'Số dự án', value: '2' }] },
    {
      type: 'table',
      columns: [
        { key: 'name', label: 'Tên dự án' },
        { key: 'code', label: 'Mã dự án' },
        { key: 'value', label: 'Giá trị hợp đồng', format: 'money' },
      ],
      rows: [{ name: 'A', code: 'DA-1', value: 100 }],
    },
    { type: 'table', columns: [{ key: 'code', label: 'Mã dự án' }, { key: 'note', label: 'Ghi chú' }], rows: [{ code: 'DA-1', note: 'x' }] },
  ],
};

afterEach(() => window.localStorage.clear());

describe('chọn cột hiển thị của báo cáo riêng', () => {
  it('gộp cột của mọi bảng theo khoá, giữ thứ tự xuất hiện', () => {
    expect(columnChoices(doc).map((choice) => choice.key)).toEqual(['name', 'code', 'value', 'note']);
    expect(columnChoices(undefined)).toEqual([]);
  });

  it('bỏ đúng các cột đã tắt ở mọi bảng, không đụng khối khác và dòng dữ liệu', () => {
    const shown = withVisibleColumns(doc, new Set(['code', 'value']));
    const tables = shown.blocks.filter((block) => block.type === 'table');
    expect(tables.map((block) => block.type === 'table' && block.columns.map((column) => column.key))).toEqual([['name'], ['note']]);
    expect(shown.blocks[0]).toBe(doc.blocks[0]);
    expect(tables[0]?.type === 'table' && tables[0].rows).toEqual([{ name: 'A', code: 'DA-1', value: 100 }]);
    // Không tắt gì thì trả nguyên tài liệu.
    expect(withVisibleColumns(doc, new Set())).toBe(doc);
  });

  it('không để bảng trống: bảng bị tắt hết cột thì giữ nguyên bảng đó', () => {
    const shown = withVisibleColumns(doc, new Set(['code', 'note']));
    const second = shown.blocks[2];
    expect(second?.type === 'table' && second.columns.map((column) => column.key)).toEqual(['code', 'note']);
  });

  it('nhớ lựa chọn riêng từng báo cáo; dữ liệu hỏng hay trống thì hiện hết', () => {
    writeHiddenColumns('a', new Set(['value']));
    expect([...readHiddenColumns('a')]).toEqual(['value']);
    expect(readHiddenColumns('b').size).toBe(0);
    window.localStorage.setItem('ep.workspace.customReport.hiddenColumns.c', '{hỏng');
    expect(readHiddenColumns('c').size).toBe(0);
    window.localStorage.setItem('ep.workspace.customReport.hiddenColumns.d', JSON.stringify(['x', 5, null]));
    expect([...readHiddenColumns('d')]).toEqual(['x']);
    // Hiện lại hết thì xoá khoá lưu.
    writeHiddenColumns('a', new Set());
    expect(window.localStorage.getItem('ep.workspace.customReport.hiddenColumns.a')).toBeNull();
  });
});
