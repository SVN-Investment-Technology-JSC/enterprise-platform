import { asJoin, asMeeting, meetingApi, MeetingApiError } from './meeting-api';

const mockAuthFetch = jest.fn();
const mockRealtime = jest.fn();
jest.mock('@enterprise-platform/shared-ui', () => ({
  authFetch: (...args: unknown[]) => mockAuthFetch(...args),
  requestRealtime: (...args: unknown[]) => mockRealtime(...args),
}));

const response = (status: number, body?: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => body }) as Response;
const raw = { id: 'm1', code: 'k7m2x9qp4t', url: 'https://erp.svndts.com/meet/k7m2x9qp4t', title: 'Giao ban', createdBy: 'u1', scheduledAt: '2026-12-07T02:00:00.000Z' };
const call = { callId: 'c1', participants: [{ userId: 'u1', status: 'joined' }] };

beforeEach(() => {
  mockAuthFetch.mockReset();
  mockRealtime.mockReset();
});

describe('meetingApi', () => {
  it('tạo cuộc họp: POST {title, scheduledAt?, description?} và nhận lại cuộc họp có link', async () => {
    mockAuthFetch.mockResolvedValue(response(201, raw));
    const meeting = await meetingApi.create({ title: 'Giao ban', description: 'Tuần 49' });
    const [path, init] = mockAuthFetch.mock.calls[0] as [string, RequestInit];
    expect(path).toBe('/api/platform/v1/meetings');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({ title: 'Giao ban', description: 'Tuần 49' });
    expect(meeting).toMatchObject({ id: 'm1', code: 'k7m2x9qp4t', url: raw.url, title: 'Giao ban' });
  });

  it('tạo có người tham gia và giờ kết thúc: gửi đúng; đọc vai, giờ kết thúc, người tham gia (bỏ mục sai dạng)', async () => {
    mockAuthFetch.mockResolvedValue(
      response(201, {
        ...raw,
        endAt: '2026-12-07T03:00:00.000Z',
        isOwner: true,
        role: 'owner',
        createdByName: 'An',
        participants: [{ userId: 'u2', name: 'Bình', positionName: 'Trưởng phòng', unitName: 'Hành chính' }, { name: 'thiếu id' }, null],
      }),
    );
    const meeting = await meetingApi.create({ title: 'Giao ban', scheduledAt: raw.scheduledAt, endAt: '2026-12-07T03:00:00.000Z', participantUserIds: ['u2'] });
    expect(JSON.parse((mockAuthFetch.mock.calls[0] as [string, RequestInit])[1].body as string)).toEqual({
      title: 'Giao ban',
      scheduledAt: raw.scheduledAt,
      endAt: '2026-12-07T03:00:00.000Z',
      participantUserIds: ['u2'],
    });
    expect(meeting).toMatchObject({
      endAt: '2026-12-07T03:00:00.000Z',
      isOwner: true,
      role: 'owner',
      createdByName: 'An',
      participants: [{ userId: 'u2', name: 'Bình', positionName: 'Trưởng phòng', unitName: 'Hành chính' }],
    });
  });

  it('danh sách của tôi nhận cả mảng lẫn {items}, bỏ mục sai dạng', async () => {
    mockAuthFetch.mockResolvedValue(response(200, { items: [raw, { id: 'x' }, null] }));
    expect(await meetingApi.mine()).toHaveLength(1);
    mockAuthFetch.mockResolvedValue(response(200, [raw]));
    expect(await meetingApi.mine()).toHaveLength(1);
    expect(mockAuthFetch.mock.calls[0]![0]).toBe('/api/platform/v1/meetings/mine');
  });

  it('tra theo mã, thu hồi, vào họp đúng đường dẫn', async () => {
    mockAuthFetch.mockResolvedValue(response(200, raw));
    await meetingApi.byCode('k7m2x9qp4t');
    expect(mockAuthFetch.mock.calls[0]![0]).toBe('/api/platform/v1/meetings/by-code/k7m2x9qp4t');
    mockAuthFetch.mockResolvedValue(response(204));
    await meetingApi.remove('m1');
    expect(mockAuthFetch.mock.calls[1]).toEqual(['/api/platform/v1/meetings/m1', { cache: 'no-store', method: 'DELETE' }]);
  });

  it('vào họp: gửi sự kiện socket meeting.join {code} và nhận trạng thái cuộc gọi', async () => {
    mockRealtime.mockResolvedValue({ ok: true, call });
    const joined = await meetingApi.join('k7m2x9qp4t');
    expect(mockRealtime).toHaveBeenCalledWith('meeting.join', { code: 'k7m2x9qp4t' });
    expect(joined.call.callId).toBe('c1');
  });

  it('vào họp: socket chưa nối thì thử lại cho tới khi nối được', async () => {
    jest.useFakeTimers();
    mockRealtime.mockResolvedValueOnce({ ok: false, error: 'unavailable', message: 'x' }).mockResolvedValueOnce(undefined).mockResolvedValue({ ok: true, call });
    const pending = meetingApi.join('k7m2x9qp4t');
    await jest.advanceTimersByTimeAsync(1_000);
    await expect(pending).resolves.toMatchObject({ call: { callId: 'c1' } });
    expect(mockRealtime).toHaveBeenCalledTimes(3);
    jest.useRealTimers();
  });

  it('vào họp bị từ chối: mã lỗi đổi sang mã HTTP (không có 404, bị mời ra 403, đủ người 409, quá nhanh 429)', async () => {
    const cases: [string, number][] = [['not_found', 404], ['forbidden', 403], ['too_many', 409], ['busy', 409], ['rate_limited', 429]];
    for (const [error, status] of cases) {
      mockRealtime.mockResolvedValue({ ok: false, error, message: `lỗi ${error}` });
      await expect(meetingApi.join('k7m2x9qp4t')).rejects.toMatchObject({ status, message: `lỗi ${error}` });
    }
  });

  it('lỗi máy chủ mang mã HTTP và câu tiếng Việt; 401 luôn báo hết phiên; mất mạng là mã 0', async () => {
    mockAuthFetch.mockResolvedValue(response(404, { message: 'Không thấy' }));
    await expect(meetingApi.byCode('k7m2x9qp4t')).rejects.toMatchObject({ status: 404, message: 'Không thấy' });
    mockAuthFetch.mockResolvedValue(response(401, { message: 'x' }));
    await expect(meetingApi.mine()).rejects.toMatchObject({ status: 401, message: 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.' });
    mockAuthFetch.mockRejectedValue(new Error('mạng'));
    await expect(meetingApi.mine()).rejects.toBeInstanceOf(MeetingApiError);
    await expect(meetingApi.mine()).rejects.toMatchObject({ status: 0 });
  });

  it('dữ liệu sai dạng thì báo lỗi gọn thay vì làm hỏng giao diện', async () => {
    mockAuthFetch.mockResolvedValue(response(200, { nope: true }));
    await expect(meetingApi.create({ title: 'x' })).rejects.toMatchObject({ status: 502 });
    await expect(meetingApi.byCode('k7m2x9qp4t')).rejects.toMatchObject({ status: 404 });
    mockRealtime.mockResolvedValue({ ok: true, call: { callId: 'c' } });
    await expect(meetingApi.join('k7m2x9qp4t')).rejects.toMatchObject({ status: 502 });
  });
});

describe('chuẩn hoá dữ liệu', () => {
  it('thiếu url thì dựng từ gốc trang và mã', () => {
    expect(asMeeting({ ...raw, url: undefined }, 'https://x.test')?.url).toBe('https://x.test/meet/k7m2x9qp4t');
    expect(asMeeting({ id: 'a', code: 'b' })).toBeNull();
  });

  it('thẻ vào phòng nhận các dạng: {token:{url,token}}, token chuỗi + url ngoài, hoặc không có', () => {
    expect(asJoin({ call, token: { url: 'wss://lk', token: 'jwt' } })?.token).toMatchObject({ url: 'wss://lk', token: 'jwt' });
    expect(asJoin({ call, url: 'wss://lk', token: 'jwt', roomName: 'r', identity: 'u1', isHost: true })?.token).toEqual({ url: 'wss://lk', token: 'jwt', roomName: 'r', identity: 'u1', isHost: true });
    expect(asJoin({ call })?.token).toBeUndefined();
    expect(asJoin({ call: { callId: 'c' } })).toBeNull();
  });
});
