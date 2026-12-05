import type { CallChatMessage } from '@enterprise-platform/contracts-realtime';

/**
 * Lớp bọc LiveKit: mọi chỗ khác của giao diện cuộc gọi chỉ biết {@link CallRoom}, không biết `livekit-client`, nên thử nghiệm dùng một
 * phòng giả và việc đổi nhà cung cấp (LiveKit Cloud / tự dựng) không đụng giao diện.
 */

export type CallConnection = 'connecting' | 'connected' | 'reconnecting' | 'disconnected';
export type CallDeviceKind = 'audioinput' | 'videoinput' | 'audiooutput';

/** Một người trong phòng, đúng như giao diện cần vẽ (cập nhật lại mỗi khi phòng đổi). */
export interface CallParticipantView {
  readonly identity: string;
  readonly name: string;
  readonly isLocal: boolean;
  readonly speaking: boolean;
  readonly micOn: boolean;
  readonly cameraOn: boolean;
  readonly screenOn: boolean;
  readonly hand: boolean;
  /** Luồng hình camera / màn hình chia sẻ để gắn vào thẻ video (`track.attach(element)`). */
  readonly cameraTrack?: AttachableTrack;
  readonly screenTrack?: AttachableTrack;
}

export interface AttachableTrack {
  readonly sid?: string;
  attach(element?: HTMLMediaElement): HTMLMediaElement;
  detach(element?: HTMLMediaElement): HTMLMediaElement | HTMLMediaElement[];
}

export interface CallRoomHandlers {
  /** Danh sách người, người đang nói, trạng thái mic/camera... đổi. */
  readonly onChange: () => void;
  readonly onChat: (message: CallChatMessage) => void;
  readonly onConnection: (state: CallConnection) => void;
  /** Bị đưa ra khỏi phòng (mời ra, đóng phòng, mất kết nối hẳn). */
  readonly onDisconnected: (reason: 'removed' | 'closed' | 'lost') => void;
  readonly onDeviceError: (error: unknown, kind: CallDeviceKind | undefined) => void;
}

export interface JoinMedia {
  readonly micOn: boolean;
  readonly cameraOn: boolean;
  readonly micId?: string;
  readonly cameraId?: string;
  readonly speakerId?: string;
}

export interface CallRoom {
  connect(url: string, token: string, media: JoinMedia): Promise<void>;
  disconnect(): void;
  setMic(on: boolean, deviceId?: string): Promise<void>;
  setCamera(on: boolean, deviceId?: string): Promise<void>;
  /** Trả `false` nếu người dùng không chọn gì / trình duyệt không cho. */
  setScreenShare(on: boolean): Promise<boolean>;
  switchDevice(kind: CallDeviceKind, deviceId: string): Promise<void>;
  sendChat(message: CallChatMessage): Promise<void>;
  setHand(up: boolean): Promise<void>;
  participants(): CallParticipantView[];
  /** Danh tính những người đang nói, to nhất trước. */
  activeSpeakers(): string[];
  readonly micEnabled: boolean;
  readonly cameraEnabled: boolean;
  readonly screenEnabled: boolean;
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

  constructor(private readonly handlers: CallRoomHandlers) {}

  async connect(url: string, token: string, media: JoinMedia): Promise<void> {
    const { createRealLiveKitRoom } = await import('./call-room-livekit');
    this.real = createRealLiveKitRoom(this.handlers);
    await this.real.connect(url, token, media);
  }

  disconnect(): void {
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

  setHand(up: boolean): Promise<void> {
    return this.need().setHand(up);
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
