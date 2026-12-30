/**
 * Thiết bị âm thanh/hình ảnh cho cuộc gọi: nhớ lựa chọn lần trước, liệt kê thiết bị, đo mức mic, thử loa, và dịch lỗi của trình duyệt ra
 * câu tiếng Việt kèm hướng dẫn. Không phụ thuộc LiveKit.
 */

export interface DevicePrefs {
  readonly micOn: boolean;
  readonly cameraOn: boolean;
  readonly micId?: string;
  readonly cameraId?: string;
  readonly speakerId?: string;
}

const PREFS_KEY = 'ep-call-devices';
export const DEFAULT_PREFS: DevicePrefs = { micOn: true, cameraOn: false };

export function readDevicePrefs(): DevicePrefs {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(PREFS_KEY) ?? 'null') as Partial<DevicePrefs> | null;
    if (!parsed || typeof parsed !== 'object') return DEFAULT_PREFS;
    const text = (value: unknown) => (typeof value === 'string' && value.length > 0 && value.length < 300 ? value : undefined);
    return {
      micOn: typeof parsed.micOn === 'boolean' ? parsed.micOn : DEFAULT_PREFS.micOn,
      cameraOn: typeof parsed.cameraOn === 'boolean' ? parsed.cameraOn : DEFAULT_PREFS.cameraOn,
      ...(text(parsed.micId) ? { micId: text(parsed.micId) } : {}),
      ...(text(parsed.cameraId) ? { cameraId: text(parsed.cameraId) } : {}),
      ...(text(parsed.speakerId) ? { speakerId: text(parsed.speakerId) } : {}),
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

export function writeDevicePrefs(prefs: DevicePrefs): void {
  try {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Trình duyệt chặn bộ nhớ cục bộ: chỉ mất việc ghi nhớ.
  }
}

export interface DeviceLists {
  readonly mics: readonly MediaDeviceInfo[];
  readonly cameras: readonly MediaDeviceInfo[];
  readonly speakers: readonly MediaDeviceInfo[];
}

export const NO_DEVICES: DeviceLists = { mics: [], cameras: [], speakers: [] };

/** Có `navigator.mediaDevices` không (cần HTTPS hoặc localhost; qua http://địa-chỉ-IP-LAN thì trình duyệt khoá). */
export function mediaSupported(): boolean {
  return typeof navigator !== 'undefined' && typeof navigator.mediaDevices?.getUserMedia === 'function';
}

export async function listDevices(): Promise<DeviceLists> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) return NO_DEVICES;
  try {
    const all = await navigator.mediaDevices.enumerateDevices();
    return {
      mics: all.filter((device) => device.kind === 'audioinput'),
      cameras: all.filter((device) => device.kind === 'videoinput'),
      speakers: all.filter((device) => device.kind === 'audiooutput'),
    };
  } catch {
    return NO_DEVICES;
  }
}

/** Tên thiết bị cho ô chọn; trình duyệt chưa cấp quyền thì nhãn rỗng nên đặt tên theo số thứ tự. */
export function deviceLabel(device: MediaDeviceInfo, index: number, kind: 'mic' | 'camera' | 'speaker'): string {
  if (device.label) return device.label;
  const base = kind === 'mic' ? 'Micro' : kind === 'camera' ? 'Camera' : 'Loa';
  return `${base} ${index + 1}`;
}

/** Chia sẻ được màn hình không (máy tính có `getDisplayMedia`; trình duyệt điện thoại thường không). Dùng chung cho cuộc gọi nội bộ và cuộc gọi với khách. */
export function canShareScreen(): boolean {
  return typeof navigator !== 'undefined' && typeof navigator.mediaDevices?.getDisplayMedia === 'function';
}

/** Cho phép chọn loa (Chrome/Edge có; Firefox/Safari không). */
export function canChooseSpeaker(): boolean {
  return typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype;
}

