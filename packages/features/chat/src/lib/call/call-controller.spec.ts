import type { CallState } from '@enterprise-platform/contracts-realtime';
import type { CallApi } from './call-api';
import { CallController, formatDuration } from './call-controller';
import { NO_DEVICES } from './call-media';
import type { CallParticipantView, CallRoom, CallRoomHandlers } from './call-room';

const ME = 'user-me';
const PEER = 'user-peer';
const THIRD = 'user-third';
const CONV = 'conv-1';

function state(over: Partial<CallState> = {}): CallState {
  return {
    callId: 'call-1',
    conversationId: CONV,
    media: 'video',
    initiatorId: ME,
    hostId: ME,
    mode: 'pair',
    status: 'ringing',
    participants: [
      { userId: ME, status: 'joined' },
      { userId: PEER, status: 'invited' },
    ],
    maxParticipants: 50,
    startedAt: '2026-12-05T03:00:00.000Z',
    ...over,
  };
}

class FakeRoom implements CallRoom {
  micEnabled = false;
  cameraEnabled = false;
  screenEnabled = false;
  connected: { url: string; token: string; media: unknown } | null = null;
  disconnected = false;
  sent: unknown[] = [];
  hand = false;
  failMic = false;
  constructor(readonly handlers: CallRoomHandlers) {}
  async connect(url: string, token: string, media: { micOn: boolean; cameraOn: boolean }) {
    this.connected = { url, token, media };
    this.micEnabled = media.micOn;
    this.cameraEnabled = media.cameraOn;
  }
  disconnect() {
    this.disconnected = true;
  }
  async setMic(on: boolean) {
    if (this.failMic) throw Object.assign(new Error('x'), { name: 'NotReadableError' });
    this.micEnabled = on;
  }
  async setCamera(on: boolean) {
    this.cameraEnabled = on;
  }
  async setScreenShare(on: boolean) {
    this.screenEnabled = on;
    return true;
  }
  async switchDevice() {
    return undefined;
  }
  async sendChat(message: unknown) {
    this.sent.push(message);
  }
  async setHand(up: boolean) {
    this.hand = up;
  }
  participants(): CallParticipantView[] {
    return [{ identity: ME, name: 'Tôi', isLocal: true, speaking: false, micOn: this.micEnabled, cameraOn: this.cameraEnabled, screenOn: false, hand: this.hand }];
  }
  activeSpeakers() {
    return [];
  }
}

function setup(overrides: Partial<CallApi> = {}) {
  const rooms: FakeRoom[] = [];
  const history: [string, string][] = [];
  const calls: string[] = [];
  const base: CallApi = {
    invite: async () => ({ ok: true, call: state() }),
    accept: async () => ({ ok: true, call: state({ status: 'active', initiatorId: PEER, hostId: PEER, participants: [{ userId: PEER, status: 'joined' }, { userId: ME, status: 'joined' }] }) }),
    decline: async (id) => (calls.push(`decline:${id}`), { ok: true, call: state() }),
    end: async (id, all) => (calls.push(`end:${id}:${all ? 'all' : ''}`), { ok: true, call: state() }),
    add: async () => ({ ok: true, call: state({ mode: 'room' }) }),
    moderate: async () => ({ ok: true, call: state() }),
    heartbeat: async () => ({ ok: true, call: state() }),
    token: async () => ({ url: 'wss://lk', token: 'jwt', roomName: 'r', identity: ME, isHost: true }),
    config: async () => ({ enabled: true, maxParticipants: 50 }),
  };
  const api = { ...base, ...overrides };
  const controller = new CallController({
    me: ME,
    api,
    createRoom: (handlers) => {
      const room = new FakeRoom(handlers);
      rooms.push(room);
      return room;
    },
    nameOf: (id) => (id === PEER ? 'Bình' : id === THIRD ? 'Chi' : 'Tôi'),
    postHistory: async (conversationId, text) => void history.push([conversationId, text]),
    listDevices: async () => NO_DEVICES,
  });
  controller.setConfig({ enabled: true, maxParticipants: 50 });
  return { controller, rooms, history, calls };
}

beforeEach(() => window.localStorage.clear());

