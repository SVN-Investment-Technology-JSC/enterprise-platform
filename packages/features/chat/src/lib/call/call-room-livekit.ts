import {
  ConnectionState,
  DisconnectReason,
  Room,
  RoomEvent,
  Track,
  VideoPresets,
  type ByteStreamReader,
  type Participant,
  type RemoteAudioTrack,
  type RemoteTrack,
  type TrackPublication,
} from 'livekit-client';
import {
  CALL_CHAT_TOPIC,
  CALL_FILE_ATTR_ID,
  CALL_FILE_MAX_BYTES,
  CALL_FILE_TOPIC,
  CALL_RECORDING_TOPIC,
  type CallChatMessage,
} from '@enterprise-platform/contracts-realtime';
import { fileTypeOf, sanitizeFileName } from './call-files';
import {
  CALL_SCREEN_MAX_BITRATE,
  CALL_VIDEO_MAX_BITRATE,
  type AttachableTrack,
  type CallConnection,
  type CallDeviceKind,
  type CallParticipantView,
  type CallQuality,
  type CallRoom,
  type CallRoomHandlers,
  type JoinMedia,
  type JoinOptions,
  type LocalMicFailure,
  micFailureOf,
} from './call-room';

/** Cài đặt thật của {@link CallRoom} bằng `livekit-client` (nạp lười từ `call-room.ts`). */

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Mẩu tệp gửi một lần (nhỏ hơn thì nhiều gói, lớn hơn thì LiveKit tự cắt tiếp theo MTU). Đọc dần từ tệp nên không giữ cả tệp trong bộ nhớ. */
const SEND_SLICE_BYTES = 64 * 1024;
/** Chỉ báo tiến độ khi tăng thêm chừng này (tránh vẽ lại giao diện theo từng gói). */
const PROGRESS_STEP = 0.02;
const SAFE_MESSAGE_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** Đo tiếng thật của người khác: hỏi số liệu nhận của luồng tiếng mỗi chừng này cho tới khi có gói tiếng đầu tiên (như app mobile). */
const AUDIO_CHECK_INTERVAL_MS = 300;
/** Thôi hỏi sau chừng này (luồng không bao giờ có tiếng: không hỏi mãi). */
const AUDIO_CHECK_MAX_MS = 60_000;
/** Mở micro quá chừng này mà LiveKit chưa xác nhận phát: báo `mic_failed` `timeout` (micro vẫn tiếp tục mở, không đổi cách mở). */
export const MIC_OPEN_TIMEOUT_MS = 10_000;

/** `heard(identity, trackSid)`: tiếng của luồng đó đã thật sự về tới máy (vắng = không đo, xem {@link JoinOptions.watchAudio}). */
function viewOf(participant: Participant, speaking: Set<string>, heard?: (identity: string, trackSid: string) => boolean): CallParticipantView {
  const camera = participant.getTrackPublication(Track.Source.Camera);
  const screen = participant.getTrackPublication(Track.Source.ScreenShare);
  const mic = participant.getTrackPublication(Track.Source.Microphone);
  const cameraTrack = camera?.track && !camera.isMuted ? (camera.track as AttachableTrack) : undefined;
  const screenTrack = screen?.track && !screen.isMuted ? (screen.track as AttachableTrack) : undefined;
  return {
    identity: participant.identity,
    name: participant.name || participant.identity,
    isLocal: participant.isLocal,
    speaking: speaking.has(participant.identity) || participant.isSpeaking,
    micOn: participant.isMicrophoneEnabled,
    cameraOn: Boolean(cameraTrack),
    screenOn: Boolean(screenTrack),
    ...(cameraTrack ? { cameraTrack } : {}),
    ...(screenTrack ? { screenTrack } : {}),
    quality: qualityOf(participant.connectionQuality),
    audioPublished: Boolean(mic),
    // Luồng tiếng của người khác chỉ có `track` khi đã đăng ký nhận xong (tiếng đã chảy về máy mình).
    audioReceived: !participant.isLocal && Boolean(mic?.track),
    ...(heard && !participant.isLocal ? { audioHeard: Boolean(mic?.track && !mic.isMuted && heard(participant.identity, mic.trackSid)) } : {}),
  };
}

