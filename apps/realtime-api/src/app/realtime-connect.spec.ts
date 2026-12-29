import { CustomerTokens } from '@enterprise-platform/platform-connect/tokens';
import type { Socket } from 'socket.io';
import { parseRealtimeEventEnvelope } from '@enterprise-platform/contracts-realtime';
import { RealtimeDeliveryHandler } from './realtime-delivery';
import { CONNECT_PARTNER_SOCKETS_ROOM, HttpConnectDirectory, RealtimeConnect, connectCustomerRoom, connectPartnerCallRoom, connectDeliveries, memoConnectRecipients, parsePartnerRooms } from './realtime-connect';
import { RealtimeGateway, RealtimeOriginPolicy, sessionRoom, tenantRoom, userRoom } from './realtime.gateway';

const TENANT = '11111111-1111-4111-8111-111111111111';
const OTHER_TENANT = '99999999-9999-4999-8999-999999999999';
const ACCOUNT = '22222222-2222-4222-8222-222222222222';
const BYSTANDER = '33333333-3333-4333-8333-333333333333';
const SESSION = '44444444-4444-4444-8444-444444444444';
const STAFF = '55555555-5555-4555-8555-555555555555';
const SECRET = 'realtime-connect-test-secret-0123456789';

function socket(headers: Record<string, string> = {}, auth: Record<string, unknown> = {}) {
  return {
    id: 'socket-c',
    connected: true,
    handshake: { headers, auth },
    request: { headers },
    data: {},
    join: jest.fn().mockResolvedValue(undefined),
    emit: jest.fn(),
    disconnect: jest.fn(),
  } as unknown as Socket & { join: jest.Mock; emit: jest.Mock; disconnect: jest.Mock };
}

