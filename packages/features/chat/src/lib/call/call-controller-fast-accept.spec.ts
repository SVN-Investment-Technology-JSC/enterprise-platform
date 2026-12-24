import type { CallAck, CallState, CallTokenResponse } from '@enterprise-platform/contracts-realtime';
import type { CallApi } from './call-api';
import { CallController } from './call-controller';
import { NO_DEVICES } from './call-media';
import type { CallParticipantView, CallQuality, CallRoom, CallRoomHandlers } from './call-room';

/** Bắt máy nhanh (REST một lượt, làm nóng lúc đổ chuông), nghe được tiếng (trình duyệt chặn phát), giữ cuộc khi socket nối lại. */

const ME = 'user-me';
const PEER = 'user-peer';
const CALL = 'call-1';

function incomingCall(over: Partial<CallState> = {}): CallState {
  return {
    callId: CALL,
    conversationId: 'conv-1',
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
    startedAt: '2026-12-17T00:00:00.000Z',
    ...over,
  };
}
const activeCall = () =>
  incomingCall({ status: 'active', participants: [{ userId: PEER, status: 'joined' }, { userId: ME, status: 'joined' }] });
const TOKEN: CallTokenResponse = { url: 'wss://lk', token: 'jwt-rest', roomName: 'r', identity: ME, isHost: false };

class FakeRoom implements CallRoom {
  micEnabled = false;
  cameraEnabled = false;
  screenEnabled = false;
  connected: { url: string; token: string; media: unknown } | null = null;
  quality: CallQuality = 'excellent';
  startAudioCalls = 0;
  constructor(readonly handlers: CallRoomHandlers) {}
  async connect(url: string, token: string, media: { micOn: boolean; cameraOn: boolean }) {
    this.connected = { url, token, media };
    this.micEnabled = media.micOn;
  }
  disconnected = false;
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
    return [{ identity: ME, name: 'Tôi', isLocal: true, speaking: false, micOn: this.micEnabled, cameraOn: false, screenOn: false, quality: this.quality }];
  }
  activeSpeakers() {
    return [];
  }
  async startAudio() {
    this.startAudioCalls += 1;
    this.handlers.onAudioBlocked?.(false);
  }
}

function setup(overrides: Partial<CallApi> = {}) {
  const rooms: FakeRoom[] = [];
  const log: string[] = [];
  const prewarmed: (string | undefined)[] = [];
  const api: CallApi = {
    invite: async () => ({ ok: true, call: incomingCall() }),
    accept: async (id) => (log.push(`socket-accept:${id}`), { ok: true, call: activeCall() }),
    decline: async (id) => (log.push(`decline:${id}`), { ok: true, call: incomingCall() }),
    end: async (id) => (log.push(`end:${id}`), { ok: true, call: activeCall() }),
    add: async () => ({ ok: true, call: activeCall() }),
    moderate: async () => ({ ok: true, call: activeCall() }),
    heartbeat: async (id) => (log.push(`heartbeat:${id}`), { ok: true, call: activeCall() }),
    token: async (id) => (log.push(`token:${id}`), { ...TOKEN, token: 'jwt-socket-path' }),
    config: async () => ({ enabled: true, maxParticipants: 50 }),
    ringing: async () => [],
    acceptWithToken: async (id) => (log.push(`rest-accept:${id}`), { ack: { ok: true, call: activeCall() }, token: TOKEN }),
    endOnUnload: (id) => void log.push(`beacon-end:${id}`),
    ...overrides,
  };
  const controller = new CallController({
    me: ME,
    api,
    createRoom: (handlers) => {
      const room = new FakeRoom(handlers);
      rooms.push(room);
      return room;
    },
    nameOf: (id) => (id === PEER ? 'Bình' : 'Tôi'),
    listDevices: async () => NO_DEVICES,
    prewarm: (url) => void prewarmed.push(url),
  });
  controller.setConfig({ enabled: true, maxParticipants: 50, liveKitUrl: 'wss://lk' });
  return { controller, rooms, log, prewarmed };
}

beforeEach(() => window.localStorage.clear());

