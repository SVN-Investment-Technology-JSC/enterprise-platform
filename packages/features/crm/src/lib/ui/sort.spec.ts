import { antdSortOrder, compareValues, nextSort, parseSortParam, sortRows, toSortParam } from './sort';

describe('sort', () => {
  it('đổi qua lại giữa trạng thái và tham số sort', () => {
    expect(toSortParam({ key: 'name', direction: 'asc' })).toBe('name');
    expect(toSortParam({ key: 'name', direction: 'desc' })).toBe('-name');
    expect(toSortParam(undefined)).toBeUndefined();
    expect(parseSortParam('-updatedAt')).toEqual({ key: 'updatedAt', direction: 'desc' });
    expect(parseSortParam('code')).toEqual({ key: 'code', direction: 'asc' });
    expect(parseSortParam('')).toBeUndefined();
    expect(parseSortParam('name;drop')).toBeUndefined();
  });

  it('bấm tiêu đề: tăng → giảm → bỏ; bấm cột khác thì tăng dần cột đó', () => {
    const asc = nextSort(undefined, 'name');
    expect(asc).toEqual({ key: 'name', direction: 'asc' });
    const desc = nextSort(asc, 'name');
    expect(desc).toEqual({ key: 'name', direction: 'desc' });
    expect(nextSort(desc, 'name')).toBeUndefined();
    expect(nextSort(desc, 'code')).toEqual({ key: 'code', direction: 'asc' });
    expect(antdSortOrder(desc, 'name')).toBe('descend');
    expect(antdSortOrder(desc, 'code')).toBeNull();
  });

  it('so sánh tiếng Việt, số, để giá trị trống ở cuối dù giảm dần', () => {
    expect(compareValues('Đà Nẵng', 'Hà Nội')).toBeLessThan(0);
    expect(compareValues(10, 9)).toBeGreaterThan(0);
    expect(compareValues('KH-2', 'KH-10')).toBeLessThan(0);
    expect(compareValues(null, 'a')).toBe(1);
    expect(compareValues(null, 'a', 'desc')).toBe(1);
  });

  it('sortRows giữ thứ tự gốc khi bằng nhau và đọc được trường lồng', () => {
    const rows = [
      { id: 1, total: 5, owner: { name: 'Bình' } },
      { id: 2, total: null, owner: { name: 'An' } },
      { id: 3, total: 5, owner: { name: 'Chi' } },
    ];
    expect(sortRows(rows, { key: 'total', direction: 'desc' }).map((row) => row.id)).toEqual([1, 3, 2]);
    expect(sortRows(rows, { key: 'owner.name', direction: 'asc' }).map((row) => row.id)).toEqual([2, 1, 3]);
    expect(sortRows(rows, undefined).map((row) => row.id)).toEqual([1, 2, 3]);
  });
});
