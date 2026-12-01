import { at, makeItem } from '../test-support/fixtures';
import {
  chunkWeeks,
  groupByDay,
  isBarItem,
  itemDays,
  layoutTimedColumns,
  layoutWeek,
  mergeItems,
  monthGrid,
  timedItemsOfDay,
  viewDays,
  viewRange,
  weekDays,
} from './calendar-layout';
import { toYmd } from './date-utils';

const display = (key: string, extra: Parameters<typeof makeItem>[0] extends infer P ? Partial<P> : never = {}) => mergeItems([makeItem({ key, ...extra })])[0];

describe('lưới tháng và dải ngày', () => {
  it('tháng 12/2026 (mùng 1 là thứ Ba) có 5 tuần, bắt đầu từ thứ Hai 30/11', () => {
    const grid = monthGrid(new Date(2026, 11, 15));
    expect(grid).toHaveLength(35);
    expect(toYmd(grid[0])).toBe('2026-11-30');
    expect(toYmd(grid[34])).toBe('2027-01-03');
    expect(chunkWeeks(grid)).toHaveLength(5);
  });

  it('tháng cần 6 tuần khi mùng 1 rơi vào cuối tuần (08/2026)', () => {
    expect(monthGrid(new Date(2026, 7, 10))).toHaveLength(42);
  });

  it('viewDays/viewRange cho từng kiểu xem', () => {
    expect(viewDays('week', new Date(2026, 11, 3))).toHaveLength(7);
    expect(viewDays('day', new Date(2026, 11, 3))).toHaveLength(1);
    expect(viewDays('agenda', new Date(2026, 11, 3))).toHaveLength(31);
    expect(toYmd(weekDays(new Date(2026, 11, 6))[0])).toBe('2026-11-30');
    const range = viewRange('day', new Date(2026, 11, 3));
    expect(new Date(range.to).getTime() - new Date(range.from).getTime()).toBe(24 * 3600_000);
  });
});

describe('khoảng ngày của mục', () => {
  it('kết thúc đúng 0 giờ là mốc loại trừ, 23:59 thì tính ngày đó', () => {
    const exclusive = itemDays({ startAt: at(2026, 12, 1), endAt: at(2026, 12, 3) });
    expect(toYmd(exclusive.last)).toBe('2026-12-02');
    const inclusive = itemDays({ startAt: at(2026, 12, 1), endAt: at(2026, 12, 3, 23, 59) });
    expect(toYmd(inclusive.last)).toBe('2026-12-03');
    const sameDay = itemDays({ startAt: at(2026, 12, 1, 9), endAt: at(2026, 12, 1, 10) });
    expect(toYmd(sameDay.first)).toBe(toYmd(sameDay.last));
  });

  it('thanh ngang: cả ngày hoặc trải nhiều ngày', () => {
    expect(isBarItem(makeItem({ key: 'a', allDay: true }))).toBe(true);
    expect(isBarItem(makeItem({ key: 'b', startAt: at(2026, 12, 1, 22), endAt: at(2026, 12, 2, 6) }))).toBe(true);
    expect(isBarItem(makeItem({ key: 'c' }))).toBe(false);
  });
});

describe('gộp mục khi xem nhiều người', () => {
  it('cùng một lịch họp của nhiều người gộp thành một mục kèm tên', () => {
    const merged = mergeItems([
      makeItem({ key: 'EVENT:e1:u-me', refId: 'e1', subjectUserId: 'u-me', subjectName: 'Thọ' }),
      makeItem({ key: 'EVENT:e1:u-an', refId: 'e1', subjectUserId: 'u-an', subjectName: 'An' }),
      makeItem({ key: 'EVENT:e2:u-an', refId: 'e2', title: 'Khác', subjectUserId: 'u-an', subjectName: 'An' }),
    ]);
    expect(merged).toHaveLength(2);
    expect(merged.find((item) => item.refId === 'e1')?.subjects).toEqual(['Thọ', 'An']);
  });

  it('ngày lễ không có refId trả lặp theo từng người thì chỉ còn một mục', () => {
    const holiday = { source: 'HOLIDAY' as const, refId: null, title: 'Quốc khánh', allDay: true, subjectUserId: null, subjectName: null, startAt: at(2026, 9, 2), endAt: at(2026, 9, 3) };
    expect(mergeItems([makeItem({ key: 'h1', ...holiday }), makeItem({ key: 'h2', ...holiday })])).toHaveLength(1);
  });

  it('sinh nhật của hai người khác nhau vẫn là hai mục', () => {
    const base = { source: 'BIRTHDAY' as const, refId: null, title: 'Sinh nhật', allDay: true, startAt: at(2026, 12, 5), endAt: at(2026, 12, 6) };
    expect(mergeItems([makeItem({ key: 'b1', ...base, subjectUserId: 'u-an', subjectName: 'An' }), makeItem({ key: 'b2', ...base, subjectUserId: 'u-binh', subjectName: 'Bình' })])).toHaveLength(2);
  });
});

