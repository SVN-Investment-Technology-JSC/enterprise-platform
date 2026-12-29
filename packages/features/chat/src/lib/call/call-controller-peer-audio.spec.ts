import type { CallState } from '@enterprise-platform/contracts-realtime';
import type { CallApi } from './call-api';
import { CallController } from './call-controller';
import { NO_DEVICES } from './call-media';
import { PEER_NO_MIC_MS } from './call-peer-audio';
import type { CallParticipantView, CallRoom, CallRoomHandlers, JoinMedia, JoinOptions } from './call-room';
import { createCallTelemetry } from './call-telemetry';

/**
 * Sự cố 29/12 (cuộc 17031500): người nhận vào phòng sau 1,8 giây nhưng micro của họ tới máy chủ 13 giây sau; người gọi đã hiện "đang nói chuyện" và chạy
 * đồng hồ khi chưa có tiếng. Kiểm: 5 mốc đo mới (thứ tự, một lần), `remote_audio` heard/no_mic, "Đang chờ tiếng…" → đồng hồ, nhánh 10 giây không micro,
 * họp nhóm không đổi.
 */

const ME = 'user-me';
const PEER = 'user-peer';
const THIRD = 'user-third';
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
    startedAt: '2026-12-29T08:16:00.000Z',
    ...over,
  };
}

const answered = (over: Partial<CallState> = {}) =>
  state({
    status: 'active',
    answeredAt: '2026-12-29T08:16:05.000Z',
    participants: [
      { userId: ME, status: 'joined' },
      { userId: PEER, status: 'joined' },
    ],
    ...over,
  });

type Peer = { identity: string; audioPublished: boolean; audioReceived: boolean; audioHeard?: boolean; micOn?: boolean };

class Room implements CallRoom {
  micEnabled = false;
  cameraEnabled = false;
  screenEnabled = false;
  options: JoinOptions | undefined;
  peers: Peer[] = [];
  constructor(readonly handlers: CallRoomHandlers) {}
  async connect(_url: string, _token: string, media: JoinMedia, options?: JoinOptions) {
    this.options = options;
    this.micEnabled = media.micOn;
  }
  disconnect() {
    return undefined;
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
      ...this.peers.map(({ micOn, ...peer }) => ({ ...peer, name: peer.identity, isLocal: false, speaking: false, micOn: micOn ?? peer.audioPublished, cameraOn: false, screenOn: false })),
    ];
  }
  activeSpeakers() {
    return [];
  }
  /** Người khác đổi tình trạng tiếng rồi phòng báo đổi. */
  set(peers: Peer[]) {
    this.peers = peers;
    this.handlers.onChange();
  }
}

function setup(over: Partial<CallApi> = {}) {
  const rooms: Room[] = [];
  // Đo đạc thật (gom, "một lần" mỗi cuộc), chỉ thay đường gửi.
  const sent: { stage: string; detail?: string }[] = [];
  const telemetry = createCallTelemetry({
    platform: 'web',
    network: () => 'wifi',
    send: (_callId, body) => void sent.push(...body.events.map(({ stage, detail }) => ({ stage, ...(detail ? { detail } : {}) }))),
  });
  const marks = new Proxy(sent, {
    get(target, key, receiver) {
      telemetry.flush();
      return Reflect.get(target, key, receiver);
    },
  });
  const api: CallApi = {
    invite: async () => ({ ok: true, call: state() }),
    accept: async () => ({ ok: true, call: answered({ initiatorId: PEER, hostId: PEER }) }),
    decline: async () => ({ ok: true, call: state() }),
    end: async () => ({ ok: true, call: state() }),
    add: async () => ({ ok: true, call: state() }),
    moderate: async () => ({ ok: true, call: state() }),
    heartbeat: async () => ({ ok: true, call: answered() }),
    token: async () => ({ url: 'wss://lk', token: 'jwt', roomName: 'r', identity: ME, isHost: true }),
    config: async () => ({ enabled: true, maxParticipants: 50 }),
    ringing: async () => [],
    ...over,
  };
  const controller = new CallController({
    me: ME,
    api,
    createRoom: (handlers) => {
      const room = new Room(handlers);
      rooms.push(room);
      return room;
    },
    nameOf: (id) => (id === PEER ? 'Bình' : id === THIRD ? 'Chi' : 'Tôi'),
    listDevices: async () => NO_DEVICES,
    telemetry,
  });
  controller.setConfig({ enabled: true, maxParticipants: 50 });
  const room = () => rooms.at(-1)!;
  const newStages = () => marks.filter((m) => ['mic_opening', 'mic_published', 'mic_failed', 'remote_mic', 'audio_heard'].includes(m.stage));
  return { controller, rooms, room, marks, newStages };
}

async function callOut(s: ReturnType<typeof setup>) {
  s.controller.beginStart(CONV, 'audio', 'Bình');
  await s.controller.confirmPreview({ micOn: true, cameraOn: false });
  s.controller.onState(answered());
}

beforeEach(() => window.localStorage.clear());
afterEach(() => jest.useRealTimers());

