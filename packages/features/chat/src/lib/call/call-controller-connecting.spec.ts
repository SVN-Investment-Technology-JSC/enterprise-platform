import type { CallAck, CallClientEventsRequest, CallState } from '@enterprise-platform/contracts-realtime';
import type { CallApi } from './call-api';
import { CallController, CONNECT_GIVEUP_MS, REJOIN_WINDOW_MS } from './call-controller';
import { NO_DEVICES } from './call-media';
import type { CallParticipantView, CallRoom, CallRoomHandlers, JoinMedia } from './call-room';
import { createCallTelemetry } from './call-telemetry';

/**
 * Gọi chạy như Zalo (sự cố 22/12): nối phòng chậm/hỏng thì thử lại nhanh; bên kia đã nghe mà chưa có tiếng thì "Đang kết nối…" và CHỈ đếm giờ khi có tiếng;
 * quá lâu thì "Không kết nối được" kèm Gọi lại; mất mạng thì "Đang kết nối lại…", không cúp sớm; bấm Nhận ở hai nơi thì nhường, không đá nhau; mốc đo đạc.
 */

const ME = 'user-me';
const PEER = 'user-peer';
const CONV = 'conv-1';

function state(over: Partial<CallState> = {}): CallState {
  return {
    callId: 'call-1',
    conversationId: CONV,
    media: 'audio',
    initiatorId: ME,
    hostId: ME,
    mode: 'pair',
    status: 'ringing',
    participants: [
      { userId: ME, status: 'joined' },
      { userId: PEER, status: 'invited' },
    ],
    maxParticipants: 50,
    startedAt: '2026-12-22T01:00:00.000Z',
    ...over,
  };
}

const answered = (over: Partial<CallState> = {}) =>
  state({
    status: 'active',
    answeredAt: '2026-12-22T01:00:09.000Z',
    participants: [
      { userId: ME, status: 'joined' },
      { userId: PEER, status: 'joined' },
    ],
    ...over,
  });

class Room implements CallRoom {
  micEnabled = false;
  cameraEnabled = false;
  screenEnabled = false;
  disconnected = false;
  /** Người khác trong phòng và tình trạng tiếng của họ. */
  peers: { identity: string; audioPublished: boolean; audioReceived: boolean }[] = [];
  constructor(
    readonly handlers: CallRoomHandlers,
    private readonly behaviour: () => Promise<void>,
  ) {}
  async connect(_url: string, _token: string, media: JoinMedia) {
    await this.behaviour();
    this.micEnabled = media.micOn;
  }
  disconnect() {
    this.disconnected = true;
  }
  async setMic(on: boolean) {
    this.micEnabled = on;
  }
  async setCamera(on: boolean) {
    this.cameraEnabled = on;
  }
  async setScreenShare() {
    return true;
  }
  async switchDevice() {
    return undefined;
  }
  async sendChat() {
    return undefined;
  }
  async sendFile() {
    return undefined;
  }
  audioTracks() {
    return [];
  }
  participants(): CallParticipantView[] {
    return [
      { identity: ME, name: 'Tôi', isLocal: true, speaking: false, micOn: true, cameraOn: false, screenOn: false, audioPublished: true, audioReceived: false },
      ...this.peers.map((peer) => ({ ...peer, name: peer.identity, isLocal: false, speaking: false, micOn: peer.audioPublished, cameraOn: false, screenOn: false })),
    ];
  }
  activeSpeakers() {
    return [];
  }
}

function setup(over: Partial<CallApi> = {}, connects: Array<() => Promise<void>> = []) {
  const rooms: Room[] = [];
  const calls: string[] = [];
  const marks: { callId: string; stage: string; detail?: string }[] = [];
  let tokens = 0;
  const api: CallApi = {
    invite: async () => ({ ok: true, call: state() }),
    accept: async () => ({ ok: true, call: answered({ initiatorId: PEER, hostId: PEER }) }),
    decline: async () => ({ ok: true, call: state() }),
    end: async (id) => (calls.push(`end:${id}`), { ok: true, call: state() }),
    add: async () => ({ ok: true, call: state() }),
    moderate: async () => ({ ok: true, call: state() }),
    heartbeat: async () => ({ ok: true, call: answered() }),
    token: async () => (tokens += 1, { url: 'wss://lk', token: `jwt-${tokens}`, roomName: 'r', identity: ME, isHost: true }),
    config: async () => ({ enabled: true, maxParticipants: 50 }),
    ringing: async () => [],
    ...over,
  };
  const controller = new CallController({
    me: ME,
    api,
    createRoom: (handlers) => {
      const behaviour = connects[rooms.length] ?? (async () => undefined);
      const room = new Room(handlers, behaviour);
      rooms.push(room);
      return room;
    },
    nameOf: (id) => (id === PEER ? 'Bình' : 'Tôi'),
    listDevices: async () => NO_DEVICES,
    telemetry: { mark: (callId, stage, detail) => void marks.push({ callId, stage, ...(detail ? { detail } : {}) }), flush: () => undefined },
  });
  controller.setConfig({ enabled: true, maxParticipants: 50 });
  return { controller, rooms, calls, marks, tokens: () => tokens };
}

