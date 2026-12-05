import type { CallState } from '@enterprise-platform/contracts-realtime';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { CallButtons } from './call-button';
import { CallProvider } from './call-context';
import { CallLayer } from './call-layer';
import { CallWindowRunner } from './call-window-app';

const ME = 'aaaaaaaa-0000-4000-8000-000000000001';
const PEER = 'aaaaaaaa-0000-4000-8000-000000000002';
const CALL = '11111111-2222-4333-8444-555555555555';
const CONV = '99999999-2222-4333-8444-555555555555';

const mockHandlers: Record<string, (event: { data: unknown }) => void> = {};
jest.mock('@enterprise-platform/shared-ui', () => ({
  getDesktopHost: () => undefined,
  postToHost: jest.fn(),
  useRealtimeEvent: (name: string, handler: (event: { data: unknown }) => void) => {
    mockHandlers[name] = handler;
  },
  useRealtimeStatus: () => true,
  toast: Object.assign(jest.fn(), { error: jest.fn() }),
  SearchableSelect: () => null,
}));
jest.mock('../people-directory', () => ({ usePeople: () => ({ people: [], byId: new Map([[PEER, { fullName: 'Bình' }]]) }) }));
jest.mock('../user-avatar', () => ({ UserAvatar: () => null }));
jest.mock('../chat-api', () => ({ chatApi: { send: jest.fn(async () => undefined) } }));
jest.mock('../desktop-notify', () => ({ isChatHostQuiet: () => false, notifyChat: jest.fn(async () => 'none') }));
jest.mock('./call-prejoin', () => ({
  CallPreJoin: ({ onCancel, onConfirm }: { onCancel: () => void; onConfirm: (c: unknown) => void }) => (
    <div>
      <button onClick={onCancel}>Huỷ xem trước</button>
      <button onClick={() => onConfirm({ micOn: true, cameraOn: false })}>Vào</button>
    </div>
  ),
}));
jest.mock('./call-window', () => ({ CallWindow: () => <div>cửa sổ cuộc gọi đang chạy</div> }));

const state = (over: Partial<CallState> = {}): CallState => ({
  callId: CALL,
  conversationId: CONV,
  media: 'audio',
  initiatorId: PEER,
  hostId: PEER,
  mode: 'pair',
  status: 'ringing',
  participants: [
    { userId: PEER, status: 'joined' },
    { userId: ME, status: 'invited' },
  ],
  maxParticipants: 50,
  startedAt: '2026-12-05T03:00:00.000Z',
  ...over,
});

const mockApi = {
  invite: jest.fn(),
  accept: jest.fn(),
  decline: jest.fn(async () => ({ ok: true, call: state() })),
  end: jest.fn(async () => ({ ok: true, call: state() })),
  add: jest.fn(),
  moderate: jest.fn(),
  heartbeat: jest.fn(),
  token: jest.fn(async () => ({ url: 'wss://lk', token: 't', roomName: 'r', identity: ME, isHost: false })),
  config: jest.fn(async () => ({ enabled: true, maxParticipants: 50 })),
};
jest.mock('./call-api', () => ({
  get callApi() {
    return mockApi;
  },
}));
jest.mock('./call-room', () => ({
  createLiveKitCallRoom: () => ({
    connect: async () => undefined,
    disconnect: () => undefined,
    participants: () => [],
    activeSpeakers: () => [],
    micEnabled: true,
    cameraEnabled: false,
    screenEnabled: false,
  }),
}));

const openSpy = jest.fn();
const closeSpy = jest.fn();
const focusSpy = jest.fn();

beforeEach(() => {
  window.localStorage.clear();
  jest.clearAllMocks();
  window.open = openSpy as unknown as typeof window.open;
  window.close = closeSpy;
  window.focus = focusSpy;
  openSpy.mockReturnValue({ focus: jest.fn() });
  jest.spyOn(document, 'hasFocus').mockReturnValue(true);
});
afterEach(() => cleanup());

function Launcher({ children }: { children?: ReactNode }) {
  return (
    <CallProvider me={ME} mode="launcher">
      <CallLayer />
      {children}
    </CallProvider>
  );
}

const incoming = () => act(() => mockHandlers['call.incoming']!({ data: { call: state(), ringTimeoutMs: 45_000 } }));

