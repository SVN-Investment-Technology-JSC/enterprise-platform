import { calendarEventLink, fleetDispatchLink, fleetRequestLink } from './contracts-calendar.js';

describe('liên kết thông báo của Lịch biểu', () => {
  it('lịch điều xe: id và giờ bắt đầu để trang tìm đúng khoảng ngày', () => {
    expect(fleetDispatchLink('d1', '2026-12-01T02:30:00.000Z')).toBe('/calendar?dispatch=d1&at=2026-12-01T02%3A30%3A00.000Z');
    expect(fleetDispatchLink('a b', '2026-12-01T02:30:00.000Z')).toMatch(/^\/calendar\?dispatch=a%20b&at=/);
  });

  it('đăng ký xe: chỉ mang mã đăng ký', () => {
    expect(fleetRequestLink('r1')).toBe('/calendar?fleetRequest=r1');
    expect(fleetRequestLink('a b')).toBe('/calendar?fleetRequest=a%20b');
  });

  it('lịch thường: id, kèm lần lặp nếu có', () => {
    expect(calendarEventLink('e1')).toBe('/calendar?event=e1');
    expect(calendarEventLink('e1', '2026-12-01T02:30:00.000Z')).toBe('/calendar?event=e1&at=2026-12-01T02%3A30%3A00.000Z');
  });
});