/**
 * Luồng tiếng của người khác đã có gói tiếng về tới máy chưa: số liệu nhận của WebRTC (`RTCRtpReceiver.getStats` qua `getReceiverStats` của LiveKit:
 * `packetsReceived`/`bytesReceived` > 0), như app mobile. Không đọc được số liệu thì coi là đã nghe từ lúc đăng ký nhận (cùng luật với mobile).
 */
async function hasAudioData(track: RemoteTrack): Promise<boolean> {
  if (track.isMuted) return false;
  try {
    const stats = await (track as RemoteAudioTrack).getReceiverStats?.();
    if (!stats) return true;
    return (stats.packetsReceived ?? 0) > 0 || (stats.bytesReceived ?? 0) > 0;
  } catch {
    return true;
  }
}

function qualityOf(value: string | undefined): CallQuality {
  return value === 'excellent' || value === 'good' || value === 'poor' || value === 'lost' ? value : 'unknown';
}

/** Lọc tiếng của micro: khử vọng, giảm ồn, tự cân âm lượng (cả khi bật mic lúc vào phòng lẫn bật lại giữa cuộc). */
const AUDIO_CAPTURE = { echoCancellation: true, noiseSuppression: true, autoGainControl: true } as const;

/**
 * Chia sẻ màn hình. Âm thanh chỉ lấy từ MỘT TAB KHÁC (vd. tab đang phát video). Không cho lấy:
 * - âm thanh hệ thống (`systemAudio: 'exclude'`): âm thanh hệ thống gồm cả tiếng cuộc gọi đang phát ra loa, gửi đi thì mọi người nghe lại giọng
 *   của chính mình (vọng tiếng). Khử vọng của trình duyệt chỉ áp cho micro, không áp cho luồng chia sẻ.
 * - chính tab đang gọi (`selfBrowserSurface: 'exclude'`): âm thanh tab này cũng là tiếng cuộc gọi, nên cũng vọng như trên.
 */
export const SCREEN_SHARE_CAPTURE = { audio: true, systemAudio: 'exclude', selfBrowserSurface: 'exclude', contentHint: 'detail' } as const;

/** Micro đã nhớ không còn (rút ra, đổi máy): lỗi kiểu này thì thử lại bằng micro mặc định. */
function isMissingDevice(error: unknown): boolean {
  const name = (error as { name?: unknown } | null)?.name;
  return name === 'OverconstrainedError' || name === 'NotFoundError' || name === 'DeviceNotFoundError';
}

/**
 * Làm nóng kết nối tới máy chủ LiveKit trong lúc đang đổ chuông: phân giải tên miền, bắt tay TLS (một yêu cầu HTTP kiểm tra, không vào phòng,
 * không đụng micro/camera). Không có địa chỉ thì chỉ cần nạp thư viện (đã xong khi tới đây).
 */
export async function prepareLiveKitConnection(url?: string): Promise<void> {
  if (!url) return;
  try {
    await new Room().prepareConnection(url);
  } catch {
    // Chỉ là làm nóng: lỗi thì lúc nối thật sẽ báo.
  }
}

function connectionOf(state: ConnectionState): CallConnection {
  if (state === ConnectionState.Connected) return 'connected';
  if (state === ConnectionState.Reconnecting || state === ConnectionState.SignalReconnecting) return 'reconnecting';
  if (state === ConnectionState.Disconnected) return 'disconnected';
  return 'connecting';
}

