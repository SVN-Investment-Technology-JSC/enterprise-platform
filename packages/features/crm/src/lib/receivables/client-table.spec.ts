import type { DataColumn } from '../ui';
import { pageSlice, sortByColumns } from './client-table';

interface Row {
  readonly id: string;
  readonly name: string;
  readonly buckets: { readonly D90_PLUS: number };
  readonly limit: number | null;
}

const rows: Row[] = [
  { id: 'a', name: 'Công ty Bình', buckets: { D90_PLUS: 5 }, limit: null },
  { id: 'b', name: 'Công ty An', buckets: { D90_PLUS: 0 }, limit: 100 },
  { id: 'c', name: 'Công ty Cường', buckets: { D90_PLUS: 20 }, limit: 50 },
];
const columns: DataColumn<Row>[] = [
  { key: 'customer', title: 'Khách', sortValue: (row) => row.name },
  { title: 'Trên 90', dataIndex: ['buckets', 'D90_PLUS'] },
  { title: 'Hạn mức', dataIndex: 'limit' },
];

describe('bảng sắp xếp, phân trang tại chỗ', () => {
  it('sắp theo cột tính toán (sortValue), theo đường dẫn lồng, giá trị trống cuối', () => {
    expect(sortByColumns(rows, { key: 'customer', direction: 'asc' }, columns).map((row) => row.id)).toEqual(['b', 'a', 'c']);
    expect(sortByColumns(rows, { key: 'buckets.D90_PLUS', direction: 'desc' }, columns).map((row) => row.id)).toEqual(['c', 'a', 'b']);
    expect(sortByColumns(rows, { key: 'limit', direction: 'desc' }, columns).map((row) => row.id)).toEqual(['b', 'c', 'a']);
    expect(sortByColumns(rows, undefined, columns).map((row) => row.id)).toEqual(['a', 'b', 'c']);
  });

  it('cắt trang sau khi sắp', () => {
    expect(pageSlice([1, 2, 3, 4, 5], 2, 2)).toEqual([3, 4]);
    expect(pageSlice([1, 2, 3], 3, 2)).toEqual([]);
    expect(pageSlice([1, 2, 3], 0, 2)).toEqual([1, 2]);
  });
});
