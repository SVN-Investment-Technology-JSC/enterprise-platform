import type { TenantUserPrincipal } from '@enterprise-platform/contracts-identity';
import type { PresenceSnapshot, RealtimeEventEnvelope } from '@enterprise-platform/contracts-realtime';
import { DESKTOP_CALL_SOCKET_PREFIX, LOOKING_TTL_MS, PostgresPresenceHidden, RealtimePresence, type PresenceEntry, type PresenceHiddenSource, type PresenceStore } from './realtime-presence';

/** Kho giả trong bộ nhớ, cùng ngữ nghĩa "mục có hạn" như Valkey. */
class MemoryPresenceStore implements PresenceStore {
  readonly sockets = new Map<string, Map<string, number>>();
  readonly online = new Map<string, number>();
  readonly lastSeen = new Map<string, string>();
  private key(tenantId: string, userId: string) {
    return `${tenantId}:${userId}`;
  }
  private live(tenantId: string, userId: string, now: number) {
    const map = this.sockets.get(this.key(tenantId, userId)) ?? new Map<string, number>();
    for (const [socket, until] of map) if (until <= now) map.delete(socket);
    this.sockets.set(this.key(tenantId, userId), map);
    return map;
  }
  async addSocket(tenantId: string, userId: string, socketId: string, expiresAt: number, now: number) {
    const map = this.live(tenantId, userId, now);
    map.set(socketId, expiresAt);
    this.online.set(this.key(tenantId, userId), expiresAt);
    return map.size;
  }
  async removeSocket(tenantId: string, userId: string, socketId: string, now: number) {
    const map = this.live(tenantId, userId, now);
    map.delete(socketId);
    return map.size;
  }
  async liveSockets(tenantId: string, userId: string, now: number) {
    return this.live(tenantId, userId, now).size;
  }
  async liveWebSockets(tenantId: string, userId: string, now: number) {
    return [...this.live(tenantId, userId, now).keys()].filter((socket) => !socket.startsWith('desktop-chat:')).length;
  }
  async liveDesktopCallSockets(tenantId: string, userId: string, now: number) {
    return [...this.live(tenantId, userId, now).keys()].filter((socket) => socket.startsWith(DESKTOP_CALL_SOCKET_PREFIX)).length;
  }
  readonly looking = new Map<string, Map<string, number>>();
  async setLooking(tenantId: string, userId: string, socketId: string, expiresAt: number) {
    const key = this.key(tenantId, userId);
    this.looking.set(key, (this.looking.get(key) ?? new Map<string, number>()).set(socketId, expiresAt));
  }
  async clearLooking(tenantId: string, userId: string, socketId: string) {
    this.looking.get(this.key(tenantId, userId))?.delete(socketId);
  }
  async liveLooking(tenantId: string, userId: string, now: number) {
    return [...(this.looking.get(this.key(tenantId, userId))?.values() ?? [])].filter((until) => until > now).length;
  }
  async refresh(entries: readonly PresenceEntry[], expiresAt: number) {
    for (const entry of entries) {
      this.sockets.get(this.key(entry.tenantId, entry.userId))?.set(entry.socketId, expiresAt);
      this.online.set(this.key(entry.tenantId, entry.userId), expiresAt);
    }
  }
  async markOffline(tenantId: string, userId: string, lastSeenAt: string) {
    this.online.delete(this.key(tenantId, userId));
    this.lastSeen.set(this.key(tenantId, userId), lastSeenAt);
  }
  async snapshot(tenantId: string, now: number): Promise<PresenceSnapshot> {
    const online = [...this.online.entries()].filter(([key, until]) => key.startsWith(`${tenantId}:`) && until > now).map(([key]) => key.split(':')[1]);
    const lastSeen: Record<string, string> = {};
    for (const [key, at] of this.lastSeen) if (key.startsWith(`${tenantId}:`) && !online.includes(key.split(':')[1])) lastSeen[key.split(':')[1]] = at;
    return { online, lastSeen };
  }
}

function setup(hiddenUsers?: PresenceHiddenSource) {
  let clock = Date.parse('2026-10-23T08:00:00.000Z');
  const timers: { at: number; run: () => void }[] = [];
  const store = new MemoryPresenceStore();
  const emitted: { tenantId: string; event: RealtimeEventEnvelope }[] = [];
  const presence = new RealtimePresence(
    store,
    true,
    () => clock,
    90_000,
    30_000,
    8_000,
    ((callback: () => void, delay: number) => {
      timers.push({ at: clock + delay, run: callback });
      return 0 as unknown as ReturnType<typeof setTimeout>;
    }) as never,
    (() => 0 as unknown as ReturnType<typeof setInterval>) as never,
    hiddenUsers,
  );
  presence.attach(async (tenantId, event) => {
    emitted.push({ tenantId, event });
  });
  const advance = async (ms: number) => {
    clock += ms;
    const due = timers.filter((t) => t.at <= clock);
    timers.splice(0, timers.length, ...timers.filter((t) => t.at > clock));
    for (const timer of due) timer.run();
    await new Promise((resolve) => setImmediate(resolve));
  };
  return { presence, store, emitted, advance, now: () => clock };
}

