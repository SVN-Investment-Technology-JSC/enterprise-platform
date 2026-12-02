/**
 * Nhắc hẹn trong chat (kiểu Zalo): tạo ngay trong hội thoại, đến giờ thì người nhận được thông báo. Hợp đồng riêng
 * để không đụng `contracts-chat.ts`. Thời điểm là ISO 8601 UTC; lặp lại tính theo giờ Việt Nam (UTC+7, không có giờ
 * mùa hè) nên "hằng ngày lúc 08:00" luôn là 08:00 ở Việt Nam.
 */

export const CHAT_REMINDER_REPEATS = ['NONE', 'DAILY', 'WEEKLY', 'MONTHLY'] as const;
export type ChatReminderRepeat = (typeof CHAT_REMINDER_REPEATS)[number];

export const CHAT_REMINDER_REPEAT_LABEL: Readonly<Record<ChatReminderRepeat, string>> = {
  NONE: 'Không lặp lại',
  DAILY: 'Hằng ngày',
  WEEKLY: 'Hằng tuần',
  MONTHLY: 'Hằng tháng',
};

/** `SELF` chỉ người tạo nhận; `ALL` mọi người đang ở trong hội thoại (chat công việc: người liên quan tới công việc). */
export const CHAT_REMINDER_AUDIENCES = ['SELF', 'ALL'] as const;
export type ChatReminderAudience = (typeof CHAT_REMINDER_AUDIENCES)[number];

export const CHAT_REMINDER_TITLE_MAX = 200;
/** Mỗi hội thoại có tối đa chừng này nhắc hẹn chưa hoàn thành, để không ai làm đầy bảng. */
export const CHAT_REMINDER_MAX_OPEN_PER_CONVERSATION = 100;

/** Sự kiện outbox khi nhắc hẹn đến giờ; notification-worker tạo thông báo từ đây. Không đổi tên sau khi đã phát. */
export const CORE_CHAT_REMINDER_DUE_EVENT = 'core.chat.reminder.due';

export interface CoreChatReminderDuePayload {
  readonly reminderId: string;
  readonly conversationId: string;
  readonly messageId: string | null;
  readonly title: string;
  /** Giờ hẹn của lần nhắc này (ISO UTC). */
  readonly scheduledFor: string;
  readonly repeat: ChatReminderRepeat;
  readonly actorUserId: string;
  readonly actorName: string;
  /** Tên nhóm; cuộc 1-1 không có tên chung nên để trống. */
  readonly conversationTitle: string | null;
  readonly recipientUserIds: readonly string[];
  readonly deepLink: string;
}

export interface ChatReminder {
  readonly id: string;
  readonly conversationId: string;
  /** Tin được nhắc (khi tạo từ "Nhắc về tin này"). */
  readonly messageId: string | null;
  readonly title: string;
  /** Giờ hẹn (lần tới nếu có lặp). */
  readonly remindAt: string;
  readonly repeat: ChatReminderRepeat;
  readonly audience: ChatReminderAudience;
  readonly createdBy: string;
  readonly createdByName: string;
  /** Đã đánh dấu hoàn thành. */
  readonly done: boolean;
  /** Đã đến giờ và đã gửi thông báo (nhắc không lặp thì đứng ở đây tới khi hoàn thành hoặc xoá). */
  readonly fired: boolean;
  /** Người đang xem được sửa, xoá, đổi thông báo của nhắc này (người tạo, hoặc chủ nhóm). */
  readonly canManage: boolean;
}

export interface ChatReminderList {
  readonly reminders: readonly ChatReminder[];
}

export interface CreateChatReminderRequest {
  readonly title: string;
  readonly remindAt: string;
  readonly repeat?: ChatReminderRepeat;
  readonly audience?: ChatReminderAudience;
  readonly messageId?: string | null;
}

/** Chỉ gửi trường cần đổi. Đổi giờ hoặc lặp thì nhắc được đặt lại (chưa đến giờ). `done` do mọi thành viên đánh dấu được. */
export interface UpdateChatReminderRequest {
  readonly title?: string;
  readonly remindAt?: string;
  readonly repeat?: ChatReminderRepeat;
  readonly audience?: ChatReminderAudience;
  readonly done?: boolean;
}

export function isChatReminderRepeat(value: unknown): value is ChatReminderRepeat {
  return typeof value === 'string' && (CHAT_REMINDER_REPEATS as readonly string[]).includes(value);
}

export function isChatReminderAudience(value: unknown): value is ChatReminderAudience {
  return typeof value === 'string' && (CHAT_REMINDER_AUDIENCES as readonly string[]).includes(value);
}

const VN_OFFSET_MS = 7 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Một lần lặp của `from` sau `n` kỳ, tính theo lịch Việt Nam. Tháng ngắn hơn thì lấy ngày cuối tháng. */
function shifted(from: Date, repeat: Exclude<ChatReminderRepeat, 'NONE'>, n: number): Date {
  if (repeat === 'DAILY') return new Date(from.getTime() + n * DAY_MS);
  if (repeat === 'WEEKLY') return new Date(from.getTime() + n * 7 * DAY_MS);
  const local = new Date(from.getTime() + VN_OFFSET_MS);
  const day = local.getUTCDate();
  const target = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth() + n, 1, local.getUTCHours(), local.getUTCMinutes(), local.getUTCSeconds(), local.getUTCMilliseconds()));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(day, lastDay));
  return new Date(target.getTime() - VN_OFFSET_MS);
}

/**
 * Lần nhắc kế tiếp NGAY SAU `after` của một nhắc lặp có giờ gốc `anchor` (giờ gốc luôn là mốc, nên "ngày 31 hằng tháng"
 * rơi vào ngày cuối của tháng ngắn rồi trở lại 31). Nhắc không lặp thì không có lần kế (trả null).
 */
export function nextChatReminderOccurrence(anchor: Date, repeat: ChatReminderRepeat, after: Date): Date | null {
  if (repeat === 'NONE') return null;
  if (anchor.getTime() > after.getTime()) return anchor;
  // Ước lượng số kỳ cần nhảy rồi chỉnh vài bước để không lặp từng kỳ khi nhắc đã quá hạn rất lâu.
  const span = after.getTime() - anchor.getTime();
  let n = repeat === 'DAILY' ? Math.floor(span / DAY_MS) : repeat === 'WEEKLY' ? Math.floor(span / (7 * DAY_MS)) : Math.floor(span / (28 * DAY_MS));
  let candidate = shifted(anchor, repeat, n);
  while (candidate.getTime() <= after.getTime()) {
    n += 1;
    candidate = shifted(anchor, repeat, n);
  }
  while (n > 0 && shifted(anchor, repeat, n - 1).getTime() > after.getTime()) {
    n -= 1;
    candidate = shifted(anchor, repeat, n);
  }
  return candidate;
}

/** Đường dẫn mở hội thoại (và tin nếu có) từ thông báo nhắc hẹn. */
export function chatReminderLink(conversationId: string, messageId?: string | null): string {
  const base = `/chat/${encodeURIComponent(conversationId)}`;
  return messageId ? `${base}?message=${encodeURIComponent(messageId)}` : base;
}
