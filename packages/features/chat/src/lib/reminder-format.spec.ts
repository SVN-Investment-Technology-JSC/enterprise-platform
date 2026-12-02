import type { ChatReminder } from '@enterprise-platform/contracts-chat';
import { defaultReminderTime, describeReminderTime, dueReminderCount, reminderFormProblem, reminderState, reminderTitleFromMessage, sortReminders } from './reminder-format';

const NOW = new Date(2026, 11, 2, 10, 0, 0);
const at = (days: number, hour: number, minute = 0) => new Date(2026, 11, 2 + days, hour, minute).toISOString();
const reminder = (over: Partial<ChatReminder>): ChatReminder => ({
  id: 'r', conversationId: 'c', messageId: null, title: 't', remindAt: at(0, 12), repeat: 'NONE', audience: 'SELF',
  createdBy: 'u', createdByName: 'An', done: false, fired: false, canManage: true, ...over,
});

describe('reminder-format', () => {
  it('trạng thái: hoàn thành, đã đến giờ (đã nhắc hoặc quá giờ), chưa đến giờ', () => {
    expect(reminderState(reminder({ done: true }), NOW)).toBe('done');
    expect(reminderState(reminder({ fired: true }), NOW)).toBe('due');
    expect(reminderState(reminder({ remindAt: at(0, 9) }), NOW)).toBe('due');
    expect(reminderState(reminder({ remindAt: at(0, 12) }), NOW)).toBe('upcoming');
  });

  it('mô tả giờ: hôm nay, ngày mai, hôm qua, ngày khác', () => {
    expect(describeReminderTime(at(0, 14, 30), NOW)).toBe('Hôm nay 14:30');
    expect(describeReminderTime(at(1, 8), NOW)).toBe('Ngày mai 08:00');
    expect(describeReminderTime(at(-1, 9), NOW)).toBe('Hôm qua 09:00');
    expect(describeReminderTime(at(5, 9), NOW)).toBe('07/12/2026 09:00');
  });

  it('đếm nhắc đã đến giờ chưa hoàn thành; sắp chưa hoàn thành trước, theo giờ', () => {
    const list = [reminder({ id: 'a', done: true }), reminder({ id: 'b', remindAt: at(0, 9) }), reminder({ id: 'c', remindAt: at(0, 11) })];
    expect(dueReminderCount(list, NOW)).toBe(1);
    expect(sortReminders(list).map((r) => r.id)).toEqual(['b', 'c', 'a']);
  });

  it('giờ gợi ý là một giờ nữa, bội số 5 phút; kiểm lỗi nhập', () => {
    const suggested = new Date(defaultReminderTime(new Date(2026, 11, 2, 10, 3))).getTime();
    expect(suggested).toBe(new Date(2026, 11, 2, 11, 5).getTime());
    expect(reminderFormProblem({ title: ' ', remindAt: at(0, 12), repeat: 'NONE' }, NOW)).toMatch(/nội dung/);
    expect(reminderFormProblem({ title: 'x', remindAt: '', repeat: 'NONE' }, NOW)).toMatch(/ngày và giờ/);
    expect(reminderFormProblem({ title: 'x', remindAt: at(0, 9), repeat: 'NONE' }, NOW)).toMatch(/tương lai/);
    expect(reminderFormProblem({ title: 'x', remindAt: at(0, 9), repeat: 'DAILY' }, NOW)).toBeNull();
    expect(reminderTitleFromMessage('a\n  b'.padEnd(200, 'c'), 10)).toHaveLength(10);
  });
});
