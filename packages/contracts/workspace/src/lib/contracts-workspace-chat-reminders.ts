/**
 * Nhắc hẹn trong trao đổi của CÔNG VIỆC và trao đổi CHUNG CỦA DỰ ÁN (kiểu Zalo "Tạo nhắc hẹn"). Cùng hình dạng với nhắc hẹn
 * của chat nội bộ (`contracts-chat-reminders`) để giao diện dùng chung một bộ điều hợp; hợp đồng riêng vì module Workspace
 * không được phụ thuộc hợp đồng chat. Thời điểm là ISO 8601 UTC; lặp lại tính theo giờ Việt Nam (UTC+7, không có giờ mùa hè).
 */

export const WORKSPACE_CHAT_REMINDER_REPEATS = ['NONE', 'DAILY', 'WEEKLY', 'MONTHLY'] as const;
export type WorkspaceChatReminderRepeat = (typeof WORKSPACE_CHAT_REMINDER_REPEATS)[number];

/** `SELF` chỉ người tạo nhận; `ALL` mọi thành viên dự án chứa công việc/dự án đó. */
export const WORKSPACE_CHAT_REMINDER_AUDIENCES = ['SELF', 'ALL'] as const;
export type WorkspaceChatReminderAudience = (typeof WORKSPACE_CHAT_REMINDER_AUDIENCES)[number];

export const WORKSPACE_CHAT_REMINDER_TITLE_MAX = 200;
/** Mỗi công việc/dự án có tối đa chừng này nhắc hẹn chưa hoàn thành. */
export const WORKSPACE_CHAT_REMINDER_MAX_OPEN = 100;

/** Sự kiện outbox khi nhắc hẹn đến giờ; notification-worker tạo thông báo chuông từ đây. Không đổi tên sau khi đã phát. */
export const WORKSPACE_CHAT_REMINDER_DUE_EVENT = 'workspace.chat.reminder.due';

export interface WorkspaceChatReminderDuePayload {
  readonly reminderId: string;
  readonly entityType: 'work_item' | 'project';
  readonly entityId: string;
  readonly projectId: string;
  /** Mã và tên công việc (hoặc mã dự án) để người nhận biết nhắc ở đâu. */
  readonly entityLabel: string;
  readonly messageId: string | null;
  readonly title: string;
  /** Giờ hẹn của lần nhắc này (ISO UTC). */
  readonly scheduledFor: string;
  readonly repeat: WorkspaceChatReminderRepeat;
  readonly actorUserId: string;
  readonly actorName: string;
  readonly recipientUserIds: readonly string[];
  /** Mở thẳng cuộc trò chuyện trong khung chat (tab "Dự án & Công việc"). */
  readonly deepLink: string;
}

/** Cùng hình dạng với `ChatReminder` của chat nội bộ (`conversationId` ở đây là id công việc hoặc dự án). */
export interface WorkspaceChatReminder {
  readonly id: string;
  readonly conversationId: string;
  readonly messageId: string | null;
  readonly title: string;
  /** Giờ hẹn (lần tới nếu có lặp). */
  readonly remindAt: string;
  readonly repeat: WorkspaceChatReminderRepeat;
  readonly audience: WorkspaceChatReminderAudience;
  readonly createdBy: string;
  readonly createdByName: string;
  readonly done: boolean;
  readonly fired: boolean;
  /** Người đang xem được sửa, xoá, đổi thông báo của nhắc này (người tạo, hoặc người quản lý dự án). */
  readonly canManage: boolean;
}

export interface WorkspaceChatReminderList {
  readonly reminders: readonly WorkspaceChatReminder[];
}

export interface CreateWorkspaceChatReminderRequest {
  readonly title: string;
  readonly remindAt: string;
  readonly repeat?: WorkspaceChatReminderRepeat;
  readonly audience?: WorkspaceChatReminderAudience;
  readonly messageId?: string | null;
}

/** Chỉ gửi trường cần đổi. Đổi giờ hoặc lặp thì nhắc được đặt lại (chưa đến giờ). `done` mọi thành viên đánh dấu được. */
export interface UpdateWorkspaceChatReminderRequest {
  readonly title?: string;
  readonly remindAt?: string;
  readonly repeat?: WorkspaceChatReminderRepeat;
  readonly audience?: WorkspaceChatReminderAudience;
  readonly done?: boolean;
}

export function isWorkspaceChatReminderRepeat(value: unknown): value is WorkspaceChatReminderRepeat {
  return typeof value === 'string' && (WORKSPACE_CHAT_REMINDER_REPEATS as readonly string[]).includes(value);
}

export function isWorkspaceChatReminderAudience(value: unknown): value is WorkspaceChatReminderAudience {
  return typeof value === 'string' && (WORKSPACE_CHAT_REMINDER_AUDIENCES as readonly string[]).includes(value);
}

const VN_OFFSET_MS = 7 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Một lần lặp của `from` sau `n` kỳ, tính theo lịch Việt Nam. Tháng ngắn hơn thì lấy ngày cuối tháng. */
function shifted(from: Date, repeat: Exclude<WorkspaceChatReminderRepeat, 'NONE'>, n: number): Date {
  if (repeat === 'DAILY') return new Date(from.getTime() + n * DAY_MS);
  if (repeat === 'WEEKLY') return new Date(from.getTime() + n * 7 * DAY_MS);
  const local = new Date(from.getTime() + VN_OFFSET_MS);
  const day = local.getUTCDate();
  const target = new Date(
    Date.UTC(local.getUTCFullYear(), local.getUTCMonth() + n, 1, local.getUTCHours(), local.getUTCMinutes(), local.getUTCSeconds(), local.getUTCMilliseconds()),
  );
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(day, lastDay));
  return new Date(target.getTime() - VN_OFFSET_MS);
}

/**
 * Lần nhắc kế tiếp NGAY SAU `after` của một nhắc lặp có giờ gốc `anchor` (giờ gốc luôn là mốc, nên "ngày 31 hằng tháng" rơi
 * vào ngày cuối của tháng ngắn rồi trở lại 31). Nhắc không lặp thì không có lần kế (trả null).
 */
export function nextWorkspaceChatReminderOccurrence(
  anchor: Date,
  repeat: WorkspaceChatReminderRepeat,
  after: Date,
): Date | null {
  if (repeat === 'NONE') return null;
  if (anchor.getTime() > after.getTime()) return anchor;
  const span = after.getTime() - anchor.getTime();
  let n =
    repeat === 'DAILY' ? Math.floor(span / DAY_MS) : repeat === 'WEEKLY' ? Math.floor(span / (7 * DAY_MS)) : Math.floor(span / (28 * DAY_MS));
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

/** Đường dẫn mở cuộc trò chuyện của công việc (hoặc dự án) trong khung chat, từ thông báo nhắc hẹn. */
export function workspaceChatReminderLink(entityId: string): string {
  return `/dashboard#chat/work/${encodeURIComponent(entityId)}`;
}
