import type { CallChatMessage } from '@enterprise-platform/contracts-realtime';

/**
 * Lớp bọc LiveKit: mọi chỗ khác của giao diện cuộc gọi chỉ biết {@link CallRoom}, không biết `livekit-client`, nên thử nghiệm dùng một
 * phòng giả và việc đổi nhà cung cấp (LiveKit Cloud / tự dựng) không đụng giao diện.
 */

export type CallConnection = 'connecting' | 'connected' | 'reconnecting' | 'disconnected';
/** Vì sao rời phòng LiveKit (xem {@link CallRoomHandlers.onDisconnected}). */
export type CallRoomLeaveReason = 'removed' | 'closed' | 'lost' | 'replaced';
export type CallDeviceKind = 'audioinput' | 'videoinput' | 'audiooutput';
/** Chất lượng đường truyền của một người do LiveKit đo (mất gói, trễ, giật). */
export type CallQuality = 'excellent' | 'good' | 'poor' | 'lost' | 'unknown';

/** Một người trong phòng, đúng như giao diện cần vẽ (cập nhật lại mỗi khi phòng đổi). */
export interface CallParticipantView {
  readonly identity: string;
  readonly name: string;
  readonly isLocal: boolean;
  readonly speaking: boolean;
  readonly micOn: boolean;
  readonly cameraOn: boolean;
  readonly screenOn: boolean;
  /** Luồng hình camera / màn hình chia sẻ để gắn vào thẻ video (`track.attach(element)`). */
  readonly cameraTrack?: AttachableTrack;
  readonly screenTrack?: AttachableTrack;
  /** Chất lượng mạng của người này; vắng = chưa đo. */
  readonly quality?: CallQuality;
  /** Người này có phát micro không (đã công bố luồng tiếng, kể cả đang tắt tiếng). Vắng ở phòng giả cũ. */
  readonly audioPublished?: boolean;
  /** Đã nhận được luồng tiếng của người này về máy mình (chỉ người khác): tiếng đã thông. Vắng ở phòng giả cũ. */
  readonly audioReceived?: boolean;
  /**
   * Đã THỰC SỰ có tiếng của người này về máy mình (chỉ người khác): luồng tiếng đã đăng ký, không tắt tiếng, đã nhận được gói tiếng. Chỉ đo khi vào phòng
   * với {@link JoinOptions.watchAudio} (cuộc 1-1); vắng = không đo.
   */
  readonly audioHeard?: boolean;
}

/** Diễn biến mở micro của mình trong một phòng (để đo đạc: mở micro mất bao lâu, hỏng vì sao). */
export type LocalMicEvent =
  | { readonly stage: 'opening' }
  /** LiveKit đã xác nhận phát micro; `ms` tính từ lúc bắt đầu mở. */
  | { readonly stage: 'published'; readonly ms: number }
  /** Mở/phát micro hỏng; lý do đã quy về nhóm ngắn, không mang nội dung lỗi gốc. */
  | { readonly stage: 'failed'; readonly reason: LocalMicFailure };
export type LocalMicFailure = 'permission' | 'busy' | 'timeout' | 'other';

