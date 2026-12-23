import { CALL_HEARTBEAT_INTERVAL_MS, type CallChatMessage, type CallState } from '@enterprise-platform/contracts-realtime';
import type { CallConnection, CallParticipantView, CallRoom, CallRoomHandlers, CallRoomLeaveReason } from '@enterprise-platform/feature-chat/call-room';
import type { CustomerMeetingsApi } from './connect-meetings-api';

/**
 * Phòng họp của KHÁCH (mẫu màn 14 "Trong phòng họp"), thuần TS để thử nghiệm được. Máy chủ quyết ai vào được (thẻ khách chỉ vào đúng phòng của cuộc họp gắn hội thoại);
 * phòng chưa có nhân viên thì máy chủ trả `not_started` → chờ và tự thử lại mỗi {@link MEETING_RETRY_MS}. Trong phòng: micro, camera, chia sẻ màn hình, trò chuyện
 * (kênh dữ liệu LiveKit, không lưu), giơ tay (một tin trò chuyện "✋ Giơ tay phát biểu" để cả phòng, kể cả nhân viên dùng giao diện họp nội bộ, đều thấy), rời phòng.
 * Nhịp tim REST mỗi 20 giây giữ khách trong phòng.
 */

export type MeetingRoomPhase = 'idle' | 'joining' | 'waiting' | 'in-room' | 'left';

/** Chữ của tin "giơ tay" (cả phòng thấy trong khung trò chuyện; giao diện khách vẽ thêm ✋ trên ô của người đó). */
export const RAISE_HAND_TEXT = '✋ Giơ tay phát biểu';
/** Dấu ✋ trên ô người tham gia hiện chừng này sau lần giơ tay gần nhất. */
export const RAISE_HAND_MS = 2 * 60_000;
/** Phòng chưa mở (chưa có nhân viên): thử vào lại sau chừng này. */
export const MEETING_RETRY_MS = 5_000;

export interface MeetingRoomSnapshot {
  readonly phase: MeetingRoomPhase;
  readonly call: CallState | null;
  readonly connection: CallConnection | 'idle';
  readonly participants: readonly CallParticipantView[];
  readonly micOn: boolean;
  readonly cameraOn: boolean;
  readonly screenOn: boolean;
  readonly chatOpen: boolean;
  readonly messages: readonly CallChatMessage[];
  /** Số tin trò chuyện chưa xem (khung trò chuyện đang đóng). */
  readonly unread: number;
  /** Lần giơ tay gần nhất theo danh tính LiveKit (epoch ms). */
  readonly hands: Readonly<Record<string, number>>;
  readonly audioBlocked: boolean;
  /** Câu khi chờ / khi đã rời ("Đang chờ nhân viên vào phòng…", "Cuộc họp đã kết thúc"). */
  readonly notice: string | null;
  readonly error: string | null;
}

export interface MeetingRoomDeps {
  readonly api: Pick<CustomerMeetingsApi, 'join' | 'heartbeat' | 'leave' | 'token' | 'leaveOnUnload'>;
  readonly createRoom: (handlers: CallRoomHandlers) => CallRoom;
  /** Danh tính của khách trong phòng (= mã khách); vắng thì lấy từ thẻ LiveKit. */
  readonly me?: string;
  readonly defaults?: { readonly micOn: boolean; readonly cameraOn: boolean };
  readonly now?: () => number;
  readonly setTimer?: (fn: () => void, ms: number) => () => void;
  readonly newId?: () => string;
}

const INITIAL: MeetingRoomSnapshot = {
  phase: 'idle',
  call: null,
  connection: 'idle',
  participants: [],
  micOn: true,
  cameraOn: false,
  screenOn: false,
  chatOpen: false,
  messages: [],
  unread: 0,
  hands: {},
  audioBlocked: false,
  notice: null,
  error: null,
};

/** Người đang giơ tay (trong {@link RAISE_HAND_MS}). */
export function handRaised(snapshot: Pick<MeetingRoomSnapshot, 'hands'>, identity: string, now: number): boolean {
  const at = snapshot.hands[identity];
  return at !== undefined && now - at < RAISE_HAND_MS;
}

/** Tên trên ô người tham gia như mẫu: "Bạn", "Lan (đang nói)". */
export function tileLabel(person: Pick<CallParticipantView, 'isLocal' | 'name' | 'identity' | 'speaking'>, names?: Readonly<Record<string, string>>): string {
  const name = person.isLocal ? 'Bạn' : (names?.[person.identity] ?? (person.name || 'Người tham gia'));
  return person.speaking ? `${name} (đang nói)` : name;
}