const user = (userId: string) => ({ tenantId: 'tenant-a', userId }) as unknown as TenantUserPrincipal;

describe('RealtimePresence', () => {
  it('báo trực tuyến khi người dùng mở socket đầu tiên, không báo lại với tab thứ hai', async () => {
    const { presence, emitted } = setup();
    await presence.connected(user('user-a'), 'socket-1');
    await presence.connected(user('user-a'), 'socket-2');
    expect(emitted).toHaveLength(1);
    expect(emitted[0]).toMatchObject({
      tenantId: 'tenant-a',
      event: { event: 'core.presence.changed', userId: 'user-a', data: { userId: 'user-a', online: true, lastSeenAt: null } },
    });
  });

  it('đóng một tab trong hai: vẫn trực tuyến; đóng tab cuối: chờ một lúc rồi mới báo ngoại tuyến', async () => {
    const { presence, emitted, advance } = setup();
    await presence.connected(user('user-a'), 'socket-1');
    await presence.connected(user('user-a'), 'socket-2');
    await presence.disconnected('socket-1');
    await advance(10_000);
    expect(emitted).toHaveLength(1);
    await presence.disconnected('socket-2');
    await advance(5_000);
    expect(emitted).toHaveLength(1);
    await advance(5_000);
    expect(emitted).toHaveLength(2);
    expect(emitted[1].event.data).toMatchObject({ userId: 'user-a', online: false, lastSeenAt: expect.any(String) });
    expect((await presence.snapshot('tenant-a')).lastSeen['user-a']).toBe(emitted[1].event.occurredAt);
  });

  it('chuyển trang giữa các phân hệ (đóng rồi mở lại socket ngay) không làm người khác thấy ngoại tuyến', async () => {
    const { presence, emitted, advance } = setup();
    await presence.connected(user('user-a'), 'socket-1');
    await presence.disconnected('socket-1');
    await advance(1_000);
    await presence.connected(user('user-a'), 'socket-2');
    await advance(10_000);
    expect(emitted.map((e) => (e.event.data as { online: boolean }).online)).toEqual([true, true]);
    expect((await presence.snapshot('tenant-a')).online).toEqual(['user-a']);
  });

  it('cửa sổ chat của trợ lý máy tính: vẫn trực tuyến với đồng nghiệp, nhưng không tính là "đang mở web"', async () => {
    const { presence, emitted, advance } = setup();
    await presence.connected(user('user-a'), 'socket-desk', { desktopChat: true });
    expect(emitted).toHaveLength(1);
    expect(emitted[0].event.data).toMatchObject({ userId: 'user-a', online: true });
    expect(await presence.isOnline('tenant-a', 'user-a')).toBe(false);
    await presence.connected(user('user-a'), 'socket-web');
    expect(await presence.isOnline('tenant-a', 'user-a')).toBe(true);
    await presence.disconnected('socket-web');
    expect(await presence.isOnline('tenant-a', 'user-a')).toBe(false);
    // Đóng cửa sổ chat cuối cùng: báo ngoại tuyến như thường.
    await presence.disconnected('socket-desk');
    await advance(10_000);
    expect(emitted.at(-1)?.event.data).toMatchObject({ userId: 'user-a', online: false });
  });

  it('trang chat của trợ lý có đổ chuông cuộc gọi: là "có trợ lý nhận cuộc gọi", vẫn không tính "đang mở web"', async () => {
    const { presence, store, advance } = setup();
    expect(await presence.hasDesktopCalls('tenant-a', 'user-a')).toBe(false);
    // Trang khác của trợ lý (hồ sơ, công việc) không đổ chuông: không tính.
    await presence.connected(user('user-a'), 'socket-case', { desktopChat: true });
    await presence.connected(user('user-a'), 'socket-web');
    expect(await presence.hasDesktopCalls('tenant-a', 'user-a')).toBe(false);
    await presence.connected(user('user-a'), 'socket-chat', { desktopChat: true, desktopCalls: true });
    expect(await presence.hasDesktopCalls('tenant-a', 'user-a')).toBe(true);
    expect(await presence.hasDesktopCalls('tenant-a', 'user-b')).toBe(false);
    await presence.disconnected('socket-web');
    expect(await presence.isOnline('tenant-a', 'user-a')).toBe(false);
    // `desktopCalls` mà không phải cửa sổ của trợ lý thì bỏ qua (chỉ là nhãn đi kèm desktop-chat).
    await presence.connected(user('user-c'), 'socket-x', { desktopCalls: true });
    expect(await presence.hasDesktopCalls('tenant-a', 'user-c')).toBe(false);
    // Gia hạn giữ nguyên nhãn; trợ lý đóng thì hết.
    expect([...(store.sockets.get('tenant-a:user-a')?.keys() ?? [])]).toContain(`${DESKTOP_CALL_SOCKET_PREFIX}socket-chat`);
    await presence.disconnected('socket-chat');
    expect(await presence.hasDesktopCalls('tenant-a', 'user-a')).toBe(false);
    await advance(1_000);
  });

  it('tắt trạng thái trực tuyến thì không bao giờ coi là có trợ lý (web đổ chuông như cũ)', async () => {
    const off = new RealtimePresence(new MemoryPresenceStore(), false);
    await off.connected(user('user-a'), 'socket-chat', { desktopChat: true, desktopCalls: true });
    expect(await off.hasDesktopCalls('tenant-a', 'user-a')).toBe(false);
  });

  describe('"đang nhìn trang ERP" (quyết định trợ lý có báo hay không)', () => {
    it('chỉ mở tab (chưa báo gì, hoặc socket cũ không biết báo) thì KHÔNG tính là đang nhìn: trợ lý vẫn báo', async () => {
      const { presence } = setup();
      await presence.connected(user('user-a'), 'socket-old');
      expect(await presence.isOnline('tenant-a', 'user-a')).toBe(true);
      expect(await presence.isLookingAtWeb('tenant-a', 'user-a')).toBe(false);
    });

    it('báo đang nhìn thì tính; báo không nhìn (tab ẩn hoặc mất focus) hoặc ngắt kết nối thì thôi', async () => {
      const { presence } = setup();
      await presence.connected(user('user-a'), 'socket-1');
      await presence.setLooking('socket-1', true);
      expect(await presence.isLookingAtWeb('tenant-a', 'user-a')).toBe(true);
      expect(await presence.isLookingAtWeb('tenant-a', 'user-b')).toBe(false);
      await presence.setLooking('socket-1', false);
      expect(await presence.isLookingAtWeb('tenant-a', 'user-a')).toBe(false);
      await presence.setLooking('socket-1', true);
      await presence.disconnected('socket-1');
      expect(await presence.isLookingAtWeb('tenant-a', 'user-a')).toBe(false);
    });

    it('nhiều tab: chỉ cần một tab đang nhìn; tab kia ẩn không làm mất; hết tab nhìn thì trợ lý báo lại', async () => {
      const { presence } = setup();
      await presence.connected(user('user-a'), 'tab-1');
      await presence.connected(user('user-a'), 'tab-2');
      await presence.setLooking('tab-1', true);
      await presence.setLooking('tab-2', false);
      expect(await presence.isLookingAtWeb('tenant-a', 'user-a')).toBe(true);
      await presence.setLooking('tab-1', false);
      expect(await presence.isLookingAtWeb('tenant-a', 'user-a')).toBe(false);
    });

    it('không gia hạn thì tự hết hạn (trang đóng đột ngột, replica chết); gia hạn thì còn', async () => {
      const { presence, advance } = setup();
      await presence.connected(user('user-a'), 'tab-1');
      await presence.setLooking('tab-1', true);
      await advance(LOOKING_TTL_MS - 1_000);
      expect(await presence.isLookingAtWeb('tenant-a', 'user-a')).toBe(true);
      await presence.setLooking('tab-1', true);
      await advance(LOOKING_TTL_MS - 1_000);
      expect(await presence.isLookingAtWeb('tenant-a', 'user-a')).toBe(true);
      await advance(2_000);
      expect(await presence.isLookingAtWeb('tenant-a', 'user-a')).toBe(false);
    });

    it('socket lạ (chưa đăng ký) hoặc socket của trợ lý không ghi được trạng thái "đang nhìn"; tắt trạng thái thì luôn false', async () => {
      const { presence } = setup();
      await presence.setLooking('socket-la', true);
      await presence.connected(user('user-a'), 'socket-desk', { desktopChat: true });
      await presence.setLooking('socket-desk', true);
      expect(await presence.isLookingAtWeb('tenant-a', 'user-a')).toBe(false);
      const off = new RealtimePresence(new MemoryPresenceStore(), false);
      await off.connected(user('user-a'), 'tab-1');
      await off.setLooking('tab-1', true);
      expect(await off.isLookingAtWeb('tenant-a', 'user-a')).toBe(false);
    });
  });

  it('ảnh chụp trạng thái chỉ thuộc đúng công ty', async () => {
    const { presence } = setup();
    await presence.connected(user('user-a'), 'socket-1');
    await presence.connected({ tenantId: 'tenant-b', userId: 'user-b' } as unknown as TenantUserPrincipal, 'socket-2');
    expect((await presence.snapshot('tenant-a')).online).toEqual(['user-a']);
    expect((await presence.snapshot('tenant-b')).online).toEqual(['user-b']);
  });

  it('socket của replica đã chết tự hết hạn khi không còn ai gia hạn', async () => {
    const { presence, advance } = setup();
    await presence.connected(user('user-a'), 'socket-1');
    await advance(91_000);
    expect((await presence.snapshot('tenant-a')).online).toEqual([]);
  });
});

