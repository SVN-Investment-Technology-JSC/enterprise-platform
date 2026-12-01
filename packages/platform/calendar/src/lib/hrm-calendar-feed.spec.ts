import type { CalendarFeedSetting, CalendarFeedSource, HrmCalendarFeed } from '@enterprise-platform/contracts-calendar';
import { feedToItems, HttpHrmCalendarFeedClient, normalizeFeed, type FeedItemContext } from './hrm-calendar-feed.js';

const feed: HrmCalendarFeed = {
  leaves: [
    { requestId: 'l1', userId: 'a', fromDate: '2026-12-10', toDate: '2026-12-11', halfDay: false, leaveTypeName: 'Phép năm', paid: true },
    { requestId: 'l2', userId: 'b', fromDate: '2026-12-10', toDate: '2026-12-10', halfDay: true, leaveTypeName: null, paid: false },
  ],
  trips: [{ requestId: 't1', userId: 'a', fromDate: '2026-12-12', toDate: '2026-12-14', halfDay: false, destination: null, projectName: 'Dự án X' }],
  birthdays: [{ userId: 'a', date: '2026-12-20' }, { userId: 'zzz', date: '2026-12-21' }],
  holidays: [{ date: '2026-12-25', name: 'Giáng sinh', paid: true }],
};

function context(overrides: Partial<FeedItemContext> = {}, disabled: CalendarFeedSource[] = []): FeedItemContext {
  const settings = new Map<CalendarFeedSource, CalendarFeedSetting>(
    (['LEAVE', 'TRIP', 'BIRTHDAY', 'HOLIDAY'] as const).map((source) => [source, { source, enabled: !disabled.includes(source), color: `#00000${source.length}` }]),
  );
  return {
    settings,
    subjectUserIds: new Set(['a', 'b']),
    names: new Map([['a', 'An'], ['b', 'Bình']]),
    relationOf: (userId) => (userId === 'a' ? 'SELF' : 'OTHER'),
    ...overrides,
  };
}

describe('feedToItems', () => {
  it('tạo mục cả ngày theo giờ địa phương, có màu cấu hình', () => {
    const items = feedToItems(feed, context());
    const leave = items.find((i) => i.key === 'LEAVE:l1:a');
    expect(leave).toMatchObject({
      source: 'LEAVE',
      title: 'Phép năm',
      allDay: true,
      subjectUserId: 'a',
      subjectName: 'An',
      startAt: '2026-12-09T17:00:00.000Z',
      endAt: '2026-12-11T17:00:00.000Z',
      masked: false,
      link: '/modules/hrm/requests?request=l1',
    });
    expect(leave?.color).toBe('#000005');
    expect(items.find((i) => i.key === 'TRIP:t1:a')).toMatchObject({ title: 'Công tác: Dự án X', endAt: '2026-12-14T17:00:00.000Z' });
    expect(items.find((i) => i.key === 'BIRTHDAY:2026-12-20:a')).toMatchObject({ title: 'Sinh nhật An', link: null });
    expect(items.find((i) => i.key === 'HOLIDAY:2026-12-25')).toMatchObject({ title: 'Giáng sinh', subjectUserId: null, typeName: 'Nghỉ hưởng lương' });
  });

  it('bỏ người ngoài danh sách được xem; nửa ngày ghi chú; đơn của người khác mở ở màn Duyệt đơn', () => {
    const items = feedToItems(feed, context());
    expect(items.some((i) => i.subjectUserId === 'zzz')).toBe(false);
    const other = items.find((i) => i.key === 'LEAVE:l2:b');
    expect(other).toMatchObject({
      title: 'Nghỉ phép (nửa ngày)',
      link: '/modules/hrm/approvals?type=leave&request=l2',
    });
    expect(feedToItems(feed, context({ subjectUserIds: new Set(['a']) })).some((i) => i.key === 'LEAVE:l2:b')).toBe(false);
  });

  it('nguồn tắt hoặc không được yêu cầu thì không có', () => {
    expect(feedToItems(feed, context({}, ['LEAVE', 'HOLIDAY'])).map((i) => i.source)).toEqual(['TRIP', 'BIRTHDAY']);
    expect(feedToItems(feed, context({ sources: new Set(['HOLIDAY']) })).map((i) => i.source)).toEqual(['HOLIDAY']);
    expect(feedToItems(feed, context({ settings: new Map() }))).toEqual([]);
  });

  it('bỏ khoảng ngày sai', () => {
    const bad: HrmCalendarFeed = { ...feed, leaves: [{ ...(feed.leaves[0] as HrmCalendarFeed['leaves'][number]), fromDate: '2026-12-11', toDate: '2026-12-10' }, { ...(feed.leaves[0] as HrmCalendarFeed['leaves'][number]), requestId: 'x', fromDate: 'abc' }], trips: [], birthdays: [], holidays: [] };
    expect(feedToItems(bad, context())).toEqual([]);
  });
});

