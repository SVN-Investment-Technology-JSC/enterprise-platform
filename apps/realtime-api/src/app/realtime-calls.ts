import { randomUUID } from 'node:crypto';
import type { TenantUserPrincipal } from '@enterprise-platform/contracts-identity';
import {
  CALL_DEFAULT_MAX_PARTICIPANTS,
  CALL_HEARTBEAT_TTL_MS,
  CALL_INCOMING_EVENT,
  CALL_MAX_SDP_LENGTH,
  CALL_RING_TIMEOUT_MS,
  CALL_SIGNAL_EVENT,
  CALL_STATE_EVENT,
  type CallAck,
  type CallEndReason,
  type CallErrorCode,
  type CallIceCandidate,
  type CallIncoming,
  type CallParticipant,
  type CallParticipantStatus,
  type CallSignal,
  type CallState,
  type RealtimeEventEnvelope,
  type RealtimeServerEvent,
} from '@enterprise-platform/contracts-realtime';
import type { CoreChatTypingRecipientsClient } from './realtime-core-chat-typing';
import type { CallStore } from './realtime-call-store';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Bản ghi cuộc gọi giữ tối đa chừng này (đề phòng bản ghi mồ côi); cuộc đã kết thúc giữ ngắn để người đến muộn thấy "đã kết thúc". */
const CALL_RECORD_TTL_MS = 6 * 60 * 60 * 1000;
const ENDED_RECORD_TTL_MS = 2 * 60 * 1000;

export interface CallEmitter {
  /** Gửi vào phòng cá nhân của một người (mọi thiết bị của họ). */
  user(event: RealtimeEventEnvelope): Promise<void>;
}

export interface RealtimeCallsOptions {
  readonly enabled?: boolean;
  /** Số người tối đa một cuộc (mesh); cấu hình bằng `CALL_MAX_MESH_PARTICIPANTS`. */
  readonly maxParticipants?: number;
  readonly ringTimeoutMs?: number;
}

const fail = (error: CallErrorCode, message: string): CallAck => ({ ok: false, error, message });

const countOf = (call: CallState, status: CallParticipantStatus) => call.participants.filter((p) => p.status === status).length;
const statusOf = (call: CallState, userId: string): CallParticipantStatus | undefined =>
  call.participants.find((p) => p.userId === userId)?.status;

function withStatus(call: CallState, userId: string, status: CallParticipantStatus): CallState {
  return { ...call, participants: call.participants.map((p): CallParticipant => (p.userId === userId ? { userId, status } : p)) };
}

/** Kết thúc cuộc gọi: người đang đổ chuông thành "nhỡ", người đang nghe thành "đã rời". */
function finish(call: CallState, reason: CallEndReason, at: string): CallState {
  return {
    ...call,
    status: 'ended',
    endedAt: at,
    endReason: reason,
    participants: call.participants.map((p): CallParticipant => {
      if (p.status === 'invited') return { userId: p.userId, status: 'missed' };
      if (p.status === 'joined') return { userId: p.userId, status: 'left' };
      return p;
    }),
  };
}

/**
 * Sau mỗi thay đổi: còn ai để nói chuyện không. Hết người đang nghe (và không còn ai đang đổ chuông) thì kết thúc; lý do tuỳ cuộc đã có
 * người nhận hay chưa.
 */
function settle(call: CallState, at: string): CallState {
  if (call.status === 'ended') return call;
  const joined = countOf(call, 'joined');
  const invited = countOf(call, 'invited');
  if (joined === 0) return finish(call, 'hangup', at);
  if (invited === 0 && joined < 2) {
    if (call.status === 'active') return finish(call, 'hangup', at);
    // Chưa ai nhận: nói rõ vì sao (từ chối / không bắt máy / đang bận).
    const reason: CallEndReason =
      countOf(call, 'declined') > 0 ? 'declined' : countOf(call, 'missed') > 0 ? 'timeout' : 'busy';
    return finish(call, reason, at);
  }
  return call;
}

