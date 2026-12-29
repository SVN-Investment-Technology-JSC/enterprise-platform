import {
  CALL_HEARTBEAT_INTERVAL_MS,
  callTalkStartedAt,
  type CallAck,
  type CallClientStage,
  type CallIncoming,
  type CallMedia,
  type CallState,
  type CallTokenResponse,
} from '@enterprise-platform/contracts-realtime';
import {
  ANSWERED_ELSEWHERE_TEXT,
  CONNECT_GIVEUP_MS,
  JOIN_ATTEMPT_TIMEOUTS_MS,
  REJOIN_DELAYS_MS,
  REJOIN_WINDOW_MS,
  isPairCall,
  joinCallRoom,
  remoteTalkStart,
  sleepUntilOnline,
  type JoinOutcome,
} from '@enterprise-platform/feature-chat/call-join';
import { PeerAudioTracker, localMicMark, samePeerAudio, type PeerAudio } from '@enterprise-platform/feature-chat/call-peer-audio';
import { NO_DEVICES, listDevices, readDevicePrefs, writeDevicePrefs, type DeviceLists } from '@enterprise-platform/feature-chat/call-media';
import type { CallConnection, CallDeviceKind, CallParticipantView, CallQuality, CallRoom, CallRoomHandlers, CallRoomLeaveReason, JoinMedia } from '@enterprise-platform/feature-chat/call-room';
import type { CallTelemetry } from '@enterprise-platform/feature-chat/call-telemetry';
import type { CustomerCallApi } from './customer-call-api';

/**
 * Cuộc gọi của KHÁCH trên cổng ERP Connect (thuần TS, thử nghiệm được). Máy chủ là nguồn sự thật (`call.state`); đây chỉ là màn hình + phòng LiveKit:
 * gọi đi (`POST calls` có thẻ luôn → vào phòng nghe chuông chờ), cuộc gọi đến (socket `call.incoming` hoặc nhặt lại bằng `GET calls/ringing`), Nghe một lượt REST,
 * nhịp tim 20 s, đóng trang thì báo rời bằng `sendBeacon`. Không có danh sách nhân viên: chỉ "người bên kia".
 *
 * Gọi với khách phải tốt y như gọi nội bộ nên DÙNG CHUNG với `CallController` của chat: vào phòng có thử lại và thời hạn (`joinCallRoom`), mất phòng giữa
 * cuộc thì cố vào lại trong {@link REJOIN_WINDOW_MS}, nhận máy mà {@link CONNECT_GIVEUP_MS} chưa có tiếng thì "Không kết nối được", 409 "đã nhận ở thiết bị
 * khác", mốc đo đạc (`createCallTelemetry`, gửi `POST .../calls/:id/events`), và cuộc 1-1 chỉ đếm giờ khi thật sự có tiếng (`PeerAudioTracker`).
 */

export type CustomerCallPhase = 'idle' | 'outgoing' | 'incoming' | 'connecting' | 'active' | 'ended';

export interface CustomerCallSnapshot {
  readonly phase: CustomerCallPhase;
  readonly call: CallState | null;
  readonly media: CallMedia;
  /** Hết chuông (epoch ms) của cuộc gọi đến. */
  readonly ringUntil: number | null;
  readonly micOn: boolean;
  readonly cameraOn: boolean;
  /** Mình đang chia sẻ màn hình (như cuộc gọi nội bộ, cùng cách lấy màn hình chống vọng tiếng của phòng LiveKit dùng chung). */
  readonly screenOn: boolean;
  /** Loa (tiếng của người bên kia): tắt = im lặng phía mình. */
  readonly speakerOn: boolean;
  /** Trình duyệt chặn phát tiếng: cần một cú bấm ("Bấm để nghe"). */
  readonly audioBlocked: boolean;
  readonly connection: CallConnection | 'idle';
  /** Người "bên kia" để vẽ màn 1-1: người đang nói, không thì người khác đầu tiên trong phòng. */
  readonly remote: CallParticipantView | null;
  /** Mọi người khác đang ở trong phòng LiveKit (cuộc nhóm: lưới người tham gia). */
  readonly remotes: readonly CallParticipantView[];
  readonly local: CallParticipantView | null;
  /** Lúc nhận máy (cuộc nhóm đếm giờ từ đây). */
  readonly answeredAt: number | null;
  /**
   * Tiếng của người bên kia trong cuộc 1-1 (dùng chung với cuộc gọi nội bộ): "Đang chờ tiếng…" / đếm giờ từ lúc nghe / "Chưa nghe được tiếng của <tên>" sau
   * 10 giây chưa có micro. `null` khi không phải cuộc 1-1 (cuộc nhóm: đếm từ {@link answeredAt} như cũ).
   */
  readonly peerAudio: PeerAudio | null;
  /** Lúc hai bên có tiếng theo máy này / máy chủ (`connectedAt`): hẹn bỏ cuộc, như cuộc gọi nội bộ. `null` = chưa. */
  readonly talkStartedAt: number | null;
  /** Lần thử nối phòng hiện tại (1, 2, 3...) khi đang vào phòng; 0 khi không nối. */
  readonly joinAttempt: number;
  /** Thiết bị của máy (micro, camera, loa) để chọn, như cuộc gọi nội bộ. */
  readonly devices: DeviceLists;
  /** Thiết bị đang chọn (nhớ trên máy, dùng chung chỗ nhớ với cuộc gọi nội bộ); vắng = mặc định của hệ thống. */
  readonly deviceIds: { readonly micId?: string; readonly cameraId?: string; readonly speakerId?: string };
  /** Câu ở màn kết thúc ("Đã kết thúc · 03:12", "Không trả lời"...). */
  readonly endedText: string | null;
  readonly error: string | null;
}

