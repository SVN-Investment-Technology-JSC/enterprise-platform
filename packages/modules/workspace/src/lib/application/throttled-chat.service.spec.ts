import { SendThrottle, ThrottledChatService } from './throttled-chat.service.js';
import type { WorkspaceActor } from './workspace.application.js';

const actor = (userId: string): WorkspaceActor => ({
  tenantId: 't1',
  userId,
  displayName: 'Người dùng',
  isTenantAdmin: false,
  canManage: false,
  canWriteTasks: true,
  canWriteDocuments: true,
  canDeleteDocuments: true,
});

describe('SendThrottle (giới hạn tần suất gửi tin ở trao đổi công việc)', () => {
  it('cho tối đa `limit` tin trong một cửa sổ, tin thứ limit+1 bị 429 tiếng Việt', () => {
    let now = 1_000;
    const throttle = new SendThrottle(() => now, 10_000, 3);
    for (let index = 0; index < 3; index += 1) throttle.hit('t1', 'U1');
    expect(() => throttle.hit('t1', 'u1')).toThrow(/gửi tin quá nhanh/);
    try {
      throttle.hit('t1', 'u1');
    } catch (error) {
      expect(error).toMatchObject({ statusCode: 429, code: 'CHAT_RATE_LIMIT' });
    }
    // Hết cửa sổ thì đếm lại từ đầu.
    now += 10_000;
    expect(() => throttle.hit('t1', 'u1')).not.toThrow();
  });

  it('đếm riêng từng người và từng doanh nghiệp', () => {
    const throttle = new SendThrottle(() => 0, 10_000, 1);
    throttle.hit('t1', 'u1');
    expect(() => throttle.hit('t1', 'u2')).not.toThrow();
    expect(() => throttle.hit('t2', 'u1')).not.toThrow();
    expect(() => throttle.hit('t1', 'u1')).toThrow();
  });

  it('mặc định 60 tin trong 10 giây như chat nội bộ', () => {
    const throttle = new SendThrottle(() => 0);
    for (let index = 0; index < 60; index += 1) throttle.hit('t', 'u');
    expect(() => throttle.hit('t', 'u')).toThrow(/quá nhanh/);
  });
});

describe('ThrottledChatService', () => {
  const store = { workItem: { findById: async () => undefined }, chat: {} } as never;
  const projects = {} as never;

  it('gửi tin và trả lời đều bị đếm; quá ngưỡng thì từ chối trước khi chạm vào kho dữ liệu', async () => {
    const service = new ThrottledChatService(store, projects, new SendThrottle(() => 0, 10_000, 1));
    // Lần đầu qua giới hạn rồi mới lỗi vì công việc không tồn tại.
    await expect(service.send(actor('u1'), { entityType: 'work_item', entityId: 'w1', body: 'a' })).rejects.toMatchObject({ code: 'WORK_ITEM_NOT_FOUND' });
    await expect(service.send(actor('u1'), { entityType: 'work_item', entityId: 'w1', body: 'b' })).rejects.toMatchObject({ code: 'CHAT_RATE_LIMIT', statusCode: 429 });
    await expect(service.reply(actor('u1'), 'm1', { body: 'c' })).rejects.toMatchObject({ code: 'CHAT_RATE_LIMIT' });
    // Người khác không bị ảnh hưởng.
    await expect(service.send(actor('u2'), { entityType: 'work_item', entityId: 'w1', body: 'a' })).rejects.toMatchObject({ code: 'WORK_ITEM_NOT_FOUND' });
  });
});
