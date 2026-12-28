import {
  CALL_HEARTBEAT_INTERVAL_MS,
  callTalkStartedAt,
  type CallAck,
  type CallIncoming,
  type CallMedia,
  type CallState,
  type CallTokenResponse,
} from '@enterprise-platform/contracts-realtime';
import type { CallConnection, CallParticipantView, CallQuality, CallRoom, CallRoomHandlers, CallRoomLeaveReason } from '@enterprise-platform/feature-chat/call-room';
import type { CustomerCallApi } from './customer-call-api';

/**
 * Cuộc gọi của KHÁCH trên cổng ERP Connect (thuần TS, thử nghiệm được). Máy chủ là nguồn sự thật (`call.state`); đây chỉ là màn hình + phòng LiveKit:
 * gọi đi (`POST calls` có thẻ luôn → vào phòng nghe chuông chờ), cuộc gọi đến (socket `call.incoming` hoặc nhặt lại bằng `GET calls/ringing`), Nghe một lượt REST,
 * nhịp tim 20 s, đóng trang thì báo rời bằng `sendBeacon`. Không có danh sách nhân viên: chỉ "người bên kia".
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
  /** Lúc bắt đầu nói chuyện (để đếm giờ). */
  readonly answeredAt: number | null;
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
}

const IDLE: CustomerCallSnapshot = {
  phase: 'idle',
  call: null,
  media: 'audio',
  ringUntil: null,
  micOn: true,
  cameraOn: false,
  speakerOn: true,
  audioBlocked: false,
  connection: 'idle',
  remote: null,
  remotes: [],
  local: null,
  answeredAt: null,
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
    return { ...IDLE, micOn: this.defaults.micOn, speakerOn: this.defaults.speakerOn };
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
    // Đang đổ chuông: nạp sẵn thư viện và mở sẵn kết nối tới LiveKit (KHÔNG bật micro/camera) để bấm Nghe là vào ngay.
    this.deps.prewarm?.(this.liveKitUrl);
    this.ringStop?.();
    // Hết chuông mà chưa nghe được tín hiệu kết thúc: tự tắt (+3 giây dự phòng).
    this.ringStop = this.setTimer(() => {
      if (this.snapshotValue.phase === 'incoming' && this.snapshotValue.call?.callId === call.callId) this.showEnded('Cuộc gọi nhỡ');
    }, incoming.ringTimeoutMs + 3_000);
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
    const result = await this.deps.api.accept(call.callId);
    if (!result.ok) return this.showEnded(result.message || 'Cuộc gọi không còn.', true);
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
    this.finish(this.snapshotValue.call ?? call, wasOutgoing ? 'Đã hủy' : undefined);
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
    if (call && (this.snapshotValue.phase === 'outgoing' || this.snapshotValue.phase === 'connecting' || this.snapshotValue.phase === 'active')) this.deps.api.endOnUnload(call.callId);
  }

  dispose(): void {
    this.leaveRoom();
    this.heartbeatStop?.();
    this.ringStop?.();
    this.endedStop?.();
    this.disposed = true;
    this.listeners.clear();
  }

  /* ------------------------------------------------------------------ nội bộ */

  private async joinRoom(call: CallState, token: CallTokenResponse, media: CallMedia): Promise<void> {
    this.leaveRoom();
    const room = this.deps.createRoom({
      onChange: () => this.refreshPeople(),
      onChat: () => undefined,
      onFileStart: () => false,
      onFileProgress: () => undefined,
      onFileDone: () => undefined,
      onFileFailed: () => undefined,
      onConnection: (state) => this.set({ connection: state }),
      onDisconnected: (reason) => void this.onRoomLost(call.callId, reason),
      onDeviceError: () => this.set({ error: 'Không dùng được micro/camera. Hãy kiểm tra quyền của trình duyệt.' }),
      onAudioBlocked: (blocked) => this.set({ audioBlocked: blocked }),
    });
    this.room = room;
    try {
      await room.connect(token.url, token.token, { micOn: this.snapshotValue.micOn, cameraOn: media === 'video' && this.snapshotValue.cameraOn });
      this.refreshPeople();
    } catch {
      // Không vào được phòng (mạng chặn WebRTC...): thử xin thẻ mới một lần, rồi mới bỏ.
      try {
        const fresh = await this.deps.api.token(call.callId);
        await room.connect(fresh.url, fresh.token, { micOn: this.snapshotValue.micOn, cameraOn: false });
        this.refreshPeople();
      } catch {
        this.set({ error: 'Không kết nối được âm thanh. Kiểm tra mạng rồi gọi lại.' });
        await this.deps.api.end(call.callId);
        this.finish(this.snapshotValue.call ?? call, 'Không kết nối được');
      }
    }
  }

  private async onRoomLost(callId: string, reason: CallRoomLeaveReason): Promise<void> {
    const current = this.snapshotValue.call;
    if (current?.callId !== callId) return;
    if (reason === 'replaced') {
      // Khách vừa vào cuộc này ở máy/tab khác: nhường cho nơi đó, KHÔNG báo máy chủ rời (sẽ làm rớt cả nơi kia).
      this.finish(current, 'Cuộc gọi đã chuyển sang máy khác');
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
    try {
      const fresh = await this.deps.api.token(callId);
      await this.room?.connect(fresh.url, fresh.token, { micOn: this.snapshotValue.micOn, cameraOn: this.snapshotValue.cameraOn });
    } catch {
      // Nhịp tim sẽ cho biết cuộc gọi còn không.
    }
  }

  private refreshPeople(): void {
    const people = this.room?.participants() ?? [];
    const remotes = people.filter((p) => !p.isLocal);
    const remote = remotes.find((p) => p.speaking) ?? remotes[0] ?? null;
    // Người bên kia đã vào phòng mà chưa nhận được `call.state` (socket chập chờn): coi như đã nghe máy.
    const answered = remote !== null && this.snapshotValue.phase === 'outgoing';
    this.set({ local: people.find((p) => p.isLocal) ?? null, remote, remotes, ...(answered ? { phase: 'active' as const, answeredAt: this.now() } : {}) });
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

  private finish(call: CallState, text?: string): void {
    this.handled.add(call.callId);
    const ended = call.status === 'ended' ? call : { ...call, endedAt: new Date(this.now()).toISOString() };
    this.showEnded(text ?? (call.participants ? customerEndedText(ended, this.meOf(ended) ?? '', this.now()) : 'Đã kết thúc'));
  }

  private showEnded(text: string, asError = false): void {
    this.leaveRoom();
    this.heartbeatStop?.();
    this.ringStop?.();
    this.set({ phase: 'ended', endedText: text, ringUntil: null, remote: null, remotes: [], local: null, connection: 'idle', ...(asError ? { error: null } : {}) });
    this.clearEnded();
    this.endedStop = this.setTimer(() => {
      if (this.snapshotValue.phase === 'ended') this.reset();
    }, ENDED_SCREEN_MS);
  }

  private reset(): void {
    this.leaveRoom();
    this.heartbeatStop?.();
    this.ringStop?.();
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