describe('Bắt máy nhanh', () => {
  it('đang đổ chuông: làm nóng LiveKit (địa chỉ từ calls/config) nhưng KHÔNG mở phòng/micro trước khi bấm Nhận', () => {
    const { controller, rooms, prewarmed } = setup();
    controller.onIncoming({ call: incomingCall(), ringTimeoutMs: 45_000 });
    expect(prewarmed).toEqual(['wss://lk']);
    expect(rooms).toHaveLength(0);
  });

  it('bấm Nhận: một lượt REST nhận + thẻ, vào phòng bằng thẻ đó (không accept socket, không xin thẻ riêng)', async () => {
    const { controller, rooms, log } = setup();
    controller.onIncoming({ call: incomingCall(), ringTimeoutMs: 45_000 });
    controller.beginAccept(false);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(controller.getSnapshot().phase).toBe('in-call');
    expect(rooms[0]!.connected).toMatchObject({ url: 'wss://lk', token: 'jwt-rest', media: { micOn: true, cameraOn: false } });
    expect(log.filter((entry) => !entry.startsWith('heartbeat'))).toEqual([`rest-accept:${CALL}`]);
    // Nhịp tim ngay khi vào phòng (socket của trang này giữ mình trong cuộc).
    expect(log).toContain(`heartbeat:${CALL}`);
  });

  it('máy chủ cũ (REST 404 -> null): lùi về accept socket + xin thẻ như trước', async () => {
    const { controller, rooms, log } = setup({ acceptWithToken: async () => null });
    controller.onIncoming({ call: incomingCall(), ringTimeoutMs: 45_000 });
    controller.beginAccept(false);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(log).toEqual(expect.arrayContaining([`socket-accept:${CALL}`, `token:${CALL}`]));
    expect(rooms[0]!.connected?.token).toBe('jwt-socket-path');
  });

  it('cửa sổ cuộc gọi mới mở (Nhận ở tab khác): nhận ngay bằng REST, KHÔNG chờ socket nối', async () => {
    const heartbeat = jest.fn<Promise<CallAck>, [string]>().mockResolvedValue({ ok: false, error: 'unavailable', message: 'Chưa kết nối máy chủ.' });
    const { controller, rooms, log } = setup({ heartbeat });
    await controller.beginAcceptRemote(CALL, false);
    expect(controller.getSnapshot().phase).toBe('in-call');
    expect(rooms[0]!.connected?.token).toBe('jwt-rest');
    expect(log).toEqual([`rest-accept:${CALL}`]);
  });

  it('cửa sổ mới mở mà cuộc đã hết / nhận ở nơi khác: báo rõ, không vào phòng', async () => {
    const { controller, rooms } = setup({ acceptWithToken: async () => ({ ack: { ok: false, error: 'ended', message: 'Cuộc gọi đã kết thúc.' } }) });
    await controller.beginAcceptRemote(CALL, false);
    expect(controller.getSnapshot().phase).toBe('ended');
    expect(controller.getSnapshot().ended?.text).toContain('đã kết thúc');
    expect(rooms).toHaveLength(0);
  });

  it('nhận qua màn xem trước: bấm "Tham gia" cũng nhận bằng REST một lượt', async () => {
    const { controller, rooms, log } = setup();
    controller.onIncoming({ call: incomingCall(), ringTimeoutMs: 45_000 });
    controller.beginAccept(true);
    await controller.confirmPreview({ micOn: true, cameraOn: false });
    expect(log).toContain(`rest-accept:${CALL}`);
    expect(log).not.toContain(`socket-accept:${CALL}`);
    expect(rooms[0]!.connected?.token).toBe('jwt-rest');
  });
});