export interface CustomerCallDeps {
  /** Mã khách; vắng thì lấy từ chính cuộc gọi (`call.connect.customerId` luôn là khách đang xem trong bản máy chủ gửi cho khách). */
  readonly me?: string;
  readonly api: CustomerCallApi;
  readonly createRoom: (handlers: CallRoomHandlers) => CallRoom;
  readonly prewarm?: (url?: string) => void;
  readonly now?: () => number;
  readonly setTimer?: (fn: () => void, ms: number) => () => void;
  /** Đo đạc phía máy khách (như cuộc gọi nội bộ); vắng thì không đo. */
  readonly telemetry?: CallTelemetry;
  /** Liệt kê thiết bị (thử nghiệm thay được); vắng thì hỏi trình duyệt. */
  readonly listDevices?: () => Promise<DeviceLists>;
}

const IDLE: CustomerCallSnapshot = {
  phase: 'idle',
  call: null,
  media: 'audio',
  ringUntil: null,
  micOn: true,
  cameraOn: false,
  screenOn: false,
  speakerOn: true,
  audioBlocked: false,
  connection: 'idle',
  remote: null,
  remotes: [],
  local: null,
  answeredAt: null,
  peerAudio: null,
  talkStartedAt: null,
  joinAttempt: 0,
  devices: NO_DEVICES,
  deviceIds: {},
  endedText: null,
  error: null,
};

/** Màn kết thúc hiện chừng này rồi tự đóng. */
export const ENDED_SCREEN_MS = 2_500;

/** Thiết bị mặc định khi vào cuộc gọi (Cài đặt của khách: `ConnectCustomerCallPrefs`). */
export interface CustomerCallDefaults {
  readonly micOn: boolean;
  readonly speakerOn: boolean;
}

const QUALITY_RANK: Readonly<Record<CallQuality, number>> = { unknown: -1, excellent: 0, good: 1, poor: 2, lost: 3 };

/** Tên loại mạng theo `navigator.connection.type` (Network Information API; trình duyệt không cho biết thì "Mạng"). */
export function networkLabel(type: string | undefined | null): string {
  if (type === 'wifi') return 'Wi-Fi';
  if (type === 'cellular') return '4G/5G';
  if (type === 'ethernet') return 'Mạng dây';
  return 'Mạng';
}

/**
 * Dòng "Cuộc gọi mã hoá · Wi-Fi tốt" của màn cuộc gọi (mẫu màn 13): chất lượng THẬT do LiveKit đo (lấy người tệ nhất trong mình + người khác), loại mạng theo trình duyệt.
 * Chưa đo được thì chỉ có loại mạng. Cuộc gọi qua LiveKit luôn mã hoá đường truyền (DTLS-SRTP).
 */
export function callQualityText(views: readonly (CallParticipantView | null | undefined)[], networkType?: string | null): string {
  let worst: CallQuality = 'unknown';
  for (const view of views) {
    const quality = view?.quality ?? 'unknown';
    if (QUALITY_RANK[quality] > QUALITY_RANK[worst]) worst = quality;
  }
  const net = networkLabel(networkType);
  const word = worst === 'lost' ? 'mất kết nối' : worst === 'poor' ? 'yếu' : worst === 'unknown' ? '' : 'tốt';
  return `Cuộc gọi mã hoá · ${word ? `${net} ${word}` : net}`;
}

/** Chữ viết tắt trên ảnh đại diện tròn: chữ đầu của từ đầu và từ cuối ("Lan Nguyễn" → "LN"). */
export function callInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '?';
  const first = words[0]?.charAt(0) ?? '';
  const last = words.length > 1 ? (words[words.length - 1]?.charAt(0) ?? '') : '';
  return `${first}${last}`.toUpperCase();
}

/** Tên của một người trong cuộc (tên máy chủ gửi kèm `connect.names`, rồi tên LiveKit). */
export function callPersonName(call: CallState | null | undefined, id: string, fallback = ''): string {
  return call?.connect?.names?.[id] ?? call?.connect?.names?.[id.toLowerCase()] ?? fallback;
}

/**
 * Dòng tiêu đề màn cuộc gọi phía khách: "<người bên kia> – <doanh nghiệp>" như mẫu ("Chị Lan – ABC Logistics"); cuộc nhóm: "Cuộc gọi nhóm – <doanh nghiệp>".
 */
export function callPeerTitle(call: CallState | null | undefined, me: string | undefined): string {
  const connect = call?.connect;
  const business = connect?.businessName?.trim() ?? '';
  if (connect?.group) return business ? `Cuộc gọi nhóm – ${business}` : 'Cuộc gọi nhóm';
  const peerId = call?.participants.find((p) => p.userId !== me && (p.status === 'joined' || p.userId === call.initiatorId))?.userId;
  const peer = connect?.staffName?.trim() || (peerId ? callPersonName(call, peerId) : '') || '';
  if (peer && business && peer !== business) return `${peer} – ${business}`;
  return peer || business || 'Doanh nghiệp';
}

export function formatCallClock(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const two = (n: number) => String(n).padStart(2, '0');
  const h = Math.floor(s / 3600);
  return h > 0 ? `${h}:${two(Math.floor((s % 3600) / 60))}:${two(s % 60)}` : `${two(Math.floor(s / 60))}:${two(s % 60)}`;
}

