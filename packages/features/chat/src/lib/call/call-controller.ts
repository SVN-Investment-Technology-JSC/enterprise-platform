import {
  CALL_FILE_MAX_COUNT,
  CALL_HEARTBEAT_INTERVAL_MS,
  callTalkStartedAt,
  type CallAck,
  type CallChatFile,
  type CallChatMessage,
  type CallClientStage,
  type CallConfig,
  type CallIncoming,
  type CallMedia,
  type CallModerateAction,
  type CallRingTarget,
  type CallState,
  type CallTokenResponse,
} from '@enterprise-platform/contracts-realtime';
import type { CallApi } from './call-api';
import { MeetingApiError, type Meeting, type MeetingApi } from './meeting-api';
import { CALL_FILE_MEMORY_FULL, CALL_FILE_TOO_MANY, CALL_FILE_TOTAL_MAX_BYTES, fileTypeOf, problemOfCallFile, sanitizeFileName } from './call-files';
import {
  DEFAULT_PREFS,
  NO_DEVICES,
  describeMediaProblem,
  listDevices,
  readDevicePrefs,
  writeDevicePrefs,
  type DeviceLists,
  type DevicePrefs,
} from './call-media';
import type {
  CallConnection,
  CallDeviceKind,
  CallIncomingFile,
  CallParticipantView,
  CallQuality,
  CallRoom,
  CallRoomHandlers,
  CallRoomLeaveReason,
  JoinMedia,
} from './call-room';
import { CALL_ANSWER_POLL_MS, callAnsweredByMedia, callAwaitingAnswer, callStateAdvances } from './call-state-merge';
import type { CallTelemetry } from './call-telemetry';
import { PeerAudioTracker, localMicMark, samePeerAudio, type PeerAudio } from './call-peer-audio';
import {
  RECORDING_IDLE,
  nextRecordingState,
  nextSaveStep,
  recordingFileName,
  type RecordingEvent,
  type RecordingSaveResult,
  type RecordingSaveStep,
  type RecordingState,
} from './call-recording';

/** Các giai đoạn người dùng thấy: không gọi gì; màn xem trước thiết bị; đang vào phòng; trong cuộc gọi; vừa kết thúc (hiện tóm tắt). */
export type CallPhase = 'idle' | 'preview' | 'joining' | 'in-call' | 'ended';

export type PreviewIntent =
  /** `connect`: gọi KHÁCH trong hội thoại ERP Connect (socket `connect.call.invite`). */
  | { readonly kind: 'start'; readonly conversationId: string; readonly media: CallMedia; readonly title: string; readonly connect?: boolean }
  | { readonly kind: 'accept'; readonly call: CallState }
  /** Vào họp bằng link (`/meet/<mã>`): không đổ chuông, ai cùng công ty có link đều vào được. */
  | { readonly kind: 'meeting'; readonly meeting: Meeting };

/** Kết quả mở cuộc họp: trang `/meet` dựa vào `status` để báo "không có / không quyền" hay chuyển tới đăng nhập. */
export type MeetingOpenResult = { readonly ok: true } | { readonly ok: false; readonly status: number; readonly message: string };

export interface IncomingView {
  readonly call: CallState;
  readonly ringTimeoutMs: number;
  readonly receivedAt: number;
  /**
   * Máy chủ bảo nơi đổ chuông: `desktop` = trợ lý máy tính của mình đang đổ chuông, trang web chỉ hiện chỉ báo im (trừ chính trang chat
   * trong trợ lý); `all` = đổ chuông như thường.
   */
  readonly ringOn: CallRingTarget;
}

export interface CallEndedView {
  readonly text: string;
  readonly reason: CallState['endReason'] | 'removed' | 'lost';
  /** Hiện nút "Gọi lại" (không kết nối được, mất kết nối, người gọi thấy không ai bắt máy / máy bận / bị từ chối). Xem {@link CallController.redial}. */
  readonly canRedial?: boolean;
}

export type CallLayout = 'grid' | 'speaker';

/** Tình trạng một tệp trong chat cuộc gọi (nội dung nằm trong bộ nhớ của {@link CallController}, lấy URL bằng `fileUrl`). */
export interface CallChatFileState {
  readonly status: 'sending' | 'receiving' | 'ready' | 'failed';
  /** 0..1 */
  readonly progress: number;
  /** Đã có nội dung tệp trong bộ nhớ để xem trước / tải về (tệp mình gửi có ngay; tệp nhận có khi nhận xong). */
  readonly available: boolean;
}

const CHAT_KEEP = 300;

/** Bản ghi âm đã dừng, đang chờ người dùng lưu về máy (nội dung nằm trong bộ nhớ của {@link CallController}). */
export interface RecordingSaveView {
  readonly fileName: string;
  readonly durationMs: number;
  readonly size: number;
  readonly step: RecordingSaveStep;
  /** Đang mở hộp chọn nơi lưu / đang ghi tệp. */
  readonly busy: boolean;
}

/** Một lần ghi đang chạy (cài đặt thật: `CallRecorder` của `call-recorder.ts`). */
export interface RecorderHandle {
  start(): Promise<void>;
  sync(): void;
  stop(): Promise<{ readonly blob: Blob; readonly mimeType: string; readonly extension: string; readonly durationMs: number }>;
}

/** Ghi âm của trang: tạo một lần ghi (trộn `tracks`), lưu bản ghi về máy. Vắng thì không ghi âm được (nút Ghi âm tắt). */
export interface RecordingDeps {
  readonly create: (tracks: () => readonly MediaStreamTrack[], onError: (error: unknown) => void) => RecorderHandle;
  readonly save: (blob: Blob, fileName: string, mimeType: string, extension: string) => Promise<RecordingSaveResult>;
}

export interface CallSnapshot {
  readonly enabled: boolean;
  readonly maxParticipants: number;
  readonly me: string;
  readonly phase: CallPhase;
  readonly call: CallState | null;
  readonly incoming: IncomingView | null;
  readonly preview: PreviewIntent | null;
  readonly prefs: DevicePrefs;
  readonly devices: DeviceLists;
  /** Lỗi cần nói với người dùng (tắt bằng `dismissError`). */
  readonly error: string | null;
  /** Thông báo ngắn không phải lỗi (cuộc gọi nhỡ, đã nhận ở thiết bị khác...). */
  readonly notice: string | null;
  readonly ended: CallEndedView | null;
  readonly connection: CallConnection;
  readonly participants: readonly CallParticipantView[];
  readonly activeSpeakers: readonly string[];
  readonly micOn: boolean;
  readonly cameraOn: boolean;
  readonly screenOn: boolean;
  readonly layout: CallLayout;
  readonly pinned: string | null;
  readonly chat: readonly CallChatMessage[];
  /** Tình trạng các tệp của `chat`, theo id tin. */
  readonly chatFiles: Readonly<Record<string, CallChatFileState>>;
  readonly unreadChat: number;
  readonly isHost: boolean;
  /** Cuộc họp đang xem trước / đang họp (họp bằng link); `null` với cuộc gọi thường. */
  readonly meeting: Meeting | null;
  /** Tên người trong cuộc (do giao diện cung cấp từ danh bạ). */
  readonly nameOf: (userId: string) => string;
  /** Trang này ghi âm được không (trình duyệt có `AudioContext` + `MediaRecorder`). */
  readonly recordingSupported: boolean;
  /** Ghi âm của chính mình (chỉ mình thấy; người khác trong phòng không được báo). */
  readonly recording: RecordingState;
  /** Bản ghi đã dừng, chờ lưu; `null` nếu không có. */
  readonly recordingSave: RecordingSaveView | null;
  /** Những NGƯỜI KHÁC trong phòng đang ghi âm (theo tín hiệu của họ); giao diện hiện banner để mọi người biết. */
  readonly recordingBy: readonly string[];
  /**
   * Trình duyệt đang CHẶN phát tiếng (chưa có thao tác của người dùng trên trang này, ví dụ cửa sổ cuộc gọi vừa mở bằng "Nhận"): không nghe
   * được ai cho tới khi người dùng bấm vào trang. Giao diện hiện nút "Bật âm thanh" ({@link CallController.startAudio}).
   */
  readonly audioBlocked: boolean;
  /** Chất lượng mạng của chính mình trong phòng (LiveKit đo). */
  readonly quality: CallQuality;
  /**
   * Lúc hai bên thật sự có tiếng (giờ máy này, epoch ms): lần đầu nhận được tiếng của người khác, hoặc máy chủ báo `connectedAt`. `null` = chưa: đã nhận máy
   * mà chưa có thì giao diện hiện "Đang kết nối…" thay vì đếm giờ. Họp bằng link không dùng (đếm từ lúc vào phòng).
   */
  readonly talkStartedAt: number | null;
  /** Lần thử nối phòng LiveKit hiện tại (1, 2, 3...) khi đang vào phòng; 0 khi không nối. */
  readonly joinAttempt: number;
  /**
   * Tiếng của người kia trong cuộc 1-1 đang gọi (thoại và video), theo máy này: giao diện chỉ đếm giờ khi THẬT SỰ có tiếng (xem {@link PeerAudio}). `null` khi
   * không phải cuộc 1-1 đang gọi (họp, gọi nhóm, chưa vào phòng): giao diện dùng {@link talkStartedAt} như cũ.
   */
  readonly peerAudio: PeerAudio | null;
}

export interface CallDeps {
  readonly me: string;
  readonly api: CallApi;
  /** Họp bằng link; vắng thì không mở được cuộc họp. */
  readonly meetingApi?: MeetingApi;
  readonly createRoom: (handlers: CallRoomHandlers) => CallRoom;
  readonly nameOf: (userId: string) => string;
  readonly inAssistant?: boolean;
  readonly now?: () => number;
  readonly listDevices?: () => Promise<DeviceLists>;
  readonly recording?: RecordingDeps;
  /**
   * Làm nóng trong lúc ĐANG ĐỔ CHUÔNG (nạp sẵn thư viện LiveKit, mở sẵn TLS tới máy chủ LiveKit) để bấm Nhận là vào ngay. KHÔNG được bật
   * micro/camera hay nghe/thu gì trước khi người dùng bấm Nhận.
   */
  readonly prewarm?: (liveKitUrl?: string) => void;
  /** Đo đạc phía máy khách (`POST calls/:id/events`); vắng thì không đo. */
  readonly telemetry?: CallTelemetry;
}

/** Cuộc họp gắn trong trạng thái cuộc gọi (`call.meeting = { id, code, title, ownerId }`, docs/meeting-link-api.md) nếu có. */
function invitedMeeting(call: CallState): Meeting | null {
  const raw = (call as { meeting?: { id?: unknown; code?: unknown; title?: unknown; ownerId?: unknown } }).meeting;
  if (!raw || typeof raw.id !== 'string' || typeof raw.code !== 'string' || typeof raw.title !== 'string') return null;
  const origin = typeof window === 'undefined' ? '' : window.location.origin;
  return { id: raw.id, code: raw.code, title: raw.title, url: `${origin}/meet/${encodeURIComponent(raw.code)}`, createdBy: typeof raw.ownerId === 'string' ? raw.ownerId : '' };
}

const kindLabel = (media: CallMedia) => (media === 'video' ? 'video' : 'thoại');

export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  const hours = Math.floor(minutes / 60);
  const pad = (value: number) => String(value).padStart(2, '0');
  return hours > 0 ? `${hours}:${pad(minutes % 60)}:${pad(seconds)}` : `${pad(minutes)}:${pad(seconds)}`;
}

/**
 * Bộ điều khiển cuộc gọi của MỘT trang: gom trạng thái mời/chuông (từ máy chủ qua realtime) và phòng LiveKit (qua {@link CallRoom}) thành
 * một ảnh chụp duy nhất cho giao diện. Không phụ thuộc React (dùng `subscribe` + `getSnapshot`), nên thử nghiệm được bằng phòng giả.
 *
 * Máy chủ là nguồn sự thật về ai đang ở trong cuộc: mỗi `call.state` thay thế trạng thái cuộc gọi hiện tại; bị mời ra / cuộc kết thúc
 * thì tự dọn phòng. Một trang chỉ ở một cuộc gọi một lúc.
 */
