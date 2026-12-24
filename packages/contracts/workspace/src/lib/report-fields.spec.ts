import type { ReportBlock } from './report-center.js';
import { parseHiddenFields, reportSections, visibleReportBlocks } from './report-fields.js';

const blocks: ReportBlock[] = [
  { type: 'kpis', title: 'Chỉ số chính', items: [{ label: 'Tiến độ tổng', value: 50 }, { label: 'Quá hạn', value: 2 }] },
  { type: 'chart', title: 'Tiến độ', kind: 'bar', labels: [], series: [] },
  {
    type: 'table',
    title: 'Việc sắp đến hạn (đến 12/12/2026)',
    columns: [{ key: 'name', label: 'Tên' }, { key: 'who', label: 'Người phụ trách' }, { key: 'open', label: 'Việc mở' }],
    rows: [{ name: 'A', who: 'B', open: 1 }],
    totals: { name: 'Tổng', who: '', open: 1 },
  },
  { type: 'text', text: 'x' },
];
const visible = (...hidden: string[]) => visibleReportBlocks(blocks, new Set(hidden));

describe('chọn nội dung báo cáo', () => {
  it('mã phần, trường không dấu, không đổi theo ngày trong tiêu đề, an toàn trong query', () => {
    const sections = reportSections(blocks);
    expect(sections.map((section) => section.id)).toEqual(['kpis-chi-so-chinh', 'chart-tien-do', 'table-viec-sap-den-han', 'text-ghi-chu']);
    expect(sections[0].fields).toEqual([
      { id: 'kpis-chi-so-chinh.tien-do-tong', label: 'Tiến độ tổng' },
      { id: 'kpis-chi-so-chinh.qua-han', label: 'Quá hạn' },
    ]);
    expect(sections[1].fields).toEqual([]);
  });

  it('phần, trường trùng tên vẫn có mã riêng', () => {
    const twice = reportSections([blocks[1], blocks[1]]);
    expect(new Set(twice.map((section) => section.id)).size).toBe(2);
    const facts = reportSections([{ type: 'facts', items: [{ label: 'Mã', value: '1' }, { label: 'Mã', value: '2' }] }]);
    expect(new Set(facts[0].fields.map((field) => field.id)).size).toBe(2);
  });

  it('bỏ phần, bỏ trường; giữ vị trí gốc; hết trường thì mất cả phần; mã lạ không ảnh hưởng', () => {
    expect(visible('chart-tien-do').map((entry) => entry.index)).toEqual([0, 2, 3]);
    expect(visible('kpis-chi-so-chinh.qua-han')[0].block).toMatchObject({ items: [{ label: 'Tiến độ tổng' }] });
    expect(visible('kpis-chi-so-chinh.qua-han', 'kpis-chi-so-chinh.tien-do-tong').map((entry) => entry.index)).toEqual([1, 2, 3]);
    expect(visible('khong-co').map((entry) => entry.block)).toEqual(blocks);
  });

  it('bỏ cột mang chữ "Tổng" thì chữ chuyển sang cột đầu còn lại; không đè lên số tổng', () => {
    expect(visible('table-viec-sap-den-han.name')[2].block).toMatchObject({ columns: [{ key: 'who' }, { key: 'open' }], totals: { who: 'Tổng', open: 1 } });
    expect(visible('table-viec-sap-den-han.name', 'table-viec-sap-den-han.who')[2].block).toMatchObject({ totals: { open: 1 } });
  });

  it('đọc tham số hide', () => {
    expect([...parseHiddenFields(' a, b.c ,,')]).toEqual(['a', 'b.c']);
    expect(parseHiddenFields(undefined).size).toBe(0);
  });
});