describe('CallController: gọi đi', () => {
  it('bấm gọi chỉ mở màn xem trước (chưa gọi ai); camera mặc định bật với video, tắt với thoại', () => {
    const { controller } = setup();
    controller.beginStart(CONV, 'video', 'Bình');
    expect(controller.getSnapshot().phase).toBe('preview');
    expect(controller.getSnapshot().prefs.cameraOn).toBe(true);
    controller.cancelPreview();
    controller.beginStart(CONV, 'audio', 'Bình');
    expect(controller.getSnapshot().prefs.cameraOn).toBe(false);
  });

  it('xác nhận ở màn xem trước: mời, xin thẻ, nối phòng với đúng lựa chọn thiết bị, nhớ thiết bị cho lần sau', async () => {
    const { controller, rooms } = setup();
    controller.beginStart(CONV, 'video', 'Bình');
    await controller.confirmPreview({ micOn: true, cameraOn: true, micId: 'mic-2', cameraId: 'cam-1' });
    const s = controller.getSnapshot();
    expect(s.phase).toBe('in-call');
    expect(s.isHost).toBe(true);
    expect(rooms[0]!.connected).toMatchObject({ url: 'wss://lk', token: 'jwt', media: { micOn: true, cameraOn: true, micId: 'mic-2' } });
    expect(JSON.parse(window.localStorage.getItem('ep-call-devices')!)).toMatchObject({ micId: 'mic-2', cameraId: 'cam-1', cameraOn: true });
    expect(s.micOn).toBe(true);
  });

  it('vào mà không dùng mic/camera (chỉ nghe/xem) vẫn được', async () => {
    const { controller, rooms } = setup();
    controller.beginStart(CONV, 'audio', 'Bình');
    await controller.confirmPreview({ micOn: false, cameraOn: false });
    expect(controller.getSnapshot().phase).toBe('in-call');
    expect(rooms[0]!.connected?.media).toMatchObject({ micOn: false, cameraOn: false });
  });

  it('máy chủ từ chối (đang bận...): trả về trạng thái rảnh và báo đúng lý do', async () => {
    const { controller, rooms } = setup({ invite: async () => ({ ok: false, error: 'busy', message: 'Người này đang trong một cuộc gọi khác.' }) });
    controller.beginStart(CONV, 'audio', 'Bình');
    await controller.confirmPreview({ micOn: true, cameraOn: false });
    expect(controller.getSnapshot().phase).toBe('idle');
    expect(controller.getSnapshot().error).toBe('Người này đang trong một cuộc gọi khác.');
    expect(rooms).toHaveLength(0);
  });

  it('không nối được LiveKit: rời cuộc gọi phía máy chủ và báo lỗi, không kẹt ở "đang vào"', async () => {
    const { controller, calls } = setup();
    // Phòng giả lỗi khi nối.
    (controller as unknown as { deps: { createRoom: unknown } }).deps.createRoom = (handlers: CallRoomHandlers) => {
      const room = new FakeRoom(handlers);
      room.connect = async () => {
        throw new Error('down');
      };
      return room;
    };
    controller.beginStart(CONV, 'audio', 'Bình');
    await controller.confirmPreview({ micOn: true, cameraOn: false });
    expect(controller.getSnapshot().phase).toBe('idle');
    expect(controller.getSnapshot().error).toContain('máy chủ cuộc gọi');
    expect(calls).toContain('end:call-1:');
  });

  it('đang trong cuộc gọi hoặc tính năng tắt thì không bắt đầu cuộc khác', async () => {
    const { controller } = setup();
    controller.beginStart(CONV, 'audio', 'Bình');
    controller.beginStart(CONV, 'audio', 'Chi');
    expect(controller.getSnapshot().error).toContain('đang trong một cuộc gọi');
    const off = setup();
    off.controller.setConfig({ enabled: false, maxParticipants: 50 });
    off.controller.beginStart(CONV, 'audio', 'Bình');
    expect(off.controller.getSnapshot().phase).toBe('idle');
    expect(off.controller.getSnapshot().error).toContain('chưa được bật');
  });
});

