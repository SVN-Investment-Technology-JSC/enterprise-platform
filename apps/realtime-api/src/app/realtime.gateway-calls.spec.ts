import type { Socket } from 'socket.io';
import { RealtimeGateway, RealtimeOriginPolicy } from './realtime.gateway';

const principal = {
  kind: 'tenant-user' as const,
  tenantId: 'tenant-a',
  tenantSlug: 'a',
  membershipId: 'membership-a',
  userId: 'user-a',
  sessionId: 'session-a',
  email: 'a@example.test',
  displayName: 'A',
  roles: ['tenant-user'],
  permissions: [],
};

function socket() {
  return {
    id: 'socket-a',
    connected: true,
    handshake: { headers: { origin: 'https://erp.example.test', cookie: 'ep_access=signed' } },
    data: {},
    join: jest.fn().mockResolvedValue(undefined),
    emit: jest.fn(),
    disconnect: jest.fn(),
  } as unknown as Socket;
}

function gatewayWith(calls?: Record<string, jest.Mock>) {
  const gateway = new RealtimeGateway(
    { authenticate: jest.fn().mockResolvedValue(principal) },
    new RealtimeOriginPolicy(['https://erp.example.test']),
    { watch: jest.fn(), unwatch: jest.fn() } as never,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    calls as never,
  );
  gateway.server = { local: { to: jest.fn().mockReturnValue({ emit: jest.fn() }) } } as never;
  return gateway;
}

describe('RealtimeGateway: cuộc gọi', () => {
  const body = { conversationId: 'c', media: 'audio' };

  it('socket chưa xác thực thì mọi thao tác gọi bị từ chối và không chạm vào dịch vụ gọi', async () => {
    const invite = jest.fn();
    const gateway = gatewayWith({ invite, forgetSocket: jest.fn().mockResolvedValue(undefined) });
    const ack = await gateway.handleCallInvite(socket(), body);
    expect(ack).toMatchObject({ ok: false, error: 'forbidden' });
    expect(invite).not.toHaveBeenCalled();
  });

  it('chuyển người dùng từ phiên (không từ nội dung), cookie và dữ liệu cho dịch vụ gọi', async () => {
    const invite = jest.fn().mockResolvedValue({ ok: true });
    const gateway = gatewayWith({ invite, forgetSocket: jest.fn().mockResolvedValue(undefined) });
    const client = socket();
    await gateway.handleConnection(client);
    await gateway.handleCallInvite(client, { ...body, userId: 'ke-gian' });
    expect(invite).toHaveBeenCalledWith(principal, 'socket-a', 'ep_access=signed', expect.objectContaining({ conversationId: 'c' }), expect.any(Object));
  });

  it('lỗi bất ngờ của dịch vụ thành {ok:false} chứ không làm sập kết nối; thiếu dịch vụ thì báo chưa bật', async () => {
    const gateway = gatewayWith({ accept: jest.fn().mockRejectedValue(new Error('boom')), forgetSocket: jest.fn().mockResolvedValue(undefined) });
    const client = socket();
    await gateway.handleConnection(client);
    expect(await gateway.handleCallAccept(client, { callId: 'x' })).toMatchObject({ ok: false, error: 'unavailable' });
    const bare = gatewayWith(undefined);
    const other = socket();
    await bare.handleConnection(other);
    expect(await bare.handleCallEnd(other, { callId: 'x' })).toMatchObject({ ok: false, error: 'not_supported' });
  });

  it('socket ngắt thì dọn các cuộc gọi socket đó đang tham gia', async () => {
    const forgetSocket = jest.fn().mockResolvedValue(undefined);
    const gateway = gatewayWith({ forgetSocket });
    const client = socket();
    await gateway.handleConnection(client);
    gateway.handleDisconnect(client);
    expect(forgetSocket).toHaveBeenCalledWith('socket-a', expect.any(Object));
  });
});
