import { CallRecorder, saveRecordingFile, type RecorderEnv, type SaveTarget } from './call-recorder';

/** Đồ giả của Web Audio / MediaRecorder: đủ để thử bộ trộn và vòng đời ghi (jsdom không có). */
class FakeNode {
  connectedTo: unknown = null;
  disconnected = false;
  constructor(readonly trackId: string) {}
  connect(target: unknown) {
    this.connectedTo = target;
  }
  disconnect() {
    this.disconnected = true;
  }
}

function fakeEnv(options: { supported?: (type: string) => boolean } = {}) {
  const nodes: FakeNode[] = [];
  const destination = { stream: { id: 'mix' } };
  const context = {
    state: 'suspended' as string,
    resumed: false,
    closed: false,
    resume: async () => {
      context.resumed = true;
      context.state = 'running';
    },
    close: async () => {
      context.closed = true;
      context.state = 'closed';
    },
    createMediaStreamDestination: () => destination,
    createMediaStreamSource: (stream: { tracks: { id: string }[] }) => {
      const node = new FakeNode(stream.tracks[0]!.id);
      nodes.push(node);
      return node;
    },
  };
  const recorders: FakeMediaRecorder[] = [];
  class FakeMediaRecorder {
    state = 'inactive';
    ondataavailable: ((event: { data: Blob }) => void) | null = null;
    onerror: ((event: unknown) => void) | null = null;
    private stopListener: (() => void) | null = null;
    timeslice = 0;
    constructor(
      readonly stream: unknown,
      readonly options: MediaRecorderOptions,
    ) {
      recorders.push(this);
    }
    get mimeType() {
      return this.options.mimeType || 'audio/mp4;codecs=mp4a.40.2';
    }
    start(timeslice: number) {
      this.timeslice = timeslice;
      this.state = 'recording';
    }
    addEventListener(_type: string, listener: () => void) {
      this.stopListener = listener;
    }
    stop() {
      this.state = 'inactive';
      this.ondataavailable?.({ data: new Blob(['cuoi']) });
      this.stopListener?.();
    }
  }
  let now = 1_000;
  const env: RecorderEnv = {
    createContext: () => context as unknown as AudioContext,
    createRecorder: (stream, opts) => new FakeMediaRecorder(stream, opts) as unknown as MediaRecorder,
    isTypeSupported: options.supported ?? (() => true),
    createStream: (tracks) => ({ tracks }) as unknown as MediaStream,
    now: () => now,
  };
  return { env, context, nodes, recorders, destination, advance: (ms: number) => (now += ms) };
}

const track = (id: string, over: Partial<MediaStreamTrack> = {}) => ({ id, kind: 'audio', readyState: 'live', ...over }) as MediaStreamTrack;

afterEach(() => jest.useRealTimers());

describe('CallRecorder', () => {
  it('trộn mọi luồng âm thanh vào đích (không nối ra loa), ghi mẩu 1 giây, đánh thức AudioContext bị treo', async () => {
    const fake = fakeEnv();
    let tracks = [track('mic'), track('peer-1'), track('video', { kind: 'video' })];
    const recorder = new CallRecorder(() => tracks, fake.env);
    await recorder.start();
    expect(fake.context.resumed).toBe(true);
    expect(fake.nodes.map((node) => node.trackId)).toEqual(['mic', 'peer-1']);
    expect(fake.nodes.every((node) => node.connectedTo === fake.destination)).toBe(true);
    expect(fake.recorders[0]!.timeslice).toBe(1_000);
    expect(fake.recorders[0]!.options.mimeType).toBe('audio/mp4;codecs=mp4a.40.2');
    expect(fake.recorders[0]!.stream).toBe(fake.destination.stream);

    // Người vào sau: thêm; người ra / luồng đã dừng: gỡ.
    tracks = [track('mic'), track('peer-1', { readyState: 'ended' }), track('peer-2')];
    recorder.sync();
    expect(recorder.sourceCount).toBe(2);
    expect(fake.nodes.find((node) => node.trackId === 'peer-1')!.disconnected).toBe(true);
    expect(fake.nodes.map((node) => node.trackId)).toContain('peer-2');
  });

  it('tắt micro (luồng mic bị gỡ) vẫn ghi người khác', async () => {
    const fake = fakeEnv();
    let tracks = [track('mic'), track('peer')];
    const recorder = new CallRecorder(() => tracks, fake.env);
    await recorder.start();
    tracks = [track('peer')];
    recorder.sync();
    expect(recorder.sourceCount).toBe(1);
    expect(fake.nodes.find((node) => node.trackId === 'peer')!.disconnected).toBe(false);
  });

  it('tự đồng bộ lại mỗi giây', async () => {
    jest.useFakeTimers();
    const fake = fakeEnv();
    let tracks = [track('mic')];
    const recorder = new CallRecorder(() => tracks, fake.env);
    await recorder.start();
    tracks = [track('mic'), track('late')];
    jest.advanceTimersByTime(1_000);
    expect(recorder.sourceCount).toBe(2);
    await recorder.stop();
  });

  it('dừng: gói các mẩu thành một Blob đúng loại, thời lượng, giải phóng AudioContext; gọi lại trả cùng kết quả', async () => {
    const fake = fakeEnv();
    const recorder = new CallRecorder(() => [track('mic')], fake.env);
    await recorder.start();
    fake.recorders[0]!.ondataavailable?.({ data: new Blob(['abc']) });
    fake.recorders[0]!.ondataavailable?.({ data: new Blob([]) });
    fake.advance(5_000);
    const first = recorder.stop();
    const second = recorder.stop();
    const result = await first;
    expect(await second).toBe(result);
    expect(result).toMatchObject({ mimeType: 'audio/mp4', extension: 'm4a', durationMs: 5_000 });
    expect(result.blob.size).toBe(7);
    expect(result.blob.type).toBe('audio/mp4');
    expect(fake.context.closed).toBe(true);
    expect(fake.nodes[0]!.disconnected).toBe(true);
    expect(recorder.active).toBe(false);
  });

  it('trình duyệt chỉ ghi được WebM (cũ hơn Chrome 126, Firefox) ra .webm; lỗi giữa chừng báo qua onError', async () => {
    const fake = fakeEnv({ supported: (type) => type.startsWith('audio/webm') });
    const onError = jest.fn();
    const recorder = new CallRecorder(() => [], fake.env, onError);
    await recorder.start();
    fake.recorders[0]!.onerror?.({ error: new Error('hỏng') });
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'hỏng' }));
    const result = await recorder.stop();
    expect(result).toMatchObject({ mimeType: 'audio/webm', extension: 'webm' });
  });

  it('không tạo được MediaRecorder: ném lỗi và giải phóng AudioContext', async () => {
    const fake = fakeEnv();
    fake.env.createRecorder = () => {
      throw new Error('NotSupportedError');
    };
    const recorder = new CallRecorder(() => [track('mic')], fake.env);
    await expect(recorder.start()).rejects.toThrow('NotSupportedError');
    expect(fake.context.closed).toBe(true);
  });
});

