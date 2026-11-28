import type { DataColumn } from '../ui/data-table';
import { columnSortKey, pageRows, sortReportRows } from './report-table';

interface Row {
  readonly id: string;
  readonly name: string;
  readonly amount: number | null;
  readonly owner: string;
}

const rows: Row[] = [
  { id: 'a', name: 'Bình', amount: 300, owner: 'u2' },
  { id: 'b', name: 'An', amount: null, owner: 'u1' },
  { id: 'c', name: 'Đông', amount: 100, owner: 'u3' },
];
const names: Record<string, string> = { u1: 'Trần', u2: 'Lê', u3: 'Nguyễn' };

const columns: DataColumn<Row>[] = [
  { title: 'Tên', dataIndex: 'name' },
  { title: 'Tiền', dataIndex: 'amount' },
  { title: 'Người', key: 'owner', sortValue: (row) => names[row.owner] },
  { title: '', key: '__actions', sortKey: false },
];

describe('report-table', () => {
  it('khoá sắp xếp theo cùng quy tắc với DataTable', () => {
    expect(columns.map(columnSortKey)).toEqual(['name', 'amount', 'owner', undefined]);
  });

  it('sắp xếp toàn bộ dòng; trống luôn ở cuối; cột tính toán theo sortValue', () => {
    expect(sortReportRows(rows, { key: 'name', direction: 'asc' }, columns).map((row) => row.id)).toEqual(['b', 'a', 'c']);
    expect(sortReportRows(rows, { key: 'amount', direction: 'desc' }, columns).map((row) => row.id)).toEqual(['a', 'c', 'b']);
    expect(sortReportRows(rows, { key: 'amount', direction: 'asc' }, columns).map((row) => row.id)).toEqual(['c', 'a', 'b']);
    expect(sortReportRows(rows, { key: 'owner', direction: 'asc' }, columns).map((row) => row.id)).toEqual(['a', 'c', 'b']);
    expect(sortReportRows(rows, undefined, columns).map((row) => row.id)).toEqual(['a', 'b', 'c']);
  });

  it('chia trang sau khi sắp xếp; trang vượt quá về trang cuối', () => {
    const list = Array.from({ length: 7 }, (_, index) => index + 1);
    expect(pageRows(list, 2, 3)).toEqual({ page: 2, rows: [4, 5, 6] });
    expect(pageRows(list, 9, 3)).toEqual({ page: 3, rows: [7] });
    expect(pageRows([], 1, 3)).toEqual({ page: 1, rows: [] });
  });
});