describe('ERP Connect: socket khách', () => {
  const tokens = new CustomerTokens(SECRET);
  const token = tokens.issue({ tenantId: TENANT, accountId: ACCOUNT, sessionId: SESSION }).token;

  function build(alive: 'alive' | 'dead' | 'unknown' = 'alive') {
    const directory = { sessionAlive: jest.fn().mockResolvedValue(alive), typingRecipients: jest.fn().mockResolvedValue({ customers: [BYSTANDER], staffUserIds: [STAFF] }) };
    const connect = new RealtimeConnect(tokens, directory);
    const auth = { authenticate: jest.fn().mockRejectedValue(new Error('khách không dùng phiên nhân viên')) };
    const presence = { connected: jest.fn().mockResolvedValue(undefined), disconnected: jest.fn().mockResolvedValue(undefined), attach: jest.fn() };
    const revalidator = { watch: jest.fn(), unwatch: jest.fn() };
    const gateway = new RealtimeGateway(auth, new RealtimeOriginPolicy(['https://connect.svndts.com']), revalidator as never, undefined, undefined, undefined, undefined, undefined, presence as never, undefined, undefined, connect);
    const local = { emit: jest.fn() };
    const emitted: Array<{ room: string; event: string }> = [];
    gateway.server = { local: { to: jest.fn().mockReturnValue(local) } } as never;
    jest.spyOn(gateway, 'emitRoomEvent').mockImplementation(async (room, event) => void emitted.push({ room, event: event.event }));
    return { gateway, auth, presence, revalidator, local, directory, emitted };
  }
  const origin = { origin: 'https://connect.svndts.com' };

  it('chỉ vào PHÒNG RIÊNG của khách: không phòng tenant, không phòng phiên/cá nhân của nhân viên, không presence, không xác thực nhân viên', async () => {
    const { gateway, auth, presence, revalidator, local } = build();
    const client = socket({ ...origin, cookie: `ep_connect=${token}` });
    await gateway.handleConnection(client);
    expect(client.join.mock.calls.map(([room]) => room)).toEqual([connectCustomerRoom(TENANT, ACCOUNT)]);
    for (const room of [tenantRoom(TENANT), userRoom(TENANT, ACCOUNT), sessionRoom(SESSION), userRoom(TENANT, STAFF)]) expect(client.join).not.toHaveBeenCalledWith(room);
    expect(auth.authenticate).not.toHaveBeenCalled();
    expect(presence.connected).not.toHaveBeenCalled();
    expect(revalidator.watch).not.toHaveBeenCalled();
    expect(client.data).not.toHaveProperty('principal');
    expect(local.emit).toHaveBeenCalledWith('session.ready', expect.objectContaining({ customer: true, tenantId: TENANT }));
    gateway.handleDisconnect(client);
  });

  it('thẻ Bearer của app (auth.token) cũng dùng được; thẻ lạ, thẻ hết hạn, phiên đã thu hồi hoặc Origin lạ thì ngắt, không vào phòng nào', async () => {
    const mobile = build();
    const app = socket({ ...origin }, { token });
    await mobile.gateway.handleConnection(app);
    expect(app.join).toHaveBeenCalledTimes(1);
    mobile.gateway.handleDisconnect(app);
    // App thật (Dart) không gửi Origin lẫn cookie: thẻ auth.token hợp lệ là đủ; không thẻ / thẻ giả thì ngắt.
    const native = build();
    const nativeApp = socket({}, { token });
    await native.gateway.handleConnection(nativeApp);
    expect(nativeApp.join.mock.calls.map(([room]) => room)).toEqual([connectCustomerRoom(TENANT, ACCOUNT)]);
    native.gateway.handleDisconnect(nativeApp);
    for (const auth of [{}, { token: 'cx1.abc.def' }]) {
      const { gateway } = build();
      const bare = socket({}, auth);
      await gateway.handleConnection(bare);
      expect(bare.join).not.toHaveBeenCalled();
      expect(bare.disconnect).toHaveBeenCalledWith(true);
    }

    for (const [label, client, state] of [
      ['phiên đã thu hồi', socket({ ...origin, cookie: `ep_connect=${token}` }), 'dead'],
      ['Origin lạ', socket({ origin: 'https://evil.example', cookie: `ep_connect=${token}` }), 'alive'],
      ['thẻ giả', socket({ ...origin, cookie: 'ep_connect=cx1.abc.def' }), 'alive'],
    ] as const) {
      const { gateway } = build(state);
      await gateway.handleConnection(client);
      expect(client.join).not.toHaveBeenCalled();
      expect(client.disconnect).toHaveBeenCalledWith(true);
      expect(label).toBeTruthy();
    }
  });

  it('thẻ khách không vào được bằng cookie/tên của nhân viên (ep_access) và thẻ DANH TÍNH không dùng được ở socket', async () => {
    const identity = 'cid1.abc.def';
    const { gateway, auth } = build();
    const client = socket({ ...origin, cookie: `ep_connect=${identity}; ep_access=${token}` });
    await gateway.handleConnection(client);
    expect(auth.authenticate).toHaveBeenCalled();
    expect(client.join).not.toHaveBeenCalled();
    expect(client.disconnect).toHaveBeenCalledWith(true);
  });

  it('"đang nhập" của khách: chỉ tới người trong hội thoại (do api kiểm), nhân viên qua phòng tenant; khách không phải thành viên thì không phát; có giới hạn tốc độ', async () => {
    const { gateway, directory, emitted } = build();
    const client = socket({ ...origin, cookie: `ep_connect=${token}` });
    await gateway.handleConnection(client);
    await gateway.handleConnectTyping(client, { conversationId: 'conv-1' });
    // Chỉ tới khách khác của hội thoại và đúng nhân viên API đã trả (phòng riêng của họ), KHÔNG vào phòng công ty (nhân viên ngoài phạm vi không biết khách/hội thoại nào đang nhập).
    expect(emitted.map((e) => e.room).sort()).toEqual([connectCustomerRoom(TENANT, BYSTANDER), userRoom(TENANT, STAFF)].sort());
    expect(emitted.map((e) => e.room)).not.toContain(tenantRoom(TENANT));
    expect(emitted.every((e) => e.event === 'connect.typing')).toBe(true);
    emitted.length = 0;
    await gateway.handleConnectTyping(client, { conversationId: 'conv-1' });
    expect(emitted).toHaveLength(0);
    directory.typingRecipients.mockResolvedValue(null);
    const other = socket({ ...origin, cookie: `ep_connect=${token}` });
    (other as unknown as { id: string }).id = 'socket-other';
    await gateway.handleConnection(other);
    await gateway.handleConnectTyping(other, { conversationId: 'conv-không-phải-của-tôi' });
    expect(emitted).toHaveLength(0);
    // Socket nhân viên (không có khách) gửi sự kiện này: bị bỏ qua.
    const staff = socket({ ...origin });
    await gateway.handleConnectTyping(staff, { conversationId: 'conv-1' });
    expect(emitted).toHaveLength(0);
  });
});

