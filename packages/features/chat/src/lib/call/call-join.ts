import type { CallClientStage, CallState, CallTokenResponse } from '@enterprise-platform/contracts-realtime';
import type { CallParticipantView, CallRoom, JoinMedia, JoinOptions } from './call-room';

/**
 * Phần DÙNG CHUNG của việc vào phòng LiveKit và nhận biết "đã có tiếng" cho mọi đường gọi: cuộc gọi nội bộ (`CallController`) và cuộc gọi với khách ERP
 * Connect (cổng khách, khung đối tác qua cầu nối tài khoản ERP). Cùng thời hạn, cùng số lần thử, cùng mốc đo đạc, để gọi khách tốt y như gọi nội bộ.
 */

/**
 * Nối phòng LiveKit: thử tối đa chừng này lần, mỗi lần chờ tối đa thời gian tương ứng (thẻ mới từ lần 2), nghỉ ngắn giữa các lần. Lần nối đầu hỏng (vd. sự cố
 * 4ce70054: hỏng rồi 18 giây sau mới nối được) thì thử lại ngay, không bỏ cuộc gọi.
 */
export const JOIN_ATTEMPT_TIMEOUTS_MS = [10_000, 12_000, 15_000] as const;
export const JOIN_RETRY_BACKOFF_MS = [0, 500, 1_500] as const;
/** Mất phòng giữa cuộc (mất mạng, đổi mạng): cố vào lại trong chừng này, không cúp sớm (máy chủ cũng chờ 30 giây khi socket rớt). */
export const REJOIN_WINDOW_MS = 45_000;
export const REJOIN_DELAYS_MS = [1_000, 2_000, 3_000, 5_000, 8_000, 10_000] as const;
/** Người kia đã vào phòng nhưng KHÔNG phát micro (micro hỏng / bị chặn): sau chừng này vẫn coi là đã kết nối (họ nghe được mình). */
export const NO_MIC_GRACE_MS = 3_000;
/** Cuộc 1-1 đã nhận máy mà chừng này vẫn chưa có tiếng: báo "Không kết nối được" (kèm Gọi lại) thay vì để im lặng mãi. */
export const CONNECT_GIVEUP_MS = 30_000;

/** Cuộc 1-1 (không phải họp, chưa thành phòng nhiều người): áp hẹn bỏ cuộc, đo micro/tiếng, "Đang chờ tiếng…". */
export function isPairCall(call: CallState): boolean {
  return !call.meeting && call.mode === 'pair' && call.participants.filter((p) => p.status === 'joined' || p.status === 'invited').length <= 2;
}

/** Máy chủ nói cuộc gọi này đang ở thiết bị khác của chính mình (`answered_elsewhere`, HTTP 409): thôi, không vào phòng, KHÔNG gửi `end`. */
export const ANSWERED_ELSEWHERE_TEXT = 'Bạn đã nhận cuộc gọi này ở một thiết bị khác.';

