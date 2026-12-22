/** Bước dùng chung của các kịch bản (gọi tới lúc nghe được, đo người kia biết kết thúc, đọc thẻ cuộc gọi...). */
import type { Device } from '../browser';
import type { FakeUser } from '../core-fake';
import { sleep, type ScenarioContext } from '../framework';

export { sleep };

export interface Connected {
  readonly callId: string;
  readonly startAt: number;
  readonly ringAt: number | null;
  readonly acceptAt: number;
  readonly audioAt: number | null;
  readonly missing: readonly string[];
}

/** Gọi 1-1 tới lúc hai bên nghe được nhau (hoặc hết hạn). Ném lỗi nếu người gọi không tạo được cuộc gọi. */
export async function connectPair(
  ctx: ScenarioContext,
  caller: Device,
  callee: Device,
  conversationId: string,
  options: { readonly media?: 'audio' | 'video'; readonly audioTimeoutMs?: number } = {},
): Promise<Connected> {
  const media = options.media ?? 'audio';
  const ring = await ctx.ring({ caller, callees: [callee], conversationId, media });
  if (!ring.callId) throw new Error(`Người gọi không tạo được cuộc gọi: ${JSON.stringify(ring.callerState)}`);
  const ringAt = ring.ringAt.get(callee) ?? null;
  if (ringAt === null) throw new Error(`${callee.label} không đổ chuông cuộc gọi ${ring.callId}`);
  const acceptAt = await callee.accept(media === 'video' ? { preview: true, camera: true } : {});
  const audio = await ctx.hearEachOther([caller, callee], acceptAt, options.audioTimeoutMs ?? 10_000);
  return { callId: ring.callId, startAt: ring.startAt, ringAt, acceptAt, audioAt: audio.at, missing: audio.missing };
}

/** Thời điểm A thấy cuộc gọi "đã nhận" (trạng thái active) kể từ `since`. */
export async function answeredSeenAt(device: Device, since: number, timeoutMs = 5_000): Promise<number | null> {
  await device.waitState('(s) => s.call && (s.call.status === "active" || s.call.answeredAt) || s.phase === "ended"', timeoutMs);
  return (await device.events(since)).find((event) => event.type === 'snap:call' && (event['status'] === 'active' || event['answeredAt']))?.t ?? null;
}

/** Mốc thiết bị hết chuông (hộp cuộc gọi đến biến mất) kể từ `since`. */
export async function ringStoppedAt(device: Device, callId: string, since: number, timeoutMs: number): Promise<number | null> {
  const ok = await device.waitState('(s, id) => !s.incoming || s.incoming.callId !== id', timeoutMs, callId);
  if (!ok) return null;
  return (await device.events(since)).find((event) => event.type === 'snap:incoming' && event['callId'] !== callId)?.t ?? null;
}

/** Đưa các thiết bị về rảnh (như người dùng bấm "Đóng" ở màn kết thúc) để nhận cuộc gọi kế tiếp. */
export async function dismiss(...devices: Device[]): Promise<void> {
  for (const device of devices) await device.dismissEnded().catch(() => undefined);
}

/** Đếm sự kiện trong trang thiết bị (kể từ `since`). */
export async function countEvents(device: Device, type: string, since: number, match: Record<string, unknown> = {}): Promise<number> {
  return (await device.events(since)).filter((event) => event.type === type && Object.entries(match).every(([key, value]) => event[key] === value)).length;
}

/** Chữ thẻ cuộc gọi cho người xem (ghi vào quan sát). */
export function noteCard(ctx: ScenarioContext, callId: string, viewers: readonly FakeUser[]): ReturnType<ScenarioContext['card']> {
  const card = ctx.card(callId, viewers);
  if (card) {
    ctx.note(
      `Thẻ cuộc gọi: endReason=${card.meta.endReason}, answeredAt=${card.meta.answeredAt ?? 'không'}, ${card.meta.durationSeconds} s, người: ${card.meta.participants.map((p) => `${p.status}`).join('/')}; hiển thị: ${Object.entries(card.texts)
        .map(([who, text]) => `${who.replace(/^Robot [^-]+-[^-]+(-[^-]+)*-/, '')}: "${text}"`)
        .join('; ')}`,
    );
  } else {
    ctx.note('Không có thẻ cuộc gọi (core.call.ended) cho cuộc này.');
  }
  return card;
}

/** Gói push huỷ chuông (FCM) gửi cho một người trong cuộc gọi. */
export function cancelPushes(ctx: ScenarioContext, callId: string, userId: string): { reason: string; handledBy?: string }[] {
  return ctx
    .published(callId, 'core.call.push.cancelled')
    .filter((event) => (event.payload.recipientUserIds ?? []).includes(userId))
    .map((event) => ({ reason: event.payload.reason, ...(event.payload.handledBy ? { handledBy: event.payload.handledBy } : {}) }));
}

/** Tóm tắt các sự kiện của thiết bị trong khoảng thời gian (làm bằng chứng). */
export async function timeline(device: Device, since: number, types: readonly string[] = []): Promise<string> {
  const events = await device.events(since);
  return `${device.label}: ${events
    .filter((event) => types.length === 0 || types.some((type) => event.type.startsWith(type)))
    .map((event) => {
      const { t, type, ...rest } = event;
      const fields = Object.entries(rest)
        .filter(([, value]) => value !== null && value !== undefined)
        .map(([key, value]) => `${key}=${typeof value === 'string' ? value.slice(0, 60) : JSON.stringify(value)}`)
        .join(' ');
      return `+${t - since}ms ${type}${fields ? ` ${fields}` : ''}`;
    })
    .join(' | ')}`;
}

/** Gọi `fn` sau `ms` (để tạo đua có chủ đích). */
export async function after<T>(ms: number, fn: () => Promise<T>): Promise<T> {
  if (ms > 0) await sleep(ms);
  return fn();
}