describe('Mốc đo mới của cuộc 1-1: thứ tự và chỉ một lần', () => {
  it('mic_opening → mic_published (ms) → remote_mic (ms từ lúc vào phòng) → audio_heard; vào phòng 1-1 thì bật đo tiếng thật', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-29T08:16:10.000Z'));
    const s = setup();
    await callOut(s);
    expect(s.room().options).toEqual({ watchAudio: true });
    s.room().handlers.onLocalMic?.({ stage: 'opening' });
    s.room().handlers.onLocalMic?.({ stage: 'published', ms: 412.4 });
    // Người kia vào phòng, chưa có micro.
    s.room().set([{ identity: PEER, audioPublished: false, audioReceived: false, audioHeard: false }]);
    await jest.advanceTimersByTimeAsync(2_000);
    // Micro của họ phát, mình đã đăng ký nhận, nhưng chưa có gói tiếng.
    s.room().set([{ identity: PEER, audioPublished: true, audioReceived: true, audioHeard: false }]);
    await jest.advanceTimersByTimeAsync(300);
    s.room().set([{ identity: PEER, audioPublished: true, audioReceived: true, audioHeard: true }]);
    // Lặp lại (vào lại phòng, phòng báo đổi nhiều lần): không ghi lại.
    s.room().handlers.onLocalMic?.({ stage: 'opening' });
    s.room().set([{ identity: PEER, audioPublished: true, audioReceived: true, audioHeard: true }]);
    expect(s.newStages()).toEqual([
      { stage: 'mic_opening' },
      { stage: 'mic_published', detail: 'ms=412' },
      { stage: 'remote_mic', detail: 'ms=2000' },
      { stage: 'audio_heard' },
    ]);
    s.controller.dispose();
  });

  it('mic_failed mang lý do ngắn (không nội dung lỗi gốc)', async () => {
    const s = setup();
    await callOut(s);
    s.room().handlers.onLocalMic?.({ stage: 'opening' });
    s.room().handlers.onLocalMic?.({ stage: 'failed', reason: 'permission' });
    expect(s.newStages()).toEqual([{ stage: 'mic_opening' }, { stage: 'mic_failed', detail: 'permission' }]);
    s.controller.dispose();
  });

  it('remote_audio: detail heard khi nhận được tiếng; no_mic khi người kia không phát micro quá 3 giây (máy chủ vẫn dùng làm connectedAt như cũ)', async () => {
    jest.useFakeTimers();
    const s = setup();
    await callOut(s);
    s.room().set([{ identity: PEER, audioPublished: true, audioReceived: true, audioHeard: true }]);
    expect(s.marks.filter((m) => m.stage === 'remote_audio')).toEqual([{ stage: 'remote_audio', detail: 'heard' }]);
    s.controller.dispose();

    const t = setup();
    await callOut(t);
    t.room().set([{ identity: PEER, audioPublished: false, audioReceived: false, audioHeard: false }]);
    await jest.advanceTimersByTimeAsync(3_100);
    expect(t.marks.filter((m) => m.stage === 'remote_audio')).toEqual([{ stage: 'remote_audio', detail: 'no_mic' }]);
    // Như cũ: hẹn bỏ cuộc / thời lượng vẫn theo mốc này.
    expect(t.controller.getSnapshot().talkStartedAt).toEqual(expect.any(Number));
    t.controller.dispose();
  });
});

describe('Dòng trạng thái: "Đang chờ tiếng…" → đồng hồ', () => {
  it('người kia đã vào phòng mà chưa có tiếng thật: waiting (không đếm giờ), kể cả khi máy chủ đã báo connectedAt; có tiếng thật thì đếm từ lúc nghe', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-29T08:16:10.000Z'));
    const s = setup();
    await callOut(s);
    expect(s.controller.getSnapshot().peerAudio).toEqual({ status: 'absent' });
    s.room().set([{ identity: PEER, audioPublished: true, audioReceived: true, audioHeard: false }]);
    expect(s.controller.getSnapshot().peerAudio).toEqual({ status: 'waiting' });
    // Bên kia đã nghe mình nên máy chủ có connectedAt: máy này vẫn chưa nghe họ.
    s.controller.onState(answered({ connectedAt: '2026-12-29T08:16:09.000Z' }));
    expect(s.controller.getSnapshot().talkStartedAt).not.toBeNull();
    expect(s.controller.getSnapshot().peerAudio).toEqual({ status: 'waiting' });
    await jest.advanceTimersByTimeAsync(1_500);
    s.room().set([{ identity: PEER, audioPublished: true, audioReceived: true, audioHeard: true }]);
    expect(s.controller.getSnapshot().peerAudio).toEqual({ status: 'heard', since: Date.parse('2026-12-29T08:16:11.500Z') });
    // Họ tắt tiếng sau đó: vẫn đếm (không quay lại chờ).
    s.room().set([{ identity: PEER, audioPublished: true, audioReceived: true, audioHeard: false, micOn: false }]);
    expect(s.controller.getSnapshot().peerAudio).toMatchObject({ status: 'heard' });
    s.controller.dispose();
  });

  it('người kia có micro nhưng tự tắt (đã phát rồi tắt tiếng): coi là thông, đếm giờ ngay', async () => {
    const s = setup();
    await callOut(s);
    s.room().set([{ identity: PEER, audioPublished: true, audioReceived: true, audioHeard: false, micOn: false }]);
    expect(s.controller.getSnapshot().peerAudio).toMatchObject({ status: 'heard', since: expect.any(Number) });
    expect(s.newStages().map((m) => m.stage)).toEqual(['remote_mic']);
    s.controller.dispose();
  });
});

