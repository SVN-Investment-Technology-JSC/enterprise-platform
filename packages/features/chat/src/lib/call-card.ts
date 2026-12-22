/**
 * Thẻ cuộc gọi trong khung tin nhắn (như Zalo): máy chủ ghi MỘT tin loại `call` vào hội thoại khi cuộc gọi kết thúc. Phần thuần ở đây:
 * đọc dung sai dữ liệu của tin, tính kết quả THEO GÓC NHÌN NGƯỜI XEM, chữ hiển thị và thời lượng. Không phụ thuộc React.
 *
 * Hợp đồng (call-history-contract, bản đổi hướng 2026-12-05): tin có `kind: 'call'` và `call: { callId, media, mode, initiatorId, startedAt,
 * answeredAt, endedAt, durationSeconds, endReason, participants: [{ userId, status }] }`, `body` là chữ dự phòng. Kiểu khai báo dung sai phía web
 * (thiếu trường thì bỏ qua / suy ra); thiếu hẳn dữ liệu `call` thì tin hiện như tin chữ bằng `body`.
 */

export type CallCardMedia = 'audio' | 'video';

export interface CallCardParticipant {
  readonly userId: string;
  /** invited | joined | declined | missed | left | busy (trạng thái cuối). */
  readonly status: string;
}

export interface CallCard {
  readonly callId: string | null;
  readonly media: CallCardMedia;
  readonly mode: 'pair' | 'room';
  readonly initiatorId: string;
  readonly startedAt: string | null;
  readonly answeredAt: string | null;
  readonly endedAt: string | null;
  readonly durationSeconds: number;
  /** hangup | cancelled | declined | timeout | busy | host_ended | join_timeout (có thể vắng). */
  readonly endReason: string | null;
  readonly participants: readonly CallCardParticipant[];
}

/** Kết quả theo người xem. `failed`: đã nhận máy nhưng hai bên không nối được tiếng ("Không kết nối được"). */
export type CallOutcome = 'answered' | 'cancelled' | 'missed' | 'declined' | 'busy' | 'failed';

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): string | null => (typeof value === 'string' && value.length > 0 ? value : null);
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

function seconds(raw: unknown, answeredAt: string | null, endedAt: string | null): number {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) return Math.floor(raw);
  if (answeredAt && endedAt) {
    const span = (Date.parse(endedAt) - Date.parse(answeredAt)) / 1000;
    if (Number.isFinite(span) && span > 0) return Math.floor(span);
  }
  return 0;
}

/** Đọc dữ liệu cuộc gọi từ trường `call` (tin hoặc xem trước). `null` nếu thiếu/sai dạng tới mức không dựng được thẻ. */
export function parseCallCard(raw: unknown, fallbackInitiator?: string): CallCard | null {
  if (!isObject(raw)) return null;
  const media = raw['media'] === 'video' ? 'video' : raw['media'] === 'audio' ? 'audio' : null;
  const initiatorId = text(raw['initiatorId']) ?? fallbackInitiator ?? null;
  if (!media || !initiatorId) return null;
  const answeredAt = text(raw['answeredAt']);
  const endedAt = text(raw['endedAt']);
  const participants = Array.isArray(raw['participants'])
    ? raw['participants'].flatMap((entry): CallCardParticipant[] => {
        if (!isObject(entry)) return [];
        const userId = text(entry['userId']);
        return userId ? [{ userId, status: text(entry['status']) ?? 'invited' }] : [];
      })
    : [];
  return {
    callId: text(raw['callId']),
    media,
    mode: raw['mode'] === 'room' ? 'room' : 'pair',
    initiatorId,
    startedAt: text(raw['startedAt']),
    answeredAt,
    endedAt,
    durationSeconds: seconds(raw['durationSeconds'], answeredAt, endedAt),
    endReason: text(raw['endReason']),
    participants,
  };
}

/** Tin (hoặc xem trước) là tin cuộc gọi khi `kind === 'call'` và có dữ liệu `call` dựng được thẻ. */
export function readCallCard(message: { readonly kind: string; readonly senderId: string; readonly call?: unknown }): CallCard | null {
  if (message.kind !== 'call') return null;
  return parseCallCard(message.call, message.senderId);
}

const JOINED = new Set(['joined', 'left']);

