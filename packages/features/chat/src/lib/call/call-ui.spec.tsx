import type { ChatConversationView } from '@enterprise-platform/contracts-chat';
import type { CallState } from '@enterprise-platform/contracts-realtime';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { CallButtons } from './call-button';
import { CallPreJoin } from './call-prejoin';
import { IncomingCallDialog } from './call-incoming';
import { CallWindow } from './call-window';
import type { CallController, CallSnapshot } from './call-controller';
import { NO_DEVICES } from './call-media';

const stops: string[] = [];
const fakeTrack = (kind: string) => ({ kind, stop: () => void stops.push(kind), enabled: true });
class FakeStream {
  constructor(private readonly tracks: ReturnType<typeof fakeTrack>[]) {}
  getTracks() {
    return this.tracks;
  }
  getAudioTracks() {
    return this.tracks.filter((track) => track.kind === 'audio');
  }
  getVideoTracks() {
    return this.tracks.filter((track) => track.kind === 'video');
  }
}
(globalThis as unknown as { MediaStream: unknown }).MediaStream = FakeStream;

const mockOpen = jest.fn();
jest.mock('./call-media', () => ({
  ...jest.requireActual('./call-media'),
  openPreviewStream: (options: unknown) => mockOpen(options),
  mediaSupported: () => true,
  listDevices: async () => ({ mics: [{ deviceId: 'm1', kind: 'audioinput', label: 'Micro tai nghe' }], cameras: [{ deviceId: 'c1', kind: 'videoinput', label: 'Camera HD' }], speakers: [] }),
  watchLevel: () => () => undefined,
  playTestTone: jest.fn(async () => undefined),
}));
jest.mock('../user-avatar', () => ({ UserAvatar: ({ name }: { name?: string }) => <span>{name}</span> }));
jest.mock('../people-directory', () => ({ usePeople: () => ({ people: [], byId: new Map() }) }));
jest.mock('../member-picker', () => ({ MemberPicker: () => <div>Chọn người</div> }));

const mockUseCall = jest.fn();
jest.mock('./call-context', () => ({ useCall: () => mockUseCall() }));

const nameOf = (id: string) => ({ me: 'Tôi', peer: 'Bình', third: 'Chi' })[id] ?? 'Người dùng';

beforeEach(() => {
  stops.length = 0;
  mockOpen.mockReset();
  Object.defineProperty(navigator, 'permissions', { configurable: true, value: { query: jest.fn(async () => ({ state: 'granted' })) } });
});
afterEach(() => cleanup());

const deny = () => Object.assign(new Error('denied'), { name: 'NotAllowedError' });

