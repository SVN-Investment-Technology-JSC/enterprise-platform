import type { DataColumn } from '../../../packages/features/inventory/src/lib/ui/data-table';
import { visibleReportColumns } from '../../../packages/features/inventory/src/lib/components/inventory-reports';

describe('cột giá vốn trong báo cáo kho', () => {
  const columns = ['materialCode', 'onHand', 'avgCost', 'stockValue', 'unitCost', 'value', 'valueIn', 'valueOut'].map(
    (key) => ({ key, header: key, render: () => null }) as unknown as DataColumn<Record<string, unknown>>,
  );

  it('người có quyền xem giá vốn thấy đủ cột', () => {
    expect(visibleReportColumns(columns, true).map((c) => c.key)).toEqual(columns.map((c) => c.key));
  });

  it('người không có quyền: bỏ cột giá bình quân, giá trị tồn, đơn giá, giá trị nhập/xuất; giữ cột số lượng', () => {
    expect(visibleReportColumns(columns, false).map((c) => c.key)).toEqual(['materialCode', 'onHand']);
  });
});
