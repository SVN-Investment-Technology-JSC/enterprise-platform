import type { CallAcceptResponse, CallAck, CallDeclineResponse, CallIncoming, CallMedia, CallStartResponse, CallState, CallTokenResponse } from '@enterprise-platform/contracts-realtime';
import type { CallParticipantView, CallRoom, CallRoomHandlers } from '@enterprise-platform/feature-chat/call-room';
import { CONNECT_GIVEUP_MS } from '@enterprise-platform/feature-chat/call-join';
import { PEER_NO_MIC_MS } from '@enterprise-platform/feature-chat/call-peer-audio';
import type { CustomerCallApi } from './customer-call-api';
import { callInitials, callPeerTitle, callQualityText, CustomerCallController, customerEndedText, ENDED_SCREEN_MS, networkLabel } from './customer-call-controller';

const ME = 'cccccccc-0000-4000-8000-00000000000a';
const STAFF = 'aaaaaaaa-0000-4000-8000-000000000001';
const CONV = '11111111-1111-4111-8111-111111111111';
const OTHER = 'cccccccc-0000-4000-8000-00000000000b';
const TOKEN: CallTokenResponse = { url: 'wss://lk', token: 't', roomName: 'r', identity: ME, isHost: false };

const BASE_CONNECT: NonNullable<CallState['connect']> = { conversationId: CONV, customerId: ME, customerName: 'Khách', staffName: 'Lan', callerType: 'staff', tenantCode: 'savina', businessName: 'SAVINA' };
const call = (over: Partial<CallState> = {}): CallState => ({
  callId: 'call-1',
  connect: BASE_CONNECT,
  media: 'audio',
  initiatorId: STAFF,
  hostId: STAFF,
  mode: 'pair',
  status: 'ringing',
  participants: [
    { userId: STAFF, status: 'joined' },
    { userId: ME, status: 'invited' },
  ],
  maxParticipants: 2,
  startedAt: '2026-12-18T01:00:00.000Z',
  ...over,
});

function setup() {
  let now = 1_800_000_000_000;
  const marks: { stage: string; detail?: string }[] = [];
  const timers: { fn: () => void; at: number; off: boolean }[] = [];
  let handlers: CallRoomHandlers | null = null;
  const people: CallParticipantView[] = [];
  const room: CallRoom = {
    connect: jest.fn(async () => undefined),
    disconnect: jest.fn(),
    setMic: jest.fn(async () => undefined),
    setCamera: jest.fn(async () => undefined),
    setScreenShare: jest.fn(async () => false),
    switchDevice: jest.fn(async () => undefined),
    sendChat: jest.fn(async () => undefined),
    sendFile: jest.fn(async () => undefined),
    audioTracks: () => [],
    participants: () => people,
    activeSpeakers: () => [],
    micEnabled: true,
    cameraEnabled: false,
    screenEnabled: false,
    startAudio: jest.fn(async () => undefined),
  };
  const api: jest.Mocked<CustomerCallApi> = {
    config: jest.fn(async () => ({ enabled: true, maxParticipants: 2 })),
    start: jest.fn(async (_conversationId: string, _media: CallMedia): Promise<CallStartResponse> => ({ ok: true as const, call: call({ initiatorId: ME, hostId: ME, connect: { ...BASE_CONNECT, callerType: 'customer', staffName: null }, participants: [{ userId: ME, status: 'joined' }] }), token: TOKEN })),
    accept: jest.fn(async (_callId: string): Promise<CallAcceptResponse> => ({ ok: true as const, call: call({ status: 'active', answeredAt: '2026-12-18T01:00:05.000Z', participants: [{ userId: STAFF, status: 'joined' }, { userId: ME, status: 'joined' }] }), token: TOKEN })),
    decline: jest.fn(async (_callId: string): Promise<CallDeclineResponse> => ({ ok: true as const })),
    end: jest.fn(async (_callId: string): Promise<CallDeclineResponse> => ({ ok: true as const })),
    heartbeat: jest.fn(async (_callId: string): Promise<CallAck> => ({ ok: false, error: 'unavailable', message: '' })),
    token: jest.fn(async (_callId: string) => TOKEN),
    ringing: jest.fn(async (): Promise<readonly CallIncoming[]> => []),
    endOnUnload: jest.fn((_callId: string) => undefined),
    add: jest.fn(async (_callId: string, _people: { userIds?: readonly string[]; customerIds?: readonly string[] }): Promise<CallAck> => ({
      ok: true,
      call: call({ status: 'active', mode: 'room', connect: { ...BASE_CONNECT, group: true }, participants: [{ userId: STAFF, status: 'joined' }, { userId: ME, status: 'joined' }, { userId: OTHER, status: 'invited' }] }),
    })),
  };
  const controller = new CustomerCallController({
    me: ME,
    api,
    createRoom: (h) => {
      handlers = h;
      return room;
    },
    now: () => now,
    telemetry: { mark: (_callId, stage, detail) => void marks.push({ stage, ...(detail ? { detail } : {}) }), flush: () => undefined },
    setTimer: (fn, ms) => {
      const timer = { fn, at: now + ms, off: false };
      timers.push(timer);
      return () => {
        timer.off = true;
      };
    },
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
    }
    now = goal;
  };
  return { controller, api, room, people, advance, marks, handlers: () => handlers };
}