export type MediaProblem =
  | 'denied'
  | 'no-device'
  | 'in-use'
  | 'unsupported'
  | 'constraint'
  | 'unknown';

export interface MediaProblemInfo {
  readonly problem: MediaProblem;
  /** Câu báo ngắn (tiếng Việt). */
  readonly message: string;
  /** Hướng dẫn xử lý từng bước. */
  readonly steps: readonly string[];
}

/**
 * Dịch lỗi của getUserMedia / LiveKit sang câu tiếng Việt kèm cách xử lý. `inAssistant`: đang chạy trong trợ lý máy tính (WebView2), nơi
 * quyền do Windows cấp chứ không do hộp hỏi của trình duyệt.
 */
export function describeMediaProblem(error: unknown, wanted: 'mic' | 'camera' | 'both', inAssistant = false): MediaProblemInfo {
  const what = wanted === 'mic' ? 'micro' : wanted === 'camera' ? 'camera' : 'micro/camera';
  const name = String((error as { name?: string } | null)?.name ?? '');
  const text = String((error as { message?: string } | null)?.message ?? '');
  if (name === 'NotAllowedError' || name === 'SecurityError' || /permission|denied|not allowed/i.test(text)) {
    return {
      problem: 'denied',
      message: `Chưa có quyền dùng ${what}.`,
      steps: inAssistant
        ? [
            `Mở Cài đặt Windows, chọn Quyền riêng tư và bảo mật, rồi ${wanted === 'camera' ? 'Camera' : 'Micrô'}.`,
            'Bật "Cho phép ứng dụng trên máy tính truy cập".',
            'Quay lại đây và bấm "Thử lại".',
          ]
        : [
            'Bấm biểu tượng ổ khoá (hoặc biểu tượng camera) bên trái thanh địa chỉ của trình duyệt.',
            `Đặt quyền ${what} thành "Cho phép", rồi tải lại trang nếu trình duyệt yêu cầu.`,
            'Nếu vẫn không được: mở Cài đặt Windows, Quyền riêng tư và bảo mật, bật quyền Micrô/Camera cho trình duyệt.',
            'Quay lại đây và bấm "Thử lại".',
          ],
    };
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || /requested device not found|not found/i.test(text)) {
    return {
      problem: 'no-device',
      message: `Không tìm thấy ${what} trên máy này.`,
      steps: [`Cắm ${what} (hoặc tai nghe có micro) vào máy.`, 'Bấm "Thử lại". Hoặc vào cuộc gọi không dùng thiết bị này (chỉ nghe/xem).'],
    };
  }
  if (name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError' || /could not start|in use|busy/i.test(text)) {
    return {
      problem: 'in-use',
      message: `${what.charAt(0).toUpperCase()}${what.slice(1)} đang được ứng dụng khác sử dụng.`,
      steps: ['Tắt các ứng dụng đang dùng micro/camera (Zoom, Teams, Zalo, tab khác...).', 'Bấm "Thử lại". Hoặc vào cuộc gọi không dùng thiết bị này.'],
    };
  }
  if (name === 'OverconstrainedError' || name === 'ConstraintNotSatisfiedError') {
    return {
      problem: 'constraint',
      message: `Thiết bị ${what} đã chọn không còn dùng được.`,
      steps: ['Chọn thiết bị khác trong danh sách, hoặc chọn "Mặc định".'],
    };
  }
  if (name === 'unsupported') {
    return {
      problem: 'unsupported',
      message: 'Trình duyệt này không cho dùng micro/camera ở trang này.',
      steps: ['Mở ERP bằng địa chỉ https:// (hoặc localhost). Địa chỉ http:// theo số IP bị trình duyệt chặn micro và camera.', 'Hoặc dùng Chrome/Edge bản mới.'],
    };
  }
  return { problem: 'unknown', message: `Không bật được ${what}.`, steps: ['Bấm "Thử lại". Nếu vẫn lỗi, chọn thiết bị khác hoặc vào cuộc gọi không dùng thiết bị này.'] };
}