/** Chờ socket realtime nối khi cửa sổ cuộc gọi vừa mở (nhận cuộc gọi). */
/** Cuộc đang chuông còn dưới ngần này thì không nhặt nữa (hộp vừa hiện đã tắt). */
const MIN_PICKUP_RING_MS = 2_000;
/** Cuộc đã nhận/từ chối/tắt ở trang này thì trong ngần này không nhặt lại (máy chủ có thể chưa kịp ghi nhận). */
const HANDLED_MEMORY_MS = 60_000;
const CONNECT_RETRY_MS = 400;
const CONNECT_RETRIES = 30;
/**
 * Nối phòng LiveKit: thử tối đa chừng này lần, mỗi lần chờ tối đa thời gian tương ứng (thẻ mới từ lần 2), nghỉ ngắn giữa các lần. Lần nối đầu hỏng (vd. sự cố
 * 4ce70054: hỏng rồi 18 giây sau mới nối được) thì thử lại ngay, không bỏ cuộc gọi.
 */
export const JOIN_ATTEMPT_TIMEOUTS_MS = [10_000, 12_000, 15_000] as const;
const JOIN_RETRY_BACKOFF_MS = [0, 500, 1_500] as const;
/** Mất phòng giữa cuộc (mất mạng, đổi mạng): cố vào lại trong chừng này, không cúp sớm (máy chủ cũng chờ 30 giây khi socket rớt). */
export const REJOIN_WINDOW_MS = 45_000;
const REJOIN_DELAYS_MS = [1_000, 2_000, 3_000, 5_000, 8_000, 10_000] as const;
/** Người kia đã vào phòng nhưng KHÔNG phát micro (micro hỏng / bị chặn): sau chừng này vẫn coi là đã kết nối (họ nghe được mình). */
const NO_MIC_GRACE_MS = 3_000;
/** Cuộc 1-1 đã nhận máy mà chừng này vẫn chưa có tiếng: báo "Không kết nối được" (kèm Gọi lại) thay vì để im lặng mãi. */
export const CONNECT_GIVEUP_MS = 30_000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Chờ `ms`, hoặc sớm hơn nếu trình duyệt báo có mạng lại (`online`). */
function sleepUntilOnline(ms: number): Promise<void> {
  if (typeof window === 'undefined') return sleep(ms);
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      window.removeEventListener('online', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    window.addEventListener('online', done);
  });
}