async function callOut(s: ReturnType<typeof setup>) {
  s.controller.beginStart(CONV, 'audio', 'Bình');
  await s.controller.confirmPreview({ micOn: true, cameraOn: false });
}

beforeEach(() => window.localStorage.clear());
afterEach(() => jest.useRealTimers());

describe('Nối phòng chậm/hỏng: thử lại nhanh', () => {
  it('lần nối đầu hỏng: tự thử lại với thẻ mới, vào được thì vào cuộc gọi bình thường; ghi mốc từng lần', async () => {
    jest.useFakeTimers();
    const s = setup({}, [async () => Promise.reject(new Error('ws closed'))]);
    s.controller.beginStart(CONV, 'audio', 'Bình');
    const done = s.controller.confirmPreview({ micOn: true, cameraOn: false });
    await jest.advanceTimersByTimeAsync(1_000);
    await done;
    expect(s.controller.getSnapshot().phase).toBe('in-call');
    expect(s.rooms).toHaveLength(2);
    expect(s.rooms[0]!.disconnected).toBe(true);
    expect(s.tokens()).toBe(2);
    expect(s.marks.map((m) => m.stage)).toEqual(['token_ok', 'room_connecting', 'connect_retry', 'token_ok', 'room_connecting', 'room_connected']);
    expect(s.marks.find((m) => m.stage === 'connect_retry')?.detail).toContain('ws closed');
    s.controller.dispose();
  });

  it('nối treo quá lâu: bỏ lần đó sau 10 giây và thử lại (không chờ mãi); phòng treo bị đóng, sự kiện của nó không còn tác dụng', async () => {
    jest.useFakeTimers();
    const s = setup({}, [() => new Promise<void>(() => undefined)]);
    s.controller.beginStart(CONV, 'audio', 'Bình');
    const done = s.controller.confirmPreview({ micOn: true, cameraOn: false });
    await jest.advanceTimersByTimeAsync(10_000);
    expect(s.controller.getSnapshot().joinAttempt).toBe(2);
    await jest.advanceTimersByTimeAsync(1_000);
    await done;
    expect(s.controller.getSnapshot().phase).toBe('in-call');
    expect(s.rooms[0]!.disconnected).toBe(true);
    // Phòng cũ (đã bỏ) báo mất kết nối: không kéo cuộc gọi vào vòng nối lại.
    s.rooms[0]!.handlers.onDisconnected('lost');
    expect(s.controller.getSnapshot().connection).toBe('connected');
    s.controller.dispose();
  });

  it('cuộc gọi kết thúc trong lúc đang thử lại: dừng ngay, không vào phòng nữa', async () => {
    jest.useFakeTimers();
    const s = setup({}, [async () => Promise.reject(new Error('down')), async () => Promise.reject(new Error('down'))]);
    s.controller.beginStart(CONV, 'audio', 'Bình');
    const done = s.controller.confirmPreview({ micOn: true, cameraOn: false });
    await jest.advanceTimersByTimeAsync(100);
    s.controller.onState(state({ status: 'ended', endReason: 'cancelled', participants: [{ userId: ME, status: 'left' }, { userId: PEER, status: 'missed' }] }));
    await jest.advanceTimersByTimeAsync(5_000);
    await done;
    expect(s.controller.getSnapshot().phase).toBe('ended');
    expect(s.rooms.length).toBeLessThanOrEqual(2);
    expect(s.calls).toEqual([]);
  });
});

