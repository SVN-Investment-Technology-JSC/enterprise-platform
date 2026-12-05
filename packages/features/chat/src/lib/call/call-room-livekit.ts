import {
  ConnectionState,
  DisconnectReason,
  Room,
  RoomEvent,
  Track,
  VideoPresets,
  type Participant,
  type RemoteTrack,
} from 'livekit-client';
import { CALL_ATTR_HAND, CALL_CHAT_TOPIC, type CallChatMessage } from '@enterprise-platform/contracts-realtime';
import {
  CALL_SCREEN_MAX_BITRATE,
  CALL_VIDEO_MAX_BITRATE,
  type AttachableTrack,
  type CallConnection,
  type CallDeviceKind,
  type CallParticipantView,
  type CallRoom,
  type CallRoomHandlers,
  type JoinMedia,
} from './call-room';

/** Cài đặt thật của {@link CallRoom} bằng `livekit-client` (nạp lười từ `call-room.ts`). */

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function viewOf(participant: Participant, speaking: Set<string>): CallParticipantView {
  const camera = participant.getTrackPublication(Track.Source.Camera);
  const screen = participant.getTrackPublication(Track.Source.ScreenShare);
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
    hand: participant.attributes?.[CALL_ATTR_HAND] === '1',
    ...(cameraTrack ? { cameraTrack } : {}),
    ...(screenTrack ? { screenTrack } : {}),
  };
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

  constructor(private readonly handlers: CallRoomHandlers) {
    this.room = new Room({
      // Chỉ nhận hình ở cỡ vừa ô hiển thị và chỉ gửi những lớp có người xem: tiết kiệm CPU/băng thông của máy chủ.
      adaptiveStream: true,
      dynacast: true,
      audioCaptureDefaults: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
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
      RoomEvent.TrackMuted,
      RoomEvent.TrackUnmuted,
      RoomEvent.LocalTrackPublished,
      RoomEvent.LocalTrackUnpublished,
      RoomEvent.ParticipantAttributesChanged,
      RoomEvent.ParticipantNameChanged,
    ] as const) {
      this.room.on(event, change);
    }
    this.room.on(RoomEvent.TrackSubscribed, (track: RemoteTrack, _publication, participant) => {
      if (track.kind === Track.Kind.Audio) {
        const element = track.attach();
        element.style.display = 'none';
        document.body.appendChild(element);
        this.audioElements.set(`${participant.identity}:${track.sid}`, element);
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
      }
      handlers.onChange();
    });
    this.room.on(RoomEvent.ActiveSpeakersChanged, (speakers) => {
      this.speakers = speakers.map((speaker) => speaker.identity);
      handlers.onChange();
    });
    this.room.on(RoomEvent.DataReceived, (payload, _participant, _kind, topic) => {
      if (topic !== CALL_CHAT_TOPIC) return;
      try {
        const parsed = JSON.parse(decoder.decode(payload)) as Partial<CallChatMessage>;
        if (typeof parsed.id === 'string' && typeof parsed.from === 'string' && typeof parsed.text === 'string') {
          handlers.onChat({ id: parsed.id, from: parsed.from, text: parsed.text.slice(0, 2_000), at: typeof parsed.at === 'string' ? parsed.at : new Date().toISOString() });
        }
      } catch {
        // Tin lạ trên kênh dữ liệu: bỏ qua.
      }
    });
    this.room.on(RoomEvent.ConnectionStateChanged, (state) => handlers.onConnection(connectionOf(state)));
    this.room.on(RoomEvent.MediaDevicesError, (error) => handlers.onDeviceError(error, undefined));
    this.room.on(RoomEvent.Disconnected, (reason) => {
      for (const element of this.audioElements.values()) element.remove();
      this.audioElements.clear();
      const removed = reason === DisconnectReason.PARTICIPANT_REMOVED || reason === DisconnectReason.ROOM_DELETED;
      const closed = reason === DisconnectReason.CLIENT_INITIATED;
      handlers.onDisconnected(removed ? 'removed' : closed ? 'closed' : 'lost');
    });
  }

  async connect(url: string, token: string, media: JoinMedia): Promise<void> {
    await this.room.connect(url, token, { autoSubscribe: true });
    if (media.speakerId) await this.room.switchActiveDevice('audiooutput', media.speakerId).catch(() => undefined);
    // Mic/camera có thể thất bại (bị chiếm, rút thiết bị): vào phòng vẫn được, giao diện báo lý do.
    if (media.micOn) await this.setMic(true, media.micId).catch((error) => this.handlers.onDeviceError(error, 'audioinput'));
    if (media.cameraOn) await this.setCamera(true, media.cameraId).catch((error) => this.handlers.onDeviceError(error, 'videoinput'));
    this.handlers.onChange();
  }

  disconnect(): void {
    void this.room.disconnect();
  }

  async setMic(on: boolean, deviceId?: string): Promise<void> {
    await this.room.localParticipant.setMicrophoneEnabled(on, on && deviceId ? { deviceId } : undefined);
    this.handlers.onChange();
  }

  async setCamera(on: boolean, deviceId?: string): Promise<void> {
    await this.room.localParticipant.setCameraEnabled(on, on && deviceId ? { deviceId } : undefined);
    this.handlers.onChange();
  }

  async setScreenShare(on: boolean): Promise<boolean> {
    try {
      // Kèm âm thanh hệ thống nếu trình duyệt cho (hộp chọn có ô "Chia sẻ âm thanh").
      const publication = await this.room.localParticipant.setScreenShareEnabled(on, on ? { audio: true, contentHint: 'detail' } : undefined);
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

  async setHand(up: boolean): Promise<void> {
    await this.room.localParticipant.setAttributes({ [CALL_ATTR_HAND]: up ? '1' : '' });
    this.handlers.onChange();
  }

  participants(): CallParticipantView[] {
    const speaking = new Set(this.speakers);
    const all = [this.room.localParticipant, ...this.room.remoteParticipants.values()];
    return all.map((participant) => viewOf(participant, speaking));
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
