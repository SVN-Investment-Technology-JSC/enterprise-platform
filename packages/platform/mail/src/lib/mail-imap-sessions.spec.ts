import type { ImapFlow } from 'imapflow';
import { ImapSessions, type ImapConnection } from './mail-imap-sessions.js';

const connection = (password = 'p'): ImapConnection => ({
  host: '203.0.113.1',
  port: 993,
  security: 'ssl',
  servername: 'mail.x.vn',
  allowInvalidCertificate: false,
  username: 'u',
  password,
});

class FakeClient {
  usable = true;
  closed = false;
  handlers = new Map<string, () => void>();
  constructor(
    readonly failWith?: unknown,
    private readonly onConnect?: () => void,
  ) {}
  on(event: string, handler: () => void) {
    this.handlers.set(event, handler);
    return this;
  }
  async connect() {
    this.onConnect?.();
    if (this.failWith) throw this.failWith;
  }
  async logout() {
    this.usable = false;
    this.closed = true;
  }
  close() {
    this.usable = false;
    this.closed = true;
  }
}

describe('ImapSessions', () => {
  it('dùng chung một kết nối cho mọi yêu cầu của một hộp thư, xếp hàng tuần tự', async () => {
    const clients: FakeClient[] = [];
    const sessions = new ImapSessions({ connect: () => (clients[clients.push(new FakeClient()) - 1] as unknown as ImapFlow) });
    const order: number[] = [];
    await Promise.all([
      sessions.withClient('k', connection(), async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        order.push(1);
      }),
      sessions.withClient('k', connection(), async () => {
        order.push(2);
      }),
    ]);
    expect(clients).toHaveLength(1);
    expect(order).toEqual([1, 2]);
    await sessions.closeAll();
    expect(clients[0]!.closed).toBe(true);
  });

  it('đổi mật khẩu thì mở kết nối mới', async () => {
    const clients: FakeClient[] = [];
    const sessions = new ImapSessions({ connect: () => (clients[clients.push(new FakeClient()) - 1] as unknown as ImapFlow) });
    await sessions.withClient('k', connection('a'), async () => undefined);
    await sessions.withClient('k', connection('b'), async () => undefined);
    expect(clients).toHaveLength(2);
    expect(clients[0]!.closed).toBe(true);
    await sessions.closeAll();
  });

  it('mỗi người tối đa N kết nối đồng thời: vượt thì đóng kết nối dùng lâu nhất của người đó, người khác không bị đụng', async () => {
    const clients = new Map<string, FakeClient>();
    let next = '';
    let tick = 0;
    const sessions = new ImapSessions({
      maxPerOwner: 2,
      now: () => (tick += 1),
      connect: () => {
        const client = new FakeClient();
        clients.set(next, client);
        return client as unknown as ImapFlow;
      },
    });
    const open = async (key: string, owner: string) => {
      next = key;
      await sessions.withClient(key, connection(key), async () => undefined, owner);
    };
    await open('a1', 'alice');
    await open('a2', 'alice');
    await open('b1', 'bob');
    await open('a3', 'alice');
    expect(clients.get('a1')!.closed).toBe(true);
    expect(clients.get('a2')!.closed).toBe(false);
    expect(clients.get('b1')!.closed).toBe(false);
    expect(sessions.size).toBe(3);
    await sessions.closeAll();
  });

  it('nối hỏng thì nghỉ, không thử lại dồn dập; sai mật khẩu nghỉ rất lâu và đổi mật khẩu thì thử lại', async () => {
    let now = 1_000;
    let attempts = 0;
    const sessions = new ImapSessions({
      now: () => now,
      connect: () => {
        attempts += 1;
        return new FakeClient({ authenticationFailed: true }) as unknown as ImapFlow;
      },
    });
    await expect(sessions.withClient('k', connection('sai'), async () => undefined)).rejects.toMatchObject({ authenticationFailed: true });
    await expect(sessions.withClient('k', connection('sai'), async () => undefined)).rejects.toMatchObject({ code: 'MAIL_BACKOFF' });
    now += 600_000;
    await expect(sessions.withClient('k', connection('sai'), async () => undefined)).rejects.toMatchObject({ code: 'MAIL_BACKOFF' });
    expect(attempts).toBe(1);
    await expect(sessions.withClient('k', connection('dung-roi'), async () => undefined)).rejects.toMatchObject({ authenticationFailed: true });
    expect(attempts).toBe(2);
  });

  it('lỗi mạng nghỉ ngắn rồi cho thử lại', async () => {
    let now = 1_000;
    let attempts = 0;
    const sessions = new ImapSessions({
      now: () => now,
      connect: () => {
        attempts += 1;
        return new FakeClient({ code: 'ECONNREFUSED' }) as unknown as ImapFlow;
      },
    });
    await expect(sessions.withClient('k', connection(), async () => undefined)).rejects.toMatchObject({ code: 'ECONNREFUSED' });
    await expect(sessions.withClient('k', connection(), async () => undefined)).rejects.toMatchObject({ code: 'MAIL_BACKOFF' });
    now += 6_000;
    await expect(sessions.withClient('k', connection(), async () => undefined)).rejects.toMatchObject({ code: 'ECONNREFUSED' });
    expect(attempts).toBe(2);
  });
});