const ME_VIEW: CallParticipantView = { identity: ME, name: 'Tôi', isLocal: true, speaking: false, micOn: true, cameraOn: false, screenOn: false, audioPublished: true, audioReceived: false };
const staffView = (over: Partial<CallParticipantView> = {}): CallParticipantView => ({
  identity: STAFF,
  name: 'Lan',
  isLocal: false,
  speaking: false,
  micOn: true,
  cameraOn: false,
  screenOn: false,
  audioPublished: true,
  audioReceived: true,
  audioHeard: false,
  ...over,
});

/** Nghe cuộc gọi đến (1-1) rồi đặt người trong phòng. */
async function answer(s: ReturnType<typeof setup>, people: CallParticipantView[] = []) {
  s.people.splice(0, s.people.length, ...people);
  s.controller.onIncoming({ call: call(), ringTimeoutMs: 45_000, ringOn: 'all' });
  await s.controller.accept();
}

const change = (s: ReturnType<typeof setup>, people: CallParticipantView[]) => {
  s.people.splice(0, s.people.length, ...people);
  s.handlers()?.onChange();
};

describe('Gọi với khách ngang bằng gọi nội bộ (dùng chung code)', () => {
  it('mốc đo đạc như nội bộ: incoming_shown → answer_tapped → accept_ok → token_ok → room_connecting → room_connected; micro, remote_mic, remote_audio heard, audio_heard', async () => {
    const s = setup();
    await answer(s, [ME_VIEW, staffView({ audioHeard: false })]);
    s.handlers()?.onLocalMic?.({ stage: 'opening' });
    s.handlers()?.onLocalMic?.({ stage: 'published', ms: 300 });
    change(s, [ME_VIEW, staffView({ audioHeard: true })]);
    expect(s.marks).toEqual([
      { stage: 'incoming_shown', detail: 'ring:all' },
      { stage: 'answer_tapped' },
      { stage: 'accept_ok', detail: 'rest' },
      { stage: 'token_ok' },
      { stage: 'room_connecting' },
      { stage: 'room_connected' },
      { stage: 'remote_audio', detail: 'heard' },
      { stage: 'remote_mic', detail: 'ms=0' },
      { stage: 'mic_opening' },
      { stage: 'mic_published', detail: 'ms=300' },
      { stage: 'audio_heard' },
    ]);
  });

  it('cuộc 1-1: "Đang chờ tiếng…" (peerAudio waiting) tới khi có tiếng thật; có tiếng thì đếm từ lúc nghe; người kia 10 giây chưa có micro thì no_mic', async () => {
    const s = setup();
    await answer(s, [ME_VIEW, staffView({ audioHeard: false })]);
    expect(s.controller.getSnapshot()).toMatchObject({ phase: 'active', peerAudio: { status: 'waiting' } });
    await s.advance(2_000);
    change(s, [ME_VIEW, staffView({ audioHeard: true })]);
    expect(s.controller.getSnapshot().peerAudio).toEqual({ status: 'heard', since: expect.any(Number) });

    const t = setup();
    await answer(t, [ME_VIEW, staffView({ micOn: false, audioPublished: false, audioReceived: false })]);
    expect(t.controller.getSnapshot().peerAudio).toEqual({ status: 'waiting' });
    await t.advance(PEER_NO_MIC_MS + 100);
    expect(t.controller.getSnapshot().peerAudio).toMatchObject({ status: 'no_mic', peerId: STAFF });
    // Nhánh "không micro" của remote_audio (3 giây) giữ như nội bộ.
    expect(t.marks.filter((m) => m.stage === 'remote_audio')).toEqual([{ stage: 'remote_audio', detail: 'no_mic' }]);
  });

  it('cuộc nhóm: không peerAudio, không mốc micro/tiếng mới (như họp nhóm nội bộ)', async () => {
    const s = setup();
    await answer(s, [ME_VIEW, staffView({ audioHeard: true })]);
    s.controller.applyState(call({ status: 'active', mode: 'room', connect: { ...BASE_CONNECT, group: true }, participants: [{ userId: STAFF, status: 'joined' }, { userId: ME, status: 'joined' }, { userId: OTHER, status: 'joined' }] }));
    expect(s.controller.getSnapshot().peerAudio).toBeNull();
  });

  it('nhận máy mà 30 giây vẫn chưa có tiếng: "Không kết nối được", báo máy chủ rời (join_timeout như nội bộ); có tiếng trước hạn thì thôi', async () => {
    const s = setup();
    await answer(s, [ME_VIEW]);
    await s.advance(CONNECT_GIVEUP_MS - 1);
    expect(s.controller.getSnapshot().phase).toBe('active');
    await s.advance(1);
    expect(s.controller.getSnapshot()).toMatchObject({ phase: 'ended', endedText: 'Không kết nối được' });
    expect(s.api.end).toHaveBeenCalledWith('call-1');
    expect(s.marks.at(-1)).toEqual({ stage: 'ended_local', detail: 'no_media' });

    const t = setup();
    await answer(t, [ME_VIEW]);
    await t.advance(5_000);
    change(t, [ME_VIEW, staffView({ audioHeard: true })]);
    await t.advance(CONNECT_GIVEUP_MS);
    expect(t.controller.getSnapshot().phase).toBe('active');
  });

  it('nhận máy bị 409 (đã nhận ở thiết bị khác): nói rõ, không vào phòng, không gửi end', async () => {
    const s = setup();
    s.api.accept.mockResolvedValueOnce({ ok: false, error: 'answered_elsewhere', message: 'x' } as never);
    s.controller.onIncoming({ call: call(), ringTimeoutMs: 45_000, ringOn: 'all' });
    await s.controller.accept();
    expect(s.controller.getSnapshot()).toMatchObject({ phase: 'ended', endedText: 'Bạn đã nhận cuộc gọi này ở một thiết bị khác.' });
    expect(s.room.connect).not.toHaveBeenCalled();
    expect(s.api.end).not.toHaveBeenCalled();
  });

  it('nối phòng lần đầu hỏng: thử lại với thẻ mới (như nội bộ), ghi mốc connect_retry; xin thẻ bị 409 thì thôi, không gửi end', async () => {
    const s = setup();
    (s.room.connect as jest.Mock).mockRejectedValueOnce(new Error('ws closed'));
    await answer(s, [ME_VIEW, staffView({ audioHeard: true })]);
    expect(s.room.connect).toHaveBeenCalledTimes(2);
    expect(s.api.token).toHaveBeenCalledTimes(1);
    expect(s.controller.getSnapshot().phase).toBe('active');
    expect(s.marks.map((m) => m.stage)).toEqual(expect.arrayContaining(['connect_retry', 'room_connected']));

    const t = setup();
    (t.room.connect as jest.Mock).mockRejectedValueOnce(new Error('ws closed'));
    t.api.token.mockRejectedValueOnce(Object.assign(new Error('409'), { status: 409 }));
    await answer(t, [ME_VIEW]);
    expect(t.controller.getSnapshot()).toMatchObject({ phase: 'ended', endedText: 'Bạn đã nhận cuộc gọi này ở một thiết bị khác.' });
    expect(t.api.end).not.toHaveBeenCalled();
  });

  it('chọn thiết bị như nội bộ: đổi ngay trong phòng, nhớ trên máy, cuộc sau vào phòng bằng thiết bị đã chọn; "mặc định" thì không gọi phòng', async () => {
    window.localStorage.clear();
    const s = setup();
    await answer(s, [ME_VIEW, staffView({ audioHeard: true })]);
    await s.controller.switchDevice('audioinput', 'mic-2');
    expect(s.room.switchDevice).toHaveBeenCalledWith('audioinput', 'mic-2');
    expect(s.controller.getSnapshot().deviceIds).toEqual({ micId: 'mic-2' });
    (s.room.switchDevice as jest.Mock).mockClear();
    await s.controller.switchDevice('audiooutput', '');
    expect(s.room.switchDevice).not.toHaveBeenCalled();
    await s.controller.hangup();

    const t = setup();
    t.controller.onIncoming({ call: call({ callId: 'call-2' }), ringTimeoutMs: 45_000, ringOn: 'all' });
    expect(t.controller.getSnapshot().deviceIds).toEqual({ micId: 'mic-2' });
    t.api.accept.mockResolvedValueOnce({ ok: true, call: call({ callId: 'call-2', status: 'active', answeredAt: '2026-12-18T01:00:05.000Z', participants: [{ userId: STAFF, status: 'joined' }, { userId: ME, status: 'joined' }] }), token: TOKEN });
    await t.controller.accept();
    expect(t.room.connect).toHaveBeenCalledWith('wss://lk', 't', { micOn: true, cameraOn: false, micId: 'mic-2' }, { watchAudio: true });
    // Đổi micro bị lỗi: báo, không ném.
    (t.room.switchDevice as jest.Mock).mockRejectedValueOnce(new Error('busy'));
    await t.controller.switchDevice('audioinput', 'mic-3');
    expect(t.controller.getSnapshot().error).toBe('Không đổi được micro.');
    window.localStorage.clear();
  });

  it('chia sẻ màn hình như nội bộ: qua phòng dùng chung (setScreenShare), bấm Huỷ thì báo nhẹ; chưa vào cuộc thì không làm gì', async () => {
    const s = setup();
    s.controller.onIncoming({ call: call(), ringTimeoutMs: 45_000, ringOn: 'all' });
    await s.controller.toggleScreen();
    expect(s.room.setScreenShare).not.toHaveBeenCalled();
    await s.controller.accept();
    const room = s.room as { -readonly [K in keyof typeof s.room]: (typeof s.room)[K] };
    (s.room.setScreenShare as jest.Mock).mockImplementationOnce(async (on: boolean) => ((room.screenEnabled = on), true));
    await s.controller.toggleScreen();
    expect(s.room.setScreenShare).toHaveBeenLastCalledWith(true);
    expect(s.controller.getSnapshot().screenOn).toBe(true);
    (s.room.setScreenShare as jest.Mock).mockImplementationOnce(async (on: boolean) => ((room.screenEnabled = on), true));
    await s.controller.toggleScreen();
    expect(s.room.setScreenShare).toHaveBeenLastCalledWith(false);
    expect(s.controller.getSnapshot().screenOn).toBe(false);
    // Bấm Huỷ ở hộp chọn màn hình.
    (s.room.setScreenShare as jest.Mock).mockResolvedValueOnce(false);
    await s.controller.toggleScreen();
    expect(s.controller.getSnapshot()).toMatchObject({ screenOn: false, error: 'Chưa chia sẻ được màn hình (bạn có thể đã bấm Huỷ).' });
  });

  it('socket nối lại giữa cuộc (resync): nhịp tim ngay, áp trạng thái đã lỡ (bên kia đã cúp → màn kết thúc)', async () => {
    const s = setup();
    await answer(s, [ME_VIEW, staffView({ audioHeard: true })]);
    s.api.heartbeat.mockResolvedValueOnce({ ok: true, call: call({ status: 'ended', endReason: 'hangup', answeredAt: '2026-12-18T01:00:05.000Z', endedAt: '2026-12-18T01:01:05.000Z', participants: [{ userId: STAFF, status: 'left' }, { userId: ME, status: 'left' }] }) });
    await s.controller.resync();
    expect(s.api.heartbeat).toHaveBeenCalledWith('call-1');
    expect(s.controller.getSnapshot().phase).toBe('ended');
    // Không trong cuộc thì không gửi gì.
    s.api.heartbeat.mockClear();
    await setup().controller.resync();
    expect(s.api.heartbeat).not.toHaveBeenCalled();
  });

  it('mất phòng giữa cuộc: "Đang kết nối lại…", hỏi máy chủ rồi vào lại (không bỏ cuộc ngay), ghi mốc reconnecting/reconnected', async () => {
    const s = setup();
    await answer(s, [ME_VIEW, staffView({ audioHeard: true })]);
    const active = call({ status: 'active', answeredAt: '2026-12-18T01:00:05.000Z', participants: [{ userId: STAFF, status: 'joined' }, { userId: ME, status: 'joined' }] });
    s.api.heartbeat.mockResolvedValue({ ok: true, call: active });
    s.handlers()?.onDisconnected('lost');
    expect(s.controller.getSnapshot().connection).toBe('reconnecting');
    await new Promise((resolve) => setTimeout(resolve, 1_100));
    await Promise.resolve();
    expect(s.room.connect).toHaveBeenCalledTimes(2);
    expect(s.controller.getSnapshot()).toMatchObject({ phase: 'active', connection: 'connected' });
    expect(s.marks.filter((m) => m.stage === 'reconnecting' || m.stage === 'reconnected').map((m) => m.stage)).toEqual(['reconnecting', 'reconnected']);
  });
});