function parseUuid(value: unknown): string | undefined {
  return typeof value === 'string' && UUID.test(value) ? value : undefined;
}

function parseCandidate(value: unknown): CallIceCandidate | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { candidate, sdpMid, sdpMLineIndex, usernameFragment } = value as Record<string, unknown>;
  if (typeof candidate !== 'string' || candidate.length > 2_000) return undefined;
  if (sdpMid != null && (typeof sdpMid !== 'string' || sdpMid.length > 200)) return undefined;
  if (sdpMLineIndex != null && (typeof sdpMLineIndex !== 'number' || !Number.isInteger(sdpMLineIndex) || sdpMLineIndex < 0 || sdpMLineIndex > 64)) {
    return undefined;
  }
  if (usernameFragment != null && (typeof usernameFragment !== 'string' || usernameFragment.length > 200)) return undefined;
  return {
    candidate,
    ...(sdpMid !== undefined ? { sdpMid: sdpMid as string | null } : {}),
    ...(sdpMLineIndex !== undefined ? { sdpMLineIndex: sdpMLineIndex as number | null } : {}),
    ...(usernameFragment !== undefined ? { usernameFragment: usernameFragment as string | null } : {}),
  };
}

interface Tracked {
  readonly tenantId: string;
  readonly callId: string;
  readonly userId: string;
}

/**
 * Tín hiệu cuộc gọi thoại/video của chat nội bộ (mesh WebRTC cho 1-1 và nhóm nhỏ).
 *
 * Máy chủ KHÔNG chạm vào âm thanh/hình ảnh (đi thẳng giữa các máy, hoặc qua TURN); nó chỉ: kiểm ai được gọi ai (thành viên cuộc trò
 * chuyện, do core API quyết định bằng cookie của người gọi), giữ trạng thái cuộc gọi (ai đang đổ chuông / nghe / bận), chuông tự tắt sau
 * `ringTimeoutMs`, và chuyển tin offer/answer/candidate giữa hai người ĐANG trong cùng một cuộc. Người gửi luôn lấy từ phiên, không lấy từ
 * client. Một người một lúc chỉ ở một cuộc ("dấu bận" trong kho, tự hết nếu máy ngừng gửi nhịp tim).
 */
export class RealtimeCalls {
  private readonly enabled: boolean;
  private readonly maxParticipants: number;
  private readonly ringTimeoutMs: number;
  /** Hẹn giờ chuông theo cuộc (chỉ replica tạo cuộc giữ; replica chết thì dấu bận hết hạn và người nhận tự thấy chuông tắt). */
  private readonly ringTimers = new Map<string, () => void>();
  /** Cuộc gọi mà từng socket đã tham gia (để dọn khi socket ngắt). */
  private readonly sockets = new Map<string, Map<string, Tracked>>();
  private readonly inviteLog = new Map<string, number[]>();
  private readonly signalLog = new Map<string, { windowStart: number; count: number }>();

  constructor(
    private readonly store: CallStore,
    private readonly members: CoreChatTypingRecipientsClient,
    options: RealtimeCallsOptions = {},
    private readonly now: () => number = Date.now,
    private readonly schedule: (fn: () => void, ms: number) => () => void = (fn, ms) => {
      const timer = setTimeout(fn, ms);
      timer.unref?.();
      return () => clearTimeout(timer);
    },
  ) {
    this.enabled = options.enabled ?? true;
    this.maxParticipants = Math.max(2, Math.floor(options.maxParticipants ?? CALL_DEFAULT_MAX_PARTICIPANTS));
    this.ringTimeoutMs = options.ringTimeoutMs ?? CALL_RING_TIMEOUT_MS;
  }

  get settings() {
    return { enabled: this.enabled, maxParticipants: this.maxParticipants };
  }