/** Cài đặt thật bằng `livekit-client`. */
export class LiveKitCallRoom implements CallRoom {
  private readonly room: Room;
  private speakers: string[] = [];
  /** Phần tử <audio> của người khác (gắn vào trang để nghe; gỡ khi họ ngừng phát). */
  private readonly audioElements = new Map<string, HTMLMediaElement>();
  /** Đo tiếng thật của người khác (cuộc 1-1, {@link JoinOptions.watchAudio}). */
  private watchAudio = false;
  /** Luồng tiếng (`<danh tính>:<sid>`) đã có gói tiếng về tới máy. */
  private readonly heardTracks = new Set<string>();
  /** Luồng tiếng đang chờ gói tiếng đầu tiên → hàm thôi chờ. */
  private readonly audioChecks = new Map<string, () => void>();
  /** Đo mở micro: lúc bắt đầu mở lần đầu trong phòng; đã báo phát được / hỏng chưa; hẹn báo "quá 10 giây". */
  private micOpeningAt: number | null = null;
  private micPublished = false;
  private micFailed = false;
  private micTimeout: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly handlers: CallRoomHandlers) {
    this.room = new Room({
      // Chỉ nhận hình ở cỡ vừa ô hiển thị và chỉ gửi những lớp có người xem: tiết kiệm CPU/băng thông của máy chủ.
      adaptiveStream: true,
      dynacast: true,
      audioCaptureDefaults: AUDIO_CAPTURE,
      videoCaptureDefaults: { resolution: VideoPresets.h540.resolution },
      publishDefaults: {
        simulcast: true,
        videoSimulcastLayers: [VideoPresets.h180, VideoPresets.h360],
        videoEncoding: { maxBitrate: CALL_VIDEO_MAX_BITRATE, maxFramerate: 24 },
        screenShareEncoding: { maxBitrate: CALL_SCREEN_MAX_BITRATE, maxFramerate: 15 },
        dtx: true,
        red: true,
      },
    });
    const change = () => handlers.onChange();
    for (const event of [
      RoomEvent.ParticipantConnected,
      RoomEvent.ParticipantDisconnected,
      // Người khác công bố / gỡ micro (chưa chắc đã nhận được tiếng): để biết "đang kết nối" hay "không có micro".
      RoomEvent.TrackPublished,
      RoomEvent.TrackUnpublished,
      RoomEvent.LocalTrackPublished,
      RoomEvent.LocalTrackUnpublished,
      RoomEvent.ParticipantNameChanged,
      RoomEvent.ConnectionQualityChanged,
    ] as const) {
      this.room.on(event, change);
    }
    // Trình duyệt chặn tự phát tiếng (cửa sổ vừa mở chưa có thao tác của người dùng): báo để giao diện hiện nút "Bật âm thanh".
    this.room.on(RoomEvent.AudioPlaybackStatusChanged, () => handlers.onAudioBlocked?.(!this.room.canPlaybackAudio));
    // Tắt/bật tiếng: luồng tiếng của người khác vừa bật lại thì đo lại lúc có tiếng; vừa tắt thì thôi chờ.
    this.room.on(RoomEvent.TrackMuted, (publication: TrackPublication, participant: Participant) => {
      if (!participant.isLocal && publication.kind === Track.Kind.Audio) this.stopAudioCheck(`${participant.identity}:${publication.trackSid}`);
      handlers.onChange();
    });
    this.room.on(RoomEvent.TrackUnmuted, (publication: TrackPublication, participant: Participant) => {
      if (!participant.isLocal && publication.track) this.watchRemoteAudio(publication.track as RemoteTrack, participant.identity);
      handlers.onChange();
    });
    this.room.on(RoomEvent.TrackSubscribed, (track: RemoteTrack, _publication, participant) => {
      if (track.kind === Track.Kind.Audio) {
        const element = track.attach();
        element.style.display = 'none';
        document.body.appendChild(element);
        this.audioElements.set(`${participant.identity}:${track.sid}`, element);
        this.watchRemoteAudio(track, participant.identity);
      }
      handlers.onChange();
    });
    this.room.on(RoomEvent.TrackUnsubscribed, (track: RemoteTrack, _publication, participant) => {
      if (track.kind === Track.Kind.Audio) {
        const key = `${participant.identity}:${track.sid}`;
        const element = this.audioElements.get(key);
        if (element) track.detach(element);
        element?.remove();
        this.audioElements.delete(key);
        this.stopAudioCheck(key);
        this.heardTracks.delete(key);
      }
      handlers.onChange();
    });
    this.room.on(RoomEvent.ActiveSpeakersChanged, (speakers) => {
      this.speakers = speakers.map((speaker) => speaker.identity);
      handlers.onChange();
    });
    this.room.on(RoomEvent.DataReceived, (payload, participant, _kind, topic) => {
      if (topic === CALL_RECORDING_TOPIC) {
        try {
          const parsed = JSON.parse(decoder.decode(payload)) as { recording?: unknown };
          if (participant?.identity && typeof parsed.recording === 'boolean') handlers.onRecordingSignal?.(participant.identity, parsed.recording);
        } catch {
          // Tín hiệu lạ: bỏ qua.
        }
        return;
      }
      if (topic !== CALL_CHAT_TOPIC) return;
      try {
        const parsed = JSON.parse(decoder.decode(payload)) as Partial<CallChatMessage>;
        if (typeof parsed.id === 'string' && typeof parsed.from === 'string' && typeof parsed.text === 'string') {
          // Người gửi lấy từ danh tính LiveKit (không tin trường `from` do người gửi khai); tin chữ không mang tệp.
          handlers.onChat({ id: parsed.id, from: participant?.identity ?? parsed.from, text: parsed.text.slice(0, 2_000), at: typeof parsed.at === 'string' ? parsed.at : new Date().toISOString() });
        }
      } catch {
        // Tin lạ trên kênh dữ liệu: bỏ qua.
      }
    });
    this.room.registerByteStreamHandler(CALL_FILE_TOPIC, (reader, sender) => void this.receiveFile(reader, sender.identity));
    this.room.on(RoomEvent.ConnectionStateChanged, (state) => handlers.onConnection(connectionOf(state)));
    this.room.on(RoomEvent.MediaDevicesError, (error) => handlers.onDeviceError(error, undefined));
    this.room.on(RoomEvent.Disconnected, (reason) => {
      for (const element of this.audioElements.values()) element.remove();
      this.audioElements.clear();
      for (const stop of [...this.audioChecks.values()]) stop();
      this.heardTracks.clear();
      clearTimeout(this.micTimeout);
      this.micTimeout = undefined;
      const removed = reason === DisconnectReason.PARTICIPANT_REMOVED || reason === DisconnectReason.ROOM_DELETED;
      const closed = reason === DisconnectReason.CLIENT_INITIATED;
      // Cùng tài khoản vừa vào phòng ở nơi khác (bấm Nhận ở hai thiết bị cùng lúc): nhường, không vào lại.
      const replaced = reason === DisconnectReason.DUPLICATE_IDENTITY;
      handlers.onDisconnected(removed ? 'removed' : closed ? 'closed' : replaced ? 'replaced' : 'lost');
    });
  }

  async connect(url: string, token: string, media: JoinMedia, options?: JoinOptions): Promise<void> {
    // Bật trước khi nối: luồng tiếng của người đã ở sẵn trong phòng được đăng ký ngay trong lúc nối.
    this.watchAudio = options?.watchAudio === true;
    await this.room.connect(url, token, { autoSubscribe: true });
    // Loa đã nhớ không còn (rút tai nghe) thì giữ loa mặc định, không lỗi.
    if (media.speakerId) await this.room.switchActiveDevice('audiooutput', media.speakerId).catch(() => undefined);
    // Micro mở SAU khi đã vào phòng và đã chọn loa, bằng đường chuẩn của LiveKit (`setMicrophoneEnabled`), đúng như bản chạy tốt trước 17/12.
    // Bản 17/12 mở micro riêng (`createLocalAudioTrack`) SONG SONG với nối phòng cho nhanh, và từ đó máy phòng họp bị vọng/hú (14/12 cùng máy,
    // cùng trợ lý thì không). Không chờ: hộp xin quyền micro hay micro chậm không chặn việc vào phòng.
    if (media.micOn) void this.openMicAfterJoin(media.micId);
    if (media.cameraOn) void this.setCamera(true, media.cameraId).catch((error) => this.handlers.onDeviceError(error, 'videoinput'));
    // Phòng vừa nối mà trình duyệt đã chặn phát tiếng: báo ngay (sự kiện chỉ bắn khi trạng thái đổi).
    if (!this.room.canPlaybackAudio) this.handlers.onAudioBlocked?.(true);
    this.handlers.onChange();
  }

  /** Bật micro khi vừa vào phòng. Micro hỏng (bị chiếm, bị từ chối) thì vẫn ở trong phòng, giao diện báo lý do. */
  private async openMicAfterJoin(micId: string | undefined): Promise<void> {
    try {
      await this.enableMic(micId, false);
    } catch (error) {
      if (!micId || !isMissingDevice(error)) {
        this.noteMicFailed(error);
        this.handlers.onDeviceError(error, 'audioinput');
        return;
      }
      // Micro đã nhớ không còn: dùng micro mặc định thay vì không có tiếng.
      await this.enableMic(undefined, true).catch((fallback) => this.handlers.onDeviceError(fallback, 'audioinput'));
    }
  }

  /**
   * Bật micro và đo: lần đầu trong phòng thì báo `opening`; LiveKit xác nhận phát (`setMicrophoneEnabled` trả về sau khi máy chủ nhận luồng) thì báo
   * `published` kèm thời gian; hỏng thì báo `failed` (trừ khi `reportFailure = false`: người gọi còn thử micro khác).
   */
  private async enableMic(deviceId: string | undefined, reportFailure: boolean): Promise<void> {
    if (!this.micPublished && this.micOpeningAt === null) {
      this.micOpeningAt = Date.now();
      this.handlers.onLocalMic?.({ stage: 'opening' });
      // Quá 10 giây chưa phát được: báo `timeout` (vẫn chờ tiếp; phát được sau đó thì vẫn báo `published`).
      this.micTimeout = setTimeout(() => {
        this.micTimeout = undefined;
        if (!this.micPublished) this.reportMicFailed('timeout');
      }, MIC_OPEN_TIMEOUT_MS);
    }
    try {
      await this.room.localParticipant.setMicrophoneEnabled(true, deviceId ? { deviceId } : undefined);
    } catch (error) {
      if (reportFailure) this.noteMicFailed(error);
      throw error;
    }
    if (!this.micPublished && this.micOpeningAt !== null) {
      this.micPublished = true;
      clearTimeout(this.micTimeout);
      this.micTimeout = undefined;
      this.handlers.onLocalMic?.({ stage: 'published', ms: Math.max(0, Date.now() - this.micOpeningAt) });
    }
    this.handlers.onChange();
  }

  private noteMicFailed(error: unknown): void {
    this.reportMicFailed(micFailureOf(error));
  }

  private reportMicFailed(reason: LocalMicFailure): void {
    clearTimeout(this.micTimeout);
    this.micTimeout = undefined;
    if (this.micPublished || this.micFailed) return;
    this.micFailed = true;
    this.handlers.onLocalMic?.({ stage: 'failed', reason });
  }

  /**
   * Chờ gói tiếng đầu tiên của một luồng tiếng của người khác (chỉ khi {@link watchAudio}): luồng đã đăng ký, không tắt tiếng, số liệu nhận có gói. Có thì
   * ghi nhận và báo giao diện; luồng tắt tiếng / bị gỡ / phòng đóng / quá {@link AUDIO_CHECK_MAX_MS} thì thôi.
   */
  private watchRemoteAudio(track: RemoteTrack, identity: string): void {
    if (!this.watchAudio || track.kind !== Track.Kind.Audio || track.isMuted) return;
    const key = `${identity}:${track.sid}`;
    if (this.heardTracks.has(key) || this.audioChecks.has(key)) return;
    const started = Date.now();
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      stopped = true;
      clearTimeout(timer);
      if (this.audioChecks.get(key) === stop) this.audioChecks.delete(key);
    };
    this.audioChecks.set(key, stop);
    const check = async () => {
      if (stopped) return;
      const flowing = await hasAudioData(track);
      if (stopped) return;
      if (flowing) {
        stop();
        this.heardTracks.add(key);
        this.handlers.onChange();
        return;
      }
      if (Date.now() - started >= AUDIO_CHECK_MAX_MS) return stop();
      timer = setTimeout(() => void check(), AUDIO_CHECK_INTERVAL_MS);
    };
    void check();
  }

  private stopAudioCheck(key: string): void {
    this.audioChecks.get(key)?.();
  }

  async startAudio(): Promise<void> {
    await this.room.startAudio();
    this.handlers.onAudioBlocked?.(!this.room.canPlaybackAudio);
  }

  disconnect(): void {
    void this.room.disconnect();
  }

  async setMic(on: boolean, deviceId?: string): Promise<void> {
    if (on) return this.enableMic(deviceId, true);
    await this.room.localParticipant.setMicrophoneEnabled(false, undefined);
    this.handlers.onChange();
  }

  async setCamera(on: boolean, deviceId?: string): Promise<void> {
    await this.room.localParticipant.setCameraEnabled(on, on && deviceId ? { deviceId } : undefined);
    this.handlers.onChange();
  }

  async setScreenShare(on: boolean): Promise<boolean> {
    try {
      const publication = await this.room.localParticipant.setScreenShareEnabled(on, on ? SCREEN_SHARE_CAPTURE : undefined);
      this.handlers.onChange();
      return on ? Boolean(publication) : true;
    } catch {
      // Người dùng bấm Huỷ ở hộp chọn màn hình, hoặc trình duyệt không cho.
      this.handlers.onChange();
      return false;
    }
  }

  async switchDevice(kind: CallDeviceKind, deviceId: string): Promise<void> {
    await this.room.switchActiveDevice(kind, deviceId);
  }

  async sendChat(message: CallChatMessage): Promise<void> {
    await this.room.localParticipant.publishData(encoder.encode(JSON.stringify(message)), { reliable: true, topic: CALL_CHAT_TOPIC });
  }

  async sendRecordingSignal(recording: boolean): Promise<void> {
    await this.room.localParticipant.publishData(encoder.encode(JSON.stringify({ recording })), { reliable: true, topic: CALL_RECORDING_TOPIC });
  }

  audioTracks(): MediaStreamTrack[] {
    const tracks: MediaStreamTrack[] = [];
    const add = (track: MediaStreamTrack | undefined) => {
      if (track && track.kind === 'audio') tracks.push(track);
    };
    // Micro (và âm thanh chia sẻ màn hình) của mình: luồng đang phát; tắt micro thì luồng im (hoặc bị gỡ), người khác vẫn được ghi.
    for (const publication of this.room.localParticipant.audioTrackPublications.values()) add(publication.track?.mediaStreamTrack);
    for (const participant of this.room.remoteParticipants.values()) {
      for (const publication of participant.audioTrackPublications.values()) {
        if (publication.isSubscribed) add(publication.track?.mediaStreamTrack);
      }
    }
    return tracks;
  }

  async sendFile(transfer: { readonly messageId: string; readonly file: File }, onProgress: (progress: number) => void): Promise<void> {
    const { messageId, file } = transfer;
    // `streamBytes` (không phải `sendFile` của LiveKit) vì cần gắn id tin vào thuộc tính của stream để người nhận ghép tệp với tin.
    const writer = await this.room.localParticipant.streamBytes({
      topic: CALL_FILE_TOPIC,
      name: sanitizeFileName(file.name),
      mimeType: fileTypeOf(file.name, file.type),
      totalSize: file.size,
      attributes: { [CALL_FILE_ATTR_ID]: messageId },
    });
    try {
      let sent = 0;
      let reported = 0;
      for (let offset = 0; offset < file.size; offset += SEND_SLICE_BYTES) {
        const slice = new Uint8Array(await file.slice(offset, offset + SEND_SLICE_BYTES).arrayBuffer());
        await writer.write(slice);
        sent += slice.byteLength;
        const progress = sent / file.size;
        if (progress - reported >= PROGRESS_STEP) {
          reported = progress;
          onProgress(progress);
        }
      }
      await writer.close();
      onProgress(1);
    } catch (error) {
      await writer.close().catch(() => undefined);
      throw error;
    }
  }

  /** Nhận một tệp từ stream của người khác: kiểm người gửi và dung lượng TRƯỚC khi đọc, đọc dần có đếm byte, tự dựng `Blob` (không mở gì). */
  private async receiveFile(reader: ByteStreamReader, identity: string): Promise<void> {
    const info = reader.info;
    const size = info.size;
    // Chỉ nhận từ người đang ở trong phòng này; tệp phải khai dung lượng và không quá trần.
    if (!this.room.remoteParticipants.has(identity) || typeof size !== 'number' || !Number.isFinite(size) || size <= 0 || size > CALL_FILE_MAX_BYTES) {
      await this.discard(reader);
      return;
    }
    const rawId = info.attributes?.[CALL_FILE_ATTR_ID];
    const messageId = rawId && SAFE_MESSAGE_ID.test(rawId) ? rawId : info.id.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) || 'file';
    const name = sanitizeFileName(info.name);
    const type = fileTypeOf(name, info.mimeType);
    const id = `${identity}:${messageId}`;
    if (!this.handlers.onFileStart({ id, from: identity, name, size, type })) {
      await this.discard(reader);
      return;
    }
    try {
      const chunks: Uint8Array[] = [];
      let received = 0;
      let reported = 0;
      for await (const chunk of reader) {
        received += chunk.byteLength;
        if (received > size || received > CALL_FILE_MAX_BYTES) throw new Error('Tệp lớn hơn đã khai.');
        chunks.push(chunk);
        const progress = received / size;
        if (progress - reported >= PROGRESS_STEP) {
          reported = progress;
          this.handlers.onFileProgress(id, Math.min(progress, 1));
        }
      }
      if (received !== size) throw new Error('Tệp nhận không đủ.');
      this.handlers.onFileDone(id, new Blob(chunks as BlobPart[], { type }));
    } catch {
      this.handlers.onFileFailed(id);
    }
  }

  private async discard(reader: ByteStreamReader): Promise<void> {
    // Đóng vòng đọc ngay để không giữ dữ liệu của stream bị từ chối.
    try {
      await reader[Symbol.asyncIterator]().return();
    } catch {
      // đã đóng
    }
  }

  participants(): CallParticipantView[] {
    const speaking = new Set(this.speakers);
    const all = [this.room.localParticipant, ...this.room.remoteParticipants.values()];
    const heard = this.watchAudio ? (identity: string, sid: string) => this.heardTracks.has(`${identity}:${sid}`) : undefined;
    return all.map((participant) => viewOf(participant, speaking, heard));
  }

  activeSpeakers(): string[] {
    return [...this.speakers];
  }

  get micEnabled(): boolean {
    return this.room.localParticipant.isMicrophoneEnabled;
  }

  get cameraEnabled(): boolean {
    return this.room.localParticipant.isCameraEnabled;
  }

  get screenEnabled(): boolean {
    return this.room.localParticipant.isScreenShareEnabled;
  }
}

export function createRealLiveKitRoom(handlers: CallRoomHandlers): CallRoom {
  return new LiveKitCallRoom(handlers);
}
