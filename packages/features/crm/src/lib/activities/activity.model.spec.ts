import { activityEmptyTitle, activityTableId, availableDuePresets, dueAtPreset } from './activity.model';

describe('activityTableId', () => {
  it('mỗi nơi dùng bảng hoạt động có khoá riêng', () => {
    expect(activityTableId({ opportunityId: 'o1', customerId: 'c1' })).toBe('crm.opportunity.activities');
    expect(activityTableId({ customerId: 'c1' })).toBe('crm.customer.activities');
    expect(activityTableId({})).toBe('crm.activities');
    expect(activityTableId({ assigneeUserId: 'u1' })).toBe('crm.activities');
  });
});

describe('dueAtPreset', () => {
  const now = new Date(2026, 10, 28, 10, 30, 15);

  it('hôm nay 17:00 theo giờ máy', () => {
    const due = new Date(dueAtPreset('today', now));
    expect([due.getFullYear(), due.getMonth(), due.getDate(), due.getHours(), due.getMinutes(), due.getSeconds()]).toEqual([2026, 10, 28, 17, 0, 0]);
  });

  it('sáng mai 9:00 và 9:00 tuần sau, kể cả qua tháng', () => {
    const tomorrow = new Date(dueAtPreset('tomorrow', now));
    expect([tomorrow.getMonth(), tomorrow.getDate(), tomorrow.getHours(), tomorrow.getMinutes()]).toEqual([10, 29, 9, 0]);
    const nextWeek = new Date(dueAtPreset('nextWeek', now));
    expect([nextWeek.getMonth(), nextWeek.getDate(), nextWeek.getHours()]).toEqual([11, 5, 9]);
  });

  it('không đổi đối tượng ngày truyền vào', () => {
    dueAtPreset('nextWeek', now);
    expect(now.getDate()).toBe(28);
  });
});

describe('availableDuePresets', () => {
  it('sau 17:00 thì bỏ gợi ý "Hôm nay"', () => {
    expect(availableDuePresets(new Date(2026, 0, 1, 9))).toEqual(['today', 'tomorrow', 'nextWeek']);
    expect(availableDuePresets(new Date(2026, 0, 1, 17, 5))).toEqual(['tomorrow', 'nextWeek']);
  });
});

describe('activityEmptyTitle', () => {
  it('nói đúng lý do bảng trống theo bộ lọc', () => {
    expect(activityEmptyTitle('', false)).toBe('Chưa có hoạt động nào');
    expect(activityEmptyTitle('', true)).toBe('Người này chưa có hoạt động nào');
    expect(activityEmptyTitle('OPEN', false)).toBe('Không còn hoạt động đang mở');
    expect(activityEmptyTitle('OPEN', true)).toBe('Người này không còn việc đang mở');
    expect(activityEmptyTitle('DONE', false)).toBe('Chưa có hoạt động hoàn tất');
    expect(activityEmptyTitle('CANCELLED', false)).toBe('Không có hoạt động đã huỷ');
  });
});