  async invite(
    principal: TenantUserPrincipal,
    socketId: string,
    cookieHeader: string | undefined,
    raw: unknown,
    emit: CallEmitter,
  ): Promise<CallAck> {
    if (!this.enabled) return fail('not_supported', 'Tính năng gọi đang tắt.');
    const body = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
    const conversationId = parseUuid(body['conversationId']);
    const media = body['media'] === 'audio' || body['media'] === 'video' ? body['media'] : undefined;
    if (!conversationId || !media) return fail('invalid', 'Yêu cầu gọi không hợp lệ.');
    if (!this.allowInvite(principal.userId)) return fail('rate_limited', 'Bạn gọi quá nhiều lần, vui lòng thử lại sau ít phút.');

    let recipients: Awaited<ReturnType<CoreChatTypingRecipientsClient['recipients']>>;
    try {
      recipients = await this.members.recipients(cookieHeader, conversationId);
    } catch {
      return fail('unavailable', 'Chưa kiểm tra được cuộc trò chuyện, vui lòng thử lại.');
    }
    if (!recipients) return fail('forbidden', 'Bạn không thuộc cuộc trò chuyện này.');
    if (recipients.audience === 'company') {
      return fail('not_supported', 'Chỉ gọi được trong cuộc trò chuyện 1-1 hoặc nhóm.');
    }
    const invitees = [...new Set(recipients.userIds)].filter((id) => id.toLowerCase() !== principal.userId.toLowerCase());
    if (invitees.length === 0) return fail('invalid', 'Cuộc trò chuyện này không có ai để gọi.');
    if (1 + invitees.length > this.maxParticipants) {
      return fail('too_many', `Cuộc gọi tối đa ${this.maxParticipants} người. Nhóm này quá đông để gọi trực tiếp.`);
    }

    const tenantId = principal.tenantId;
    const callId = randomUUID();
    const holdMs = this.ringTimeoutMs + 15_000;
    if ((await this.store.claimUser(tenantId, principal.userId, callId, holdMs)) !== null) {
      return fail('busy', 'Bạn đang trong một cuộc gọi khác.');
    }
    const participants: CallParticipant[] = [{ userId: principal.userId, status: 'joined' }];
    const ringing: string[] = [];
    for (const userId of invitees) {
      const other = await this.store.claimUser(tenantId, userId, callId, holdMs);
      participants.push({ userId, status: other === null ? 'invited' : 'busy' });
      if (other === null) ringing.push(userId);
    }
    if (ringing.length === 0) {
      await this.store.releaseUser(tenantId, principal.userId, callId);
      return fail('busy', invitees.length === 1 ? 'Người này đang trong một cuộc gọi khác.' : 'Mọi người đều đang bận.');
    }

    const call: CallState = {
      callId,
      conversationId,
      media,
      initiatorId: principal.userId,
      status: 'ringing',
      participants,
      maxParticipants: this.maxParticipants,
      startedAt: new Date(this.now()).toISOString(),
    };
    await this.store.create(tenantId, call, CALL_RECORD_TTL_MS);
    this.track(socketId, { tenantId, callId, userId: principal.userId });
    this.ringTimers.set(callId, this.schedule(() => void this.expire(tenantId, callId, emit), this.ringTimeoutMs));

    const incoming: CallIncoming = { call, ringTimeoutMs: this.ringTimeoutMs };
    await Promise.allSettled(ringing.map((userId) => emit.user(this.envelope(tenantId, userId, CALL_INCOMING_EVENT, incoming))));
    await this.broadcastState(tenantId, call, emit, ringing);
    return { ok: true, call };
  }

