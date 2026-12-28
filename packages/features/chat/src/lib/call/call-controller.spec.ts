import type { CallState } from '@enterprise-platform/contracts-realtime';
import type { CallApi } from './call-api';
import { MeetingApiError, type Meeting, type MeetingApi } from './meeting-api';
import { CallController, formatDuration, type RecorderHandle, type RecordingDeps } from './call-controller';
import type { RecordingSaveResult } from './call-recording';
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
  /** Tín hiệu "đang ghi âm" đã gửi cho cả phòng. */
  recordingSignals: boolean[] = [];
  /** Người khác đang có mặt trong phòng (ngoài mình). */
  others: string[] = [];
  files: { messageId: string; file: File }[] = [];
  failFile = false;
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
  async sendRecordingSignal(recording: boolean) {
    this.recordingSignals.push(recording);
  }
  async sendFile(transfer: { messageId: string; file: File }, onProgress: (progress: number) => void) {
    if (this.failFile) throw new Error('đứt');
    onProgress(0.5);
    this.files.push(transfer);
  }
  tracks: MediaStreamTrack[] = [];
  audioTracks() {
    return this.tracks;
  }
  participants(): CallParticipantView[] {
    return [
      { identity: ME, name: 'Tôi', isLocal: true, speaking: false, micOn: this.micEnabled, cameraOn: this.cameraEnabled, screenOn: false },
      ...this.others.map((identity) => ({ identity, name: identity, isLocal: false, speaking: false, micOn: true, cameraOn: false, screenOn: false })),
    ];
  }
  activeSpeakers() {
    return [];
  }
}