describe('CallPreJoin: xem trước thiết bị', () => {
  const intent = { kind: 'start', conversationId: 'c', media: 'video', title: 'Bình' } as const;
  const base = { intent, prefs: { micOn: true, cameraOn: true }, devices: NO_DEVICES, nameOf, onConfirm: jest.fn(), onCancel: jest.fn() };

  it('quyền đã có: xem trước ngay; vào thì tắt luồng xem trước trước và gửi đúng lựa chọn', async () => {
    mockOpen.mockImplementation(async (options: { mic?: unknown }) => new FakeStream([fakeTrack(options.mic ? 'audio' : 'video')]));
    const onConfirm = jest.fn();
    render(<CallPreJoin {...base} onConfirm={onConfirm} />);
    await waitFor(() => expect(mockOpen).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole('button', { name: 'Gọi video' }));
    expect(onConfirm).toHaveBeenCalledWith({ micOn: true, cameraOn: true });
    expect(stops.sort()).toEqual(['audio', 'video']);
  });

  it('quyền chưa cấp: giải thích bằng tiếng Việt trước, chỉ xin khi người dùng bấm', async () => {
    (navigator.permissions.query as jest.Mock).mockResolvedValue({ state: 'prompt' });
    mockOpen.mockImplementation(async () => new FakeStream([fakeTrack('audio')]));
    render(<CallPreJoin {...base} prefs={{ micOn: true, cameraOn: false }} />);
    expect(await screen.findByText(/ứng dụng cần dùng micro và camera/)).toBeTruthy();
    expect(mockOpen).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Bật micro và camera' }));
    await waitFor(() => expect(mockOpen).toHaveBeenCalled());
  });

  it('bị từ chối quyền: hướng dẫn mở lại quyền trên trình duyệt; vào được mà không dùng mic/camera', async () => {
    mockOpen.mockRejectedValue(deny());
    const onConfirm = jest.fn();
    render(<CallPreJoin {...base} onConfirm={onConfirm} />);
    const alerts = await screen.findAllByRole('alert');
    expect(alerts[0]!.textContent).toContain('Chưa có quyền dùng micro');
    expect(alerts[0]!.textContent).toContain('biểu tượng ổ khoá');
    fireEvent.click(screen.getByRole('button', { name: 'Vào mà không dùng mic/camera' }));
    expect(onConfirm).toHaveBeenCalledWith({ micOn: false, cameraOn: false });
  });

  it('trong trợ lý: hướng dẫn theo Cài đặt Windows, không nói tới thanh địa chỉ trình duyệt', async () => {
    mockOpen.mockRejectedValue(deny());
    render(<CallPreJoin {...base} inAssistant />);
    const alert = (await screen.findAllByRole('alert'))[0]!;
    expect(alert.textContent).toContain('Cài đặt Windows');
    expect(alert.textContent).not.toContain('thanh địa chỉ');
  });

  it('thiếu camera nhưng có micro: vẫn vào với micro, camera bị tắt; báo rõ không tìm thấy camera', async () => {
    mockOpen.mockImplementation(async (options: { mic?: unknown }) => {
      if (options.mic) return new FakeStream([fakeTrack('audio')]);
      throw Object.assign(new Error('x'), { name: 'NotFoundError' });
    });
    const onConfirm = jest.fn();
    render(<CallPreJoin {...base} onConfirm={onConfirm} />);
    expect((await screen.findAllByRole('alert'))[0]!.textContent).toContain('Không tìm thấy camera');
    fireEvent.click(screen.getByRole('button', { name: 'Gọi video' }));
    expect(onConfirm).toHaveBeenCalledWith({ micOn: true, cameraOn: false });
  });

  it('thiết bị bị ứng dụng khác chiếm: nói rõ và có nút Thử lại', async () => {
    mockOpen.mockRejectedValue(Object.assign(new Error('x'), { name: 'NotReadableError' }));
    render(<CallPreJoin {...base} prefs={{ micOn: true, cameraOn: false }} />);
    expect((await screen.findAllByRole('alert'))[0]!.textContent).toContain('đang được ứng dụng khác sử dụng');
    expect(screen.getByRole('button', { name: 'Thử lại' })).toBeTruthy();
  });

  it('tắt/bật micro và camera trước khi vào, có thanh đo mic và nút thử loa', async () => {
    mockOpen.mockImplementation(async () => new FakeStream([fakeTrack('audio')]));
    const onConfirm = jest.fn();
    render(<CallPreJoin {...base} prefs={{ micOn: true, cameraOn: false }} intent={{ kind: 'start', conversationId: 'c', media: 'audio', title: 'Bình' }} onConfirm={onConfirm} />);
    await waitFor(() => expect(mockOpen).toHaveBeenCalled());
    expect(screen.getByRole('meter', { name: 'Mức âm thanh micro' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Thử loa' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Tắt micro' }));
    fireEvent.click(screen.getByRole('button', { name: 'Gọi thoại' }));
    expect(onConfirm).toHaveBeenCalledWith({ micOn: false, cameraOn: false });
  });

  it('cuộc gọi đến: nút là "Tham gia", tiêu đề nêu người gọi; Huỷ gọi onCancel', async () => {
    mockOpen.mockImplementation(async () => new FakeStream([fakeTrack('audio')]));
    const call = { callId: 'k', initiatorId: 'peer', media: 'audio' } as CallState;
    const onCancel = jest.fn();
    render(<CallPreJoin {...base} intent={{ kind: 'accept', call }} onCancel={onCancel} />);
    expect(screen.getByText('Bình đang gọi bạn')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Tham gia' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Huỷ' }));
    expect(onCancel).toHaveBeenCalled();
  });
});