/** Câu kết thúc theo góc nhìn khách (không lộ việc nhân viên nào từ chối). Thời lượng tính từ lúc hai bên có tiếng nếu máy chủ biết. */
export function customerEndedText(call: CallState, me: string, now: number): string {
  // Đã nhận máy nhưng hai bên chưa bao giờ nghe được nhau.
  if (call.endReason === 'join_timeout') return 'Không kết nối được';
  const talkFrom = callTalkStartedAt(call);
  const answered = talkFrom ? Date.parse(talkFrom) : Number.NaN;
  const ended = call.endedAt ? Date.parse(call.endedAt) : now;
  if (Number.isFinite(answered)) return `Đã kết thúc · ${formatCallClock((ended - answered) / 1000)}`;
  if (call.answeredAt) return 'Đã kết thúc';
  const outgoing = call.initiatorId === me;
  if (call.endReason === 'busy') return outgoing ? 'Đang bận, bạn thử lại sau' : 'Cuộc gọi nhỡ';
  if (call.endReason === 'cancelled') return outgoing ? 'Đã hủy' : 'Cuộc gọi nhỡ';
  if (call.endReason === 'declined') return outgoing ? 'Không trả lời' : 'Đã từ chối';
  return outgoing ? 'Không trả lời' : 'Cuộc gọi nhỡ';
}

/** Thiết bị đã nhớ trên máy (cùng chỗ nhớ với cuộc gọi nội bộ). */
function savedDeviceIds(): CustomerCallSnapshot['deviceIds'] {
  if (typeof window === 'undefined') return {};
  try {
    return pickIds(readDevicePrefs());
  } catch {
    return {};
  }
}

/** Chỉ các mã thiết bị có giá trị (để `JoinMedia` không mang khoá rỗng). */
function pickIds(ids: { readonly micId?: string; readonly cameraId?: string; readonly speakerId?: string }): { micId?: string; cameraId?: string; speakerId?: string } {
  return { ...(ids.micId ? { micId: ids.micId } : {}), ...(ids.cameraId ? { cameraId: ids.cameraId } : {}), ...(ids.speakerId ? { speakerId: ids.speakerId } : {}) };
}

const statusOf = (call: CallState, userId: string | undefined) => (userId ? call.participants.find((p) => p.userId === userId)?.status : undefined);

export class CustomerCallController {
  private snapshotValue: CustomerCallSnapshot = IDLE;
  private readonly listeners = new Set<() => void>();
  private room: CallRoom | null = null;
  private heartbeatStop: (() => void) | null = null;
  private ringStop: (() => void) | null = null;
  private endedStop: (() => void) | null = null;
  /** Cuộc vừa xử lý (từ chối/kết thúc) để tín hiệu đến muộn không bật lại chuông. */
  private readonly handled = new Set<string>();
  private disposed = false;
  /** Địa chỉ LiveKit (từ `calls/config`) để làm nóng kết nối khi đang đổ chuông. */
  liveKitUrl: string | undefined;
  /** Mã khách đang xem (khi không truyền `deps.me`): lấy từ `session.ready` của socket khách hoặc `GET me`. Cần cho cuộc nhóm (nhiều khách). */
  private meId: string | undefined;
  private defaults: CustomerCallDefaults = { micOn: true, speakerOn: true };
  private readonly now: () => number;
  private readonly setTimer: (fn: () => void, ms: number) => () => void;
  /** Lần đầu thấy từng người khác trong phòng (cuộc hiện tại). */
  private readonly seenAt = new Map<string, number>();
  /** Tiếng thật của người bên kia (cuộc 1-1), dùng chung với cuộc gọi nội bộ. */
  private readonly peerAudio = new PeerAudioTracker();
  private peerAudioStop: (() => void) | null = null;
  private noMicStop: (() => void) | null = null;
  private giveupStop: (() => void) | null = null;
  /** Cuộc đã báo `remote_audio` `heard` (mỗi cuộc một lần). */
  private remoteAudioCallId: string | null = null;
  private rejoining = false;
  /** Lựa chọn micro/camera lúc vào phòng (vào lại phòng dùng lại). */
  private joinMedia: JoinMedia = { micOn: true, cameraOn: false };

  constructor(private readonly deps: CustomerCallDeps) {
    this.now = deps.now ?? Date.now;
    this.setTimer =
      deps.setTimer ??
      ((fn, ms) => {
        const id = setTimeout(fn, ms);
        return () => clearTimeout(id);
      });
  }

  /** Khách đang xem: theo cấu hình / phiên, không thì theo cuộc gọi (bản 1-1: `connect.customerId` luôn là khách đang xem). */
  private meOf(call: CallState): string | undefined {
    return this.deps.me ?? this.meId ?? call.connect?.customerId;
  }

  /** Mã khách của phiên (socket `session.ready` / `GET me`). */
  setMe(id: string | null | undefined): void {
    if (id) this.meId = id.toLowerCase();
  }

  /** Thiết bị mặc định (Cài đặt "📞 Cuộc gọi & họp online"): áp cho cuộc gọi kế tiếp. */
  setDefaults(defaults: CustomerCallDefaults): void {
    this.defaults = defaults;
  }

  /** Người đang xem (để giao diện tô "Bạn"). */
  get me(): string | undefined {
    const call = this.snapshotValue.call;
    return call ? this.meOf(call) : (this.deps.me ?? this.meId);
  }

  private fresh(): CustomerCallSnapshot {
    return { ...IDLE, micOn: this.defaults.micOn, speakerOn: this.defaults.speakerOn, devices: this.snapshotValue.devices, deviceIds: savedDeviceIds() };
  }

  /* ------------------------------------------------------------------ thiết bị (dùng chung chỗ nhớ và menu với cuộc gọi nội bộ) */

  /** Hỏi lại danh sách thiết bị (vào cuộc gọi, mở menu Thiết bị, cắm/rút tai nghe). */
  async refreshDevices(): Promise<void> {
    const devices = await (this.deps.listDevices ?? listDevices)().catch(() => NO_DEVICES);
    this.set({ devices });
  }