describe('ERP Connect: "đang gõ" của nhân viên', () => {
  const tokens = new CustomerTokens(SECRET);
  const CONV = '77777777-7777-4777-8777-777777777777';
  const STAFF_2 = '66666666-6666-4666-8666-666666666666';
  const staffPrincipal = { kind: 'tenant-user' as const, tenantId: TENANT, tenantSlug: 'a', membershipId: 'm-1', userId: STAFF, sessionId: SESSION, email: 'an@example.test', displayName: 'Nhân viên An', roles: [], permissions: [] };

  function build(audience: unknown) {
    let now = 1_000_000;
    const directory = { sessionAlive: jest.fn().mockResolvedValue('alive'), typingRecipients: jest.fn().mockResolvedValue(null), staffTypingRecipients: jest.fn().mockResolvedValue(audience) };
    const connect = new RealtimeConnect(tokens, directory, () => now);
    const auth = { authenticate: jest.fn().mockResolvedValue(staffPrincipal) };
    const presence = { connected: jest.fn().mockResolvedValue(undefined), disconnected: jest.fn().mockResolvedValue(undefined), attach: jest.fn() };
    const gateway = new RealtimeGateway(auth, new RealtimeOriginPolicy(['https://erp.example.test']), { watch: jest.fn(), unwatch: jest.fn() } as never, undefined, undefined, undefined, undefined, undefined, presence as never, undefined, undefined, connect);
    gateway.server = { local: { to: jest.fn().mockReturnValue({ emit: jest.fn() }) } } as never;
    const emitted: Array<{ room: string; event: { userId: string; data: unknown; event: string } }> = [];
    jest.spyOn(gateway, 'emitRoomEvent').mockImplementation(async (room, event) => void emitted.push({ room, event: event as never }));
    return { gateway, directory, emitted, tick: () => (now += 3_000) };
  }

  it('hỏi api bằng cookie của chính nhân viên; khách chưa được biết nhân viên thì không lộ mã/tên; nhân viên khác nhận ở phòng riêng, không ai nhận lại của mình', async () => {
    const { gateway, directory, emitted, tick } = build({ customers: [ACCOUNT], staffUserIds: [STAFF_2, STAFF], name: 'Nhân viên An', visibleToCustomers: false });
    const client = socket({ origin: 'https://erp.example.test', cookie: 'ep_access=staff-token' });
    await gateway.handleConnection(client);
    await gateway.handleConnectTyping(client, { conversationId: CONV });
    expect(directory.staffTypingRecipients).toHaveBeenCalledWith(TENANT, STAFF, 'ep_access=staff-token', CONV);
    expect(emitted.map((e) => e.room).sort()).toEqual([connectCustomerRoom(TENANT, ACCOUNT), userRoom(TENANT, STAFF_2)].sort());
    expect(emitted.map((e) => e.room)).not.toContain(tenantRoom(TENANT));
    const toCustomer = emitted.find((e) => e.room === connectCustomerRoom(TENANT, ACCOUNT));
    expect(toCustomer?.event.data).toEqual({ conversationId: CONV, actorType: 'staff', actorId: null, customerId: null, name: '', typing: true });
    expect(JSON.stringify(toCustomer)).not.toContain(STAFF);
    expect(() => parseRealtimeEventEnvelope(toCustomer?.event)).not.toThrow();
    expect(emitted.find((e) => e.room === userRoom(TENANT, STAFF_2))?.event.data).toMatchObject({ actorType: 'staff', actorId: STAFF, name: 'Nhân viên An' });
    // Giới hạn 2 giây mỗi socket; sau đó nhân viên đã hiện với khách thì khách thấy mã và tên.
    emitted.length = 0;
    await gateway.handleConnectTyping(client, { conversationId: CONV });
    expect(emitted).toHaveLength(0);
    tick();
    directory.staffTypingRecipients.mockResolvedValue({ customers: [ACCOUNT], staffUserIds: [], name: 'Nhân viên An', visibleToCustomers: true });
    await gateway.handleConnectTyping(client, { conversationId: CONV });
    expect(emitted.map((e) => e.room)).toEqual([connectCustomerRoom(TENANT, ACCOUNT)]);
    expect(emitted[0].event.data).toMatchObject({ actorType: 'staff', actorId: STAFF, name: 'Nhân viên An' });
  });

  it('HttpConnectDirectory: chỉ chuyển cookie ep_access của nhân viên, bỏ mã sai dạng, nhớ tạm 30 giây; không có cookie hay api lỗi thì null', async () => {
    let now = 0;
    const fetcher = jest.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ customers: [ACCOUNT, 'rác'], staffUserIds: [STAFF_2], name: 'An', visibleToCustomers: true }) });
    const directory = new HttpConnectDirectory('http://api:3333/', 'service-token', fetcher, () => now);
    expect(await directory.staffTypingRecipients(TENANT, STAFF, 'ep_access=abc; ep_connect=khach; other=bi-mat', CONV)).toEqual({ customers: [ACCOUNT], staffUserIds: [STAFF_2], name: 'An', visibleToCustomers: true });
    expect(fetcher).toHaveBeenCalledWith(`http://api:3333/api/platform/v1/connect/chat/conversations/${CONV}/typing-recipients`, expect.objectContaining({ headers: { cookie: 'ep_access=abc', accept: 'application/json' } }));
    await directory.staffTypingRecipients(TENANT, STAFF, 'ep_access=abc', CONV);
    expect(fetcher).toHaveBeenCalledTimes(1);
    now += 31_000;
    fetcher.mockResolvedValue({ ok: false, status: 404, json: async () => ({}) });
    expect(await directory.staffTypingRecipients(TENANT, STAFF, 'ep_access=abc', CONV)).toBeNull();
    expect(await directory.staffTypingRecipients(TENANT, STAFF_2, 'other=1', CONV)).toBeNull();
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('api trả không (ngoài phạm vi, nhóm đã giải tán), mã hội thoại sai dạng, socket chưa đăng nhập: không phát gì', async () => {
    const { gateway, directory, emitted, tick } = build(null);
    const client = socket({ origin: 'https://erp.example.test', cookie: 'ep_access=staff-token' });
    await gateway.handleConnection(client);
    await gateway.handleConnectTyping(client, { conversationId: CONV });
    tick();
    await gateway.handleConnectTyping(client, { conversationId: 'không-phải-uuid' });
    expect(emitted).toHaveLength(0);
    expect(directory.staffTypingRecipients).toHaveBeenCalledTimes(1);
    const stranger = socket({ origin: 'https://erp.example.test' });
    (stranger as unknown as { id: string }).id = 'socket-stranger';
    await gateway.handleConnectTyping(stranger, { conversationId: CONV });
    expect(directory.staffTypingRecipients).toHaveBeenCalledTimes(1);
  });
});

