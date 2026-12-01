/** Mốc nhắc trước (phút) và nhãn tiếng Việt. */

export const REMINDER_PRESETS: readonly number[] = [0, 5, 10, 15, 30, 60, 120, 1440, 2880, 10080];

export function reminderLabel(minutes: number): string {
  if (minutes <= 0) return 'Đúng giờ bắt đầu';
  if (minutes % 10080 === 0) return `Trước ${minutes / 10080} tuần`;
  if (minutes % 1440 === 0) return `Trước ${minutes / 1440} ngày`;
  if (minutes % 60 === 0) return `Trước ${minutes / 60} giờ`;
  return `Trước ${minutes} phút`;
}

/** Thứ trong tuần theo thứ tự hiển thị (Thứ 2 ... Chủ nhật) và giá trị của hợp đồng (0 = Chủ nhật). */
export const WEEKDAY_CHOICES: readonly { readonly value: number; readonly label: string; readonly full: string }[] = [
  { value: 1, label: 'T2', full: 'Thứ 2' },
  { value: 2, label: 'T3', full: 'Thứ 3' },
  { value: 3, label: 'T4', full: 'Thứ 4' },
  { value: 4, label: 'T5', full: 'Thứ 5' },
  { value: 5, label: 'T6', full: 'Thứ 6' },
  { value: 6, label: 'T7', full: 'Thứ 7' },
  { value: 0, label: 'CN', full: 'Chủ nhật' },
];

export const FREQUENCY_OPTIONS = [
  { value: 'NONE', label: 'Không lặp' },
  { value: 'DAILY', label: 'Hằng ngày' },
  { value: 'WEEKLY', label: 'Hằng tuần' },
  { value: 'MONTHLY', label: 'Hằng tháng' },
  { value: 'YEARLY', label: 'Hằng năm' },
] as const;

export const FREQUENCY_UNIT: Readonly<Record<string, string>> = { DAILY: 'ngày', WEEKLY: 'tuần', MONTHLY: 'tháng', YEARLY: 'năm' };
