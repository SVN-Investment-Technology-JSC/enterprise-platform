import type { CallAck, CallStartResponse, CallState, CallTokenResponse } from '@enterprise-platform/contracts-realtime';
import type { CallParticipantView, CallRoom, CallRoomHandlers } from '@enterprise-platform/feature-chat/call-room';
import { handRaised, MEETING_RETRY_MS, MeetingRoomController, RAISE_HAND_MS, RAISE_HAND_TEXT, tileLabel } from './meeting-room-controller';

const ME = 'cccccccc-0000-4000-8000-00000000000a';
const STAFF = 'aaaaaaaa-0000-4000-8000-000000000001';
const TOKEN: CallTokenResponse = { url: 'wss://lk', token: 't', roomName: 'r', identity: ME, isHost: false };
const room = (over: Partial<CallState> = {}): CallState => ({
  callId: 'room-1',
  meeting: { id: 'm-room', code: '', title: 'Review tiến độ dự án kho', ownerId: STAFF },
  connectGuests: [ME],
  guests: { [ME]: 'Chị Lan' },
  media: 'video',
  initiatorId: STAFF,
  hostId: STAFF,
  mode: 'room',
  status: 'active',
  participants: [
    { userId: STAFF, status: 'joined' },
    { userId: ME, status: 'joined' },
  ],
  maxParticipants: 25,
  startedAt: '2026-12-26T07:00:00.000Z',
  ...over,
});

function setup() {
  let now = 1_800_000_000_000;
  const timers: { fn: () => void; at: number; off: boolean }[] = [];
  let handlers: CallRoomHandlers | null = null;
  const people: CallParticipantView[] = [];
  const lk: CallRoom = {
    connect: jest.fn(async () => undefined),
    disconnect: jest.fn(),
    setMic: jest.fn(async () => undefined),
    setCamera: jest.fn(async () => undefined),
    setScreenShare: jest.fn(async () => true),
    switchDevice: jest.fn(async () => undefined),
    sendChat: jest.fn(async () => undefined),
    sendFile: jest.fn(async () => undefined),
    audioTracks: () => [],
    participants: () => people,
    activeSpeakers: () => [],
    micEnabled: true,
    cameraEnabled: false,
    screenEnabled: false,
  };
  const api = {
    join: jest.fn(async (_id: string): Promise<CallStartResponse> => ({ ok: true, call: room(), token: TOKEN })),
    heartbeat: jest.fn(async (_callId: string): Promise<CallAck> => ({ ok: true, call: room() })),
    leave: jest.fn(async (_callId: string) => undefined),
    token: jest.fn(async (_callId: string) => TOKEN),
    leaveOnUnload: jest.fn((_callId: string) => undefined),
  };
  const controller = new MeetingRoomController({
    api,
    createRoom: (h) => {
      handlers = h;
      return lk;
    },
    defaults: { micOn: false, cameraOn: true },
    now: () => now,
    setTimer: (fn, ms) => {
      const timer = { fn, at: now + ms, off: false };
      timers.push(timer);
      return () => {
        timer.off = true;
      };
    },
    newId: () => 'msg-1',
  });
  const advance = async (ms: number) => {
    const goal = now + ms;
    for (;;) {
      const due = timers.filter((t) => !t.off && t.at <= goal).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      now = due.at;
      due.off = true;
      due.fn();
      await Promise.resolve();
      await Promise.resolve();
    }
    now = goal;
  };
  return { controller, api, lk, people, advance, handlers: () => handlers, now: () => now };
}

