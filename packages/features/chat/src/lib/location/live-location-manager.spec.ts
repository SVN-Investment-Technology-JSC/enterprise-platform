import { LiveLocationManager, SEND_EVERY_MS, STORAGE_KEY, type GeoLike, type LiveEvent, type LiveShare } from './live-location-manager';

type Success = (position: { coords: { latitude: number; longitude: number; accuracy: number } }) => void;
type Failure = (error: { code: number; message: string }) => void;

function setup(options: { geo?: boolean } = {}) {
  let clock = 1_000_000;
  const callbacks: { success?: Success; failure?: Failure } = {};
  const cleared: number[] = [];
  const geo: GeoLike = {
    watchPosition: (success, failure) => {
      callbacks.success = success;
      callbacks.failure = failure;
      return 7;
    },
    clearWatch: (id) => void cleared.push(id),
  };
  const sent: Array<{ conversationId: string; messageId: string; lat: number; lng: number; accuracy?: number | null }> = [];
  const stops: string[] = [];
  const api: {
    result: { live: boolean };
    error: unknown;
    update: jest.Mock<Promise<{ live: boolean }>, [string, string, { lat: number; lng: number; accuracy?: number | null }]>;
    stop: jest.Mock<Promise<void>, [string, string]>;
  } = {
    result: { live: true },
    error: null,
    update: jest.fn(async (conversationId: string, messageId: string, body: { lat: number; lng: number; accuracy?: number | null }) => {
      if (api.error) throw api.error;
      sent.push({ conversationId, messageId, ...body });
      return api.result;
    }),
    stop: jest.fn(async (_conversationId: string, messageId: string) => void stops.push(messageId)),
  };
  const store = new Map<string, string>();
  const timers: Array<{ fn: () => void; at: number; id: number }> = [];
  let nextTimer = 1;
  const manager = new LiveLocationManager({
    geo: options.geo === false ? undefined : geo,
    api,
    storage: { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => void store.set(key, value) },
    now: () => clock,
    setTimer: (fn, ms) => {
      const id = nextTimer++;
      timers.push({ fn, at: clock + ms, id });
      return id;
    },
    clearTimer: (id) => {
      const index = timers.findIndex((timer) => timer.id === id);
      if (index >= 0) timers.splice(index, 1);
    },
  });
  const events: LiveEvent[] = [];
  manager.subscribe((event) => events.push(event));
  /** Chạy các hẹn giờ đến hạn sau `ms`. */
  const advance = async (ms: number) => {
    clock += ms;
    for (const timer of timers.filter((item) => item.at <= clock).sort((a, b) => a.at - b.at)) {
      timers.splice(timers.indexOf(timer), 1);
      timer.fn();
    }
    await Promise.resolve();
    await Promise.resolve();
  };
  const share = (over: Partial<LiveShare> = {}): LiveShare => ({ conversationId: 'c1', messageId: 'm1', liveUntil: new Date(clock + 3_600_000).toISOString(), ...over });
  return { manager, api, callbacks, cleared, sent, stops, store, events, advance, share, setClock: (value: number) => void (clock = value) };
}

const position = (lat: number, lng: number) => ({ coords: { latitude: lat, longitude: lng, accuracy: 9 } });

