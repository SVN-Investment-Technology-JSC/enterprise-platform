import { nextSort, sortRows } from './sort';

describe('sắp xếp bảng Bảo trì', () => {
  it('bấm cột: tăng dần, giảm dần, rồi bỏ sắp xếp; đổi cột thì bắt đầu lại từ tăng dần', () => {
    const asc = nextSort(null, 'due');
    expect(asc).toEqual({ key: 'due', direction: 'asc' });
    const desc = nextSort(asc, 'due');
    expect(desc).toEqual({ key: 'due', direction: 'desc' });
    expect(nextSort(desc, 'due')).toBeNull();
    expect(nextSort(desc, 'asset')).toEqual({ key: 'asset', direction: 'asc' });
  });

  it('chữ theo tiếng Việt, số trong chữ theo giá trị', () => {
    const rows = [{ n: 'BT-10' }, { n: 'BT-2' }, { n: 'Ăn' }, { n: 'An' }];
    expect(sortRows(rows, { key: 'n', direction: 'asc' }, (row) => row.n).map((row) => row.n)).toEqual(['An', 'Ăn', 'BT-2', 'BT-10']);
  });

  it('số và ngày so theo giá trị, không theo chữ', () => {
    const rows = [{ v: 10 }, { v: 9 }, { v: 100 }];
    expect(sortRows(rows, { key: 'v', direction: 'desc' }, (row) => row.v).map((row) => row.v)).toEqual([100, 10, 9]);
    const dates = [{ d: '2026-11-20' }, { d: '2026-01-05' }];
    expect(sortRows(dates, { key: 'd', direction: 'asc' }, (row) => row.d).map((row) => row.d)).toEqual(['2026-01-05', '2026-11-20']);
  });

  it('ô trống luôn xếp cuối, tăng hay giảm; cùng giá trị giữ thứ tự cũ', () => {
    const rows = [{ id: 1, v: null }, { id: 2, v: 5 }, { id: 3, v: 5 }, { id: 4, v: 1 }];
    expect(sortRows(rows, { key: 'v', direction: 'asc' }, (row) => row.v).map((row) => row.id)).toEqual([4, 2, 3, 1]);
    expect(sortRows(rows, { key: 'v', direction: 'desc' }, (row) => row.v).map((row) => row.id)).toEqual([2, 3, 4, 1]);
  });

  it('không có sắp xếp thì giữ nguyên thứ tự và không đổi mảng gốc', () => {
    const rows = [{ v: 2 }, { v: 1 }];
    const out = sortRows(rows, null, (row) => row.v);
    expect(out).toEqual(rows);
    expect(out).not.toBe(rows);
  });
});
