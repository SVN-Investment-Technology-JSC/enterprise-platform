import type { ActivityStatus } from '@enterprise-platform/contracts-crm';

/** Phạm vi hiện danh sách: theo khách, theo cơ hội, hoặc việc được giao cho một người. */
export interface ActivityScope {
  readonly customerId?: string;
  readonly opportunityId?: string;
  readonly assigneeUserId?: string;
}

/** Khoá nhớ độ rộng cột: bảng hoạt động trong hồ sơ khách, trong dự án và trang Hoạt động là ba bảng khác nhau. */
export function activityTableId(scope: ActivityScope): string {
  if (scope.opportunityId) return 'crm.opportunity.activities';
  if (scope.customerId) return 'crm.customer.activities';
  return 'crm.activities';
}

export type DuePreset = 'today' | 'tomorrow' | 'nextWeek';

export const DUE_PRESET_LABELS: Readonly<Record<DuePreset, string>> = {
  today: 'Hôm nay 17:00',
  tomorrow: 'Sáng mai 9:00',
  nextWeek: 'Tuần sau',
};

/** Hạn nhanh theo giờ máy người dùng, trả ISO như ô chọn ngày giờ: hôm nay 17:00, sáng mai 9:00, 9:00 bảy ngày sau. */
export function dueAtPreset(preset: DuePreset, now: Date = new Date()): string {
  const date = new Date(now.getTime());
  if (preset === 'today') {
    date.setHours(17, 0, 0, 0);
  } else {
    date.setDate(date.getDate() + (preset === 'tomorrow' ? 1 : 7));
    date.setHours(9, 0, 0, 0);
  }
  return date.toISOString();
}

/** Sau 17:00 thì "Hôm nay 17:00" đã qua, không gợi ý nữa. */
export function availableDuePresets(now: Date = new Date()): DuePreset[] {
  const presets: DuePreset[] = ['today', 'tomorrow', 'nextWeek'];
  return now.getHours() >= 17 ? presets.filter((preset) => preset !== 'today') : presets;
}

/** Chip lọc trạng thái: "Tất cả" là chuỗi rỗng (không gửi `status`). */
export type ActivityStatusFilter = ActivityStatus | '';

/** Câu cho bảng trống: lọc không ra khác với chưa có hoạt động nào. */
export function activityEmptyTitle(status: ActivityStatusFilter, filteredByPerson: boolean): string {
  if (status === 'OPEN') return filteredByPerson ? 'Người này không còn việc đang mở' : 'Không còn hoạt động đang mở';
  if (status === 'DONE') return 'Chưa có hoạt động hoàn tất';
  if (status === 'CANCELLED') return 'Không có hoạt động đã huỷ';
  return filteredByPerson ? 'Người này chưa có hoạt động nào' : 'Chưa có hoạt động nào';
}