describe('Cuộc gọi của khách (cổng ERP Connect)', () => {
  it('cuộc gọi đến: đổ chuông, Nghe một lượt REST rồi vào phòng; trạng thái từ máy chủ đưa về "đang nói chuyện"', async () => {
    const s = setup();
    s.controller.onIncoming({ call: call(), ringTimeoutMs: 45_000, ringOn: 'all' });
    expect(s.controller.getSnapshot().phase).toBe('incoming');
    await s.controller.accept();
    expect(s.api.accept).toHaveBeenCalledWith('call-1');
    expect(s.room.connect).toHaveBeenCalledWith('wss://lk', 't', { micOn: true, cameraOn: false }, { watchAudio: true });
    expect(s.controller.getSnapshot().phase).toBe('active');
    expect(s.controller.getSnapshot().answeredAt).toBe(Date.parse('2026-12-18T01:00:05.000Z'));
  });

  it('nhận ở máy khác (mình không còn "invited") thì chỉ tắt chuông, không hiện "nhỡ"', () => {
    const s = setup();
    s.controller.onIncoming({ call: call(), ringTimeoutMs: 45_000, ringOn: 'all' });
    s.controller.applyState(call({ status: 'active', participants: [{ userId: STAFF, status: 'joined' }, { userId: ME, status: 'joined' }] }));
    expect(s.controller.getSnapshot().phase).toBe('idle');
    expect(s.controller.getSnapshot().endedText).toBeNull();
    // Tín hiệu muộn của cùng cuộc không bật lại chuông.
    s.controller.onIncoming({ call: call(), ringTimeoutMs: 30_000, ringOn: 'all' });
    expect(s.controller.getSnapshot().phase).toBe('idle');
  });

  it('hết chuông không nghe: màn "Cuộc gọi nhỡ" rồi tự đóng; tín hiệu đến muộn không bật lại chuông', async () => {
    const s = setup();
    s.controller.onIncoming({ call: call(), ringTimeoutMs: 45_000, ringOn: 'all' });
    s.controller.applyState(call({ status: 'ended', endReason: 'timeout', participants: [{ userId: STAFF, status: 'left' }, { userId: ME, status: 'missed' }] }));
    expect(s.controller.getSnapshot()).toMatchObject({ phase: 'ended', endedText: 'Cuộc gọi nhỡ' });
    await s.advance(ENDED_SCREEN_MS);
    expect(s.controller.getSnapshot().phase).toBe('idle');
    s.controller.onIncoming({ call: call(), ringTimeoutMs: 30_000, ringOn: 'all' });
    expect(s.controller.getSnapshot().phase).toBe('idle');
  });

  it('từ chối: gọi REST decline, về trạng thái rảnh', async () => {
    const s = setup();
    s.controller.onIncoming({ call: call(), ringTimeoutMs: 45_000, ringOn: 'all' });
    await s.controller.decline();
    expect(s.api.decline).toHaveBeenCalledWith('call-1');
    expect(s.controller.getSnapshot().phase).toBe('idle');
  });

  it('gọi đi: có thẻ ngay → vào phòng nghe chuông chờ; nhân viên nhận (call.state active) → đang nói chuyện; kết thúc → "Đã kết thúc · mm:ss"', async () => {
    const s = setup();
    await s.controller.start(CONV, 'video');
    expect(s.api.start).toHaveBeenCalledWith(CONV, 'video');
    expect(s.controller.getSnapshot()).toMatchObject({ phase: 'outgoing', cameraOn: true });
    expect(s.room.connect).toHaveBeenCalledWith('wss://lk', 't', { micOn: true, cameraOn: true }, { watchAudio: true });
    const active = call({ initiatorId: ME, status: 'active', answeredAt: '2026-12-18T01:00:03.000Z', participants: [{ userId: ME, status: 'joined' }, { userId: STAFF, status: 'joined' }] });
    s.controller.applyState(active);
    expect(s.controller.getSnapshot().phase).toBe('active');
    s.controller.applyState({ ...active, status: 'ended', endReason: 'hangup', endedAt: '2026-12-18T01:03:15.000Z', participants: [{ userId: ME, status: 'left' }, { userId: STAFF, status: 'left' }] });
    expect(s.controller.getSnapshot()).toMatchObject({ phase: 'ended', endedText: 'Đã kết thúc · 03:12' });
    expect(s.room.disconnect).toHaveBeenCalled();
  });

  it('gọi đi: người bên kia vào phòng mà socket chưa báo → vẫn chuyển sang "đang nói chuyện"', async () => {
    const s = setup();
    await s.controller.start(CONV, 'audio');
    s.people.push({ identity: STAFF, name: 'Lan', isLocal: false, speaking: false, micOn: true, cameraOn: false, screenOn: false });
    s.handlers()?.onChange();
    expect(s.controller.getSnapshot().phase).toBe('active');
  });

  it('máy chủ từ chối gọi (bận / không có nhân viên): hiện câu của máy chủ, không vào phòng', async () => {
    const s = setup();
    s.api.start.mockResolvedValueOnce({ ok: false, error: 'unavailable', message: 'Chưa có nhân viên nhận cuộc gọi lúc này, bạn hãy nhắn tin.' });
    await s.controller.start(CONV, 'audio');
    expect(s.controller.getSnapshot()).toMatchObject({ phase: 'ended', endedText: 'Chưa có nhân viên nhận cuộc gọi lúc này, bạn hãy nhắn tin.' });
    expect(s.room.connect).not.toHaveBeenCalled();
  });

  it('huỷ khi đang gọi đi: báo máy chủ (end) và hiện "Đã hủy"', async () => {
    const s = setup();
    await s.controller.start(CONV, 'audio');
    await s.controller.hangup();
    expect(s.api.end).toHaveBeenCalledWith('call-1');
    expect(s.controller.getSnapshot().endedText).toBe('Đã hủy');
  });

  it('nhịp tim mỗi 20 s khi đang gọi; nhịp tim báo cuộc đã hết thì đóng màn', async () => {
    const s = setup();
    await s.controller.start(CONV, 'audio');
    s.api.heartbeat.mockResolvedValueOnce({ ok: true, call: call({ initiatorId: ME, status: 'ended', endReason: 'timeout', participants: [{ userId: ME, status: 'left' }] }) });
    await s.advance(20_000);
    await Promise.resolve();
    expect(s.api.heartbeat).toHaveBeenCalledWith('call-1');
    expect(s.controller.getSnapshot()).toMatchObject({ phase: 'ended', endedText: 'Không trả lời' });
  });

  it('nhặt chuông khi mở trang (bấm thông báo đẩy): cuộc đang đổ chuông hiện màn Nghe/Từ chối', async () => {
    const s = setup();
    s.api.ringing.mockResolvedValueOnce([{ call: call(), ringTimeoutMs: 20_000, ringOn: 'all' }]);
    await s.controller.pickup();
    expect(s.controller.getSnapshot().phase).toBe('incoming');
  });

  it('đóng trang khi đang gọi: báo rời bằng sendBeacon', async () => {
    const s = setup();
    await s.controller.start(CONV, 'audio');
    s.controller.onUnload();
    expect(s.api.endOnUnload).toHaveBeenCalledWith('call-1');
  });

  it('câu kết thúc theo góc nhìn khách không lộ việc nhân viên từ chối', () => {
    const base = call({ initiatorId: ME, status: 'ended', participants: [{ userId: ME, status: 'left' }] });
    expect(customerEndedText({ ...base, endReason: 'declined' }, ME, 0)).toBe('Không trả lời');
    expect(customerEndedText({ ...base, endReason: 'busy' }, ME, 0)).toBe('Đang bận, bạn thử lại sau');
    expect(customerEndedText({ ...base, initiatorId: STAFF, endReason: 'cancelled' }, ME, 0)).toBe('Cuộc gọi nhỡ');
  });

  it('câu kết thúc: nhận máy mà không nối được thì "Không kết nối được"; thời lượng tính từ lúc hai bên có tiếng', () => {
    const base = call({ initiatorId: ME, status: 'ended', participants: [{ userId: ME, status: 'left' }], answeredAt: '2026-12-22T01:00:09.000Z', endedAt: '2026-12-22T01:01:30.000Z' });
    expect(customerEndedText({ ...base, endReason: 'join_timeout' }, ME, 0)).toBe('Không kết nối được');
    expect(customerEndedText({ ...base, endReason: 'hangup', mediaTracked: true, connectedAt: '2026-12-22T01:00:30.000Z' }, ME, 0)).toBe('Đã kết thúc · 01:00');
    expect(customerEndedText({ ...base, endReason: 'hangup' }, ME, 0)).toBe('Đã kết thúc · 01:21');
  });

  it('bị đá khỏi phòng vì cùng khách vừa vào ở máy khác: nhường, không báo máy chủ rời', async () => {
    const s = setup();
    await s.controller.start(CONV, 'audio');
    s.handlers()?.onDisconnected('replaced');
    await Promise.resolve();
    expect(s.controller.getSnapshot()).toMatchObject({ phase: 'ended', endedText: 'Cuộc gọi đã chuyển sang máy khác' });
    expect(s.api.end).not.toHaveBeenCalled();
  });

  it('"Thêm người": gọi REST add với nhân viên/khách đã chọn, cuộc chuyển sang cuộc nhóm', async () => {
    const s = setup();
    s.controller.onIncoming({ call: call(), ringTimeoutMs: 45_000, ringOn: 'all' });
    await s.controller.accept();
    expect(s.controller.canAdd).toBe(true);
    await expect(s.controller.addPeople({ customerIds: [OTHER] })).resolves.toBe(true);
    expect(s.api.add).toHaveBeenCalledWith('call-1', { customerIds: [OTHER] });
    expect(s.controller.getSnapshot().call?.connect?.group).toBe(true);
    (s.api.add as jest.Mock).mockResolvedValueOnce({ ok: false, error: 'forbidden', message: 'Công ty chưa cho khách thêm người vào cuộc gọi.' });
    await expect(s.controller.addPeople({ userIds: [STAFF] })).resolves.toBe(false);
    expect(s.controller.getSnapshot().error).toBe('Công ty chưa cho khách thêm người vào cuộc gọi.');
    await expect(s.controller.addPeople({})).resolves.toBe(false);
  });

  it('không có cuộc đang diễn ra thì không mời được', async () => {
    const s = setup();
    expect(s.controller.canAdd).toBe(false);
    await expect(s.controller.addPeople({ customerIds: [OTHER] })).resolves.toBe(false);
    expect(s.api.add).not.toHaveBeenCalled();
  });

  it('cuộc nhóm: mọi người khác trong phòng vào `remotes`, người đang nói là `remote`', async () => {
    const s = setup();
    await s.controller.start(CONV, 'audio');
    s.people.push(
      { identity: ME, name: 'Tôi', isLocal: true, speaking: false, micOn: true, cameraOn: false, screenOn: false },
      { identity: STAFF, name: 'Lan', isLocal: false, speaking: false, micOn: true, cameraOn: false, screenOn: false, quality: 'good' },
      { identity: OTHER, name: 'Tuấn', isLocal: false, speaking: true, micOn: true, cameraOn: false, screenOn: false, quality: 'poor' },
    );
    s.handlers()?.onChange();
    const snap = s.controller.getSnapshot();
    expect(snap.remotes.map((p) => p.identity)).toEqual([STAFF, OTHER]);
    expect(snap.remote?.identity).toBe(OTHER);
    expect(callQualityText([snap.local, ...snap.remotes], 'wifi')).toBe('Cuộc gọi mã hoá · Wi-Fi yếu');
  });

  it('thiết bị mặc định của khách áp cho cuộc gọi kế tiếp (micro tắt, loa ngoài tắt)', async () => {
    const s = setup();
    s.controller.setDefaults({ micOn: false, speakerOn: false });
    await s.controller.start(CONV, 'audio');
    expect(s.controller.getSnapshot()).toMatchObject({ micOn: false, speakerOn: false });
    expect(s.room.connect).toHaveBeenCalledWith('wss://lk', 't', { micOn: false, cameraOn: false }, { watchAudio: true });
  });

  it('cuộc nhóm có nhiều khách: đổ chuông theo đúng mình, không nhầm với khách chính của cuộc', () => {
    const s = setup();
    const ring = { call: call({ connect: { ...BASE_CONNECT, customerId: OTHER, customerIds: [OTHER, ME], group: true }, participants: [{ userId: STAFF, status: 'joined' }, { userId: OTHER, status: 'joined' }, { userId: ME, status: 'invited' }] }), ringTimeoutMs: 45_000, ringOn: 'all' as const };
    s.controller.onIncoming(ring);
    expect(s.controller.getSnapshot().phase).toBe('incoming');
  });
});