/** Kết quả của cuộc gọi theo góc nhìn của `me`. */
export function callOutcome(card: CallCard, me: string): CallOutcome {
  const others = card.participants.filter((p) => !same(p.userId, card.initiatorId));
  if (card.endReason === 'join_timeout') {
    // Người đã ở trong cuộc (người gọi, người đã bấm nghe) thấy "Không kết nối được"; người chưa nghe máy (cuộc nhóm) vẫn theo trạng thái của mình.
    const mine = card.participants.find((p) => same(p.userId, me))?.status;
    if (same(card.initiatorId, me) || mine === undefined || JOINED.has(mine)) return 'failed';
  }
  if (same(card.initiatorId, me)) {
    if (card.answeredAt || others.some((p) => JOINED.has(p.status))) return 'answered';
    if (card.endReason === 'cancelled') return 'cancelled';
    if (others.length > 0 && others.every((p) => p.status === 'busy')) return 'busy';
    if (card.endReason === 'busy' && others.length === 0) return 'busy';
    if (others.length > 0 && others.every((p) => p.status === 'declined')) return 'declined';
    if (others.length === 0 && card.endReason === 'declined') return 'declined';
    return 'missed';
  }
  const mine = card.participants.find((p) => same(p.userId, me))?.status;
  if (mine === undefined) return card.answeredAt ? 'answered' : 'missed';
  if (JOINED.has(mine)) return 'answered';
  if (mine === 'declined') return 'declined';
  return 'missed';
}

/** "X phút Y giây": dưới một phút chỉ giây, tròn phút bỏ giây, từ một giờ thì "H giờ M phút". */
export function callDurationText(totalSeconds: number): string {
  const total = Math.max(0, Math.floor(Number.isFinite(totalSeconds) ? totalSeconds : 0));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hours > 0) return minutes > 0 ? `${hours} giờ ${minutes} phút` : `${hours} giờ`;
  if (minutes > 0) return secs > 0 ? `${minutes} phút ${secs} giây` : `${minutes} phút`;
  return `${secs} giây`;
}

export type CallCardIcon = 'video' | 'audio' | 'missed' | 'declined';

export interface CallCardText {
  readonly title: string;
  readonly subtitle: string;
  /** Cuộc nhỡ của người nhận: tiêu đề nhấn đỏ nhẹ. */
  readonly missed: boolean;
  readonly icon: CallCardIcon;
  readonly outcome: CallOutcome;
}

const kindWord = (media: CallCardMedia) => (media === 'video' ? 'video' : 'thoại');

/**
 * Chữ của thẻ theo góc nhìn người xem. `group`: cuộc gọi nhóm (hội thoại nhóm hoặc phòng họp), thêm chữ "nhóm".
 * Người gọi: "Cuộc gọi video đi" + thời lượng | "Bạn đã hủy" | "Không trả lời" | "Người nhận đã từ chối" | "Người nhận đang bận".
 * Người nhận: "Cuộc gọi video đến" + thời lượng | "Cuộc gọi nhỡ" | "Bạn đã từ chối".
 */
export function callCardText(card: CallCard, me: string, group = card.mode === 'room'): CallCardText {
  const outcome = callOutcome(card, me);
  const outgoing = same(card.initiatorId, me);
  const kind = `${kindWord(card.media)}${group ? ' nhóm' : ''}`;
  const plain = `Cuộc gọi ${kind}`;
  const icon: CallCardIcon = card.media === 'video' ? 'video' : 'audio';
  const base = { outcome, missed: false, icon };
  switch (outcome) {
    case 'answered':
      return { ...base, title: `Cuộc gọi ${kind} ${outgoing ? 'đi' : 'đến'}`, subtitle: callDurationText(card.durationSeconds) };
    case 'cancelled':
      return { ...base, title: 'Bạn đã hủy', subtitle: plain };
    case 'busy':
      return { ...base, title: 'Người nhận đang bận', subtitle: plain, icon: 'declined' };
    case 'declined':
      return { ...base, title: outgoing ? 'Người nhận đã từ chối' : 'Bạn đã từ chối', subtitle: plain, icon: 'declined' };
    case 'missed':
      return outgoing
        ? { ...base, title: 'Không trả lời', subtitle: plain, icon: 'missed' }
        : { ...base, title: 'Cuộc gọi nhỡ', subtitle: plain, missed: true, icon: 'missed' };
    case 'failed':
      return { ...base, title: 'Không kết nối được', subtitle: plain, icon: 'missed' };
  }
}

/** Dòng cuối ở danh sách hội thoại: "Cuộc gọi video" / "Cuộc gọi thoại", cuộc nhỡ của người nhận là "Cuộc gọi nhỡ". */
export function callPreviewText(card: CallCard, me: string): string {
  const outcome = callOutcome(card, me);
  if (outcome === 'missed' && !same(card.initiatorId, me)) return 'Cuộc gọi nhỡ';
  if (outcome === 'failed') return 'Cuộc gọi không kết nối được';
  return `Cuộc gọi ${kindWord(card.media)}`;
}
