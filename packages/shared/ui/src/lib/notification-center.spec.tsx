import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type {
  NotificationClient,
  NotificationPreference,
  NotificationRecord,
  NotificationSocketHandlers,
  NotificationSyncResult,
  RealtimeEventEnvelope,
} from './notification-client';
import {
  NotificationBell,
  NotificationPreferencesPanel,
  NotificationProvider,
  categoryLabel,
  formatNotificationTime,
  useRealtimeNotifications,
} from './notification-center';
import { sendRealtime, subscribeRealtime, subscribeRealtimeStatus } from './realtime-bus';
import { toast } from './sonner';

jest.mock('./sonner', () => ({
  toast: { info: jest.fn(), error: jest.fn(), success: jest.fn(), warning: jest.fn(), message: jest.fn(), dismiss: jest.fn() },
}));

const first: NotificationRecord = {
  id: 'notification-1',
  module: 'workspace',
  category: 'assignment',
  priority: 'actionable',
  title: 'Công việc mới',
  body: 'Bạn được giao một công việc mới.',
  deepLink: '/workspace#my-work',
  sourceType: 'work-item',
  sourceId: 'work-1',
  aggregateCount: 1,
  createdAt: '2026-10-01T07:00:00.000Z',
  updatedAt: '2026-10-01T07:00:00.000Z',
  sequence: 10,
};