describe('Chữ trên màn cuộc gọi (mẫu màn 13)', () => {
  it('chất lượng thật: tốt / yếu / mất kết nối; chưa đo thì chỉ loại mạng', () => {
    const view = (quality?: 'excellent' | 'good' | 'poor' | 'lost' | 'unknown') => ({ identity: 'x', name: '', isLocal: false, speaking: false, micOn: true, cameraOn: false, screenOn: false, ...(quality ? { quality } : {}) });
    expect(callQualityText([view('excellent'), view('good')], 'wifi')).toBe('Cuộc gọi mã hoá · Wi-Fi tốt');
    expect(callQualityText([view('good'), view('lost')], 'cellular')).toBe('Cuộc gọi mã hoá · 4G/5G mất kết nối');
    expect(callQualityText([view(), null], undefined)).toBe('Cuộc gọi mã hoá · Mạng');
    expect(networkLabel('ethernet')).toBe('Mạng dây');
  });

  it('tiêu đề "<người bên kia> – <doanh nghiệp>", cuộc nhóm "Cuộc gọi nhóm – <doanh nghiệp>"', () => {
    expect(callPeerTitle(call(), ME)).toBe('Lan – SAVINA');
    expect(callPeerTitle(call({ connect: { ...BASE_CONNECT, staffName: null } }), ME)).toBe('SAVINA');
    expect(callPeerTitle(call({ connect: { ...BASE_CONNECT, group: true } }), ME)).toBe('Cuộc gọi nhóm – SAVINA');
    expect(callInitials('Lan Nguyễn')).toBe('LN');
    expect(callInitials('Lan')).toBe('L');
  });
});