describe('CallController: cuộc gọi đến', () => {
  const incoming = (over: Partial<CallState> = {}) => ({
    call: state({ initiatorId: PEER, hostId: PEER, participants: [{ userId: PEER, status: 'joined' }, { userId: ME, status: 'invited' }], ...over }),
    ringTimeoutMs: 45_000,
  });

  it('nhận ngay: dùng mic/camera theo lần trước (camera chỉ bật khi cuộc video và lần trước đang bật)', async () => {
    const { controller, rooms } = setup();
    window.localStorage.setItem('ep-call-devices', JSON.stringify({ micOn: true, cameraOn: true, micId: 'm9' }));
    const fresh = new CallController({ me: ME, api: { ...(controller as unknown as { deps: { api: CallApi } }).deps.api }, createRoom: (h) => (rooms.push(new FakeRoom(h)), rooms.at(-1)!), nameOf: () => 'x', listDevices: async () => NO_DEVICES });
    fresh.setConfig({ enabled: true, maxParticipants: 50 });
    fresh.onIncoming(incoming());
    fresh.beginAccept(false);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fresh.getSnapshot().phase).toBe('in-call');
    expect(rooms.at(-1)!.connected?.media).toMatchObject({ micOn: true, cameraOn: true, micId: 'm9' });
  });

  it('cuộc thoại đến: không bật camera dù lần trước đang bật', async () => {
    const { controller, rooms } = setup();
    window.localStorage.setItem('ep-call-devices', JSON.stringify({ micOn: true, cameraOn: true }));
    const c2 = new CallController({ me: ME, api: (controller as unknown as { deps: { api: CallApi } }).deps.api, createRoom: (h) => (rooms.push(new FakeRoom(h)), rooms.at(-1)!), nameOf: () => 'x', listDevices: async () => NO_DEVICES });
    c2.setConfig({ enabled: true, maxParticipants: 50 });
    c2.onIncoming(incoming({ media: 'audio' }));
    c2.beginAccept(false);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(rooms.at(-1)!.connected?.media).toMatchObject({ cameraOn: false });
  });

  it('nhận qua màn xem trước: mở xem trước, chỉ nhận khi xác nhận; huỷ xem trước thì từ chối', async () => {
    const { controller, calls } = setup();
    controller.onIncoming(incoming());
    expect(controller.getSnapshot().incoming?.call.callId).toBe('call-1');
    controller.beginAccept(true);
    expect(controller.getSnapshot().phase).toBe('preview');
    expect(controller.getSnapshot().preview?.kind).toBe('accept');
    controller.cancelPreview();
    expect(calls).toContain('decline:call-1');
    expect(controller.getSnapshot().phase).toBe('idle');
  });

  it('từ chối cuộc gọi đến', async () => {
    const { controller, calls } = setup();
    controller.onIncoming(incoming());
    await controller.decline();
    expect(calls).toContain('decline:call-1');
    expect(controller.getSnapshot().incoming).toBeNull();
  });

  it('người gọi huỷ / hết giờ chuông: tắt chuông và báo cuộc gọi nhỡ; nhận ở thiết bị khác: tắt chuông và báo', () => {
    const { controller } = setup();
    controller.onIncoming(incoming());
    controller.onState({ ...incoming().call, status: 'ended', endReason: 'cancelled', participants: [{ userId: PEER, status: 'left' }, { userId: ME, status: 'missed' }] });
    expect(controller.getSnapshot().incoming).toBeNull();
    expect(controller.getSnapshot().notice).toBe('Cuộc gọi video nhỡ từ Bình.');
    controller.onIncoming(incoming({ callId: 'call-2' }));
    controller.onState({ ...incoming({ callId: 'call-2' }).call, status: 'active', participants: [{ userId: PEER, status: 'joined' }, { userId: ME, status: 'joined' }] });
    expect(controller.getSnapshot().incoming).toBeNull();
    expect(controller.getSnapshot().notice).toContain('thiết bị khác');
  });

  it('máy chủ báo nơi đổ chuông: vắng = "all"; "desktop" (trợ lý đang đổ chuông) rồi trợ lý rớt thì nhận lại "all" và chuyển sang đổ chuông', () => {
    jest.useFakeTimers();
    try {
      const { controller } = setup();
      controller.onIncoming(incoming());
      expect(controller.getSnapshot().incoming?.ringOn).toBe('all');
      controller.dismissIncoming();

      controller.onIncoming({ ...incoming(), ringOn: 'desktop' });
      expect(controller.getSnapshot().incoming?.ringOn).toBe('desktop');
      // Gửi trùng "desktop" không đổi gì.
      controller.onIncoming({ ...incoming(), ringOn: 'desktop' });
      expect(controller.getSnapshot().incoming?.ringOn).toBe('desktop');
      jest.advanceTimersByTime(20_000);
      controller.onIncoming({ ...incoming(), ringTimeoutMs: 25_000, ringOn: 'all' });
      expect(controller.getSnapshot().incoming).toMatchObject({ ringOn: 'all', ringTimeoutMs: 25_000 });
      // Hẹn giờ tự tắt chuông tính lại theo thời gian còn lại.
      jest.advanceTimersByTime(27_000);
      expect(controller.getSnapshot().incoming).not.toBeNull();
      jest.advanceTimersByTime(2_000);
      expect(controller.getSnapshot().incoming).toBeNull();

      // Đang đổ chuông "all" thì không quay về "desktop"; cuộc khác đến giữa chừng không đè.
      controller.onIncoming(incoming({ callId: 'call-3' }));
      controller.onIncoming({ ...incoming({ callId: 'call-3' }), ringOn: 'desktop' });
      controller.onIncoming({ ...incoming({ callId: 'call-4' }), ringOn: 'all' });
      expect(controller.getSnapshot().incoming).toMatchObject({ ringOn: 'all', call: { callId: 'call-3' } });
    } finally {
      jest.useRealTimers();
    }
  });

  it('đang trong cuộc gọi thì cuộc đến khác bị bỏ qua (máy chủ đã báo bận cho người gọi)', async () => {
    const { controller } = setup();
    controller.beginStart(CONV, 'audio', 'Bình');
    controller.onIncoming(incoming());
    expect(controller.getSnapshot().incoming).toBeNull();
  });
});