describe('xếp thanh theo làn trong tuần (tuần 30/11 - 06/12/2026)', () => {
  const weekStart = new Date(2026, 10, 30);

  it('mục không chồng nhau dùng chung một làn, mục chồng xuống làn dưới', () => {
    const items = mergeItems([
      makeItem({ key: 'long', title: 'Công tác', allDay: true, startAt: at(2026, 12, 1), endAt: at(2026, 12, 3) }),
      makeItem({ key: 'short', title: 'Nghỉ', allDay: true, startAt: at(2026, 12, 3), endAt: at(2026, 12, 4) }),
      makeItem({ key: 'later', title: 'Sau', allDay: true, startAt: at(2026, 12, 4), endAt: at(2026, 12, 5) }),
    ]);
    const layout = layoutWeek(items, weekStart);
    const lane = (key: string) => layout.segments.find((segment) => segment.item.key === key);
    expect(lane('long')).toMatchObject({ startCol: 1, endCol: 2, lane: 0 });
    expect(lane('short')).toMatchObject({ startCol: 3, endCol: 3, lane: 0 });
    // 'later' bắt đầu ngày 04/12 (cột 4), không chồng với 'long' (cột 1-2) nên cùng làn 0.
    expect(lane('later')).toMatchObject({ startCol: 4, lane: 0 });
    expect(layout.laneCount).toBe(1);
  });

  it('cắt thanh ở đầu và cuối tuần', () => {
    const [item] = mergeItems([makeItem({ key: 'x', allDay: true, startAt: at(2026, 11, 25), endAt: at(2026, 12, 10) })]);
    const [segment] = layoutWeek([item], weekStart).segments;
    expect(segment).toMatchObject({ startCol: 0, endCol: 6, clippedStart: true, clippedEnd: true });
  });

  it('quá số làn thì ẩn và đếm "+ N" theo từng ngày', () => {
    const items = mergeItems(
      Array.from({ length: 5 }, (_, index) => makeItem({ key: `m${index}`, title: `Mục ${index}`, startAt: at(2026, 12, 2, 8 + index), endAt: at(2026, 12, 2, 9 + index) })),
    );
    const layout = layoutWeek(items, weekStart, 3);
    expect(layout.segments).toHaveLength(3);
    expect(layout.hidden[2]).toBe(2);
    expect(layout.totals[2]).toBe(5);
    expect(layout.hidden[1]).toBe(0);
  });

  it('thanh nhiều ngày được xếp trước mục có giờ cùng ngày bắt đầu', () => {
    const items = mergeItems([
      makeItem({ key: 'timed', startAt: at(2026, 12, 1, 8), endAt: at(2026, 12, 1, 9) }),
      makeItem({ key: 'bar', allDay: true, startAt: at(2026, 12, 1), endAt: at(2026, 12, 3) }),
    ]);
    const layout = layoutWeek(items, weekStart);
    expect(layout.segments.find((s) => s.item.key === 'bar')?.lane).toBe(0);
    expect(layout.segments.find((s) => s.item.key === 'timed')?.lane).toBe(1);
  });

  it('bỏ mục ngoài tuần', () => {
    const items = mergeItems([makeItem({ key: 'out', startAt: at(2026, 12, 20, 9), endAt: at(2026, 12, 20, 10) })]);
    expect(layoutWeek(items, weekStart).segments).toHaveLength(0);
  });
});

describe('nhóm theo ngày', () => {
  it('mục nhiều ngày có mặt ở mọi ngày nó trải qua', () => {
    const items = mergeItems([makeItem({ key: 'trip', allDay: true, startAt: at(2026, 12, 1), endAt: at(2026, 12, 4) })]);
    const grouped = groupByDay(items, weekDays(new Date(2026, 11, 2)));
    expect(grouped.get('2026-12-01')).toHaveLength(1);
    expect(grouped.get('2026-12-03')).toHaveLength(1);
    expect(grouped.get('2026-12-04')).toHaveLength(0);
  });
});

describe('cột giờ của lưới tuần/ngày', () => {
  const rangeStart = 8 * 60;
  const rangeEnd = 18 * 60;
  const timed = (key: string, from: [number, number], to: [number, number]) =>
    display(key, { startAt: at(2026, 12, 1, ...from), endAt: at(2026, 12, 1, ...to) });

  it('mục chồng giờ đứng cạnh nhau, mục tách rời chiếm cả bề ngang', () => {
    const boxes = layoutTimedColumns([timed('a', [9, 0], [10, 0]), timed('b', [9, 30], [10, 30]), timed('c', [13, 0], [14, 0])], rangeStart, rangeEnd);
    const by = (key: string) => boxes.find((box) => box.item.key === key);
    expect(by('a')).toMatchObject({ col: 0, cols: 2 });
    expect(by('b')).toMatchObject({ col: 1, cols: 2 });
    expect(by('c')).toMatchObject({ col: 0, cols: 1 });
  });

  it('mục kết thúc đúng lúc mục khác bắt đầu không bị coi là chồng', () => {
    const boxes = layoutTimedColumns([timed('a', [9, 0], [10, 0]), timed('b', [10, 0], [11, 0])], rangeStart, rangeEnd);
    expect(boxes.every((box) => box.cols === 1)).toBe(true);
  });

  it('kẹp mục ngoài khung giờ vào mép và đảm bảo cao tối thiểu 30 phút', () => {
    const [early] = layoutTimedColumns([timed('e', [6, 0], [7, 0])], rangeStart, rangeEnd);
    expect(early.startMin).toBe(rangeStart);
    expect(early.endMin - early.startMin).toBeGreaterThanOrEqual(30);
    const [short] = layoutTimedColumns([timed('s', [9, 0], [9, 5])], rangeStart, rangeEnd);
    expect(short.endMin - short.startMin).toBe(30);
  });

  it('timedItemsOfDay chỉ lấy mục có giờ bắt đầu trong ngày, bỏ thanh nhiều ngày', () => {
    const items = mergeItems([
      makeItem({ key: 'a' }),
      makeItem({ key: 'bar', allDay: true, startAt: at(2026, 12, 1), endAt: at(2026, 12, 2) }),
      makeItem({ key: 'other', startAt: at(2026, 12, 2, 9), endAt: at(2026, 12, 2, 10) }),
    ]);
    expect(timedItemsOfDay(items, new Date(2026, 11, 1)).map((item) => item.key)).toEqual(['a']);
  });
});