function setup(overrides: Partial<CallApi> = {}, meetingApi?: MeetingApi, recording?: RecordingDeps) {
  const rooms: FakeRoom[] = [];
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
    ringing: async () => [],
  };
  const api = { ...base, ...overrides };
  const controller = new CallController({
    me: ME,
    api,
    ...(meetingApi ? { meetingApi } : {}),
    ...(recording ? { recording } : {}),
    createRoom: (handlers) => {
      const room = new FakeRoom(handlers);
      rooms.push(room);
      return room;
    },
    nameOf: (id) => (id === PEER ? 'Bình' : id === THIRD ? 'Chi' : 'Tôi'),
    listDevices: async () => NO_DEVICES,
  });
  controller.setConfig({ enabled: true, maxParticipants: 50 });
  return { controller, rooms, calls };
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

  it('người nhận đang bận: hiện màn máy bận (không tắt lặng lẽ), không vào phòng', async () => {
    const { controller, rooms } = setup({ invite: async () => ({ ok: false, error: 'busy', message: 'Người này đang trong một cuộc gọi khác.' }) });
    controller.beginStart(CONV, 'audio', 'Bình');
    await controller.confirmPreview({ micOn: true, cameraOn: false });
    expect(controller.getSnapshot().phase).toBe('ended');
    // Như Zalo: máy bận thì có "Gọi lại".
    expect(controller.getSnapshot().ended).toEqual({ text: 'Người này đang trong một cuộc gọi khác.', reason: 'busy', canRedial: true });
    expect(rooms).toHaveLength(0);
    controller.dismissEnded();
    expect(controller.getSnapshot().phase).toBe('idle');
  });

  it('máy chủ từ chối vì lý do khác: trả về trạng thái rảnh và báo đúng lý do', async () => {
    const { controller, rooms } = setup({ invite: async () => ({ ok: false, error: 'forbidden', message: 'Bạn không thuộc cuộc trò chuyện này.' }) });
    controller.beginStart(CONV, 'audio', 'Bình');
    await controller.confirmPreview({ micOn: true, cameraOn: false });
    expect(controller.getSnapshot().phase).toBe('idle');
    expect(controller.getSnapshot().error).toBe('Bạn không thuộc cuộc trò chuyện này.');
    expect(rooms).toHaveLength(0);
  });

  it('không nối được LiveKit sau mọi lần thử: rời cuộc gọi phía máy chủ, báo "không kết nối được" kèm Gọi lại, không kẹt ở "đang vào"', async () => {
    jest.useFakeTimers();
    try {
      const { controller, calls } = setup();
      let attempts = 0;
      // Phòng giả lỗi khi nối.
      (controller as unknown as { deps: { createRoom: unknown } }).deps.createRoom = (handlers: CallRoomHandlers) => {
        const room = new FakeRoom(handlers);
        room.connect = async () => {
          attempts += 1;
          throw new Error('down');
        };
        return room;
      };
      controller.beginStart(CONV, 'audio', 'Bình');
      const done = controller.confirmPreview({ micOn: true, cameraOn: false });
      await jest.advanceTimersByTimeAsync(5_000);
      await done;
      expect(attempts).toBe(3);
      expect(controller.getSnapshot().phase).toBe('ended');
      expect(controller.getSnapshot().ended).toMatchObject({ reason: 'join_timeout', canRedial: true });
      expect(controller.getSnapshot().ended?.text).toContain('máy chủ cuộc gọi');
      expect(calls).toContain('end:call-1:');
    } finally {
      jest.useRealTimers();
    }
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

  it('tắt/bật mic, camera, chia sẻ màn hình: đi qua phòng và phản ánh vào trạng thái; nhớ mic/camera cho lần sau', async () => {
    const { controller, rooms } = await inCall();
    await controller.toggleMic();
    expect(rooms[0]!.micEnabled).toBe(false);
    expect(controller.getSnapshot().micOn).toBe(false);
    await controller.toggleCamera();
    expect(controller.getSnapshot().cameraOn).toBe(false);
    expect(JSON.parse(window.localStorage.getItem('ep-call-devices')!)).toMatchObject({ micOn: false, cameraOn: false });
    await controller.toggleScreen();
    expect(controller.getSnapshot().screenOn).toBe(true);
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

  describe('chat tệp trong cuộc gọi', () => {
    const MB = 1024 * 1024;
    const joinedBoth = () => state({ status: 'active', participants: [{ userId: ME, status: 'joined' }, { userId: PEER, status: 'joined' }] });
    const fileOf = (name: string, size = 10, type = '') => {
      const file = new File(['x'.repeat(Math.min(size, 10))], name, { type });
      Object.defineProperty(file, 'size', { value: size });
      return file;
    };
    let urlCount = 0;
    const revoke = jest.fn();
    beforeEach(() => {
      urlCount = 0;
      revoke.mockClear();
      Object.assign(URL, { createObjectURL: jest.fn(() => `blob:test/${(urlCount += 1)}`), revokeObjectURL: revoke });
    });
    async function ready() {
      const ctx = await inCall();
      ctx.controller.onState(joinedBoth());
      return ctx;
    }

    it('gửi tệp: đi qua phòng (byte stream), tin có thẻ tệp, hiện ngay cho người gửi, có tiến độ rồi "ready"; không tạo gì khác', async () => {
      const { controller, rooms } = await ready();
      const pdf = fileOf('Báo giá.pdf', 2 * MB, 'application/pdf');
      await controller.sendFiles([pdf]);
      const s = controller.getSnapshot();
      expect(rooms[0]!.files).toHaveLength(1);
      expect(rooms[0]!.files[0]!.file).toBe(pdf);
      const message = s.chat[0]!;
      expect(message.from).toBe(ME);
      expect(message.text).toBe('');
      expect(message.file).toEqual({ id: message.id, name: 'Báo giá.pdf', size: 2 * MB, type: 'application/pdf' });
      expect(message.id).toBe(`${ME}:${rooms[0]!.files[0]!.messageId}`);
      expect(s.chatFiles[message.id]).toEqual({ status: 'ready', progress: 1, available: true });
      expect(controller.fileUrl(message.id)).toBe('blob:test/1');
      expect(controller.fileUrl(message.id)).toBe('blob:test/1');
      expect(urlCount).toBe(1);
    });

    it('gửi tệp bị đứt giữa chừng: thẻ báo lỗi và báo bằng tiếng Việt, nhưng người gửi vẫn xem lại được tệp của mình', async () => {
      const { controller, rooms } = await ready();
      rooms[0]!.failFile = true;
      await controller.sendFiles([fileOf('a.pdf')]);
      const id = controller.getSnapshot().chat[0]!.id;
      expect(controller.getSnapshot().chatFiles[id]).toMatchObject({ status: 'failed', available: true });
      expect(controller.getSnapshot().error).toBe('Chưa gửi được tệp a.pdf.');
    });

    it('từ chối tệp quá 20 MB, tệp rỗng, loại chạy được; báo lỗi tiếng Việt, tệp hợp lệ cùng lượt vẫn gửi', async () => {
      const { controller, rooms } = await ready();
      await controller.sendFiles([fileOf('lớn.pdf', 20 * MB + 1), fileOf('rỗng.txt', 0), fileOf('virus.exe', 5, 'application/x-msdownload'), fileOf('trang.html', 5), fileOf('ok.png', 5, 'image/png')]);
      expect(rooms[0]!.files.map((f) => f.file.name)).toEqual(['ok.png']);
      const error = controller.getSnapshot().error!;
      expect(error).toContain('lớn.pdf: vượt quá 20 MB');
      expect(error).toContain('rỗng.txt: tệp rỗng');
      expect(error).toContain('virus.exe: loại tệp này không gửi được');
      expect(error).toContain('trang.html: loại tệp này không gửi được');
      expect(controller.getSnapshot().chat).toHaveLength(1);
      // Đúng 20 MB thì được.
      await controller.sendFiles([fileOf('vừa.zip', 20 * MB)]);
      expect(rooms[0]!.files).toHaveLength(2);
    });

    it('quá 5 tệp một lượt: không gửi tệp nào; chưa vào cuộc thì không gửi', async () => {
      const { controller, rooms } = await ready();
      await controller.sendFiles(Array.from({ length: 6 }, (_, i) => fileOf(`f${i}.txt`)));
      expect(rooms[0]!.files).toHaveLength(0);
      expect(controller.getSnapshot().error).toBe('Mỗi lượt chỉ gửi tối đa 5 tệp.');
      const idle = setup();
      await idle.controller.sendFiles([fileOf('a.txt')]);
      expect(idle.controller.getSnapshot().chat).toHaveLength(0);
    });

    it('bộ nhớ chứa tệp của cuộc gọi có trần: vượt thì từ chối tệp mới', async () => {
      const { controller, rooms } = await ready();
      for (let i = 0; i < 10; i += 1) await controller.sendFiles([fileOf(`f${i}.zip`, 20 * MB)]);
      expect(rooms[0]!.files).toHaveLength(10);
      await controller.sendFiles([fileOf('them.zip', 20 * MB)]);
      expect(rooms[0]!.files).toHaveLength(10);
      expect(controller.getSnapshot().error).toContain('Bộ nhớ chứa tệp');
    });

    it('nhận tệp: tin có thẻ "đang nhận", tính chưa đọc, tiến độ, xong thì có nội dung để xem trước; tên được làm sạch', async () => {
      const { controller, rooms } = await ready();
      const h = rooms[0]!.handlers;
      const id = `${PEER}:m1`;
      expect(h.onFileStart({ id, from: PEER, name: '..\\..\\thư mục/Hợp đồng.pdf', size: 1000, type: 'application/pdf' })).toBe(true);
      let s = controller.getSnapshot();
      expect(s.chat[0]).toMatchObject({ id, from: PEER, text: '', file: { name: 'Hợp đồng.pdf', size: 1000, type: 'application/pdf' } });
      expect(s.chatFiles[id]).toEqual({ status: 'receiving', progress: 0, available: false });
      expect(s.unreadChat).toBe(1);
      expect(controller.fileUrl(id)).toBeNull();
      h.onFileProgress(id, 0.4);
      expect(controller.getSnapshot().chatFiles[id]!.progress).toBe(0.4);
      h.onFileDone(id, new Blob([new Uint8Array(1000)], { type: 'application/pdf' }));
      s = controller.getSnapshot();
      expect(s.chatFiles[id]).toEqual({ status: 'ready', progress: 1, available: true });
      expect(controller.fileUrl(id)).toBe('blob:test/1');
    });

    it('nhận tệp: bỏ qua tệp từ người không thuộc cuộc, quá cỡ, loại cấm, của chính mình, trùng id; tệp nhận thiếu byte bị báo lỗi', async () => {
      const { controller, rooms } = await ready();
      const h = rooms[0]!.handlers;
      const base = { from: PEER, name: 'a.pdf', size: 100, type: 'application/pdf' };
      expect(h.onFileStart({ ...base, id: `${THIRD}:x`, from: THIRD })).toBe(false);
      expect(h.onFileStart({ ...base, id: `${ME}:x`, from: ME })).toBe(false);
      expect(h.onFileStart({ ...base, id: `${PEER}:big`, size: 20 * MB + 1 })).toBe(false);
      expect(h.onFileStart({ ...base, id: `${PEER}:zero`, size: 0 })).toBe(false);
      expect(h.onFileStart({ ...base, id: `${PEER}:exe`, name: 'x.exe', type: 'application/x-msdownload' })).toBe(false);
      expect(controller.getSnapshot().chat).toHaveLength(0);
      expect(h.onFileStart({ ...base, id: `${PEER}:ok` })).toBe(true);
      expect(h.onFileStart({ ...base, id: `${PEER}:ok` })).toBe(false);
      h.onFileDone(`${PEER}:ok`, new Blob([new Uint8Array(50)]));
      expect(controller.getSnapshot().chatFiles[`${PEER}:ok`]!.status).toBe('failed');
      expect(controller.fileUrl(`${PEER}:ok`)).toBeNull();
    });

    it('tin chữ trên kênh chat không được tự khai có tệp', async () => {
      const { controller, rooms } = await ready();
      rooms[0]!.handlers.onChat({ id: 'm', from: PEER, text: 'Chào', at: 'now', file: { id: 'm', name: 'a.pdf', size: 1, type: 'application/pdf' } });
      expect(controller.getSnapshot().chat[0]!.file).toBeUndefined();
    });

    it('mất phòng giữa chừng: tệp đang gửi/nhận dở bị đánh dấu lỗi, tệp đã nhận xong giữ nguyên', async () => {
      const { controller, rooms } = await ready();
      const h = rooms[0]!.handlers;
      h.onFileStart({ id: `${PEER}:a`, from: PEER, name: 'a.pdf', size: 10, type: 'application/pdf' });
      h.onFileDone(`${PEER}:a`, new Blob([new Uint8Array(10)]));
      h.onFileStart({ id: `${PEER}:b`, from: PEER, name: 'b.pdf', size: 10, type: 'application/pdf' });
      h.onDisconnected('lost');
      await new Promise((resolve) => setTimeout(resolve, 0));
      const files = controller.getSnapshot().chatFiles;
      expect(files[`${PEER}:a`]!.status).toBe('ready');
      expect(files[`${PEER}:b`]!.status).toBe('failed');
    });

    it('cuộc gọi kết thúc: chat (tin, tệp) bị xoá sạch, URL blob được thu hồi, cuộc gọi sau bắt đầu trống', async () => {
      const { controller, rooms } = await ready();
      await controller.sendChat('Xin chào');
      await controller.sendFiles([fileOf('a.pdf', 10, 'application/pdf')]);
      const id = `${PEER}:z`;
      rooms[0]!.handlers.onFileStart({ id, from: PEER, name: 'b.png', size: 10, type: 'image/png' });
      rooms[0]!.handlers.onFileDone(id, new Blob([new Uint8Array(10)]));
      const urls = [controller.fileUrl(controller.getSnapshot().chat[1]!.id), controller.fileUrl(id)];
      expect(urls).toEqual(['blob:test/1', 'blob:test/2']);
      expect(controller.getSnapshot().chat).toHaveLength(3);
      controller.onState(state({ status: 'ended', endReason: 'hangup', participants: [{ userId: ME, status: 'left' }, { userId: PEER, status: 'left' }] }));
      const s = controller.getSnapshot();
      expect(s.phase).toBe('ended');
      expect(s.chat).toEqual([]);
      expect(s.chatFiles).toEqual({});
      expect(s.unreadChat).toBe(0);
      expect(revoke.mock.calls.map((call) => call[0]).sort()).toEqual(['blob:test/1', 'blob:test/2']);
      expect(controller.fileUrl(id)).toBeNull();
      controller.dismissEnded();
      controller.beginStart(CONV, 'video', 'Bình');
      await controller.confirmPreview({ micOn: true, cameraOn: true });
      expect(controller.getSnapshot().chat).toEqual([]);
    });

    it('rời cuộc gọi do bị mời ra cũng xoá chat; chat quá 300 tin thì bỏ tin cũ kèm tệp của chúng', async () => {
      const { controller, rooms } = await ready();
      await controller.sendFiles([fileOf('a.pdf')]);
      const first = controller.getSnapshot().chat[0]!.id;
      controller.fileUrl(first);
      for (let i = 0; i < 300; i += 1) rooms[0]!.handlers.onChat({ id: `t${i}`, from: PEER, text: String(i), at: 'now' });
      const s = controller.getSnapshot();
      expect(s.chat).toHaveLength(300);
      expect(s.chatFiles[first]).toBeUndefined();
      expect(revoke).toHaveBeenCalledWith('blob:test/1');
      controller.onState(state({ status: 'active', hostId: PEER, participants: [{ userId: ME, status: 'left' }, { userId: PEER, status: 'joined' }] }));
      expect(controller.getSnapshot().chat).toEqual([]);
    });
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

  it('cuộc gọi với khách (ERP Connect): mời thêm khách của hội thoại đi kèm `customerIds`', async () => {
    const add = jest.fn().mockResolvedValue({ ok: true, call: state({ mode: 'room' }) });
    const { controller } = await inCall({ add });
    expect(await controller.addPeople([THIRD], ['cccccccc-0000-4000-8000-00000000000b'])).toBe(true);
    expect(add).toHaveBeenCalledWith('call-1', [THIRD], ['cccccccc-0000-4000-8000-00000000000b']);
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

  it('cuộc gọi kết thúc: tóm tắt thời lượng, dọn phòng', async () => {
    const { controller, rooms } = await inCall();
    controller.onState(
      state({ status: 'ended', endReason: 'hangup', answeredAt: '2026-12-05T03:00:05.000Z', endedAt: '2026-12-05T03:05:17.000Z', participants: [{ userId: ME, status: 'left' }, { userId: PEER, status: 'left' }] }),
    );
    const s = controller.getSnapshot();
    expect(s.phase).toBe('ended');
    expect(s.ended?.text).toBe('Cuộc gọi đã kết thúc · 05:12');
    expect(rooms[0]!.disconnected).toBe(true);
    controller.dismissEnded();
    expect(controller.getSnapshot().phase).toBe('idle');
  });

  it('cuộc gọi nhỡ, bị từ chối, bị huỷ: người gọi thấy đúng lời báo, KHÔNG có gì ghi vào hội thoại (bộ điều khiển không còn phụ thuộc ghi lịch sử)', async () => {
    for (const [reason, text] of [
      ['timeout', 'Không ai bắt máy.'],
      ['declined', 'Người nhận đã từ chối cuộc gọi.'],
      ['cancelled', 'Cuộc gọi đã huỷ.'],
    ] as const) {
      const { controller } = await inCall();
      expect(Object.keys((controller as unknown as { deps: object }).deps)).not.toContain('postHistory');
      controller.onState(state({ status: 'ended', endReason: reason, participants: [{ userId: ME, status: 'left' }, { userId: PEER, status: 'missed' }] }));
      expect(controller.getSnapshot().ended?.text).toBe(text);
    }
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

describe('CallController: nhặt cuộc gọi đang đổ chuông', () => {
  const ringingItem = (over: Partial<CallState> = {}, ringTimeoutMs = 30_000, ringOn?: 'all' | 'desktop') => ({
    call: state({ initiatorId: PEER, hostId: PEER, participants: [{ userId: PEER, status: 'joined' }, { userId: ME, status: 'invited' }], ...over }),
    ringTimeoutMs,
    ...(ringOn ? { ringOn } : {}),
  });

  it('có cuộc đang chuông: hiện hộp Nhận/Từ chối với thời gian chuông còn lại', async () => {
    const { controller } = setup({ ringing: async () => [ringingItem()] });
    await controller.pickupRinging();
    expect(controller.getSnapshot().incoming).toMatchObject({ ringTimeoutMs: 30_000, ringOn: 'all' });
    expect(controller.getSnapshot().incoming?.call.callId).toBe('call-1');
  });

  it('theo ringOn của máy chủ: "desktop" thì chỉ là chỉ báo im', async () => {
    const { controller } = setup({ ringing: async () => [ringingItem({}, 30_000, 'desktop')] });
    await controller.pickupRinging();
    expect(controller.getSnapshot().incoming?.ringOn).toBe('desktop');
  });

  it('không có cuộc nào thì không hiện gì', async () => {
    const { controller } = setup({ ringing: async () => [] });
    await controller.pickupRinging();
    expect(controller.getSnapshot().incoming).toBeNull();
  });

  it('API lỗi hoặc 404 (trả rỗng) thì bỏ qua lặng lẽ, không báo lỗi', async () => {
    const { controller } = setup({
      ringing: async () => {
        throw new Error('mạng');
      },
    });
    await controller.pickupRinging();
    expect(controller.getSnapshot().incoming).toBeNull();
    expect(controller.getSnapshot().error).toBeNull();
  });

  it('trùng cuộc đã hiện (tín hiệu realtime tới trước) thì không đổi gì, chuông không bị đặt lại', async () => {
    const { controller } = setup({ ringing: async () => [ringingItem({}, 10_000)] });
    controller.onIncoming({ call: ringingItem().call, ringTimeoutMs: 45_000 });
    await controller.pickupRinging();
    expect(controller.getSnapshot().incoming?.ringTimeoutMs).toBe(45_000);
  });

  it('cuộc đang chuông ở trợ lý (desktop) mà máy chủ nay báo "all" thì chuyển sang đổ chuông', async () => {
    const { controller } = setup({ ringing: async () => [ringingItem({}, 20_000, 'all')] });
    controller.onIncoming({ ...ringingItem(), ringOn: 'desktop' });
    await controller.pickupRinging();
    expect(controller.getSnapshot().incoming).toMatchObject({ ringOn: 'all', ringTimeoutMs: 20_000 });
  });

  it('đang trong cuộc gọi / xem trước thì không nhặt (không gọi máy chủ)', async () => {
    const ringing = jest.fn(async () => [ringingItem()]);
    const { controller } = setup({ ringing });
    controller.beginStart(CONV, 'audio', 'Bình');
    await controller.pickupRinging();
    expect(ringing).not.toHaveBeenCalled();
    expect(controller.getSnapshot().incoming).toBeNull();
  });

  it('bỏ qua cuộc của chính mình, cuộc mình không còn ở trạng thái được mời và cuộc chuông còn dưới 2 giây', async () => {
    const mine = ringingItem({ initiatorId: ME, hostId: ME, participants: [{ userId: ME, status: 'joined' }, { userId: PEER, status: 'invited' }] });
    const answered = ringingItem({ callId: 'call-2', participants: [{ userId: PEER, status: 'joined' }, { userId: ME, status: 'joined' }] });
    const almostOver = ringingItem({ callId: 'call-3' }, 1_500);
    const { controller } = setup({ ringing: async () => [mine, answered, almostOver] });
    await controller.pickupRinging();
    expect(controller.getSnapshot().incoming).toBeNull();
  });

  it('cuộc vừa từ chối / vừa nhận ở trang này không bị nhặt lại dù máy chủ chưa kịp cập nhật', async () => {
    const { controller } = setup({ ringing: async () => [ringingItem()] });
    await controller.pickupRinging();
    await controller.decline();
    await controller.pickupRinging();
    expect(controller.getSnapshot().incoming).toBeNull();
    // Tab khác báo đã xử lý cuộc khác (kể cả khi tab này chưa kịp có hộp chuông): cũng nhớ.
    const other = setup({ ringing: async () => [ringingItem({ callId: 'call-9' })] });
    other.controller.dismissIncoming('call-9');
    await other.controller.pickupRinging();
    expect(other.controller.getSnapshot().incoming).toBeNull();
  });

  it('nhiều cuộc cùng chuông: hiện cuộc đầu, cuộc sau không đè', async () => {
    const { controller } = setup({ ringing: async () => [ringingItem(), ringingItem({ callId: 'call-2' })] });
    await controller.pickupRinging();
    expect(controller.getSnapshot().incoming?.call.callId).toBe('call-1');
  });

  it('chuông tự tắt theo thời gian còn lại (cộng 3 giây dự phòng)', async () => {
    jest.useFakeTimers();
    try {
      const { controller } = setup({ ringing: async () => [ringingItem({}, 5_000)] });
      await controller.pickupRinging();
      expect(controller.getSnapshot().incoming).not.toBeNull();
      jest.advanceTimersByTime(8_100);
      expect(controller.getSnapshot().incoming).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('CallController: họp bằng link', () => {
  const meeting: Meeting = { id: 'm1', code: 'k7m2x9qp4t', url: 'https://erp.svndts.com/meet/k7m2x9qp4t', title: 'Giao ban tuần', createdBy: PEER };
  const room = (over: Partial<CallState> = {}) =>
    state({ mode: 'room', status: 'active', initiatorId: PEER, hostId: PEER, participants: [{ userId: PEER, status: 'joined' }, { userId: ME, status: 'joined' }], ...over });
  const fakeMeetings = (over: Partial<MeetingApi> = {}): MeetingApi & { joined: string[] } => {
    const joined: string[] = [];
    return {
      joined,
      create: async () => meeting,
      mine: async () => [meeting],
      byCode: async () => meeting,
      remove: async () => undefined,
      join: async (code) => (joined.push(code), { call: room() }),
      ...over,
    };
  };

  it('mở cuộc họp: hỏi máy chủ theo mã rồi vào màn xem trước, CHƯA vào phòng', async () => {
    const api = fakeMeetings();
    const { controller, rooms } = setup({}, api);
    await expect(controller.beginMeeting(meeting.code)).resolves.toEqual({ ok: true });
    const snap = controller.getSnapshot();
    expect(snap.phase).toBe('preview');
    expect(snap.preview).toEqual({ kind: 'meeting', meeting });
    expect(snap.meeting).toEqual(meeting);
    expect(api.joined).toEqual([]);
    expect(rooms).toHaveLength(0);
  });

  it('Tham gia: vào phòng bằng `join` của cuộc họp, dùng luôn thẻ máy chủ trả kèm, người vào sau không phải chủ phòng', async () => {
    const tokenCalls: string[] = [];
    const api = fakeMeetings({
      join: async () => ({ call: room(), token: { url: 'wss://lk-meet', token: 'jwt-meet', roomName: 'meet', identity: ME, isHost: false } }),
    });
    const { controller, rooms } = setup({ token: async (id) => (tokenCalls.push(id), { url: 'wss://x', token: 'x', roomName: 'r', identity: ME, isHost: true }) }, api);
    await controller.beginMeeting(meeting.code);
    await controller.confirmPreview({ micOn: true, cameraOn: false });
    const snap = controller.getSnapshot();
    expect(snap.phase).toBe('in-call');
    expect(snap.isHost).toBe(false);
    expect(snap.meeting?.title).toBe('Giao ban tuần');
    expect(rooms[0]!.connected).toMatchObject({ url: 'wss://lk-meet', token: 'jwt-meet' });
    expect(tokenCalls).toEqual([]);
  });

  it('máy chủ không trả thẻ kèm: xin thẻ như cuộc gọi; người tạo vào đầu tiên là chủ phòng và có quyền điều khiển', async () => {
    const calls: string[] = [];
    const api = fakeMeetings({ join: async () => ({ call: room({ hostId: ME, initiatorId: ME }) }) });
    const { controller } = setup(
      {
        token: async (id) => (calls.push(`token:${id}`), { url: 'wss://lk', token: 'jwt', roomName: 'r', identity: ME, isHost: true }),
        moderate: async (id, user, action) => (calls.push(`moderate:${id}:${user}:${action}`), { ok: true, call: room() }),
        end: async (id, all) => (calls.push(`end:${id}:${all ? 'all' : ''}`), { ok: true, call: room() }),
      },
      api,
    );
    await controller.beginMeeting(meeting.code);
    await controller.confirmPreview({ micOn: false, cameraOn: false });
    expect(controller.getSnapshot().isHost).toBe(true);
    await controller.moderate(PEER, 'mute');
    await controller.moderate(PEER, 'kick');
    await controller.endForAll();
    expect(calls).toEqual(['token:call-1', 'moderate:call-1:user-peer:mute', 'moderate:call-1:user-peer:kick', 'end:call-1:all']);
  });

  it('khách trong phòng (call.guests): tên khách tự đặt kèm "(Khách)", người trong công ty vẫn theo danh bạ', async () => {
    const GUEST = 'dddddddd-0000-4000-8000-000000000001';
    const api = fakeMeetings({
      join: async () => ({ call: room({ guests: { [GUEST]: 'Chị Lan' }, participants: [{ userId: PEER, status: 'joined' }, { userId: ME, status: 'joined' }, { userId: GUEST, status: 'joined' }] }) }),
    });
    const { controller } = setup({}, api);
    await controller.beginMeeting(meeting.code);
    await controller.confirmPreview({ micOn: false, cameraOn: false });
    const { nameOf } = controller.getSnapshot();
    expect(nameOf(GUEST)).toBe('Chị Lan (Khách)');
    expect(nameOf(PEER)).toBe('Bình');
    // Danh bạ đổi (tải xong) vẫn giữ tên khách.
    controller.setNameResolver(() => 'Danh bạ');
    expect(controller.getSnapshot().nameOf(GUEST)).toBe('Chị Lan (Khách)');
    expect(controller.getSnapshot().nameOf(PEER)).toBe('Danh bạ');
  });

  it('cuộc họp không có / không quyền: trả mã lỗi, không mở màn xem trước', async () => {
    const api = fakeMeetings({ byCode: async () => { throw new MeetingApiError('x', 404); } });
    const { controller } = setup({}, api);
    await expect(controller.beginMeeting('khongco123')).resolves.toMatchObject({ ok: false, status: 404, message: 'Cuộc họp không tồn tại hoặc bạn không có quyền.' });
    expect(controller.getSnapshot().phase).toBe('idle');
    expect(controller.getSnapshot().meeting).toBeNull();
  });

  it('chưa đăng nhập (401) trả đúng mã để trang chuyển tới đăng nhập', async () => {
    const api = fakeMeetings({ byCode: async () => { throw new MeetingApiError('hết hạn', 401); } });
    const { controller } = setup({}, api);
    await expect(controller.beginMeeting(meeting.code)).resolves.toMatchObject({ ok: false, status: 401 });
  });

  it('đang trong cuộc gọi khác hoặc tính năng tắt: không mở họp', async () => {
    const api = fakeMeetings();
    const { controller } = setup({}, api);
    controller.beginStart(CONV, 'audio', 'Bình');
    await expect(controller.beginMeeting(meeting.code)).resolves.toMatchObject({ ok: false, message: 'Bạn đang trong một cuộc gọi khác.' });
    const off = setup({}, api).controller;
    off.setConfig({ enabled: false, maxParticipants: 50 });
    await expect(off.beginMeeting(meeting.code)).resolves.toMatchObject({ ok: false });
  });

  it('vào phòng bị từ chối (đầy người...): báo lỗi của máy chủ, về trạng thái rảnh', async () => {
    const api = fakeMeetings({ join: async () => { throw new MeetingApiError('Phòng họp đã đủ người.', 409); } });
    const { controller } = setup({}, api);
    await controller.beginMeeting(meeting.code);
    await controller.confirmPreview({ micOn: false, cameraOn: false });
    expect(controller.getSnapshot().phase).toBe('idle');
    expect(controller.getSnapshot().error).toBe('Phòng họp đã đủ người.');
    expect(controller.getSnapshot().meeting).toBeNull();
  });

  it('huỷ xem trước thì quên cuộc họp; chủ phòng kết thúc thì lời báo nói "cuộc họp"', async () => {
    const api = fakeMeetings();
    const { controller } = setup({}, api);
    await controller.beginMeeting(meeting.code);
    controller.cancelPreview();
    expect(controller.getSnapshot().meeting).toBeNull();
    await controller.beginMeeting(meeting.code);
    await controller.confirmPreview({ micOn: false, cameraOn: false });
    controller.onState(room({ status: 'ended', endReason: 'host_ended' }));
    expect(controller.getSnapshot().ended?.text).toBe('Chủ phòng đã kết thúc cuộc họp.');
    controller.dismissEnded();
    expect(controller.getSnapshot().meeting).toBeNull();
  });

  it('nhận lời mời vào họp (call.add của chủ phòng): cửa sổ hiện như cuộc họp', async () => {
    const invited = { ...room(), meeting: { id: 'm1', code: 'k7m2x9qp4t', title: 'Giao ban tuần', ownerId: PEER } } as CallState;
    const { controller } = setup({ accept: async () => ({ ok: true, call: invited }) });
    controller.onIncoming({ call: state({ initiatorId: PEER, hostId: PEER, participants: [{ userId: PEER, status: 'joined' }, { userId: ME, status: 'invited' }] }), ringTimeoutMs: 45_000 });
    controller.beginAccept(false);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(controller.getSnapshot().meeting).toMatchObject({ code: 'k7m2x9qp4t', title: 'Giao ban tuần', createdBy: PEER });
  });
});

describe('CallController: ghi âm (chỉ trên máy người ghi)', () => {
  class FakeRecorder implements RecorderHandle {
    started = false;
    stopped = false;
    syncs = 0;
    failStart = false;
    size = 3;
    constructor(
      readonly tracks: () => readonly MediaStreamTrack[],
      readonly onError: (error: unknown) => void,
    ) {}
    async start() {
      if (this.failStart) throw new Error('không có AudioContext');
      this.started = true;
    }
    sync() {
      this.syncs += 1;
    }
    async stop() {
      this.stopped = true;
      return { blob: new Blob(['x'.repeat(this.size)], { type: 'audio/webm' }).slice(0, this.size), mimeType: 'audio/webm', extension: 'webm', durationMs: 65_000 };
    }
  }

  function withRecording(results: RecordingSaveResult[] = ['saved'], options: { failStart?: boolean; size?: number; api?: Partial<CallApi> } = {}) {
    const recorders: FakeRecorder[] = [];
    const saves: { name: string; mime: string; ext: string; size: number }[] = [];
    const deps: RecordingDeps = {
      create: (tracks, onError) => {
        const recorder = new FakeRecorder(tracks, onError);
        recorder.failStart = Boolean(options.failStart);
        if (options.size !== undefined) recorder.size = options.size;
        recorders.push(recorder);
        return recorder;
      },
      save: async (blob, name, mime, ext) => {
        saves.push({ name, mime, ext, size: blob.size });
        return results.shift() ?? 'saved';
      },
    };
    const ctx = setup(options.api ?? {}, undefined, deps);
    return { ...ctx, recorders, saves };
  }

  async function inCall(ctx: ReturnType<typeof withRecording>) {
    ctx.controller.beginStart(CONV, 'audio', 'Bình');
    await ctx.controller.confirmPreview({ micOn: true, cameraOn: false });
    ctx.controller.onState(state({ status: 'active', answeredAt: '2026-12-05T03:00:05.000Z', participants: [{ userId: ME, status: 'joined' }, { userId: PEER, status: 'joined' }] }));
  }

  it('không có ghi âm (trình duyệt không hỗ trợ): báo lỗi, không đổi trạng thái', async () => {
    const { controller } = setup();
    expect(controller.getSnapshot().recordingSupported).toBe(false);
    controller.beginStart(CONV, 'audio', 'Bình');
    await controller.confirmPreview({ micOn: true, cameraOn: false });
    await controller.startRecording();
    expect(controller.getSnapshot().recording.status).toBe('idle');
    expect(controller.getSnapshot().error).toMatch(/^Không ghi âm được/);
  });

  it('ghi: trộn đúng luồng của phòng, đồng bộ lại khi phòng đổi; dừng bằng tay thì mở luôn hộp lưu với tên mặc định', async () => {
    const ctx = withRecording(['saved']);
    await inCall(ctx);
    expect(ctx.controller.getSnapshot().recordingSupported).toBe(true);
    await ctx.controller.startRecording();
    const s = ctx.controller.getSnapshot();
    expect(s.recording.status).toBe('recording');
    expect(s.recording.startedAt).not.toBeNull();
    const recorder = ctx.recorders[0]!;
    expect(recorder.started).toBe(true);
    const track = { id: 't1', kind: 'audio' } as MediaStreamTrack;
    ctx.rooms[0]!.tracks = [track];
    expect(recorder.tracks()).toEqual([track]);
    ctx.rooms[0]!.handlers.onChange();
    expect(recorder.syncs).toBeGreaterThan(0);
    // Không chen vào chat; nhưng báo cả phòng mình đang ghi âm để mọi người thấy banner.
    expect(ctx.rooms[0]!.sent).toEqual([]);
    expect(ctx.rooms[0]!.recordingSignals).toEqual([true]);

    await ctx.controller.stopRecording();
    expect(ctx.rooms[0]!.recordingSignals).toEqual([true, false]);
    expect(recorder.stopped).toBe(true);
    expect(ctx.saves).toHaveLength(1);
    expect(ctx.saves[0]).toMatchObject({ mime: 'audio/webm', ext: 'webm', size: 3 });
    expect(ctx.saves[0]!.name).toMatch(/^ghi-am-binh-\d{8}-\d{4}\.webm$/);
    expect(ctx.controller.getSnapshot().recording.status).toBe('idle');
    expect(ctx.controller.getSnapshot().recordingSave).toBeNull();
    expect(ctx.controller.getSnapshot().notice).toBe('Đã lưu bản ghi âm về máy.');
  });

  it('có người mới vào phòng khi đang ghi: báo lại để họ cũng thấy banner (không báo lặp khi không có người mới)', async () => {
    const ctx = withRecording(['saved']);
    await inCall(ctx);
    await ctx.controller.startRecording();
    const room = ctx.rooms[0]!;
    room.handlers.onChange();
    expect(room.recordingSignals).toEqual([true]);
    room.others = [PEER];
    room.handlers.onChange();
    room.handlers.onChange();
    expect(room.recordingSignals).toEqual([true, true]);
  });

  it('người khác ghi âm: hiện trong recordingBy; họ dừng hoặc rời phòng thì mất; tín hiệu của chính mình bị bỏ qua', async () => {
    const ctx = withRecording(['saved']);
    await inCall(ctx);
    const room = ctx.rooms[0]!;
    room.others = [PEER];
    room.handlers.onChange();
    room.handlers.onRecordingSignal?.(PEER, true);
    expect(ctx.controller.getSnapshot().recordingBy).toEqual([PEER]);
    room.handlers.onRecordingSignal?.(ME, true);
    expect(ctx.controller.getSnapshot().recordingBy).toEqual([PEER]);
    room.handlers.onRecordingSignal?.(PEER, false);
    expect(ctx.controller.getSnapshot().recordingBy).toEqual([]);
    room.handlers.onRecordingSignal?.(PEER, true);
    room.others = [];
    room.handlers.onChange();
    expect(ctx.controller.getSnapshot().recordingBy).toEqual([]);
  });

  it('huỷ hộp chọn nơi lưu thì hỏi lại "Bỏ bản ghi âm này?"; Lưu thì mở lại hộp; Bỏ thì xoá khỏi bộ nhớ', async () => {
    const ctx = withRecording(['cancelled', 'cancelled']);
    await inCall(ctx);
    await ctx.controller.startRecording();
    await ctx.controller.stopRecording();
    expect(ctx.controller.getSnapshot().recordingSave).toMatchObject({ step: 'confirm-discard', busy: false, durationMs: 65_000, size: 3 });
    expect(ctx.controller.hasUnsavedRecording).toBe(true);
    await ctx.controller.saveRecording();
    expect(ctx.saves).toHaveLength(2);
    expect(ctx.controller.getSnapshot().recordingSave?.step).toBe('confirm-discard');
    ctx.controller.discardRecording();
    expect(ctx.controller.getSnapshot().recordingSave).toBeNull();
    expect(ctx.controller.hasUnsavedRecording).toBe(false);
  });

  it('cuộc gọi kết thúc khi đang ghi: tự dừng, KHÔNG mở hộp lưu (cần người dùng bấm), giữ bản ghi để hỏi nơi lưu', async () => {
    const ctx = withRecording(['downloaded']);
    await inCall(ctx);
    await ctx.controller.startRecording();
    ctx.controller.onState(state({ status: 'ended', endReason: 'hangup', answeredAt: '2026-12-05T03:00:05.000Z', endedAt: '2026-12-05T03:01:05.000Z' }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(ctx.controller.getSnapshot().phase).toBe('ended');
    expect(ctx.recorders[0]!.stopped).toBe(true);
    expect(ctx.saves).toHaveLength(0);
    expect(ctx.controller.getSnapshot().recordingSave).toMatchObject({ step: 'choose' });
    // Đóng màn "đã kết thúc" không làm mất bản ghi.
    ctx.controller.dismissEnded();
    expect(ctx.controller.getSnapshot().recordingSave).not.toBeNull();
    ctx.controller.askDiscardRecording();
    expect(ctx.controller.getSnapshot().recordingSave?.step).toBe('confirm-discard');
    await ctx.controller.saveRecording();
    expect(ctx.saves).toHaveLength(1);
    expect(ctx.controller.getSnapshot().recordingSave).toBeNull();
    expect(ctx.controller.getSnapshot().notice).toMatch(/tải bản ghi âm xuống/);
  });

  it('trình duyệt đòi thao tác người dùng thì quay về hộp "Lưu vào đâu?"; lỗi ghi tệp thì báo và cho chọn lại', async () => {
    const ctx = withRecording(['needs-gesture', 'failed', 'saved']);
    await inCall(ctx);
    await ctx.controller.startRecording();
    await ctx.controller.stopRecording();
    expect(ctx.controller.getSnapshot().recordingSave?.step).toBe('choose');
    await ctx.controller.saveRecording();
    expect(ctx.controller.getSnapshot().error).toMatch(/Không lưu được bản ghi âm/);
    expect(ctx.controller.getSnapshot().recordingSave?.step).toBe('choose');
    await ctx.controller.saveRecording();
    expect(ctx.controller.getSnapshot().recordingSave).toBeNull();
  });

  it('gói tắt ghi âm: máy chủ từ chối thì báo đúng thông báo của máy chủ, không ghi, cuộc gọi vẫn chạy', async () => {
    const authorizeRecording = jest.fn().mockRejectedValue(new Error('Ghi âm chưa bật cho gói của bạn. Liên hệ nâng gói.'));
    const ctx = withRecording(['saved'], { api: { authorizeRecording } });
    await inCall(ctx);
    await ctx.controller.startRecording();
    expect(authorizeRecording).toHaveBeenCalledTimes(1);
    expect(ctx.recorders).toHaveLength(0);
    expect(ctx.controller.getSnapshot().recording.status).toBe('idle');
    expect(ctx.controller.getSnapshot().error).toBe('Ghi âm chưa bật cho gói của bạn. Liên hệ nâng gói.');
    expect(ctx.controller.getSnapshot().phase).toBe('in-call');
  });

  it('máy chủ cho ghi (hoặc chưa có đường dẫn kiểm tra): ghi như cũ', async () => {
    const authorizeRecording = jest.fn().mockResolvedValue(undefined);
    for (const api of [{ authorizeRecording }, {}]) {
      const ctx = withRecording(['saved'], { api });
      await inCall(ctx);
      await ctx.controller.startRecording();
      expect(ctx.controller.getSnapshot().recording.status).toBe('recording');
    }
    expect(authorizeRecording).toHaveBeenCalledWith(expect.any(String));
  });

  it('lỗi khi bắt đầu: báo "Không ghi âm được", cuộc gọi vẫn chạy; đang chờ lưu thì chưa cho ghi tiếp', async () => {
    const failing = withRecording([], { failStart: true });
    await inCall(failing);
    await failing.controller.startRecording();
    expect(failing.controller.getSnapshot().recording.status).toBe('idle');
    expect(failing.controller.getSnapshot().error).toBe('Không ghi âm được: không có AudioContext.');
    expect(failing.controller.getSnapshot().phase).toBe('in-call');

    const ctx = withRecording(['cancelled']);
    await inCall(ctx);
    await ctx.controller.startRecording();
    await ctx.controller.stopRecording();
    await ctx.controller.startRecording();
    expect(ctx.recorders).toHaveLength(1);
    expect(ctx.controller.getSnapshot().error).toMatch(/lưu hoặc bỏ bản ghi âm trước/);
  });

  it('bản ghi trống thì báo lỗi, không hỏi lưu; MediaRecorder lỗi giữa chừng thì dừng và giữ phần đã ghi', async () => {
    const empty = withRecording([], { size: 0 });
    await inCall(empty);
    await empty.controller.startRecording();
    await empty.controller.stopRecording();
    expect(empty.controller.getSnapshot().recordingSave).toBeNull();
    expect(empty.controller.getSnapshot().error).toBe('Không ghi âm được: bản ghi trống.');

    const ctx = withRecording();
    await inCall(ctx);
    await ctx.controller.startRecording();
    ctx.recorders[0]!.onError(new Error('hết bộ nhớ'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(ctx.controller.getSnapshot().error).toMatch(/^Không ghi âm được: hết bộ nhớ/);
    expect(ctx.controller.getSnapshot().recordingSave).toMatchObject({ step: 'choose' });
    expect(ctx.saves).toHaveLength(0);
  });
});

describe('CallController: người gọi không kẹt "Đang gọi..." khi lỡ gói "đã nhận" qua socket', () => {
  const answered = (): CallState =>
    state({
      status: 'active',
      answeredAt: '2026-12-18T00:55:26.000Z',
      participants: [
        { userId: ME, status: 'joined' },
        { userId: PEER, status: 'joined' },
      ],
    });

  it('bên kia vào phòng LiveKit → hết "Đang gọi" ngay; gói "đang đổ chuông" cũ không kéo lại; gói thật thay thế', async () => {
    const { controller, rooms } = setup();
    controller.beginStart(CONV, 'audio', 'Bình');
    await controller.confirmPreview({ micOn: true, cameraOn: false });
    expect(controller.getSnapshot().call?.answeredAt).toBeUndefined();

    rooms[0]!.others = [PEER];
    rooms[0]!.handlers.onChange();
    expect(controller.getSnapshot().call?.answeredAt).toBeTruthy();
    expect(controller.getSnapshot().call?.participants.find((p) => p.userId === PEER)?.status).toBe('joined');

    controller.onState(state());
    expect(controller.getSnapshot().call?.answeredAt).toBeTruthy();

    controller.onState(answered());
    expect(controller.getSnapshot().call?.answeredAt).toBe('2026-12-18T00:55:26.000Z');
    controller.dispose();
  });

  it('chưa ai bắt máy: hỏi máy chủ mỗi 3 giây; nhịp tim trả "đã nhận" là cập nhật, rồi về nhịp tim thường', async () => {
    jest.useFakeTimers();
    try {
      let reply: CallState = state();
      const heartbeat = jest.fn(async () => ({ ok: true as const, call: reply }));
      const { controller } = setup({ heartbeat });
      controller.beginStart(CONV, 'audio', 'Bình');
      await controller.confirmPreview({ micOn: true, cameraOn: false });
      await jest.advanceTimersByTimeAsync(9_100);
      expect(heartbeat.mock.calls.length).toBeGreaterThanOrEqual(4);
      expect(controller.getSnapshot().call?.answeredAt).toBeUndefined();

      reply = answered();
      await jest.advanceTimersByTimeAsync(3_100);
      expect(controller.getSnapshot().call?.answeredAt).toBe('2026-12-18T00:55:26.000Z');

      heartbeat.mockClear();
      await jest.advanceTimersByTimeAsync(9_000);
      expect(heartbeat).not.toHaveBeenCalled();
      controller.dispose();
    } finally {
      jest.useRealTimers();
    }
  });
});