export class MeetingRoomController {
  private value: MeetingRoomSnapshot;
  private readonly listeners = new Set<() => void>();
  private room: CallRoom | null = null;
  private retryStop: (() => void) | null = null;
  private beatStop: (() => void) | null = null;
  private meetingId: string | null = null;
  private identity: string | undefined;
  private disposed = false;
  private readonly now: () => number;
  private readonly setTimer: (fn: () => void, ms: number) => () => void;
  private readonly newId: () => string;

  constructor(private readonly deps: MeetingRoomDeps) {
    this.now = deps.now ?? Date.now;
    this.setTimer =
      deps.setTimer ??
      ((fn, ms) => {
        const id = setTimeout(fn, ms);
        return () => clearTimeout(id);
      });
    this.newId = deps.newId ?? (() => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`));
    this.identity = deps.me;
    this.value = { ...INITIAL, micOn: deps.defaults?.micOn ?? true, cameraOn: deps.defaults?.cameraOn ?? false };
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): MeetingRoomSnapshot => this.value;

  private set(patch: Partial<MeetingRoomSnapshot>): void {
    if (this.disposed) return;
    this.value = { ...this.value, ...patch };
    for (const listener of [...this.listeners]) listener();
  }

  /** Vào phòng họp; phòng chưa có nhân viên thì chờ và tự thử lại. */
  async join(meetingId: string): Promise<void> {
    if (this.value.phase === 'joining' || this.value.phase === 'in-room') return;
    this.meetingId = meetingId;
    this.retryStop?.();
    this.set({ phase: 'joining', error: null, notice: null });
    const result = await this.deps.api.join(meetingId);
    // Đọc lại trạng thái sau khi chờ mạng (người dùng có thể đã rời/thôi chờ trong lúc đó).
    if (this.disposed || this.meetingId !== meetingId || this.getSnapshot().phase !== 'joining') return;
    if (!result.ok) {
      if (result.error === 'not_started') {
        this.set({ phase: 'waiting', notice: 'Đang chờ nhân viên vào phòng…' });
        this.retryStop = this.setTimer(() => {
          if (this.value.phase === 'waiting' && this.meetingId === meetingId) {
            this.set({ phase: 'idle' });
            void this.join(meetingId);
          }
        }, MEETING_RETRY_MS);
        return;
      }
      this.set({ phase: 'left', notice: null, error: result.message || 'Chưa vào được phòng họp.' });
      return;
    }
    this.identity = this.identity ?? result.token.identity;
    this.set({ call: result.call });
    const room = this.deps.createRoom(this.handlers(result.call.callId));
    this.room = room;
    try {
      await room.connect(result.token.url, result.token.token, { micOn: this.value.micOn, cameraOn: this.value.cameraOn });
    } catch {
      try {
        const fresh = await this.deps.api.token(result.call.callId);
        await room.connect(fresh.url, fresh.token, { micOn: this.value.micOn, cameraOn: false });
      } catch {
        await this.deps.api.leave(result.call.callId);
        this.finish('Không kết nối được phòng họp. Kiểm tra mạng rồi thử lại.', true);
        return;
      }
    }
    if (this.disposed || this.room !== room) return;
    this.set({ phase: 'in-room', notice: null });
    this.refresh();
    this.startHeartbeat(result.call.callId);
  }

  /** Thôi chờ (đang chờ nhân viên vào phòng). */
  stopWaiting(): void {
    this.retryStop?.();
    this.retryStop = null;
    if (this.value.phase === 'waiting') this.set({ phase: 'left', notice: 'Bạn đã thôi chờ.' });
  }

  async leave(): Promise<void> {
    const callId = this.value.call?.callId;
    if (this.value.phase === 'waiting') return this.stopWaiting();
    this.finish('Bạn đã rời phòng họp.');
    if (callId) await this.deps.api.leave(callId);
  }

  async toggleMic(): Promise<void> {
    const next = !this.value.micOn;
    this.set({ micOn: next });
    try {
      await this.room?.setMic(next);
    } catch {
      this.set({ micOn: !next, error: 'Không bật được micro. Hãy cho phép trình duyệt dùng micro.' });
    }
  }

  async toggleCamera(): Promise<void> {
    const next = !this.value.cameraOn;
    this.set({ cameraOn: next });
    try {
      await this.room?.setCamera(next);
    } catch {
      this.set({ cameraOn: !next, error: 'Không bật được camera. Hãy cho phép trình duyệt dùng camera.' });
    }
  }

  async toggleScreen(): Promise<void> {
    if (!this.room) return;
    const next = !this.value.screenOn;
    try {
      const ok = await this.room.setScreenShare(next);
      this.set({ screenOn: next ? ok : false });
    } catch {
      this.set({ screenOn: false, error: 'Không chia sẻ được màn hình.' });
    }
  }

  toggleChat(): void {
    const open = !this.value.chatOpen;
    this.set({ chatOpen: open, ...(open ? { unread: 0 } : {}) });
  }

  async sendChat(text: string): Promise<boolean> {
    const body = text.trim().slice(0, 1000);
    if (!body || !this.room) return false;
    const message: CallChatMessage = { id: this.newId(), from: this.identity ?? 'me', text: body, at: new Date(this.now()).toISOString() };
    try {
      await this.room.sendChat(message);
    } catch {
      this.set({ error: 'Chưa gửi được tin, vui lòng thử lại.' });
      return false;
    }
    this.receive(message, true);
    return true;
  }

  /** ✋ Giơ tay: gửi một tin trò chuyện cho cả phòng (bấm lại khi đang giơ thì bỏ dấu ở máy mình). */
  async raiseHand(): Promise<void> {
    const me = this.identity ?? 'me';
    if (handRaised(this.value, me, this.now())) {
      const hands = { ...this.value.hands };
      delete hands[me];
      this.set({ hands });
      return;
    }
    await this.sendChat(RAISE_HAND_TEXT);
  }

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

  /** Đóng trang khi đang họp: báo rời bằng `sendBeacon`. */
  onUnload(): void {
    const callId = this.value.call?.callId;
    if (callId && this.value.phase === 'in-room') this.deps.api.leaveOnUnload(callId);
  }

  get me(): string | undefined {
    return this.identity;
  }

  dispose(): void {
    this.retryStop?.();
    this.beatStop?.();
    this.disconnect();
    this.disposed = true;
    this.listeners.clear();
  }

  /* ------------------------------------------------------------------ nội bộ */

  private handlers(callId: string): CallRoomHandlers {
    return {
      onChange: () => this.refresh(),
      onChat: (message) => this.receive(message, false),
      onFileStart: () => false,
      onFileProgress: () => undefined,
      onFileDone: () => undefined,
      onFileFailed: () => undefined,
      onConnection: (state) => this.set({ connection: state }),
      onDisconnected: (reason) => void this.onLost(callId, reason),
      onDeviceError: () => this.set({ error: 'Không dùng được micro/camera. Hãy kiểm tra quyền của trình duyệt.' }),
      onAudioBlocked: (blocked) => this.set({ audioBlocked: blocked }),
    };
  }

  private receive(message: CallChatMessage, mine: boolean): void {
    const hands = message.text === RAISE_HAND_TEXT ? { ...this.value.hands, [message.from]: this.now() } : this.value.hands;
    const messages = [...this.value.messages, message].slice(-200);
    this.set({ messages, hands, unread: this.value.chatOpen || mine ? this.value.unread : this.value.unread + 1 });
  }

  private refresh(): void {
    const people = this.room?.participants() ?? [];
    const local = people.find((p) => p.isLocal);
    this.set({ participants: people, ...(local ? { screenOn: local.screenOn } : {}) });
  }

  private async onLost(callId: string, reason: CallRoomLeaveReason): Promise<void> {
    if (this.value.call?.callId !== callId || this.value.phase !== 'in-room') return;
    if (reason === 'replaced') return this.finish('Bạn đã vào cuộc họp này ở máy hoặc cửa sổ khác.');
    if (reason === 'removed') return this.finish('Bạn đã được mời ra hoặc cuộc họp đã kết thúc.');
    if (reason === 'closed') return;
    try {
      const fresh = await this.deps.api.token(callId);
      await this.room?.connect(fresh.url, fresh.token, { micOn: this.value.micOn, cameraOn: this.value.cameraOn });
    } catch {
      // Nhịp tim sẽ cho biết còn trong phòng không.
    }
  }

  private startHeartbeat(callId: string): void {
    this.beatStop?.();
    const beat = () => {
      this.beatStop = this.setTimer(() => {
        if (this.value.call?.callId !== callId || this.value.phase !== 'in-room') return;
        void this.deps.api.heartbeat(callId).then((ack) => {
          if (this.value.call?.callId !== callId || this.value.phase !== 'in-room') return;
          if (ack.ok) {
            if (ack.call.status === 'ended') this.finish('Cuộc họp đã kết thúc.');
            else this.set({ call: ack.call });
          } else if (ack.error === 'not_found' || ack.error === 'forbidden' || ack.error === 'ended') {
            this.finish('Cuộc họp đã kết thúc.');
          }
        });
        beat();
      }, CALL_HEARTBEAT_INTERVAL_MS);
    };
    beat();
  }

  private finish(notice: string, asError = false): void {
    this.retryStop?.();
    this.beatStop?.();
    this.disconnect();
    this.set({ phase: 'left', participants: [], connection: 'idle', screenOn: false, notice: asError ? null : notice, error: asError ? notice : this.value.error });
  }

  private disconnect(): void {
    const room = this.room;
    this.room = null;
    try {
      room?.disconnect();
    } catch {
      // bỏ qua
    }
  }
}