describe('Bên kia đã nghe mà chưa có tiếng: "Đang kết nối…", chỉ đếm giờ khi có tiếng', () => {
  it('người gọi: bên kia bấm Nhận nhưng chưa có tiếng thì chưa đếm giờ; nhận được tiếng thì bắt đầu đếm và báo remote_audio', async () => {
    const s = setup();
    await callOut(s);
    s.controller.onState(answered());
    expect(s.controller.getSnapshot().talkStartedAt).toBeNull();
    // Bên kia vào phòng, đã công bố micro nhưng tiếng chưa về tới máy mình.
    s.rooms[0]!.peers = [{ identity: PEER, audioPublished: true, audioReceived: false }];
    s.rooms[0]!.handlers.onChange();
    expect(s.controller.getSnapshot().talkStartedAt).toBeNull();
    s.rooms[0]!.peers = [{ identity: PEER, audioPublished: true, audioReceived: true }];
    s.rooms[0]!.handlers.onChange();
    expect(s.controller.getSnapshot().talkStartedAt).toEqual(expect.any(Number));
    expect(s.marks.filter((m) => m.stage === 'remote_audio')).toHaveLength(1);
    s.controller.dispose();
  });

  it('máy chủ báo connectedAt (webhook LiveKit) thì dùng mốc đó; bên kia không có micro thì sau 3 giây vẫn coi là đã kết nối', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-22T01:00:30.000Z'));
    const s = setup();
    await callOut(s);
    s.controller.onState(answered({ mediaTracked: true, connectedAt: '2026-12-22T01:00:12.000Z' }));
    expect(s.controller.getSnapshot().talkStartedAt).toBe(Date.parse('2026-12-22T01:00:12.000Z'));
    // Đồng hồ đã chạy theo máy chủ (bên kia báo trước) nhưng máy này vẫn báo mốc "nghe được tiếng" của chính nó, đúng một lần (biết tiếng thông hai chiều).
    expect(s.marks.filter((m) => m.stage === 'remote_audio')).toHaveLength(0);
    s.rooms[0]!.peers = [{ identity: PEER, audioPublished: true, audioReceived: true }];
    s.rooms[0]!.handlers.onChange();
    s.rooms[0]!.handlers.onChange();
    expect(s.marks.filter((m) => m.stage === 'remote_audio')).toHaveLength(1);
    expect(s.controller.getSnapshot().talkStartedAt).toBe(Date.parse('2026-12-22T01:00:12.000Z'));
    s.controller.dispose();

    const t = setup();
    await callOut(t);
    t.controller.onState(answered());
    t.rooms[0]!.peers = [{ identity: PEER, audioPublished: false, audioReceived: false }];
    t.rooms[0]!.handlers.onChange();
    expect(t.controller.getSnapshot().talkStartedAt).toBeNull();
    await jest.advanceTimersByTimeAsync(3_100);
    expect(t.controller.getSnapshot().talkStartedAt).toEqual(expect.any(Number));
    t.controller.dispose();
  });

  it('cuộc 1-1 đã nhận máy mà 30 giây vẫn chưa có tiếng: "Không kết nối được" kèm Gọi lại, báo máy chủ rời; có tiếng trước hạn thì thôi', async () => {
    jest.useFakeTimers();
    const s = setup();
    await callOut(s);
    s.controller.onState(answered());
    await jest.advanceTimersByTimeAsync(CONNECT_GIVEUP_MS - 1);
    expect(s.controller.getSnapshot().phase).toBe('in-call');
    await jest.advanceTimersByTimeAsync(1);
    expect(s.controller.getSnapshot().phase).toBe('ended');
    expect(s.controller.getSnapshot().ended).toMatchObject({ reason: 'join_timeout', canRedial: true });
    expect(s.controller.getSnapshot().ended?.text).toContain('Không kết nối được');
    expect(s.calls).toEqual(['end:call-1']);
    expect(s.marks.at(-1)).toMatchObject({ stage: 'ended_local', detail: 'no_media' });

    const t = setup();
    await callOut(t);
    t.controller.onState(answered());
    await jest.advanceTimersByTimeAsync(10_000);
    t.rooms[0]!.peers = [{ identity: PEER, audioPublished: true, audioReceived: true }];
    t.rooms[0]!.handlers.onChange();
    await jest.advanceTimersByTimeAsync(CONNECT_GIVEUP_MS);
    expect(t.controller.getSnapshot().phase).toBe('in-call');
    t.controller.dispose();
  });

  it('máy chủ kết thúc "join_timeout" (không kết nối được): lời báo rõ ràng và có Gọi lại; Gọi lại gọi đúng hội thoại, cùng loại', async () => {
    const invite = jest.fn(async (): Promise<CallAck> => ({ ok: true, call: state({ callId: 'call-2' }) }));
    invite.mockResolvedValueOnce({ ok: true, call: state() });
    const s = setup({ invite });
    await callOut(s);
    s.controller.onState(answered({ status: 'ended', endReason: 'join_timeout', endedAt: '2026-12-22T01:00:30.000Z', participants: [{ userId: ME, status: 'left' }, { userId: PEER, status: 'left' }] }));
    const ended = s.controller.getSnapshot().ended;
    expect(ended).toMatchObject({ reason: 'join_timeout', canRedial: true });
    expect(ended?.text).toContain('Không kết nối được');
    s.controller.redial();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(invite).toHaveBeenLastCalledWith(CONV, 'audio');
    expect(s.controller.getSnapshot().call?.callId).toBe('call-2');
    s.controller.dispose();
  });

  it('màn "Không kết nối được" còn hiện mà bên kia gọi lại: đóng màn đó, chuông kêu ngay (không bỏ lỡ); gói "đổ chuông" muộn của chính cuộc vừa hết thì bỏ', async () => {
    const s = setup();
    await callOut(s);
    const ended = answered({ status: 'ended', endReason: 'join_timeout', endedAt: '2026-12-22T01:00:30.000Z', participants: [{ userId: ME, status: 'left' }, { userId: PEER, status: 'left' }] });
    s.controller.onState(ended);
    expect(s.controller.getSnapshot().phase).toBe('ended');
    s.controller.onIncoming({ call: state({ status: 'ringing', initiatorId: PEER }), ringTimeoutMs: 45_000, ringOn: 'all' });
    expect(s.controller.getSnapshot().phase).toBe('ended');
    const callback = state({ callId: 'call-back', initiatorId: PEER, hostId: PEER, participants: [{ userId: PEER, status: 'joined' }, { userId: ME, status: 'invited' }] });
    s.controller.onIncoming({ call: callback, ringTimeoutMs: 45_000, ringOn: 'all' });
    expect(s.controller.getSnapshot()).toMatchObject({ phase: 'idle', ended: null, incoming: { call: { callId: 'call-back' } } });
    expect(s.marks.at(-1)).toMatchObject({ callId: 'call-back', stage: 'incoming_shown' });
    s.controller.dispose();
  });

  it('thời lượng ở màn kết thúc tính từ lúc có tiếng (connectedAt), không từ lúc bấm nhận', async () => {
    const s = setup();
    await callOut(s);
    s.controller.onState(
      answered({
        status: 'ended',
        endReason: 'hangup',
        mediaTracked: true,
        connectedAt: '2026-12-22T01:00:27.000Z',
        endedAt: '2026-12-22T01:01:27.000Z',
        participants: [{ userId: ME, status: 'left' }, { userId: PEER, status: 'left' }],
      }),
    );
    expect(s.controller.getSnapshot().ended?.text).toBe('Cuộc gọi đã kết thúc · 01:00');
  });
});