function withTimeout<T>(work: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

const errorText = (error: unknown) => String((error as { message?: unknown } | null)?.message ?? error ?? '').slice(0, 120);

/** Máy chủ nói cuộc gọi này đang ở thiết bị khác của chính mình (`answered_elsewhere`, HTTP 409): thôi, không vào phòng, KHÔNG gửi `end`. */
const ANSWERED_ELSEWHERE_TEXT = 'Bạn đã nhận cuộc gọi này ở một thiết bị khác.';
function answeredElsewhere(error: unknown): boolean {
  const detail = error as { status?: unknown; code?: unknown } | null;
  return detail?.code === 'answered_elsewhere' || detail?.status === 409;
}

export class CallController {
  private snapshotValue: CallSnapshot;
  private readonly listeners = new Set<() => void>();
  private room: CallRoom | null = null;
  private heartbeat: ReturnType<typeof setInterval> | undefined;
  private incomingTimer: ReturnType<typeof setTimeout> | undefined;
  private noticeTimer: ReturnType<typeof setTimeout> | undefined;
  private chatOpen = false;
  /** Nội dung tệp của chat cuộc gọi, chỉ nằm trong bộ nhớ (id tin → tệp); mất khi cuộc gọi kết thúc. */
  private readonly fileBlobs = new Map<string, Blob>();
  private readonly fileUrls = new Map<string, string>();
  private readonly handledCalls = new Map<string, number>();
  private joinChoice: JoinMedia | null = null;
  private rejoining = false;
  private disposed = false;
  private readonly now: () => number;
  private recorder: RecorderHandle | null = null;
  /** Bản ghi đã dừng chờ lưu (không bao giờ rời máy). */
  private recordingBlob: { blob: Blob; mimeType: string; extension: string } | null = null;
  /** Tên dùng đặt tên tệp, chốt lúc bắt đầu ghi. */
  private recordingTitle = '';
  private recordingStartedAt = 0;
  /** Cuộc gọi đi gần nhất (để "Gọi lại" khi máy bận ngay lúc gọi: chưa có cuộc gọi nào). */
  private lastStart: Extract<PreviewIntent, { kind: 'start' }> | null = null;
  /** Người khác đang ghi âm (tín hiệu `onRecordingSignal`), lọc theo người còn trong phòng ở `syncRoom`. */
  private readonly recorders = new Set<string>();
  /** Những người đang trong phòng lúc mình báo "đang ghi âm" gần nhất; có người mới vào thì báo lại để họ cũng thấy banner. */
  private recordingSignalledTo = new Set<string>();
  /** Địa chỉ LiveKit (từ `calls/config`) để làm nóng kết nối lúc đổ chuông. */
  private liveKitUrl: string | undefined;
  /** Cuộc gọi "máy bận" đã báo cho mình (mỗi cuộc một lần). */
  private readonly busyNoticed = new Set<string>();
  /** Lần đầu thấy từng người khác trong phòng (cuộc hiện tại), để biết "vào phòng mà không phát micro" đã bao lâu. */
  private readonly remoteSeenAt = new Map<string, number>();
  /** Từ lúc nào cuộc 1-1 "đã nhận máy mà chưa có tiếng" (giờ máy này); `null` khi không ở tình trạng đó. */
  private connectingSince: number | null = null;
  private giveupTimer: ReturnType<typeof setTimeout> | undefined;
  private noMicTimer: ReturnType<typeof setTimeout> | undefined;
  /** Cuộc gọi mà máy này đã báo đo đạc "nghe được tiếng bên kia" (mỗi cuộc một lần). */
  private remoteAudioCallId: string | null = null;
  /** Tiếng thật của người kia (cuộc 1-1): "Đang chờ tiếng…" / đếm giờ / chưa có micro sau 10 giây. */
  private readonly peerAudio = new PeerAudioTracker();
  private peerAudioTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly deps: CallDeps) {
    this.now = deps.now ?? Date.now;
    this.snapshotValue = {
      enabled: false,
      maxParticipants: 50,
      me: deps.me,
      phase: 'idle',
      call: null,
      incoming: null,
      preview: null,
      prefs: typeof window === 'undefined' ? DEFAULT_PREFS : readDevicePrefs(),
      devices: NO_DEVICES,
      error: null,
      notice: null,
      ended: null,
      connection: 'connecting',
      participants: [],
      activeSpeakers: [],
      micOn: false,
      cameraOn: false,
      screenOn: false,
      layout: 'grid',
      pinned: null,
      chat: [],
      chatFiles: {},
      unreadChat: 0,
      isHost: false,
      meeting: null,
      nameOf: this.withGuests(deps.nameOf),
      recordingSupported: Boolean(deps.recording),
      recording: RECORDING_IDLE,
      recordingSave: null,
      recordingBy: [],
      audioBlocked: false,
      quality: 'unknown',
      talkStartedAt: null,
      joinAttempt: 0,
      peerAudio: null,
    };
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): CallSnapshot => this.snapshotValue;

  private set(patch: Partial<CallSnapshot>): void {
    if (this.disposed) return;
    this.snapshotValue = { ...this.snapshotValue, ...patch };
    for (const listener of [...this.listeners]) listener();
  }

  /** Cấu hình của máy chủ (bật/tắt tính năng, số người tối đa). */
  setConfig(config: CallConfig | null): void {
    this.liveKitUrl = typeof config?.liveKitUrl === 'string' && config.liveKitUrl ? config.liveKitUrl : undefined;
    this.set({ enabled: Boolean(config?.enabled), maxParticipants: config?.maxParticipants ?? this.snapshotValue.maxParticipants });
  }

  setNameResolver(nameOf: (userId: string) => string): void {
    this.set({ nameOf: this.withGuests(nameOf) });
  }

  /**
   * Tên trong cuộc: KHÁCH (người ngoài vào bằng link khách, `call.guests`) lấy tên tự đặt kèm "(Khách)"; KHÁCH HÀNG của ERP Connect (`call.connect`) lấy tên
   * khách máy chủ gửi kèm (khách không có trong danh bạ nhân viên); còn lại theo danh bạ.
   */
  private withGuests(resolve: (userId: string) => string): (userId: string) => string {
    return (userId) => {
      const connect = this.snapshotValue?.call?.connect ?? this.snapshotValue?.incoming?.call.connect;
      if (connect && userId === connect.customerId && userId !== this.deps.me) return connect.customerName || 'Khách hàng';
      // Cuộc gọi nhóm với khách: tên khách khác (và nhân viên đã vào) máy chủ gửi kèm.
      const known = connect && userId !== this.deps.me ? connect.names?.[userId] : undefined;
      if (known && connect?.customerIds?.includes(userId)) return known;
      const guests = this.snapshotValue?.call?.guests;
      const name = guests && Object.prototype.hasOwnProperty.call(guests, userId) ? guests[userId] : undefined;
      if (!name) return resolve(userId);
      return userId === this.deps.me ? name : `${name} (Khách)`;
    };
  }

  dispose(): void {
    this.cleanup();
    this.clearIncomingTimer();
    clearTimeout(this.noticeTimer);
    this.deps.telemetry?.flush(true);
    this.disposed = true;
    this.listeners.clear();
  }

  /** Ghi một mốc đo đạc của cuộc gọi (không bao giờ ném). */
  private mark(callId: string | undefined, stage: CallClientStage, detail?: string): void {
    if (callId) this.deps.telemetry?.mark(callId, stage, detail);
  }

  /* ------------------------------------------------------------ bắt đầu và nhận */

  /** Bấm nút gọi: mở màn xem trước thiết bị (chưa gọi ai). */
  beginStart(conversationId: string, media: CallMedia, title: string, options: { readonly connect?: boolean } = {}): void {
    const s = this.snapshotValue;
    if (!s.enabled) return this.fail('Tính năng gọi chưa được bật cho công ty của bạn.');
    if (s.phase !== 'idle' || s.incoming) return this.fail('Bạn đang trong một cuộc gọi khác.');
    if (options.connect && !this.deps.api.inviteConnect) return this.fail('Chưa gọi được khách trên phiên bản này.');
    this.openPreview(
      { kind: 'start', conversationId, media, title, ...(options.connect ? { connect: true } : {}) },
      media === 'video' ? { cameraOn: true } : { cameraOn: false },
    );
  }

  /**
   * Mở cuộc họp bằng mã (từ trang `/meet/<mã>` hoặc bấm link trong chat ở trợ lý máy tính): hỏi máy chủ cuộc họp (cùng công ty mới thấy), rồi vào màn
   * xem trước mic/camera. KHÔNG vào phòng cho tới khi người dùng bấm "Tham gia". Không có / không quyền thì trả `ok: false` kèm mã HTTP.
   */
  async beginMeeting(code: string): Promise<MeetingOpenResult> {
    const s = this.snapshotValue;
    const api = this.deps.meetingApi;
    if (!s.enabled) return this.meetingFail(0, 'Tính năng họp chưa được bật cho công ty của bạn.');
    if (!api) return this.meetingFail(0, 'Chưa dùng được tính năng họp.');
    if (s.phase !== 'idle' || s.incoming) return this.meetingFail(409, 'Bạn đang trong một cuộc gọi khác.');
    let meeting: Meeting;
    try {
      meeting = await api.byCode(code);
    } catch (error) {
      const status = error instanceof MeetingApiError ? error.status : 0;
      return { ok: false, status, message: status === 404 || status === 403 ? 'Cuộc họp không tồn tại hoặc bạn không có quyền.' : (error as Error).message || 'Không mở được cuộc họp.' };
    }
    if (this.disposed) return { ok: true };
    if (this.snapshotValue.phase !== 'idle') return this.meetingFail(409, 'Bạn đang trong một cuộc gọi khác.');
    this.set({ meeting });
    this.openPreview({ kind: 'meeting', meeting }, { cameraOn: this.snapshotValue.prefs.cameraOn });
    return { ok: true };
  }

  private meetingFail(status: number, message: string): MeetingOpenResult {
    this.fail(message);
    return { ok: false, status, message };
  }

  /** Nhận cuộc gọi đến. `withPreview`: qua màn xem trước thiết bị; không thì vào ngay với mic/camera theo lần trước. */
  beginAccept(withPreview: boolean): void {
    const incoming = this.snapshotValue.incoming;
    if (!incoming || this.snapshotValue.phase !== 'idle') return;
    this.markHandled(incoming.call.callId);
    this.mark(incoming.call.callId, 'answer_tapped', withPreview ? 'preview' : undefined);
    this.clearIncomingTimer();
    this.set({ incoming: null });
    if (withPreview) {
      this.openPreview({ kind: 'accept', call: incoming.call }, incoming.call.media === 'video' ? {} : { cameraOn: false });
      return;
    }
    // Nhận ngay: camera chỉ bật khi là cuộc gọi video VÀ lần trước đang bật.
    const prefs = this.snapshotValue.prefs;
    void this.confirmPreview({ ...prefs, cameraOn: incoming.call.media === 'video' && prefs.cameraOn }, { kind: 'accept', call: incoming.call });
  }

  /**
   * Cửa sổ cuộc gọi riêng mở ra để NHẬN một cuộc gọi (người dùng bấm Nhận ở tab khác): hỏi máy chủ trạng thái cuộc gọi (nhịp tim trả cả cho người
   * đang được mời), rồi xem trước hoặc vào ngay. Cuộc gọi đã hết / đã nhận ở nơi khác thì báo rồi thôi.
   */
  async beginAcceptRemote(callId: string, withPreview: boolean): Promise<void> {
    const s = this.snapshotValue;
    if (s.phase !== 'idle') return;
    this.mark(callId, 'answer_tapped', withPreview ? 'window_preview' : 'window');
    // Nhận ngay (không xem trước): một lượt REST nhận + thẻ, KHÔNG chờ socket của cửa sổ mới nối (trước đây chờ socket rồi mới hỏi trạng thái,
    // nhận, xin thẻ: ba vòng nối tiếp). Máy chủ cũ (404) thì đi đường cũ bên dưới.
    if (!withPreview && this.deps.api.acceptWithToken) {
      const done = await this.acceptDirect(callId);
      if (done) return;
    }
    const ack = await this.heartbeatWhenConnected(callId);
    if (this.disposed) return;
    // Máy chủ không trả lời được (mạng/socket chưa nối): KHÔNG phải "cuộc gọi đã kết thúc", báo đúng để người dùng thử lại.
    if (!ack.ok && ack.error === 'unavailable') {
      this.set({ phase: 'ended', ended: { text: ack.message, reason: 'hangup' } });
      return;
    }
    const call = ack.ok ? ack.call : null;
    const mine = call?.participants.find((p) => p.userId === this.deps.me)?.status;
    if (!call || call.status === 'ended' || mine !== 'invited') {
      this.set({ phase: 'ended', ended: { text: 'Cuộc gọi đã kết thúc hoặc đã được nhận ở nơi khác.', reason: 'hangup' } });
      return;
    }
    if (withPreview) {
      this.openPreview({ kind: 'accept', call }, call.media === 'video' ? {} : { cameraOn: false });
      return;
    }
    const prefs = this.snapshotValue.prefs;
    await this.confirmPreview({ ...prefs, cameraOn: call.media === 'video' && prefs.cameraOn }, { kind: 'accept', call });
  }

  /**
   * Nhận ngay bằng REST (nhận + thẻ một lượt), song song nạp thư viện LiveKit. `false` = máy chủ cũ chưa có đường REST (người gọi đi đường socket).
   * Camera chỉ bật khi là cuộc gọi video VÀ lần trước đang bật.
   */
  private async acceptDirect(callId: string): Promise<boolean> {
    const accept = this.deps.api.acceptWithToken;
    if (!accept) return false;
    this.markHandled(callId);
    this.set({ phase: 'joining', preview: null, error: null, ended: null });
    this.deps.prewarm?.(this.liveKitUrl);
    const result = await accept(callId);
    if (this.disposed) return true;
    // Máy chủ cũ: giữ màn "Đang vào cuộc gọi..." trong lúc đi đường socket.
    if (!result) return false;
    const { ack, token } = result;
    if (!ack.ok) {
      const gone = ack.error === 'ended' || ack.error === 'not_found' || ack.error === 'forbidden';
      this.mark(callId, 'ended_local', `accept_failed:${ack.error}`);
      this.set({
        phase: 'ended',
        ended: {
          text: ack.error === 'answered_elsewhere' ? ANSWERED_ELSEWHERE_TEXT : gone ? 'Cuộc gọi đã kết thúc hoặc đã được nhận ở nơi khác.' : ack.message,
          reason: ack.error === 'answered_elsewhere' ? 'removed' : 'hangup',
        },
      });
      return true;
    }
    this.mark(callId, 'accept_ok', 'rest');
    const prefs = this.snapshotValue.prefs;
    const choice: DevicePrefs = { ...prefs, cameraOn: ack.call.media === 'video' && prefs.cameraOn };
    this.joinChoice = choice;
    this.clearChat();
    const invited = invitedMeeting(ack.call);
    this.set({ call: ack.call, isHost: ack.call.hostId === this.deps.me, pinned: null, ...(invited ? { meeting: invited } : {}) });
    await this.joinRoom(ack.call, choice, token);
    return true;
  }

  /**
   * Cửa sổ cuộc gọi là trang mới: lúc nó bắt đầu, socket realtime thường CHƯA nối nên nhịp tim trả "chưa kết nối" ngay. Chờ socket nối (thử lại
   * khoảng 12 giây) thay vì coi đó là cuộc gọi đã hết. Lỗi khác (không còn, không thuộc cuộc gọi) trả ngay.
   */
  private async heartbeatWhenConnected(callId: string): Promise<CallAck> {
    let ack = await this.deps.api.heartbeat(callId);
    for (let attempt = 0; attempt < CONNECT_RETRIES && !ack.ok && ack.error === 'unavailable' && !this.disposed; attempt += 1) {
      await new Promise<void>((resolve) => setTimeout(resolve, CONNECT_RETRY_MS));
      ack = await this.deps.api.heartbeat(callId);
    }
    return ack;
  }

  /** Tắt chuông ở trang này mà không báo máy chủ (cuộc gọi đã được nhận/từ chối ở tab hay cửa sổ khác của trình duyệt). */
  dismissIncoming(callId?: string): void {
    const incoming = this.snapshotValue.incoming;
    // Tab khác đã nhận/từ chối cuộc này: nhớ lại để lần nhặt chuông sau không hiện lại nó.
    if (callId ?? incoming?.call.callId) this.markHandled((callId ?? incoming?.call.callId) as string);
    if (!incoming || (callId && incoming.call.callId !== callId)) return;
    this.clearIncomingTimer();
    this.set({ incoming: null });
  }

  private openPreview(intent: PreviewIntent, override: Partial<DevicePrefs>): void {
    this.set({
      phase: 'preview',
      preview: intent,
      error: null,
      ended: null,
      prefs: { ...this.snapshotValue.prefs, ...override },
    });
    void this.refreshDevices();
  }

  /** Huỷ màn xem trước (chưa gọi / chưa nhận). Cuộc gọi đến vẫn đang đổ chuông nếu còn. */
  cancelPreview(): void {
    const intent = this.snapshotValue.preview;
    this.set({ phase: 'idle', preview: null, ...(intent?.kind === 'meeting' ? { meeting: null } : {}) });
    if (intent?.kind === 'accept') void this.deps.api.decline(intent.call.callId);
  }

  /** Bấm "Gọi" / "Tham gia" ở màn xem trước (hoặc nhận ngay): lưu lựa chọn thiết bị rồi vào cuộc. */
  async confirmPreview(choice: DevicePrefs, forced?: PreviewIntent): Promise<void> {
    const intent = forced ?? this.snapshotValue.preview;
    if (!intent) return;
    writeDevicePrefs(choice);
    this.set({ prefs: choice, preview: null, phase: 'joining', error: null, ended: null, joinAttempt: 0 });
    this.joinChoice = choice;
    if (intent.kind === 'start') this.lastStart = intent;
    let ack: CallAck;
    let readyToken: CallTokenResponse | undefined;
    if (intent.kind === 'meeting') {
      try {
        const joined = await (this.deps.meetingApi as MeetingApi).join(intent.meeting.code);
        ack = { ok: true, call: joined.call };
        readyToken = joined.token;
      } catch (error) {
        ack = { ok: false, error: 'unavailable', message: (error as Error).message || 'Không vào được cuộc họp.' };
      }
    } else if (intent.kind === 'accept' && this.deps.api.acceptWithToken) {
      // Nhận + thẻ trong MỘT lượt REST (không cần socket); song song nạp thư viện LiveKit. Máy chủ cũ (404) thì đi socket như trước.
      this.deps.prewarm?.(this.liveKitUrl);
      const result = await this.deps.api.acceptWithToken(intent.call.callId);
      if (result) {
        ack = result.ack;
        readyToken = result.token;
      } else {
        ack = await this.deps.api.accept(intent.call.callId);
      }
    } else {
      ack =
        intent.kind === 'start'
          ? intent.connect && this.deps.api.inviteConnect
            ? await this.deps.api.inviteConnect(intent.conversationId, intent.media)
            : await this.deps.api.invite(intent.conversationId, intent.media)
          : await this.deps.api.accept(intent.call.callId);
    }
    if (!ack.ok) {
      // Gọi đi mà máy bận: hiện màn "máy bận" như điện thoại (máy chủ đã ghi thẻ cuộc gọi và báo nhỡ cho người bận), không tắt lặng lẽ.
      if (intent.kind === 'start' && ack.error === 'busy') {
        this.set({ phase: 'ended', ended: { text: ack.message || 'Người nhận đang bận.', reason: 'busy', canRedial: true }, call: null, meeting: null });
        return;
      }
      if (intent.kind === 'accept') this.mark(intent.call.callId, 'ended_local', `accept_failed:${ack.error}`);
      this.set({ phase: 'idle', meeting: null });
      // Đã nhận ở thiết bị khác của mình: không phải lỗi, chỉ báo nhẹ.
      if (ack.error === 'answered_elsewhere') return this.showNotice(ANSWERED_ELSEWHERE_TEXT);
      return this.fail(ack.message);
    }
    if (intent.kind === 'accept') this.mark(ack.call.callId, 'accept_ok', readyToken ? 'rest' : 'socket');
    this.clearChat();
    // Lời mời vào họp (`call.add` của chủ phòng): máy chủ gắn `call.meeting`, nên nhận máy cũng hiện như cuộc họp.
    const invited = intent.kind === 'accept' ? invitedMeeting(ack.call) : null;
    this.set({ call: ack.call, isHost: ack.call.hostId === this.deps.me, pinned: null, ...(invited ? { meeting: invited } : {}) });
    await this.joinRoom(ack.call, choice, readyToken);
  }

  /** Vào phòng LiveKit của cuộc gọi vừa gọi / vừa nhận (thử lại nhanh vài lần); hỏng hẳn thì báo "Không kết nối được" kèm Gọi lại. */
  private async joinRoom(call: CallState, media: JoinMedia, ready?: CallTokenResponse): Promise<void> {
    this.cleanupRoom();
    this.resetMedia();
    const outcome = await this.connectRoom(call, media, ready, JOIN_ATTEMPT_TIMEOUTS_MS.length);
    if (outcome.result === 'stale') return;
    if (outcome.result === 'elsewhere') {
      this.endLocal({ text: ANSWERED_ELSEWHERE_TEXT, reason: 'removed' }, call, 'answered_elsewhere');
      return;
    }
    if (outcome.result === 'failed') {
      await this.abortJoin(call, outcome.message);
      return;
    }
    this.set({ phase: 'in-call', connection: 'connected', joinAttempt: 0 });
    // Người nhận: vào phòng xong là "đã nhận máy" ở phía mình; chưa nghe được tiếng thì đếm giờ bỏ cuộc từ đây.
    this.syncRoom();
    this.startHeartbeat(call.callId);
  }

  /** Cuộc `call` không còn là cuộc đang vào/đang gọi ở trang này (đã kết thúc, đã rời, trang đã đóng). */
  private stale(call: CallState): boolean {
    const s = this.snapshotValue;
    return this.disposed || s.call?.callId !== call.callId || s.phase === 'ended' || s.phase === 'idle';
  }

  /**
   * Nối phòng LiveKit, tối đa `attempts` lần: lần đầu dùng thẻ có sẵn (nhận máy bằng REST trả kèm thẻ), các lần sau xin thẻ mới; mỗi lần chờ tối đa
   * {@link JOIN_ATTEMPT_TIMEOUTS_MS}. Ghi mốc đo đạc từng lần. `stale`: cuộc gọi đã thôi trong lúc nối (máy chủ kết thúc, người dùng cúp).
   */
  private async connectRoom(
    call: CallState,
    media: JoinMedia,
    ready: CallTokenResponse | undefined,
    attempts: number,
    quiet = false,
  ): Promise<
    { readonly result: 'connected' } | { readonly result: 'stale' } | { readonly result: 'elsewhere' } | { readonly result: 'failed'; readonly message: string }
  > {
    let token = ready;
    let reason = '';
    let message = 'Không nối được tới máy chủ cuộc gọi. Kiểm tra mạng rồi gọi lại.';
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      if (this.stale(call)) return { result: 'stale' };
      if (this.snapshotValue.phase === 'joining') this.set({ joinAttempt: attempt });
      if (attempt > 1) {
        this.mark(call.callId, 'connect_retry', `${attempt}/${attempts} ${reason}`.trim());
        const backoff = JOIN_RETRY_BACKOFF_MS[Math.min(attempt - 1, JOIN_RETRY_BACKOFF_MS.length - 1)] ?? 0;
        if (backoff > 0) await sleep(backoff);
        if (this.stale(call)) return { result: 'stale' };
      }
      if (!token || attempt > 1) {
        try {
          token = await this.deps.api.token(call.callId);
        } catch (error) {
          // Cuộc gọi đang ở thiết bị khác của mình: thử lại vô ích, và vào phòng sẽ đá thiết bị kia ra.
          if (answeredElsewhere(error)) return { result: 'elsewhere' };
          reason = `token:${errorText(error)}`;
          message = (error as Error)?.message || 'Không vào được phòng cuộc gọi.';
          token = undefined;
          continue;
        }
      }
      if (this.stale(call)) return { result: 'stale' };
      this.mark(call.callId, 'token_ok');
      const room = this.createBoundRoom();
      this.mark(call.callId, 'room_connecting', attempt > 1 ? `lần ${attempt}` : undefined);
      const timeout = JOIN_ATTEMPT_TIMEOUTS_MS[Math.min(attempt - 1, JOIN_ATTEMPT_TIMEOUTS_MS.length - 1)] ?? JOIN_ATTEMPT_TIMEOUTS_MS[0];
      try {
        await withTimeout(room.connect(token.url, token.token, media, { watchAudio: this.oneToOne(call) }), timeout, `quá ${Math.round(timeout / 1000)} giây`);
      } catch (error) {
        reason = `room:${errorText(error)}`;
        message = 'Không nối được tới máy chủ cuộc gọi. Kiểm tra mạng rồi gọi lại.';
        // Bỏ phòng hỏng (kể cả đang nối dở) để nó không tự nối tiếp ngầm.
        if (this.room === room) this.room = null;
        room.disconnect();
        continue;
      }
      if (this.disposed || this.room !== room) return { result: 'stale' };
      this.mark(call.callId, 'room_connected', attempt > 1 ? `lần ${attempt}` : undefined);
      return { result: 'connected' };
    }
    // Vòng vào lại giữa cuộc (`quiet`) tự ghi mốc khi thật sự bỏ cuộc.
    if (quiet) this.mark(call.callId, 'connect_retry', reason);
    else this.mark(call.callId, 'connect_failed', reason);
    return { result: 'failed', message };
  }

  /** Tạo phòng mới làm phòng hiện tại; sự kiện của phòng CŨ (đã bỏ) không còn tác dụng lên cuộc gọi. */
  private createBoundRoom(): CallRoom {
    const previous = this.room;
    this.room = null;
    previous?.disconnect();
    const holder: { room: CallRoom | null } = { room: null };
    const room = this.deps.createRoom(this.roomHandlers(() => holder.room !== null && holder.room === this.room));
    holder.room = room;
    this.room = room;
    return room;
  }

  private async abortJoin(call: CallState, message: string): Promise<void> {
    void this.stopRecording(false);
    this.cleanupRoom();
    void this.deps.api.end(call.callId);
    this.recorders.clear();
    this.mark(call.callId, 'ended_local', 'connect_failed');
    if (call.meeting || this.snapshotValue.meeting) {
      // Họp bằng link: về trang họp (có nút vào lại) như trước.
      this.set({ phase: 'idle', call: null, participants: [], meeting: null, recordingBy: [], joinAttempt: 0 });
      this.fail(message);
      return;
    }
    // Như Zalo: nói rõ "không kết nối được" và cho gọi lại ngay, không chỉ thoáng một thông báo lỗi.
    this.set({
      phase: 'ended',
      ended: { text: message, reason: 'join_timeout', canRedial: this.redialTarget(call) !== null },
      call,
      participants: [],
      recordingBy: [],
      connection: 'disconnected',
      joinAttempt: 0,
    });
  }

  /* ------------------------------------------------------------ sự kiện từ máy chủ */

  onIncoming(message: CallIncoming): void {
    // Màn "đã kết thúc / không kết nối được" còn đang hiện mà có cuộc gọi đến (vd. bên kia vừa bấm "Gọi lại"): đóng màn đó để chuông kêu, không bỏ lỡ.
    const shown = this.snapshotValue;
    if (
      shown.phase === 'ended' &&
      message.call.status !== 'ended' &&
      message.call.initiatorId !== this.deps.me &&
      message.call.callId !== shown.call?.callId
    ) {
      this.set({ phase: 'idle', ended: null, call: null, meeting: null });
    }
    const s = this.snapshotValue;
    const call = message.call;
    const ringOn: CallRingTarget = message.ringOn === 'desktop' ? 'desktop' : 'all';
    // Trợ lý (đang đổ chuông thay web) mất kết nối: máy chủ gửi lại cuộc gọi này với `all`, trang web chuyển từ chỉ báo im sang đổ chuông.
    const upgrade = s.incoming?.call.callId === call.callId && s.incoming.ringOn === 'desktop' && ringOn === 'all';
    if (s.phase !== 'idle' || (s.incoming && !upgrade) || call.initiatorId === this.deps.me || call.status === 'ended') return;
    this.set({ incoming: { call, ringTimeoutMs: message.ringTimeoutMs, receivedAt: this.now(), ringOn }, notice: null });
    // Đang đổ chuông: làm nóng thư viện + kết nối LiveKit (không đụng micro/camera) để bấm Nhận là vào ngay.
    if (!upgrade) this.deps.prewarm?.(this.liveKitUrl);
    this.mark(call.callId, 'incoming_shown', `ring:${ringOn}${upgrade ? ':upgrade' : ''}`);
    this.clearIncomingTimer();
    // Chuông tự tắt khi máy chủ đã coi là nhỡ (máy chủ cũng gửi `call.state` kết thúc; đây là lưới an toàn nếu mất tín hiệu).
    this.incomingTimer = setTimeout(() => {
      const current = this.snapshotValue.incoming;
      if (current?.call.callId === call.callId) this.set({ incoming: null });
    }, message.ringTimeoutMs + 3_000);
  }

  private markHandled(callId: string): void {
    const now = this.now();
    for (const [id, at] of this.handledCalls) if (now - at > HANDLED_MEMORY_MS) this.handledCalls.delete(id);
    this.handledCalls.set(callId, now);
  }

  /**
   * Nhặt cuộc gọi đang đổ chuông cho mình mà tín hiệu `call.incoming` đã không tới (tab ngủ, mất socket, vừa mở trang). Hỏi máy chủ rồi đưa
   * vào {@link onIncoming}, nên theo đúng luật hiện có: chỉ khi đang rảnh, không trùng cuộc đang hiện, `ringOn` quyết nơi đổ chuông. Lỗi/404 thì bỏ qua lặng lẽ.
   */
  async pickupRinging(): Promise<void> {
    if (this.disposed || (this.snapshotValue.phase !== 'idle' && this.snapshotValue.phase !== 'ended')) return;
    let items: readonly CallIncoming[];
    try {
      items = await this.deps.api.ringing();
    } catch {
      return;
    }
    // Trong lúc chờ, trạng thái có thể đã đổi (đã vào cuộc gọi khác, đã có cuộc đang hiện): onIncoming tự kiểm lại.
    if (this.disposed) return;
    const now = this.now();
    for (const item of items) {
      const mine = item.call.participants.find((p) => p.userId === this.deps.me)?.status;
      const handledAt = this.handledCalls.get(item.call.callId);
      if (mine !== 'invited' || item.ringTimeoutMs < MIN_PICKUP_RING_MS) continue;
      if (handledAt !== undefined && now - handledAt <= HANDLED_MEMORY_MS) continue;
      this.onIncoming(item);
    }
  }

  onState(call: CallState): void {
    const s = this.snapshotValue;
    const mine = call.participants.find((p) => p.userId === this.deps.me)?.status;
    // Có người gọi mình lúc mình đang bận (máy chủ đánh dấu `busy`): báo ngay, mỗi cuộc một lần (thẻ "nhỡ" trong hội thoại vẫn có).
    if (mine === 'busy' && call.initiatorId !== this.deps.me && !this.busyNoticed.has(call.callId)) {
      this.busyNoticed.add(call.callId);
      if (this.busyNoticed.size > 50) this.busyNoticed.delete(this.busyNoticed.values().next().value as string);
      this.showNotice(`${s.nameOf(call.initiatorId)} vừa gọi ${kindLabel(call.media)} cho bạn lúc bạn đang bận.`);
      return;
    }
    // Cuộc đang đổ chuông cho mình thay đổi.
    if (s.incoming?.call.callId === call.callId) {
      if (call.status === 'ended') {
        this.clearIncomingTimer();
        this.set({ incoming: null });
        this.showNotice(
          call.endReason === 'cancelled' || call.endReason === 'timeout'
            ? `Cuộc gọi ${kindLabel(call.media)} nhỡ từ ${s.nameOf(call.initiatorId)}.`
            : null,
        );
      } else if (mine !== 'invited') {
        // Đã nhận hoặc từ chối ở thiết bị/tab khác của mình.
        this.clearIncomingTimer();
        this.set({ incoming: null });
        if (mine === 'joined') this.showNotice('Bạn đã nhận cuộc gọi này ở một thiết bị khác.');
      } else {
        this.set({ incoming: { ...s.incoming, call } });
      }
      return;
    }
    const currentId = s.call?.callId ?? (s.preview?.kind === 'accept' ? s.preview.call.callId : undefined);
    if (currentId !== call.callId) return;
    // Xem trước một cuộc đến mà người gọi đã huỷ / hết giờ: đóng màn xem trước.
    if (s.phase === 'preview' && !s.call) {
      if (call.status === 'ended' || mine !== 'invited') {
        this.set({ phase: 'idle', preview: null });
        this.showNotice(call.status === 'ended' ? `Cuộc gọi ${kindLabel(call.media)} nhỡ từ ${s.nameOf(call.initiatorId)}.` : null);
      }
      return;
    }
    if (!s.call) return;
    // Đã biết bên kia bắt máy (gói trước, hoặc thấy họ trong phòng LiveKit) mà gói này chưa có `answeredAt`: gói cũ đến muộn — bỏ, không quay lại
    // "Đang gọi...". Máy chủ không bao giờ xoá `answeredAt` của một cuộc chưa kết thúc.
    if (call.status !== 'ended' && !call.answeredAt && s.call.callId === call.callId && s.call.answeredAt) return;
    this.set({ call, isHost: call.hostId === this.deps.me });
    if (call.status === 'ended') return this.finish(call);
    if (mine === 'left' || mine === 'declined' || mine === 'missed') {
      // Bị chủ phòng mời ra (hoặc rời ở tab khác).
      this.endLocal({ text: this.snapshotValue.meeting ? 'Bạn đã rời cuộc họp.' : 'Bạn đã rời cuộc gọi.', reason: 'removed' }, call);
      return;
    }
    // Máy chủ báo hai bên đã có tiếng (webhook LiveKit) / bên kia đã nhận máy: cập nhật "Đang kết nối…" và hẹn bỏ cuộc.
    this.noteServerConnected(call);
    this.updateConnecting();
  }

  /** Máy chủ có `connectedAt` mà máy này chưa biết lúc có tiếng: lấy mốc của máy chủ (không muộn hơn bây giờ). */
  private noteServerConnected(call: CallState | null): void {
    if (!call?.connectedAt || this.snapshotValue.talkStartedAt !== null || this.snapshotValue.phase !== 'in-call') return;
    const at = Date.parse(call.connectedAt);
    this.set({ talkStartedAt: Number.isFinite(at) ? Math.min(at, this.now()) : this.now() });
  }

  /** Cuộc 1-1 (không phải họp, chưa thành phòng nhiều người). */
  private oneToOne(call: CallState): boolean {
    return !call.meeting && call.mode === 'pair' && call.participants.filter((p) => p.status === 'joined' || p.status === 'invited').length <= 2;
  }

  /**
   * Cuộc 1-1 đã nhận máy (người gọi: bên kia đã bấm Nhận; người nhận: đã vào phòng) mà chưa có tiếng: hẹn {@link CONNECT_GIVEUP_MS} rồi báo "Không kết nối
   * được" (máy chủ có webhook thì thường tự kết thúc `failed` sớm hơn). Có tiếng / hết cuộc thì huỷ hẹn.
   */
  private updateConnecting(): void {
    const s = this.snapshotValue;
    const call = s.call;
    const answered = call ? call.initiatorId !== this.deps.me || Boolean(call.answeredAt) : false;
    const waiting = Boolean(call && s.phase === 'in-call' && call.status !== 'ended' && s.talkStartedAt === null && answered && this.oneToOne(call));
    if (!waiting || !call) {
      this.connectingSince = null;
      clearTimeout(this.giveupTimer);
      this.giveupTimer = undefined;
      return;
    }
    if (this.connectingSince !== null) return;
    this.connectingSince = this.now();
    const callId = call.callId;
    this.giveupTimer = setTimeout(() => this.giveUpConnecting(callId), CONNECT_GIVEUP_MS);
  }

  private giveUpConnecting(callId: string): void {
    this.giveupTimer = undefined;
    const s = this.snapshotValue;
    const call = s.call;
    if (!call || call.callId !== callId || s.phase !== 'in-call' || s.talkStartedAt !== null || call.status === 'ended') return;
    void this.deps.api.end(callId);
    this.endLocal(
      { text: 'Không kết nối được. Hai bên chưa nghe được nhau, hãy kiểm tra mạng rồi gọi lại.', reason: 'join_timeout', canRedial: this.redialTarget(call) !== null },
      call,
      'no_media',
    );
  }

  /** Gọi lại được không (đúng hội thoại, cùng loại): có hội thoại (không phải họp bằng link). */
  private redialTarget(call: CallState | null): { conversationId: string; media: CallMedia; title: string; connect: boolean } | null {
    if (!call) {
      const last = this.lastStart;
      return last ? { conversationId: last.conversationId, media: last.media, title: last.title, connect: last.connect === true } : null;
    }
    if (call.meeting) return null;
    const conversationId = call.connect?.conversationId ?? call.conversationId;
    if (!conversationId) return null;
    const others = call.participants.filter((p) => p.userId !== this.deps.me);
    const title = call.connect
      ? call.connect.customerName || 'Khách hàng'
      : others.length === 1 && others[0]
        ? this.snapshotValue.nameOf(others[0].userId)
        : 'cuộc trò chuyện';
    return { conversationId, media: call.media, title, connect: Boolean(call.connect) };
  }

  /**
   * Bấm "Gọi lại" ở màn kết thúc (không kết nối được, mất kết nối, không ai bắt máy...): gọi lại đúng hội thoại, cùng loại (thoại/video), vào thẳng với
   * micro/camera như lần trước (không qua màn xem trước).
   */
  redial(): void {
    const s = this.snapshotValue;
    if (s.phase !== 'ended') return;
    const target = this.redialTarget(s.call);
    if (!target) return;
    if (!s.enabled || (target.connect && !this.deps.api.inviteConnect)) {
      this.set({ phase: 'idle', ended: null, call: null, meeting: null });
      return this.fail(s.enabled ? 'Chưa gọi được khách trên phiên bản này.' : 'Tính năng gọi chưa được bật cho công ty của bạn.');
    }
    // Không qua "idle" (cửa sổ cuộc gọi riêng coi "idle" là đã thôi): bỏ cuộc cũ rồi vào thẳng "đang kết nối".
    this.set({ ended: null, call: null, meeting: null });
    const prefs = s.prefs;
    void this.confirmPreview(
      { ...prefs, cameraOn: target.media === 'video' && prefs.cameraOn },
      { kind: 'start', conversationId: target.conversationId, media: target.media, title: target.title, ...(target.connect ? { connect: true } : {}) },
    );
  }

  /** Cuộc kết thúc theo máy chủ thì có nút "Gọi lại" khi: không kết nối được; người gọi thấy không ai bắt máy / máy bận / bị từ chối. */
  private canRedialAfter(call: CallState): boolean {
    if (!this.redialTarget(call)) return false;
    if (call.endReason === 'join_timeout') return true;
    return call.initiatorId === this.deps.me && (call.endReason === 'timeout' || call.endReason === 'busy' || call.endReason === 'declined');
  }

  /** Cuộc gọi kết thúc theo máy chủ. */
  private finish(call: CallState): void {
    // Thời lượng tính từ lúc hai bên có tiếng (máy chủ biết thì theo máy chủ); máy chủ không theo dõi được phòng thì như trước (từ lúc nhận máy).
    const talkFrom = callTalkStartedAt(call);
    const local = this.snapshotValue.talkStartedAt;
    const duration = talkFrom && call.endedAt ? Date.parse(call.endedAt) - Date.parse(talkFrom) : local !== null ? this.now() - local : 0;
    let text: string;
    switch (call.endReason) {
      case 'join_timeout':
        text = 'Không kết nối được. Hai bên chưa nghe được nhau, hãy kiểm tra mạng rồi gọi lại.';
        break;
      case 'declined':
        text = 'Người nhận đã từ chối cuộc gọi.';
        break;
      case 'timeout':
        text = 'Không ai bắt máy.';
        break;
      case 'cancelled':
        text = 'Cuộc gọi đã huỷ.';
        break;
      case 'busy':
        text = 'Người nhận đang bận.';
        break;
      case 'host_ended':
        text = this.snapshotValue.meeting ? 'Chủ phòng đã kết thúc cuộc họp.' : 'Chủ phòng đã kết thúc cuộc gọi.';
        break;
      default:
        text = `${this.snapshotValue.meeting ? 'Cuộc họp' : 'Cuộc gọi'} đã kết thúc${duration > 0 ? ` · ${formatDuration(duration)}` : '.'}`;
    }
    this.endLocal({ text, reason: call.endReason, ...(this.canRedialAfter(call) ? { canRedial: true } : {}) }, call);
  }

  private endLocal(ended: CallEndedView, call: CallState, detail?: string): void {
    this.mark(call.callId, 'ended_local', detail ?? String(ended.reason ?? 'hangup'));
    this.cleanup();
    this.recorders.clear();
    this.set({ phase: 'ended', ended, call, participants: [], connection: 'disconnected', recordingBy: [], joinAttempt: 0 });
    this.showNotice(null);
  }

  /** Đóng màn "Cuộc gọi đã kết thúc". */
  dismissEnded(): void {
    if (this.snapshotValue.phase === 'ended') this.set({ phase: 'idle', ended: null, call: null, meeting: null });
  }

  /* ------------------------------------------------------------ thao tác trong cuộc gọi */

  async decline(): Promise<void> {
    const incoming = this.snapshotValue.incoming;
    if (!incoming) return;
    this.markHandled(incoming.call.callId);
    this.clearIncomingTimer();
    this.set({ incoming: null });
    await this.deps.api.decline(incoming.call.callId);
  }

  /** Rời cuộc gọi (khi người gọi còn đang đổ chuông thì là "huỷ"). */
  async hangup(): Promise<void> {
    const call = this.snapshotValue.call;
    if (!call) return;
    // Bấm Huỷ khi còn đang kết nối (màn "Đang kết nối…"): dừng ngay ở máy này, không chờ máy chủ báo lại qua socket (có thể chưa nối).
    const joining = this.snapshotValue.phase === 'joining';
    const ack = await this.deps.api.end(call.callId);
    const still = this.snapshotValue.call?.callId === call.callId && this.snapshotValue.phase !== 'ended';
    if (still && joining) {
      this.endLocal({ text: 'Đã huỷ cuộc gọi.', reason: 'cancelled' }, call, 'cancel_joining');
    } else if (still && !ack.ok) {
      // Máy chủ không còn cuộc này: dọn phía mình.
      this.endLocal({ text: 'Cuộc gọi đã kết thúc.', reason: 'hangup' }, call);
    }
  }

  async endForAll(): Promise<void> {
    const call = this.snapshotValue.call;
    if (!call) return;
    const ack = await this.deps.api.end(call.callId, true);
    if (!ack.ok) this.fail(ack.message);
  }

  /** Mời thêm người; `customerIds` chỉ cho cuộc gọi ERP Connect (khách của hội thoại). */
  async addPeople(userIds: readonly string[], customerIds: readonly string[] = []): Promise<boolean> {
    const call = this.snapshotValue.call;
    if (!call) return false;
    const ack = customerIds.length > 0 ? await this.deps.api.add(call.callId, userIds, customerIds) : await this.deps.api.add(call.callId, userIds);
    if (!ack.ok) {
      this.fail(ack.message);
      return false;
    }
    this.set({ call: ack.call });
    return true;
  }

  async moderate(userId: string, action: CallModerateAction): Promise<void> {
    const call = this.snapshotValue.call;
    if (!call) return;
    const ack = await this.deps.api.moderate(call.callId, userId, action);
    if (!ack.ok) this.fail(ack.message);
    else if (action === 'mute') this.showNotice(`Đã tắt micro của ${this.snapshotValue.nameOf(userId)}.`);
  }

  async toggleMic(): Promise<void> {
    const room = this.room;
    if (!room) return;
    try {
      await room.setMic(!room.micEnabled, this.snapshotValue.prefs.micId);
      this.rememberToggle({ micOn: room.micEnabled });
    } catch (error) {
      this.fail(describeMediaProblem(error, 'mic', this.deps.inAssistant).message);
    }
    this.syncRoom();
  }

  async toggleCamera(): Promise<void> {
    const room = this.room;
    if (!room) return;
    try {
      await room.setCamera(!room.cameraEnabled, this.snapshotValue.prefs.cameraId);
      this.rememberToggle({ cameraOn: room.cameraEnabled });
    } catch (error) {
      this.fail(describeMediaProblem(error, 'camera', this.deps.inAssistant).message);
    }
    this.syncRoom();
  }

  async toggleScreen(): Promise<void> {
    const room = this.room;
    if (!room) return;
    const sharing = room.screenEnabled;
    const done = await room.setScreenShare(!sharing);
    if (!done && !sharing) this.showNotice('Chưa chia sẻ được màn hình (bạn có thể đã bấm Huỷ).');
    this.syncRoom();
  }

  /** Đổi thiết bị đang dùng (và nhớ cho lần sau). */
  async switchDevice(kind: CallDeviceKind, deviceId: string): Promise<void> {
    const key = kind === 'audioinput' ? 'micId' : kind === 'videoinput' ? 'cameraId' : 'speakerId';
    const prefs = { ...this.snapshotValue.prefs, [key]: deviceId || undefined } as DevicePrefs;
    writeDevicePrefs(prefs);
    this.set({ prefs });
    if (!this.room || !deviceId) return;
    try {
      await this.room.switchDevice(kind, deviceId);
    } catch (error) {
      this.fail(describeMediaProblem(error, kind === 'videoinput' ? 'camera' : 'mic', this.deps.inAssistant).message);
    }
  }

  setLayout(layout: CallLayout): void {
    this.set({ layout });
  }

  pin(identity: string | null): void {
    this.set({ pinned: identity, layout: identity ? 'speaker' : this.snapshotValue.layout });
  }

  setChatOpen(open: boolean): void {
    this.chatOpen = open;
    if (open) this.set({ unreadChat: 0 });
  }

  private newId(): string {
    return typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${this.now()}-${Math.random().toString(36).slice(2)}`;
  }

  /** Thêm tin vào chat; tin cũ quá 300 thì bỏ (kèm tệp của chúng). */
  private pushChat(message: CallChatMessage, fileState?: CallChatFileState, unread = false): void {
    const s = this.snapshotValue;
    const all = [...s.chat, message];
    const dropped = all.length > CHAT_KEEP ? all.slice(0, all.length - CHAT_KEEP) : [];
    const chatFiles: Record<string, CallChatFileState> = { ...s.chatFiles };
    if (fileState) chatFiles[message.id] = fileState;
    for (const old of dropped) this.forgetFile(old.id, chatFiles);
    this.set({
      chat: dropped.length > 0 ? all.slice(-CHAT_KEEP) : all,
      chatFiles,
      ...(unread ? { unreadChat: this.chatOpen ? 0 : s.unreadChat + 1 } : {}),
    });
  }

  private forgetFile(id: string, chatFiles?: Record<string, CallChatFileState>): void {
    const url = this.fileUrls.get(id);
    if (url) URL.revokeObjectURL(url);
    this.fileUrls.delete(id);
    this.fileBlobs.delete(id);
    if (chatFiles) delete chatFiles[id];
  }

  /** Xoá sạch chat của cuộc gọi: tin, tệp, URL blob (thu hồi). Chat cuộc gọi không lưu lịch sử. */
  private clearChat(): void {
    for (const url of this.fileUrls.values()) URL.revokeObjectURL(url);
    this.fileUrls.clear();
    this.fileBlobs.clear();
    this.set({ chat: [], chatFiles: {}, unreadChat: 0 });
  }

  private updateFile(id: string, patch: Partial<CallChatFileState>): void {
    const current = this.snapshotValue.chatFiles[id];
    if (!current) return;
    this.set({ chatFiles: { ...this.snapshotValue.chatFiles, [id]: { ...current, ...patch } } });
  }

  /** Tệp đang đợi/đang truyền/đã có nằm trong bộ nhớ (tính cả tệp đang nhận) để chặn tràn bộ nhớ. */
  private heldFileBytes(): number {
    const { chat, chatFiles } = this.snapshotValue;
    let total = 0;
    for (const message of chat) {
      const state = message.file ? chatFiles[message.id] : undefined;
      if (message.file && state && (state.status !== 'failed' || state.available)) total += message.file.size;
    }
    return total;
  }

  async sendChat(text: string): Promise<void> {
    const body = text.trim().slice(0, 2_000);
    if (!body || !this.room) return;
    const message: CallChatMessage = { id: this.newId(), from: this.deps.me, text: body, at: new Date(this.now()).toISOString() };
    this.pushChat(message);
    await this.room.sendChat(message).catch(() => this.fail('Chưa gửi được tin trong cuộc gọi.'));
  }

  /**
   * Gửi tệp vào chat cuộc gọi: truyền thẳng tới mọi người trong phòng qua LiveKit (byte stream), KHÔNG tải lên máy chủ lưu trữ, không tạo bản
   * ghi nào. Tệp sai (rỗng, quá 20 MB, loại cấm) hoặc quá số lượng thì báo lỗi tiếng Việt và không gửi tệp đó. Trả khi tất cả đã gửi xong.
   */
  async sendFiles(files: readonly File[]): Promise<void> {
    const room = this.room;
    if (!room || this.snapshotValue.phase !== 'in-call' || files.length === 0) return;
    if (files.length > CALL_FILE_MAX_COUNT) return this.fail(CALL_FILE_TOO_MANY);
    const problems: string[] = [];
    const queue: { id: string; messageId: string; file: File }[] = [];
    let held = this.heldFileBytes();
    for (const file of files) {
      const name = sanitizeFileName(file.name);
      const problem = problemOfCallFile({ name, size: file.size });
      if (problem) {
        problems.push(problem);
        continue;
      }
      if (held + file.size > CALL_FILE_TOTAL_MAX_BYTES) {
        problems.push(`${name}: ${CALL_FILE_MEMORY_FULL}`);
        continue;
      }
      held += file.size;
      const messageId = this.newId();
      const id = `${this.deps.me}:${messageId}`;
      this.fileBlobs.set(id, file);
      const info: CallChatFile = { id, name, size: file.size, type: fileTypeOf(name, file.type) };
      this.pushChat({ id, from: this.deps.me, text: '', at: new Date(this.now()).toISOString(), file: info }, { status: 'sending', progress: 0, available: true });
      queue.push({ id, messageId, file });
    }
    if (problems.length > 0) this.fail(problems.join(' '));
    for (const item of queue) {
      try {
        await room.sendFile({ messageId: item.messageId, file: item.file }, (progress) => this.updateFile(item.id, { progress }));
        this.updateFile(item.id, { status: 'ready', progress: 1 });
      } catch {
        this.updateFile(item.id, { status: 'failed' });
        this.fail(`Chưa gửi được tệp ${sanitizeFileName(item.file.name)}.`);
      }
    }
  }

  /** URL `blob:` để xem trước / tải về một tệp trong chat (tạo khi cần, thu hồi khi cuộc gọi kết thúc). `null` nếu chưa có nội dung. */
  fileUrl(id: string): string | null {
    const cached = this.fileUrls.get(id);
    if (cached) return cached;
    const blob = this.fileBlobs.get(id);
    if (!blob || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return null;
    const url = URL.createObjectURL(blob);
    this.fileUrls.set(id, url);
    return url;
  }

  /** Phòng báo có tệp tới: chỉ nhận từ người đang trong cuộc, đúng giới hạn, chưa trùng, còn chỗ trong bộ nhớ. */
  private acceptIncomingFile(incoming: CallIncomingFile): boolean {
    const s = this.snapshotValue;
    if (s.phase !== 'in-call' || !s.call || incoming.from === this.deps.me) return false;
    if (s.call.participants.find((p) => p.userId === incoming.from)?.status !== 'joined') return false;
    const name = sanitizeFileName(incoming.name);
    if (problemOfCallFile({ name, size: incoming.size }) || s.chatFiles[incoming.id] || s.chat.some((m) => m.id === incoming.id)) return false;
    if (this.heldFileBytes() + incoming.size > CALL_FILE_TOTAL_MAX_BYTES) {
      this.fail(`${s.nameOf(incoming.from)} gửi tệp ${name} nhưng bộ nhớ chứa tệp của cuộc gọi đã đầy, bạn không nhận được tệp này.`);
      return false;
    }
    const file: CallChatFile = { id: incoming.id, name, size: incoming.size, type: fileTypeOf(name, incoming.type) };
    this.pushChat({ id: incoming.id, from: incoming.from, text: '', at: new Date(this.now()).toISOString(), file }, { status: 'receiving', progress: 0, available: false }, true);
    return true;
  }

  private finishIncomingFile(id: string, blob: Blob): void {
    const message = this.snapshotValue.chat.find((m) => m.id === id);
    const state = this.snapshotValue.chatFiles[id];
    if (!message?.file || state?.status !== 'receiving') return;
    if (blob.size !== message.file.size) return this.updateFile(id, { status: 'failed' });
    this.fileBlobs.set(id, blob);
    this.updateFile(id, { status: 'ready', progress: 1, available: true });
  }

  /** Mất phòng giữa chừng: các tệp đang truyền/nhận dở coi là lỗi (tệp đã có thì giữ). */
  private failFilesInFlight(): void {
    const chatFiles = this.snapshotValue.chatFiles;
    const stuck = Object.keys(chatFiles).filter((id) => chatFiles[id]!.status === 'sending' || chatFiles[id]!.status === 'receiving');
    if (stuck.length === 0) return;
    const next = { ...chatFiles };
    for (const id of stuck) next[id] = { ...chatFiles[id]!, status: 'failed' };
    this.set({ chatFiles: next });
  }

  dismissError(): void {
    this.set({ error: null });
  }

  /** Cập nhật danh sách thiết bị (cắm/rút thiết bị): thiết bị đã chọn mà biến mất thì quay về "mặc định" và báo. */
  async refreshDevices(): Promise<void> {
    const devices = await (this.deps.listDevices ?? listDevices)();
    const prefs = this.snapshotValue.prefs;
    const missing = (id: string | undefined, list: readonly MediaDeviceInfo[]) => Boolean(id) && devices !== NO_DEVICES && list.length > 0 && !list.some((device) => device.deviceId === id);
    const next: { -readonly [K in keyof DevicePrefs]: DevicePrefs[K] } = { ...prefs };
    let changed = false;
    if (missing(prefs.micId, devices.mics)) {
      delete next.micId;
      changed = true;
    }
    if (missing(prefs.cameraId, devices.cameras)) {
      delete next.cameraId;
      changed = true;
    }
    if (missing(prefs.speakerId, devices.speakers)) {
      delete next.speakerId;
      changed = true;
    }
    this.set({ devices, ...(changed ? { prefs: next } : {}) });
    if (changed) {
      this.showNotice('Thiết bị đã chọn vừa bị rút ra, đã chuyển sang thiết bị mặc định.');
      if (this.room && this.snapshotValue.phase === 'in-call') {
        // Phòng LiveKit tự chuyển sang thiết bị mặc định khi đang dùng thiết bị bị rút; ép lại nếu mic/camera đang bật.
        if (prefs.micId && !next.micId && this.room.micEnabled) await this.room.setMic(true).catch(() => undefined);
        if (prefs.cameraId && !next.cameraId && this.room.cameraEnabled) await this.room.setCamera(true).catch(() => undefined);
      }
    }
  }

  /* ------------------------------------------------------------ ghi âm */

  private recordingEvent(event: RecordingEvent): void {
    this.set({ recording: nextRecordingState(this.snapshotValue.recording, event) });
  }

  /** Báo cả phòng mình bắt đầu/thôi ghi âm (banner cho mọi người). Lỗi gửi không làm hỏng việc ghi. */
  private signalRecording(recording: boolean): void {
    const room = this.room;
    if (!room?.sendRecordingSignal) return;
    this.recordingSignalledTo = new Set(recording ? this.snapshotValue.participants.map((participant) => participant.identity) : []);
    void room.sendRecordingSignal(recording).catch(() => undefined);
  }

  /** Tên đặt cho tệp: tên cuộc họp, người kia (gọi 1-1) hoặc "cuộc gọi nhóm". */
  private recordingTitleOf(): string {
    const s = this.snapshotValue;
    if (s.meeting) return s.meeting.title;
    const others = (s.call?.participants ?? []).filter((p) => p.userId !== this.deps.me);
    if (others.length === 1) return s.nameOf(others[0]!.userId);
    return 'cuoc-goi-nhom';
  }

  /**
   * Bấm Ghi âm: trộn mic của mình + tiếng mọi người khác, ghi vào bộ nhớ máy này. Chỉ người ghi thấy trạng thái ghi; người khác không được
   * báo (quyết định của chủ sản phẩm). Lỗi thì báo "Không ghi âm được: ..." và
   * cuộc gọi vẫn chạy bình thường.
   */
  async startRecording(): Promise<void> {
    const s = this.snapshotValue;
    const deps = this.deps.recording;
    if (!deps) return this.fail('Không ghi âm được: trình duyệt này không hỗ trợ ghi âm.');
    if (!this.room || s.phase !== 'in-call' || s.recording.status !== 'idle') return;
    if (s.recordingSave) return this.fail('Hãy lưu hoặc bỏ bản ghi âm trước rồi mới ghi tiếp.');
    this.recordingEvent({ type: 'start' });
    // Gói của công ty có thể tắt ghi âm: hỏi máy chủ trước khi bắt đầu ghi.
    const recordingCallId = s.call?.callId;
    if (recordingCallId && this.deps.api.authorizeRecording) {
      try {
        await this.deps.api.authorizeRecording(recordingCallId);
      } catch (error) {
        this.recordingEvent({ type: 'failed' });
        return this.fail((error as Error)?.message || 'Tính năng ghi âm chưa được bật cho gói của bạn.');
      }
      if (this.disposed) return;
    }
    let recorder: RecorderHandle;
    try {
      recorder = deps.create(
        () => this.room?.audioTracks() ?? [],
        (error) => {
          if (this.recorder !== recorder) return;
          this.fail(`Không ghi âm được: ${(error as Error)?.message || 'lỗi của trình duyệt'}. Đã dừng ghi, phần đã ghi vẫn lưu được.`);
          void this.stopRecording(false);
        },
      );
      this.recorder = recorder;
      await recorder.start();
    } catch (error) {
      this.recorder = null;
      this.recordingEvent({ type: 'failed' });
      return this.fail(`Không ghi âm được: ${(error as Error)?.message || 'lỗi của trình duyệt'}.`);
    }
    // Trong lúc chờ, cuộc gọi có thể đã kết thúc (đã gọi stopRecording) hoặc trang đã đóng.
    if (this.recorder !== recorder || this.disposed) return;
    const at = this.now();
    this.recordingTitle = this.recordingTitleOf();
    this.recordingStartedAt = at;
    this.recordingEvent({ type: 'started', at });
    this.signalRecording(true);
  }

  /**
   * Dừng ghi (bấm Dừng ghi, hoặc cuộc gọi kết thúc/rời/mất kết nối hẳn): gói bản ghi rồi hỏi nơi lưu. `byUser`: người
   * dùng vừa bấm nút nên mở luôn hộp chọn nơi lưu; tự dừng thì hiện hộp "Lưu bản ghi âm vào đâu?" để người dùng bấm (trình duyệt chỉ mở
   * hộp chọn nơi lưu khi người dùng thao tác).
   */
  async stopRecording(byUser = true): Promise<void> {
    const recorder = this.recorder;
    const status = this.snapshotValue.recording.status;
    if (!recorder || (status !== 'recording' && status !== 'starting')) return;
    this.recorder = null;
    if (status === 'starting') {
      // Chưa bắt đầu xong: bỏ luôn (chưa ghi gì, chưa báo ai).
      this.recordingEvent({ type: 'failed' });
      void recorder.stop().catch(() => undefined);
      return;
    }
    this.recordingEvent({ type: 'stop' });
    this.signalRecording(false);
    let result: Awaited<ReturnType<RecorderHandle['stop']>>;
    try {
      result = await recorder.stop();
    } catch (error) {
      this.recordingEvent({ type: 'failed' });
      return this.fail(`Không ghi âm được: ${(error as Error)?.message || 'lỗi của trình duyệt'}.`);
    }
    this.recordingEvent({ type: 'stopped' });
    if (result.blob.size === 0) return this.fail('Không ghi âm được: bản ghi trống.');
    const startedAt = new Date(this.recordingStartedAt || this.now());
    this.recordingBlob = { blob: result.blob, mimeType: result.mimeType, extension: result.extension };
    this.set({
      recordingSave: {
        fileName: recordingFileName(this.recordingTitle || this.recordingTitleOf(), startedAt, result.extension),
        durationMs: result.durationMs,
        size: result.blob.size,
        step: 'choose',
        busy: false,
      },
    });
    if (byUser) await this.saveRecording();
  }

  /** Mở hộp chọn nơi lưu (phải gọi từ thao tác của người dùng) và ghi bản ghi vào đó. Huỷ hộp chọn thì hỏi lại "Bỏ bản ghi âm này?". */
  async saveRecording(): Promise<void> {
    const pending = this.snapshotValue.recordingSave;
    const held = this.recordingBlob;
    const deps = this.deps.recording;
    if (!pending || !held || !deps || pending.busy) return;
    this.set({ recordingSave: { ...pending, busy: true } });
    let result: RecordingSaveResult;
    try {
      result = await deps.save(held.blob, pending.fileName, held.mimeType, held.extension);
    } catch {
      result = 'failed';
    }
    if (this.recordingBlob !== held) return;
    const step = nextSaveStep(result);
    if (step === null) {
      this.recordingBlob = null;
      this.set({ recordingSave: null });
      this.showNotice(result === 'saved' ? 'Đã lưu bản ghi âm về máy.' : 'Đã tải bản ghi âm xuống máy (xem thư mục tải về của trình duyệt).');
      return;
    }
    if (result === 'failed') this.fail('Không lưu được bản ghi âm. Hãy chọn nơi lưu khác.');
    this.set({ recordingSave: { ...pending, step, busy: false } });
  }

  /** Bấm "Bỏ" ở hộp "Lưu bản ghi âm vào đâu?": hỏi lại cho chắc. */
  askDiscardRecording(): void {
    const pending = this.snapshotValue.recordingSave;
    if (pending && !pending.busy) this.set({ recordingSave: { ...pending, step: 'confirm-discard' } });
  }

  /** Bỏ hẳn bản ghi (đã hỏi lại): xoá khỏi bộ nhớ. */
  discardRecording(): void {
    this.recordingBlob = null;
    this.set({ recordingSave: null });
  }

  /** Có bản ghi đang ghi hoặc chưa lưu (đóng trang là mất). */
  get hasUnsavedRecording(): boolean {
    return this.snapshotValue.recording.status !== 'idle' || this.snapshotValue.recordingSave !== null;
  }

  /* ------------------------------------------------------------ phòng LiveKit */

  /**
   * Sự kiện của một phòng LiveKit. `live()` = phòng này còn là phòng hiện tại: phòng đã bỏ (lần nối hỏng, phòng cũ trước khi vào lại) báo gì cũng không được
   * đụng tới cuộc gọi (nếu không, phòng cũ báo "mất kết nối" sẽ kéo cả cuộc vào vòng nối lại).
   */
  private roomHandlers(live: () => boolean = () => true): CallRoomHandlers {
    return {
      onChange: () => {
        if (live()) this.syncRoom();
      },
      onChat: (message) => {
        if (!live() || message.from === this.deps.me) return;
        // Tin chữ thôi: tệp chỉ đi qua byte stream (onFile*), tin trên kênh chat không được tự khai có tệp.
        this.pushChat({ id: message.id, from: message.from, text: message.text, at: message.at }, undefined, true);
      },
      onRecordingSignal: (from, recording) => {
        if (!live() || from === this.deps.me) return;
        if (recording) this.recorders.add(from);
        else this.recorders.delete(from);
        this.set({ recordingBy: [...this.recorders] });
      },
      onFileStart: (file) => live() && this.acceptIncomingFile(file),
      onFileProgress: (id, progress) => {
        if (this.snapshotValue.chatFiles[id]?.status === 'receiving') this.updateFile(id, { progress });
      },
      onFileDone: (id, blob) => this.finishIncomingFile(id, blob),
      onFileFailed: (id) => {
        if (this.snapshotValue.chatFiles[id]?.status === 'receiving') this.updateFile(id, { status: 'failed' });
      },
      onConnection: (connection) => {
        if (live()) this.noteConnection(connection);
      },
      onAudioBlocked: (blocked) => {
        if (live()) this.set({ audioBlocked: blocked });
      },
      onLocalMic: (event) => {
        // Đo mở micro chỉ cho cuộc 1-1 (họp/nhóm không đổi).
        const call = this.snapshotValue.call;
        if (!live() || !call || !this.oneToOne(call)) return;
        const { stage, detail } = localMicMark(event);
        this.mark(call.callId, stage, detail);
      },
      onDisconnected: (reason) => {
        if (live()) void this.onRoomDisconnected(reason);
      },
      onDeviceError: (error, kind) => {
        if (!live()) return;
        const wanted = kind === 'videoinput' ? 'camera' : kind === 'audioinput' ? 'mic' : 'both';
        this.fail(describeMediaProblem(error, wanted, this.deps.inAssistant).message);
        this.syncRoom();
      },
    };
  }

  /** Trạng thái đường truyền của phòng; LiveKit tự nối lại (đổi mạng ngắn) thì ghi mốc rớt / nối lại. */
  private noteConnection(connection: CallConnection): void {
    const before = this.snapshotValue.connection;
    this.set({ connection });
    if (this.rejoining || this.snapshotValue.phase !== 'in-call') return;
    const callId = this.snapshotValue.call?.callId;
    if (connection === 'reconnecting' && before === 'connected') this.mark(callId, 'reconnecting', 'livekit');
    if (connection === 'connected' && before === 'reconnecting') this.mark(callId, 'reconnected', 'livekit');
  }

  /** Cuộc gọi mới: quên mốc có tiếng / người đã thấy của cuộc trước. */
  private resetMedia(): void {
    this.remoteSeenAt.clear();
    clearTimeout(this.noMicTimer);
    this.noMicTimer = undefined;
    clearTimeout(this.giveupTimer);
    this.giveupTimer = undefined;
    this.connectingSince = null;
    this.peerAudio.reset();
    clearTimeout(this.peerAudioTimer);
    this.peerAudioTimer = undefined;
    this.set({ talkStartedAt: null, peerAudio: null });
  }

  /**
   * Tiếng thật của người kia trong cuộc 1-1 (để giao diện thôi "Đang chờ tiếng…" và đếm giờ) và các mốc `remote_mic` / `audio_heard`. Không đụng
   * {@link talkStartedAt} (máy chủ, hẹn bỏ cuộc, thời lượng vẫn như cũ). Họp / gọi nhóm: `null`, không đo.
   */
  private notePeerAudio(participants: readonly CallParticipantView[]): void {
    const s = this.snapshotValue;
    const call = s.call;
    if (!call || s.phase !== 'in-call' || !this.oneToOne(call)) {
      clearTimeout(this.peerAudioTimer);
      this.peerAudioTimer = undefined;
      if (s.peerAudio !== null) this.set({ peerAudio: null });
      return;
    }
    const update = this.peerAudio.update(participants, this.now());
    for (const mark of update.marks) this.mark(call.callId, mark.stage, mark.detail);
    if (!samePeerAudio(s.peerAudio, update.peerAudio)) this.set({ peerAudio: update.peerAudio });
    clearTimeout(this.peerAudioTimer);
    this.peerAudioTimer = undefined;
    if (update.recheckInMs !== null) {
      this.peerAudioTimer = setTimeout(() => {
        this.peerAudioTimer = undefined;
        this.syncRoom();
      }, update.recheckInMs + 50);
    }
  }

  /**
   * Hai bên đã có tiếng chưa, theo phòng của máy này: nhận được luồng micro của người khác (chắc chắn nhất), hoặc người khác ở trong phòng mà KHÔNG phát micro
   * quá {@link NO_MIC_GRACE_MS} (micro của họ hỏng/bị chặn, nhưng họ vẫn nghe được mình). Phòng không báo thông tin micro (phòng giả cũ) thì có mặt là đủ.
   */
  private noteRemoteMedia(participants: readonly CallParticipantView[]): void {
    const s = this.snapshotValue;
    const call = s.call;
    if (!call || s.phase !== 'in-call') return;
    const now = this.now();
    const remotes = participants.filter((participant) => !participant.isLocal);
    for (const participant of remotes) if (!this.remoteSeenAt.has(participant.identity)) this.remoteSeenAt.set(participant.identity, now);
    const heard = remotes.some((participant) => participant.audioReceived === true);
    // Mốc "nghe được tiếng bên kia" của CHÍNH máy này, kể cả khi đồng hồ đã chạy theo mốc của máy chủ (bên kia báo trước): máy chủ cần mốc của cả hai
    // máy mới biết tiếng có thông hai chiều không.
    if (heard && this.remoteAudioCallId !== call.callId) {
      this.remoteAudioCallId = call.callId;
      this.mark(call.callId, 'remote_audio', 'heard');
    }
    if (s.talkStartedAt !== null || remotes.length === 0) return;
    const legacy = remotes.some((participant) => participant.audioPublished === undefined && participant.audioReceived === undefined);
    const silentSince = remotes
      .filter((participant) => participant.audioPublished === false)
      .map((participant) => this.remoteSeenAt.get(participant.identity) ?? now);
    const firstSilent = silentSince.length > 0 ? Math.min(...silentSince) : null;
    if (heard || legacy) {
      this.set({ talkStartedAt: now });
      return;
    }
    if (firstSilent !== null && now - firstSilent >= NO_MIC_GRACE_MS) {
      this.set({ talkStartedAt: firstSilent });
      this.mark(call.callId, 'remote_audio', 'no_mic');
      return;
    }
    if (firstSilent !== null && !this.noMicTimer) {
      this.noMicTimer = setTimeout(() => {
        this.noMicTimer = undefined;
        this.syncRoom();
      }, NO_MIC_GRACE_MS - (now - firstSilent) + 50);
    }
  }

  private syncRoom(): void {
    const room = this.room;
    if (!room) return;
    const participants = room.participants();
    // Người được mời đã vào phòng (nghe/nói được rồi) mà chưa có gói "đã nhận" của máy chủ (lỡ qua socket): coi như đã bắt máy ngay — tắt nhạc chờ,
    // bắt đầu tính giờ. Gói thật của máy chủ (socket / nhịp tim) đến sau thay bản này.
    const current = this.snapshotValue.call;
    if (current && this.snapshotValue.phase === 'in-call') {
      const answered = callAnsweredByMedia(
        current,
        participants.filter((participant) => !participant.isLocal).map((participant) => participant.identity),
        this.deps.me,
        this.now(),
      );
      if (answered) this.set({ call: answered });
    }
    this.set({
      participants,
      activeSpeakers: room.activeSpeakers(),
      micOn: room.micEnabled,
      cameraOn: room.cameraEnabled,
      screenOn: room.screenEnabled,
      quality: participants.find((participant) => participant.isLocal)?.quality ?? 'unknown',
    });
    // Có tiếng chưa (để thôi "Đang kết nối…" và bắt đầu đếm giờ), theo máy này và theo máy chủ.
    this.noteServerConnected(this.snapshotValue.call);
    this.noteRemoteMedia(participants);
    this.notePeerAudio(participants);
    this.updateConnecting();
    // Người đã ra khỏi phòng thì thôi tính là đang ghi âm.
    const present = new Set(this.snapshotValue.participants.map((participant) => participant.identity));
    const stillRecording = [...this.recorders].filter((identity) => present.has(identity));
    if (stillRecording.length !== this.recorders.size) {
      this.recorders.clear();
      for (const identity of stillRecording) this.recorders.add(identity);
      this.set({ recordingBy: stillRecording });
    }
    // Người vào/ra, bật/tắt mic: cập nhật bộ trộn của bản ghi đang chạy (vào lại phòng cũng vậy).
    if (this.snapshotValue.recording.status === 'recording') {
      this.recorder?.sync();
      // Có người mới vào sau khi mình bắt đầu ghi: báo lại để họ cũng biết.
      if ([...present].some((identity) => identity !== this.deps.me && !this.recordingSignalledTo.has(identity))) this.signalRecording(true);
    }
  }

  /**
   * Mất phòng LiveKit giữa cuộc (mất mạng, đổi mạng, LiveKit tự nối lại không được): giữ cuộc gọi, hiện "Đang kết nối lại…" và cố vào lại trong
   * {@link REJOIN_WINDOW_MS} (dậy sớm khi trình duyệt báo có mạng lại). Trong lúc mất mạng, nhịp tim không tới được máy chủ là CHUYỆN BÌNH THƯỜNG: chờ tiếp,
   * không cúp. Chỉ dừng khi máy chủ nói cuộc gọi không còn, cuộc đã kết thúc, hoặc hết thời gian. Bị mời ra / phòng đóng thì dừng ngay; cùng tài khoản vừa vào
   * phòng ở nơi khác (`replaced`) thì nhường, KHÔNG báo máy chủ rời (sẽ làm rớt luôn nơi kia).
   */
  private async onRoomDisconnected(reason: CallRoomLeaveReason): Promise<void> {
    const call = this.snapshotValue.call;
    if (!call || this.snapshotValue.phase === 'ended' || reason === 'closed') return;
    if (reason === 'replaced') {
      this.endLocal({ text: 'Cuộc gọi đã chuyển sang thiết bị hoặc cửa sổ khác của bạn.', reason: 'removed' }, call, 'replaced');
      return;
    }
    if (reason === 'removed') {
      // Chủ phòng mời ra hoặc cuộc gọi đã đóng: máy chủ cũng gửi `call.state`; dọn ngay nếu chưa.
      if (this.snapshotValue.phase === 'in-call') this.endLocal({ text: this.snapshotValue.meeting ? 'Bạn đã rời cuộc họp.' : 'Bạn đã rời cuộc gọi.', reason: 'removed' }, call);
      return;
    }
    // Đang vào phòng lần đầu: vòng thử lại của `connectRoom` lo.
    if (this.snapshotValue.phase !== 'in-call' || this.rejoining) return;
    this.rejoining = true;
    // Phòng đã đứt: tệp đang truyền/nhận dở không thể tiếp tục (vào lại phòng là phòng mới).
    this.failFilesInFlight();
    this.set({ connection: 'reconnecting' });
    this.mark(call.callId, 'reconnecting', 'room_lost');
    const deadline = this.now() + REJOIN_WINDOW_MS;
    try {
      for (let attempt = 0; this.now() < deadline; attempt += 1) {
        await sleepUntilOnline(REJOIN_DELAYS_MS[Math.min(attempt, REJOIN_DELAYS_MS.length - 1)] ?? 10_000);
        if (this.stale(call)) return;
        const heartbeat = await this.deps.api.heartbeat(call.callId);
        if (this.stale(call)) return;
        if (!heartbeat.ok) {
          if (heartbeat.error === 'unavailable') continue;
          this.endLocal({ text: 'Cuộc gọi đã kết thúc.', reason: 'hangup' }, call, `rejoin:${heartbeat.error}`);
          return;
        }
        if (heartbeat.call.status === 'ended') {
          this.onState(heartbeat.call);
          return;
        }
        const outcome = await this.connectRoom(call, this.joinChoice ?? { micOn: false, cameraOn: false }, undefined, 1, true);
        if (outcome.result === 'stale') return;
        if (outcome.result === 'elsewhere') {
          this.endLocal({ text: ANSWERED_ELSEWHERE_TEXT, reason: 'removed' }, call, 'answered_elsewhere');
          return;
        }
        if (outcome.result === 'connected') {
          this.set({ connection: 'connected' });
          this.mark(call.callId, 'reconnected', `lần ${attempt + 1}`);
          this.syncRoom();
          return;
        }
      }
      this.fail('Mất kết nối cuộc gọi.');
      void this.deps.api.end(call.callId);
      this.endLocal({ text: 'Mất kết nối cuộc gọi. Kiểm tra mạng rồi gọi lại.', reason: 'lost', canRedial: this.redialTarget(call) !== null }, call, 'lost');
    } finally {
      this.rejoining = false;
    }
  }

  private startHeartbeat(callId: string): void {
    clearInterval(this.heartbeat);
    // Một nhịp ngay khi vào phòng: socket của trang này nhận giữ mình trong cuộc (vào bằng REST thì chưa socket nào giữ).
    void this.beat(callId);
    // Nhịp tim thường mỗi CALL_HEARTBEAT_INTERVAL_MS; gọi đi chưa ai bắt máy thì hỏi mỗi CALL_ANSWER_POLL_MS (lưới an toàn khi lỡ `call.state`).
    const perBeat = Math.max(1, Math.floor(CALL_HEARTBEAT_INTERVAL_MS / CALL_ANSWER_POLL_MS));
    let ticks = 0;
    this.heartbeat = setInterval(() => {
      ticks += 1;
      if (ticks >= perBeat || callAwaitingAnswer(this.snapshotValue.call)) {
        ticks = 0;
        void this.beat(callId);
      }
    }, CALL_ANSWER_POLL_MS);
  }

  private async beat(callId: string): Promise<void> {
    const ack = await this.deps.api.heartbeat(callId);
    const call = this.snapshotValue.call;
    if (!ack.ok && ack.error !== 'unavailable' && call?.callId === callId && this.snapshotValue.phase === 'in-call') {
      this.endLocal({ text: 'Cuộc gọi đã kết thúc.', reason: 'hangup' }, call);
      return;
    }
    // Trong lúc mất socket có thể đã lỡ `call.state` (bên kia bắt máy, có người rời, cuộc đã kết thúc, mình bị cho rời): nhịp tim trả trạng thái
    // thật. Chỉ áp khi MỚI hơn bản đang giữ — gói cũ không đè trạng thái mới hơn đã tới qua socket.
    const local = this.snapshotValue.call;
    if (ack.ok && ack.call.callId === callId && local?.callId === callId && callStateAdvances(local, ack.call)) this.onState(ack.call);
  }

  /**
   * Socket realtime vừa nối lại (mất mạng, đổi mạng, máy chủ ngắt vì token hết hạn): gửi nhịp tim NGAY để máy chủ biết mình vẫn trong cuộc (máy chủ
   * chờ 30 giây rồi mới cho rời) và cập nhật trạng thái đã lỡ.
   */
  resync(): void {
    const call = this.snapshotValue.call;
    if (!call || this.disposed) return;
    const phase = this.snapshotValue.phase;
    if (phase === 'in-call' || phase === 'joining') void this.beat(call.callId);
  }

  /** Bật phát tiếng sau khi trình duyệt chặn. PHẢI gọi trong thao tác của người dùng (bấm, gõ phím). */
  startAudio(): void {
    const room = this.room;
    if (!room?.startAudio) return;
    room.startAudio().then(
      () => undefined,
      () => this.fail('Trình duyệt chưa cho phát âm thanh. Hãy bấm vào cửa sổ cuộc gọi rồi thử lại.'),
    );
  }

  /** Trang đang đóng giữa cuộc gọi: báo máy chủ cho mình rời ngay (không đợi hết thời gian chờ nối lại). */
  leaveOnUnload(): void {
    const call = this.snapshotValue.call;
    const phase = this.snapshotValue.phase;
    if (call && (phase === 'in-call' || phase === 'joining')) {
      this.mark(call.callId, 'ended_local', 'page_closed');
      this.deps.api.endOnUnload?.(call.callId);
    }
    // Mốc đo đạc còn chờ: gửi nốt bằng `keepalive` (trang đang đóng).
    this.deps.telemetry?.flush(true);
  }

  private cleanupRoom(): void {
    clearInterval(this.heartbeat);
    this.heartbeat = undefined;
    const room = this.room;
    this.room = null;
    room?.disconnect();
    this.failFilesInFlight();
  }

  private cleanup(): void {
    // Cuộc gọi kết thúc / rời / mất kết nối hẳn: dừng ghi (bản ghi giữ lại để hỏi nơi lưu).
    void this.stopRecording(false);
    this.cleanupRoom();
    clearTimeout(this.giveupTimer);
    this.giveupTimer = undefined;
    clearTimeout(this.noMicTimer);
    this.noMicTimer = undefined;
    clearTimeout(this.peerAudioTimer);
    this.peerAudioTimer = undefined;
    this.connectingSince = null;
    this.chatOpen = false;
    // Chat trong cuộc gọi không lưu lịch sử: hết cuộc là mất hết (tin, tệp, URL blob), cuộc sau bắt đầu trống.
    this.clearChat();
    this.peerAudio.reset();
    this.set({ screenOn: false, micOn: false, cameraOn: false, activeSpeakers: [], audioBlocked: false, quality: 'unknown', peerAudio: null });
  }

  private rememberToggle(patch: Partial<DevicePrefs>): void {
    const prefs = { ...this.snapshotValue.prefs, ...patch };
    writeDevicePrefs(prefs);
    this.set({ prefs });
  }

  private clearIncomingTimer(): void {
    clearTimeout(this.incomingTimer);
    this.incomingTimer = undefined;
  }

  private fail(message: string): void {
    this.set({ error: message });
  }

  private showNotice(message: string | null): void {
    clearTimeout(this.noticeTimer);
    this.set({ notice: message });
    if (message) this.noticeTimer = setTimeout(() => this.set({ notice: null }), 8_000);
  }
}
