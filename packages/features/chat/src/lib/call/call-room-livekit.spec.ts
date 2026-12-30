import { CALL_FILE_ATTR_ID, CALL_FILE_MAX_BYTES, CALL_FILE_TOPIC } from '@enterprise-platform/contracts-realtime';
import { TextDecoder as NodeTextDecoder, TextEncoder as NodeTextEncoder } from 'util';
import type { CallRoomHandlers } from './call-room';

/** Phòng LiveKit giả: chỉ đủ để thử đường gửi/nhận tệp của lớp bọc (không có mạng). */
const mockRoom = {
  handlers: new Map<string, (reader: unknown, sender: { identity: string }) => void>(),
  listeners: new Map<string, (...args: unknown[]) => void>(),
  remoteParticipants: new Map<string, unknown>(),
  streamBytes: jest.fn(),
  localAudio: new Map<string, unknown>(),
  /** Thứ tự các việc khi vào phòng (để kiểm micro mở song song với nối phòng). */
  order: [] as string[],
  connect: jest.fn(),
  setMicrophoneEnabled: jest.fn(),
  createLocalAudioTrack: jest.fn(),
  setScreenShareEnabled: jest.fn(),
  canPlaybackAudio: true,
  startAudio: jest.fn(),
};
jest.mock('livekit-client', () => ({
  ConnectionState: {},
  DisconnectReason: {},
  RoomEvent: new Proxy({}, { get: (_target, key) => String(key) }),
  Track: { Source: { Microphone: 'microphone', Camera: 'camera', ScreenShare: 'screen_share' }, Kind: { Audio: 'audio', Video: 'video' } },
  VideoPresets: { h180: {}, h360: {}, h540: { resolution: {} } },
  createLocalAudioTrack: (...args: unknown[]) => mockRoom.createLocalAudioTrack(...args),
  Room: class {
    remoteParticipants = mockRoom.remoteParticipants;
    localParticipant = {
      identity: 'me',
      name: 'Tôi',
      isLocal: true,
      isSpeaking: false,
      isMicrophoneEnabled: true,
      connectionQuality: 'good',
      getTrackPublication: () => undefined,
      streamBytes: mockRoom.streamBytes,
      audioTrackPublications: mockRoom.localAudio,
      setMicrophoneEnabled: mockRoom.setMicrophoneEnabled,
      setScreenShareEnabled: mockRoom.setScreenShareEnabled,
    };
    on(event: string, listener: (...args: unknown[]) => void) {
      mockRoom.listeners.set(event, listener);
      return this;
    }
    registerByteStreamHandler(topic: string, handler: (reader: unknown, sender: { identity: string }) => void) {
      mockRoom.handlers.set(topic, handler);
    }
    connect(...args: unknown[]) {
      return mockRoom.connect(...args);
    }
    get canPlaybackAudio() {
      return mockRoom.canPlaybackAudio;
    }
    startAudio() {
      return mockRoom.startAudio();
    }
    switchActiveDevice(kind: string) {
      mockRoom.order.push(kind);
      return Promise.resolve();
    }
  },
}));


// jsdom không có TextEncoder/TextDecoder (trình duyệt thật thì có); nạp lớp bọc sau khi bù.
Object.assign(globalThis, { TextEncoder: NodeTextEncoder, TextDecoder: NodeTextDecoder });
if (typeof Blob.prototype.arrayBuffer !== 'function') {
  Blob.prototype.arrayBuffer = function arrayBuffer(this: Blob) {
    return new Promise<ArrayBuffer>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as ArrayBuffer);
      reader.onerror = () => reject(reader.error);
      reader.readAsArrayBuffer(this);
    });
  };
}
type LiveKitCallRoomClass = typeof import('./call-room-livekit').LiveKitCallRoom;
let LiveKitCallRoom: LiveKitCallRoomClass;
beforeAll(async () => {
  ({ LiveKitCallRoom } = await import('./call-room-livekit'));
});

