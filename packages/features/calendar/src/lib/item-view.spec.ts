import { at, makeItem } from '../test-support/fixtures';
import { mergeItems } from './calendar-layout';
import { BUSY_LABEL, dayRowLines, itemStartLabel, itemTarget, itemTimeLabel, itemTitle, readableTextColor, safeColor, safeHttpUrl, splitRangeLabel, subjectLabel } from './item-view';

const one = (overrides: Parameters<typeof makeItem>[0]) => mergeItems([makeItem(overrides)])[0];

describe('hiển thị mục', () => {
  it('mục bị che chỉ hiện "Bận" và không mở được', () => {
    const masked = one({ key: 'm', title: 'Bí mật', masked: true });
    expect(itemTitle(masked)).toBe(BUSY_LABEL);
    expect(itemTarget(masked)).toBeNull();
  });

  it('EVENT mở ngăn chi tiết, LEAVE/TRIP mở link, mục không có link thì không mở', () => {
    expect(itemTarget(one({ key: 'e', refId: 'e-9' }))).toEqual({ kind: 'event', eventId: 'e-9' });
    expect(itemTarget(one({ key: 'l', source: 'LEAVE', link: '/modules/hrm?x=1' }))).toEqual({ kind: 'link', href: '/modules/hrm?x=1' });
    expect(itemTarget(one({ key: 'b', source: 'BIRTHDAY', link: null }))).toBeNull();
  });

  it('nhãn giờ', () => {
    expect(itemTimeLabel(one({ key: 'a', allDay: true }))).toBe('Cả ngày');
    expect(itemTimeLabel(one({ key: 'b' }))).toBe('09:00 - 10:00');
    expect(itemTimeLabel(one({ key: 'c', startAt: at(2026, 12, 1, 22), endAt: at(2026, 12, 2, 6) }))).toBe('22:00 01/12/2026 - 06:00 02/12/2026');
    expect(itemStartLabel(one({ key: 'd' }))).toBe('09:00');
    expect(itemStartLabel(one({ key: 'e', allDay: true }))).toBe('');
  });

  it('tên người cạnh tiêu đề khi xem nhiều người', () => {
    const merged = mergeItems([makeItem({ key: 'a', refId: 'e1', subjectName: 'An' }), makeItem({ key: 'b', refId: 'e1', subjectName: 'Bình' }), makeItem({ key: 'c', refId: 'e1', subjectName: 'Cường' })])[0];
    expect(subjectLabel(merged)).toBe('An +2');
    expect(subjectLabel({ subjects: [] })).toBe('');
  });

  it('màu: chữ đọc rõ trên nền sáng/tối, màu sai bị thay bằng màu trung tính', () => {
    expect(readableTextColor('#ffff00')).toBe('#18181b');
    expect(readableTextColor('#1e3a8a')).toBe('#ffffff');
    expect(safeColor('red; background:url(x)')).toBe('#64748b');
    expect(safeColor('#AABBCC')).toBe('#AABBCC');
  });

  it('chỉ mở đường dẫn họp http(s)', () => {
    expect(safeHttpUrl('https://meet.example.com/x')).toBe('https://meet.example.com/x');
    expect(safeHttpUrl(`${'java'}script:alert(1)`)).toBeNull();
    expect(safeHttpUrl('  ')).toBeNull();
    expect(safeHttpUrl('không phải url')).toBeNull();
  });
});

describe('dòng chữ trong hộp ngày', () => {
  it('nghỉ phép và công tác: tên người là dòng chính, loại và nơi đến xuống dòng phụ', () => {
    const trip = one({ key: 't', source: 'TRIP', title: 'Công tác: Bình Phước', subjectName: 'Bùi Công Quyền' });
    expect(dayRowLines(trip, false)).toEqual({ primary: 'Bùi Công Quyền', secondary: 'Công tác · Bình Phước' });
    const leave = one({ key: 'l', source: 'LEAVE', title: 'Nghỉ bù (nửa ngày)', subjectName: 'Nguyễn Văn An' });
    expect(dayRowLines(leave, false)).toEqual({ primary: 'Nguyễn Văn An', secondary: 'Nghỉ bù (nửa ngày)' });
  });

  it('mục khác giữ tiêu đề làm dòng chính; mục bị che là "Bận"', () => {
    const meeting = one({ key: 'e', title: 'Họp giao ban', roomName: 'Phòng A' });
    expect(dayRowLines(meeting, true)).toEqual({ primary: 'Họp giao ban', secondary: 'Lịch - Phòng A - Tôi' });
    expect(dayRowLines(one({ key: 'm', source: 'TRIP', title: 'Công tác', masked: true }), false).primary).toBe(BUSY_LABEL);
  });

  it('tách khoảng ngày thành hai dòng', () => {
    expect(splitRangeLabel('01/12 - 11/12 (11 ngày)')).toEqual(['01/12 - 11/12', '(11 ngày)']);
    expect(splitRangeLabel('Nửa ngày')).toEqual(['Nửa ngày', '']);
  });
});