describe('saveRecordingFile', () => {
  const blob = new Blob(['abc'], { type: 'audio/webm' });

  it('có hộp chọn nơi lưu: đề xuất tên + loại, ghi thẳng vào tệp đã chọn', async () => {
    const written: Blob[] = [];
    const picker = jest.fn(async () => ({ createWritable: async () => ({ write: async (data: Blob) => void written.push(data), close: async () => undefined }) }));
    const download = jest.fn();
    const result = await saveRecordingFile(blob, 'ghi-am-a-20261207-0900.webm', 'audio/webm', 'webm', { showSaveFilePicker: picker } as SaveTarget, download);
    expect(result).toBe('saved');
    expect(picker).toHaveBeenCalledWith({ suggestedName: 'ghi-am-a-20261207-0900.webm', types: [{ description: 'Bản ghi âm', accept: { 'audio/webm': ['.webm'] } }] });
    expect(written).toEqual([blob]);
    expect(download).not.toHaveBeenCalled();
  });

  it('huỷ hộp chọn → cancelled; không có thao tác người dùng → needs-gesture; lỗi khác của API → tải xuống', async () => {
    const reject = (name: string) => ({ showSaveFilePicker: async () => Promise.reject(Object.assign(new Error(name), { name })) }) as SaveTarget;
    const download = jest.fn();
    expect(await saveRecordingFile(blob, 'a.webm', 'audio/webm', 'webm', reject('AbortError'), download)).toBe('cancelled');
    expect(await saveRecordingFile(blob, 'a.webm', 'audio/webm', 'webm', reject('SecurityError'), download)).toBe('needs-gesture');
    expect(await saveRecordingFile(blob, 'a.webm', 'audio/webm', 'webm', reject('NotAllowedError'), download)).toBe('needs-gesture');
    expect(download).not.toHaveBeenCalled();
    expect(await saveRecordingFile(blob, 'a.webm', 'audio/webm', 'webm', reject('TypeError'), download)).toBe('downloaded');
    expect(download).toHaveBeenCalledWith(blob, 'a.webm');
  });

  it('không có API (Firefox, Safari): tải xuống bằng liên kết; ghi tệp lỗi → failed', async () => {
    const download = jest.fn();
    expect(await saveRecordingFile(blob, 'a.m4a', 'audio/mp4', 'm4a', {}, download)).toBe('downloaded');
    expect(download).toHaveBeenCalledWith(blob, 'a.m4a');
    const broken = { showSaveFilePicker: async () => ({ createWritable: async () => Promise.reject(new Error('đầy đĩa')) }) } as SaveTarget;
    expect(await saveRecordingFile(blob, 'a.webm', 'audio/webm', 'webm', broken, download)).toBe('failed');
    const throwing = jest.fn(() => {
      throw new Error('x');
    });
    expect(await saveRecordingFile(blob, 'a.webm', 'audio/webm', 'webm', {}, throwing)).toBe('failed');
  });
});
