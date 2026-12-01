/** @jest-environment jsdom */
import { authFetch } from '@enterprise-platform/shared-ui';
import { calendarApi, CalendarApiError, isRoomConflict, parseError } from './calendar-api';

jest.mock('@enterprise-platform/shared-ui', () => ({ authFetch: jest.fn() }));
const mockFetch = authFetch as jest.MockedFunction<typeof authFetch>;

function reply(status: number, body?: unknown): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body, text: async () => (body === undefined ? '' : JSON.stringify(body)) } as Response;
}

describe('calendar-api', () => {
  beforeEach(() => mockFetch.mockReset());

  it('items: gắn from/to/userIds/sources/typeIds vào query', async () => {
    mockFetch.mockResolvedValue(reply(200, { items: [] }));
    await calendarApi.items({ from: '2026-12-01T00:00:00.000Z', to: '2026-12-08T00:00:00.000Z', userIds: ['a', 'b'], sources: ['EVENT', 'LEAVE'], typeIds: ['t1'] });
    const url = mockFetch.mock.calls[0][0] as string;
    expect(url).toContain('/api/platform/v1/calendar/items?');
    const params = new URLSearchParams(url.split('?')[1]);
    expect(params.get('userIds')).toBe('a,b');
    expect(params.get('sources')).toBe('EVENT,LEAVE');
    expect(params.get('typeIds')).toBe('t1');
  });

  it('ghi dùng JSON, xoá một lần lặp gắn occurrenceStart', async () => {
    mockFetch.mockResolvedValue(reply(204));
    await calendarApi.deleteEvent('e 1', '2026-12-08T02:00:00.000Z');
    expect(mockFetch.mock.calls[0][0]).toBe('/api/platform/v1/calendar/events/e%201?occurrenceStart=2026-12-08T02%3A00%3A00.000Z');
    expect(mockFetch.mock.calls[0][1]).toMatchObject({ method: 'DELETE' });
    mockFetch.mockResolvedValue(reply(200, { id: 'e1' }));
    await calendarApi.updateEvent('e1', { title: 'A', startAt: 'x', endAt: 'y' });
    expect(mockFetch.mock.calls[1][1]).toMatchObject({ method: 'PUT', headers: { 'content-type': 'application/json' } });
  });

  it('cấu hình: tạo mới dùng POST, sửa dùng PUT theo id', async () => {
    mockFetch.mockResolvedValue(reply(200, {}));
    await calendarApi.saveRoom({ name: 'A' });
    await calendarApi.saveRoom({ id: 'r1', name: 'A' });
    expect([mockFetch.mock.calls[0][0], (mockFetch.mock.calls[0][1] as RequestInit).method]).toEqual(['/api/platform/v1/calendar/settings/rooms', 'POST']);
    expect([mockFetch.mock.calls[1][0], (mockFetch.mock.calls[1][1] as RequestInit).method]).toEqual(['/api/platform/v1/calendar/settings/rooms/r1', 'PUT']);
  });

  it('danh sách nhóm chấp nhận mảng trần hoặc bọc trong { groups }', async () => {
    mockFetch.mockResolvedValueOnce(reply(200, [{ id: 'g', name: 'N', userIds: [] }]));
    expect(await calendarApi.attendeeGroups()).toHaveLength(1);
    mockFetch.mockResolvedValueOnce(reply(200, { groups: [{ id: 'g', name: 'N', userIds: [] }] }));
    expect(await calendarApi.attendeeGroups()).toHaveLength(1);
  });

  it('lỗi 409 ROOM_CONFLICT mang mã và danh sách lịch trùng', async () => {
    const conflicts = [{ eventId: 'e2', title: 'Giao ban', startAt: 'a', endAt: 'b' }];
    mockFetch.mockResolvedValue(reply(409, { statusCode: 409, message: 'Phòng đã có người đặt.', code: 'ROOM_CONFLICT', conflicts }));
    const error = await calendarApi.createEvent({ title: 'x', startAt: 'a', endAt: 'b' }).catch((cause) => cause);
    expect(isRoomConflict(error)).toBe(true);
    expect(error).toMatchObject({ status: 409, message: 'Phòng đã có người đặt.', conflicts });
  });

  it('parseError đọc code/conflicts lồng trong message, và thông báo tiếng Việt cho 401/403', () => {
    const nested = parseError(409, { message: { message: 'Trùng', code: 'ROOM_CONFLICT', conflicts: [] } });
    expect(nested.code).toBe('ROOM_CONFLICT');
    expect(parseError(401, {}).message).toMatch(/đăng nhập/);
    expect(parseError(403, {}).message).toMatch(/quyền/);
    expect(parseError(500, {}).message).toMatch(/HTTP 500/);
    expect(parseError(400, { message: ['Sai dữ liệu', 'khác'] }).message).toBe('Sai dữ liệu');
    expect(parseError(400, {})).toBeInstanceOf(CalendarApiError);
  });
});
