import type { ConnectCallCardMeta } from '@enterprise-platform/contracts-realtime';
import { connectCallCardText } from './connect-call-card';

const base: ConnectCallCardMeta = {
  callId: 'c',
  media: 'audio',
  mode: 'pair',
  initiatorId: 'x',
  startedAt: '2026-12-18T01:00:00.000Z',
  answeredAt: null,
  endedAt: '2026-12-18T01:00:45.000Z',
  durationSeconds: 0,
  endReason: 'timeout',
  participants: [],
  callerType: 'customer',
  staffName: null,
};

describe('Chữ thẻ cuộc gọi Connect theo phía người xem', () => {
  it('khách gọi, nhân viên Lan nghe 3 phút 12 giây', () => {
    const meta = { ...base, answeredAt: '2026-12-18T01:00:03.000Z', durationSeconds: 192, endReason: 'hangup' as const, staffName: 'Lan' };
    expect(connectCallCardText(meta, 'customer')).toMatchObject({ title: 'Cuộc gọi thoại đi', detail: '3 phút 12 giây', tone: 'normal' });
    expect(connectCallCardText(meta, 'staff')).toMatchObject({ title: 'Cuộc gọi thoại đến', detail: '3 phút 12 giây · Lan' });
  });

  it('khách gọi không ai nghe: khách "Không trả lời" (kể cả khi nhân viên từ chối), nhân viên "Cuộc gọi nhỡ"', () => {
    expect(connectCallCardText(base, 'customer').title).toBe('Không trả lời');
    expect(connectCallCardText({ ...base, endReason: 'declined' }, 'customer').title).toBe('Không trả lời');
    expect(connectCallCardText(base, 'staff')).toMatchObject({ title: 'Cuộc gọi nhỡ', tone: 'missed' });
    expect(connectCallCardText({ ...base, endReason: 'cancelled' }, 'staff').title).toBe('Cuộc gọi nhỡ');
  });

  it('nhận máy mà không nối được tiếng (failed): cả hai phía "Không kết nối được", không phải "0 giây"', () => {
    const failed = { ...base, answeredAt: '2026-12-18T01:00:09.000Z', endReason: 'join_timeout' as const, staffName: 'Lan' };
    expect(connectCallCardText(failed, 'customer')).toMatchObject({ title: 'Không kết nối được', detail: 'Cuộc gọi thoại', direction: 'out' });
    expect(connectCallCardText(failed, 'staff')).toMatchObject({ title: 'Không kết nối được', detail: 'Cuộc gọi thoại · Lan', direction: 'in' });
  });

  it('nhân viên gọi video: khách nhỡ / khách từ chối / khách bận', () => {
    const staffCall = { ...base, media: 'video' as const, callerType: 'staff' as const, staffName: 'Lan' };
    expect(connectCallCardText(staffCall, 'customer')).toMatchObject({ title: 'Cuộc gọi nhỡ', detail: 'Cuộc gọi video', tone: 'missed' });
    expect(connectCallCardText({ ...staffCall, endReason: 'declined' }, 'customer').title).toBe('Bạn đã từ chối');
    expect(connectCallCardText({ ...staffCall, endReason: 'declined' }, 'staff').title).toBe('Khách đã từ chối');
    expect(connectCallCardText({ ...staffCall, endReason: 'busy' }, 'staff').title).toBe('Khách đang bận');
    expect(connectCallCardText({ ...staffCall, endReason: 'cancelled' }, 'staff').title).toBe('Bạn đã hủy');
  });

  it('cuộc gọi nhóm: "Cuộc gọi nhóm · n người" khi có người nghe, "Cuộc gọi nhóm nhỡ" khi không ai nghe', () => {
    const group = { ...base, mode: 'room' as const, group: true, callerType: 'staff' as const, joinedCount: 4, answeredAt: '2026-12-18T01:00:03.000Z', durationSeconds: 312, endReason: 'hangup' as const };
    expect(connectCallCardText(group, 'customer')).toMatchObject({ title: 'Cuộc gọi nhóm · 4 người', detail: 'Cuộc gọi thoại · 5 phút 12 giây', tone: 'normal' });
    expect(connectCallCardText(group, 'staff').title).toBe('Cuộc gọi nhóm · 4 người');
    const missed = { ...group, answeredAt: null, durationSeconds: 0, endReason: 'timeout' as const };
    expect(connectCallCardText(missed, 'customer')).toMatchObject({ title: 'Cuộc gọi nhóm nhỡ', tone: 'missed' });
    expect(connectCallCardText(missed, 'staff')).toMatchObject({ title: 'Không ai trả lời', detail: 'Cuộc gọi nhóm thoại' });
  });

  it('thẻ 1-1 cũ (không có group/mode room) giữ nguyên chữ', () => {
    expect(connectCallCardText({ ...base, joinedCount: 2 }, 'staff').title).toBe('Cuộc gọi nhỡ');
  });
});

describe('thẻ cuộc gọi và lịch sử họp luôn giao diện sáng như phần còn lại của ERP', () => {
  it('không có khối @media (prefers-color-scheme: dark): máy để chế độ tối thì thẻ không đổi màu riêng', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { readFileSync } = require('node:fs') as typeof import('node:fs');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { join } = require('node:path') as typeof import('node:path');
    for (const file of [join(__dirname, 'connect-call-card.module.css'), join(__dirname, '../meetings/meetings.module.css')]) {
      expect(readFileSync(file, 'utf8')).not.toMatch(/prefers-color-scheme/);
    }
  });
});