  async accept(principal: TenantUserPrincipal, socketId: string, raw: unknown, emit: CallEmitter): Promise<CallAck> {
    const callId = this.callIdOf(raw);
    if (!callId) return fail('invalid', 'Yêu cầu không hợp lệ.');
    const { tenantId, userId } = principal;
    if ((await this.store.claimUser(tenantId, userId, callId, CALL_HEARTBEAT_TTL_MS)) !== null) {
      return fail('busy', 'Bạn đang trong một cuộc gọi khác.');
    }
    const at = new Date(this.now()).toISOString();
    const outcome = await this.store.mutate(tenantId, callId, (call) => {
      if (!call) return { result: fail('not_found', 'Cuộc gọi không còn.') };
      if (call.status === 'ended') return { result: fail('ended', 'Cuộc gọi đã kết thúc.') };
      const status = statusOf(call, userId);
      if (status === undefined) return { result: fail('forbidden', 'Bạn không được mời vào cuộc gọi này.') };
      if (status !== 'invited' && status !== 'joined') return { result: fail('ended', 'Bạn đã rời cuộc gọi này.') };
      const next: CallState =
        status === 'joined'
          ? call
          : { ...withStatus(call, userId, 'joined'), status: 'active', answeredAt: call.answeredAt ?? at };
      const peers = next.participants.filter((p) => p.status === 'joined' && p.userId !== userId).map((p) => p.userId);
      return { next, result: { ok: true, call: next, peers } as CallAck };
    });
    if (!outcome.ok) {
      await this.store.releaseUser(tenantId, userId, callId);
      return outcome;
    }
    this.track(socketId, { tenantId, callId, userId });
    await this.broadcastState(tenantId, outcome.call, emit);
    return outcome;
  }

  async decline(principal: TenantUserPrincipal, raw: unknown, emit: CallEmitter): Promise<CallAck> {
    const callId = this.callIdOf(raw);
    if (!callId) return fail('invalid', 'Yêu cầu không hợp lệ.');
    const { tenantId, userId } = principal;
    const at = new Date(this.now()).toISOString();
    const outcome = await this.store.mutate(tenantId, callId, (call) => {
      if (!call) return { result: fail('not_found', 'Cuộc gọi không còn.') };
      const status = statusOf(call, userId);
      if (status === undefined) return { result: fail('forbidden', 'Bạn không được mời vào cuộc gọi này.') };
      if (call.status === 'ended' || status !== 'invited') return { result: { ok: true, call } as CallAck };
      const next = settle(withStatus(call, userId, 'declined'), at);
      return { next, result: { ok: true, call: next } as CallAck };
    });
    if (!outcome.ok) return outcome;
    await this.store.releaseUser(tenantId, userId, callId);
    await this.afterChange(tenantId, outcome.call, emit);
    return outcome;
  }

  /** Rời / kết thúc / huỷ cuộc gọi (người gọi bấm trong lúc đang đổ chuông là "huỷ" cho cả cuộc). */
  async end(principal: TenantUserPrincipal, raw: unknown, emit: CallEmitter): Promise<CallAck> {
    const callId = this.callIdOf(raw);
    if (!callId) return fail('invalid', 'Yêu cầu không hợp lệ.');
    return this.leave(principal.tenantId, principal.userId, callId, emit);
  }

  /** Nhịp tim: gia hạn dấu bận và trả trạng thái hiện tại để client biết cuộc gọi còn không. */
  async heartbeat(principal: TenantUserPrincipal, raw: unknown): Promise<CallAck> {
    const callId = this.callIdOf(raw);
    if (!callId) return fail('invalid', 'Yêu cầu không hợp lệ.');
    const call = await this.store.get(principal.tenantId, callId);
    if (!call) return fail('not_found', 'Cuộc gọi không còn.');
    const status = statusOf(call, principal.userId);
    if (status === undefined) return fail('forbidden', 'Bạn không thuộc cuộc gọi này.');
    if (call.status !== 'ended' && (status === 'joined' || status === 'invited')) {
      await this.store.refreshUser(principal.tenantId, principal.userId, callId, status === 'joined' ? CALL_HEARTBEAT_TTL_MS : this.ringTimeoutMs + 15_000);
    }
    return { ok: true, call };
  }

