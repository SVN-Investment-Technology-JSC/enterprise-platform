import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ChatApiError } from '../chat-api';
import { MeetingApp, MeetingRunner, meetingLoginUrl, navigation } from './meeting-app';

const mockProfile = jest.fn();
jest.mock('../chat-api', () => ({
  ChatApiError: class ChatApiError extends Error {
    status: number;
    constructor(message: string, status: number) {
      super(message);
      this.status = status;
    }
  },
  chatApi: { profile: () => mockProfile() },
}));
jest.mock('@enterprise-platform/shared-ui', () => ({
  NotificationProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  SessionKeepAlive: () => null,
}));
const mockUseCall = jest.fn();
jest.mock('./call-context', () => ({
  CallProvider: ({ children, mode }: { children: React.ReactNode; mode: string }) => <div data-mode={mode}>{children}</div>,
  useCall: () => mockUseCall(),
}));
jest.mock('./call-layer', () => ({ CallLayer: () => <div>giao diện cuộc gọi</div> }));
const mockAlive = jest.fn();
jest.mock('./call-window-app', () => ({ useCallWindowAlive: (...args: unknown[]) => mockAlive(...args) }));

const replace = jest.spyOn(navigation, 'replace').mockImplementation(() => undefined);
beforeEach(() => {
  replace.mockReset();
  mockProfile.mockReset();
  mockAlive.mockReset();
  mockUseCall.mockReset();
});
afterEach(() => {
  cleanup();
  jest.useRealTimers();
});

const CODE = 'k7m2x9qp4t';
const MISSING = 'Cuộc họp không tồn tại hoặc bạn không có quyền.';

describe('MeetingApp: trang /meet/<mã>', () => {
  it('mã sai dạng: báo thân thiện, không hỏi máy chủ', () => {
    render(<MeetingApp code="../etc" />);
    expect(screen.getByRole('alert').textContent).toBe(MISSING);
    expect(mockProfile).not.toHaveBeenCalled();
  });

  it('chưa đăng nhập: chuyển tới /login kèm next= về đúng link họp, có liên kết dự phòng', async () => {
    mockProfile.mockRejectedValue(new ChatApiError('hết hạn', 401));
    render(<MeetingApp code={CODE} />);
    await waitFor(() => expect(replace).toHaveBeenCalledWith(`/login?next=${encodeURIComponent(`/meet/${CODE}`)}`));
    expect(meetingLoginUrl(CODE)).toBe('/login?next=%2Fmeet%2Fk7m2x9qp4t');
    expect(screen.getByRole('link', { name: 'Đăng nhập' }).getAttribute('href')).toBe('/login?next=%2Fmeet%2Fk7m2x9qp4t');
  });

  it('lỗi khác khi tải hồ sơ: hiện lời báo và lối về ERP', async () => {
    mockProfile.mockRejectedValue(new Error('Máy chủ bận.'));
    render(<MeetingApp code={CODE} />);
    expect(await screen.findByText('Máy chủ bận.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Về ERP' })).toBeTruthy();
  });

  it('đã đăng nhập: dựng cửa sổ họp độc lập (CallProvider chế độ window) và giao diện cuộc gọi', async () => {
    mockProfile.mockResolvedValue({ userId: 'u-me' });
    mockUseCall.mockReturnValue({ snapshot: { enabled: false, phase: 'idle' }, controller: {} });
    const { container } = render(<MeetingApp code={CODE} />);
    expect(await screen.findByText('giao diện cuộc gọi')).toBeTruthy();
    expect(container.querySelector('[data-mode="window"]')).toBeTruthy();
  });
});

describe('MeetingRunner', () => {
  const setup = (result: unknown, snapshot: Record<string, unknown> = {}) => {
    const controller = { beginMeeting: jest.fn(async () => result), dismissError: jest.fn() };
    mockUseCall.mockReturnValue({ snapshot: { enabled: true, phase: 'idle', incoming: null, call: null, ...snapshot }, controller });
    return controller;
  };

  it('tính năng đã bật: mở cuộc họp theo mã đúng một lần', async () => {
    const controller = setup({ ok: true }, { phase: 'preview' });
    const view = render(<MeetingRunner code={CODE} />);
    await waitFor(() => expect(controller.beginMeeting).toHaveBeenCalledWith(CODE));
    view.rerender(<MeetingRunner code={CODE} />);
    expect(controller.beginMeeting).toHaveBeenCalledTimes(1);
    // Đang ở màn xem trước: trang không chen thêm thẻ nào, và báo "còn sống" cho các tab ERP.
    expect(screen.queryByRole('alert')).toBeNull();
    expect(mockAlive).toHaveBeenLastCalledWith(true, null);
  });

  it('không có / không quyền (404, 403): thông báo thân thiện, không lộ thêm gì', async () => {
    for (const status of [404, 403]) {
      cleanup();
      const controller = setup({ ok: false, status, message: 'chi tiết nội bộ' });
      render(<MeetingRunner code={CODE} />);
      expect((await screen.findByRole('alert')).textContent).toContain(MISSING);
      expect(screen.queryByText('chi tiết nội bộ')).toBeNull();
      expect(controller.dismissError).toHaveBeenCalled();
    }
  });

  it('phiên hết hạn giữa chừng (401): quay lại đăng nhập rồi về đúng link', async () => {
    setup({ ok: false, status: 401, message: 'hết hạn' });
    render(<MeetingRunner code={CODE} />);
    await waitFor(() => expect(replace).toHaveBeenCalledWith(meetingLoginUrl(CODE)));
  });

  it('lỗi khác: hiện lỗi và nút Thử lại mở lại cuộc họp', async () => {
    const controller = setup({ ok: false, status: 500, message: 'Máy chủ lỗi.' });
    render(<MeetingRunner code={CODE} />);
    expect(await screen.findByText('Máy chủ lỗi.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
    await waitFor(() => expect(controller.beginMeeting).toHaveBeenCalledTimes(2));
  });

  it('đã vào xem trước rồi huỷ / họp xong: có "Vào lại cuộc họp" và lối về ERP; báo cửa sổ đã đóng', async () => {
    const controller = setup({ ok: true }, { phase: 'preview' });
    const view = render(<MeetingRunner code={CODE} />);
    await waitFor(() => expect(controller.beginMeeting).toHaveBeenCalled());
    mockUseCall.mockReturnValue({ snapshot: { enabled: true, phase: 'idle', incoming: null, call: null }, controller });
    view.rerender(<MeetingRunner code={CODE} />);
    expect(screen.getByRole('alert').textContent).toContain('Bạn chưa ở trong cuộc họp');
    expect(mockAlive).toHaveBeenLastCalledWith(false, null);
    fireEvent.click(screen.getByRole('button', { name: 'Vào lại cuộc họp' }));
    await waitFor(() => expect(controller.beginMeeting).toHaveBeenCalledTimes(2));
    expect(screen.getByRole('link', { name: 'Về ERP' })).toBeTruthy();
  });

  it('công ty chưa bật tính năng gọi: đợi rồi báo rõ', () => {
    jest.useFakeTimers();
    const controller = setup({ ok: true }, { enabled: false });
    render(<MeetingRunner code={CODE} />);
    expect(screen.getByRole('status').textContent).toContain('Đang chuẩn bị cuộc họp');
    act(() => {
      jest.advanceTimersByTime(8_100);
    });
    expect(screen.getByRole('alert').textContent).toContain('Tính năng họp chưa được bật');
    expect(controller.beginMeeting).not.toHaveBeenCalled();
  });
});
