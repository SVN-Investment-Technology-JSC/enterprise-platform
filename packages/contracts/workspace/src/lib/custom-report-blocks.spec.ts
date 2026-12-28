import { customReportBlocks, visibleCustomReport } from './custom-report-blocks.js';
import type { CustomReportDocument } from './custom-reports.js';
import { reportSections } from './report-fields.js';

const doc: CustomReportDocument = {
  key: 'x',
  title: 'Báo cáo',
  generatedAt: 'now',
  blocks: [
    { type: 'kpis', screenOnly: true, items: [{ label: 'Số dự án', value: '2' }, { label: 'Số tin', value: '5' }] },
    { type: 'table', title: 'Dự án', columns: [{ key: 'name', label: 'Tên', width: 46, wrap: true }, { key: 'value', label: 'Giá trị', format: 'money' }], rows: [{ name: 'A', value: 1 }] },
    { type: 'bars', title: 'Theo tháng', labels: ['T12'], series: [{ name: 'Mới', values: [3] }] },
    { type: 'text', text: 'Tạm tính' },
  ],
};

describe('nội dung của báo cáo riêng', () => {
  it('mỗi khối thành một phần, đúng thứ tự', () => {
    expect(reportSections(customReportBlocks(doc.blocks)).map((section) => [section.label, section.fields.map((field) => field.label)])).toEqual([
      ['Chỉ số chính', ['Số dự án', 'Số tin']],
      ['Dự án', ['Tên', 'Giá trị']],
      ['Theo tháng', []],
      ['Ghi chú', []],
    ]);
  });

  it('bỏ đúng phần, trường và giữ dạng gốc của khối; không bỏ gì thì trả nguyên tài liệu', () => {
    const [kpis, table, bars] = reportSections(customReportBlocks(doc.blocks));
    const shown = visibleCustomReport(doc, new Set([kpis?.fields[0]?.id ?? '', table?.fields[1]?.id ?? '', bars?.id ?? '']));
    expect(shown.blocks).toEqual([
      { ...doc.blocks[0], items: [{ label: 'Số tin', value: '5' }] },
      { ...doc.blocks[1], columns: [{ key: 'name', label: 'Tên', width: 46, wrap: true }] },
      doc.blocks[3],
    ]);
    expect(visibleCustomReport(doc, new Set())).toBe(doc);
  });
});