  /** Chuyển offer/answer/candidate tới một người đang tham gia cùng cuộc. */
  async signal(principal: TenantUserPrincipal, socketId: string, raw: unknown, emit: CallEmitter): Promise<CallAck> {
    const body = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
    const callId = parseUuid(body['callId']);
    const to = parseUuid(body['to']);
    const kind = body['kind'];
    if (!callId || !to || (kind !== 'offer' && kind !== 'answer' && kind !== 'candidate')) {
      return fail('invalid', 'Tín hiệu không hợp lệ.');
    }
    let sdp: string | undefined;
    let candidate: CallIceCandidate | undefined;
    if (kind === 'candidate') {
      candidate = parseCandidate(body['candidate']);
      if (!candidate) return fail('invalid', 'Tín hiệu không hợp lệ.');
    } else {
      const text = body['sdp'];
      if (typeof text !== 'string' || text.length === 0 || text.length > CALL_MAX_SDP_LENGTH || !text.startsWith('v=0')) {
        return fail('invalid', 'Tín hiệu không hợp lệ.');
      }
      sdp = text;
    }
    if (!this.allowSignal(socketId)) return fail('rate_limited', 'Gửi tín hiệu quá nhanh.');
    const call = await this.store.get(principal.tenantId, callId);
    if (!call) return fail('not_found', 'Cuộc gọi không còn.');
    if (call.status === 'ended') return fail('ended', 'Cuộc gọi đã kết thúc.');
    const from = principal.userId;
    if (to.toLowerCase() === from.toLowerCase() || statusOf(call, from) !== 'joined' || statusOf(call, to) !== 'joined') {
      return fail('forbidden', 'Không gửi được tín hiệu tới người này.');
    }
    const signal: CallSignal = { callId, from, kind, ...(sdp ? { sdp } : {}), ...(candidate ? { candidate } : {}) };
    await emit.user(this.envelope(principal.tenantId, to, CALL_SIGNAL_EVENT, signal));
    return { ok: true, call };
  }

  /** Socket ngắt: mọi cuộc gọi socket này đang tham gia coi như đã rời (đóng tab, mất mạng). */
  async forgetSocket(socketId: string, emit: CallEmitter): Promise<void> {
    const tracked = this.sockets.get(socketId);
    this.sockets.delete(socketId);
    this.signalLog.delete(socketId);
    if (!tracked) return;
    await Promise.allSettled(
      [...tracked.values()].map((entry) => this.leave(entry.tenantId, entry.userId, entry.callId, emit)),
    );
  }

  private async leave(tenantId: string, userId: string, callId: string, emit: CallEmitter): Promise<CallAck> {
    const at = new Date(this.now()).toISOString();
    const outcome = await this.store.mutate(tenantId, callId, (call) => {
      if (!call) return { result: fail('not_found', 'Cuộc gọi không còn.') };
      const status = statusOf(call, userId);
      if (status === undefined) return { result: fail('forbidden', 'Bạn không thuộc cuộc gọi này.') };
      if (call.status === 'ended' || (status !== 'joined' && status !== 'invited')) return { result: { ok: true, call } as CallAck };
      // Người gọi huỷ khi chưa ai nhận: kết thúc cả cuộc ("đã huỷ"). Còn lại: chỉ người đó rời.
      const next =
        call.status === 'ringing' && call.initiatorId === userId
          ? finish(call, 'cancelled', at)
          : settle(withStatus(call, userId, 'left'), at);
      return { next, result: { ok: true, call: next } as CallAck };
    });
    if (!outcome.ok) return outcome;
    await this.store.releaseUser(tenantId, userId, callId);
    this.untrack(callId, userId);
    await this.afterChange(tenantId, outcome.call, emit);
    return outcome;
  }

  /** Hết giờ chuông: người chưa trả lời thành "nhỡ"; chưa ai nhận thì cả cuộc kết thúc. */
  private async expire(tenantId: string, callId: string, emit: CallEmitter): Promise<void> {
    this.ringTimers.delete(callId);
    const at = new Date(this.now()).toISOString();
    try {
      const next = await this.store.mutate(tenantId, callId, (call) => {
        if (!call || call.status === 'ended' || countOf(call, 'invited') === 0) return { result: null };
        const missed: CallState = {
          ...call,
          participants: call.participants.map((p): CallParticipant => (p.status === 'invited' ? { userId: p.userId, status: 'missed' } : p)),
        };
        const settled = settle(missed, at);
        return { next: settled, result: settled };
      });
      if (next) await this.afterChange(tenantId, next, emit);
    } catch {
      // Hẹn giờ chạy ngoài luồng yêu cầu: lỗi (Valkey tạm lỗi) thì bỏ, dấu bận tự hết hạn.
    }
  }

