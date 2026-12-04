import type { ChatReminder } from '@enterprise-platform/contracts-chat';
import { defaultReminderTime, describeReminderTime, dueReminderCount, reminderFormProblem, reminderState, reminderTitleFromMessage, sortReminders, taskPromptFromMessage } from './reminder-format';

const NOW = new Date(2026, 11, 2, 10, 0, 0);
const at = (days: number, hour: number, minute = 0) => new Date(2026, 11, 2 + days, hour, minute).toISOString();
const reminder = (over: Partial<ChatReminder>): ChatReminder => ({
  id: 'r', conversationId: 'c', messageId: null, title: 't', remindAt: at(0, 12), repeat: 'NONE', audience: 'SELF',
  createdBy: 'u', createdByName: 'An', done: false, fired: false, canManage: true, ...over,
});

describe('taskPromptFromMessage', () => {
  const prompt = (body: string) => taskPromptFromMessage({ body, createdAt: '2026-12-04T02:00:00Z' }, 'An', 'Trạm bơm');

  it('ghi người gửi, giờ Việt Nam và dự án', () => {
    expect(prompt('Gửi "bản vẽ"')).toBe(`Tạo công việc từ tin nhắn của An, gửi lúc 09:00 04/12/2026: "Gửi 'bản vẽ'". Dự án: Trạm bơm`);
  });

  it('che số tài khoản, số giấy tờ; giữ số điện thoại', () => {
    expect(prompt('STK0123456789012, STK 0071 0012 34567, CCCD 001 201 012345, TK 0071000123 MB, tài khoản 1903.5678.9012')).toContain(
      '"STK[số], STK [số], CCCD [số], TK [số] MB, tài khoản [số]"',
    );
    for (const body of [
      'Gọi 0912345678 hoặc 0912 345 678', 'Gọi anh Nam 0912345678 8h sáng mai', 'Gọi 0912345678 0987654321', 'Phòng 1203 0912345678',
      'Nộp hồ sơ TK cơ sở trước 20.12.2026',
    ])
      expect(prompt(body)).toContain(`"${body}"`);
  });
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