describe('Nghe được tiếng và giữ cuộc gọi', () => {
  async function inCall(overrides: Partial<CallApi> = {}) {
    const s = setup(overrides);
    await s.controller.beginAcceptRemote(CALL, false);
    return s;
  }

  it('trình duyệt chặn phát tiếng: snapshot báo audioBlocked, startAudio (trong cú bấm) mở lại', async () => {
    const { controller, rooms } = await inCall();
    rooms[0]!.handlers.onAudioBlocked?.(true);
    expect(controller.getSnapshot().audioBlocked).toBe(true);
    controller.startAudio();
    await Promise.resolve();
    expect(rooms[0]!.startAudioCalls).toBe(1);
    expect(controller.getSnapshot().audioBlocked).toBe(false);
  });

  it('chất lượng mạng của mình lên snapshot (để hiện "Mạng yếu")', async () => {
    const { controller, rooms } = await inCall();
    rooms[0]!.quality = 'poor';
    rooms[0]!.handlers.onChange();
    expect(controller.getSnapshot().quality).toBe('poor');
  });

  it('realtime nối lại: nhịp tim ngay; nhịp tim báo cuộc đã kết thúc (lỡ call.state) thì kết thúc ở đây', async () => {
    const ended = { ...activeCall(), status: 'ended' as const, endReason: 'hangup' as const, endedAt: '2026-12-17T00:01:00.000Z', answeredAt: '2026-12-17T00:00:10.000Z' };
    const heartbeat = jest.fn<Promise<CallAck>, [string]>().mockResolvedValue({ ok: true, call: activeCall() });
    const { controller } = await inCall({ heartbeat });
    heartbeat.mockClear();
    heartbeat.mockResolvedValueOnce({ ok: true, call: ended });
    controller.resync();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(heartbeat).toHaveBeenCalledWith(CALL);
    expect(controller.getSnapshot().phase).toBe('ended');
  });

  it('đóng trang giữa cuộc gọi: báo rời bằng beacon (không đợi máy chủ hết thời gian chờ)', async () => {
    const { controller, log } = await inCall();
    controller.leaveOnUnload();
    expect(log).toContain(`beacon-end:${CALL}`);
  });
});

describe('Có người gọi lúc mình đang bận', () => {
  it('nhận call.state "máy bận" của cuộc khác: báo một lần "X vừa gọi cho bạn lúc bạn đang bận"', async () => {
    const { controller } = setup();
    await controller.beginAcceptRemote(CALL, false);
    const busy: CallState = {
      ...incomingCall({ callId: 'call-2', status: 'ended', endReason: 'busy' }),
      participants: [
        { userId: PEER, status: 'left' },
        { userId: ME, status: 'busy' },
      ],
    };
    controller.onState(busy);
    expect(controller.getSnapshot().notice).toBe('Bình vừa gọi thoại cho bạn lúc bạn đang bận.');
    // Cuộc đang nghe không bị ảnh hưởng.
    expect(controller.getSnapshot().phase).toBe('in-call');
    expect(controller.getSnapshot().call?.callId).toBe(CALL);
  });
});

describe('Cuộc gọi với KHÁCH (ERP Connect) trên lớp cuộc gọi của nhân viên', () => {
  const CUSTOMER = 'customer-1';
  const connectRef = { conversationId: 'connect-conv', customerId: CUSTOMER, customerName: 'Chị Mai', staffName: null, callerType: 'customer' as const, tenantCode: 'savina', businessName: 'SAVINA' };

  it('gọi khách: màn xem trước rồi socket connect.call.invite (không phải call.invite của chat nội bộ)', async () => {
    const calls: string[] = [];
    const { controller } = setup({
      invite: async () => (calls.push('invite'), { ok: true, call: incomingCall() }),
      inviteConnect: async (id, media) => (calls.push(`connect:${id}:${media}`), { ok: true, call: incomingCall({ conversationId: undefined, connect: { ...connectRef, callerType: 'staff' } }) }),
    });
    controller.beginStart('connect-conv', 'video', 'Chị Mai', { connect: true });
    expect(controller.getSnapshot().preview).toMatchObject({ kind: 'start', connect: true });
    await controller.confirmPreview({ micOn: true, cameraOn: true });
    expect(calls).toEqual(['connect:connect-conv:video']);
  });

  it('khách gọi đến: tên khách lấy từ cuộc gọi (khách không có trong danh bạ nhân viên)', () => {
    const { controller } = setup();
    controller.onIncoming({
      call: incomingCall({ conversationId: undefined, connect: connectRef, initiatorId: CUSTOMER, participants: [{ userId: CUSTOMER, status: 'joined' }, { userId: ME, status: 'invited' }] }),
      ringTimeoutMs: 45_000,
    });
    expect(controller.getSnapshot().nameOf(CUSTOMER)).toBe('Chị Mai');
    expect(controller.getSnapshot().nameOf(PEER)).toBe('Bình');
  });
});
