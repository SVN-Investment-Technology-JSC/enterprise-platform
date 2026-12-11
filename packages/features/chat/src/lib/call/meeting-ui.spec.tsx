import type { CallState } from '@enterprise-platform/contracts-realtime';
import type { ChatMessageView } from '@enterprise-platform/contracts-chat';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MessageBubble } from '../message-bubble';
import { useMeetingOpener } from './call-button';
import type { CallController, CallSnapshot } from './call-controller';
import { NO_DEVICES } from './call-media';
import { CallPreJoin } from './call-prejoin';
import { CallWindow } from './call-window';
import type { Meeting } from './meeting-api';

const mockToast = { success: jest.fn(), error: jest.fn() };
jest.mock('@enterprise-platform/shared-ui', () => ({
  ...jest.requireActual('@enterprise-platform/shared-ui'),
  toast: Object.assign(jest.fn(), { success: (m: string) => mockToast.success(m), error: (m: string) => mockToast.error(m) }),
}));
const mockCopy = jest.fn();
jest.mock('../clipboard', () => ({ ...jest.requireActual('../clipboard'), copyText: (text: string) => mockCopy(text) }));
jest.mock('./call-media', () => ({
  ...jest.requireActual('./call-media'),
  openPreviewStream: jest.fn(async () => ({ getTracks: () => [], getAudioTracks: () => [], getVideoTracks: () => [] })),
  mediaSupported: () => true,
  listDevices: async () => ({ mics: [], cameras: [], speakers: [] }),
  watchLevel: () => () => undefined,
}));
jest.mock('../user-avatar', () => ({ UserAvatar: ({ name }: { name?: string }) => <span>{name}</span> }));
jest.mock('../people-directory', () => ({ usePeople: () => ({ people: [], byId: new Map() }) }));
jest.mock('../member-picker', () => ({ MemberPicker: () => <div>Chọn người</div> }));
const mockUseCall = jest.fn();
jest.mock('./call-context', () => ({ useCall: () => mockUseCall() }));

const nameOf = (id: string) => ({ me: 'Tôi', peer: 'Bình' })[id] ?? 'Người dùng';
const meeting: Meeting = { id: 'm1', code: 'k7m2x9qp4t', url: 'https://erp.svndts.com/meet/k7m2x9qp4t', title: 'Giao ban tuần', createdBy: 'peer' };

beforeEach(() => {
  mockToast.success.mockReset();
  mockToast.error.mockReset();
  mockCopy.mockReset().mockResolvedValue(true);
  Object.defineProperty(navigator, 'permissions', { configurable: true, value: { query: jest.fn(async () => ({ state: 'granted' })) } });
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getDisplayMedia: jest.fn(), getUserMedia: jest.fn(), enumerateDevices: jest.fn(async () => []) } });
});
afterEach(() => cleanup());

