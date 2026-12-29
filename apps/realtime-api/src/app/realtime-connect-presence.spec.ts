import { CustomerTokens } from '@enterprise-platform/platform-connect/tokens';
import { connectPresenceSpace, PRESENCE_KEYS } from '@enterprise-platform/contracts-realtime';
import type { Socket } from 'socket.io';
import { HttpConnectDirectory, RealtimeConnect, connectTenantOfSpace, partnerPresenceKey } from './realtime-connect';
import { RealtimePresence, type PresenceEntry, type PresenceStore } from './realtime-presence';
import { RealtimeGateway, RealtimeOriginPolicy, tenantRoom, userRoom } from './realtime.gateway';

const TENANT = '11111111-1111-4111-8111-111111111111';
const OTHER_TENANT = '99999999-9999-4999-8999-999999999999';
const ACCOUNT = '22222222-2222-4222-8222-222222222222';
const SESSION = '44444444-4444-4444-8444-444444444444';
const STAFF = '55555555-5555-4555-8555-555555555555';
const STAFF_B = '66666666-6666-4666-8666-666666666666';
const MY_ACCOUNT_AT_B = '77777777-7777-4777-8777-777777777777';
const SECRET = 'realtime-connect-test-secret-0123456789';

/** Kho trạng thái trong bộ nhớ (như Valkey): không gian → người → các socket. */
class MemoryPresenceStore implements PresenceStore {
  readonly sockets = new Map<string, Map<string, Set<string>>>();
  readonly lastSeen = new Map<string, Map<string, string>>();
  private users(space: string) {
    let map = this.sockets.get(space);
    if (!map) this.sockets.set(space, (map = new Map()));
    return map;
  }
  async addSocket(space: string, userId: string, socketId: string): Promise<number> {
    const set = this.users(space).get(userId) ?? new Set<string>();
    set.add(socketId);
    this.users(space).set(userId, set);
    return set.size;
  }
  async removeSocket(space: string, userId: string, socketId: string): Promise<number> {
    const set = this.users(space).get(userId);
    set?.delete(socketId);
    return set?.size ?? 0;
  }
  async liveSockets(space: string, userId: string): Promise<number> {
    return this.users(space).get(userId)?.size ?? 0;
  }
  async refresh(_entries: readonly PresenceEntry[]): Promise<void> {
    void _entries;
  }
  async markOffline(space: string, userId: string, at: string): Promise<void> {
    const map = this.lastSeen.get(space) ?? new Map<string, string>();
    map.set(userId, at);
    this.lastSeen.set(space, map);
  }
  async snapshot(space: string) {
    return { online: [...this.users(space)].filter(([, set]) => set.size > 0).map(([id]) => id), lastSeen: Object.fromEntries(this.lastSeen.get(space) ?? []) };
  }
}