  /** Gửi trạng thái mới tới mọi người trong cuộc; cuộc đã kết thúc thì dọn dấu bận và hẹn giờ. */
  private async afterChange(tenantId: string, call: CallState, emit: CallEmitter): Promise<void> {
    if (call.status === 'ended') {
      this.ringTimers.get(call.callId)?.();
      this.ringTimers.delete(call.callId);
      await Promise.allSettled(call.participants.map((p) => this.store.releaseUser(tenantId, p.userId, call.callId)));
      for (const p of call.participants) this.untrack(call.callId, p.userId);
      // Giữ bản ghi thêm ít phút để người đến muộn nhận "đã kết thúc" thay vì "không tìm thấy".
      await this.store
        .mutate(tenantId, call.callId, (current) => (current ? { next: current, result: undefined } : { result: undefined }), ENDED_RECORD_TTL_MS)
        .catch(() => undefined);
    }
    await this.broadcastState(tenantId, call, emit);
  }

  private async broadcastState(tenantId: string, call: CallState, emit: CallEmitter, except: readonly string[] = []): Promise<void> {
    // Mọi người trong cuộc đều nhận (kể cả người đã từ chối: các thiết bị khác của họ cần tắt chuông).
    const skip = new Set(except);
    await Promise.allSettled(
      call.participants
        .filter((p) => !skip.has(p.userId))
        .map((p) => emit.user(this.envelope(tenantId, p.userId, CALL_STATE_EVENT, call))),
    );
  }

  private envelope(tenantId: string, userId: string, event: RealtimeServerEvent, data: unknown): RealtimeEventEnvelope {
    return {
      id: randomUUID(),
      event,
      version: 1,
      tenantId,
      userId,
      // Tín hiệu tạm, không nằm trong chuỗi thông báo có thứ tự.
      sequence: 1,
      occurredAt: new Date(this.now()).toISOString(),
      data,
    };
  }

  private callIdOf(raw: unknown): string | undefined {
    return parseUuid((typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>)['callId'] : undefined));
  }

  private track(socketId: string, entry: Tracked): void {
    const map = this.sockets.get(socketId) ?? new Map<string, Tracked>();
    map.set(entry.callId, entry);
    this.sockets.set(socketId, map);
  }

  private untrack(callId: string, userId: string): void {
    for (const [socketId, map] of this.sockets) {
      const entry = map.get(callId);
      if (entry && entry.userId === userId) map.delete(callId);
      if (map.size === 0) this.sockets.delete(socketId);
    }
  }

  /** Tối đa 6 lần bấm gọi mỗi phút cho một người (chống rung chuông người khác liên tục). */
  private allowInvite(userId: string): boolean {
    const at = this.now();
    const recent = (this.inviteLog.get(userId) ?? []).filter((time) => at - time < 60_000);
    if (recent.length >= 6) {
      this.inviteLog.set(userId, recent);
      return false;
    }
    recent.push(at);
    if (this.inviteLog.size > 5_000) this.inviteLog.clear();
    this.inviteLog.set(userId, recent);
    return true;
  }

  /** Tối đa 400 tín hiệu mỗi 10 giây mỗi socket (một cuộc dựng kết nối chỉ vài chục tin). */
  private allowSignal(socketId: string): boolean {
    const at = this.now();
    const entry = this.signalLog.get(socketId);
    if (!entry || at - entry.windowStart >= 10_000) {
      this.signalLog.set(socketId, { windowStart: at, count: 1 });
      return true;
    }
    entry.count += 1;
    return entry.count <= 400;
  }
}