  /** Chọn micro / camera / loa: nhớ trên máy và đổi ngay trong phòng đang gọi. `deviceId` rỗng = mặc định của hệ thống. */
  async switchDevice(kind: CallDeviceKind, deviceId: string): Promise<void> {
    const key = kind === 'audioinput' ? 'micId' : kind === 'videoinput' ? 'cameraId' : 'speakerId';
    const deviceIds = { ...this.snapshotValue.deviceIds, [key]: deviceId || undefined };
    this.set({ deviceIds });
    try {
      writeDevicePrefs({ ...readDevicePrefs(), [key]: deviceId || undefined });
    } catch {
      // Không nhớ được: vẫn đổi trong cuộc này.
    }
    this.joinMedia = { ...this.joinMedia, ...pickIds(deviceIds) };
    if (!this.room || !deviceId) return;
    try {
      await this.room.switchDevice(kind, deviceId);
    } catch {
      this.set({ error: kind === 'videoinput' ? 'Không đổi được camera.' : kind === 'audioinput' ? 'Không đổi được micro.' : 'Không đổi được loa.' });
    }
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): CustomerCallSnapshot => this.snapshotValue;

  private set(patch: Partial<CustomerCallSnapshot>): void {
    if (this.disposed) return;
    this.snapshotValue = { ...this.snapshotValue, ...patch };
    for (const listener of [...this.listeners]) listener();
  }

  /** Ghi một mốc đo đạc (không bao giờ ném). */
  private mark(callId: string | undefined, stage: CallClientStage, detail?: string): void {
    if (callId) this.deps.telemetry?.mark(callId, stage, detail);
  }

  /* ------------------------------------------------------------------ gọi đi */

  async start(conversationId: string, media: CallMedia): Promise<void> {
    if (this.snapshotValue.phase !== 'idle' && this.snapshotValue.phase !== 'ended') return this.set({ error: 'Bạn đang trong một cuộc gọi.' });
    this.clearEnded();
    this.set({ ...this.fresh(), phase: 'outgoing', media, cameraOn: media === 'video' });
    const result = await this.deps.api.start(conversationId, media);
    if (!result.ok) return this.showEnded(result.message || 'Chưa gọi được.', true);
    if ((this.snapshotValue as CustomerCallSnapshot).phase !== 'outgoing') {
      // Người dùng đã bấm huỷ trong lúc chờ máy chủ: huỷ cuộc vừa tạo.
      void this.deps.api.end(result.call.callId);
      return;
    }
    this.set({ call: result.call });
    this.startHeartbeat(result.call.callId);
    await this.joinRoom(result.call, result.token, media);
    this.applyState(result.call);
  }

  /* ------------------------------------------------------------------ cuộc gọi đến */

  /** `call.incoming` (socket) hoặc mục của `GET calls/ringing`. */
  onIncoming(incoming: CallIncoming): void {
    const { call } = incoming;
    if (this.handled.has(call.callId) || call.status === 'ended' || statusOf(call, this.meOf(call)) !== 'invited') return;
    const s = this.snapshotValue;
    if (s.call?.callId === call.callId) return;
    if (s.phase !== 'idle' && s.phase !== 'ended') return;
    if (incoming.ringTimeoutMs < 1_000) return;
    this.clearEnded();
    this.set({ ...this.fresh(), phase: 'incoming', call, media: call.media, cameraOn: false, ringUntil: this.now() + incoming.ringTimeoutMs });
    this.mark(call.callId, 'incoming_shown', `ring:${incoming.ringOn === 'desktop' ? 'desktop' : 'all'}`);
    // Đang đổ chuông: nạp sẵn thư viện và mở sẵn kết nối tới LiveKit (KHÔNG bật micro/camera) để bấm Nghe là vào ngay.
    this.deps.prewarm?.(this.liveKitUrl);
    this.ringStop?.();
    // Hết chuông mà chưa nghe được tín hiệu kết thúc: tự tắt (+3 giây dự phòng).
    this.ringStop = this.setTimer(() => {
      if (this.snapshotValue.phase === 'incoming' && this.snapshotValue.call?.callId === call.callId) this.showEnded('Cuộc gọi nhỡ');
    }, incoming.ringTimeoutMs + 3_000);
  }

  /**
   * Socket vừa nối lại / trang hiện lại giữa cuộc gọi: gửi nhịp tim NGAY (như `CallController.resync` của cuộc gọi nội bộ) để máy chủ biết mình vẫn trong cuộc và
   * lấy trạng thái đã lỡ (bên kia nhận máy, cúp, kết thúc), không đợi nhịp tim 20 giây.
   */
  async resync(): Promise<void> {
    const call = this.snapshotValue.call;
    const phase = this.snapshotValue.phase;
    if (!call || this.disposed || (phase !== 'outgoing' && phase !== 'connecting' && phase !== 'active')) return;
    const ack = await this.deps.api.heartbeat(call.callId);
    if (this.snapshotValue.call?.callId !== call.callId) return;
    if (ack.ok) this.applyState(ack.call);
    else if (ack.error === 'not_found' || ack.error === 'forbidden') this.finish(this.snapshotValue.call ?? call);
  }

  /** Nhặt cuộc gọi đang đổ chuông (mở trang, trang hiện lại, socket nối lại, bấm thông báo). */
  async pickup(): Promise<void> {
    if (this.snapshotValue.phase !== 'idle' && this.snapshotValue.phase !== 'ended') return;
    for (const item of await this.deps.api.ringing()) this.onIncoming(item);
  }

