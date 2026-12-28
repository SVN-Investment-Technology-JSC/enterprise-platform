/** @jest-environment jsdom */
import { CONNECT_MEETING_SYSTEM_EVENT, type ConnectMeetingCardMeta, type ConnectMeetingView } from '@enterprise-platform/contracts-connect';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { CustomerMeetingsApi } from './connect-meetings-api';
import { CustomerMeetingsPage, defaultMeetingStart, meetingScheduleError, upcomingMeetings } from './customer-meetings-page';
import { ConnectMeetingCard, meetingSessionLine } from './meeting-card';

// 2026-12-26 06:00 UTC = 13:00 giờ Việt Nam.
const NOW = Date.parse('2026-12-26T06:00:00.000Z');

const meeting = (over: Partial<ConnectMeetingView> = {}): ConnectMeetingView => ({
  id: 'm1',
  conversationId: 'c1',
  conversationTitle: null,
  title: 'Review tiến độ dự án kho',
  description: null,
  scheduledAt: '2026-12-26T07:00:00.000Z',
  endAt: '2026-12-26T08:00:00.000Z',
  status: 'scheduled',
  live: false,
  createdBy: { type: 'staff', id: 's1', name: 'Lan' },
  participants: [],
  participantCount: 5,
  order: null,
  joinPath: '/savina/hop/m1',
  copyLink: 'https://connect.svndts.com/savina/hop/m1',
  canCancel: false,
  lastSession: null,
  ...over,
});

function api(over: Partial<CustomerMeetingsApi> = {}): jest.Mocked<CustomerMeetingsApi> {
  return {
    config: jest.fn(async () => ({ enabled: true, customerCanCreate: true, maxScheduleDays: 30, defaultMinutes: 60 })),
    list: jest.fn(async () => ({ items: [meeting(), meeting({ id: 'old', title: 'Họp tuần trước', scheduledAt: '2026-12-19T07:00:00.000Z', endAt: '2026-12-19T08:00:00.000Z', status: 'ended' })] })),
    create: jest.fn(async () => meeting({ id: 'now', scheduledAt: new Date(NOW).toISOString() })),
    get: jest.fn(async () => meeting()),
    cancel: jest.fn(async () => meeting({ status: 'cancelled' })),
    prefs: jest.fn(),
    savePrefs: jest.fn(),
    join: jest.fn(),
    heartbeat: jest.fn(),
    leave: jest.fn(),
    token: jest.fn(),
    leaveOnUnload: jest.fn(),
    conversations: jest.fn(async () => [{ id: 'c1', title: 'SAVINA', kind: 'direct' }]),
    ...over,
  } as jest.Mocked<CustomerMeetingsApi>;
}

describe('Trang "Họp online" của khách (mẫu màn 14)', () => {
  it('đầu "Họp online ＋ Tạo", nút Họp ngay / Lên lịch họp, thẻ "Sắp diễn ra" đúng chữ của mẫu', async () => {
    render(<CustomerMeetingsPage tenantCode="savina" api={api()} now={() => NOW} />);
    expect(screen.getByRole('button', { name: 'Quay lại' }).textContent).toContain('Họp online');
    expect(await screen.findByRole('button', { name: /Tạo/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Họp ngay/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Lên lịch họp/ })).toBeTruthy();
    expect(screen.getByText('Sắp diễn ra')).toBeTruthy();
    expect(await screen.findByText('Review tiến độ dự án kho')).toBeTruthy();
    expect(screen.getByText('Hôm nay 14:00–15:00 · 5 người tham gia')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Tham gia' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Sao chép link' })).toBeTruthy();
    expect(screen.getByText('Đã diễn ra')).toBeTruthy();
    expect(screen.getByText('Ghi hình, chia sẻ màn hình, biên bản họp tự gắn vào kênh/đơn hàng.')).toBeTruthy();
  });

  it('công ty không cho khách tự tạo: ẩn Họp ngay / Lên lịch / Tạo, vẫn tham gia được', async () => {
    const a = api({ config: jest.fn(async () => ({ enabled: true, customerCanCreate: false, maxScheduleDays: 30, defaultMinutes: 60 })) });
    const onOpen = jest.fn();
    render(<CustomerMeetingsPage tenantCode="savina" api={a} now={() => NOW} onOpenRoom={onOpen} />);
    expect(await screen.findByText('Review tiến độ dự án kho')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Họp ngay/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Tạo/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Tham gia' }));
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: 'm1' }));
  });

  it('Họp ngay trong một cuộc trò chuyện: tạo cuộc họp không có giờ hẹn rồi mở phòng', async () => {
    const a = api();
    const onOpen = jest.fn();
    render(<CustomerMeetingsPage tenantCode="savina" conversationId="c1" api={a} now={() => NOW} onOpenRoom={onOpen} />);
    fireEvent.click(await screen.findByRole('button', { name: /Họp ngay/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Bắt đầu họp' }));
    await waitFor(() => expect(a.create).toHaveBeenCalledWith(expect.objectContaining({ conversationId: 'c1', scheduledAt: null, durationMinutes: 60, title: 'Trao đổi với doanh nghiệp' })));
    await waitFor(() => expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: 'now' })));
    expect(a.list).toHaveBeenCalledWith('c1');
  });

  it('kiểm giờ lên lịch: quá khứ / quá xa bị chặn; mặc định nửa giờ tròn kế tiếp', () => {
    expect(meetingScheduleError(NOW - 3_600_000, NOW, 30)).toBe('Giờ họp phải ở tương lai.');
    expect(meetingScheduleError(NOW + 31 * 86_400_000, NOW, 30)).toBe('Chỉ lên lịch được trong 30 ngày tới.');
    expect(meetingScheduleError(NOW + 3_600_000, NOW, 30)).toBeNull();
    expect(defaultMeetingStart(NOW) - NOW).toBe(30 * 60_000);
    expect(upcomingMeetings([meeting({ status: 'cancelled' }), meeting({ id: 'b' })], NOW).map((m) => m.id)).toEqual(['b']);
  });
});