describe('CallController: trong cuộc gọi', () => {
  async function inCall(overrides: Partial<CallApi> = {}) {
    const ctx = setup(overrides);
    ctx.controller.beginStart(CONV, 'video', 'Bình');
    await ctx.controller.confirmPreview({ micOn: true, cameraOn: true });
    return ctx;
  }

  it('tắt/bật mic, camera, chia sẻ màn hình, giơ tay: đi qua phòng và phản ánh vào trạng thái; nhớ mic/camera cho lần sau', async () => {
    const { controller, rooms } = await inCall();
    await controller.toggleMic();
    expect(rooms[0]!.micEnabled).toBe(false);
    expect(controller.getSnapshot().micOn).toBe(false);
    await controller.toggleCamera();
    expect(controller.getSnapshot().cameraOn).toBe(false);
    expect(JSON.parse(window.localStorage.getItem('ep-call-devices')!)).toMatchObject({ micOn: false, cameraOn: false });
    await controller.toggleScreen();
    expect(controller.getSnapshot().screenOn).toBe(true);
    await controller.toggleHand();
    expect(controller.getSnapshot().handUp).toBe(true);
    expect(rooms[0]!.hand).toBe(true);
  });

  it('mic bị app khác chiếm: báo lỗi tiếng Việt, không sập', async () => {
    const { controller, rooms } = await inCall();
    rooms[0]!.failMic = true;
    await controller.toggleMic();
    expect(controller.getSnapshot().error).toContain('đang được ứng dụng khác sử dụng');
  });

  it('chat trong cuộc gọi: tin mình gửi hiện ngay và đi qua phòng; tin người khác tăng số chưa đọc cho tới khi mở khung chat', async () => {
    const { controller, rooms } = await inCall();
    await controller.sendChat('  Xin chào cả nhà  ');
    expect(controller.getSnapshot().chat.map((m) => m.text)).toEqual(['Xin chào cả nhà']);
    expect(rooms[0]!.sent).toHaveLength(1);
    rooms[0]!.handlers.onChat({ id: 'm', from: PEER, text: 'Chào', at: 'now' });
    expect(controller.getSnapshot().unreadChat).toBe(1);
    controller.setChatOpen(true);
    expect(controller.getSnapshot().unreadChat).toBe(0);
    rooms[0]!.handlers.onChat({ id: 'm2', from: PEER, text: 'Ok', at: 'now' });
    expect(controller.getSnapshot().unreadChat).toBe(0);
    await controller.sendChat('   ');
    expect(controller.getSnapshot().chat).toHaveLength(3);
  });

  it('chủ phòng: mời thêm, tắt mic, mời ra, kết thúc cho tất cả đều đi qua máy chủ; lỗi của máy chủ hiện cho người dùng', async () => {
    const moderate = jest.fn().mockResolvedValue({ ok: true, call: state() });
    const add = jest.fn().mockResolvedValue({ ok: true, call: state({ mode: 'room' }) });
    const { controller, calls } = await inCall({ moderate, add });
    expect(await controller.addPeople([THIRD])).toBe(true);
    expect(add).toHaveBeenCalledWith('call-1', [THIRD]);
    expect(controller.getSnapshot().call?.mode).toBe('room');
    await controller.moderate(PEER, 'mute');
    expect(moderate).toHaveBeenCalledWith('call-1', PEER, 'mute');
    expect(controller.getSnapshot().notice).toBe('Đã tắt micro của Bình.');
    await controller.endForAll();
    expect(calls).toContain('end:call-1:all');
    const denied = await inCall({ add: async () => ({ ok: false, error: 'forbidden', message: 'Chỉ chủ phòng mới mời thêm người.' }) });
    expect(await denied.controller.addPeople([THIRD])).toBe(false);
    expect(denied.controller.getSnapshot().error).toBe('Chỉ chủ phòng mới mời thêm người.');
  });

  it('bị chủ phòng mời ra: dọn phòng và báo; chủ phòng đổi thì cờ chủ phòng đổi theo', async () => {
    const { controller, rooms } = await inCall();
    controller.onState(state({ status: 'active', hostId: PEER, participants: [{ userId: ME, status: 'joined' }, { userId: PEER, status: 'joined' }] }));
    expect(controller.getSnapshot().isHost).toBe(false);
    controller.onState(state({ status: 'active', hostId: PEER, participants: [{ userId: ME, status: 'left' }, { userId: PEER, status: 'joined' }] }));
    expect(controller.getSnapshot().phase).toBe('ended');
    expect(controller.getSnapshot().ended?.reason).toBe('removed');
    expect(rooms[0]!.disconnected).toBe(true);
  });

  it('cuộc gọi kết thúc: tóm tắt thời lượng, dọn phòng; người gọi ghi một dòng lịch sử vào hội thoại', async () => {
    const { controller, rooms, history } = await inCall();
    controller.onState(
      state({ status: 'ended', endReason: 'hangup', answeredAt: '2026-12-05T03:00:05.000Z', endedAt: '2026-12-05T03:05:17.000Z', participants: [{ userId: ME, status: 'left' }, { userId: PEER, status: 'left' }] }),
    );
    const s = controller.getSnapshot();
    expect(s.phase).toBe('ended');
    expect(s.ended?.text).toBe('Cuộc gọi đã kết thúc · 05:12');
    expect(rooms[0]!.disconnected).toBe(true);
    expect(history).toEqual([[CONV, 'Cuộc gọi video · 05:12']]);
    controller.dismissEnded();
    expect(controller.getSnapshot().phase).toBe('idle');
  });

  it('cuộc gọi nhỡ, bị từ chối, bị huỷ: ghi lịch sử đúng câu; người nhận không ghi lịch sử', async () => {
    for (const [reason, text] of [
      ['timeout', 'Cuộc gọi video nhỡ'],
      ['declined', 'Cuộc gọi video bị từ chối'],
      ['cancelled', 'Cuộc gọi video đã huỷ'],
    ] as const) {
      const { controller, history } = await inCall();
      controller.onState(state({ status: 'ended', endReason: reason, participants: [{ userId: ME, status: 'left' }, { userId: PEER, status: 'missed' }] }));
      expect(history).toEqual([[CONV, text]]);
    }
    const callee = setup();
    callee.controller.onIncoming({ call: state({ initiatorId: PEER, hostId: PEER, participants: [{ userId: PEER, status: 'joined' }, { userId: ME, status: 'invited' }] }), ringTimeoutMs: 45_000 });
    callee.controller.beginAccept(false);
    await new Promise((resolve) => setTimeout(resolve, 0));
    callee.controller.onState(state({ status: 'ended', endReason: 'hangup', initiatorId: PEER, hostId: PEER, answeredAt: '2026-12-05T03:00:05.000Z', endedAt: '2026-12-05T03:01:05.000Z', participants: [{ userId: PEER, status: 'left' }, { userId: ME, status: 'left' }] }));
    expect(callee.history).toHaveLength(0);
  });

  it('thiết bị bị rút khi đang gọi: quay về thiết bị mặc định và báo', async () => {
    const lists = { mics: [{ deviceId: 'a', kind: 'audioinput', label: 'A' }], cameras: [], speakers: [] } as never;
    const ctx = setup();
    window.localStorage.setItem('ep-call-devices', JSON.stringify({ micOn: true, cameraOn: false, micId: 'da-rut' }));
    const c = new CallController({
      me: ME,
      api: (ctx.controller as unknown as { deps: { api: CallApi } }).deps.api,
      createRoom: (h) => (ctx.rooms.push(new FakeRoom(h)), ctx.rooms.at(-1)!),
      nameOf: () => 'x',
      listDevices: async () => lists,
    });
    await c.refreshDevices();
    expect(c.getSnapshot().prefs.micId).toBeUndefined();
    expect(c.getSnapshot().notice).toContain('rút ra');
  });

  it('định dạng thời lượng', () => {
    expect(formatDuration(0)).toBe('00:00');
    expect(formatDuration(312_000)).toBe('05:12');
    expect(formatDuration(3_723_000)).toBe('1:02:03');
  });
});