describe('ERP Connect: nhân viên là khách của doanh nghiệp khác (tài khoản ERP)', () => {
  const tokens = new CustomerTokens(SECRET);
  const CONV = '77777777-7777-4777-8777-777777777777';
  const MY_ACCOUNT_AT_B = '88888888-8888-4888-8888-888888888888';
  const STAFF_B = '66666666-6666-4666-8666-666666666666';
  const staffPrincipal = { kind: 'tenant-user' as const, tenantId: TENANT, tenantSlug: 'cty-a', membershipId: 'm-1', userId: STAFF, sessionId: SESSION, email: 'tho@a.test', displayName: 'Hồ Thọ', roles: [], permissions: [] };

  function build(rooms: unknown[]) {
    const directory = {
      sessionAlive: jest.fn().mockResolvedValue('alive'),
      typingRecipients: jest.fn().mockResolvedValue({ customers: [MY_ACCOUNT_AT_B, BYSTANDER], staffUserIds: [STAFF_B] }),
      staffTypingRecipients: jest.fn().mockResolvedValue(null),
      partnerRooms: jest.fn().mockResolvedValue(rooms),
    };
    const connect = new RealtimeConnect(tokens, directory);
    const auth = { authenticate: jest.fn().mockResolvedValue(staffPrincipal) };
    const presence = { connected: jest.fn().mockResolvedValue(undefined), disconnected: jest.fn().mockResolvedValue(undefined), attach: jest.fn() };
    const gateway = new RealtimeGateway(auth, new RealtimeOriginPolicy(['https://erp.example.test']), { watch: jest.fn(), unwatch: jest.fn() } as never, undefined, undefined, undefined, undefined, undefined, presence as never, undefined, undefined, connect);
    gateway.server = { local: { to: jest.fn().mockReturnValue({ emit: jest.fn() }) } } as never;
    const emitted: Array<{ room: string; event: { data: unknown; event: string; tenantId: string }; except: readonly string[] }> = [];
    jest.spyOn(gateway, 'emitRoomEvent').mockImplementation(async (room, event, except = []) => void emitted.push({ room, event: event as never, except }));
    const client = Object.assign(socket({ origin: 'https://erp.example.test', cookie: 'ep_access=staff-token' }), { leave: jest.fn().mockResolvedValue(undefined) });
    return { gateway, directory, emitted, client };
  }
  const flush = () => new Promise((resolve) => setImmediate(resolve));

  it('socket nhân viên vào thêm phòng khách của mình ở doanh nghiệp B (api nội bộ trả) và phòng đánh dấu; không có liên kết thì không vào thêm gì', async () => {
    const { gateway, directory, client } = build([{ tenantId: OTHER_TENANT, tenantCode: 'cty-b', customerId: MY_ACCOUNT_AT_B }]);
    await gateway.handleConnection(client);
    await flush();
    expect(directory.partnerRooms).toHaveBeenCalledWith(TENANT, STAFF);
    expect(client.join).toHaveBeenCalledWith(connectCustomerRoom(OTHER_TENANT, MY_ACCOUNT_AT_B));
    expect(client.join).toHaveBeenCalledWith(CONNECT_PARTNER_SOCKETS_ROOM);
    expect(client.join).toHaveBeenCalledWith(connectPartnerCallRoom(OTHER_TENANT, MY_ACCOUNT_AT_B));
    expect(client.join).toHaveBeenCalledWith(tenantRoom(TENANT));
    gateway.handleDisconnect(client);
    const none = build([]);
    await none.gateway.handleConnection(none.client);
    await flush();
    expect(none.client.join).not.toHaveBeenCalledWith(CONNECT_PARTNER_SOCKETS_ROOM);
    none.gateway.handleDisconnect(none.client);
  });

  it('gõ ở phía khách của B: đi đường "đang nhập" của khách bằng tài khoản khách của chính socket; doanh nghiệp không có trong phòng thì không phát', async () => {
    const { gateway, directory, emitted, client } = build([{ tenantId: OTHER_TENANT, tenantCode: 'cty-b', customerId: MY_ACCOUNT_AT_B }]);
    await gateway.handleConnection(client);
    await flush();
    await gateway.handleConnectTyping(client, { conversationId: CONV, tenantCode: 'cty-c' });
    expect(directory.typingRecipients).not.toHaveBeenCalled();
    await gateway.handleConnectTyping(client, { conversationId: CONV, tenantCode: 'cty-b' });
    expect(directory.typingRecipients).toHaveBeenCalledWith(expect.objectContaining({ tenantId: OTHER_TENANT, accountId: MY_ACCOUNT_AT_B }), CONV);
    expect(directory.staffTypingRecipients).not.toHaveBeenCalled();
    expect(emitted.map((e) => e.room).sort()).toEqual([connectCustomerRoom(OTHER_TENANT, BYSTANDER), userRoom(OTHER_TENANT, STAFF_B)].sort());
    expect(emitted[0].event.data).toMatchObject({ actorType: 'customer', actorId: MY_ACCOUNT_AT_B, conversationId: CONV });
    expect(emitted.every((e) => e.event.tenantId === OTHER_TENANT)).toBe(true);
    gateway.handleDisconnect(client);
  });

  it('xin làm mới: rời phòng của doanh nghiệp không còn (bị khoá/thu hồi), giới hạn 5 giây; cuộc gọi phía khách: bản gốc bỏ qua socket nhân viên, bản bọc tới phòng cuộc gọi riêng', async () => {
    const { gateway, directory, emitted, client } = build([{ tenantId: OTHER_TENANT, tenantCode: 'cty-b', customerId: MY_ACCOUNT_AT_B }]);
    await gateway.handleConnection(client);
    await flush();
    directory.partnerRooms.mockResolvedValue([]);
    expect(await gateway.handlePartnerRefresh(client)).toEqual({ ok: true });
    expect(client.leave).toHaveBeenCalledWith(connectCustomerRoom(OTHER_TENANT, MY_ACCOUNT_AT_B));
    expect(client.leave).toHaveBeenCalledWith(CONNECT_PARTNER_SOCKETS_ROOM);
    expect(client.leave).toHaveBeenCalledWith(connectPartnerCallRoom(OTHER_TENANT, MY_ACCOUNT_AT_B));
    expect(await gateway.handlePartnerRefresh(client)).toEqual({ ok: false });
    await gateway.callEmitter().customer?.({ id: 'e', event: 'call.incoming', version: 1, tenantId: OTHER_TENANT, userId: MY_ACCOUNT_AT_B, sequence: 1, occurredAt: new Date().toISOString(), data: { call: { callId: 'c-1' } } } as never);
    const [original, wrapped] = emitted.slice(-2);
    expect(original).toMatchObject({ room: connectCustomerRoom(OTHER_TENANT, MY_ACCOUNT_AT_B), except: [CONNECT_PARTNER_SOCKETS_ROOM], event: { event: 'call.incoming' } });
    // Màn cuộc gọi nội bộ của ERP nghe `call.*`: socket nhân viên chỉ nhận tên bọc, chỉ ở phòng cuộc gọi của đúng khách này.
    expect(wrapped).toMatchObject({ room: connectPartnerCallRoom(OTHER_TENANT, MY_ACCOUNT_AT_B), except: [], event: { event: 'connect.partner.call', tenantId: OTHER_TENANT, data: { type: 'call.incoming', data: { call: { callId: 'c-1' } } } } });
    gateway.handleDisconnect(client);
  });

  it('HttpConnectDirectory.partnerRooms: đường nội bộ có mã dịch vụ, bỏ mục sai dạng; lỗi thì rỗng', async () => {
    const fetcher = jest.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ rooms: [{ tenantId: OTHER_TENANT, tenantCode: 'cty-b', customerId: MY_ACCOUNT_AT_B }, { tenantId: 'rác', tenantCode: 'x', customerId: ACCOUNT }] }) });
    const directory = new HttpConnectDirectory('http://api:3333', 'service-token', fetcher);
    expect(await directory.partnerRooms(TENANT, STAFF)).toEqual([{ tenantId: OTHER_TENANT, tenantCode: 'cty-b', customerId: MY_ACCOUNT_AT_B }]);
    expect(fetcher).toHaveBeenCalledWith(`http://api:3333/api/platform/internal/v1/connect/partner-rooms/${TENANT}/${STAFF}`, expect.objectContaining({ headers: { 'x-service-token': 'service-token' } }));
    fetcher.mockRejectedValueOnce(new Error('mạng'));
    expect(await directory.partnerRooms(TENANT, STAFF)).toEqual([]);
    expect(parsePartnerRooms({ rooms: 'không phải mảng' })).toEqual([]);
  });
});