function socket(id: string, headers: Record<string, string> = {}, auth: Record<string, unknown> = {}) {
  return {
    id,
    connected: true,
    handshake: { headers, auth },
    request: { headers },
    data: {},
    join: jest.fn().mockResolvedValue(undefined),
    leave: jest.fn().mockResolvedValue(undefined),
    emit: jest.fn(),
    disconnect: jest.fn(),
  } as unknown as Socket & { join: jest.Mock; leave: jest.Mock; disconnect: jest.Mock };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('ERP Connect: trạng thái trực tuyến của khách', () => {
  const tokens = new CustomerTokens(SECRET);
  const token = tokens.issue({ tenantId: TENANT, accountId: ACCOUNT, sessionId: SESSION }).token;

  function build(options: { recipients?: string[]; rooms?: Array<{ tenantId: string; tenantCode: string; customerId: string }> } = {}) {
    const store = new MemoryPresenceStore();
    // Hết socket thì báo ngoại tuyến NGAY (bỏ thời gian chờ) để kiểm được.
    const customerPresence = new RealtimePresence(store, true, () => Date.parse('2026-12-29T08:00:00.000Z'), 90_000, 30_000, 0, ((callback: () => void) => {
      callback();
      return 0 as never;
    }) as never, (() => ({ unref: () => undefined })) as never);
    const directory = {
      sessionAlive: jest.fn().mockResolvedValue('alive'),
      typingRecipients: jest.fn().mockResolvedValue(null),
      staffTypingRecipients: jest.fn().mockResolvedValue(null),
      partnerRooms: jest.fn().mockResolvedValue(options.rooms ?? []),
      presenceRecipients: jest.fn().mockResolvedValue(options.recipients ?? [STAFF]),
    };
    const connect = new RealtimeConnect(tokens, directory, Date.now, customerPresence);
    const staffPrincipal = { tenantId: TENANT, userId: STAFF, sessionId: SESSION, roles: [], permissions: [] };
    const auth = { authenticate: jest.fn().mockResolvedValue(staffPrincipal) };
    const staffPresence = { connected: jest.fn().mockResolvedValue(undefined), disconnected: jest.fn().mockResolvedValue(undefined), attach: jest.fn() };
    const gateway = new RealtimeGateway(auth as never, new RealtimeOriginPolicy(['https://connect.svndts.com', 'https://erp.example.test']), { watch: jest.fn(), unwatch: jest.fn() } as never, undefined, undefined, undefined, undefined, undefined, staffPresence as never, undefined, undefined, connect);
    gateway.server = { local: { to: jest.fn().mockReturnValue({ emit: jest.fn() }) } } as never;
    const emitted: Array<{ room: string; event: string; data: unknown; tenantId: string }> = [];
    jest.spyOn(gateway, 'emitRoomEvent').mockImplementation(async (room, event) => void emitted.push({ room, event: event.event, data: event.data, tenantId: event.tenantId }));
    return { gateway, store, directory, staffPresence, emitted };
  }

  it('khách vào: ghi ở không gian riêng connect:<tenant> (không phải danh sách trực tuyến của công ty), báo đúng nhân viên api trả, không vào phòng công ty', async () => {
    const { gateway, store, directory, staffPresence, emitted } = build();
    const client = socket('socket-c', { origin: 'https://connect.svndts.com', cookie: `ep_connect=${token}` });
    await gateway.handleConnection(client);
    await flush();
    expect(await store.liveSockets(connectPresenceSpace(TENANT), ACCOUNT)).toBe(1);
    expect(store.sockets.get(TENANT)).toBeUndefined();
    expect(staffPresence.connected).not.toHaveBeenCalled();
    expect(directory.presenceRecipients).toHaveBeenCalledWith(TENANT, ACCOUNT);
    expect(emitted).toEqual([{ room: userRoom(TENANT, STAFF), event: 'connect.presence.changed', tenantId: TENANT, data: { participantType: 'customer', participantId: ACCOUNT, online: true, lastSeenAt: null } }]);
    expect(emitted.map((e) => e.room)).not.toContain(tenantRoom(TENANT));

    emitted.length = 0;
    gateway.handleDisconnect(client);
    await flush();
    await flush();
    expect(await store.liveSockets(connectPresenceSpace(TENANT), ACCOUNT)).toBe(0);
    expect(emitted).toEqual([{ room: userRoom(TENANT, STAFF), event: 'connect.presence.changed', tenantId: TENANT, data: { participantType: 'customer', participantId: ACCOUNT, online: false, lastSeenAt: '2026-12-29T08:00:00.000Z' } }]);
    expect(store.lastSeen.get(connectPresenceSpace(TENANT))?.get(ACCOUNT)).toBe('2026-12-29T08:00:00.000Z');
  });

  it('khách tắt "Hiện trạng thái trực tuyến" (api trả rỗng): vẫn ghi để không ai thấy sai, nhưng không phát tín hiệu cho ai', async () => {
    const { gateway, store, emitted } = build({ recipients: [] });
    const client = socket('socket-c', { origin: 'https://connect.svndts.com', cookie: `ep_connect=${token}` });
    await gateway.handleConnection(client);
    await flush();
    expect(await store.liveSockets(connectPresenceSpace(TENANT), ACCOUNT)).toBe(1);
    expect(emitted).toHaveLength(0);
    gateway.handleDisconnect(client);
  });

  it('nhân viên là khách ở doanh nghiệp B (tài khoản ERP): trực tuyến như khách đó ở B; rời phòng hoặc ngắt kết nối thì thành ngoại tuyến', async () => {
    const { gateway, store, directory, emitted } = build({ rooms: [{ tenantId: OTHER_TENANT, tenantCode: 'cty-b', customerId: MY_ACCOUNT_AT_B }], recipients: [STAFF_B] });
    const client = socket('socket-s', { origin: 'https://erp.example.test', cookie: 'ep_access=staff-token' });
    await gateway.handleConnection(client);
    await flush();
    await flush();
    expect(await store.liveSockets(connectPresenceSpace(OTHER_TENANT), MY_ACCOUNT_AT_B)).toBe(1);
    expect(directory.presenceRecipients).toHaveBeenCalledWith(OTHER_TENANT, MY_ACCOUNT_AT_B);
    expect(emitted).toContainEqual(expect.objectContaining({ room: userRoom(OTHER_TENANT, STAFF_B), event: 'connect.presence.changed', tenantId: OTHER_TENANT }));
    // Làm mới lần nữa (vẫn cùng phòng): không ghi thêm socket.
    (gateway as unknown as { partnerRefreshAt: Map<string, number> }).partnerRefreshAt.clear();
    await gateway.handlePartnerRefresh(client);
    await flush();
    expect(await store.liveSockets(connectPresenceSpace(OTHER_TENANT), MY_ACCOUNT_AT_B)).toBe(1);
    // Bị B khoá / thu hồi liên kết: phòng biến mất thì ngoại tuyến ở B.
    directory.partnerRooms.mockResolvedValue([]);
    (gateway as unknown as { partnerRefreshAt: Map<string, number> }).partnerRefreshAt.clear();
    await gateway.handlePartnerRefresh(client);
    await flush();
    expect(await store.liveSockets(connectPresenceSpace(OTHER_TENANT), MY_ACCOUNT_AT_B)).toBe(0);
    gateway.handleDisconnect(client);
  });

  it('ngắt kết nối của socket nhân viên đang là khách: bỏ đúng khoá của từng doanh nghiệp', async () => {
    const { gateway, store } = build({ rooms: [{ tenantId: OTHER_TENANT, tenantCode: 'cty-b', customerId: MY_ACCOUNT_AT_B }] });
    const client = socket('socket-s2', { origin: 'https://erp.example.test', cookie: 'ep_access=staff-token' });
    await gateway.handleConnection(client);
    await flush();
    await flush();
    expect(store.sockets.get(connectPresenceSpace(OTHER_TENANT))?.get(MY_ACCOUNT_AT_B)).toEqual(new Set([partnerPresenceKey('socket-s2', OTHER_TENANT)]));
    gateway.handleDisconnect(client);
    await flush();
    expect(await store.liveSockets(connectPresenceSpace(OTHER_TENANT), MY_ACCOUNT_AT_B)).toBe(0);
  });

  it('HttpConnectDirectory.presenceRecipients: đường nội bộ có mã dịch vụ, chỉ UUID, tối đa 50; lỗi thì rỗng', async () => {
    const fetcher = jest.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ staffUserIds: [STAFF.toUpperCase(), 'rác', 7] }) });
    const directory = new HttpConnectDirectory('http://api:3333', 'service-token', fetcher);
    expect(await directory.presenceRecipients(TENANT, ACCOUNT)).toEqual([STAFF]);
    expect(fetcher).toHaveBeenCalledWith(`http://api:3333/api/platform/internal/v1/connect/presence-recipients/${TENANT}/${ACCOUNT}`, expect.objectContaining({ headers: { 'x-service-token': 'service-token' } }));
    fetcher.mockResolvedValueOnce({ ok: false, status: 404, json: async () => ({}) });
    expect(await directory.presenceRecipients(TENANT, ACCOUNT)).toEqual([]);
    fetcher.mockRejectedValueOnce(new Error('mạng'));
    expect(await directory.presenceRecipients(TENANT, ACCOUNT)).toEqual([]);
  });

  it('không gian và khoá dùng chung với api', () => {
    expect(connectTenantOfSpace(connectPresenceSpace(TENANT))).toBe(TENANT);
    expect(connectTenantOfSpace(TENANT)).toBeNull();
    expect(PRESENCE_KEYS.sockets(connectPresenceSpace(TENANT), ACCOUNT)).toBe(`enterprise:presence:connect:${TENANT}:user:${ACCOUNT}`);
    expect(PRESENCE_KEYS.lastSeen(TENANT)).toBe(`enterprise:presence:${TENANT}:last-seen`);
  });
});