const second: NotificationRecord = {
  ...first,
  id: 'notification-2',
  title: 'Yêu cầu cần duyệt',
  sourceId: 'work-2',
  sequence: 11,
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function fakeClient(overrides: Partial<NotificationClient> = {}) {
  let handlers: NotificationSocketHandlers | undefined;
  const client: NotificationClient = {
    list: jest.fn().mockResolvedValue({ items: [first] }),
    groups: jest.fn().mockResolvedValue([]),
    summary: jest.fn().mockResolvedValue({ unreadCount: 1, lastSequence: 10 }),
    sync: jest.fn().mockResolvedValue({
      resetRequired: false,
      events: [],
      summary: { unreadCount: 1, lastSequence: 10 },
    } satisfies NotificationSyncResult),
    setRead: jest.fn().mockResolvedValue({
      ...first,
      readAt: '2026-10-01T08:00:00.000Z',
      sequence: 11,
    }),
    readAll: jest.fn().mockResolvedValue({ unreadCount: 0, lastSequence: 11 }),
    preferences: jest.fn().mockResolvedValue([]),
    setPreferences: jest.fn().mockImplementation(async (value) => value),
    connect: jest.fn().mockImplementation((nextHandlers: NotificationSocketHandlers) => {
      handlers = nextHandlers;
      return { disconnect: jest.fn() };
    }),
    ...overrides,
  };
  return { client, getHandlers: () => handlers };
}

function Probe() {
  const realtime = useRealtimeNotifications();
  return (
    <div>
      <output aria-label="unread">{realtime.unreadCount}</output>
      <output aria-label="sequence">{realtime.lastSequence}</output>
      <output aria-label="notifications">{realtime.notifications.length}</output>
      <div>{realtime.notifications.map((item) => item.title).join('|')}</div>
      <button type="button" onClick={() => void realtime.markRead(first.id, true)}>
        mark-read
      </button>
      <button
        type="button"
        onClick={() =>
          void realtime.updatePreference({
            module: 'workspace',
            category: 'assignment',
            priority: 'actionable',
            feedEnabled: false,
            toastEnabled: false,
          })
        }
      >
        preference
      </button>
      <button type="button" onClick={() => realtime.setFilter('unread')}>
        unread-filter
      </button>
      <button type="button" onClick={() => void realtime.markAllRead()}>
        mark-all-read
      </button>
    </div>
  );
}

async function renderProvider(client: NotificationClient) {
  const view = render(
    <NotificationProvider client={client}>
      <Probe />
    </NotificationProvider>,
  );
  await waitFor(() => expect(screen.getByText('Công việc mới')).toBeTruthy());
  return view;
}

describe('NotificationProvider', () => {
  it('keeps the tenant notification bell absent when no provider is mounted', () => {
    render(<NotificationBell />);
    expect(screen.queryByRole('button', { name: /Thông báo/ })).toBeNull();
  });

  it('opens an accessible drawer, moves focus inside and closes with Escape', async () => {
    const fixture = fakeClient();
    render(
      <NotificationProvider client={fixture.client}>
        <NotificationBell />
      </NotificationProvider>,
    );
    await waitFor(() => expect(screen.getByRole('button', { name: 'Thông báo, 1 chưa đọc' })).toBeTruthy());

    fireEvent.click(screen.getByRole('button', { name: 'Thông báo, 1 chưa đọc' }));
    expect(screen.getByRole('dialog', { name: 'Thông báo' })).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Đóng thông báo' }));

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Thông báo' })).toBeNull();
  });

  it('closes the drawer when a notification opens a link on the current page', async () => {
    // Đang ở trang Văn thư; liên kết chỉ đổi phần #: trang không tải lại nên ngăn phải tự đóng.
    window.history.pushState({}, '', '/modules/correspondence');
    const onPage = { ...first, module: 'correspondence', deepLink: '/modules/correspondence#letters/letter-1', title: 'Công văn chờ bạn duyệt' };
    const fixture = fakeClient({
      list: jest.fn().mockResolvedValue({ items: [onPage] }),
      setRead: jest.fn().mockResolvedValue({ ...onPage, readAt: '2026-10-01T08:00:00.000Z', sequence: 11 }),
    });
    render(
      <NotificationProvider client={fixture.client}>
        <NotificationBell />
      </NotificationProvider>,
    );
    await waitFor(() => expect(screen.getByRole('button', { name: 'Thông báo, 1 chưa đọc' })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Thông báo, 1 chưa đọc' }));
    fireEvent.click(await screen.findByText('Công văn chờ bạn duyệt'));

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Thông báo' })).toBeNull());
    expect(window.location.hash).toBe('#letters/letter-1');
    window.history.pushState({}, '', '/');
  });

  it('thông báo hệ thống (bảo trì, nghỉ lễ) hiện nhãn "Hệ thống" thay cho nhóm Tài khoản', async () => {
    const system = { ...first, module: 'identity' as const, category: 'system', priority: 'required' as const, title: 'Bảo trì hệ thống', deepLink: '/dashboard?announcement=a1' };
    const fixture = fakeClient({ list: jest.fn().mockResolvedValue({ items: [system] }) });
    render(
      <NotificationProvider client={fixture.client}>
        <NotificationBell />
      </NotificationProvider>,
    );
    await waitFor(() => expect(screen.getByRole('button', { name: 'Thông báo, 1 chưa đọc' })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Thông báo, 1 chưa đọc' }));
    const item = (await screen.findByText('Bảo trì hệ thống')).closest('button') as HTMLElement;
    expect(item.textContent).toContain('Hệ thống');
    expect(item.textContent).not.toContain('Tài khoản');
  });

  it('applies optimistic read state before the REST mutation settles', async () => {
    const pending = deferred<NotificationRecord>();
    const fixture = fakeClient({ setRead: jest.fn(() => pending.promise) });
    await renderProvider(fixture.client);

    fireEvent.click(screen.getByText('mark-read'));

    expect(screen.getByLabelText('unread').textContent).toBe('0');
    expect(fixture.client.setRead).toHaveBeenCalledWith(first.id, true);

    pending.resolve({
      ...first,
      readAt: '2026-10-01T08:00:00.000Z',
      sequence: 11,
    });
    await act(async () => pending.promise);
  });

  it('removes optimistic read-all items from the unread filter before the REST mutation settles', async () => {
    const pending = deferred<{ unreadCount: number; lastSequence: number }>();
    const fixture = fakeClient({ readAll: jest.fn(() => pending.promise) });
    await renderProvider(fixture.client);

    fireEvent.click(screen.getByText('unread-filter'));
    await waitFor(() => expect(fixture.client.list).toHaveBeenLastCalledWith({ limit: 30, unread: true }));
    fireEvent.click(screen.getByText('mark-all-read'));

    expect(screen.getByLabelText('unread').textContent).toBe('0');
    expect(screen.getByLabelText('notifications').textContent).toBe('0');

    pending.resolve({ unreadCount: 0, lastSequence: 11 });
    await act(async () => pending.promise);
  });

  it('deduplicates realtime events by sequence while applying the next event once', async () => {
    const fixture = fakeClient();
    await renderProvider(fixture.client);
    const handlers = fixture.getHandlers();
    expect(handlers).toBeDefined();

    const duplicate: RealtimeEventEnvelope = {
      id: 'event-10',
      event: 'notification.created',
      version: 1,
      tenantId: 'tenant-a',
      userId: 'user-a',
      sequence: 10,
      occurredAt: '2026-10-01T07:00:00.000Z',
      data: { notification: first },
    };
    const next: RealtimeEventEnvelope = {
      ...duplicate,
      id: 'event-11',
      sequence: 11,
      data: { notification: second },
    };

    await act(async () => {
      handlers?.onEvent(duplicate);
      handlers?.onEvent(next);
      handlers?.onEvent(next);
    });

    await waitFor(() => expect(screen.getByText(/Yêu cầu cần duyệt/)).toBeTruthy());
    expect(screen.getByLabelText('unread').textContent).toBe('2');
    expect(screen.getByLabelText('sequence').textContent).toBe('11');
  });

  it('toast chỉ cho thông báo mới: cập nhật chỉ đổi chữ (toastEnabled=false, vd xoá tin) không bật toast dù thông báo chưa đọc', async () => {
    (toast.info as jest.Mock).mockClear();
    const fixture = fakeClient();
    await renderProvider(fixture.client);
    const handlers = fixture.getHandlers();
    const base: RealtimeEventEnvelope = {
      id: 'event-11',
      event: 'notification.updated',
      version: 1,
      tenantId: 'tenant-a',
      userId: 'user-a',
      sequence: 11,
      occurredAt: '2026-10-01T07:05:00.000Z',
      data: { notification: { ...first, title: 'Trao đổi', body: 'Có tin nhắn trong một trao đổi.', sequence: 11 }, toastEnabled: false },
    };
    await act(async () => handlers?.onEvent(base));
    expect(toast.info).not.toHaveBeenCalled();
    // Vẫn cập nhật chữ trong danh sách, giữ nguyên chưa đọc (không cộng thêm).
    await waitFor(() => expect(screen.getByText('Trao đổi')).toBeTruthy());
    expect(screen.getByLabelText('unread').textContent).toBe('1');

    // Thông báo mới (hoặc gộp thêm tin mới) do máy chủ bật toast thì vẫn có toast.
    await act(async () =>
      handlers?.onEvent({ ...base, id: 'event-12', event: 'notification.created', sequence: 12, data: { notification: { ...second, sequence: 12 }, toastEnabled: true } }),
    );
    await waitFor(() => expect(toast.info).toHaveBeenCalledTimes(1));
  });

  it('reloads the list after a reconnect sync that carries a summary event (notifications of a deleted message are gone on the server)', async () => {
    const list = jest.fn().mockResolvedValueOnce({ items: [first, second] }).mockResolvedValue({ items: [second] });
    const fixture = fakeClient({
      list,
      summary: jest.fn().mockResolvedValue({ unreadCount: 2, lastSequence: 11 }),
      sync: jest.fn().mockResolvedValue({
        resetRequired: false,
        events: [
          {
            id: 'event-12',
            event: 'notification.summary-updated',
            version: 1,
            tenantId: 'tenant-a',
            userId: 'user-a',
            sequence: 12,
            occurredAt: '2026-10-01T09:00:00.000Z',
            data: { summary: { unreadCount: 1, lastSequence: 12 } },
          },
        ],
        summary: { unreadCount: 1, lastSequence: 12 },
      } satisfies NotificationSyncResult),
    });
    render(
      <NotificationProvider client={fixture.client}>
        <Probe />
      </NotificationProvider>,
    );
    await waitFor(() => expect(screen.getByLabelText('notifications').textContent).toBe('2'));

    await act(async () => fixture.getHandlers()?.onConnected());

    await waitFor(() => expect(screen.getByLabelText('notifications').textContent).toBe('1'));
    expect(screen.getByLabelText('unread').textContent).toBe('1');
    expect(screen.getByLabelText('sequence').textContent).toBe('12');
  });

  it('routes chat signals to the realtime bus without touching the notification sequence', async () => {
    const fixture = fakeClient();
    await renderProvider(fixture.client);
    const handlers = fixture.getHandlers();
    const heard = jest.fn();
    const status = jest.fn();
    const off = subscribeRealtime(heard);
    const offStatus = subscribeRealtimeStatus(status);

    const chat: RealtimeEventEnvelope = {
      id: 'chat-1:user-a',
      event: 'workspace.chat.changed',
      version: 1,
      tenantId: 'tenant-a',
      userId: 'user-a',
      sequence: 1,
      occurredAt: '2026-10-01T07:00:00.000Z',
      data: { channelId: 'c1' },
    };
    await act(async () => {
      handlers?.onEvent(chat);
    });

    expect(heard).toHaveBeenCalledWith(chat);
    // Sequence của tín hiệu chat (luôn 1) không được kéo lastSequence về 1.
    expect(screen.getByLabelText('sequence').textContent).toBe('10');
    expect(fixture.client.sync).not.toHaveBeenCalled();

    await act(async () => handlers?.onConnected());
    expect(status).toHaveBeenCalledWith(true);
    await act(async () => handlers?.onDisconnected?.());
    expect(status).toHaveBeenCalledWith(false);

    off();
    offStatus();
  });

  it.each(['core.chat.changed', 'core.chat.typing', 'core.presence.changed', 'connect.staff.changed', 'connect.typing', 'connect.customer.changed', 'connect.partner.call'] as const)(
    'routes the core chat signal %s to the bus without touching the notification sequence',
    async (event) => {
      const fixture = fakeClient();
      await renderProvider(fixture.client);
      const heard = jest.fn();
      const off = subscribeRealtime(heard);
      const signal: RealtimeEventEnvelope = {
        id: `${event}-1`,
        event,
        version: 1,
        tenantId: 'tenant-a',
        userId: 'user-a',
        sequence: 1,
        occurredAt: '2026-10-23T07:00:00.000Z',
        data: { conversationId: 'conversation-1' },
      };
      await act(async () => {
        fixture.getHandlers()?.onEvent(signal);
      });
      expect(heard).toHaveBeenCalledWith(signal);
      expect(screen.getByLabelText('sequence').textContent).toBe('10');
      expect(fixture.client.sync).not.toHaveBeenCalled();
      off();
    },
  );

  it('routes procedure comment signals to the bus without touching the notification sequence', async () => {
    const fixture = fakeClient();
    await renderProvider(fixture.client);
    const handlers = fixture.getHandlers();
    const heard = jest.fn();
    const off = subscribeRealtime(heard);

    for (const event of ['procedure.comment.changed', 'procedure.comment.typing', 'procedure.instance.changed'] as const) {
      await act(async () => {
        handlers?.onEvent({
          id: `${event}:1`,
          event,
          version: 1,
          tenantId: 'tenant-a',
          userId: 'user-a',
          sequence: 1,
          occurredAt: '2026-10-01T07:00:00.000Z',
          data: { instanceId: 'i1' },
        });
      });
    }

    expect(heard).toHaveBeenCalledTimes(3);
    expect(screen.getByLabelText('sequence').textContent).toBe('10');
    expect(fixture.client.sync).not.toHaveBeenCalled();
    off();
  });

  it('routes typing signals to the bus too, and exposes the socket sender while mounted', async () => {
    const emit = jest.fn();
    let captured: NotificationSocketHandlers | undefined;
    const fixture = fakeClient({
      connect: jest.fn().mockImplementation((handlers: NotificationSocketHandlers) => {
        captured = handlers;
        return { disconnect: jest.fn(), emit };
      }),
    });
    const view = await renderProvider(fixture.client);
    const heard = jest.fn();
    const off = subscribeRealtime(heard);

    // Có socket thì gửi được lên máy chủ.
    expect(sendRealtime('chat.typing', { typing: true })).toBe(true);
    expect(emit).toHaveBeenCalledWith('chat.typing', { typing: true });

    await act(async () => {
      captured?.onEvent({
        id: 'typing-1',
        event: 'workspace.chat.typing',
        version: 1,
        tenantId: 'tenant-a',
        userId: 'user-a',
        sequence: 1,
        occurredAt: '2026-10-01T07:00:00.000Z',
        data: { typing: true },
      });
    });
    expect(heard).toHaveBeenCalledTimes(1);
    // Sequence cố định 1 của tín hiệu tạm không được kéo lastSequence về 1.
    expect(screen.getByLabelText('sequence').textContent).toBe('10');
    expect(fixture.client.sync).not.toHaveBeenCalled();

    // Gỡ trung tâm thông báo thì không còn gửi được.
    view.unmount();
    expect(sendRealtime('chat.typing', { typing: true })).toBe(false);
    off();
  });

  it('syncs from the last sequence when the socket connects or reconnects', async () => {
    const synced: NotificationSyncResult = {
      resetRequired: false,
      events: [
        {
          id: 'event-11',
          event: 'notification.created',
          version: 1,
          tenantId: 'tenant-a',
          userId: 'user-a',
          sequence: 11,
          occurredAt: '2026-10-01T07:05:00.000Z',
          data: { notification: second },
        },
      ],
      summary: { unreadCount: 2, lastSequence: 11 },
    };
    const fixture = fakeClient({ sync: jest.fn().mockResolvedValue(synced) });
    await renderProvider(fixture.client);

    await act(async () => fixture.getHandlers()?.onConnected());

    await waitFor(() => expect(fixture.client.sync).toHaveBeenCalledWith(10));
    expect(screen.getByLabelText('sequence').textContent).toBe('11');
    expect(screen.getByLabelText('unread').textContent).toBe('2');
  });

  it('reloads the active unread page after a realtime summary update', async () => {
    const list = jest
      .fn()
      .mockResolvedValueOnce({ items: [first] })
      .mockResolvedValueOnce({ items: [first] })
      .mockResolvedValueOnce({ items: [] });
    const fixture = fakeClient({ list });
    await renderProvider(fixture.client);

    fireEvent.click(screen.getByText('unread-filter'));
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));

    await act(async () => {
      fixture.getHandlers()?.onEvent({
        id: 'event-11',
        event: 'notification.summary-updated',
        version: 1,
        tenantId: 'tenant-a',
        userId: 'user-a',
        sequence: 11,
        occurredAt: '2026-10-01T08:00:00.000Z',
        data: { summary: { unreadCount: 0, lastSequence: 11 } },
      });
    });

    await waitFor(() => expect(list).toHaveBeenCalledTimes(3));
    expect(list).toHaveBeenLastCalledWith({ limit: 30, unread: true });
    expect(screen.getByLabelText('notifications').textContent).toBe('0');
    expect(screen.getByLabelText('unread').textContent).toBe('0');
  });

  it('drops notifications the server removed (work finished elsewhere) right away, without waiting for the page reload', async () => {
    // Lần tải lại danh sách sau sự kiện không bao giờ trả về: dòng phải biến mất nhờ `removedNotificationIds`.
    const list = jest
      .fn()
      .mockResolvedValueOnce({ items: [first, second] })
      .mockReturnValue(new Promise(() => undefined));
    const fixture = fakeClient({ list, summary: jest.fn().mockResolvedValue({ unreadCount: 2, lastSequence: 10 }) });
    render(
      <NotificationProvider client={fixture.client}>
        <Probe />
      </NotificationProvider>,
    );
    await waitFor(() => expect(screen.getByLabelText('notifications').textContent).toBe('2'));

    await act(async () => {
      fixture.getHandlers()?.onEvent({
        id: 'event-11',
        event: 'notification.summary-updated',
        version: 1,
        tenantId: 'tenant-a',
        userId: 'user-a',
        sequence: 11,
        occurredAt: '2026-10-01T08:00:00.000Z',
        data: { summary: { unreadCount: 1, lastSequence: 11 }, removedNotificationIds: [first.id] },
      });
    });

    expect(screen.getByLabelText('notifications').textContent).toBe('1');
    expect(screen.getByLabelText('unread').textContent).toBe('1');
  });

  it('normalizes required/actionable preferences before persisting them', async () => {
    const initial: NotificationPreference = {
      module: 'workspace',
      category: 'assignment',
      priority: 'actionable',
      feedEnabled: true,
      toastEnabled: true,
    };
    const fixture = fakeClient({
      preferences: jest.fn().mockResolvedValue([initial]),
      setPreferences: jest.fn().mockImplementation(async (value) => value),
    });
    await renderProvider(fixture.client);

    fireEvent.click(screen.getByText('preference'));

    await waitFor(() => expect(fixture.client.setPreferences).toHaveBeenCalled());
    expect(fixture.client.setPreferences).toHaveBeenLastCalledWith([
      expect.objectContaining({
        module: 'workspace',
        category: 'assignment',
        priority: 'actionable',
        feedEnabled: true,
        toastEnabled: false,
      }),
    ]);
  });
});

describe('NotificationDrawer search and group filter', () => {
  const approval: NotificationRecord = {
    ...first,
    id: 'notification-3',
    module: 'hrm',
    category: 'approval',
    title: 'Có yêu cầu cần phê duyệt',
    body: 'Đơn nghỉ phép của Nguyễn Văn A đang chờ bạn phê duyệt.',
    sourceId: 'hrm-1',
    sequence: 12,
  };

  async function openDrawer(client: NotificationClient) {
    render(
      <NotificationProvider client={client}>
        <NotificationBell />
      </NotificationProvider>,
    );
    await waitFor(() => expect(screen.getByRole('button', { name: /Thông báo, 1 chưa đọc/ })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Thông báo, 1 chưa đọc/ }));
  }

  const searchBox = () => screen.getByRole('searchbox', { name: 'Tìm trong thông báo' });

  it('searches on the server after the user stops typing, ignoring case and accents', async () => {
    jest.useFakeTimers();
    try {
      const fixture = fakeClient({
        list: jest
          .fn()
          .mockResolvedValueOnce({ items: [first, approval] })
          .mockResolvedValue({ items: [approval] }),
      });
      await openDrawer(fixture.client);
      await waitFor(() => expect(screen.getByText('Có yêu cầu cần phê duyệt')).toBeTruthy());

      fireEvent.change(searchBox(), { target: { value: '  phe duyet ' } });
      expect(fixture.client.list).toHaveBeenCalledTimes(1);
      await act(async () => {
        jest.advanceTimersByTime(300);
      });

      await waitFor(() => expect(fixture.client.list).toHaveBeenLastCalledWith({ limit: 30, query: 'phe duyet' }));
      await waitFor(() => expect(screen.queryByText('Công việc mới')).toBeNull());
      expect(screen.getByText('Có yêu cầu cần phê duyệt')).toBeTruthy();
    } finally {
      jest.useRealTimers();
    }
  });

  it('filters by group using the groups the server reports', async () => {
    const fixture = fakeClient({
      groups: jest.fn().mockResolvedValue([
        { module: 'workspace', category: 'assignment' },
        { module: 'hrm', category: 'approval' },
        { module: 'hrm', category: 'request-status' },
      ]),
      list: jest.fn().mockResolvedValue({ items: [first, approval] }),
    });
    await openDrawer(fixture.client);
    await waitFor(() => expect(fixture.client.groups).toHaveBeenCalled());

    fireEvent.click(screen.getByPlaceholderText('Tất cả nhóm'));
    // Module có nhiều loại có thêm mục "cả module"; module một loại chỉ có mục theo loại.
    await waitFor(() => expect(screen.getByText('Nhân sự & Công (tất cả)')).toBeTruthy());
    expect(screen.getByText('Nhân sự & Công · Phê duyệt')).toBeTruthy();
    expect(screen.getByText('Dự án & Công việc · Giao việc')).toBeTruthy();
    expect(screen.queryByText('Dự án & Công việc (tất cả)')).toBeNull();

    fireEvent.click(screen.getByText('Nhân sự & Công · Phê duyệt'));
    await waitFor(() =>
      expect(fixture.client.list).toHaveBeenLastCalledWith({ limit: 30, module: 'hrm', category: 'approval' }),
    );
  });

  it('keeps a realtime notification out of the list when it does not match the active search', async () => {
    jest.useFakeTimers();
    try {
      const fixture = fakeClient({ list: jest.fn().mockResolvedValue({ items: [approval] }) });
      await openDrawer(fixture.client);
      fireEvent.change(searchBox(), { target: { value: 'duyet' } });
      await act(async () => {
        jest.advanceTimersByTime(300);
      });
      await waitFor(() => expect(fixture.client.list).toHaveBeenLastCalledWith({ limit: 30, query: 'duyet' }));

      const handlers = fixture.getHandlers();
      const created = (id: string, sequence: number, notification: NotificationRecord): RealtimeEventEnvelope => ({
        id,
        event: 'notification.created',
        version: 1,
        tenantId: 'tenant-a',
        userId: 'user-a',
        sequence,
        occurredAt: '2026-10-01T09:00:00.000Z',
        data: { notification },
      });
      await act(async () => {
        handlers?.onEvent(created('event-11', 11, { ...second, id: 'other', title: 'Công việc khác', body: 'Không liên quan', sequence: 11 }));
      });
      await act(async () => {
        handlers?.onEvent(created('event-12', 12, { ...approval, id: 'match', title: 'Cần duyệt thêm', sequence: 12 }));
      });

      expect(screen.queryByText('Công việc khác')).toBeNull();
      expect(screen.getByText('Cần duyệt thêm')).toBeTruthy();
    } finally {
      jest.useRealTimers();
    }
  });

  it('ignores a slow response for an older filter when a newer one has already been applied', async () => {
    jest.useFakeTimers();
    try {
      const slow = deferred<{ items: NotificationRecord[] }>();
      const fixture = fakeClient({
        list: jest
          .fn()
          .mockResolvedValueOnce({ items: [first] })
          .mockImplementationOnce(() => slow.promise)
          .mockResolvedValue({ items: [approval] }),
      });
      await openDrawer(fixture.client);
      fireEvent.change(searchBox(), { target: { value: 'cong' } });
      await act(async () => {
        jest.advanceTimersByTime(300);
      });
      fireEvent.change(searchBox(), { target: { value: 'duyet' } });
      await act(async () => {
        jest.advanceTimersByTime(300);
      });
      await waitFor(() => expect(screen.getByText('Có yêu cầu cần phê duyệt')).toBeTruthy());

      slow.resolve({ items: [first] });
      await act(async () => slow.promise);

      expect(screen.queryByText('Công việc mới')).toBeNull();
      expect(screen.getByText('Có yêu cầu cần phê duyệt')).toBeTruthy();
    } finally {
      jest.useRealTimers();
    }
  });

  it('orders notifications by createdAt and formats relative time using createdAt instead of updatedAt', async () => {
    const older: NotificationRecord = {
      ...first,
      id: 'notification-old',
      title: 'Đơn nghỉ phép cũ',
      createdAt: '2026-10-01T07:00:00.000Z',
      updatedAt: '2026-10-26T13:49:18.000Z',
      readAt: '2026-10-26T13:49:18.000Z',
      sequence: 9,
    };
    const newer: NotificationRecord = {
      ...first,
      id: 'notification-new',
      title: 'Đơn giải trình mới',
      createdAt: '2026-10-26T06:50:40.000Z',
      updatedAt: '2026-10-26T06:50:40.000Z',
      sequence: 12,
    };
    const fixture = fakeClient({
      list: jest.fn().mockResolvedValue({ items: [newer, older] }),
    });
    await openDrawer(fixture.client);
    await waitFor(() => expect(screen.getByText('Đơn giải trình mới')).toBeTruthy());

    const items = screen.getAllByRole('button').filter((btn) =>
      btn.textContent?.includes('Đơn'),
    );
    expect(items[0]?.textContent).toContain('Đơn giải trình mới');
    expect(items[1]?.textContent).toContain('Đơn nghỉ phép cũ');

    const times = document.querySelectorAll('time');
    const dateTimes = Array.from(times).map((t) => t.getAttribute('dateTime'));
    expect(dateTimes).toContain('2026-10-26T06:50:40.000Z');
    expect(dateTimes).toContain('2026-10-01T07:00:00.000Z');
    expect(dateTimes).not.toContain('2026-10-26T13:49:18.000Z');

    // Realtime update của thông báo cũ (cập nhật updatedAt mới hơn) không được kéo thông báo cũ lên trước thông báo mới
    const handlers = fixture.getHandlers();
    await act(async () => {
      handlers?.onEvent({
        id: 'event-update',
        event: 'notification.updated',
        version: 1,
        tenantId: 'tenant-a',
        userId: 'user-a',
        sequence: 13,
        occurredAt: '2026-10-26T14:00:00.000Z',
        data: {
          notification: {
            ...older,
            updatedAt: '2026-10-26T14:00:00.000Z',
            sequence: 13,
          },
        },
      });
    });

    const itemsAfter = screen.getAllByRole('button').filter((btn) =>
      btn.textContent?.includes('Đơn'),
    );
    expect(itemsAfter[0]?.textContent).toContain('Đơn giải trình mới');
    expect(itemsAfter[1]?.textContent).toContain('Đơn nghỉ phép cũ');
  });
});

describe('categoryLabel', () => {
  it('shows Vietnamese labels for known categories and keeps unknown technical codes', () => {
    expect(categoryLabel('assignment')).toBe('Giao việc');
    expect(categoryLabel('low-stock')).toBe('Tồn kho thấp');
    expect(categoryLabel('calendar-reminder')).toBe('Nhắc lịch');
    expect(categoryLabel('request-comment')).toBe('Trao đổi đơn từ');
    expect(categoryLabel('wall-post')).toBe('Bài viết mới trên Tường công ty');
    expect(categoryLabel('announcement')).toBe('Thông báo và bài cần đọc');
    expect(categoryLabel('system')).toBe('Thông báo hệ thống');
    expect(categoryLabel('new-category')).toBe('new-category');
  });
});

describe('formatNotificationTime', () => {
  const now = new Date(2026, 9, 28, 14, 30, 0); // 28/10/2026 14:30:00

  it('handles empty and invalid input safely', () => {
    expect(formatNotificationTime(null, now)).toBe('');
    expect(formatNotificationTime(undefined, now)).toBe('');
    expect(formatNotificationTime('', now)).toBe('');
    expect(formatNotificationTime('khong-hop-le', now)).toBe('khong-hop-le');
  });

  it('formats same-day notifications with hour and relative time', () => {
    const justNow = new Date(2026, 9, 28, 14, 29, 45).toISOString();
    expect(formatNotificationTime(justNow, now)).toBe('vừa xong');

    const minutesAgo = new Date(2026, 9, 28, 14, 15, 0).toISOString();
    expect(formatNotificationTime(minutesAgo, now)).toBe('15 phút trước');

    const hoursAgo = new Date(2026, 9, 28, 11, 30, 0).toISOString();
    expect(formatNotificationTime(hoursAgo, now)).toBe('3 giờ trước');
  });

  it('formats yesterday notifications with hour and "hôm qua"', () => {
    const yesterday = new Date(2026, 9, 27, 7, 45, 0).toISOString();
    expect(formatNotificationTime(yesterday, now)).toBe('07:45 · hôm qua');
  });

  it('formats older notifications with hour and date dd/mm/yyyy', () => {
    const older = new Date(2026, 9, 25, 8, 5, 0).toISOString();
    expect(formatNotificationTime(older, now)).toBe('08:05 · 25/10/2026');
  });
});

describe('Tùy chọn nhận thông báo theo phân hệ', () => {
  const catalog = [
    { module: 'workspace', category: 'assignment', priority: 'actionable' },
    { module: 'workspace', category: 'comment', priority: 'informational' },
    { module: 'hrm', category: 'approval', priority: 'actionable' },
    { module: 'identity', category: 'security', priority: 'required' },
  ] as const;

  async function openPreferences(overrides: Partial<NotificationClient> = {}) {
    const fixture = fakeClient({ preferenceCatalog: jest.fn().mockResolvedValue(catalog), ...overrides });
    render(
      <NotificationProvider client={fixture.client}>
        <NotificationBell />
      </NotificationProvider>,
    );
    fireEvent.click(await screen.findByRole('button', { name: /thông báo/i }));
    fireEvent.click(await screen.findByRole('button', { name: 'Tùy chọn thông báo' }));
    return fixture;
  }

  it('liệt kê đủ mọi phân hệ và loại từ danh mục backend, kể cả loại chưa từng nhận', async () => {
    await openPreferences();
    expect(await screen.findByLabelText('Nhận thông báo của Dự án & Công việc')).toBeTruthy();
    expect(screen.getByLabelText('Nhận thông báo của Tài khoản')).toBeTruthy();
    expect(document.querySelector('[data-module="hrm"]')).toBeTruthy();
  });

  it('tắt cả phân hệ: lưu một dòng "cả phân hệ" (category *) tắt cả trung tâm và popup', async () => {
    const fixture = await openPreferences();
    fireEvent.click(await screen.findByLabelText('Nhận thông báo của Dự án & Công việc'));
    await waitFor(() => expect(fixture.client.setPreferences).toHaveBeenCalled());
    expect(fixture.client.setPreferences).toHaveBeenLastCalledWith(
      expect.arrayContaining([
        expect.objectContaining({ module: 'workspace', category: '*', feedEnabled: false, toastEnabled: false }),
      ]),
    );
  });

  it('phân hệ đã tắt: hiện ghi chú và loại thông tin hiện giá trị đang có hiệu lực (tắt), loại cần xử lý vẫn giữ trung tâm', async () => {
    await openPreferences({
      preferences: jest.fn().mockResolvedValue([
        { module: 'workspace', category: '*', priority: 'informational', feedEnabled: false, toastEnabled: false },
      ]),
    });
    expect(await screen.findByText(/Đã tắt: không nhận thông báo thông tin/)).toBeTruthy();
    const section = document.querySelector('[data-module="workspace"]') as HTMLElement;
    const boxes = Array.from(section.querySelectorAll('section input[type="checkbox"]')) as HTMLInputElement[];
    // Thứ tự theo nhãn: Giao việc (cần xử lý: trung tâm khoá bật, popup tắt), Trao đổi (thông tin: cả hai tắt).
    expect(boxes.map((box) => box.checked)).toEqual([true, false, false, false]);
  });
});

describe('NotificationPreferencesPanel (trang tùy chọn riêng của trợ lý)', () => {
  it('hiện bảng tùy chọn gom theo phân hệ mà không cần mở ngăn thông báo', async () => {
    const fixture = fakeClient({
      preferenceCatalog: jest.fn().mockResolvedValue([
        { module: 'workspace', category: 'assignment', priority: 'actionable' },
        { module: 'hrm', category: 'approval', priority: 'actionable' },
      ]),
    });
    render(
      <NotificationProvider client={fixture.client}>
        <NotificationPreferencesPanel />
      </NotificationProvider>,
    );
    expect(await screen.findByLabelText('Nhận thông báo của Dự án & Công việc')).toBeTruthy();
    expect(document.querySelector('[data-module="hrm"]')).toBeTruthy();
  });
});

describe('cài đặt thông báo: nhóm "Mời họp trực tuyến"', () => {
  it('có trong phân hệ Chat nội bộ, nhãn tiếng Việt, mặc định bật cả chuông lẫn popup', async () => {
    const { buildPreferenceSections, categoryLabel } = await import('./notification-center');
    const sections = buildPreferenceSections([], [{ module: 'chat', category: 'meeting', priority: 'actionable' }], []);
    const chat = sections.find((section) => section.module === 'chat');
    expect(chat?.muted).toBe(false);
    expect(chat?.rows).toContainEqual(expect.objectContaining({ category: 'meeting', feedEnabled: true, toastEnabled: true }));
    expect(categoryLabel('meeting')).toBe('Mời họp trực tuyến');
  });
});