export function answeredElsewhere(error: unknown): boolean {
  const detail = error as { status?: unknown; code?: unknown } | null;
  return detail?.code === 'answered_elsewhere' || detail?.status === 409;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Chờ `ms`, hoặc sớm hơn nếu trình duyệt báo có mạng lại (`online`). */
export function sleepUntilOnline(ms: number): Promise<void> {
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

export function withTimeout<T>(work: Promise<T>, ms: number, message: string): Promise<T> {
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

export const errorText = (error: unknown) => String((error as { message?: unknown } | null)?.message ?? error ?? '').slice(0, 120);

export type JoinOutcome =
  | { readonly result: 'connected' }
  /** Cuộc gọi đã thôi trong lúc nối (máy chủ kết thúc, người dùng cúp, trang đóng). */
  | { readonly result: 'stale' }
  /** Cuộc gọi đang ở thiết bị khác của chính mình (409): không vào, không gửi `end`. */
  | { readonly result: 'elsewhere' }
  | { readonly result: 'failed'; readonly message: string };

export interface JoinCallRoomOptions {
  readonly callId: string;
  readonly media: JoinMedia;
  readonly options?: JoinOptions;
  /** Thẻ có sẵn (nhận máy / gọi đi bằng REST trả kèm thẻ): lần đầu dùng luôn, các lần sau xin thẻ mới. */
  readonly ready?: CallTokenResponse;
  readonly attempts: number;
  /** Vòng vào lại giữa cuộc: hỏng hẳn thì ghi `connect_retry` (người gọi tự ghi lúc thật sự bỏ cuộc), không ghi `connect_failed`. */
  readonly quiet?: boolean;
  readonly token: (callId: string) => Promise<CallTokenResponse>;
  /** Tạo phòng mới và đặt làm phòng hiện tại (phòng cũ bị bỏ). */
  readonly createRoom: () => CallRoom;
  /** `room` vẫn là phòng hiện tại (chưa bị thay / chưa đóng trang). */
  readonly isCurrent: (room: CallRoom) => boolean;
  /** Bỏ một phòng hỏng (kể cả đang nối dở) để nó không tự nối tiếp ngầm. */
  readonly discard: (room: CallRoom) => void;
  readonly stale: () => boolean;
  readonly mark: (stage: CallClientStage, detail?: string) => void;
  /** Báo lần thử hiện tại (1, 2, 3...) để giao diện hiện "Mạng chậm, đang thử kết nối lại (lần 2/3)…". */
  readonly onAttempt?: (attempt: number) => void;
}

/**
 * Nối phòng LiveKit, tối đa `attempts` lần: lần đầu dùng thẻ có sẵn, các lần sau xin thẻ mới; mỗi lần chờ tối đa {@link JOIN_ATTEMPT_TIMEOUTS_MS}, nghỉ
 * {@link JOIN_RETRY_BACKOFF_MS} giữa các lần. Ghi mốc đo đạc từng lần (`token_ok`, `room_connecting`, `room_connected`, `connect_retry`, `connect_failed`).
 */
export async function joinCallRoom(o: JoinCallRoomOptions): Promise<JoinOutcome> {
  let token = o.ready;
  let reason = '';
  let message = 'Không nối được tới máy chủ cuộc gọi. Kiểm tra mạng rồi gọi lại.';
  for (let attempt = 1; attempt <= o.attempts; attempt += 1) {
    if (o.stale()) return { result: 'stale' };
    o.onAttempt?.(attempt);
    if (attempt > 1) {
      o.mark('connect_retry', `${attempt}/${o.attempts} ${reason}`.trim());
      const backoff = JOIN_RETRY_BACKOFF_MS[Math.min(attempt - 1, JOIN_RETRY_BACKOFF_MS.length - 1)] ?? 0;
      if (backoff > 0) await sleep(backoff);
      if (o.stale()) return { result: 'stale' };
    }
    if (!token || attempt > 1) {
      try {
        token = await o.token(o.callId);
      } catch (error) {
        // Cuộc gọi đang ở thiết bị khác của mình: thử lại vô ích, và vào phòng sẽ đá thiết bị kia ra.
        if (answeredElsewhere(error)) return { result: 'elsewhere' };
        reason = `token:${errorText(error)}`;
        message = (error as Error)?.message || 'Không vào được phòng cuộc gọi.';
        token = undefined;
        continue;
      }
    }
    if (o.stale()) return { result: 'stale' };
    o.mark('token_ok');
    const room = o.createRoom();
    o.mark('room_connecting', attempt > 1 ? `lần ${attempt}` : undefined);
    const timeout = JOIN_ATTEMPT_TIMEOUTS_MS[Math.min(attempt - 1, JOIN_ATTEMPT_TIMEOUTS_MS.length - 1)] ?? JOIN_ATTEMPT_TIMEOUTS_MS[0];
    try {
      await withTimeout(room.connect(token.url, token.token, o.media, o.options), timeout, `quá ${Math.round(timeout / 1000)} giây`);
    } catch (error) {
      reason = `room:${errorText(error)}`;
      message = 'Không nối được tới máy chủ cuộc gọi. Kiểm tra mạng rồi gọi lại.';
      o.discard(room);
      continue;
    }
    if (!o.isCurrent(room)) return { result: 'stale' };
    o.mark('room_connected', attempt > 1 ? `lần ${attempt}` : undefined);
    return { result: 'connected' };
  }
  if (o.quiet) o.mark('connect_retry', reason);
  else o.mark('connect_failed', reason);
  return { result: 'failed', message };
}

/**
 * Hai bên đã có tiếng chưa, theo phòng của máy này (để đếm thời lượng, hẹn bỏ cuộc, báo máy chủ `remote_audio`): nhận được luồng micro của người khác (chắc
 * chắn nhất), hoặc người khác ở trong phòng mà KHÔNG phát micro quá {@link NO_MIC_GRACE_MS} (micro của họ hỏng/bị chặn, nhưng họ vẫn nghe được mình). Phòng
 * không báo thông tin micro (phòng giả cũ) thì có mặt là đủ. `seenAt`: lần đầu thấy từng người khác (cập nhật tại chỗ).
 * - `heard`: đã nhận được luồng tiếng của người khác (mốc `remote_audio` `heard`).
 * - `talkFrom`: mốc "có tiếng" nếu đã có; `noMic` = theo nhánh không micro (mốc `remote_audio` `no_mic`).
 * - `recheckInMs`: hỏi lại sau chừng này (đang chờ đủ {@link NO_MIC_GRACE_MS}).
 */
export function remoteTalkStart(
  participants: readonly CallParticipantView[],
  seenAt: Map<string, number>,
  now: number,
): { readonly heard: boolean; readonly talkFrom: number | null; readonly noMic: boolean; readonly recheckInMs: number | null } {
  const remotes = participants.filter((participant) => !participant.isLocal);
  for (const participant of remotes) if (!seenAt.has(participant.identity)) seenAt.set(participant.identity, now);
  const heard = remotes.some((participant) => participant.audioReceived === true);
  if (remotes.length === 0) return { heard, talkFrom: null, noMic: false, recheckInMs: null };
  const legacy = remotes.some((participant) => participant.audioPublished === undefined && participant.audioReceived === undefined);
  if (heard || legacy) return { heard, talkFrom: now, noMic: false, recheckInMs: null };
  const silentSince = remotes.filter((participant) => participant.audioPublished === false).map((participant) => seenAt.get(participant.identity) ?? now);
  const firstSilent = silentSince.length > 0 ? Math.min(...silentSince) : null;
  if (firstSilent !== null && now - firstSilent >= NO_MIC_GRACE_MS) return { heard, talkFrom: firstSilent, noMic: true, recheckInMs: null };
  return { heard, talkFrom: null, noMic: false, recheckInMs: firstSilent !== null ? NO_MIC_GRACE_MS - (now - firstSilent) + 50 : null };
}
