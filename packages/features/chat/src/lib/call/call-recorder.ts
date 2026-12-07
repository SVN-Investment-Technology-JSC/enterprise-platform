import { downloadFromUrl } from '@enterprise-platform/shared-ui';
import type { RecordingDeps } from './call-controller';
import { baseMimeType, extensionForMime, pickRecordingFormat, type RecordingFormat, type RecordingSaveResult } from './call-recording';

/**
 * Phần chạy trên trình duyệt của ghi âm cuộc gọi: trộn mic của mình + tiếng mọi người khác bằng `AudioContext` vào một
 * `MediaStreamAudioDestinationNode`, ghi bằng `MediaRecorder` (mẩu 1 giây, gom trong bộ nhớ), rồi lưu về máy bằng hộp chọn nơi lưu
 * (`showSaveFilePicker`) hoặc tải xuống. Luồng trộn KHÔNG nối ra loa (âm thanh cuộc gọi vẫn phát như cũ qua thẻ <audio> của LiveKit), nên
 * không vọng tiếng. Môi trường trình duyệt được tiêm vào để thử nghiệm bằng đồ giả.
 */

export interface RecorderEnv {
  createContext(): AudioContext;
  createRecorder(stream: MediaStream, options: MediaRecorderOptions): MediaRecorder;
  isTypeSupported(type: string): boolean;
  createStream(tracks: MediaStreamTrack[]): MediaStream;
  now(): number;
}

/** Mẩu dữ liệu mỗi lần `MediaRecorder` trả (ms): mất kết nối/đóng đột ngột thì mất tối đa chừng này. */
export const RECORDING_TIMESLICE_MS = 1_000;
/** Cập nhật lại bộ trộn (track mới, track đã đổi do đổi micro, track đã dừng). */
const RESYNC_MS = 1_000;
/** `MediaRecorder` không báo `stop` sau ngần này thì tự gói những gì đã có. */
const STOP_TIMEOUT_MS = 3_000;
const AUDIO_BITS_PER_SECOND = 64_000;

type AudioContextClass = new () => AudioContext;

/** Môi trường thật; `null` nếu trình duyệt không ghi âm được (thiếu `AudioContext` / `MediaRecorder`). */
export function browserRecorderEnv(): RecorderEnv | null {
  if (typeof window === 'undefined') return null;
  const Context = (window.AudioContext ?? (window as unknown as { webkitAudioContext?: AudioContextClass }).webkitAudioContext) as AudioContextClass | undefined;
  const Recorder = (window as unknown as { MediaRecorder?: typeof MediaRecorder }).MediaRecorder;
  if (typeof Context !== 'function' || typeof Recorder !== 'function' || typeof MediaStream !== 'function') return null;
  return {
    createContext: () => new Context(),
    createRecorder: (stream, options) => new Recorder(stream, options),
    isTypeSupported: (type) => typeof Recorder.isTypeSupported === 'function' && Recorder.isTypeSupported(type),
    createStream: (tracks) => new MediaStream(tracks),
    now: () => Date.now(),
  };
}

export function recordingSupported(): boolean {
  return browserRecorderEnv() !== null;
}

export interface RecordingResult {
  readonly blob: Blob;
  /** Loại cơ bản của tệp (vd. `audio/webm`). */
  readonly mimeType: string;
  readonly extension: string;
  readonly durationMs: number;
}

/** Một lần ghi. Dùng một lần: `start` → (`sync` nhiều lần) → `stop`. */
export class CallRecorder {
  private context: AudioContext | null = null;
  private destination: MediaStreamAudioDestinationNode | null = null;
  private recorder: MediaRecorder | null = null;
  private format: RecordingFormat = { mimeType: '', extension: 'webm' };
  private readonly chunks: Blob[] = [];
  private readonly sources = new Map<string, MediaStreamAudioSourceNode>();
  private timer: ReturnType<typeof setInterval> | undefined;
  private startedAt = 0;
  private stopping: Promise<RecordingResult> | null = null;

