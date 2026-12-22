import { CustomerTokens } from '@enterprise-platform/platform-connect/tokens';
import type { Socket } from 'socket.io';
import { parseRealtimeEventEnvelope } from '@enterprise-platform/contracts-realtime';
import { RealtimeDeliveryHandler } from './realtime-delivery';
import { RealtimeConnect, connectCustomerRoom, connectDeliveries } from './realtime-connect';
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

describe('SVN Connect: socket khách', () => {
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

describe('SVN Connect: giao sự kiện outbox', () => {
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

  it('bộ giao: khách chỉ qua phòng riêng, nhân viên qua phòng tenant, không gọi emitUserEvent (phòng cá nhân của nhân viên)', async () => {
    const gateway = { emitUserEvent: jest.fn(), emitRoomEvent: jest.fn(), disconnectSession: jest.fn() };
    const handler = new RealtimeDeliveryHandler(gateway as never, async (_tenant, op) => op());
    await handler.handle(event('connect.message.sent', { conversationId: 'conv-1', messageId: 'm', senderType: 'customer', senderId: ACCOUNT, customerRecipientIds: [BYSTANDER], staffRecipientIds: [] }));
    expect(gateway.emitUserEvent).not.toHaveBeenCalled();
    expect(gateway.emitRoomEvent.mock.calls.map(([room]) => room)).toEqual([connectCustomerRoom(TENANT, BYSTANDER), tenantRoom(TENANT)]);
    expect(gateway.emitRoomEvent.mock.calls.map(([room]) => room)).not.toContain(connectCustomerRoom(OTHER_TENANT, BYSTANDER));
  });
});