describe('Mất mạng / đổi mạng giữa cuộc: "Đang kết nối lại…", không cúp sớm', () => {
  it('mất phòng: nhịp tim không tới máy chủ (mất mạng) thì CHỜ TIẾP, không cúp; mạng về thì vào lại phòng', async () => {
    jest.useFakeTimers();
    let online = false;
    const heartbeat = jest.fn(async (): Promise<CallAck> => (online ? { ok: true, call: answered() } : { ok: false, error: 'unavailable', message: 'mất mạng' }));
    const s = setup({ heartbeat });
    await callOut(s);
    s.controller.onState(answered());
    // Đã nói chuyện được (có tiếng) rồi mới rớt mạng.
    s.rooms[0]!.peers = [{ identity: PEER, audioPublished: true, audioReceived: true }];
    s.rooms[0]!.handlers.onChange();
    online = false;
    s.rooms[0]!.handlers.onDisconnected('lost');
    expect(s.controller.getSnapshot().connection).toBe('reconnecting');
    await jest.advanceTimersByTimeAsync(12_000);
    expect(s.controller.getSnapshot().phase).toBe('in-call');
    expect(s.calls).toEqual([]);
    online = true;
    await jest.advanceTimersByTimeAsync(12_000);
    expect(s.controller.getSnapshot()).toMatchObject({ phase: 'in-call', connection: 'connected' });
    expect(s.rooms.length).toBeGreaterThanOrEqual(2);
    expect(s.marks.map((m) => m.stage)).toEqual(expect.arrayContaining(['reconnecting', 'reconnected']));
    s.controller.dispose();
  });

  it('mất mạng quá lâu: "Mất kết nối" kèm Gọi lại; máy chủ nói cuộc đã hết thì thôi ngay', async () => {
    jest.useFakeTimers();
    let reachable = true;
    const heartbeat = async (): Promise<CallAck> => (reachable ? { ok: true, call: answered() } : { ok: false, error: 'unavailable', message: 'mất mạng' });
    const s = setup({ heartbeat });
    await callOut(s);
    s.controller.onState(answered());
    s.rooms[0]!.peers = [{ identity: PEER, audioPublished: true, audioReceived: true }];
    s.rooms[0]!.handlers.onChange();
    reachable = false;
    s.rooms[0]!.handlers.onDisconnected('lost');
    await jest.advanceTimersByTimeAsync(REJOIN_WINDOW_MS + 15_000);
    expect(s.controller.getSnapshot()).toMatchObject({ phase: 'ended', ended: { reason: 'lost', canRedial: true } });
    expect(s.calls).toEqual(['end:call-1']);

    let gone = false;
    const t = setup({ heartbeat: async (): Promise<CallAck> => (gone ? { ok: false, error: 'not_found', message: 'Cuộc gọi không còn.' } : { ok: true, call: answered() }) });
    await callOut(t);
    t.controller.onState(answered());
    t.rooms[0]!.peers = [{ identity: PEER, audioPublished: true, audioReceived: true }];
    t.rooms[0]!.handlers.onChange();
    gone = true;
    t.rooms[0]!.handlers.onDisconnected('lost');
    expect(t.controller.getSnapshot().phase).toBe('in-call');
    await jest.advanceTimersByTimeAsync(1_100);
    expect(t.controller.getSnapshot().phase).toBe('ended');
    expect(t.calls).toEqual([]);
  });

  it('bấm Nhận ở hai nơi cùng tài khoản: nơi bị LiveKit đá ra (trùng danh tính) nhường, KHÔNG vào lại và KHÔNG báo máy chủ rời', async () => {
    const s = setup();
    await callOut(s);
    s.controller.onState(answered());
    s.rooms[0]!.handlers.onDisconnected('replaced');
    expect(s.controller.getSnapshot().phase).toBe('ended');
    expect(s.controller.getSnapshot().ended?.text).toContain('thiết bị hoặc cửa sổ khác');
    expect(s.calls).toEqual([]);
    expect(s.rooms).toHaveLength(1);
    expect(s.marks.at(-1)).toMatchObject({ stage: 'ended_local', detail: 'replaced' });
  });
});