  async accept(): Promise<void> {
    const s = this.snapshotValue;
    if (s.phase !== 'incoming' || !s.call) return;
    const call = s.call;
    this.ringStop?.();
    this.set({ phase: 'connecting', cameraOn: call.media === 'video' });
    this.mark(call.callId, 'answer_tapped');
    const result = await this.deps.api.accept(call.callId);
    if (!result.ok) {
      this.mark(call.callId, 'ended_local', `accept_failed:${result.error}`);
      this.handled.add(call.callId);
      // Đã nhận ở thiết bị khác của mình (409): nói rõ, không phải lỗi.
      return this.showEnded(result.error === 'answered_elsewhere' ? ANSWERED_ELSEWHERE_TEXT : result.message || 'Cuộc gọi không còn.', true);
    }
    this.mark(call.callId, 'accept_ok', 'rest');
    this.set({ call: result.call });
    this.startHeartbeat(call.callId);
    await this.joinRoom(result.call, result.token, call.media);
    this.applyState(result.call);
  }

  async decline(): Promise<void> {
    const call = this.snapshotValue.call;
    if (this.snapshotValue.phase !== 'incoming' || !call) return;
    this.handled.add(call.callId);
    this.reset();
    await this.deps.api.decline(call.callId);
  }

  /** Kết thúc / huỷ khi đang gọi đi. */
  async hangup(): Promise<void> {
    const call = this.snapshotValue.call;
    const phase = this.snapshotValue.phase;
    if (phase === 'idle' || phase === 'ended') return;
    if (phase === 'incoming') return this.decline();
    if (!call) {
      this.set({ phase: 'idle' });
      return;
    }
    this.handled.add(call.callId);
    const wasOutgoing = phase === 'outgoing' && !this.snapshotValue.answeredAt;
    this.finish(this.snapshotValue.call ?? call, wasOutgoing ? 'Đã hủy' : undefined, wasOutgoing ? 'cancelled' : 'hangup');
    await this.deps.api.end(call.callId);
  }

  /**
   * "👥 Thêm người": mời thêm nhân viên / khách của hội thoại vào cuộc đang gọi (cuộc thành cuộc nhóm). Trả `true` khi máy chủ nhận; lỗi thì hiện câu của máy chủ.
   */
  async addPeople(people: { readonly userIds?: readonly string[]; readonly customerIds?: readonly string[] }): Promise<boolean> {
    const call = this.snapshotValue.call;
    const phase = this.snapshotValue.phase;
    if (!call || !this.deps.api.add || (phase !== 'active' && phase !== 'outgoing' && phase !== 'connecting')) return false;
    if ((people.userIds?.length ?? 0) + (people.customerIds?.length ?? 0) === 0) return false;
    const ack = await this.deps.api.add(call.callId, people);
    if (!ack.ok) {
      this.set({ error: ack.message || 'Chưa mời thêm được.' });
      return false;
    }
    this.set({ error: null });
    this.applyState(ack.call);
    return true;
  }

  /** Có mời thêm người được không (cuộc đang diễn ra, API có `add`). */
  get canAdd(): boolean {
    const phase = this.snapshotValue.phase;
    return Boolean(this.deps.api.add) && Boolean(this.snapshotValue.call) && (phase === 'active' || phase === 'outgoing' || phase === 'connecting');
  }

  /* ------------------------------------------------------------------ trạng thái từ máy chủ */

  /** `call.state` (socket) hoặc kết quả nhịp tim. */
  applyState(call: CallState): void {
    const s = this.snapshotValue;
    if (!s.call || s.call.callId !== call.callId) {
      // Cuộc gọi đến mà lỡ `call.incoming` (vd. socket vừa nối lại): coi như cuộc gọi đến.
      if (call.status === 'ringing' && statusOf(call, this.meOf(call)) === 'invited') this.onIncoming({ call, ringTimeoutMs: 30_000, ringOn: 'all' });
      return;
    }
    const mine = statusOf(call, this.meOf(call));
    // Đang đổ chuông ở máy này mà mình đã nhận / từ chối ở máy khác (app, tab khác): tắt chuông, không hiện gì thêm.
    if (s.phase === 'incoming' && mine !== 'invited' && call.status !== 'ended') {
      this.handled.add(call.callId);
      return this.reset();
    }
    if (call.status === 'ended' || (mine !== 'joined' && mine !== 'invited')) {
      // Nhận/từ chối ở máy khác: chỉ tắt, không hiện "nhỡ".
      if (s.phase === 'incoming' && call.status !== 'ended') return this.reset();
      return this.finish(call);
    }
    const answered = call.status === 'active' && mine === 'joined' && (s.phase === 'outgoing' || s.phase === 'connecting');
    this.set(answered ? { call, phase: 'active', answeredAt: call.answeredAt ? Date.parse(call.answeredAt) : this.now() } : { call });
    // Máy chủ báo hai bên đã có tiếng (webhook LiveKit / mốc remote_audio của bên kia): như cuộc gọi nội bộ.
    this.noteServerConnected(call);
    this.notePeople(this.room?.participants() ?? []);
  }

  /* ------------------------------------------------------------------ nút trong cuộc */

  async toggleMic(): Promise<void> {
    const next = !this.snapshotValue.micOn;
    this.set({ micOn: next });
    try {
      await this.room?.setMic(next);
    } catch {
      this.set({ micOn: !next, error: 'Không bật được micro. Hãy cho phép trình duyệt dùng micro.' });
    }
  }

  async toggleCamera(): Promise<void> {
    const next = !this.snapshotValue.cameraOn;
    this.set({ cameraOn: next });
    try {
      await this.room?.setCamera(next);
    } catch {
      this.set({ cameraOn: !next, error: 'Không bật được camera. Hãy cho phép trình duyệt dùng camera.' });
    }
  }