  /**
   * `tracks`: các luồng âm thanh cần ghi lúc này (mic đang phát của mình + mọi luồng âm thanh của người khác đã nhận). Đọc lại mỗi giây và
   * khi `sync()` được gọi. `onError`: `MediaRecorder` báo lỗi giữa chừng.
   */
  constructor(
    private readonly tracks: () => readonly MediaStreamTrack[],
    private readonly env: RecorderEnv,
    private readonly onError: (error: unknown) => void = () => undefined,
  ) {}

  get active(): boolean {
    return this.recorder !== null && this.stopping === null;
  }

  async start(): Promise<void> {
    if (this.recorder || this.context) throw new Error('Bản ghi này đã bắt đầu.');
    const context = this.env.createContext();
    this.context = context;
    try {
      // Bấm nút là một thao tác của người dùng nên thường đã chạy; bị treo (chính sách tự phát) thì đánh thức.
      if (context.state === 'suspended') await context.resume().catch(() => undefined);
      this.destination = context.createMediaStreamDestination();
      this.sync();
      this.format = pickRecordingFormat((type) => this.env.isTypeSupported(type));
      const options: MediaRecorderOptions = this.format.mimeType ? { mimeType: this.format.mimeType, audioBitsPerSecond: AUDIO_BITS_PER_SECOND } : { audioBitsPerSecond: AUDIO_BITS_PER_SECOND };
      const recorder = this.env.createRecorder(this.destination.stream, options);
      recorder.ondataavailable = (event: BlobEvent) => {
        if (event.data && event.data.size > 0) this.chunks.push(event.data);
      };
      recorder.onerror = (event: Event) => this.onError((event as Event & { error?: unknown }).error ?? event);
      recorder.start(RECORDING_TIMESLICE_MS);
      this.recorder = recorder;
      this.startedAt = this.env.now();
      this.timer = setInterval(() => this.sync(), RESYNC_MS);
    } catch (error) {
      this.release();
      throw error;
    }
  }

  /** Khớp bộ trộn với các luồng hiện có: thêm luồng mới (người vào sau, đổi micro), gỡ luồng đã mất (người ra, tắt hẳn mic). */
  sync(): void {
    const context = this.context;
    const destination = this.destination;
    if (!context || !destination) return;
    const wanted = new Map<string, MediaStreamTrack>();
    let list: readonly MediaStreamTrack[] = [];
    try {
      list = this.tracks();
    } catch {
      list = [];
    }
    for (const track of list) {
      if (track && track.kind === 'audio' && track.readyState !== 'ended') wanted.set(track.id, track);
    }
    for (const [id, node] of this.sources) {
      if (wanted.has(id)) continue;
      try {
        node.disconnect();
      } catch {
        // đã gỡ
      }
      this.sources.delete(id);
    }
    for (const [id, track] of wanted) {
      if (this.sources.has(id)) continue;
      try {
        const node = context.createMediaStreamSource(this.env.createStream([track]));
        node.connect(destination);
        this.sources.set(id, node);
      } catch {
        // Luồng không dùng được (vừa dừng): lần sau thử lại.
      }
    }
  }

  /** Số luồng đang được trộn (để thử nghiệm và chẩn đoán). */
  get sourceCount(): number {
    return this.sources.size;
  }

  /** Dừng ghi và gói bản ghi. Gọi nhiều lần trả cùng một kết quả. */
  stop(): Promise<RecordingResult> {
    if (this.stopping) return this.stopping;
    const recorder = this.recorder;
    this.stopping = new Promise<RecordingResult>((resolve) => {
      let done = false;
      // `MediaRecorder` không báo `stop` (trình duyệt lỗi) thì vẫn gói những gì đã có.
      const guard = setTimeout(() => finish(), STOP_TIMEOUT_MS);
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(guard);
        const actual = recorder?.mimeType || this.format.mimeType;
        const extension = this.format.mimeType ? this.format.extension : extensionForMime(actual, this.format.extension);
        const mimeType = baseMimeType(actual, extension);
        const durationMs = this.startedAt ? Math.max(0, this.env.now() - this.startedAt) : 0;
        const blob = new Blob(this.chunks, { type: mimeType });
        this.release();
        resolve({ blob, mimeType, extension, durationMs });
      };
      if (!recorder || recorder.state === 'inactive') {
        finish();
        return;
      }
      recorder.addEventListener('stop', finish, { once: true });
      try {
        recorder.stop();
      } catch {
        finish();
      }
    });
    return this.stopping;
  }

  private release(): void {
    clearInterval(this.timer);
    this.timer = undefined;
    for (const node of this.sources.values()) {
      try {
        node.disconnect();
      } catch {
        // đã gỡ
      }
    }
    this.sources.clear();
    this.destination = null;
    const context = this.context;
    this.context = null;
    if (context && context.state !== 'closed') void context.close().catch(() => undefined);
  }
}