describe('Mốc đo đạc của web (createCallTelemetry)', () => {
  function telemetry() {
    const sent: { callId: string; body: CallClientEventsRequest; keepalive: boolean }[] = [];
    const timers: { fn: () => void; cancelled: boolean }[] = [];
    let now = Date.parse('2026-12-22T01:00:00.000Z');
    const t = createCallTelemetry({
      send: (callId, body, keepalive) => void sent.push({ callId, body, keepalive }),
      platform: 'desktop',
      appVersion: 'web-abc',
      now: () => now,
      network: () => 'wifi',
      schedule: (fn) => {
        const timer = { fn, cancelled: false };
        timers.push(timer);
        return () => {
          timer.cancelled = true;
        };
      },
    });
    const fire = () => {
      for (const timer of timers.filter((entry) => !entry.cancelled)) {
        timer.cancelled = true;
        timer.fn();
      }
    };
    return { t, sent, fire, tick: (ms: number) => (now += ms) };
  }

  it('gom mốc rồi gửi một lượt (kèm nền tảng, phiên bản, mạng, sentAt); mốc quan trọng gửi ngay; mốc "một lần" không lặp', () => {
    const { t, sent, fire, tick } = telemetry();
    t.mark('c1', 'incoming_shown');
    t.mark('c1', 'incoming_shown');
    tick(2_000);
    t.mark('c1', 'answer_tapped', '  bấm\nnhận  ');
    expect(sent).toHaveLength(0);
    fire();
    expect(sent).toEqual([
      {
        callId: 'c1',
        keepalive: false,
        body: {
          platform: 'desktop',
          appVersion: 'web-abc',
          network: 'wifi',
          sentAt: '2026-12-22T01:00:02.000Z',
          events: [
            { stage: 'incoming_shown', at: '2026-12-22T01:00:00.000Z' },
            { stage: 'answer_tapped', at: '2026-12-22T01:00:02.000Z', detail: 'bấm nhận' },
          ],
        },
      },
    ]);
    t.mark('c1', 'remote_audio');
    expect(sent).toHaveLength(2);
    t.mark('c1', 'remote_audio');
    t.mark('c1', 'ended_local', 'hangup');
    expect(sent[2]?.body.events).toEqual([{ stage: 'ended_local', at: expect.any(String), detail: 'hangup' }]);
    // Máy chủ xác nhận kết thúc sau khi mình đã cúp: không gửi mốc kết thúc lần nữa (lý do đầu tiên mới đúng).
    t.mark('c1', 'ended_local', 'hangup');
    expect(sent).toHaveLength(3);
  });

  it('mốc micro/tiếng mới: mỗi mốc một lần mỗi cuộc; audio_heard gửi ngay (kèm các mốc đang chờ, đúng thứ tự)', () => {
    const { t, sent } = telemetry();
    for (const stage of ['mic_opening', 'mic_published', 'mic_failed', 'remote_mic'] as const) {
      t.mark('c3', stage, stage === 'mic_published' ? 'ms=420' : undefined);
      t.mark('c3', stage, 'lần 2');
    }
    expect(sent).toHaveLength(0);
    t.mark('c3', 'audio_heard');
    t.mark('c3', 'audio_heard');
    expect(sent).toHaveLength(1);
    expect(sent[0]?.body.events.map((event) => [event.stage, event.detail])).toEqual([
      ['mic_opening', undefined],
      ['mic_published', 'ms=420'],
      ['mic_failed', undefined],
      ['remote_mic', undefined],
      ['audio_heard', undefined],
    ]);
    // Cuộc khác thì ghi lại từ đầu.
    t.mark('c4', 'audio_heard');
    expect(sent).toHaveLength(2);
  });

  it('nhiều hơn 20 mốc thì chia nhiều lượt; flush(true) khi trang đóng dùng keepalive', () => {
    const { t, sent } = telemetry();
    for (let i = 0; i < 25; i += 1) t.mark('c2', 'reconnecting', `lần ${i}`);
    t.flush(true);
    expect(sent.map((s) => s.body.events.length)).toEqual([20, 5]);
    expect(sent.every((s) => s.keepalive)).toBe(true);
  });
});