function setup() {
  const handlers = {
    onChange: jest.fn(),
    onChat: jest.fn(),
    onFileStart: jest.fn(() => true),
    onFileProgress: jest.fn(),
    onFileDone: jest.fn(),
    onFileFailed: jest.fn(),
    onConnection: jest.fn(),
    onDisconnected: jest.fn(),
    onDeviceError: jest.fn(),
  } satisfies CallRoomHandlers;
  const room = new LiveKitCallRoom(handlers);
  return { room, handlers };
}

/** Một stream nhận: lặp ra các mẩu; `cancelled` ghi nhận việc đóng sớm. */
function stream(info: { name?: string; size?: number; mimeType?: string; attributes?: Record<string, string>; id?: string }, chunks: Uint8Array[]) {
  const state = { cancelled: false };
  const reader = {
    info: { id: 'sid-1', name: 'a.pdf', mimeType: 'application/pdf', topic: CALL_FILE_TOPIC, timestamp: 0, ...info },
    [Symbol.asyncIterator]() {
      let index = 0;
      return {
        next: async () => (index < chunks.length ? { done: false as const, value: chunks[index++]! } : { done: true as const, value: undefined }),
        return: async () => {
          state.cancelled = true;
          return { done: true as const, value: undefined };
        },
      };
    },
  };
  return { reader, state };
}

const deliver = async (reader: unknown, identity: string) => {
  mockRoom.handlers.get(CALL_FILE_TOPIC)!(reader, { identity });
  await new Promise((resolve) => setTimeout(resolve, 0));
};

beforeEach(() => {
  mockRoom.handlers.clear();
  mockRoom.remoteParticipants.clear();
  mockRoom.remoteParticipants.set('peer', {});
  mockRoom.streamBytes.mockReset();
});

describe('LiveKitCallRoom: nhận tệp qua byte stream', () => {
  it('chỉ đăng ký đúng topic của chat tệp', () => {
    setup();
    expect([...mockRoom.handlers.keys()]).toEqual([CALL_FILE_TOPIC]);
  });

  it('nhận đủ byte: báo bắt đầu (id gắn người gửi, tên/loại làm sạch), tiến độ, rồi trao Blob; không tự mở gì', async () => {
    const { handlers } = setup();
    const { reader } = stream({ name: '..\\thư mục\\Hợp đồng.pdf', size: 6, attributes: { [CALL_FILE_ATTR_ID]: 'm-1' } }, [new Uint8Array([1, 2, 3]), new Uint8Array([4, 5, 6])]);
    await deliver(reader, 'peer');
    expect(handlers.onFileStart).toHaveBeenCalledWith({ id: 'peer:m-1', from: 'peer', name: 'Hợp đồng.pdf', size: 6, type: 'application/pdf' });
    expect(handlers.onFileProgress).toHaveBeenCalled();
    const blob = (handlers.onFileDone.mock.calls[0] as unknown as [string, Blob])[1];
    expect(handlers.onFileDone.mock.calls[0]![0]).toBe('peer:m-1');
    expect(blob.size).toBe(6);
    expect(blob.type).toBe('application/pdf');
    expect(handlers.onFileFailed).not.toHaveBeenCalled();
  });

  it('bỏ qua (đóng stream, không đọc) khi người gửi không có trong phòng, thiếu/quá dung lượng khai báo, hoặc bộ điều khiển từ chối', async () => {
    const { handlers } = setup();
    const cases = [
      ['lạ', { size: 5 }],
      ['peer', {}],
      ['peer', { size: 0 }],
      ['peer', { size: CALL_FILE_MAX_BYTES + 1 }],
    ] as const;
    for (const [identity, info] of cases) {
      const { reader, state } = stream(info, [new Uint8Array(5)]);
      await deliver(reader, identity);
      expect(state.cancelled).toBe(true);
    }
    expect(handlers.onFileStart).not.toHaveBeenCalled();
    handlers.onFileStart.mockReturnValueOnce(false as never);
    const { reader, state } = stream({ size: 5 }, [new Uint8Array(5)]);
    await deliver(reader, 'peer');
    expect(state.cancelled).toBe(true);
    expect(handlers.onFileDone).not.toHaveBeenCalled();
  });

  it('nhận thừa hoặc thiếu byte so với khai báo thì báo lỗi, không trao Blob', async () => {
    const { handlers } = setup();
    await deliver(stream({ size: 4, attributes: { [CALL_FILE_ATTR_ID]: 'a' } }, [new Uint8Array(3), new Uint8Array(3)]).reader, 'peer');
    await deliver(stream({ size: 10, attributes: { [CALL_FILE_ATTR_ID]: 'b' } }, [new Uint8Array(3)]).reader, 'peer');
    expect(handlers.onFileFailed.mock.calls.map((call) => call[0])).toEqual(['peer:a', 'peer:b']);
    expect(handlers.onFileDone).not.toHaveBeenCalled();
  });

  it('id tin không hợp lệ (ký tự lạ) thì dùng id của stream đã làm sạch; loại kịch bản khai báo thành loại chung', async () => {
    const { handlers } = setup();
    await deliver(stream({ id: 'sid/../x', name: 'lạ.abc', mimeType: 'text/html', size: 2, attributes: { [CALL_FILE_ATTR_ID]: 'a b:c' } }, [new Uint8Array(2)]).reader, 'peer');
    expect(handlers.onFileStart).toHaveBeenCalledWith(expect.objectContaining({ id: 'peer:sidx', type: 'application/octet-stream' }));
  });
});