  /** Bật/tắt chia sẻ màn hình (máy tính). Người dùng bấm Huỷ ở hộp chọn màn hình / trình duyệt không cho thì báo nhẹ. */
  async toggleScreen(): Promise<void> {
    const room = this.room;
    if (!room || this.snapshotValue.phase !== 'active') return;
    const sharing = room.screenEnabled;
    const done = await room.setScreenShare(!sharing);
    this.set({ screenOn: room.screenEnabled, ...(!done && !sharing ? { error: 'Chưa chia sẻ được màn hình (bạn có thể đã bấm Huỷ).' } : {}) });
  }

  toggleSpeaker(): void {
    this.set({ speakerOn: !this.snapshotValue.speakerOn });
  }

  /** Bấm "Bấm để nghe" khi trình duyệt chặn phát tiếng (phải nằm trong thao tác của người dùng). */
  async unblockAudio(): Promise<void> {
    try {
      await this.room?.startAudio?.();
      this.set({ audioBlocked: false });
    } catch {
      // Giữ nút để thử lại.
    }
  }

  clearError(): void {
    this.set({ error: null });
  }

  /** Đóng trang khi đang gọi. */
  onUnload(): void {
    const call = this.snapshotValue.call;
    if (call && (this.snapshotValue.phase === 'outgoing' || this.snapshotValue.phase === 'connecting' || this.snapshotValue.phase === 'active')) {
      this.mark(call.callId, 'ended_local', 'page_closed');
      this.deps.api.endOnUnload(call.callId);
    }
    // Mốc đo đạc còn chờ: gửi nốt bằng `keepalive` (trang đang đóng).
    this.deps.telemetry?.flush(true);
  }

  dispose(): void {
    this.leaveRoom();
    this.heartbeatStop?.();
    this.ringStop?.();
    this.endedStop?.();
    this.clearMediaTimers();
    this.deps.telemetry?.flush(true);
    this.disposed = true;
    this.listeners.clear();
  }

  /* ------------------------------------------------------------------ nội bộ */

  /** Cuộc `call` không còn là cuộc đang gọi ở màn này (đã kết thúc, đã rời, đã đóng). */
  private stale(call: CallState): boolean {
    const s = this.snapshotValue;
    return this.disposed || s.call?.callId !== call.callId || s.phase === 'ended' || s.phase === 'idle';
  }

  /** Tạo phòng mới làm phòng hiện tại; sự kiện của phòng CŨ (đã bỏ) không còn tác dụng lên cuộc gọi. */
  private createBoundRoom(callId: string): CallRoom {
    this.leaveRoom();
    const holder: { room: CallRoom | null } = { room: null };
    const live = () => holder.room !== null && holder.room === this.room;
    const room = this.deps.createRoom({
      onChange: () => {
        if (live()) this.refreshPeople();
      },
      onChat: () => undefined,
      onFileStart: () => false,
      onFileProgress: () => undefined,
      onFileDone: () => undefined,
      onFileFailed: () => undefined,
      onConnection: (state) => {
        if (live()) this.noteConnection(state);
      },
      onDisconnected: (reason) => {
        if (live()) void this.onRoomLost(callId, reason);
      },
      onDeviceError: () => {
        if (live()) this.set({ error: 'Không dùng được micro/camera. Hãy kiểm tra quyền của trình duyệt.' });
      },
      onAudioBlocked: (blocked) => {
        if (live()) this.set({ audioBlocked: blocked });
      },
      onLocalMic: (event) => {
        // Đo mở micro chỉ cho cuộc 1-1, như cuộc gọi nội bộ.
        const call = this.snapshotValue.call;
        if (!live() || !call || !isPairCall(call)) return;
        const { stage, detail } = localMicMark(event);
        this.mark(call.callId, stage, detail);
      },
    });
    holder.room = room;
    this.room = room;
    return room;
  }

  /** Nối phòng (dùng chung `joinCallRoom` với cuộc gọi nội bộ: thử lại, thời hạn, mốc đo đạc). */
  private connectRoom(call: CallState, ready: CallTokenResponse | undefined, attempts: number, quiet = false): Promise<JoinOutcome> {
    return joinCallRoom({
      callId: call.callId,
      media: this.joinMedia,
      options: { watchAudio: isPairCall(call) },
      ...(ready ? { ready } : {}),
      attempts,
      quiet,
      token: (callId) => this.deps.api.token(callId),
      createRoom: () => this.createBoundRoom(call.callId),
      isCurrent: (room) => !this.disposed && this.room === room,
      discard: (room) => {
        if (this.room === room) this.room = null;
        try {
          room.disconnect();
        } catch {
          // bỏ qua
        }
      },
      stale: () => this.stale(call),
      mark: (stage, detail) => this.mark(call.callId, stage, detail),
      onAttempt: (attempt) => {
        if (!quiet) this.set({ joinAttempt: attempt });
      },
    });
  }

  private async joinRoom(call: CallState, token: CallTokenResponse, media: CallMedia): Promise<void> {
    this.leaveRoom();
    this.resetMedia();
    this.joinMedia = { micOn: this.snapshotValue.micOn, cameraOn: media === 'video' && this.snapshotValue.cameraOn, ...pickIds(this.snapshotValue.deviceIds) };
    void this.refreshDevices();
    const outcome = await this.connectRoom(call, token, JOIN_ATTEMPT_TIMEOUTS_MS.length);
    this.set({ joinAttempt: 0 });
    if (outcome.result === 'stale') return;
    if (outcome.result === 'elsewhere') {
      // Cuộc đang ở thiết bị khác của mình: thôi, KHÔNG gửi end (sẽ làm rớt nơi kia).
      this.finish(this.snapshotValue.call ?? call, ANSWERED_ELSEWHERE_TEXT, 'answered_elsewhere');
      return;
    }
    if (outcome.result === 'failed') {
      this.set({ error: 'Không kết nối được âm thanh. Kiểm tra mạng rồi gọi lại.' });
      void this.deps.api.end(call.callId);
      this.finish(this.snapshotValue.call ?? call, 'Không kết nối được', 'connect_failed');
      return;
    }
    this.refreshPeople();
  }

