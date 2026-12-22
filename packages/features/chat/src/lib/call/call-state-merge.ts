import type { CallParticipantStatus, CallState } from '@enterprise-platform/contracts-realtime';

/**
 * Giữ trạng thái cuộc gọi đúng khi lỡ gói `call.state` qua socket (socket vừa nối lại, trang vừa ra khỏi nền, đổi mạng...). Máy chủ là nguồn
 * sự thật nhưng "đã nhận" chỉ đi qua socket: lỡ một gói là người gọi kẹt "Đang gọi..." và nhạc chờ kêu mãi dù bên kia đã bắt máy. Hai lưới an toàn:
 * 1. {@link callStateAdvances}: trạng thái máy chủ trả trong nhịp tim có MỚI hơn bản đang giữ không (chỉ áp khi tiến, gói cũ không đè gói mới).
 * 2. {@link callAnsweredByMedia}: người được mời đã có mặt trong phòng LiveKit (nghe/nói được rồi) thì coi như đã bắt máy ngay, như Zalo.
 * Bản Dart tương ứng: `lib/features/call/domain/call_state_merge.dart` của app mobile.
 */

/** Gọi đi chưa ai bắt máy: hỏi lại máy chủ dày cỡ này thay vì nhịp tim thường. */
export const CALL_ANSWER_POLL_MS = 3_000;

function rank(status: CallParticipantStatus | undefined): number {
  if (status === undefined) return -1;
  if (status === 'invited') return 0;
  if (status === 'joined') return 1;
  return 2;
}

function statusOf(call: CallState, userId: string): CallParticipantStatus | undefined {
  return call.participants.find((p) => p.userId === userId)?.status;
}

/**
 * `server` (cùng cuộc) có thông tin mới hơn `local` không: kết thúc, có người bắt máy, hai bên vừa có tiếng (`connectedAt`), hay có người tiến lên mà không ai
 * lùi lại.
 */
export function callStateAdvances(local: CallState, server: CallState): boolean {
  if (local.callId !== server.callId || local.status === 'ended') return false;
  if (server.status === 'ended') return true;
  let forward = (!local.answeredAt && Boolean(server.answeredAt)) || (!local.connectedAt && Boolean(server.connectedAt));
  for (const p of server.participants) {
    const before = rank(statusOf(local, p.userId));
    const after = rank(p.status);
    if (after < before) return false;
    if (after > before) forward = true;
  }
  // Người có ở bản đang giữ mà máy chủ không có: bản máy chủ cũ hơn (danh sách chỉ thêm, không bớt).
  if (local.participants.some((p) => statusOf(server, p.userId) === undefined)) return false;
  return forward;
}

/**
 * Cuộc chưa ai bắt máy mà một người đang được mời đã vào phòng (`present` = identity những người khác đang có mặt): trả bản đã "bắt máy" (người đó
 * `joined`, cuộc `active`, `answeredAt` = `now`) để tắt nhạc chờ và bắt đầu tính giờ ngay; không thì `null`. Họp bằng link không có "bắt máy".
 */
export function callAnsweredByMedia(call: CallState, present: Iterable<string>, me: string, now: number): CallState | null {
  if (call.status === 'ended' || call.meeting || call.answeredAt) return null;
  const here = new Set([...present].filter((identity) => identity !== me));
  if (here.size === 0) return null;
  let changed = false;
  const participants = call.participants.map((p) => {
    if (p.status !== 'invited' || !here.has(p.userId)) return p;
    changed = true;
    return { ...p, status: 'joined' as const };
  });
  if (!changed) return null;
  return { ...call, status: 'active', participants, answeredAt: new Date(now).toISOString() };
}

/** Đang gọi đi mà chưa ai bắt máy (cần hỏi lại máy chủ dày hơn nhịp tim thường). */
export function callAwaitingAnswer(call: CallState | null | undefined): boolean {
  return Boolean(call && call.status !== 'ended' && !call.meeting && !call.answeredAt);
}
