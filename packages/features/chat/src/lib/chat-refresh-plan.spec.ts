import { CORE_CHAT_CHANGES } from '@enterprise-platform/contracts-chat';
import {
  MAX_SINGLE_REFRESHES,
  RECONNECT_JITTER_MS,
  REFRESH_MAX_WAIT_MS,
  coalesceRefresh,
  planListRefresh,
  reconnectDelay,
  refreshDelay,
  shouldRefreshOnVisible,
} from './chat-refresh-plan';

describe('planListRefresh', () => {
  it('chính mình đọc ở thiết bị khác: làm mới đúng cuộc đó (số chưa đọc đồng bộ web, app, trợ lý)', () => {
    expect(planListRefresh('read', true, true)).toBe('conversation');
    expect(planListRefresh('read', false, true)).toBe('none');
    expect(planListRefresh('read', true, false)).toBe('none');
  });

  it('đã đọc, đã nhận, cảm xúc không làm đổi danh sách: không làm mới gì', () => {
    for (const change of ['read', 'delivered', 'reaction.changed']) {
      expect(planListRefresh(change, true)).toBe('none');
      expect(planListRefresh(change, false)).toBe('none');
    }
  });

  it('tin mới chỉ làm mới đúng cuộc đó, kể cả cuộc chưa có trong danh sách (cuộc mới hoặc đang ẩn có tin mới)', () => {
    expect(planListRefresh('message.created', true)).toBe('conversation');
    expect(planListRefresh('message.created', false)).toBe('conversation');
  });

  it('sửa, thu hồi, đổi tên/thành viên: làm mới đúng cuộc nếu đã có trong danh sách, chưa có (có thể đang ẩn) thì tải cả danh sách', () => {
    for (const change of ['message.edited', 'message.deleted', 'conversation.updated', 'members.changed']) {
      expect(planListRefresh(change, true)).toBe('conversation');
      expect(planListRefresh(change, false)).toBe('full');
    }
  });

  it('tuỳ chọn riêng đổi và loại lạ: tải cả danh sách', () => {
    expect(planListRefresh('prefs.changed', true)).toBe('full');
    expect(planListRefresh('something.new', true)).toBe('full');
  });

  it('mọi loại tín hiệu của hợp đồng đều có kế hoạch rõ ràng (thêm loại mới phải cân nhắc ở đây)', () => {
    const plans = new Set(CORE_CHAT_CHANGES.map((change) => planListRefresh(change, true)));
    expect([...plans].sort()).toEqual(['conversation', 'full', 'none']);
  });
});

describe('coalesceRefresh', () => {
  it('không có gì thì không làm; ít cuộc thì làm riêng từng cuộc; có yêu cầu cả danh sách hoặc quá nhiều cuộc thì tải cả danh sách', () => {
    expect(coalesceRefresh({ full: false, conversationIds: new Set() })).toEqual({ kind: 'none' });
    expect(coalesceRefresh({ full: false, conversationIds: new Set(['a', 'b']) })).toEqual({ kind: 'conversations', ids: ['a', 'b'] });
    expect(coalesceRefresh({ full: true, conversationIds: new Set(['a']) })).toEqual({ kind: 'full' });
    const many = new Set(Array.from({ length: MAX_SINGLE_REFRESHES + 1 }, (_, index) => `c${index}`));
    expect(coalesceRefresh({ full: false, conversationIds: many })).toEqual({ kind: 'full' });
  });
});

describe('thời điểm tải lại', () => {
  it('rải đều khi có lại kết nối trong khoảng [0, RECONNECT_JITTER_MS)', () => {
    expect(reconnectDelay(() => 0)).toBe(0);
    expect(reconnectDelay(() => 0.5)).toBe(RECONNECT_JITTER_MS / 2);
    expect(reconnectDelay(() => 0.9999)).toBeLessThan(RECONNECT_JITTER_MS);
  });

  it('tab hiện lại chỉ tải lại khi lần tải gần nhất đã cũ', () => {
    expect(shouldRefreshOnVisible(1_000, 1_000 + 5_000)).toBe(false);
    expect(shouldRefreshOnVisible(1_000, 1_000 + 30_000)).toBe(true);
    expect(shouldRefreshOnVisible(0, 100_000)).toBe(true);
  });
});

describe('refreshDelay (debounce có trần chờ)', () => {
  it('đợt mới (chưa có tín hiệu đang chờ) dùng nguyên độ trễ debounce', () => {
    expect(refreshDelay(300, 0, 10_000)).toBe(300);
  });

  it('tin tới dồn dập: càng gần trần chờ thì độ trễ càng ngắn, tới trần thì làm mới ngay', () => {
    expect(refreshDelay(300, 10_000, 10_500)).toBe(300);
    expect(refreshDelay(300, 10_000, 11_900)).toBe(100);
    expect(refreshDelay(300, 10_000, 10_000 + REFRESH_MAX_WAIT_MS)).toBe(0);
    expect(refreshDelay(300, 10_000, 20_000)).toBe(0);
  });
});
