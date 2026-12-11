import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { CallAck } from '@enterprise-platform/contracts-realtime';
import { createGuestMeetingApi, MeetingApiError, type Meeting } from './meeting-api';

const mockRequest = jest.fn();
jest.mock('@enterprise-platform/shared-ui', () => ({
  authFetch: jest.fn(),
  requestRealtime: (...args: unknown[]) => mockRequest(...args),
  NotificationProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  BrowserNotificationClient: class {
    connect() {
      return { disconnect: () => undefined };
    }
  },
}));
const mockProviderProps = jest.fn();
jest.mock('./call-context', () => ({
  CallProvider: (props: { children: React.ReactNode; me: string; guest?: boolean }) => {
    mockProviderProps(props);
    return <div data-me={props.me}>{props.children}</div>;
  },
  useCall: () => ({ snapshot: { enabled: false, phase: 'idle' }, controller: {} }),
}));
jest.mock('./call-layer', () => ({ CallLayer: () => <div>giao diện họp</div> }));
jest.mock('./call-window-app', () => ({ useCallWindowAlive: () => undefined }));

// eslint-disable-next-line import/first
import { MeetingGuestApp } from './meeting-guest-app';

const ORG = 'cccccccc-0000-4000-8000-000000000001';
const CODE = 'k3m9x2tq7d4h';
const meeting: Meeting = { id: '', code: CODE, url: '', title: 'Họp với đối tác', createdBy: '' };
const call = { callId: 'c1', participants: [], meeting: { id: 'm', code: CODE, title: 'x', ownerId: 'o' } };

afterEach(() => {
  cleanup();
  jest.restoreAllMocks();
  mockRequest.mockReset();
  mockProviderProps.mockReset();
  window.localStorage.clear();
});

describe('createGuestMeetingApi: khách vào phòng', () => {
  it('phòng chưa mở (not_started): báo đang chờ, thử lại tới khi vào được, rồi tắt trạng thái chờ', async () => {
    const waiting: boolean[] = [];
    mockRequest
      .mockResolvedValueOnce({ ok: false, error: 'not_started', message: 'chờ' } satisfies CallAck)
      .mockResolvedValueOnce({ ok: false, error: 'not_started', message: 'chờ' } satisfies CallAck)
      .mockResolvedValueOnce({ ok: true, call } as unknown as CallAck);
    const api = createGuestMeetingApi(meeting, { onWaiting: (value) => waiting.push(value), wait: async () => undefined });
    const joined = await api.join(CODE);
    expect(joined.call.callId).toBe('c1');
    expect(mockRequest).toHaveBeenCalledTimes(3);
    expect(mockRequest).toHaveBeenCalledWith('meeting.join', { code: CODE });
    expect(waiting[0]).toBe(true);
    expect(waiting.at(-1)).toBe(false);
  });

  it('huỷ chờ thì dừng và báo đã huỷ; lỗi khác (bị mời ra) báo ngay, không chờ', async () => {
    let cancelled = false;
    mockRequest.mockResolvedValue({ ok: false, error: 'not_started', message: 'chờ' });
    const api = createGuestMeetingApi(meeting, {
      cancelled: () => cancelled,
      wait: async () => {
        cancelled = true;
      },
    });
    await expect(api.join(CODE)).rejects.toThrow('Đã huỷ vào cuộc họp.');
    mockRequest.mockReset();
    mockRequest.mockResolvedValue({ ok: false, error: 'forbidden', message: 'Bạn đã bị chủ phòng mời ra khỏi cuộc họp này.' });
    const kicked = createGuestMeetingApi(meeting, { wait: async () => undefined });
    await expect(kicked.join(CODE)).rejects.toMatchObject({ status: 403 });
    expect(mockRequest).toHaveBeenCalledTimes(1);
  });

  it('chỉ mở được đúng cuộc họp của link; không tạo / thu hồi được', async () => {
    const api = createGuestMeetingApi(meeting);
    expect(await api.byCode(CODE.toUpperCase())).toBe(meeting);
    await expect(api.byCode('zzzzzzzzzzzz')).rejects.toBeInstanceOf(MeetingApiError);
    await expect(api.create({ title: 'x' })).rejects.toMatchObject({ status: 403 });
    expect(await api.mine()).toEqual([]);
  });
});

