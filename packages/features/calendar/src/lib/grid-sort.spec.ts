import { compareValues, nextSort, sortRows } from './grid-sort';

describe('sắp xếp bảng cài đặt', () => {
  it('bấm tiêu đề: tăng, giảm, bỏ', () => {
    const first = nextSort(null, 'name');
    expect(first).toEqual({ key: 'name', direction: 'asc' });
    const second = nextSort(first, 'name');
    expect(second).toEqual({ key: 'name', direction: 'desc' });
    expect(nextSort(second, 'name')).toBeNull();
    expect(nextSort(second, 'other')).toEqual({ key: 'other', direction: 'asc' });
  });

  it('so sánh tiếng Việt, số theo giá trị, ô trống xuống cuối', () => {
    expect(compareValues('Ăn', 'Bàn')).toBeLessThan(0);
    expect(compareValues('Phòng 2', 'Phòng 10')).toBeLessThan(0);
    expect(compareValues(2, 10)).toBeLessThan(0);
    expect(compareValues(null, 5)).toBeGreaterThan(0);
    expect(compareValues(false, true)).toBeLessThan(0);
  });

  it('sortRows ổn định, không đổi mảng gốc', () => {
    const rows = [{ n: 'b', v: 1 }, { n: 'a', v: 1 }, { n: 'c', v: 0 }];
    const sorted = sortRows(rows, { key: 'v', direction: 'asc' }, (row, key) => row[key as 'v']);
    expect(sorted.map((row) => row.n)).toEqual(['c', 'b', 'a']);
    expect(sortRows(rows, { key: 'n', direction: 'desc' }, (row) => row.n).map((row) => row.n)).toEqual(['c', 'b', 'a']);
    expect(rows.map((row) => row.n)).toEqual(['b', 'a', 'c']);
    expect(sortRows(rows, null, () => 0)).toEqual(rows);
  });
});