describe('normalizeFeed', () => {
  it('thiếu trường hoặc sai hình dạng thì coi là rỗng', () => {
    expect(normalizeFeed(undefined)).toEqual({ leaves: [], trips: [], birthdays: [], holidays: [] });
    expect(normalizeFeed({ leaves: 'x' as never, holidays: [{ date: '2026-01-01', name: 'Tết', paid: true }, { nope: true } as never] })).toEqual({
      leaves: [], trips: [], birthdays: [], holidays: [{ date: '2026-01-01', name: 'Tết', paid: true }],
    });
  });
});

describe('HttpHrmCalendarFeedClient', () => {
  const OLD_TOKEN = process.env['INTERNAL_SERVICE_TOKEN'];
  beforeEach(() => {
    process.env['INTERNAL_SERVICE_TOKEN'] = 'test-token';
  });
  afterEach(() => {
    if (OLD_TOKEN === undefined) delete process.env['INTERNAL_SERVICE_TOKEN'];
    else process.env['INTERNAL_SERVICE_TOKEN'] = OLD_TOKEN;
  });

  const response = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => body }) as Response;

  it('phạm vi trên 250 người thì chia lô, gộp kết quả và không nhân đôi ngày lễ', async () => {
    const sizes: number[] = [];
    const client = new HttpHrmCalendarFeedClient('http://hrm.test/api/hrm', 1000, (async (url: string) => {
      sizes.push(decodeURIComponent(url.split('userIds=')[1] ?? '').split(',').length);
      return response(200, { data: feed });
    }) as unknown as typeof fetch, () => undefined);
    const userIds = Array.from({ length: 600 }, (_, i) => `u${i}`);
    const result = await client.read('tenant-1', { from: '2026-12-01', to: '2026-12-31', userIds });
    expect(sizes).toEqual([250, 250, 100]);
    expect(result?.holidays).toHaveLength(1);
    expect(result?.leaves).toHaveLength(feed.leaves.length * 3);
  });

  it('gọi đúng route nội bộ với tenant và service token, nhận cả dạng bọc {data}', async () => {
    const calls: { url: string; headers: Record<string, string> }[] = [];
    const client = new HttpHrmCalendarFeedClient('http://hrm.test/api/hrm/', 1000, (async (url: string, init: RequestInit) => {
      calls.push({ url, headers: init.headers as Record<string, string> });
      return response(200, { data: feed });
    }) as unknown as typeof fetch, () => undefined);
    const result = await client.read('tenant-1', { from: '2026-12-01', to: '2026-12-31', userIds: ['u1', 'u2'] });
    expect(result?.holidays).toHaveLength(1);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('http://hrm.test/api/hrm/v1/internal/calendar/feed?from=2026-12-01&to=2026-12-31&userIds=u1%2Cu2');
    expect(calls[0]?.headers).toEqual({ 'x-tenant-id': 'tenant-1', 'x-service-token': 'test-token' });
    const bare = new HttpHrmCalendarFeedClient('http://hrm.test', 1000, (async () => response(200, feed)) as unknown as typeof fetch, () => undefined);
    expect((await bare.read('t', { from: 'a', to: 'b', userIds: [] }))?.leaves).toHaveLength(2);
  });

  it('lỗi HTTP, mạng, quá hạn hoặc thiếu token đều trả null và không ném', async () => {
    const warnings: string[] = [];
    const warn = (message: string) => warnings.push(message);
    const query = { from: '2026-12-01', to: '2026-12-31', userIds: ['u1'] };
    expect(await new HttpHrmCalendarFeedClient('http://x', 1000, (async () => response(503, {})) as unknown as typeof fetch, warn).read('t', query)).toBeNull();
    expect(await new HttpHrmCalendarFeedClient('http://x', 1000, (async () => { throw new Error('ECONNREFUSED'); }) as unknown as typeof fetch, warn).read('t', query)).toBeNull();
    expect(await new HttpHrmCalendarFeedClient('http://x', 1000, (async () => ({ ok: true, status: 200, json: async () => { throw new Error('json hỏng'); } })) as unknown as typeof fetch, warn).read('t', query)).toBeNull();
    delete process.env['INTERNAL_SERVICE_TOKEN'];
    let called = false;
    expect(await new HttpHrmCalendarFeedClient('http://x', 1000, (async () => { called = true; return response(200, feed); }) as unknown as typeof fetch, warn).read('t', query)).toBeNull();
    expect(called).toBe(false);
    expect(warnings).toHaveLength(4);
    expect(warnings.join(' ')).not.toContain('test-token');
  });
});
