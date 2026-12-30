import { CALL_CLIENT_DETAIL_MAX, CALL_CLIENT_EVENTS_MAX } from '@enterprise-platform/contracts-realtime';
import { ClientEventsLimiter, cleanClientText, parseClientCallEvents } from './realtime-call-telemetry';

const NOW = Date.parse('2026-12-22T01:00:30.000Z');

describe('đọc mốc đo đạc của máy khách', () => {
  it('đúng hợp đồng: giữ mốc hợp lệ, chuẩn hoá nền tảng/mạng, tin đồng hồ máy khách khi không có sentAt', () => {
    const parsed = parseClientCallEvents(
      {
        platform: 'iOS',
        appVersion: '1.4.2 (88)',
        network: 'WIFI',
        events: [
          { stage: 'answer_tapped', at: '2026-12-22T01:00:09.000Z' },
          { stage: 'room_connected', at: '2026-12-22T01:00:27.500Z', detail: 'lần 2' },
        ],
      },
      NOW,
    );
    expect(parsed).toEqual({
      platform: 'ios',
      appVersion: '1.4.2 (88)',
      network: 'wifi',
      skewMs: 0,
      events: [
        { stage: 'answer_tapped', clientAt: '2026-12-22T01:00:09.000Z', atMs: Date.parse('2026-12-22T01:00:09.000Z') },
        { stage: 'room_connected', clientAt: '2026-12-22T01:00:27.500Z', atMs: Date.parse('2026-12-22T01:00:27.500Z'), detail: 'lần 2' },
      ],
    });
  });

  it('có sentAt thì bù lệch giờ máy khách (đồng hồ điện thoại chạy nhanh 2 phút)', () => {
    const parsed = parseClientCallEvents(
      { platform: 'android', sentAt: '2026-12-22T01:02:30.000Z', events: [{ stage: 'remote_audio', at: '2026-12-22T01:02:20.000Z' }] },
      NOW,
    );
    expect(parsed?.skewMs).toBe(-120_000);
    expect(parsed?.events[0]?.atMs).toBe(Date.parse('2026-12-22T01:00:20.000Z'));
    // sentAt vô lý (lệch quá 12 giờ) thì không bù.
    expect(parseClientCallEvents({ platform: 'web', sentAt: '2020-01-01T00:00:00.000Z', events: [] }, NOW)?.skewMs).toBe(0);
  });

  it('dung sai: mốc lạ / giờ sai / không phải đối tượng bị bỏ; quá 20 mốc thì cắt; nền tảng, mạng lạ thành unknown', () => {
    const events = Array.from({ length: 30 }, (_, i) => ({ stage: 'reconnecting', at: new Date(NOW - i * 1000).toISOString() }));
    const parsed = parseClientCallEvents({ platform: 'symbian', network: 'bồ câu', events: [{ stage: 'hack', at: '2026-12-22T01:00:00Z' }, { stage: 'accept_ok', at: 'hôm qua' }, null, 'x', ...events] }, NOW);
    expect(parsed?.platform).toBe('unknown');
    expect(parsed?.network).toBe('unknown');
    expect(parsed?.unknownStages).toEqual(['hack']);
    // 20 phần tử đầu (4 sai + 16 hợp lệ).
    expect(parsed?.events).toHaveLength(CALL_CLIENT_EVENTS_MAX - 4);
    expect(parseClientCallEvents(null, NOW)).toBeNull();
    expect(parseClientCallEvents({ platform: 'web' }, NOW)).toBeNull();
    expect(parseClientCallEvents([], NOW)).toBeNull();
  });

  it('dung sai cho app: mạng kiểu connectivity_plus (`mobile`, `4g`...) quy về cellular, giờ dạng số mili-giây vẫn đọc được, tên mốc lạ được liệt kê', () => {
    const parsed = parseClientCallEvents(
      {
        platform: 'android',
        network: 'mobile',
        events: [
          { stage: 'remote_audio', at: Date.parse('2026-12-22T01:00:20.000Z') },
          { stage: 'audio_route_changed', at: '2026-12-22T01:00:21.000Z' },
          { stage: 'audio_route_changed', at: '2026-12-22T01:00:22.000Z' },
          { stage: 'callkit_shown\n', at: '2026-12-22T01:00:23.000Z' },
        ],
      },
      NOW,
    );
    expect(parsed?.network).toBe('cellular');
    expect(parsed?.events).toEqual([{ stage: 'remote_audio', clientAt: '2026-12-22T01:00:20.000Z', atMs: Date.parse('2026-12-22T01:00:20.000Z') }]);
    expect(parsed?.unknownStages).toEqual(['audio_route_changed', 'callkit_shown']);
    expect(parseClientCallEvents({ platform: 'ios', network: '4G', events: [] }, NOW)?.network).toBe('cellular');
    expect(parseClientCallEvents({ platform: 'ios', network: 'Wi-Fi', events: [] }, NOW)?.network).toBe('wifi');
  });

  it('mốc micro/tiếng của cuộc 1-1 (mic_opening, mic_published, mic_failed, remote_mic, audio_heard) được nhận kèm detail', () => {
    const stages = ['mic_opening', 'mic_published', 'mic_failed', 'remote_mic', 'audio_heard'] as const;
    const parsed = parseClientCallEvents(
      { platform: 'ios', events: stages.map((stage, i) => ({ stage, at: `2026-12-22T01:00:2${i}.000Z`, ...(stage === 'mic_published' ? { detail: 'ms=420' } : {}) })) },
      NOW,
    );
    expect(parsed?.unknownStages).toBeUndefined();
    expect(parsed?.events.map((event) => event.stage)).toEqual([...stages]);
    expect(parsed?.events[1]?.detail).toBe('ms=420');
  });

  it('chuỗi của máy khách: bỏ xuống dòng/ký tự điều khiển (không chèn được dòng nhật ký giả), cắt độ dài', () => {
    expect(cleanClientText('lỗi\n{"event":"call.end"}\r x', 200)).toBe('lỗi {"event":"call.end"} x');
    expect(cleanClientText('a'.repeat(500), CALL_CLIENT_DETAIL_MAX)).toHaveLength(CALL_CLIENT_DETAIL_MAX);
    expect(cleanClientText('   ', 10)).toBeUndefined();
    expect(cleanClientText(42, 10)).toBeUndefined();
    const parsed = parseClientCallEvents({ platform: 'web', appVersion: 'v'.repeat(100), events: [{ stage: 'connect_failed', at: '2026-12-22T01:00:00Z', detail: 'x'.repeat(999) }] }, NOW);
    expect(parsed?.appVersion).toHaveLength(40);
    expect(parsed?.events[0]?.detail).toHaveLength(CALL_CLIENT_DETAIL_MAX);
  });
});

describe('giới hạn tần suất gửi đo đạc', () => {
  it('30 lần/phút mỗi người; lần bị chặn đầu tiên báo first để ghi nhật ký một lần; qua phút thì gửi lại được', () => {
    const limiter = new ClientEventsLimiter(3);
    expect([1, 2, 3].map(() => limiter.take('t:u', NOW).allowed)).toEqual([true, true, true]);
    expect(limiter.take('t:u', NOW)).toEqual({ allowed: false, first: true });
    expect(limiter.take('t:u', NOW + 1)).toEqual({ allowed: false, first: false });
    expect(limiter.take('t:khac', NOW).allowed).toBe(true);
    expect(limiter.take('t:u', NOW + 61_000).allowed).toBe(true);
  });
});