describe('LiveKitCallRoom: gửi tệp', () => {
  it('mở byte stream đúng topic kèm id tin, tên, loại, dung lượng; ghi từng mẩu rồi đóng, báo tiến độ tới 100%', async () => {
    const { room } = setup();
    const writer = { write: jest.fn(async () => undefined), close: jest.fn(async () => undefined) };
    mockRoom.streamBytes.mockResolvedValue(writer);
    const file = new File([new Uint8Array(150 * 1024)], 'Hình.png', { type: 'image/png' });
    const progress: number[] = [];
    await room.sendFile({ messageId: 'm-9', file }, (value) => progress.push(value));
    expect(mockRoom.streamBytes).toHaveBeenCalledWith({
      topic: CALL_FILE_TOPIC,
      name: 'Hình.png',
      mimeType: 'image/png',
      totalSize: 150 * 1024,
      attributes: { [CALL_FILE_ATTR_ID]: 'm-9' },
    });
    expect(writer.write).toHaveBeenCalledTimes(3);
    expect(writer.close).toHaveBeenCalledTimes(1);
    expect(progress.at(-1)).toBe(1);
  });

  it('ghi lỗi giữa chừng: đóng stream rồi ném lỗi để giao diện đánh dấu "gửi lỗi"', async () => {
    const { room } = setup();
    const writer = { write: jest.fn().mockRejectedValue(new Error('đứt')), close: jest.fn(async () => undefined) };
    mockRoom.streamBytes.mockResolvedValue(writer);
    await expect(room.sendFile({ messageId: 'm', file: new File(['xx'], 'a.txt') }, () => undefined)).rejects.toThrow('đứt');
    expect(writer.close).toHaveBeenCalled();
  });
});

describe('LiveKitCallRoom: luồng âm thanh để ghi âm', () => {
  afterEach(() => {
    mockRoom.localAudio.clear();
    mockRoom.remoteParticipants.clear();
  });

  it('gồm micro đang phát của mình và mọi luồng âm thanh ĐÃ NHẬN của người khác', () => {
    const t = (id: string, kind = 'audio') => ({ id, kind }) as MediaStreamTrack;
    mockRoom.localAudio.set('mic', { track: { mediaStreamTrack: t('mic') } });
    mockRoom.localAudio.set('empty', { track: undefined });
    mockRoom.remoteParticipants.set('peer', {
      audioTrackPublications: new Map([
        ['a', { isSubscribed: true, track: { mediaStreamTrack: t('peer-mic') } }],
        ['b', { isSubscribed: false, track: { mediaStreamTrack: t('peer-off') } }],
      ]),
    });
    const { room } = setup();
    expect(room.audioTracks().map((track) => track.id)).toEqual(['mic', 'peer-mic']);
  });
});