  /** Trạng thái đường truyền của phòng; LiveKit tự nối lại (đổi mạng ngắn) thì ghi mốc rớt / nối lại. */
  private noteConnection(connection: CallConnection): void {
    const before = this.snapshotValue.connection;
    this.set({ connection });
    if (this.rejoining) return;
    const callId = this.snapshotValue.call?.callId;
    if (connection === 'reconnecting' && before === 'connected') this.mark(callId, 'reconnecting', 'livekit');
    if (connection === 'connected' && before === 'reconnecting') this.mark(callId, 'reconnected', 'livekit');
  }

  /**
   * Mất phòng LiveKit giữa cuộc: như cuộc gọi nội bộ — giữ cuộc gọi, "Đang kết nối lại…", cố vào lại trong {@link REJOIN_WINDOW_MS} (dậy sớm khi có mạng lại),
   * hỏi máy chủ cuộc còn không trước mỗi lần. Cùng khách vừa vào ở máy khác (`replaced`) thì nhường, KHÔNG báo máy chủ rời.
   */
  private async onRoomLost(callId: string, reason: CallRoomLeaveReason): Promise<void> {
    const current = this.snapshotValue.call;
    if (current?.callId !== callId) return;
    if (reason === 'replaced') {
      // Khách vừa vào cuộc này ở máy/tab khác: nhường cho nơi đó, KHÔNG báo máy chủ rời (sẽ làm rớt cả nơi kia).
      this.finish(current, 'Cuộc gọi đã chuyển sang máy khác', 'replaced');
      return;
    }
    if (reason !== 'lost') {
      // Phòng đóng / bị đưa ra: hỏi ngay máy chủ (không đợi nhịp tim 20 s) phòng khi socket không mang được `call.state` "ended".
      const ack = await this.deps.api.heartbeat(callId);
      if (this.snapshotValue.call?.callId !== callId) return;
      if (ack.ok) this.applyState(ack.call);
      else if (ack.error !== 'unavailable') this.finish(this.snapshotValue.call);
      return;
    }
    if (this.rejoining || this.snapshotValue.phase === 'ended' || this.snapshotValue.phase === 'idle') return;
    this.rejoining = true;
    this.set({ connection: 'reconnecting' });
    this.mark(callId, 'reconnecting', 'room_lost');
    const deadline = this.now() + REJOIN_WINDOW_MS;
    try {
      for (let attempt = 0; this.now() < deadline; attempt += 1) {
        await sleepUntilOnline(REJOIN_DELAYS_MS[Math.min(attempt, REJOIN_DELAYS_MS.length - 1)] ?? 10_000);
        if (this.stale(current)) return;
        const ack = await this.deps.api.heartbeat(callId);
        if (this.stale(current)) return;
        if (!ack.ok) {
          if (ack.error === 'unavailable') continue;
          this.finish(this.snapshotValue.call ?? current, undefined, `rejoin:${ack.error}`);
          return;
        }
        if (ack.call.status === 'ended') {
          this.applyState(ack.call);
          return;
        }
        const outcome = await this.connectRoom(ack.call, undefined, 1, true);
        if (outcome.result === 'stale') return;
        if (outcome.result === 'elsewhere') {
          this.finish(this.snapshotValue.call ?? current, ANSWERED_ELSEWHERE_TEXT, 'answered_elsewhere');
          return;
        }
        if (outcome.result === 'connected') {
          this.set({ connection: 'connected' });
          this.mark(callId, 'reconnected', `lần ${attempt + 1}`);
          this.refreshPeople();
          return;
        }
      }
      void this.deps.api.end(callId);
      this.finish(this.snapshotValue.call ?? current, 'Mất kết nối', 'lost');
    } finally {
      this.rejoining = false;
    }
  }

  private refreshPeople(): void {
    const people = this.room?.participants() ?? [];
    const remotes = people.filter((p) => !p.isLocal);
    const remote = remotes.find((p) => p.speaking) ?? remotes[0] ?? null;
    // Người bên kia đã vào phòng mà chưa nhận được `call.state` (socket chập chờn): coi như đã nghe máy.
    const answered = remote !== null && this.snapshotValue.phase === 'outgoing';
    this.set({
      local: people.find((p) => p.isLocal) ?? null,
      remote,
      remotes,
      screenOn: this.room?.screenEnabled ?? false,
      ...(answered ? { phase: 'active' as const, answeredAt: this.now() } : {}),
    });
    this.notePeople(people);
  }

  /* ------------------------------------------------------------------ có tiếng chưa (dùng chung với cuộc gọi nội bộ) */

  /** Cuộc mới: quên mốc có tiếng / người đã thấy của cuộc trước. */
  private resetMedia(): void {
    this.seenAt.clear();
    this.peerAudio.reset();
    this.clearMediaTimers();
    this.set({ talkStartedAt: null, peerAudio: null });
  }

  private clearMediaTimers(): void {
    this.peerAudioStop?.();
    this.peerAudioStop = null;
    this.noMicStop?.();
    this.noMicStop = null;
    this.giveupStop?.();
    this.giveupStop = null;
  }

  /** Đang trong cuộc (đã vào phòng hoặc đang vào sau khi nhận máy). */
  private get inCall(): boolean {
    const phase = this.snapshotValue.phase;
    return phase === 'active' || phase === 'connecting';
  }