function mockFetch(handlers: Record<string, (init?: RequestInit) => { status?: number; body: unknown }>) {
  const spy = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const match = Object.entries(handlers).find(([pattern]) => {
      const [method, path] = pattern.split(' ');
      return (init?.method ?? 'GET') === method && url.startsWith(path!);
    });
    const result = match ? match[1](init) : { status: 404, body: { message: 'không có' } };
    const status = result.status ?? 200;
    return { ok: status < 400, status, json: async () => result.body } as Response;
  });
  (globalThis as { fetch?: unknown }).fetch = spy;
  return spy;
}

describe('MeetingGuestApp: trang khách', () => {
  it('hiện tên cuộc họp, bắt nhập tên; vào họp thì xin phiên khách rồi dựng giao diện họp với mã khách', async () => {
    const fetchSpy = mockFetch({
      'GET /api/realtime/v1/meetings/guest/preview': () => ({ body: { title: 'Họp với đối tác', code: CODE } }),
      'GET /api/realtime/v1/meetings/guest/session': () => ({ body: { session: null } }),
      'POST /api/realtime/v1/meetings/guest': () => ({
        body: { session: { guestId: 'g-1', name: 'Chị Lan', code: CODE, org: ORG }, meeting: { title: 'Họp với đối tác', code: CODE } },
      }),
    });
    render(<MeetingGuestApp code={CODE} org={ORG} />);
    expect(await screen.findByText('Họp với đối tác')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Tham gia cuộc họp' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Vui lòng nhập tên');
    fireEvent.change(screen.getByLabelText('Tên hiển thị của bạn'), { target: { value: '  Chị   Lan ' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Tham gia cuộc họp' }));
    });
    expect(await screen.findByText('giao diện họp')).toBeTruthy();
    const post = fetchSpy.mock.calls.find(([, init]) => init?.method === 'POST');
    expect(JSON.parse(String(post?.[1]?.body))).toEqual({ org: ORG, code: CODE, name: 'Chị Lan' });
    expect(mockProviderProps).toHaveBeenCalledWith(expect.objectContaining({ me: 'g-1', guest: true, mode: 'window' }));
    expect(window.localStorage.getItem('ep_meet_guest_name')).toBe('Chị Lan');
  });

  it('tải lại trang: điền sẵn tên của phiên khách đang có, nút thành "Vào lại cuộc họp"', async () => {
    mockFetch({
      'GET /api/realtime/v1/meetings/guest/preview': () => ({ body: { title: 'Họp với đối tác', code: CODE } }),
      'GET /api/realtime/v1/meetings/guest/session': () => ({ body: { session: { guestId: 'g-1', name: 'Anh Minh', code: CODE, org: ORG } } }),
    });
    render(<MeetingGuestApp code={CODE} org={ORG} />);
    expect(((await screen.findByLabelText('Tên hiển thị của bạn')) as HTMLInputElement).value).toBe('Anh Minh');
    expect(screen.getByRole('button', { name: 'Vào lại cuộc họp' })).toBeTruthy();
  });

  it('cuộc họp không cho khách / không có: báo chung một câu và có lối đăng nhập cho nhân viên', async () => {
    mockFetch({ 'GET /api/realtime/v1/meetings/guest/session': () => ({ body: { session: null } }) });
    render(<MeetingGuestApp code={CODE} org={ORG} />);
    await waitFor(() => expect(screen.getByText('Không vào được cuộc họp')).toBeTruthy());
    expect(screen.getByText(/không cho khách tham gia/)).toBeTruthy();
    expect(screen.getByRole('link', { name: /Đăng nhập/ }).getAttribute('href')).toBe(`/login?next=${encodeURIComponent(`/meet/${CODE}`)}`);
  });
});
