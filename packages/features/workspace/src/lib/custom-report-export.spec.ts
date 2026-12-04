import type { CustomReportDocument } from '@enterprise-platform/contracts-workspace';
import { customReportFileName, customReportSheets, formatCustomCell } from './custom-report-export';

const doc: CustomReportDocument = {
  key: 'savina-du-an',
  title: 'Báo cáo Savina',
  subtitle: 'Tính đến 2026-12-04',
  generatedAt: '2026-12-04T00:00:00Z',
  blocks: [
    { type: 'kpis', items: [{ label: 'Dự án', value: '3', hint: 'trong phạm vi' }] },
    {
      type: 'table',
      title: 'Danh sách dự án',
      columns: [
        { key: 'code', label: 'Mã' },
        { key: 'progress', label: 'Tiến độ', format: 'percent' },
        { key: 'value', label: 'Giá trị', format: 'money' },
        { key: 'end', label: 'Hạn', format: 'date' },
      ],
      rows: [{ code: 'DA-1', progress: 40.4, value: 1234567, end: '2026-12-31' }, { code: '=BAD', progress: null, value: null, end: null }],
    },
    { type: 'bars', title: 'Theo tháng', labels: ['T11', 'T12'], series: [{ name: 'Mới', values: [3, 5] }, { name: 'Xong', values: [1] }] },
    { type: 'text', title: 'Lưu ý', text: 'Số liệu tạm tính' },
  ],
};

describe('xuất Excel báo cáo riêng', () => {
  it('định dạng ô: phần trăm, tiền, ngày; ô trống giữ trống', () => {
    expect(formatCustomCell(40.4, 'percent')).toBe('40%');
    expect(formatCustomCell(1234567, 'money')).toBe(new Intl.NumberFormat('vi-VN').format(1234567));
    expect(formatCustomCell('2026-12-31', 'date')).toBe('31/12/2026');
    expect(formatCustomCell(null, 'number')).toBe('');
    expect(formatCustomCell('chữ')).toBe('chữ');
  });

  it('một trang tính: giới thiệu có tiêu đề, phụ đề, ghi chú; mỗi khối số liệu/bảng/biểu đồ thành một bảng', () => {
    const [sheet] = customReportSheets(doc);
    expect(sheet.name).toBe('Báo cáo Savina');
    expect(sheet.intro).toEqual(['Báo cáo Savina', 'Tính đến 2026-12-04', 'Lưu ý: Số liệu tạm tính']);
    expect(sheet.tables.map((table) => table.title)).toEqual(['Số liệu chính', 'Danh sách dự án', 'Theo tháng']);
    expect(sheet.tables[0].rows).toEqual([['Dự án', '3', 'trong phạm vi']]);
    expect(sheet.tables[1].headers).toEqual(['Mã', 'Tiến độ', 'Giá trị', 'Hạn']);
    expect(sheet.tables[1].rows[0]).toEqual(['DA-1', '40%', new Intl.NumberFormat('vi-VN').format(1234567), '31/12/2026']);
    expect(sheet.tables[1].rows[1]).toEqual(['=BAD', '', '', '']);
    // Chuỗi nhiều cột hơn dữ liệu: thiếu thì ghi 0.
    expect(sheet.tables[2].rows).toEqual([['T11', 3, 1], ['T12', 5, 0]]);
  });

  it('tên tệp theo khoá báo cáo và ngày; tên trang tính ≤ 31 ký tự', () => {
    expect(customReportFileName(doc, new Date(2026, 11, 4))).toBe('bao-cao-savina-du-an-20261204.xlsx');
    expect(customReportSheets({ ...doc, title: 'x'.repeat(50) })[0].name).toHaveLength(31);
  });
});