describe('ERP Connect: giao sự kiện outbox', () => {
  const event = (type: string, payload: Record<string, unknown>) => ({ id: 'evt-1', type, version: 1 as const, tenantId: TENANT, occurredAt: '2026-12-16T00:00:00.000Z', source: 'platform-connect', correlationId: 'c', payload });

  it('tin mới: khách nhận tín hiệu CHỈ mang id vào phòng riêng, nhân viên qua phòng tenant; không lộ nội dung, tên hay mã nhân viên', () => {
    const delivery = connectDeliveries(event('connect.message.sent', {
      conversationId: 'conv-1', messageId: 'm-1', senderType: 'staff', senderId: STAFF, senderName: 'Nhân viên An', excerpt: 'NỘI DUNG BÍ MẬT', customerRecipientIds: [ACCOUNT, BYSTANDER], staffRecipientIds: [STAFF], recipientPermissions: [], deepLink: '/connect/conv-1',
    }));
    expect(delivery.customers.map((c) => c.room)).toEqual([connectCustomerRoom(TENANT, ACCOUNT), connectCustomerRoom(TENANT, BYSTANDER)]);
    const json = JSON.stringify(delivery.customers);
    for (const secret of ['NỘI DUNG BÍ MẬT', 'Nhân viên An', STAFF, 'deepLink', 'excerpt']) expect(json).not.toContain(secret);
    expect(delivery.customers[0].event).toMatchObject({ event: 'connect.customer.changed', tenantId: TENANT, userId: ACCOUNT, data: { conversationId: 'conv-1', messageId: 'm-1', change: 'message', actorType: 'staff', actorId: null } });
    expect(delivery.staff).toMatchObject({ event: 'connect.staff.changed', tenantId: TENANT });
    expect(JSON.stringify(delivery.staff)).not.toContain('NỘI DUNG BÍ MẬT');
    // Tín tới MỌI nhân viên của tenant chỉ là "có thay đổi, tải lại": không mang mã hội thoại, tin hay khách (khách ngoài phạm vi của nhân viên không được lộ dù chỉ là mã).
    for (const leaked of ['conv-1', 'm-1', STAFF, ACCOUNT]) expect(JSON.stringify(delivery.staff)).not.toContain(leaked);
    expect(delivery.staff?.data).toMatchObject({ conversationId: '', messageId: null, change: 'message', actorId: null });
    // Máy khách web/trợ lý đọc bao thư bằng parseRealtimeEventEnvelope: userId rỗng thì bị bỏ (lỗi cũ: nhân viên phải F5 mới thấy tin khách).
    expect(delivery.staff?.userId).toBe('*');
    expect(() => parseRealtimeEventEnvelope(delivery.staff)).not.toThrow();
    for (const customer of delivery.customers) expect(() => parseRealtimeEventEnvelope(customer.event)).not.toThrow();
  });

  it('connect.notice (thêm vào nhóm, bình chọn): tới đúng khách nhận, KHÔNG mang chữ thông báo, tín hiệu nhân viên không mang mã', () => {
    const delivery = connectDeliveries(event('connect.notice', { conversationId: 'conv-1', kind: 'added', actorName: 'Nhân viên An', groupTitle: 'Nhóm bí mật', text: 'An đã thêm bạn vào nhóm "Nhóm bí mật"', customerRecipientIds: [ACCOUNT] }));
    expect(delivery.customers.map((c) => c.room)).toEqual([connectCustomerRoom(TENANT, ACCOUNT)]);
    for (const secret of ['Nhóm bí mật', 'Nhân viên An', 'thêm bạn']) expect(JSON.stringify(delivery)).not.toContain(secret);
    for (const leaked of ['conv-1', ACCOUNT]) expect(JSON.stringify(delivery.staff)).not.toContain(leaked);
  });

  it('phân công và khách mới chỉ báo nhân viên (không bao giờ tới phòng khách); đổi thành viên/đã đọc báo đúng khách', () => {
    expect(connectDeliveries(event('connect.conversation.assigned', { conversationId: 'c', assigneeUserId: STAFF, customerRecipientIds: [ACCOUNT] })).customers).toEqual([]);
    expect(connectDeliveries(event('connect.customer.registered', { conversationId: 'c', customerId: ACCOUNT })).customers).toEqual([]);
    const read = connectDeliveries(event('connect.conversation.changed', { conversationId: 'c', change: 'read', actorType: 'customer', actorId: ACCOUNT, customerRecipientIds: [BYSTANDER] }));
    expect(read.customers).toHaveLength(1);
    expect(read.customers[0].event.data).toMatchObject({ change: 'read', actorType: 'customer', actorId: ACCOUNT });
    expect(connectDeliveries(event('connect.conversation.changed', { change: 'read' })).customers).toEqual([]);
  });

  it('bộ giao (chưa nối bộ tính người thấy): khách chỉ qua phòng riêng, nhân viên qua phòng tenant, không gọi emitUserEvent (phòng cá nhân của nhân viên)', async () => {
    const gateway = { emitUserEvent: jest.fn(), emitRoomEvent: jest.fn(), disconnectSession: jest.fn() };
    const handler = new RealtimeDeliveryHandler(gateway as never, async (_tenant, op) => op());
    await handler.handle(event('connect.message.sent', { conversationId: 'conv-1', messageId: 'm', senderType: 'customer', senderId: ACCOUNT, customerRecipientIds: [BYSTANDER], staffRecipientIds: [] }));
    expect(gateway.emitUserEvent).not.toHaveBeenCalled();
    expect(gateway.emitRoomEvent.mock.calls.map(([room]) => room)).toEqual([connectCustomerRoom(TENANT, BYSTANDER), tenantRoom(TENANT)]);
    expect(gateway.emitRoomEvent.mock.calls.map(([room]) => room)).not.toContain(connectCustomerRoom(OTHER_TENANT, BYSTANDER));
  });

  const STAFF_B = '66666666-6666-4666-8666-666666666666';
  const OUTSIDER = '77777777-7777-4777-8777-777777777777';

  it('nhân viên thấy được hội thoại: tín hiệu KÈM mã hội thoại qua phòng riêng từng người, không còn phát cho cả công ty; có dòng xem trước của tin', async () => {
    const gateway = { emitUserEvent: jest.fn(), emitRoomEvent: jest.fn(), disconnectSession: jest.fn() };
    const audience = jest.fn(async () => [STAFF, STAFF_B]);
    const handler = new RealtimeDeliveryHandler(gateway as never, async (_tenant, op) => op(), undefined, audience);
    await handler.handle(event('connect.message.sent', { conversationId: 'conv-1', messageId: 'm', senderType: 'customer', senderId: ACCOUNT, excerpt: 'Chào shop', hasAttachments: false, mentionedIds: [STAFF_B], customerRecipientIds: [], staffRecipientIds: [] }));
    expect(audience).toHaveBeenCalledWith(TENANT, 'conv-1');
    const rooms = gateway.emitRoomEvent.mock.calls.map(([room]) => room);
    expect(rooms).toEqual([userRoom(TENANT, STAFF), userRoom(TENANT, STAFF_B)]);
    expect(rooms).not.toContain(tenantRoom(TENANT));
    expect(rooms).not.toContain(userRoom(TENANT, OUTSIDER));
    const [first, second] = gateway.emitRoomEvent.mock.calls.map(([, envelope]) => envelope);
    expect(first).toMatchObject({ event: 'connect.staff.changed', userId: STAFF, data: { conversationId: 'conv-1', messageId: 'm', change: 'message', actorType: 'customer', actorId: ACCOUNT, preview: { excerpt: 'Chào shop', senderType: 'customer', mentionsMe: false } } });
    expect(second.data.preview.mentionsMe).toBe(true);
    for (const envelope of [first, second]) expect(() => parseRealtimeEventEnvelope(envelope)).not.toThrow();
  });

  it('@all trong tin: mọi nhân viên nhận đều có `mentionsMe` (cùng luật đếm @ của máy chủ và chat nội bộ)', async () => {
    const gateway = { emitUserEvent: jest.fn(), emitRoomEvent: jest.fn(), disconnectSession: jest.fn() };
    const handler = new RealtimeDeliveryHandler(gateway as never, async (_tenant, op) => op(), undefined, async () => [STAFF, STAFF_B]);
    await handler.handle(event('connect.message.sent', { conversationId: 'g', messageId: 'm', senderType: 'customer', senderId: ACCOUNT, excerpt: '@all họp nhé', mentionedIds: ['00000000-0000-0000-0000-000000000000'], customerRecipientIds: [] }));
    expect(gateway.emitRoomEvent.mock.calls.map(([, envelope]) => envelope.data.preview.mentionsMe)).toEqual([true, true]);
  });

  it('người được báo tin (cùng luật thông báo đẩy) có `alert` trong tín hiệu: `message` cho tin, `call` cho thẻ cuộc gọi nhỡ; người chỉ thấy (không được báo) thì không; người ngoài người thấy không bao giờ nhận', async () => {
    const gateway = { emitUserEvent: jest.fn(), emitRoomEvent: jest.fn(), disconnectSession: jest.fn() };
    const alerted = jest.fn(async () => [STAFF_B, OUTSIDER]);
    const handler = new RealtimeDeliveryHandler(gateway as never, async (_tenant, op) => op(), undefined, async () => [STAFF, STAFF_B], alerted);
    const payload = { conversationId: 'conv-1', messageId: 'm', senderType: 'customer', senderId: ACCOUNT, excerpt: 'Chào shop', customerRecipientIds: [] };
    await handler.handle(event('connect.message.sent', payload));
    expect(alerted).toHaveBeenCalledWith(TENANT, expect.objectContaining({ messageId: 'm' }));
    const sent = gateway.emitRoomEvent.mock.calls.map(([room, envelope]) => [room, envelope.data.alert]);
    expect(sent).toEqual([[userRoom(TENANT, STAFF), undefined], [userRoom(TENANT, STAFF_B), 'message']]);
    gateway.emitRoomEvent.mockClear();
    await handler.handle(event('connect.message.sent', { ...payload, messageId: 'c', messageKind: 'call' }));
    expect(gateway.emitRoomEvent.mock.calls.map(([, envelope]) => envelope.data.alert)).toEqual([undefined, 'call']);
    // Đổi thành viên, đã đọc: không hỏi người được báo.
    alerted.mockClear();
    await handler.handle(event('connect.conversation.changed', { conversationId: 'conv-1', change: 'read', actorType: 'staff', actorId: STAFF, customerRecipientIds: [] }));
    expect(alerted).not.toHaveBeenCalled();
    // Lỗi tính người được báo: tín hiệu vẫn đi, không ai có `alert`.
    gateway.emitRoomEvent.mockClear();
    const failing = new RealtimeDeliveryHandler(gateway as never, async (_tenant, op) => op(), undefined, async () => [STAFF], async () => { throw new Error('db'); });
    await failing.handle(event('connect.message.sent', payload));
    expect(gateway.emitRoomEvent.mock.calls.map(([room, envelope]) => [room, envelope.data.alert])).toEqual([[userRoom(TENANT, STAFF), undefined]]);
  });

  it('bộ nhớ người được báo: một lần tính cho mỗi tin (tín hiệu và trợ lý dùng chung), lỗi thì tính lại, hết hạn thì tính lại', async () => {
    let now = 0;
    const compute = jest.fn(async (_tenant: string, payload: unknown) => {
      if ((payload as { fail?: boolean }).fail) throw new Error('db');
      return [STAFF];
    });
    const memo = memoConnectRecipients(compute, 1_000, 10, () => now);
    await expect(memo(TENANT, { messageId: 'm1' })).resolves.toEqual([STAFF]);
    await memo(TENANT, { messageId: 'm1' });
    expect(compute).toHaveBeenCalledTimes(1);
    await memo(OTHER_TENANT, { messageId: 'm1' });
    expect(compute).toHaveBeenCalledTimes(2);
    await expect(memo(TENANT, { messageId: 'm2', fail: true })).rejects.toThrow('db');
    await expect(memo(TENANT, { messageId: 'm2', fail: true })).rejects.toThrow('db');
    expect(compute).toHaveBeenCalledTimes(4);
    now = 2_000;
    await memo(TENANT, { messageId: 'm1' });
    expect(compute).toHaveBeenCalledTimes(5);
  });

  it('tin tự xoá: dòng xem trước dùng chữ thay (không lộ nội dung); thẻ cuộc gọi / tin hệ thống: không có xem trước', () => {
    const expiring = connectDeliveries(event('connect.message.sent', { conversationId: 'c', messageId: 'm', senderType: 'customer', senderId: ACCOUNT, excerpt: 'BÍ MẬT', listPreview: 'Tin nhắn tự xoá' }));
    expect(expiring.staffSignal?.preview?.excerpt).toBe('Tin nhắn tự xoá');
    expect(JSON.stringify(expiring.staffSignal)).not.toContain('BÍ MẬT');
    expect(connectDeliveries(event('connect.message.sent', { conversationId: 'c', messageId: 'm', senderType: 'customer', senderId: ACCOUNT, excerpt: 'x', messageKind: 'call' })).staffSignal?.preview).toBeUndefined();
    expect(connectDeliveries(event('connect.message.sent', { conversationId: 'c', messageId: 'm', senderType: 'system', excerpt: 'x' })).staffSignal?.preview).toBeUndefined();
  });

  it('không tính được người thấy (lỗi / null): quay về bản KHÔNG mã tới cả công ty như cũ', async () => {
    for (const audience of [jest.fn(async () => null), jest.fn(async () => { throw new Error('db'); })]) {
      const gateway = { emitUserEvent: jest.fn(), emitRoomEvent: jest.fn(), disconnectSession: jest.fn() };
      const handler = new RealtimeDeliveryHandler(gateway as never, async (_tenant, op) => op(), undefined, audience);
      await handler.handle(event('connect.message.sent', { conversationId: 'conv-1', messageId: 'm', senderType: 'customer', senderId: ACCOUNT, customerRecipientIds: [] }));
      expect(gateway.emitRoomEvent.mock.calls.map(([room]) => room)).toEqual([tenantRoom(TENANT)]);
      expect(gateway.emitRoomEvent.mock.calls[0][1].data.conversationId).toBe('');
    }
  });

  it('đổi thành viên/phụ trách: người thấy ở lần trước và người phụ trách cũ cũng nhận; lần đầu (chưa nhớ) kèm bản không mã cho cả công ty', async () => {
    const gateway = { emitUserEvent: jest.fn(), emitRoomEvent: jest.fn(), disconnectSession: jest.fn() };
    let current = [STAFF, STAFF_B];
    const handler = new RealtimeDeliveryHandler(gateway as never, async (_tenant, op) => op(), undefined, async () => current);
    await handler.handle(event('connect.conversation.changed', { conversationId: 'g', change: 'members', actorType: 'staff', actorId: STAFF, customerRecipientIds: [] }));
    expect(gateway.emitRoomEvent.mock.calls.map(([room]) => room)).toEqual([userRoom(TENANT, STAFF), userRoom(TENANT, STAFF_B), tenantRoom(TENANT)]);
    gateway.emitRoomEvent.mockClear();
    // STAFF_B rời nhóm: vẫn nhận lần này (để bỏ dòng), không cần bản cho cả công ty nữa.
    current = [STAFF];
    await handler.handle(event('connect.conversation.changed', { conversationId: 'g', change: 'members', actorType: 'staff', actorId: STAFF, customerRecipientIds: [] }));
    expect(gateway.emitRoomEvent.mock.calls.map(([room]) => room)).toEqual([userRoom(TENANT, STAFF), userRoom(TENANT, STAFF_B)]);
    gateway.emitRoomEvent.mockClear();
    // Tin mới sau đó: chỉ người đang thấy.
    await handler.handle(event('connect.message.sent', { conversationId: 'g', messageId: 'm', senderType: 'customer', senderId: ACCOUNT, customerRecipientIds: [] }));
    expect(gateway.emitRoomEvent.mock.calls.map(([room]) => room)).toEqual([userRoom(TENANT, STAFF)]);
    gateway.emitRoomEvent.mockClear();
    // Chuyển phụ trách: người phụ trách cũ (trong payload) nhận dù không còn thấy.
    await handler.handle(event('connect.conversation.assigned', { conversationId: 'g', assigneeUserId: STAFF, previousUserId: OUTSIDER }));
    expect(gateway.emitRoomEvent.mock.calls.map(([room]) => room)).toEqual([userRoom(TENANT, STAFF), userRoom(TENANT, OUTSIDER)]);
  });
});