const card = (over: Partial<ConnectMeetingCardMeta> = {}) => ({
  id: 'msg',
  body: '📹 Mời họp online',
  systemEvent: { type: CONNECT_MEETING_SYSTEM_EVENT, meeting: { card: 'invited', meetingId: 'm1', title: 'Review tiến độ dự án kho', scheduledAt: '2026-12-26T07:00:00.000Z', endAt: '2026-12-26T08:00:00.000Z', participantCount: 5, createdByName: 'Lan', order: { id: 'o1', code: 'DH2600042' }, ...over } } as never,
});

describe('Thẻ cuộc họp trong khung chat', () => {
  it('lời mời: tiêu đề, giờ, số người, đơn hàng; khách bấm Tham gia mở phòng họp', () => {
    const onOpen = jest.fn();
    render(<ConnectMeetingCard message={card()} side="customer" onOpenRoom={onOpen} now={NOW} />);
    expect(screen.getByText('Mời họp online · Lan')).toBeTruthy();
    expect(screen.getByText('Hôm nay 14:00–15:00 · 5 người tham gia')).toBeTruthy();
    expect(screen.getByText('Đơn hàng DH2600042')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Tham gia' }));
    expect(onOpen).toHaveBeenCalledWith('m1');
  });

  it('nhân viên Sao chép link: lấy link từ máy chủ', async () => {
    const get = jest.fn(async () => meeting({ copyLink: 'https://erp.svndts.com/meet/k3m9x2tq7d4h', joinPath: '/meet/k3m9x2tq7d4h' }));
    Object.assign(navigator, { clipboard: { writeText: jest.fn(async () => undefined) } });
    render(<ConnectMeetingCard message={card()} side="staff" staffApi={{ get }} now={NOW} />);
    fireEvent.click(screen.getByRole('button', { name: 'Sao chép link' }));
    expect(await screen.findByText('Đã sao chép link cuộc họp.')).toBeTruthy();
    expect(get).toHaveBeenCalledWith('m1');
  });

  it('biên bản: giờ thực tế, người tham gia, biên bản; chỉ nhận link ghi hình https', () => {
    const session = { startedAt: '2026-12-26T07:02:00.000Z', endedAt: '2026-12-26T07:47:00.000Z', durationMinutes: 45, attendees: [{ type: 'staff' as const, id: 's1', name: 'Lan' }, { type: 'customer' as const, id: 'k1', name: 'Chị Hoa' }], minutes: 'Chốt giao hàng 30/12.', recordingUrl: 'https://drive.example.com/x' };
    const meta = { card: 'summary' as const, meetingId: 'm1', title: 'Review', scheduledAt: '2026-12-26T07:00:00.000Z', endAt: '2026-12-26T08:00:00.000Z', participantCount: 5, createdByName: 'Lan', order: null, session };
    expect(meetingSessionLine(meta)).toBe('14:02–14:47 · 45 phút · 2 người: Lan, Chị Hoa');
    const { rerender } = render(<ConnectMeetingCard message={card(meta)} side="customer" now={NOW} />);
    expect(screen.getByText('Biên bản họp')).toBeTruthy();
    expect(screen.getByText('Chốt giao hàng 30/12.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Xem bản ghi' }).getAttribute('href')).toBe('https://drive.example.com/x');
    expect(screen.queryByRole('button', { name: 'Tham gia' })).toBeNull();
    // eslint-disable-next-line no-script-url -- kiểm thẻ không bao giờ mở link không phải https.
    rerender(<ConnectMeetingCard message={card({ ...meta, session: { ...session, recordingUrl: 'javascript:alert(1)' } })} side="customer" now={NOW} />);
    expect(screen.queryByRole('link', { name: 'Xem bản ghi' })).toBeNull();
  });

  it('không phải thẻ cuộc họp thì không vẽ gì', () => {
    const { container } = render(<ConnectMeetingCard message={{ id: 'x', body: 'a', systemEvent: { type: 'group.created', title: 'x' } as never }} side="staff" />);
    expect(container.innerHTML).toBe('');
  });
});