describe('LiveKitCallRoom: vào phòng nhanh và nghe được tiếng', () => {
  beforeEach(() => {
    mockRoom.order = [];
    mockRoom.canPlaybackAudio = true;
    mockRoom.connect.mockReset();
    mockRoom.setMicrophoneEnabled.mockReset().mockImplementation(async () => {
      mockRoom.order.push('mic');
      return {};
    });
    mockRoom.createLocalAudioTrack.mockReset();
    mockRoom.startAudio.mockReset();
  });

  it('chống vọng: micro mở SAU khi đã vào phòng và đã chọn loa, bằng đường chuẩn setMicrophoneEnabled (không mở micro riêng trước khi nối)', async () => {
    mockRoom.connect.mockImplementation(async () => {
      mockRoom.order.push('connect');
    });
    const { room } = setup();
    await room.connect('wss://lk', 'tok', { micOn: true, cameraOn: false, micId: 'mic-2', speakerId: 'spk-1' });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mockRoom.order).toEqual(['connect', 'audiooutput', 'mic']);
    expect(mockRoom.setMicrophoneEnabled).toHaveBeenCalledWith(true, { deviceId: 'mic-2' });
    expect(mockRoom.createLocalAudioTrack).not.toHaveBeenCalled();
  });

  it('vào phòng KHÔNG chờ micro (hộp xin quyền đang mở): connect xong trước, micro bật sau', async () => {
    let grant: () => void = () => undefined;
    mockRoom.connect.mockResolvedValue(undefined);
    mockRoom.setMicrophoneEnabled.mockImplementation(() => new Promise<void>((resolve) => (grant = resolve)));
    const { room, handlers } = setup();
    await room.connect('wss://lk', 'tok', { micOn: true, cameraOn: false });
    expect(mockRoom.setMicrophoneEnabled).toHaveBeenCalledWith(true, undefined);
    grant();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(handlers.onDeviceError).not.toHaveBeenCalled();
  });

  it('micro đã nhớ không còn: dùng micro mặc định', async () => {
    mockRoom.connect.mockResolvedValue(undefined);
    mockRoom.setMicrophoneEnabled.mockRejectedValueOnce(Object.assign(new Error('gone'), { name: 'OverconstrainedError' })).mockResolvedValueOnce({});
    const { room, handlers } = setup();
    await room.connect('wss://lk', 'tok', { micOn: true, cameraOn: false, micId: 'old-mic' });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mockRoom.setMicrophoneEnabled).toHaveBeenNthCalledWith(1, true, { deviceId: 'old-mic' });
    expect(mockRoom.setMicrophoneEnabled).toHaveBeenLastCalledWith(true, undefined);
    expect(handlers.onDeviceError).not.toHaveBeenCalled();
  });

  it('nối phòng hỏng thì không mở micro (không để đèn micro sáng)', async () => {
    mockRoom.connect.mockRejectedValue(new Error('ws fail'));
    const { room } = setup();
    await expect(room.connect('wss://lk', 'tok', { micOn: true, cameraOn: false })).rejects.toThrow('ws fail');
    await Promise.resolve();
    expect(mockRoom.setMicrophoneEnabled).not.toHaveBeenCalled();
  });

  it('micro hỏng vẫn vào phòng, báo lỗi thiết bị một lần', async () => {
    mockRoom.connect.mockResolvedValue(undefined);
    mockRoom.setMicrophoneEnabled.mockRejectedValue(Object.assign(new Error('denied'), { name: 'NotAllowedError' }));
    const { room, handlers } = setup();
    await room.connect('wss://lk', 'tok', { micOn: true, cameraOn: false, micId: 'mic-2' });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(handlers.onDeviceError).toHaveBeenCalledTimes(1);
    expect(handlers.onDeviceError).toHaveBeenCalledWith(expect.any(Error), 'audioinput');
    expect(mockRoom.setMicrophoneEnabled).toHaveBeenCalledTimes(1);
  });

  it('trình duyệt chặn phát tiếng: báo ngay khi vào phòng và khi trạng thái đổi; startAudio (trong cú bấm) mở lại', async () => {
    mockRoom.connect.mockResolvedValue(undefined);
    mockRoom.canPlaybackAudio = false;
    const onAudioBlocked = jest.fn();
    const { room } = setup();
    const withAudio = new (room.constructor as LiveKitCallRoomClass)({ ...setup().handlers, onAudioBlocked });
    await withAudio.connect('wss://lk', 'tok', { micOn: false, cameraOn: false });
    expect(onAudioBlocked).toHaveBeenLastCalledWith(true);
    mockRoom.startAudio.mockImplementation(async () => {
      mockRoom.canPlaybackAudio = true;
    });
    await withAudio.startAudio();
    expect(onAudioBlocked).toHaveBeenLastCalledWith(false);
    mockRoom.canPlaybackAudio = false;
    mockRoom.listeners.get('AudioPlaybackStatusChanged')?.();
    expect(onAudioBlocked).toHaveBeenLastCalledWith(true);
  });
});