describe('Nhánh 10 giây chưa có micro của người kia', () => {
  it('chưa tới 10 giây: chờ; đủ 10 giây: no_mic (tên người kia), đếm giờ; micro tới sau đó (13 giây như sự cố) thì heard, đồng hồ chạy tiếp', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-29T08:16:10.000Z'));
    const s = setup();
    await callOut(s);
    s.room().set([{ identity: PEER, audioPublished: false, audioReceived: false, audioHeard: false }]);
    await jest.advanceTimersByTimeAsync(PEER_NO_MIC_MS - 200);
    expect(s.controller.getSnapshot().peerAudio).toEqual({ status: 'waiting' });
    await jest.advanceTimersByTimeAsync(300);
    const noMic = s.controller.getSnapshot().peerAudio;
    expect(noMic).toMatchObject({ status: 'no_mic', peerId: PEER });
    const since = (noMic as { since: number }).since;
    expect(since).toBeGreaterThanOrEqual(Date.parse('2026-12-29T08:16:20.000Z'));
    await jest.advanceTimersByTimeAsync(3_000);
    s.room().set([{ identity: PEER, audioPublished: true, audioReceived: true, audioHeard: true }]);
    expect(s.controller.getSnapshot().peerAudio).toEqual({ status: 'heard', since });
    expect(s.newStages().map((m) => m.stage)).toEqual(['remote_mic', 'audio_heard']);
    s.controller.dispose();
  });
});

describe('Khớp luật với app mobile', () => {
  it('người kia đã phát micro nhưng chưa có gói tiếng quá 10 giây: vẫn "Đang chờ tiếng…", KHÔNG hiện "Chưa nghe được tiếng"', async () => {
    jest.useFakeTimers();
    const s = setup();
    await callOut(s);
    s.room().set([{ identity: PEER, audioPublished: true, audioReceived: true, audioHeard: false }]);
    await jest.advanceTimersByTimeAsync(PEER_NO_MIC_MS + 2_000);
    s.room().handlers.onChange();
    expect(s.controller.getSnapshot().peerAudio).toEqual({ status: 'waiting' });
    s.controller.dispose();
  });

  it('micro của họ tới muộn (sau dòng "Chưa nghe được tiếng"): dòng báo biến mất ngay khi họ phát, đồng hồ chạy tiếp, không về 00:00', async () => {
    jest.useFakeTimers();
    const s = setup();
    await callOut(s);
    s.room().set([{ identity: PEER, audioPublished: false, audioReceived: false, audioHeard: false }]);
    await jest.advanceTimersByTimeAsync(PEER_NO_MIC_MS + 100);
    const noMic = s.controller.getSnapshot().peerAudio as { status: string; since: number };
    expect(noMic.status).toBe('no_mic');
    await jest.advanceTimersByTimeAsync(3_000);
    // Đã phát, chưa có gói tiếng.
    s.room().set([{ identity: PEER, audioPublished: true, audioReceived: false, audioHeard: false }]);
    expect(s.controller.getSnapshot().peerAudio).toEqual({ status: 'heard', since: noMic.since });
    expect(s.newStages().map((m) => m.stage)).toEqual([]);
    s.controller.dispose();
  });
});

describe('Họp nhóm không đổi', () => {
  it('cuộc gọi nhóm (3 người): không đo tiếng thật, không mốc mới, peerAudio null (giao diện theo talkStartedAt như cũ)', async () => {
    const group = (over: Partial<CallState> = {}) =>
      state({
        mode: 'room',
        status: 'active',
        answeredAt: '2026-12-29T08:16:05.000Z',
        participants: [
          { userId: ME, status: 'joined' },
          { userId: PEER, status: 'joined' },
          { userId: THIRD, status: 'joined' },
        ],
        ...over,
      });
    const s = setup({ invite: async () => ({ ok: true, call: group() }) });
    s.controller.beginStart(CONV, 'audio', 'Nhóm');
    await s.controller.confirmPreview({ micOn: true, cameraOn: false });
    expect(s.room().options).toEqual({ watchAudio: false });
    s.room().handlers.onLocalMic?.({ stage: 'opening' });
    s.room().handlers.onLocalMic?.({ stage: 'published', ms: 100 });
    s.room().set([
      { identity: PEER, audioPublished: true, audioReceived: true },
      { identity: THIRD, audioPublished: false, audioReceived: false },
    ]);
    expect(s.newStages()).toEqual([]);
    expect(s.controller.getSnapshot().peerAudio).toBeNull();
    expect(s.controller.getSnapshot().talkStartedAt).toEqual(expect.any(Number));
    s.controller.dispose();
  });
});