  private noteServerConnected(call: CallState): void {
    if (!call.connectedAt || this.snapshotValue.talkStartedAt !== null || !this.inCall) return;
    const at = Date.parse(call.connectedAt);
    this.set({ talkStartedAt: Number.isFinite(at) ? Math.min(at, this.now()) : this.now() });
  }

  /** Mỗi khi phòng / trạng thái đổi: mốc `remote_audio`, "Đang chờ tiếng…" / đếm giờ, hẹn bỏ cuộc. */
  private notePeople(people: readonly CallParticipantView[]): void {
    const call = this.snapshotValue.call;
    if (!call || !this.inCall || call.status === 'ended') {
      this.updateConnecting();
      return;
    }
    const talk = remoteTalkStart(people, this.seenAt, this.now());
    if (talk.heard && this.remoteAudioCallId !== call.callId) {
      this.remoteAudioCallId = call.callId;
      this.mark(call.callId, 'remote_audio', 'heard');
    }
    if (this.snapshotValue.talkStartedAt === null) {
      if (talk.talkFrom !== null) {
        this.set({ talkStartedAt: talk.talkFrom });
        if (talk.noMic) this.mark(call.callId, 'remote_audio', 'no_mic');
      } else if (talk.recheckInMs !== null && !this.noMicStop) {
        this.noMicStop = this.setTimer(() => {
          this.noMicStop = null;
          this.refreshPeople();
        }, talk.recheckInMs);
      }
    }
    this.notePeerAudio(call, people);
    this.updateConnecting();
  }

  /** Tiếng thật của người bên kia (cuộc 1-1): như cuộc gọi nội bộ. Cuộc nhóm: `null`. */
  private notePeerAudio(call: CallState, people: readonly CallParticipantView[]): void {
    this.peerAudioStop?.();
    this.peerAudioStop = null;
    if (!isPairCall(call) || call.connect?.group || this.snapshotValue.phase !== 'active') {
      if (this.snapshotValue.peerAudio !== null && !isPairCall(call)) this.set({ peerAudio: null });
      return;
    }
    const update = this.peerAudio.update(people, this.now());
    for (const mark of update.marks) this.mark(call.callId, mark.stage, mark.detail);
    if (!samePeerAudio(this.snapshotValue.peerAudio, update.peerAudio)) this.set({ peerAudio: update.peerAudio });
    if (update.recheckInMs !== null) {
      this.peerAudioStop = this.setTimer(() => {
        this.peerAudioStop = null;
        this.refreshPeople();
      }, update.recheckInMs + 50);
    }
  }

  /** Cuộc 1-1 đã nhận máy mà chưa có tiếng: hẹn {@link CONNECT_GIVEUP_MS} rồi "Không kết nối được" (như cuộc gọi nội bộ). */
  private updateConnecting(): void {
    const s = this.snapshotValue;
    const call = s.call;
    const waiting = Boolean(call && s.phase === 'active' && call.status !== 'ended' && s.talkStartedAt === null && isPairCall(call));
    if (!waiting || !call) {
      this.giveupStop?.();
      this.giveupStop = null;
      return;
    }
    if (this.giveupStop) return;
    const callId = call.callId;
    this.giveupStop = this.setTimer(() => {
      this.giveupStop = null;
      const now = this.snapshotValue;
      if (now.call?.callId !== callId || now.phase !== 'active' || now.talkStartedAt !== null) return;
      void this.deps.api.end(callId);
      this.finish(now.call, 'Không kết nối được', 'no_media');
    }, CONNECT_GIVEUP_MS);
  }

  private startHeartbeat(callId: string): void {
    this.heartbeatStop?.();
    const beat = () => {
      this.heartbeatStop = this.setTimer(() => {
        if (this.snapshotValue.call?.callId !== callId || this.snapshotValue.phase === 'ended' || this.snapshotValue.phase === 'idle') return;
        void this.deps.api.heartbeat(callId).then((ack: CallAck) => {
          if (ack.ok) this.applyState(ack.call);
          else if (ack.error === 'not_found' || ack.error === 'forbidden') this.finish(this.snapshotValue.call ?? ({ callId } as CallState));
        });
        beat();
      }, CALL_HEARTBEAT_INTERVAL_MS);
    };
    beat();
  }

  private finish(call: CallState, text?: string, detail?: string): void {
    this.handled.add(call.callId);
    this.mark(call.callId, 'ended_local', detail ?? String(call.endReason ?? 'hangup'));
    const ended = call.status === 'ended' ? call : { ...call, endedAt: new Date(this.now()).toISOString() };
    this.showEnded(text ?? (call.participants ? customerEndedText(ended, this.meOf(ended) ?? '', this.now()) : 'Đã kết thúc'));
  }

  private showEnded(text: string, asError = false): void {
    this.leaveRoom();
    this.heartbeatStop?.();
    this.ringStop?.();
    this.clearMediaTimers();
    this.set({ phase: 'ended', endedText: text, ringUntil: null, remote: null, remotes: [], local: null, connection: 'idle', peerAudio: null, screenOn: false, joinAttempt: 0, ...(asError ? { error: null } : {}) });
    this.clearEnded();
    this.endedStop = this.setTimer(() => {
      if (this.snapshotValue.phase === 'ended') this.reset();
    }, ENDED_SCREEN_MS);
  }

  private reset(): void {
    this.leaveRoom();
    this.heartbeatStop?.();
    this.ringStop?.();
    this.clearMediaTimers();
    this.clearEnded();
    this.set({ ...this.fresh() });
  }

  private clearEnded(): void {
    this.endedStop?.();
    this.endedStop = null;
  }

  private leaveRoom(): void {
    const room = this.room;
    this.room = null;
    try {
      room?.disconnect();
    } catch {
      // bỏ qua
    }
  }
}