describe('trang phân hệ (launcher): cuộc gọi chạy trong cửa sổ riêng', () => {
  it('cuộc gọi đến đổ chuông ở tab này; Nhận mở cửa sổ cuộc gọi (không vào phòng trong trang) và tắt chuông', async () => {
    render(<Launcher />);
    await waitFor(() => expect(mockApi.config).toHaveBeenCalled());
    incoming();
    const dialog = await screen.findByRole('alertdialog', { name: /Cuộc gọi thoại đến từ Bình/ });
    fireEvent.click(dialog.querySelector('button[autofocus], button:nth-of-type(2)')!);
    expect(openSpy).toHaveBeenCalledWith(`/call?accept=${CALL}`, 'ep-call-window', expect.stringContaining('popup=yes'));
    expect(mockApi.accept).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('alertdialog', { name: /Cuộc gọi thoại đến/ })).toBeNull());
  });

  it('trợ lý máy tính đang đổ chuông (ringOn "desktop"): tab không bật hộp Nhận/Từ chối, chỉ hiện dải im; "Nhận ở đây" mở cửa sổ cuộc gọi', async () => {
    render(<Launcher />);
    await waitFor(() => expect(mockApi.config).toHaveBeenCalled());
    act(() => mockHandlers['call.incoming']!({ data: { call: state(), ringTimeoutMs: 45_000, ringOn: 'desktop' } }));
    const bar = await screen.findByRole('status', { name: 'Cuộc gọi đến đang hiện ở Trợ lý máy tính' });
    expect(bar.textContent).toContain('Bình đang gọi');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    const notify = jest.requireMock('../desktop-notify').notifyChat as jest.Mock;
    expect(notify).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Nhận ở đây' }));
    expect(openSpy).toHaveBeenCalledWith(`/call?accept=${CALL}`, 'ep-call-window', expect.stringContaining('popup=yes'));
    await waitFor(() => expect(screen.queryByRole('status', { name: /Trợ lý máy tính/ })).toBeNull());
  });

  it('trợ lý rớt giữa lúc đổ chuông: máy chủ gửi lại "all" thì tab chuyển sang đổ chuông (hộp Nhận/Từ chối)', async () => {
    render(<Launcher />);
    await waitFor(() => expect(mockApi.config).toHaveBeenCalled());
    act(() => mockHandlers['call.incoming']!({ data: { call: state(), ringTimeoutMs: 45_000, ringOn: 'desktop' } }));
    await screen.findByRole('status', { name: 'Cuộc gọi đến đang hiện ở Trợ lý máy tính' });
    act(() => mockHandlers['call.incoming']!({ data: { call: state(), ringTimeoutMs: 30_000, ringOn: 'all' } }));
    expect(await screen.findByRole('alertdialog', { name: /Cuộc gọi thoại đến từ Bình/ })).toBeTruthy();
    expect(screen.queryByRole('status', { name: /Trợ lý máy tính/ })).toBeNull();
    const notify = jest.requireMock('../desktop-notify').notifyChat as jest.Mock;
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ id: `call:${CALL}` }));
  });

  it('tab khác đã giành chuông thì tab này im lặng (một trình duyệt chỉ một nơi đổ chuông)', async () => {
    window.localStorage.setItem(`ep-call-ring:${CALL}`, 'tab-khac');
    render(<Launcher />);
    await waitFor(() => expect(mockApi.config).toHaveBeenCalled());
    incoming();
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('trình duyệt chặn popup: hiện nút "Mở cửa sổ cuộc gọi", bấm thì mở lại (thao tác của người dùng)', async () => {
    openSpy.mockReturnValueOnce(null);
    render(<Launcher />);
    await waitFor(() => expect(mockApi.config).toHaveBeenCalled());
    incoming();
    fireEvent.click((await screen.findByRole('alertdialog', { name: /Cuộc gọi thoại đến/ })).querySelectorAll('button')[1]!);
    const blocked = await screen.findByRole('alertdialog', { name: 'Trình duyệt đã chặn cửa sổ cuộc gọi' });
    fireEvent.click(screen.getByRole('button', { name: 'Mở cửa sổ cuộc gọi' }));
    expect(openSpy).toHaveBeenCalledTimes(2);
    expect(blocked.isConnected).toBe(false);
  });

  it('đang có cửa sổ cuộc gọi: hiện "Quay lại cuộc gọi" (đưa cửa sổ lên), nút gọi bị khoá, không mở cửa sổ thứ hai', async () => {
    window.localStorage.setItem('ep-call-window', JSON.stringify({ callId: CALL, at: Date.now() }));
    render(
      <Launcher>
        <CallButtons conversation={{ id: CONV, kind: 'direct', memberCount: 2 } as never} title="Bình" />
      </Launcher>,
    );
    await waitFor(() => expect(mockApi.config).toHaveBeenCalled());
    const back = await screen.findByRole('button', { name: 'Quay lại cuộc gọi' });
    fireEvent.click(back);
    expect(JSON.parse(window.localStorage.getItem('ep-call-channel') ?? '{}').message).toEqual({ type: 'focus' });
    expect((screen.getByRole('button', { name: 'Gọi video' }) as HTMLButtonElement).disabled).toBe(true);
    expect(openSpy).not.toHaveBeenCalled();
  });

  it('bấm gọi: mở cửa sổ cuộc gọi với cuộc trò chuyện và loại cuộc gọi, trang không tự vào cuộc gọi', async () => {
    render(
      <Launcher>
        <CallButtons conversation={{ id: CONV, kind: 'direct', memberCount: 2 } as never} title="Bình" />
      </Launcher>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Gọi video' }));
    expect(openSpy.mock.calls[0]![0]).toBe(`/call?start=${CONV}&media=video&title=B%C3%ACnh`);
    expect(mockApi.invite).not.toHaveBeenCalled();
  });
});

describe('cửa sổ cuộc gọi (window)', () => {
  function Window({ request }: { request: Parameters<typeof CallWindowRunner>[0]['request'] }) {
    return (
      <CallProvider me={ME} mode="window">
        <CallWindowRunner request={request} />
        <CallLayer />
      </CallProvider>
    );
  }

  it('nhận cuộc gọi bằng id: hỏi trạng thái, nhận, vào phòng; báo các tab "cửa sổ còn mở" kèm cuộc gọi; nghe lệnh đưa lên trước', async () => {
    mockApi.heartbeat.mockResolvedValue({ ok: true, call: state() });
    mockApi.accept.mockResolvedValue({ ok: true, call: state({ status: 'active', participants: [{ userId: PEER, status: 'joined' }, { userId: ME, status: 'joined' }] }) });
    render(<Window request={{ kind: 'accept', callId: CALL, preview: false }} />);
    expect(await screen.findByText('cửa sổ cuộc gọi đang chạy')).toBeTruthy();
    expect(mockApi.heartbeat).toHaveBeenCalledWith(CALL);
    expect(mockApi.accept).toHaveBeenCalledWith(CALL);
    await waitFor(() => expect(JSON.parse(window.localStorage.getItem('ep-call-window')!).callId).toBe(CALL));
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'ep-call-channel', newValue: JSON.stringify({ message: { type: 'focus' } }) }));
    });
    expect(focusSpy).toHaveBeenCalled();
  });

  it('cuộc gọi đã được nhận ở nơi khác / đã hết: báo rồi cho đóng cửa sổ, không nhận', async () => {
    mockApi.heartbeat.mockResolvedValue({ ok: true, call: state({ status: 'ended' }) });
    render(<Window request={{ kind: 'accept', callId: CALL, preview: false }} />);
    expect(await screen.findByText('Cuộc gọi đã kết thúc hoặc đã được nhận ở nơi khác.')).toBeTruthy();
    expect(mockApi.accept).not.toHaveBeenCalled();
    // Cửa sổ chỉ còn hiện lời báo: không được báo "còn sống", nếu không các tab khác giữ mãi dải "Đang trong cuộc gọi".
    await waitFor(() => expect(window.localStorage.getItem('ep-call-window')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Đóng cửa sổ' }));
    expect(closeSpy).toHaveBeenCalled();
  });

  it('gọi đi: mở màn xem trước trong cửa sổ; huỷ ở màn xem trước thì đóng cửa sổ', async () => {
    render(<Window request={{ kind: 'start', conversationId: CONV, media: 'audio', title: 'Bình' }} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Huỷ xem trước' }));
    await waitFor(() => expect(closeSpy).toHaveBeenCalled());
    expect(mockApi.invite).not.toHaveBeenCalled();
  });

  it('gọi không thành (người nhận bận): để lại lời báo trong cửa sổ, không tự đóng', async () => {
    mockApi.invite.mockResolvedValue({ ok: false, error: 'busy', message: 'Người này đang trong một cuộc gọi khác.' });
    render(<Window request={{ kind: 'start', conversationId: CONV, media: 'audio', title: 'Bình' }} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Vào' }));
    expect(await screen.findByText(/Người này đang trong một cuộc gọi khác/)).toBeTruthy();
    expect(closeSpy).not.toHaveBeenCalled();
  });

  it('người gọi: cuộc gọi kết thúc (kể cả nhỡ/từ chối) KHÔNG ghi dòng lịch sử nào vào hội thoại', async () => {
    const mine = state({ initiatorId: ME, hostId: ME, participants: [{ userId: ME, status: 'joined' }, { userId: PEER, status: 'invited' }] });
    mockApi.invite.mockResolvedValue({ ok: true, call: mine });
    render(<Window request={{ kind: 'start', conversationId: CONV, media: 'audio', title: 'Bình' }} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Vào' }));
    expect(await screen.findByText('cửa sổ cuộc gọi đang chạy')).toBeTruthy();
    act(() => mockHandlers['call.state']!({ data: { ...mine, status: 'ended', endReason: 'timeout', endedAt: '2026-12-05T03:00:50.000Z', participants: [{ userId: ME, status: 'left' }, { userId: PEER, status: 'missed' }] } }));
    expect(await screen.findByText('Không ai bắt máy.')).toBeTruthy();
    const send = jest.requireMock('../chat-api').chatApi.send as jest.Mock;
    expect(send).not.toHaveBeenCalled();
  });

  it('cửa sổ cuộc gọi không đổ chuông cuộc gọi khác', async () => {
    mockApi.heartbeat.mockResolvedValue({ ok: true, call: state({ status: 'ended' }) });
    render(<Window request={{ kind: 'accept', callId: CALL, preview: false }} />);
    await screen.findByText(/đã được nhận ở nơi khác/);
    incoming();
    expect(screen.queryByRole('alertdialog', { name: /Cuộc gọi thoại đến/ })).toBeNull();
  });
});