describe('RealtimePresence: ẩn trạng thái hoạt động', () => {
  const hiddenSet = (ids: string[]) => {
    const users = new Set(ids);
    const source: PresenceHiddenSource & { invalidated: string[] } = {
      invalidated: [],
      hidden: async () => users,
      invalidate: (tenantId) => source.invalidated.push(tenantId),
    };
    return { users, source };
  };

  it('người đã ẩn: không báo vào/rời mạng, không có trong ảnh chụp (cả "lần cuối"); người khác vẫn như cũ', async () => {
    const { source } = hiddenSet(['user-b']);
    const { presence, emitted, advance } = setup(source);
    await presence.connected(user('user-a'), 's-a');
    await presence.connected(user('user-b'), 's-b');
    expect(emitted.map((e) => e.event.userId)).toEqual(['user-a']);
    expect((await presence.snapshot('tenant-a')).online).toEqual(['user-a']);
    await presence.disconnected('s-b');
    await advance(9_000);
    expect(emitted.map((e) => e.event.userId)).toEqual(['user-a']);
    expect((await presence.snapshot('tenant-a')).lastSeen).toEqual({});
    expect(await presence.isHidden('tenant-a', 'USER-B')).toBe(true);
    // Vẫn tính trực tuyến cho việc nội bộ (đổ chuông, trợ lý), chỉ ẩn với người khác.
    await presence.connected(user('user-b'), 's-b2');
    expect(await presence.isOnline('tenant-a', 'user-b')).toBe(true);
  });

  it('bật ẩn: báo ngay như vừa rời mạng (không "lần cuối"); tắt ẩn: báo trạng thái thật; luôn xoá bản nhớ tạm', async () => {
    const { users, source } = hiddenSet([]);
    const { presence, emitted } = setup(source);
    await presence.connected(user('user-c'), 's-c');
    emitted.length = 0;
    users.add('user-c');
    await presence.privacyChanged('tenant-a', 'user-c', true);
    expect(emitted.map((e) => e.event.data)).toEqual([{ userId: 'user-c', online: false, lastSeenAt: null }]);
    expect((await presence.snapshot('tenant-a')).online).toEqual([]);
    users.delete('user-c');
    await presence.privacyChanged('tenant-a', 'user-c', false);
    expect(emitted.map((e) => e.event.data)[1]).toEqual({ userId: 'user-c', online: true, lastSeenAt: null });
    expect(source.invalidated).toEqual(['tenant-a', 'tenant-a']);
  });

  it('không gian khách ERP Connect không bị danh sách ẩn của nhân viên chặn', async () => {
    const { source } = hiddenSet(['cust-1']);
    const { presence, emitted } = setup(source);
    await presence.track('connect:tenant-a', 'cust-1', 'k1');
    expect(emitted).toHaveLength(1);
  });
});

describe('PostgresPresenceHidden', () => {
  it('đọc người bật ẩn, nhớ tạm, xoá nhớ khi đổi; chưa có cột thì rỗng; lỗi DB dùng bản cũ', async () => {
    let clock = 0;
    let ready = true;
    let fail = false;
    let reads = 0;
    const pool = {
      query: async (sql: string) => {
        if (fail) throw new Error('db down');
        if (sql.includes('information_schema')) return { rows: [{ ready }] };
        reads += 1;
        return { rows: [{ user_id: 'AAAA-1' }] };
      },
    };
    const source = new PostgresPresenceHidden(async () => pool as never, 60_000, () => clock);
    expect([...(await source.hidden('t'))]).toEqual(['aaaa-1']);
    await source.hidden('t');
    expect(reads).toBe(1);
    source.invalidate('t');
    await source.hidden('t');
    expect(reads).toBe(2);
    clock += 61_000;
    fail = true;
    expect([...(await source.hidden('t'))]).toEqual(['aaaa-1']);
    fail = false;
    ready = false;
    source.invalidate('t');
    expect([...(await source.hidden('t'))]).toEqual([]);
  });
});