describe('chia sẻ màn hình không làm vọng tiếng', () => {
  it('không lấy âm thanh hệ thống và không cho chọn chính tab đang gọi (cả hai đều chứa tiếng cuộc gọi); tắt thì không gửi tuỳ chọn', async () => {
    const { room } = setup();
    mockRoom.setScreenShareEnabled.mockResolvedValue({});
    await expect(room.setScreenShare(true)).resolves.toBe(true);
    expect(mockRoom.setScreenShareEnabled).toHaveBeenLastCalledWith(true, expect.objectContaining({ audio: true, systemAudio: 'exclude', selfBrowserSurface: 'exclude' }));
    await room.setScreenShare(false);
    expect(mockRoom.setScreenShareEnabled).toHaveBeenLastCalledWith(false, undefined);
  });
});

describe('LiveKitCallRoom: đo mở micro (mic_opening / mic_published / mic_failed)', () => {
  beforeEach(() => {
    mockRoom.connect.mockReset().mockResolvedValue(undefined);
    mockRoom.setMicrophoneEnabled.mockReset();
  });

  const withMic = () => {
    const onLocalMic = jest.fn();
    const room = new LiveKitCallRoom({ ...setup().handlers, onLocalMic });
    return { room, onLocalMic };
  };

  it('micro mở sau khi vào phòng: báo opening rồi published kèm thời gian; bật lại sau đó không báo nữa', async () => {
    mockRoom.setMicrophoneEnabled.mockResolvedValue({});
    const { room, onLocalMic } = withMic();
    await room.connect('wss://lk', 'tok', { micOn: true, cameraOn: false });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(onLocalMic.mock.calls.map(([event]) => event.stage)).toEqual(['opening', 'published']);
    expect(onLocalMic.mock.calls[1]![0]).toEqual({ stage: 'published', ms: expect.any(Number) });
    await room.setMic(false);
    await room.setMic(true);
    expect(onLocalMic).toHaveBeenCalledTimes(2);
  });

  it('bị từ chối quyền: opening rồi failed "permission" (không mang nội dung lỗi)', async () => {
    mockRoom.setMicrophoneEnabled.mockRejectedValue(Object.assign(new Error('Permission denied by system'), { name: 'NotAllowedError' }));
    const { room, onLocalMic } = withMic();
    await room.connect('wss://lk', 'tok', { micOn: true, cameraOn: false, micId: 'mic-2' });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(onLocalMic.mock.calls.map(([event]) => event)).toEqual([{ stage: 'opening' }, { stage: 'failed', reason: 'permission' }]);
  });

  it('mở micro quá 10 giây chưa phát: failed "timeout" (vẫn chờ tiếp); phát được sau đó vẫn báo published', async () => {
    jest.useFakeTimers();
    let grant: () => void = () => undefined;
    mockRoom.setMicrophoneEnabled.mockImplementation(() => new Promise<void>((resolve) => (grant = resolve)));
    const { room, onLocalMic } = withMic();
    await room.connect('wss://lk', 'tok', { micOn: true, cameraOn: false });
    await jest.advanceTimersByTimeAsync(9_999);
    expect(onLocalMic.mock.calls.map(([event]) => event.stage)).toEqual(['opening']);
    await jest.advanceTimersByTimeAsync(1);
    expect(onLocalMic.mock.calls.at(-1)![0]).toEqual({ stage: 'failed', reason: 'timeout' });
    await jest.advanceTimersByTimeAsync(3_000);
    grant();
    await jest.advanceTimersByTimeAsync(0);
    expect(onLocalMic.mock.calls.map(([event]) => event.stage)).toEqual(['opening', 'failed', 'published']);
    expect(onLocalMic.mock.calls.at(-1)![0].ms).toBeGreaterThanOrEqual(13_000);
    jest.useRealTimers();
  });

  it('micro đã nhớ không còn, micro mặc định chạy: opening rồi published (không báo hỏng); micro bị chiếm: failed "busy"', async () => {
    mockRoom.setMicrophoneEnabled.mockRejectedValueOnce(Object.assign(new Error('gone'), { name: 'OverconstrainedError' })).mockResolvedValueOnce({});
    const first = withMic();
    await first.room.connect('wss://lk', 'tok', { micOn: true, cameraOn: false, micId: 'old-mic' });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(first.onLocalMic.mock.calls.map(([event]) => event.stage)).toEqual(['opening', 'published']);

    mockRoom.setMicrophoneEnabled.mockReset().mockRejectedValue(Object.assign(new Error('Could not start audio source'), { name: 'NotReadableError' }));
    const second = withMic();
    await second.room.connect('wss://lk', 'tok', { micOn: true, cameraOn: false });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(second.onLocalMic.mock.calls.map(([event]) => event)).toEqual([{ stage: 'opening' }, { stage: 'failed', reason: 'busy' }]);
  });
});