describe('Đã nhận ở thiết bị khác của mình (answered_elsewhere)', () => {
  const ringingFromPeer = () => state({ initiatorId: PEER, hostId: PEER, participants: [{ userId: PEER, status: 'joined' }, { userId: ME, status: 'invited' }] });

  it('nhận bằng REST bị 409: báo "đã nhận ở thiết bị khác", KHÔNG vào phòng, KHÔNG gửi end', async () => {
    const s = setup({
      acceptWithToken: async () => ({ ack: { ok: false, error: 'answered_elsewhere', message: 'Bạn đã nhận cuộc gọi này trên thiết bị khác.' } }),
    });
    s.controller.onIncoming({ call: ringingFromPeer(), ringTimeoutMs: 45_000, ringOn: 'all' });
    s.controller.beginAccept(false);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(s.controller.getSnapshot()).toMatchObject({ phase: 'idle', notice: 'Bạn đã nhận cuộc gọi này ở một thiết bị khác.', error: null });
    expect(s.rooms).toHaveLength(0);
    expect(s.calls).toEqual([]);
    s.controller.dispose();
  });

  it('xin thẻ bị 409 (cuộc đang ở thiết bị khác): thôi ngay, không thử lại, không gửi end', async () => {
    const token = jest.fn(async () => {
      throw Object.assign(new Error('Bạn đã nhận cuộc gọi này trên thiết bị khác.'), { status: 409, code: 'answered_elsewhere' });
    });
    const s = setup({ token });
    s.controller.onIncoming({ call: ringingFromPeer(), ringTimeoutMs: 45_000, ringOn: 'all' });
    s.controller.beginAccept(false);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(token).toHaveBeenCalledTimes(1);
    expect(s.controller.getSnapshot()).toMatchObject({ phase: 'ended', ended: { text: 'Bạn đã nhận cuộc gọi này ở một thiết bị khác.', reason: 'removed' } });
    expect(s.rooms).toHaveLength(0);
    expect(s.calls).toEqual([]);
    expect(s.marks.at(-1)).toMatchObject({ stage: 'ended_local', detail: 'answered_elsewhere' });
  });
});