/** Lỗi giả cho trường hợp trình duyệt không có API (dùng cùng bộ dịch lỗi). */
export const UNSUPPORTED_ERROR = Object.assign(new Error('mediaDevices unavailable'), { name: 'unsupported' });

/** Xin luồng xem trước (mic và/hoặc camera). Gọi từ thao tác của người dùng để trình duyệt hiện hộp hỏi quyền đúng lúc. */
export async function openPreviewStream(options: { mic?: { deviceId?: string }; camera?: { deviceId?: string } }): Promise<MediaStream> {
  if (!mediaSupported()) throw UNSUPPORTED_ERROR;
  return navigator.mediaDevices.getUserMedia({
    audio: options.mic ? { echoCancellation: true, noiseSuppression: true, ...(options.mic.deviceId ? { deviceId: { exact: options.mic.deviceId } } : {}) } : false,
    video: options.camera
      ? { width: { ideal: 640 }, height: { ideal: 360 }, frameRate: { ideal: 24 }, ...(options.camera.deviceId ? { deviceId: { exact: options.camera.deviceId } } : {}) }
      : false,
  });
}

export function stopStream(stream: MediaStream | null | undefined): void {
  for (const track of stream?.getTracks() ?? []) track.stop();
}

/**
 * Đo mức âm thanh của một luồng (0..1) khoảng 15 lần/giây cho thanh đo mic. Trả hàm dừng. Không có AudioContext (môi trường thử
 * nghiệm) thì không làm gì.
 */
export function watchLevel(stream: MediaStream, onLevel: (level: number) => void): () => void {
  const Ctor = typeof window !== 'undefined' ? (window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext) : undefined;
  if (!Ctor || stream.getAudioTracks().length === 0) return () => undefined;
  let context: AudioContext;
  try {
    context = new Ctor();
  } catch {
    return () => undefined;
  }
  const analyser = context.createAnalyser();
  analyser.fftSize = 512;
  context.createMediaStreamSource(stream).connect(analyser);
  const data = new Uint8Array(analyser.fftSize);
  const timer = setInterval(() => {
    analyser.getByteTimeDomainData(data);
    let peak = 0;
    for (const value of data) peak = Math.max(peak, Math.abs(value - 128));
    onLevel(Math.min(1, (peak / 128) * 1.6));
  }, 66);
  return () => {
    clearInterval(timer);
    void context.close().catch(() => undefined);
  };
}

/** Phát một tiếng "ting" ngắn qua loa đã chọn để người dùng kiểm tra (sóng sin 660 Hz, 0,6 giây). */
export async function playTestTone(speakerId?: string): Promise<void> {
  const sampleRate = 22_050;
  const samples = Math.floor(sampleRate * 0.6);
  const buffer = new ArrayBuffer(44 + samples * 2);
  const view = new DataView(buffer);
  const write = (offset: number, text: string) => [...text].forEach((char, index) => view.setUint8(offset + index, char.charCodeAt(0)));
  write(0, 'RIFF');
  view.setUint32(4, 36 + samples * 2, true);
  write(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  write(36, 'data');
  view.setUint32(40, samples * 2, true);
  for (let i = 0; i < samples; i += 1) {
    const envelope = Math.min(1, i / 400) * Math.min(1, (samples - i) / 2_000);
    view.setInt16(44 + i * 2, Math.round(Math.sin((2 * Math.PI * 660 * i) / sampleRate) * 9_000 * envelope), true);
  }
  const url = URL.createObjectURL(new Blob([buffer], { type: 'audio/wav' }));
  const audio = new Audio(url);
  try {
    const sink = audio as HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> };
    if (speakerId && sink.setSinkId) await sink.setSinkId(speakerId).catch(() => undefined);
    await audio.play();
    await new Promise<void>((resolve) => {
      audio.onended = () => resolve();
      setTimeout(resolve, 1_200);
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}