describe('LiveKitCallRoom: tiếng thật của người kia (audioHeard, cuộc 1-1)', () => {
  afterEach(() => {
    jest.useRealTimers();
    mockRoom.remoteParticipants.clear();
  });

  /** Người kia trong phòng với luồng micro `track` (đã đăng ký) và số liệu nhận lần lượt theo `packets`. */
  function peerWith(packets: number[]) {
    const stats = jest.fn(async () => ({ type: 'audio', timestamp: 0, packetsReceived: packets.length > 1 ? packets.shift() : packets[0] }));
    const track = { kind: 'audio', sid: 'TR_mic', isMuted: false, attach: () => document.createElement('audio'), detach: () => undefined, getReceiverStats: stats, mediaStreamTrack: { muted: true, readyState: 'live' } };
    const publication = { kind: 'audio', trackSid: 'TR_mic', track, isMuted: false };
    const participant = {
      identity: 'peer',
      name: 'Bình',
      isLocal: false,
      isSpeaking: false,
      isMicrophoneEnabled: true,
      connectionQuality: 'good',
      getTrackPublication: (source: string) => (source === 'microphone' ? publication : undefined),
    };
    mockRoom.remoteParticipants.set('peer', participant);
    return { track, publication, participant, stats };
  }

  const peerView = (room: InstanceType<LiveKitCallRoomClass>) => room.participants().find((view) => view.identity === 'peer');

  it('đăng ký luồng tiếng chưa đủ: chỉ audioHeard khi số liệu nhận có gói tiếng; báo giao diện đổi', async () => {
    jest.useFakeTimers();
    mockRoom.connect.mockReset().mockResolvedValue(undefined);
    const { room, handlers } = setup();
    await room.connect('wss://lk', 'tok', { micOn: false, cameraOn: false }, { watchAudio: true });
    const { track, publication, participant, stats } = peerWith([0, 0, 5]);
    mockRoom.listeners.get('TrackSubscribed')!(track, publication, participant);
    await jest.advanceTimersByTimeAsync(0);
    expect(peerView(room)).toMatchObject({ audioReceived: true, audioHeard: false });
    handlers.onChange.mockClear();
    // Hỏi mỗi 300 ms như app mobile.
    await jest.advanceTimersByTimeAsync(299);
    expect(stats).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(400);
    expect(stats).toHaveBeenCalledTimes(3);
    expect(peerView(room)).toMatchObject({ audioReceived: true, audioHeard: true });
    expect(handlers.onChange).toHaveBeenCalled();
    // Có rồi thì thôi hỏi.
    await jest.advanceTimersByTimeAsync(2_000);
    expect(stats).toHaveBeenCalledTimes(3);
  });

  it('chưa có gói tiếng thì hỏi mãi (không trần thời gian, như mobile) tới khi có gói hoặc phòng đóng', async () => {
    jest.useFakeTimers();
    mockRoom.connect.mockReset().mockResolvedValue(undefined);
    const { room } = setup();
    await room.connect('wss://lk', 'tok', { micOn: false, cameraOn: false }, { watchAudio: true });
    const { track, publication, participant, stats } = peerWith([0]);
    mockRoom.listeners.get('TrackSubscribed')!(track, publication, participant);
    await jest.advanceTimersByTimeAsync(90_000);
    expect(stats.mock.calls.length).toBeGreaterThan(290);
    expect(peerView(room)?.audioHeard).toBe(false);
    mockRoom.listeners.get('Disconnected')!('CLIENT_INITIATED');
    const asked = stats.mock.calls.length;
    await jest.advanceTimersByTimeAsync(5_000);
    expect(stats.mock.calls.length).toBe(asked);
  });

  it('không đọc được số liệu nhận: coi là đã nghe từ lúc đăng ký nhận (như mobile)', async () => {
    jest.useFakeTimers();
    mockRoom.connect.mockReset().mockResolvedValue(undefined);
    const { room } = setup();
    await room.connect('wss://lk', 'tok', { micOn: false, cameraOn: false }, { watchAudio: true });
    const { track, publication, participant, stats } = peerWith([0]);
    stats.mockRejectedValue(new Error('no stats') as never);
    mockRoom.listeners.get('TrackSubscribed')!(track, publication, participant);
    await jest.advanceTimersByTimeAsync(0);
    expect(peerView(room)?.audioHeard).toBe(true);
  });

  it('luồng đang tắt tiếng thì không hỏi; bật lại mới đo; họp/nhóm (không watchAudio) thì không đo, không có audioHeard', async () => {
    jest.useFakeTimers();
    mockRoom.connect.mockReset().mockResolvedValue(undefined);
    const { room } = setup();
    await room.connect('wss://lk', 'tok', { micOn: false, cameraOn: false }, { watchAudio: true });
    const { track, publication, participant, stats } = peerWith([7]);
    track.isMuted = true;
    publication.isMuted = true;
    mockRoom.listeners.get('TrackSubscribed')!(track, publication, participant);
    await jest.advanceTimersByTimeAsync(1_000);
    expect(stats).not.toHaveBeenCalled();
    track.isMuted = false;
    publication.isMuted = false;
    mockRoom.listeners.get('TrackUnmuted')!(publication, participant);
    await jest.advanceTimersByTimeAsync(0);
    expect(peerView(room)?.audioHeard).toBe(true);

    const group = setup();
    await group.room.connect('wss://lk', 'tok', { micOn: false, cameraOn: false });
    const other = peerWith([7]);
    mockRoom.listeners.get('TrackSubscribed')!(other.track, other.publication, other.participant);
    await jest.advanceTimersByTimeAsync(1_000);
    expect(other.stats).not.toHaveBeenCalled();
    expect(peerView(group.room)).not.toHaveProperty('audioHeard');
  });
});