/* ------------------------------------------------------------ lưu về máy */

interface WritableLike {
  write(data: Blob): Promise<void>;
  close(): Promise<void>;
}

interface SaveFilePickerOptions {
  suggestedName?: string;
  types?: { description?: string; accept: Record<string, string[]> }[];
}

export interface SaveTarget {
  showSaveFilePicker?: (options?: SaveFilePickerOptions) => Promise<{ createWritable(): Promise<WritableLike> }>;
}

const errorName = (error: unknown) => (error && typeof error === 'object' && 'name' in error ? String((error as { name: unknown }).name) : '');

/** Thời gian giữ URL `blob:` sau khi bấm tải (trình duyệt cần nó cho tới khi tải xong). */
const DOWNLOAD_URL_TTL_MS = 60_000;

/**
 * Lưu bản ghi về máy. Có `showSaveFilePicker` (Chrome, Edge, WebView2 của trợ lý): hộp chọn thư mục + tên tệp của hệ điều hành, ghi thẳng
 * vào tệp đã chọn. Huỷ hộp chọn → `cancelled`. Trình duyệt đòi thao tác của người dùng (gọi sau khi cuộc gọi tự kết thúc) → `needs-gesture`.
 * Không có API (Firefox, Safari) hoặc API lỗi kiểu khác → tải xuống bằng `<a download>` (trình duyệt/trợ lý hỏi nơi lưu theo cài đặt).
 */
export async function saveRecordingFile(
  blob: Blob,
  fileName: string,
  mimeType: string,
  extension: string,
  target: SaveTarget = typeof window === 'undefined' ? {} : (window as unknown as SaveTarget),
  download: (blob: Blob, fileName: string) => void = downloadBlob,
): Promise<RecordingSaveResult> {
  if (typeof target.showSaveFilePicker === 'function') {
    let handle: { createWritable(): Promise<WritableLike> };
    try {
      handle = await target.showSaveFilePicker({ suggestedName: fileName, types: [{ description: 'Bản ghi âm', accept: { [mimeType]: [`.${extension}`] } }] });
    } catch (error) {
      const name = errorName(error);
      if (name === 'AbortError') return 'cancelled';
      if (name === 'SecurityError' || name === 'NotAllowedError') return 'needs-gesture';
      // API có nhưng không dùng được (loại tệp lạ, chính sách...): tải xuống.
      return downloadOrFail(blob, fileName, download);
    }
    try {
      const writable = await handle.createWritable();
      await writable.write(blob);
      await writable.close();
      return 'saved';
    } catch {
      return 'failed';
    }
  }
  return downloadOrFail(blob, fileName, download);
}

function downloadOrFail(blob: Blob, fileName: string, download: (blob: Blob, fileName: string) => void): RecordingSaveResult {
  try {
    download(blob, fileName);
    return 'downloaded';
  } catch {
    return 'failed';
  }
}

function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  downloadFromUrl(url, fileName);
  setTimeout(() => URL.revokeObjectURL(url), DOWNLOAD_URL_TTL_MS);
}

/** Ghi âm thật cho {@link CallController}; `undefined` nếu trình duyệt không ghi âm được (nút Ghi âm tắt kèm lời giải thích). */
export function browserRecordingDeps(): RecordingDeps | undefined {
  const env = browserRecorderEnv();
  if (!env) return undefined;
  return {
    create: (tracks, onError) => new CallRecorder(tracks, env, onError),
    save: (blob, fileName, mimeType, extension) => saveRecordingFile(blob, fileName, mimeType, extension),
  };
}