describe('màn xem trước của cuộc họp', () => {
  it('hiện tên cuộc họp, nút Tham gia; Huỷ thì đóng', async () => {
    const onCancel = jest.fn();
    const onConfirm = jest.fn();
    render(<CallPreJoin intent={{ kind: 'meeting', meeting }} prefs={{ micOn: true, cameraOn: false }} devices={NO_DEVICES} nameOf={nameOf} onConfirm={onConfirm} onCancel={onCancel} />);
    expect(screen.getByRole('dialog', { name: 'Xem trước trước khi vào cuộc họp' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Tham gia cuộc họp "Giao ban tuần"' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Huỷ' }));
    expect(onCancel).toHaveBeenCalled();
    await waitFor(() => expect((screen.getByRole('button', { name: 'Tham gia' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: 'Tham gia' }));
    await waitFor(() => expect(onConfirm).toHaveBeenCalledWith({ micOn: true, cameraOn: false }));
  });
});

describe('cửa sổ họp', () => {
  const call: CallState = {
    callId: 'k',
    conversationId: 'meeting:m1',
    media: 'video',
    initiatorId: 'peer',
    hostId: 'peer',
    mode: 'room',
    status: 'active',
    participants: [
      { userId: 'me', status: 'joined' },
      { userId: 'peer', status: 'joined' },
    ],
    maxParticipants: 25,
    startedAt: '2026-12-07T02:00:00.000Z',
  };
  const view = (identity: string) => ({ identity, name: identity, isLocal: identity === 'me', speaking: false, micOn: true, cameraOn: false, screenOn: false });
  const snapshot = (over: Partial<CallSnapshot> = {}): CallSnapshot =>
    ({
      enabled: true, maxParticipants: 25, me: 'me', phase: 'in-call', call, incoming: null, preview: null, prefs: { micOn: true, cameraOn: false }, devices: NO_DEVICES,
      error: null, notice: null, ended: null, connection: 'connected', participants: [view('me'), view('peer')], activeSpeakers: [], micOn: true, cameraOn: false,
      screenOn: false, layout: 'grid', pinned: null, chat: [], chatFiles: {}, unreadChat: 0, isHost: false, meeting, nameOf,
      recordingSupported: true, recording: { status: 'idle', startedAt: null }, recordingSave: null, recordingBy: [], ...over,
    }) as CallSnapshot;
  const controller = () =>
    ({ toggleMic: jest.fn(), toggleCamera: jest.fn(), toggleScreen: jest.fn(), hangup: jest.fn(), endForAll: jest.fn(), moderate: jest.fn(), setLayout: jest.fn(), pin: jest.fn(), setChatOpen: jest.fn(), sendChat: jest.fn(), sendFiles: jest.fn(), fileUrl: jest.fn(), addPeople: jest.fn(), switchDevice: jest.fn() }) as unknown as CallController & Record<string, jest.Mock>;

  it('đầu cửa sổ là tên cuộc họp; Sao chép link chép đúng link', async () => {
    render(<CallWindow snapshot={snapshot()} controller={controller()} standalone />);
    expect(screen.getByRole('dialog', { name: 'Giao ban tuần' })).toBeTruthy();
    expect(screen.getByText('Họp')).toBeTruthy();
    expect(screen.queryByText('Đang đổ chuông')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Sao chép link cuộc họp' }));
    await waitFor(() => expect(mockCopy).toHaveBeenCalledWith(meeting.url));
    await waitFor(() => expect(mockToast.success).toHaveBeenCalledWith('Đã sao chép link cuộc họp.'));
  });

  it('người vào bằng link (không phải chủ phòng) rời họp được, mời thêm người được, nhưng không có lệnh quản trị', () => {
    const c = controller();
    render(<CallWindow snapshot={snapshot({ isHost: false })} controller={c} standalone />);
    fireEvent.click(screen.getByRole('button', { name: 'Người tham gia' }));
    expect(screen.queryByRole('button', { name: /Tắt micro của/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Mời .* ra khỏi phòng/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Kết thúc cho tất cả' })).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Mời thêm người' }).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: 'Rời cuộc họp' }));
    expect(c['hangup']).toHaveBeenCalled();
  });

  it('chủ phòng: tắt mic, chuyển quyền, mời ra, kết thúc cho tất cả', () => {
    const c = controller();
    render(<CallWindow snapshot={snapshot({ isHost: true })} controller={c} standalone />);
    fireEvent.click(screen.getByRole('button', { name: 'Người tham gia' }));
    fireEvent.click(screen.getByRole('button', { name: 'Tắt micro của Bình' }));
    fireEvent.click(screen.getByRole('button', { name: 'Chuyển quyền chủ phòng cho Bình' }));
    fireEvent.click(screen.getByRole('button', { name: 'Mời Bình ra khỏi phòng' }));
    expect((c['moderate'] as unknown as jest.Mock).mock.calls).toEqual([['peer', 'mute'], ['peer', 'make-host'], ['peer', 'kick']]);
    fireEvent.click(screen.getByRole('button', { name: 'Kết thúc cho tất cả' }));
    expect(c['endForAll']).toHaveBeenCalled();
  });

  it('chat trong cuộc họp có nút riêng (không lưu lịch sử)', () => {
    render(<CallWindow snapshot={snapshot()} controller={controller()} standalone />);
    expect(screen.getByRole('button', { name: 'Chat trong cuộc họp' })).toBeTruthy();
  });
});

describe('mở link họp trong chat', () => {
  const Probe = ({ onResult }: { onResult: (value: ReturnType<typeof useMeetingOpener>) => void }) => {
    onResult(useMeetingOpener());
    return null;
  };

  it('trang phân hệ web: mở cửa sổ họp riêng qua launcher; trợ lý máy tính (không launcher): vào ngay trong khung', () => {
    const requestWindow = jest.fn();
    const beginMeeting = jest.fn();
    let opener: ReturnType<typeof useMeetingOpener> = null;
    mockUseCall.mockReturnValue({ snapshot: { enabled: true, phase: 'idle', incoming: null }, controller: { beginMeeting }, launcher: { requestWindow } });
    render(<Probe onResult={(value) => (opener = value)} />);
    opener!.open('k7m2x9qp4t');
    expect(requestWindow).toHaveBeenCalledWith({ kind: 'meeting', code: 'k7m2x9qp4t' });
    expect(beginMeeting).not.toHaveBeenCalled();
    mockUseCall.mockReturnValue({ snapshot: { enabled: true, phase: 'idle', incoming: null }, controller: { beginMeeting }, launcher: null });
    cleanup();
    render(<Probe onResult={(value) => (opener = value)} />);
    opener!.open('k7m2x9qp4t');
    expect(beginMeeting).toHaveBeenCalledWith('k7m2x9qp4t');
  });

  it('tính năng tắt hoặc trang không có cuộc gọi: không có bộ mở', () => {
    let opener: ReturnType<typeof useMeetingOpener> = {} as never;
    mockUseCall.mockReturnValue(null);
    render(<Probe onResult={(value) => (opener = value)} />);
    expect(opener).toBeNull();
    mockUseCall.mockReturnValue({ snapshot: { enabled: false } });
    cleanup();
    render(<Probe onResult={(value) => (opener = value)} />);
    expect(opener).toBeNull();
  });

  const message = (body: string) =>
    ({ id: 'msg1', conversationId: 'c', senderId: 'peer', body, mentions: [], reactions: [], attachments: [], isDeleted: false, isEdited: false, createdAt: '2026-12-06T02:00:00.000Z', updatedAt: '2026-12-06T02:00:00.000Z', replyTo: null, systemEvent: null }) as unknown as ChatMessageView;
  const bubble = (body: string) => (
    <MessageBubble message={message(body)} me="me" mine={false} first last showSender={false} nameOf={nameOf} onReply={jest.fn()} onEdit={jest.fn()} onRecall={jest.fn()} onReact={jest.fn()} />
  );

  it('link họp dán trong tin bấm được và mở cuộc họp (không mở thẻ trình duyệt mới); link thường giữ nguyên', () => {
    const requestWindow = jest.fn();
    mockUseCall.mockReturnValue({ snapshot: { enabled: true, phase: 'idle', incoming: null }, controller: {}, launcher: { requestWindow } });
    render(bubble(`Mời bạn họp:\n${meeting.url} và xem https://example.com/tai-lieu`));
    const link = screen.getByRole('link', { name: meeting.url });
    expect(link.getAttribute('href')).toBe(meeting.url);
    fireEvent.click(link);
    expect(requestWindow).toHaveBeenCalledWith({ kind: 'meeting', code: 'k7m2x9qp4t' });
    requestWindow.mockClear();
    fireEvent.click(screen.getByRole('link', { name: 'https://example.com/tai-lieu' }));
    expect(requestWindow).not.toHaveBeenCalled();
  });

  it('không có tính năng họp: link họp vẫn là link thường tới /meet/<mã> (mở thẻ mới)', () => {
    mockUseCall.mockReturnValue(null);
    render(bubble(meeting.url));
    const link = screen.getByRole('link', { name: meeting.url });
    expect(link.getAttribute('target')).toBe('_blank');
    expect(fireEvent.click(link)).toBe(true);
  });
});
