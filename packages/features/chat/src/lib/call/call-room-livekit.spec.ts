import { CALL_FILE_ATTR_ID, CALL_FILE_MAX_BYTES, CALL_FILE_TOPIC } from '@enterprise-platform/contracts-realtime';
import { TextDecoder as NodeTextDecoder, TextEncoder as NodeTextEncoder } from 'util';
import type { CallRoomHandlers } from './call-room';

/** Phòng LiveKit giả: chỉ đủ để thử đường gửi/nhận tệp của lớp bọc (không có mạng). */
const mockRoom = {
  handlers: new Map<string, (reader: unknown, sender: { identity: string }) => void>(),
  remoteParticipants: new Map<string, unknown>(),
  streamBytes: jest.fn(),
  localAudio: new Map<string, unknown>(),
};
jest.mock('livekit-client', () => ({
  ConnectionState: {},
  DisconnectReason: {},
  RoomEvent: new Proxy({}, { get: (_target, key) => String(key) }),
  Track: { Source: {}, Kind: {} },
  VideoPresets: { h180: {}, h360: {}, h540: { resolution: {} } },
  Room: class {
    remoteParticipants = mockRoom.remoteParticipants;
    localParticipant = { streamBytes: mockRoom.streamBytes, audioTrackPublications: mockRoom.localAudio };
    on() {
      return this;
    }
    registerByteStreamHandler(topic: string, handler: (reader: unknown, sender: { identity: string }) => void) {
      mockRoom.handlers.set(topic, handler);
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
