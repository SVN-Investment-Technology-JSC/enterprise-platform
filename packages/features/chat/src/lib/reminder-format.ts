import { CHAT_REMINDER_REPEAT_LABEL, type ChatReminder } from '@enterprise-platform/contracts-chat';

/** Trạng thái hiển thị của một nhắc hẹn. */
export type ReminderState = 'done' | 'due' | 'upcoming';

/**
 * `done`: đã hoàn thành. `due`: đã đến giờ (đã nhắc, hoặc quá giờ mà chưa được hoàn thành). `upcoming`: chưa đến giờ.
 * Nhắc lặp đã nhắc xong lần này thì `remindAt` đã dời sang lần kế nên là `upcoming`.
 */
export function reminderState(reminder: Pick<ChatReminder, 'done' | 'fired' | 'remindAt'>, now: Date = new Date()): ReminderState {
  if (reminder.done) return 'done';
  if (reminder.fired || new Date(reminder.remindAt).getTime() <= now.getTime()) return 'due';
  return 'upcoming';
}

const pad = (value: number) => String(value).padStart(2, '0');

/** "dd/MM/yyyy HH:mm" theo giờ máy. */
export function formatReminderTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return `${pad(date.getDate())}/${pad(date.getMonth() + 1)}/${date.getFullYear()} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/** "Hôm nay 14:30", "Ngày mai 08:00", "Hôm qua 09:00", còn lại "dd/MM/yyyy HH:mm". */
export function describeReminderTime(iso: string, now: Date = new Date()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const days = Math.round((startOfDay(date) - startOfDay(now)) / 86_400_000);
  const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  if (days === 0) return `Hôm nay ${clock}`;
  if (days === 1) return `Ngày mai ${clock}`;
  if (days === -1) return `Hôm qua ${clock}`;
  return formatReminderTime(iso);
}

export function reminderRepeatLabel(repeat: ChatReminder['repeat']): string {
  return CHAT_REMINDER_REPEAT_LABEL[repeat];
}

/** Số nhắc chưa hoàn thành đã đến giờ (hiện làm huy hiệu trên nút ở header). */
export function dueReminderCount(reminders: readonly ChatReminder[], now: Date = new Date()): number {
  return reminders.filter((reminder) => reminderState(reminder, now) === 'due').length;
}

/** Chưa hoàn thành xếp trước (theo giờ hẹn), hoàn thành sau. Server đã sắp sẵn; hàm này giữ thứ tự đúng sau khi sửa tại chỗ. */
export function sortReminders(reminders: readonly ChatReminder[]): ChatReminder[] {
  return [...reminders].sort((a, b) => {
    if (a.done !== b.done) return a.done ? 1 : -1;
    return new Date(a.remindAt).getTime() - new Date(b.remindAt).getTime();
  });
}

/** Nội dung gợi ý khi tạo nhắc từ một tin: cắt gọn, bỏ xuống dòng. */
export function reminderTitleFromMessage(body: string, max = 120): string {
  const clean = body.replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

/** Số tài khoản (nhóm 1 là chữ đứng trước), số điện thoại (nhóm 2), rồi dãy số dài khác. */
const LONG_NUMBER =
  /((?:\bs?tk\b|tài khoản)\D{0,20})(?!\d{1,2}\.\d{1,2}\.\d{4}\b)\d(?:[ .]?\d){7,}|(\b0(?:\d{3} ?\d{3} ?\d{3}|\d{2} ?\d{3} ?\d{4})\b)|\d(?: ?(?!\b0\d{9}\b)\d){7,}/gi;

/** Che số tài khoản, giấy tờ trước khi gửi Trợ lý; số điện thoại giữ lại. */
export function maskLongNumbers(text: string): string {
  return text.replace(LONG_NUMBER, (_, account?: string, phone?: string) => phone ?? `${account ?? ''}[số]`);
}

/** Câu gửi Trợ lý để tạo việc từ một tin nhắn. Số tài khoản, giấy tờ được che; số điện thoại giữ lại. */
export function taskPromptFromMessage(message: { readonly body: string; readonly createdAt: string }, sender: string, project?: string): string {
  const sent = new Date(message.createdAt).toLocaleString('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh',
    hour: '2-digit',
    minute: '2-digit',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
  const body = maskLongNumbers(message.body.slice(0, 2000).replace(/"/g, "'"));
  return `Tạo công việc từ tin nhắn của ${sender}, gửi lúc ${sent}: "${body}"${project ? `. Dự án: ${project}` : ''}`;
}

/** Giờ hẹn gợi ý khi tạo mới: một giờ nữa, làm tròn lên bội số 5 phút. */
export function defaultReminderTime(now: Date = new Date()): string {
  const step = 5 * 60_000;
  const target = now.getTime() + 60 * 60_000;
  return new Date(Math.ceil(target / step) * step).toISOString();
}

/** Lỗi nhập của hộp tạo/sửa (null là hợp lệ). Máy chủ kiểm lại; đây để báo ngay không cần đi một vòng. */
export function reminderFormProblem(
  input: { readonly title: string; readonly remindAt: string; readonly repeat: ChatReminder['repeat'] },
  now: Date = new Date(),
): string | null {
  if (!input.title.trim()) return 'Nhập nội dung nhắc hẹn.';
  if (!input.remindAt || Number.isNaN(new Date(input.remindAt).getTime())) return 'Chọn ngày và giờ hẹn.';
  if (input.repeat === 'NONE' && new Date(input.remindAt).getTime() <= now.getTime()) return 'Giờ hẹn phải ở tương lai.';
  return null;
}