describe('CallController: nhận cuộc gọi ở cửa sổ riêng (socket chưa nối ngay)', () => {
  const offline = { ok: false, error: 'unavailable', message: 'Chưa kết nối máy chủ, vui lòng kiểm tra mạng rồi thử lại.' } as const;
  const invitedCall = () => state({ initiatorId: PEER, hostId: PEER, status: 'ringing', participants: [{ userId: PEER, status: 'joined' }, { userId: ME, status: 'invited' }] });

  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('socket chưa nối lúc mở cửa sổ: chờ rồi nhận được, KHÔNG báo "đã kết thúc"', async () => {
    const heartbeat = jest.fn().mockResolvedValueOnce(offline).mockResolvedValueOnce(offline).mockResolvedValue({ ok: true, call: invitedCall() });
    const { controller } = setup({ heartbeat });
    const done = controller.beginAcceptRemote('call-1', true);
    await jest.advanceTimersByTimeAsync(1_000);
    await done;
    expect(heartbeat).toHaveBeenCalledTimes(3);
    expect(controller.getSnapshot().phase).toBe('preview');
    expect(controller.getSnapshot().ended).toBeNull();
  });

  it('chờ hết hạn mà vẫn chưa nối: báo lỗi kết nối đúng nghĩa, không nói cuộc gọi đã kết thúc', async () => {
    const heartbeat = jest.fn().mockResolvedValue(offline);
    const { controller } = setup({ heartbeat });
    const done = controller.beginAcceptRemote('call-1', false);
    await jest.advanceTimersByTimeAsync(20_000);
    await done;
    expect(controller.getSnapshot().phase).toBe('ended');
    expect(controller.getSnapshot().ended?.text).toContain('Chưa kết nối máy chủ');
  });

  it('cuộc gọi thật sự đã hết / đã nhận nơi khác: báo ngay, không chờ', async () => {
    const heartbeat = jest.fn().mockResolvedValue({ ok: false, error: 'not_found', message: 'Cuộc gọi không còn.' });
    const { controller } = setup({ heartbeat });
    await controller.beginAcceptRemote('call-1', false);
    expect(heartbeat).toHaveBeenCalledTimes(1);
    expect(controller.getSnapshot().ended?.text).toContain('đã kết thúc hoặc đã được nhận ở nơi khác');
  });
});