/** Quy lỗi mở micro về nhóm ngắn để đo đạc (không gửi nội dung lỗi gốc). */
export function micFailureOf(error: unknown): LocalMicFailure {
  const name = String((error as { name?: unknown } | null)?.name ?? '');
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') return 'permission';
  if (name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError') return 'busy';
  if (name === 'TimeoutError' || /timeout|timed out/i.test(String((error as { message?: unknown } | null)?.message ?? ''))) return 'timeout';
  return 'other';
}

/** Tuỳ chọn khi vào phòng. */
export interface JoinOptions {
  /** Đo lúc thật sự có tiếng của người khác ({@link CallParticipantView.audioHeard}). Chỉ cuộc 1-1 bật; họp/nhóm không đo. */
  readonly watchAudio?: boolean;
}

export interface AttachableTrack {
  readonly sid?: string;
  attach(element?: HTMLMediaElement): HTMLMediaElement;
  detach(element?: HTMLMediaElement): HTMLMediaElement | HTMLMediaElement[];
}

/** Thông tin một tệp đang tới, lấy từ tiêu đề stream (chưa tin được: giao diện/bộ điều khiển kiểm lại). */
export interface CallIncomingFile {
  /** `<người gửi>:<id tin>`: gắn danh tính người gửi để người khác không giả id đè tin của nhau. */
  readonly id: string;
  readonly from: string;
  readonly name: string;
  readonly size: number;
  readonly type: string;
}

export interface CallRoomHandlers {
  /** Danh sách người, người đang nói, trạng thái mic/camera... đổi. */
  readonly onChange: () => void;
  readonly onChat: (message: CallChatMessage) => void;
  /** `from` (danh tính do LiveKit xác định) bắt đầu hoặc dừng ghi âm cuộc gọi trên máy mình. Tuỳ chọn: bên không quan tâm thì bỏ qua. */
  readonly onRecordingSignal?: (from: string, recording: boolean) => void;
  /**
   * Có một tệp đang tới (stream byte của chat tệp) từ `from` (danh tính do LiveKit xác định, không phải do người gửi khai). Trả `false` để
   * bỏ qua tệp (không thuộc cuộc, quá lớn, loại cấm, hết bộ nhớ...): phòng không đọc stream đó.
   */
  readonly onFileStart: (file: CallIncomingFile) => boolean;
  readonly onFileProgress: (id: string, progress: number) => void;
  readonly onFileDone: (id: string, blob: Blob) => void;
  readonly onFileFailed: (id: string) => void;
  readonly onConnection: (state: CallConnection) => void;
  /**
   * Bị đưa ra khỏi phòng: `removed` (mời ra, đóng phòng), `closed` (chính mình rời), `lost` (mất kết nối hẳn), `replaced` (cùng tài khoản vừa vào phòng ở
   * thiết bị/cửa sổ khác: LiveKit đá kết nối cũ ra; KHÔNG được vào lại, nếu không hai nơi đá nhau mãi).
   */
  readonly onDisconnected: (reason: CallRoomLeaveReason) => void;
  readonly onDeviceError: (error: unknown, kind: CallDeviceKind | undefined) => void;
  /**
   * Trình duyệt CHẶN phát tiếng (chính sách tự phát: trang chưa có thao tác của người dùng, hay gặp ở cửa sổ cuộc gọi vừa mở bằng "Nhận"):
   * `true` = đang không nghe được gì cho tới khi người dùng bấm vào trang; giao diện phải hiện nút "Bật âm thanh" (gọi {@link CallRoom.startAudio}).
   */
  readonly onAudioBlocked?: (blocked: boolean) => void;
  /** Diễn biến mở micro của mình (lần đầu trong phòng): đo đạc. Tuỳ chọn. */
  readonly onLocalMic?: (event: LocalMicEvent) => void;
}

export interface JoinMedia {
  readonly micOn: boolean;
  readonly cameraOn: boolean;
  readonly micId?: string;
  readonly cameraId?: string;
  readonly speakerId?: string;
}

export interface CallRoom {
  connect(url: string, token: string, media: JoinMedia, options?: JoinOptions): Promise<void>;
  disconnect(): void;
  setMic(on: boolean, deviceId?: string): Promise<void>;
  setCamera(on: boolean, deviceId?: string): Promise<void>;
  /** Trả `false` nếu người dùng không chọn gì / trình duyệt không cho. */
  setScreenShare(on: boolean): Promise<boolean>;
  switchDevice(kind: CallDeviceKind, deviceId: string): Promise<void>;
  sendChat(message: CallChatMessage): Promise<void>;
  /** Báo cả phòng mình đang (hoặc thôi) ghi âm để mọi người thấy banner. Tuỳ chọn (phòng giả trong kiểm thử có thể bỏ qua). */
  sendRecordingSignal?(recording: boolean): Promise<void>;
  /**
   * Gửi tệp tới mọi người trong phòng qua byte stream (không qua máy chủ lưu trữ). `messageId` là id tin do người gửi đặt (người nhận ghép thành `<người gửi>:<messageId>`). Ném lỗi nếu gửi dở;
   * `onProgress` nhận 0..1.
   */
  sendFile(transfer: { readonly messageId: string; readonly file: File }, onProgress: (progress: number) => void): Promise<void>;
  /** Các luồng âm thanh để ghi âm: micro đang phát của mình (kể cả đang tắt tiếng) và mọi luồng âm thanh của người khác đã nhận. */
  audioTracks(): MediaStreamTrack[];
  participants(): CallParticipantView[];
  /** Danh tính những người đang nói, to nhất trước. */
  activeSpeakers(): string[];
  readonly micEnabled: boolean;
  readonly cameraEnabled: boolean;
  readonly screenEnabled: boolean;
  /** Bật phát tiếng sau khi trình duyệt chặn; PHẢI gọi trong thao tác của người dùng (bấm, gõ phím). */
  startAudio?(): Promise<void>;
}

/** Trần bitrate để không nghẹt đường truyền của máy chủ: camera 720p tối đa ~1,2 Mb/s, chia sẻ màn hình ~2,5 Mb/s. */
export const CALL_VIDEO_MAX_BITRATE = 1_200_000;
export const CALL_SCREEN_MAX_BITRATE = 2_500_000;

/**
 * Phòng thật dùng `livekit-client` nhưng chỉ NẠP KHI BẮT ĐẦU NỐI (thư viện khá nặng; không nên nằm trong gói tải của mọi trang chat), và
 * nhờ vậy các nơi chỉ cần giao diện `CallRoom` (kiểm thử, màn hình không gọi) không kéo `livekit-client` theo.
 */
class LazyCallRoom implements CallRoom {
  private real: CallRoom | null = null;
  /** Đã bị bỏ (hết thời gian chờ nối, cuộc gọi kết thúc) trong lúc còn đang nạp thư viện / đang nối: không được nối tiếp ngầm. */
  private closed = false;

  constructor(private readonly handlers: CallRoomHandlers) {}

  async connect(url: string, token: string, media: JoinMedia, options?: JoinOptions): Promise<void> {
    const { createRealLiveKitRoom } = await loadLiveKit();
    if (this.closed) throw new Error('Phòng cuộc gọi đã đóng.');
    const real = createRealLiveKitRoom(this.handlers);
    this.real = real;
    await real.connect(url, token, media, options);
    if (this.closed) {
      // Bị bỏ giữa lúc đang nối: đóng ngay phòng vừa nối xong (không để một kết nối ma nghe/phát tiếng).
      real.disconnect();
      throw new Error('Phòng cuộc gọi đã đóng.');
    }
  }

  startAudio(): Promise<void> {
    return this.real?.startAudio?.() ?? Promise.resolve();
  }

  disconnect(): void {
    this.closed = true;
    this.real?.disconnect();
  }

  setMic(on: boolean, deviceId?: string): Promise<void> {
    return this.need().setMic(on, deviceId);
  }

  setCamera(on: boolean, deviceId?: string): Promise<void> {
    return this.need().setCamera(on, deviceId);
  }

  setScreenShare(on: boolean): Promise<boolean> {
    return this.need().setScreenShare(on);
  }

  switchDevice(kind: CallDeviceKind, deviceId: string): Promise<void> {
    return this.need().switchDevice(kind, deviceId);
  }

  sendChat(message: CallChatMessage): Promise<void> {
    return this.need().sendChat(message);
  }

  sendFile(transfer: { readonly messageId: string; readonly file: File }, onProgress: (progress: number) => void): Promise<void> {
    return this.need().sendFile(transfer, onProgress);
  }

  sendRecordingSignal(recording: boolean): Promise<void> {
    return this.real?.sendRecordingSignal?.(recording) ?? Promise.resolve();
  }

  audioTracks(): MediaStreamTrack[] {
    return this.real?.audioTracks() ?? [];
  }

  participants(): CallParticipantView[] {
    return this.real?.participants() ?? [];
  }

  activeSpeakers(): string[] {
    return this.real?.activeSpeakers() ?? [];
  }

  get micEnabled(): boolean {
    return this.real?.micEnabled ?? false;
  }

  get cameraEnabled(): boolean {
    return this.real?.cameraEnabled ?? false;
  }

  get screenEnabled(): boolean {
    return this.real?.screenEnabled ?? false;
  }

  private need(): CallRoom {
    if (!this.real) throw new Error('Phòng cuộc gọi chưa sẵn sàng.');
    return this.real;
  }
}

export function createLiveKitCallRoom(handlers: CallRoomHandlers): CallRoom {
  return new LazyCallRoom(handlers);
}

let liveKitModule: Promise<typeof import('./call-room-livekit')> | null = null;

/** Nạp `livekit-client` một lần (lần sau dùng lại); nạp hỏng thì lần sau thử lại. */
function loadLiveKit(): Promise<typeof import('./call-room-livekit')> {
  if (!liveKitModule) {
    liveKitModule = import('./call-room-livekit').catch((error: unknown) => {
      liveKitModule = null;
      throw error;
    });
  }
  return liveKitModule;
}

/**
 * Làm nóng trong lúc ĐANG ĐỔ CHUÔNG (trước khi bấm Nhận) để bấm là vào ngay: nạp sẵn thư viện LiveKit và mở sẵn kết nối HTTPS/TLS tới máy chủ
 * LiveKit (`prepareConnection`, chỉ gửi một yêu cầu kiểm tra, không vào phòng). KHÔNG bật micro/camera, không nghe/thu gì. Lỗi thì bỏ qua.
 */
export function prewarmLiveKit(url?: string): void {
  void loadLiveKit()
    .then((module) => module.prepareLiveKitConnection(url))
    .catch(() => undefined);
}