describe('Phòng họp của khách (mẫu màn 14)', () => {
  it('vào phòng: thẻ LiveKit một lượt, micro/camera theo cài đặt của khách', async () => {
    const s = setup();
    await s.controller.join('m1');
    expect(s.api.join).toHaveBeenCalledWith('m1');
    expect(s.lk.connect).toHaveBeenCalledWith('wss://lk', 't', { micOn: false, cameraOn: true });
    expect(s.controller.getSnapshot().phase).toBe('in-room');
    expect(s.controller.me).toBe(ME);
  });

  it('phòng chưa có nhân viên: "Đang chờ nhân viên vào phòng…" rồi tự thử lại sau 5 giây', async () => {
    const s = setup();
    s.api.join.mockResolvedValueOnce({ ok: false, error: 'not_started', message: 'Cuộc họp chưa bắt đầu.' });
    await s.controller.join('m1');
    expect(s.controller.getSnapshot()).toMatchObject({ phase: 'waiting', notice: 'Đang chờ nhân viên vào phòng…' });
    expect(s.lk.connect).not.toHaveBeenCalled();
    await s.advance(MEETING_RETRY_MS);
    await Promise.resolve();
    expect(s.api.join).toHaveBeenCalledTimes(2);
    expect(s.controller.getSnapshot().phase).toBe('in-room');
  });

  it('thôi chờ: không thử lại nữa', async () => {
    const s = setup();
    s.api.join.mockResolvedValueOnce({ ok: false, error: 'not_started', message: '' });
    await s.controller.join('m1');
    s.controller.stopWaiting();
    await s.advance(MEETING_RETRY_MS * 3);
    expect(s.api.join).toHaveBeenCalledTimes(1);
    expect(s.controller.getSnapshot().phase).toBe('left');
  });

  it('không có quyền / cuộc họp không còn: báo lỗi, không vào phòng', async () => {
    const s = setup();
    s.api.join.mockResolvedValueOnce({ ok: false, error: 'not_found', message: 'Cuộc họp không tồn tại hoặc bạn không có quyền.' });
    await s.controller.join('m1');
    expect(s.controller.getSnapshot()).toMatchObject({ phase: 'left', error: 'Cuộc họp không tồn tại hoặc bạn không có quyền.' });
  });

  it('giơ tay: gửi tin "✋ Giơ tay phát biểu" cho cả phòng, ô của mình có dấu ✋ trong 2 phút; bấm lại thì bỏ', async () => {
    const s = setup();
    await s.controller.join('m1');
    await s.controller.raiseHand();
    expect(s.lk.sendChat).toHaveBeenCalledWith(expect.objectContaining({ text: RAISE_HAND_TEXT, from: ME }));
    expect(handRaised(s.controller.getSnapshot(), ME, s.now())).toBe(true);
    expect(handRaised(s.controller.getSnapshot(), ME, s.now() + RAISE_HAND_MS + 1)).toBe(false);
    await s.controller.raiseHand();
    expect(handRaised(s.controller.getSnapshot(), ME, s.now())).toBe(false);
  });

  it('tin trò chuyện của người khác: đếm chưa xem khi khung đóng; mở khung thì về 0; nhân viên giơ tay hiện dấu ✋', async () => {
    const s = setup();
    await s.controller.join('m1');
    s.handlers()?.onChat({ id: 'x', from: STAFF, text: 'Chào chị', at: '2026-12-26T07:01:00.000Z' });
    s.handlers()?.onChat({ id: 'y', from: STAFF, text: RAISE_HAND_TEXT, at: '2026-12-26T07:01:05.000Z' });
    expect(s.controller.getSnapshot().unread).toBe(2);
    expect(handRaised(s.controller.getSnapshot(), STAFF, s.now())).toBe(true);
    s.controller.toggleChat();
    expect(s.controller.getSnapshot()).toMatchObject({ chatOpen: true, unread: 0 });
    await s.controller.sendChat('  Em chào anh  ');
    expect(s.controller.getSnapshot().messages.map((m) => m.text)).toEqual(['Chào chị', RAISE_HAND_TEXT, 'Em chào anh']);
  });

  it('chia sẻ màn hình qua phòng LiveKit; nhịp tim báo phòng đã đóng thì rời', async () => {
    const s = setup();
    await s.controller.join('m1');
    await s.controller.toggleScreen();
    expect(s.lk.setScreenShare).toHaveBeenCalledWith(true);
    expect(s.controller.getSnapshot().screenOn).toBe(true);
    s.api.heartbeat.mockResolvedValueOnce({ ok: true, call: room({ status: 'ended' }) });
    await s.advance(20_000);
    await Promise.resolve();
    expect(s.api.heartbeat).toHaveBeenCalledWith('room-1');
    expect(s.controller.getSnapshot()).toMatchObject({ phase: 'left', notice: 'Cuộc họp đã kết thúc.' });
    expect(s.lk.disconnect).toHaveBeenCalled();
  });

  it('rời phòng: báo máy chủ (end), đóng trang thì sendBeacon', async () => {
    const s = setup();
    await s.controller.join('m1');
    s.controller.onUnload();
    expect(s.api.leaveOnUnload).toHaveBeenCalledWith('room-1');
    await s.controller.leave();
    expect(s.api.leave).toHaveBeenCalledWith('room-1');
    expect(s.controller.getSnapshot().phase).toBe('left');
  });

  it('nhãn ô như mẫu: "Bạn", "Lan (đang nói)"', () => {
    expect(tileLabel({ isLocal: true, name: 'Chị Lan', identity: ME, speaking: false })).toBe('Bạn');
    expect(tileLabel({ isLocal: false, name: 'Lan', identity: STAFF, speaking: true })).toBe('Lan (đang nói)');
    expect(tileLabel({ isLocal: false, name: '', identity: STAFF, speaking: false }, { [STAFF]: 'Tuấn' })).toBe('Tuấn');
  });
});