describe('LiveLocationManager', () => {
  it('bắt đầu: theo dõi vị trí, vị trí đầu tiên gửi ngay; ghi vào bộ nhớ để nối lại', async () => {
    const t = setup();
    expect(t.manager.start(t.share())).toBe(true);
    expect(t.manager.isSharing('m1')).toBe(true);
    expect(JSON.parse(t.store.get(STORAGE_KEY) as string)).toHaveLength(1);
    t.callbacks.success?.(position(10, 20));
    await Promise.resolve();
    expect(t.sent).toEqual([{ conversationId: 'c1', messageId: 'm1', lat: 10, lng: 20, accuracy: 9 }]);
  });

  it('không gửi dồn: vị trí đến liên tục trong cùng nhịp chỉ gửi một lần; nhịp sau gửi vị trí mới nhất', async () => {
    const t = setup();
    t.manager.start(t.share());
    t.callbacks.success?.(position(10, 20));
    await t.advance(1000);
    t.callbacks.success?.(position(10.0001, 20));
    t.callbacks.success?.(position(10.0002, 20));
    expect(t.sent).toHaveLength(1);
    await t.advance(SEND_EVERY_MS);
    expect(t.sent).toHaveLength(2);
    expect(t.sent[1]).toMatchObject({ lat: 10.0002, lng: 20 });
  });

  it('chưa có vị trí nào thì nhịp định kỳ không gửi gì; không có định vị hoặc đã hết hạn thì không bắt đầu', async () => {
    const t = setup();
    t.manager.start(t.share());
    await t.advance(SEND_EVERY_MS);
    expect(t.sent).toHaveLength(0);
    expect(setup({ geo: false }).manager.start(setup().share())).toBe(false);
    const expired = setup();
    expect(expired.manager.start(expired.share({ liveUntil: new Date(0).toISOString() }))).toBe(false);
  });

  it('hết hạn: tự dừng, báo expired, bỏ khỏi bộ nhớ, ngừng theo dõi', async () => {
    const t = setup();
    t.manager.start(t.share({ liveUntil: new Date(1_000_000 + 20_000).toISOString() }));
    await t.advance(SEND_EVERY_MS);
    expect(t.manager.isSharing('m1')).toBe(true);
    await t.advance(SEND_EVERY_MS);
    expect(t.manager.isSharing('m1')).toBe(false);
    expect(t.events.at(-1)).toMatchObject({ type: 'stopped', reason: 'expired' });
    expect(t.cleared).toEqual([7]);
    expect(JSON.parse(t.store.get(STORAGE_KEY) as string)).toEqual([]);
  });

  it('người dùng dừng: báo máy chủ, ngừng theo dõi, nhịp hẹn bị huỷ', async () => {
    const t = setup();
    t.manager.start(t.share());
    await t.manager.stop('m1');
    expect(t.stops).toEqual(['m1']);
    expect(t.events.at(-1)).toMatchObject({ type: 'stopped', reason: 'user' });
    t.callbacks.success?.(position(1, 2));
    await t.advance(SEND_EVERY_MS * 2);
    expect(t.sent).toHaveLength(0);
    await t.manager.stop('m1');
    expect(t.stops).toEqual(['m1']);
  });

  it('máy chủ báo hết hạn/đã dừng (live=false) thì dừng; tin bị thu hồi (404/403) thì dừng; lỗi mạng thì thử lại ở nhịp sau', async () => {
    const ended = setup();
    ended.manager.start(ended.share());
    ended.api.result = { live: false };
    ended.callbacks.success?.(position(1, 2));
    await ended.advance(1);
    expect(ended.events.at(-1)).toMatchObject({ type: 'stopped', reason: 'ended-by-server' });

    const gone = setup();
    gone.manager.start(gone.share());
    gone.api.error = Object.assign(new Error('x'), { status: 404 });
    gone.callbacks.success?.(position(1, 2));
    await gone.advance(1);
    expect(gone.events.at(-1)).toMatchObject({ type: 'stopped', reason: 'gone' });

    const flaky = setup();
    flaky.manager.start(flaky.share());
    flaky.api.error = Object.assign(new Error('mạng'), { status: 0 });
    flaky.callbacks.success?.(position(1, 2));
    await flaky.advance(1);
    expect(flaky.manager.isSharing('m1')).toBe(true);
    flaky.api.error = null;
    await flaky.advance(SEND_EVERY_MS);
    expect(flaky.sent).toHaveLength(1);
  });

  it('bị từ chối quyền vị trí: dừng và báo; lỗi khác chỉ báo lỗi, vẫn chạy', async () => {
    const denied = setup();
    denied.manager.start(denied.share());
    denied.callbacks.failure?.({ code: 1, message: 'denied' });
    expect(denied.events.at(-1)).toMatchObject({ type: 'stopped', reason: 'permission-denied' });
    const weak = setup();
    weak.manager.start(weak.share());
    weak.callbacks.failure?.({ code: 2, message: 'unavailable' });
    expect(weak.events.at(-1)).toMatchObject({ type: 'error' });
    expect(weak.manager.isSharing('m1')).toBe(true);
  });

  it('resume: nối lại các lần còn hạn đã lưu, bỏ lần hết hạn và dữ liệu hỏng', () => {
    const t = setup();
    const live = { conversationId: 'c9', messageId: 'm9', liveUntil: new Date(1_000_000 + 600_000).toISOString() };
    const dead = { conversationId: 'c8', messageId: 'm8', liveUntil: new Date(1).toISOString() };
    t.store.set(STORAGE_KEY, JSON.stringify([live, dead, { bad: true }]));
    t.manager.resume();
    expect(t.manager.list().map((item) => item.messageId)).toEqual(['m9']);
    t.store.set(STORAGE_KEY, 'không phải JSON');
    expect(() => t.manager.resume()).not.toThrow();
  });

  it('bắt đầu lại cùng một tin không tạo thêm bộ theo dõi', () => {
    const t = setup();
    const watch = jest.spyOn(t.manager as unknown as { schedule: () => void }, 'schedule' as never);
    expect(t.manager.start(t.share())).toBe(true);
    expect(t.manager.start(t.share())).toBe(true);
    expect(t.manager.list()).toHaveLength(1);
    expect(watch).toHaveBeenCalledTimes(1);
  });
});