describe('IncomingCallDialog', () => {
  const incoming = {
    call: { callId: 'k', initiatorId: 'peer', media: 'video', participants: [{ userId: 'peer' }, { userId: 'me' }, { userId: 'third' }] } as unknown as CallState,
    ringTimeoutMs: 45_000,
    receivedAt: 0,
    ringOn: 'all' as const,
  };
  it('hiện người gọi, loại cuộc gọi và số người; ba lối: nhận, từ chối, xem trước rồi nhận', () => {
    const onAccept = jest.fn();
    const onDecline = jest.fn();
    const onPreview = jest.fn();
    render(<IncomingCallDialog incoming={incoming} nameOf={nameOf} onAccept={onAccept} onDecline={onDecline} onPreview={onPreview} />);
    const dialog = screen.getByRole('alertdialog', { name: 'Cuộc gọi video đến từ Bình' });
    expect(dialog.textContent).toContain('nhóm (và 1 người khác)');
    fireEvent.click(within(dialog).getByRole('button', { name: /Nhận/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: /Từ chối/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: /Xem trước/ }));
    expect([onAccept, onDecline, onPreview].map((fn) => fn.mock.calls.length)).toEqual([1, 1, 1]);
  });
});

describe('CallButtons', () => {
  const conversation = (over: Partial<ChatConversationView> = {}) => ({ id: 'conv', kind: 'direct', memberCount: 2, ...over }) as ChatConversationView;
  it('không hiện ở cuộc chung toàn công ty, và khi tính năng chưa bật', () => {
    mockUseCall.mockReturnValue({ snapshot: { enabled: true, phase: 'idle', incoming: null, maxParticipants: 50 }, controller: {} });
    const { container, rerender } = render(<CallButtons conversation={conversation({ kind: 'company' })} title="Công ty" />);
    expect(container.textContent).toBe('');
    mockUseCall.mockReturnValue({ snapshot: { enabled: false, phase: 'idle', incoming: null, maxParticipants: 50 }, controller: {} });
    rerender(<CallButtons conversation={conversation()} title="Bình" />);
    expect(screen.queryByRole('button', { name: 'Gọi thoại' })).toBeNull();
  });

  it('bấm gọi chỉ mở màn xem trước đúng loại; nhóm quá đông hoặc đang trong cuộc gọi thì khoá', () => {
    const beginStart = jest.fn();
    mockUseCall.mockReturnValue({ snapshot: { enabled: true, phase: 'idle', incoming: null, maxParticipants: 5 }, controller: { beginStart } });
    const { rerender } = render(<CallButtons conversation={conversation()} title="Bình" />);
    fireEvent.click(screen.getByRole('button', { name: 'Gọi video' }));
    expect(beginStart).toHaveBeenCalledWith('conv', 'video', 'Bình');
    rerender(<CallButtons conversation={conversation({ kind: 'group', memberCount: 9 })} title="Nhóm" />);
    expect((screen.getByRole('button', { name: 'Gọi thoại' }) as HTMLButtonElement).disabled).toBe(true);
    mockUseCall.mockReturnValue({ snapshot: { enabled: true, phase: 'in-call', incoming: null, maxParticipants: 50 }, controller: { beginStart } });
    rerender(<CallButtons conversation={conversation()} title="Bình" />);
    expect((screen.getByRole('button', { name: 'Gọi video' }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('CallWindow', () => {
  const call: CallState = {
    callId: 'k',
    conversationId: 'conv',
    media: 'video',
    initiatorId: 'me',
    hostId: 'me',
    mode: 'room',
    status: 'active',
    participants: [
      { userId: 'me', status: 'joined' },
      { userId: 'peer', status: 'joined' },
      { userId: 'third', status: 'invited' },
    ],
    maxParticipants: 50,
    startedAt: '2026-12-05T03:00:00.000Z',
    answeredAt: '2026-12-05T03:00:05.000Z',
  };
  const view = (identity: string, over = {}) => ({ identity, name: identity, isLocal: identity === 'me', speaking: false, micOn: true, cameraOn: false, screenOn: false, ...over });
  const snapshot = (over: Partial<CallSnapshot> = {}): CallSnapshot =>
    ({
      enabled: true,
      maxParticipants: 50,
      me: 'me',
      phase: 'in-call',
      call,
      incoming: null,
      preview: null,
      prefs: { micOn: true, cameraOn: false },
      devices: NO_DEVICES,
      error: null,
      notice: null,
      ended: null,
      connection: 'connected',
      participants: [view('me'), view('peer', { micOn: false })],
      activeSpeakers: [],
      micOn: true,
      cameraOn: false,
      screenOn: false,
      layout: 'grid',
      pinned: null,
      chat: [],
      chatFiles: {},
      unreadChat: 0,
      isHost: true,
      nameOf,
      recordingSupported: true,
      recording: { status: 'idle', startedAt: null },
      recordingSave: null,
      recordingBy: [],
      ...over,
    }) as CallSnapshot;
  const controller = () =>
    ({
      toggleMic: jest.fn(),
      toggleCamera: jest.fn(),
      toggleScreen: jest.fn(),
      hangup: jest.fn(),
      endForAll: jest.fn(),
      moderate: jest.fn(),
      setLayout: jest.fn(),
      pin: jest.fn(),
      setChatOpen: jest.fn(),
      sendChat: jest.fn(),
      sendFiles: jest.fn(),
      fileUrl: jest.fn((id: string) => `blob:test/${id}`),
      addPeople: jest.fn(),
      switchDevice: jest.fn(),
      startRecording: jest.fn(),
      stopRecording: jest.fn(),
    }) as unknown as CallController & Record<string, jest.Mock>;

  beforeEach(() => {
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getDisplayMedia: jest.fn(), getUserMedia: jest.fn(), enumerateDevices: jest.fn(async () => []) } });
  });

  it('vẽ mọi người kể cả người đang được gọi; các nút điều khiển gọi đúng thao tác', () => {
    const c = controller();
    render(<CallWindow snapshot={snapshot()} controller={c} />);
    expect(screen.getByTestId('tile-me')).toBeTruthy();
    expect(screen.getByTestId('tile-peer')).toBeTruthy();
    expect(screen.getByText(/Chi · Đang gọi/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Tắt micro' }));
    fireEvent.click(screen.getByRole('button', { name: 'Bật camera' }));
    fireEvent.click(screen.getByRole('button', { name: 'Chia sẻ màn hình' }));
    fireEvent.click(screen.getByRole('button', { name: 'Rời cuộc gọi' }));
    expect(['toggleMic', 'toggleCamera', 'toggleScreen', 'hangup'].map((name) => c[name]!.mock.calls.length)).toEqual([1, 1, 1, 1]);
  });

  it('nút Toàn màn hình: có khi trình duyệt hỗ trợ, bấm thì vào toàn màn hình, đang toàn màn hình thì thành Thoát; không hỗ trợ thì ẩn', async () => {
    const c = controller();
    const { unmount } = render(<CallWindow snapshot={snapshot()} controller={c} />);
    expect(screen.queryByRole('button', { name: 'Toàn màn hình' })).toBeNull();
    unmount();

    let element: Element | null = null;
    const request = jest.fn(async () => {
      element = document.documentElement;
      document.dispatchEvent(new Event('fullscreenchange'));
    });
    const exit = jest.fn(async () => {
      element = null;
      document.dispatchEvent(new Event('fullscreenchange'));
    });
    Object.defineProperty(document, 'fullscreenEnabled', { configurable: true, get: () => true });
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => element });
    Object.defineProperty(document, 'exitFullscreen', { configurable: true, value: exit });
    Object.defineProperty(document.documentElement, 'requestFullscreen', { configurable: true, value: request });
    try {
      render(<CallWindow snapshot={snapshot()} controller={c} />);
      fireEvent.click(screen.getByRole('button', { name: 'Toàn màn hình' }));
      expect(request).toHaveBeenCalledTimes(1);
      await waitFor(() => expect(screen.getByRole('button', { name: 'Thoát toàn màn hình' })).toBeTruthy());
      fireEvent.click(screen.getByRole('button', { name: 'Thoát toàn màn hình' }));
      expect(exit).toHaveBeenCalledTimes(1);
      await waitFor(() => expect(screen.getByRole('button', { name: 'Toàn màn hình' })).toBeTruthy());
    } finally {
      for (const key of ['fullscreenEnabled', 'fullscreenElement', 'exitFullscreen']) delete (document as unknown as Record<string, unknown>)[key];
      delete (document.documentElement as unknown as Record<string, unknown>)['requestFullscreen'];
    }
  });

  it('nút Ghi âm: bấm là ghi; đang ghi thì thành Dừng ghi kèm đồng hồ (cả ở thanh thu nhỏ); không hỗ trợ / chờ lưu thì tắt', () => {
    const c = controller();
    const { rerender } = render(<CallWindow snapshot={snapshot()} controller={c} />);
    fireEvent.click(screen.getByRole('button', { name: 'Ghi âm' }));
    expect(c['startRecording']).toHaveBeenCalledTimes(1);
    rerender(<CallWindow snapshot={snapshot({ recording: { status: 'recording', startedAt: Date.now() - 65_000 } })} controller={c} />);
    const stop = screen.getByRole('button', { name: /^Dừng ghi âm \(01:0[56]\)$/ });
    expect(within(stop).getByRole('timer').textContent).toMatch(/^01:0[56]$/);
    fireEvent.click(stop);
    expect(c['stopRecording']).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Thu nhỏ cuộc gọi' }));
    expect(screen.getByRole('button', { name: /^Dừng ghi âm/ })).toBeTruthy();
    cleanup();
    render(<CallWindow snapshot={snapshot({ recordingSupported: false })} controller={c} />);
    expect((screen.getByRole('button', { name: 'Ghi âm' }) as HTMLButtonElement).disabled).toBe(true);
    cleanup();
    render(<CallWindow snapshot={snapshot({ recordingSave: { fileName: 'a.webm', durationMs: 1_000, size: 10, step: 'choose', busy: false } })} controller={c} />);
    expect(screen.getByRole('button', { name: 'Ghi âm' }).getAttribute('title')).toMatch(/lưu hoặc bỏ bản ghi âm trước/);
  });

  it('người khác đang ghi âm: mọi người trong cuộc thấy banner có tên người ghi; không ai ghi thì không có banner', () => {
    const c = controller();
    const { rerender } = render(<CallWindow snapshot={snapshot()} controller={c} />);
    expect(screen.queryByText(/đang ghi âm cuộc/)).toBeNull();
    rerender(<CallWindow snapshot={snapshot({ recordingBy: ['peer', 'third'] })} controller={c} />);
    expect(screen.getByRole('status').textContent).toMatch(/Bình, Chi đang ghi âm cuộc gọi này\./);
  });

  it('không còn tính năng giơ tay: không có nút Giơ tay/Hạ tay, không có biểu tượng bàn tay ở khung hình hay danh sách người tham gia', () => {
    const c = controller();
    render(<CallWindow snapshot={snapshot()} controller={c} />);
    expect(screen.queryByRole('button', { name: /giơ tay|hạ tay/i })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Người tham gia' }));
    expect(screen.queryByLabelText(/giơ tay/i)).toBeNull();
    expect(screen.queryByRole('img', { name: /giơ tay/i })).toBeNull();
    // Thanh thu nhỏ cũng không có.
    fireEvent.click(screen.getByRole('button', { name: 'Thu nhỏ cuộc gọi' }));
    expect(screen.queryByRole('button', { name: /giơ tay|hạ tay/i })).toBeNull();
  });

  it('chủ phòng thấy lệnh quản trị (tắt mic, chuyển quyền, mời ra, kết thúc cho tất cả); người thường thì không', () => {
    const c = controller();
    const { rerender } = render(<CallWindow snapshot={snapshot()} controller={c} />);
    fireEvent.click(screen.getByRole('button', { name: 'Người tham gia' }));
    fireEvent.click(screen.getByRole('button', { name: 'Tắt micro của Bình' }));
    expect(c['moderate']).toHaveBeenCalledWith('peer', 'mute');
    fireEvent.click(screen.getByRole('button', { name: /Mời .* ra khỏi phòng/ }));
    expect(c['moderate']).toHaveBeenCalledWith('peer', 'kick');
    fireEvent.click(screen.getByRole('button', { name: 'Kết thúc cho tất cả' }));
    expect(c['endForAll']).toHaveBeenCalled();
    rerender(<CallWindow snapshot={snapshot({ isHost: false })} controller={c} />);
    expect(screen.queryByRole('button', { name: /Mời .* ra khỏi phòng/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Kết thúc cho tất cả' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Mời thêm người' })).toBeNull();
  });

  it('chia sẻ màn hình của người khác thành khung chính; chế độ diễn giả và ghim', () => {
    const c = controller();
    render(<CallWindow snapshot={snapshot({ participants: [view('me'), view('peer', { screenOn: true, screenTrack: { attach: jest.fn(() => document.createElement('video')), detach: jest.fn() } })] })} controller={c} />);
    expect(screen.getByTestId('tile-peer-screen')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Chuyển sang chế độ diễn giả' }));
    expect(c['setLayout']).toHaveBeenCalledWith('speaker');
  });

  it('chat trong cuộc gọi: nhấn Enter gửi đúng một tin, không lan phím ra ngoài và không rời cuộc gọi', () => {
    const c = controller();
    const outside = jest.fn();
    render(
      <div onKeyDown={outside}>
        <CallWindow snapshot={snapshot()} controller={c} />
      </div>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Chat trong cuộc gọi' }));
    const input = screen.getByLabelText('Tin nhắn trong cuộc gọi') as HTMLInputElement;
    expect(document.activeElement).toBe(input);
    fireEvent.change(input, { target: { value: 'Xin chào' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(c['sendChat']).toHaveBeenCalledTimes(1);
    expect(c['sendChat']).toHaveBeenCalledWith('Xin chào');
    expect(c['hangup']).not.toHaveBeenCalled();
    expect(outside).not.toHaveBeenCalled();
    expect(input.value).toBe('');
    // Ô trống hoặc đang gõ dở bộ gõ tiếng Việt thì Enter không gửi.
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.change(input, { target: { value: 'nguy' } });
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    expect(c['sendChat']).toHaveBeenCalledTimes(1);
  });

  it('mọi nút điều khiển trong cuộc gọi có tooltip (title) nói rõ chức năng', () => {
    const c = controller();
    render(<CallWindow snapshot={snapshot()} controller={c} />);
    const bar = screen.getByRole('toolbar', { name: 'Điều khiển cuộc gọi' });
    const missing = within(bar)
      .getAllByRole('button')
      .filter((button) => !button.getAttribute('title'))
      .map((button) => button.getAttribute('aria-label'));
    expect(missing).toEqual([]);
    expect(within(bar).getByRole('button', { name: 'Rời cuộc gọi' }).getAttribute('title')).toBe('Rời cuộc gọi');
    expect(within(bar).getByRole('button', { name: 'Tắt micro' }).getAttribute('title')).toContain('Tắt micro');
  });

  it('chat trong cuộc gọi: gửi tin, hiện tin; báo số tin chưa đọc khi khung đóng', () => {
    const c = controller();
    render(<CallWindow snapshot={snapshot({ unreadChat: 2, chat: [{ id: '1', from: 'peer', text: 'Chào mọi người', at: 'now' }] })} controller={c} />);
    expect(screen.getByLabelText('2 tin chưa đọc')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Chat trong cuộc gọi' }));
    expect(screen.getByText('Chào mọi người')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Tin nhắn trong cuộc gọi'), { target: { value: 'Xin chào' } });
    fireEvent.click(screen.getByRole('button', { name: 'Gửi' }));
    expect(c['sendChat']).toHaveBeenCalledWith('Xin chào');
  });

  it('bên kia đã bấm Nhận mà chưa có tiếng: "Đang kết nối…" (không đếm giờ) và ô "Đang kết nối…" cho người chưa vào phòng; có tiếng thì đếm giờ', () => {
    const pair: CallState = {
      ...call,
      mode: 'pair',
      participants: [
        { userId: 'me', status: 'joined' },
        { userId: 'peer', status: 'joined' },
      ],
    };
    const ui = render(<CallWindow snapshot={snapshot({ call: pair, participants: [view('me')], talkStartedAt: null })} controller={controller()} />);
    expect(ui.getAllByText('Đang kết nối…').length).toBeGreaterThanOrEqual(1);
    expect(ui.getByText(/Bình · Đang kết nối…/)).toBeTruthy();
    ui.rerender(<CallWindow snapshot={snapshot({ call: pair, participants: [view('me'), view('peer')], talkStartedAt: Date.now() - 65_000 })} controller={controller()} />);
    expect(ui.queryByText('Đang kết nối…')).toBeNull();
    expect(ui.getByText('01:05')).toBeTruthy();
    // Người gọi, chưa ai bắt máy: "Đang đổ chuông".
    ui.rerender(<CallWindow snapshot={snapshot({ call: { ...pair, status: 'ringing', answeredAt: undefined }, participants: [view('me')], talkStartedAt: null })} controller={controller()} />);
    expect(ui.getByText('Đang đổ chuông')).toBeTruthy();
  });

  it('cuộc 1-1, người kia đã vào phòng mà chưa có tiếng thật: "Đang chờ tiếng…" (không đếm giờ, kể cả khi máy chủ đã có mốc); có tiếng thì đồng hồ từ lúc nghe', () => {
    const pair: CallState = { ...call, mode: 'pair', participants: [{ userId: 'me', status: 'joined' }, { userId: 'peer', status: 'joined' }] };
    const people = [view('me'), view('peer')];
    const ui = render(<CallWindow snapshot={snapshot({ call: pair, participants: people, talkStartedAt: Date.now() - 30_000, peerAudio: { status: 'waiting' } })} controller={controller()} />);
    expect(ui.getByText('Đang chờ tiếng')).toBeTruthy();
    expect(ui.queryByText('00:30')).toBeNull();
    expect(ui.queryByText(/Chưa nghe được tiếng/)).toBeNull();
    ui.rerender(<CallWindow snapshot={snapshot({ call: pair, participants: people, talkStartedAt: Date.now() - 30_000, peerAudio: { status: 'heard', since: Date.now() - 5_000 } })} controller={controller()} />);
    expect(ui.queryByText('Đang chờ tiếng')).toBeNull();
    expect(ui.getByText('00:05')).toBeTruthy();
  });

  it('cuộc 1-1, người kia vào phòng quá 10 giây chưa có micro: "Chưa nghe được tiếng của <tên>" kèm đồng hồ; thu nhỏ vẫn đếm', () => {
    const pair: CallState = { ...call, mode: 'pair', media: 'video', participants: [{ userId: 'me', status: 'joined' }, { userId: 'peer', status: 'joined' }] };
    const snap = snapshot({ call: pair, participants: [view('me'), view('peer')], talkStartedAt: null, peerAudio: { status: 'no_mic', since: Date.now() - 2_000, peerId: 'peer' } });
    const ui = render(<CallWindow snapshot={snap} controller={controller()} />);
    expect(ui.getByText('00:02')).toBeTruthy();
    expect(ui.getByText('Chưa nghe được tiếng của Bình')).toBeTruthy();
    fireEvent.click(ui.getByRole('button', { name: 'Thu nhỏ cuộc gọi' }));
    expect(ui.getByText('00:02')).toBeTruthy();
  });

  it('họp / gọi nhóm (peerAudio null): giữ cách cũ, đếm theo talkStartedAt, không có "Đang chờ tiếng…"', () => {
    const ui = render(<CallWindow snapshot={snapshot({ participants: [view('me'), view('peer'), view('third')], talkStartedAt: Date.now() - 65_000, peerAudio: null })} controller={controller()} />);
    expect(ui.getByText('01:05')).toBeTruthy();
    expect(ui.queryByText('Đang chờ tiếng')).toBeNull();
  });

  it('mất kết nối: hiện cảnh báo đang nối lại; thu nhỏ thành thanh nhỏ vẫn tắt mic/rời được', () => {
    const c = controller();
    render(<CallWindow snapshot={snapshot({ connection: 'reconnecting' })} controller={c} />);
    expect(screen.getByText(/Mất kết nối, đang kết nối lại…/)).toBeTruthy();
    expect(screen.getByText('Đang kết nối lại…')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Thu nhỏ cuộc gọi' }));
    expect(screen.getByRole('region', { name: 'Cuộc gọi đang diễn ra' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Rời cuộc gọi' }));
    expect(c['hangup']).toHaveBeenCalled();
    act(() => undefined);
  });
});

describe('CallErrorBoundary', () => {
  it('giao diện cuộc gọi vẽ lỗi: hiện lý do + Thử lại/Rời, không ném lỗi ra ngoài', () => {
    const { CallErrorBoundary } = jest.requireActual('./call-error-boundary') as typeof import('./call-error-boundary');
    const spy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    let broken = true;
    const Bomb = () => {
      if (broken) throw new Error('hỏng khi vẽ');
      return <div>cửa sổ cuộc gọi</div>;
    };
    const onLeave = jest.fn();
    render(
      <CallErrorBoundary onLeave={onLeave}>
        <Bomb />
      </CallErrorBoundary>,
    );
    expect(screen.getByText('Giao diện cuộc gọi gặp lỗi')).toBeTruthy();
    expect(screen.getByText('hỏng khi vẽ')).toBeTruthy();
    broken = false;
    fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
    expect(screen.getByText('cửa sổ cuộc gọi')).toBeTruthy();
    broken = true;
    cleanup();
    render(
      <CallErrorBoundary onLeave={onLeave}>
        <Bomb />
      </CallErrorBoundary>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Rời cuộc gọi' }));
    expect(onLeave).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });
});

describe('useRingback (nhạc chờ cho người gọi)', () => {
  it('chỉ phát khi đang chờ người kia bắt máy: tạo AudioContext, đóng khi tắt', () => {
    const closes = jest.fn(async () => undefined);
    const oscillators: unknown[] = [];
    class FakeContext {
      currentTime = 0;
      destination = {};
      resume = async () => undefined;
      close = closes;
      createGain() {
        return { gain: { value: 0, exponentialRampToValueAtTime: jest.fn(), setValueAtTime: jest.fn() }, connect: () => ({ connect: jest.fn() }) };
      }
      createOscillator() {
        const node = { frequency: { value: 0 }, connect: () => ({ connect: jest.fn() }), start: jest.fn(), stop: jest.fn() };
        oscillators.push(node);
        return node;
      }
    }
    (window as unknown as { AudioContext: unknown }).AudioContext = FakeContext;
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { useRingback } = require('./call-incoming') as typeof import('./call-incoming');
    const Probe = ({ active }: { active: boolean }) => {
      useRingback(active);
      return null;
    };
    const { rerender } = render(<Probe active={false} />);
    expect(oscillators).toHaveLength(0);
    rerender(<Probe active />);
    expect(oscillators).toHaveLength(2);
    rerender(<Probe active={false} />);
    expect(closes).toHaveBeenCalled();
    delete (window as unknown as { AudioContext?: unknown }).AudioContext;
  });
});
