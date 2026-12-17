import type { TenantUserPrincipal } from '@enterprise-platform/contracts-identity';
import type {
  CallAck,
  CallPushCancelledPayload,
  CallPushIncomingPayload,
  RealtimeEventEnvelope,
} from '@enterprise-platform/contracts-realtime';
import type { IntegrationEventEnvelope } from '@enterprise-platform/contracts-integration';
import type { ChatTypingRecipients } from '@enterprise-platform/contracts-chat';
import { InMemoryCallStore } from './realtime-call-store';
import { callPushEnabled, RabbitCallPush } from './realtime-call-push';
import type { CallPushPort } from './realtime-call-ports';
import { RealtimeCalls, TEST_RING_DELAY_MS, TEST_RING_MIN_INTERVAL_MS, type RealtimeCallsOptions } from './realtime-calls';

const T = 'tenant-1';
const CONV = '11111111-1111-4111-8111-111111111111';
const U = {
  an: 'aaaaaaaa-0000-4000-8000-000000000001',
  binh: 'aaaaaaaa-0000-4000-8000-000000000002',
  chi: 'aaaaaaaa-0000-4000-8000-000000000003',
  dung: 'aaaaaaaa-0000-4000-8000-000000000004',
};
const principal = (userId: string): TenantUserPrincipal =>
  ({ tenantId: T, userId, sessionId: `s-${userId}`, displayName: userId }) as unknown as TenantUserPrincipal;

type Pushed =
  | { kind: 'incoming'; tenantId: string; payload: CallPushIncomingPayload }
  | { kind: 'cancelled'; tenantId: string; payload: CallPushCancelledPayload };

function setup(options: RealtimeCallsOptions & { throwing?: boolean } = {}) {
  let clock = 1_800_000_000_000;
  const pushed: Pushed[] = [];
  const timers: { fn: () => void; at: number; cancelled: boolean }[] = [];
  const conversations = new Map<string, ChatTypingRecipients | null>();
  const store = new InMemoryCallStore(() => clock);
  const push: CallPushPort = {
    incoming: (tenantId, payload) => {
      if (options.throwing) throw new Error('push boom');
      pushed.push({ kind: 'incoming', tenantId, payload });
    },
    cancelled: (tenantId, payload) => {
      if (options.throwing) throw new Error('push boom');
      pushed.push({ kind: 'cancelled', tenantId, payload });
    },
  };
  const { throwing: _throwing, ...rest } = options;
  void _throwing;
  const calls = new RealtimeCalls(
    store,
    { recipients: async (_cookie, conversationId) => conversations.get(conversationId) ?? null },
    {
      muteParticipant: async () => undefined,
      removeParticipant: async () => undefined,
      deleteRoom: async () => undefined,
    },
    { existing: async (_cookie, ids) => new Set(ids) },
    { ringTimeoutMs: 45_000, push, ...rest },
    () => clock,
    (fn, ms) => {
      const timer = { fn, at: clock + ms, cancelled: false };
      timers.push(timer);
      return () => {
        timer.cancelled = true;
      };
    },
  );
  const events: RealtimeEventEnvelope[] = [];
  const emit = { user: async (event: RealtimeEventEnvelope) => void events.push(event) };
  const advance = async (ms: number) => {
    clock += ms;
    for (const timer of timers.filter((entry) => !entry.cancelled && entry.at <= clock)) {
      timer.cancelled = true;
      timer.fn();
    }
    await new Promise((resolve) => setImmediate(resolve));
  };
  const incoming = () => pushed.filter((p): p is Extract<Pushed, { kind: 'incoming' }> => p.kind === 'incoming');
  const cancelled = () => pushed.filter((p): p is Extract<Pushed, { kind: 'cancelled' }> => p.kind === 'cancelled');
  return { calls, emit, events, conversations, store, pushed, incoming, cancelled, advance, now: () => clock };
}

const ok = (ack: CallAck) => {
  if (!ack.ok) throw new Error(`expected ok, got ${ack.error}`);
  return ack;
};

async function started(s: ReturnType<typeof setup>, userIds: string[] = [U.binh], media: 'audio' | 'video' = 'audio') {
  s.conversations.set(CONV, { audience: 'members', userIds });
  return ok(await s.calls.invite(principal(U.an), 'sock-an', 'cookie', { conversationId: CONV, media }, s.emit)).call.callId;
}

describe('đẩy FCM khi có người được mời vào cuộc gọi', () => {
  it('gọi 1-1: đẩy cho người nhận, không đẩy cho người gọi, kèm thông tin cuộc gọi và hạn chuông', async () => {
    const s = setup();
    const callId = await started(s, [U.binh], 'video');
    expect(s.incoming()).toHaveLength(1);
    expect(s.incoming()[0]).toEqual({
      kind: 'incoming',
      tenantId: T,
      payload: {
        callId,
        conversationId: CONV,
        media: 'video',
        fromUserId: U.an,
        participantCount: 2,
        ringTimeoutMs: 45_000,
        expiresAt: new Date(s.now() + 45_000).toISOString(),
        recipientUserIds: [U.binh],
      },
    });
  });

  it('đẩy cả khi người nhận đang có socket/trợ lý (ringOn desktop): điện thoại vẫn đổ chuông', async () => {
    const s = setup({ ringDevices: { desktopOnline: async () => true } });
    await started(s);
    expect(s.incoming()[0]?.payload.recipientUserIds).toEqual([U.binh]);
  });

  it('người đang bận không được đẩy; mọi người đều bận thì không đẩy gì', async () => {
    const s = setup();
    s.conversations.set(CONV, { audience: 'members', userIds: [U.binh, U.chi] });
    await s.store.claimUser(T, U.chi, 'cuoc-khac', 60_000);
    ok(await s.calls.invite(principal(U.an), 's', 'c', { conversationId: CONV, media: 'audio' }, s.emit));
    expect(s.incoming()).toHaveLength(1);
    expect(s.incoming()[0]?.payload.recipientUserIds).toEqual([U.binh]);
    expect(s.incoming()[0]?.payload.participantCount).toBe(2);

    const all = setup();
    all.conversations.set(CONV, { audience: 'members', userIds: [U.binh] });
    await all.store.claimUser(T, U.binh, 'cuoc-khac', 60_000);
    await all.calls.invite(principal(U.an), 's', 'c', { conversationId: CONV, media: 'audio' }, all.emit);
    expect(all.pushed).toHaveLength(0);
  });

  it('mời thêm giữa cuộc: đẩy cho người vừa được mời (không cho người đang bận, không cho chủ phòng), fromUserId là chủ phòng', async () => {
    const s = setup();
    const callId = await started(s);
    await s.calls.accept(principal(U.binh), 'sock-binh', { callId }, s.emit);
    await s.store.claimUser(T, U.dung, 'cuoc-khac', 60_000);
    ok(await s.calls.add(principal(U.an), 'c', { callId, userIds: [U.chi, U.dung, U.an] }, s.emit));
    const added = s.incoming().at(-1)!;
    expect(added.payload.recipientUserIds).toEqual([U.chi]);
    expect(added.payload.fromUserId).toBe(U.an);
    expect(added.payload.callId).toBe(callId);
    expect(added.payload.participantCount).toBe(3);
    expect(s.incoming()).toHaveLength(2);
  });
});

describe('đẩy FCM huỷ chuông', () => {
  it('người nhận máy ở một nơi: điện thoại (thiết bị khác) của chính họ nhận huỷ kèm handledBy=self, lý do accepted', async () => {
    const s = setup();
    const callId = await started(s);
    await s.calls.accept(principal(U.binh), 'sock-binh', { callId }, s.emit);
    expect(s.cancelled()).toEqual([
      { kind: 'cancelled', tenantId: T, payload: { callId, reason: 'accepted', handledBy: 'self', recipientUserIds: [U.binh] } },
    ]);
  });

  it('người nhận từ chối: huỷ cho chính họ (declined, self)', async () => {
    const s = setup();
    const callId = await started(s);
    await s.calls.decline(principal(U.binh), { callId }, s.emit);
    expect(s.cancelled()).toEqual([
      { kind: 'cancelled', tenantId: T, payload: { callId, reason: 'declined', handledBy: 'self', recipientUserIds: [U.binh] } },
    ]);
  });

  it('nhóm: một người nhận máy thì người khác vẫn đang đổ chuông, không bị huỷ', async () => {
    const s = setup();
    const callId = await started(s, [U.binh, U.chi]);
    await s.calls.accept(principal(U.binh), 'sock-binh', { callId }, s.emit);
    expect(s.cancelled().flatMap((c) => c.payload.recipientUserIds)).toEqual([U.binh]);
  });

  it('người gọi huỷ khi chưa ai nhận: mọi người còn được mời nhận huỷ (cancelled), không kèm handledBy', async () => {
    const s = setup();
    const callId = await started(s, [U.binh, U.chi]);
    await s.calls.end(principal(U.an), { callId }, s.emit);
    expect(s.cancelled()).toHaveLength(1);
    expect(s.cancelled()[0]!.payload).toEqual({ callId, reason: 'cancelled', recipientUserIds: [U.binh, U.chi] });
    expect(s.cancelled()[0]!.payload).not.toHaveProperty('handledBy');
  });

  it('hết giờ chuông: huỷ với lý do timeout cho người chưa trả lời', async () => {
    const s = setup();
    const callId = await started(s, [U.binh, U.chi]);
    await s.calls.decline(principal(U.chi), { callId }, s.emit);
    await s.advance(45_000);
    const timeout = s.cancelled().filter((c) => c.payload.reason === 'timeout');
    expect(timeout).toHaveLength(1);
    expect(timeout[0]!.payload).toEqual({ callId, reason: 'timeout', recipientUserIds: [U.binh] });
  });

  it('chủ phòng kết thúc cho tất cả khi còn người đang được mời: người đó nhận huỷ (ended)', async () => {
    const s = setup();
    const callId = await started(s, [U.binh, U.chi]);
    await s.calls.accept(principal(U.binh), 'sock-binh', { callId }, s.emit);
    await s.calls.end(principal(U.an), { callId, all: true }, s.emit);
    const last = s.cancelled().at(-1)!;
    expect(last.payload).toEqual({ callId, reason: 'ended', recipientUserIds: [U.chi] });
  });

  it('nhận lần hai hoặc từ chối khi đã không còn được mời thì không đẩy huỷ nữa', async () => {
    const s = setup();
    const callId = await started(s);
    await s.calls.accept(principal(U.binh), 'sock-binh', { callId }, s.emit);
    const before = s.cancelled().length;
    await s.calls.accept(principal(U.binh), 'sock-binh-2', { callId }, s.emit);
    await s.calls.decline(principal(U.binh), { callId }, s.emit);
    expect(s.cancelled()).toHaveLength(before);
  });
});

describe('lỗi đẩy FCM không ảnh hưởng cuộc gọi', () => {
  it('bộ đẩy ném lỗi: gọi, nhận, từ chối, hết giờ vẫn chạy bình thường và tín hiệu socket vẫn đi', async () => {
    const s = setup({ throwing: true });
    const callId = await started(s, [U.binh, U.chi]);
    expect(s.events.filter((e) => e.event === 'call.incoming')).toHaveLength(2);
    ok(await s.calls.accept(principal(U.binh), 'sock-binh', { callId }, s.emit));
    ok(await s.calls.decline(principal(U.chi), { callId }, s.emit));
    const ended = ok(await s.calls.end(principal(U.an), { callId, all: true }, s.emit));
    expect(ended.call.status).toBe('ended');
    await s.advance(60_000);
  });

  it('không cấu hình push (tắt bằng CALL_PUSH_ENABLED=false) thì không đẩy gì và cuộc gọi vẫn chạy', async () => {
    let clock = 1;
    const calls = new RealtimeCalls(
      new InMemoryCallStore(() => clock),
      { recipients: async () => ({ audience: 'members', userIds: [U.binh] }) },
      { muteParticipant: async () => undefined, removeParticipant: async () => undefined, deleteRoom: async () => undefined },
      { existing: async (_c, ids) => new Set(ids) },
      { ringTimeoutMs: 45_000 },
      () => clock,
      () => () => undefined,
    );
    clock += 1;
    const ack = await calls.invite(principal(U.an), 's', 'c', { conversationId: CONV, media: 'audio' }, { user: async () => undefined });
    expect(ack.ok).toBe(true);
  });
});

describe('"Thử cuộc gọi đến" (testRing)', () => {
  it('hẹn gửi một push thử tới CHÍNH người bấm sau 10 giây, đánh dấu test, rồi tắt chuông khi hết giờ', async () => {
    const s = setup();
    expect(s.calls.testRing(principal(U.binh))).toEqual({ ok: true, delayMs: TEST_RING_DELAY_MS });
    expect(s.pushed).toHaveLength(0);
    await s.advance(TEST_RING_DELAY_MS);
    expect(s.incoming()).toHaveLength(1);
    const payload = s.incoming()[0]!.payload;
    expect(payload).toMatchObject({ media: 'audio', ringTimeoutMs: 45_000, recipientUserIds: [U.binh], test: true });
    expect(payload.fromUserId).not.toBe(U.binh);
    expect(payload.expiresAt).toBe(new Date(s.now() + 45_000).toISOString());
    await s.advance(45_000);
    expect(s.cancelled()).toHaveLength(1);
    expect(s.cancelled()[0]!.payload).toMatchObject({ callId: payload.callId, reason: 'timeout', recipientUserIds: [U.binh] });
  });

  it('chống bấm dồn: lần thứ hai trong 20 giây bị từ chối, sau đó thử lại được; người khác không bị ảnh hưởng', async () => {
    const s = setup();
    expect(s.calls.testRing(principal(U.binh)).ok).toBe(true);
    expect(s.calls.testRing(principal(U.binh))).toEqual({ ok: false, error: 'too_soon' });
    expect(s.calls.testRing(principal(U.chi)).ok).toBe(true);
    await s.advance(TEST_RING_MIN_INTERVAL_MS);
    expect(s.calls.testRing(principal(U.binh)).ok).toBe(true);
  });

  it('không có cổng push (CALL_PUSH_ENABLED=false) hoặc tắt tính năng gọi thì báo unavailable', () => {
    const noPush = new RealtimeCalls(
      new InMemoryCallStore(() => 1),
      { recipients: async () => null },
      { muteParticipant: async () => undefined, removeParticipant: async () => undefined, deleteRoom: async () => undefined },
      { existing: async (_c, ids) => new Set(ids) },
      { ringTimeoutMs: 45_000 },
      () => 1,
      () => () => undefined,
    );
    expect(noPush.testRing(principal(U.binh))).toEqual({ ok: false, error: 'unavailable' });
    expect(setup({ enabled: false }).calls.testRing(principal(U.binh))).toEqual({ ok: false, error: 'unavailable' });
  });
});

describe('RabbitCallPush', () => {
  const incomingPayload: CallPushIncomingPayload = {
    callId: 'cccccccc-0000-4000-8000-000000000001',
    conversationId: CONV,
    media: 'audio',
    fromUserId: U.an,
    participantCount: 2,
    ringTimeoutMs: 45_000,
    expiresAt: '2026-12-05T10:00:45.000Z',
    recipientUserIds: [U.binh],
  };
  const flush = async () => {
    for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setImmediate(resolve));
  };

  it('phát sự kiện tích hợp đúng loại/tenant/payload, bất đồng bộ', async () => {
    const published: IntegrationEventEnvelope[] = [];
    const push = new RabbitCallPush({ publish: async (event) => void published.push(event) });
    push.incoming(T, incomingPayload);
    push.cancelled(T, { callId: incomingPayload.callId, reason: 'accepted', handledBy: 'self', recipientUserIds: [U.binh] });
    expect(published).toHaveLength(0);
    await flush();
    expect(published.map((e) => e.type)).toEqual(['core.call.push.incoming', 'core.call.push.cancelled']);
    expect(published[0]).toMatchObject({ tenantId: T, source: 'realtime-api', version: 1, correlationId: incomingPayload.callId, payload: incomingPayload });
    expect(published[0]!.id).not.toBe(published[1]!.id);
  });

  it('không có người nhận thì không phát', async () => {
    const publish = jest.fn(async () => undefined);
    const push = new RabbitCallPush({ publish });
    push.incoming(T, { ...incomingPayload, recipientUserIds: [] });
    await flush();
    expect(publish).not.toHaveBeenCalled();
  });

  it('phát lỗi thì thử lại một lần; vẫn lỗi thì chỉ ghi log, không ném và không chặn sự kiện sau', async () => {
    const log = jest.fn();
    let attempts = 0;
    const published: string[] = [];
    const push = new RabbitCallPush(
      {
        publish: async (event) => {
          attempts += 1;
          if (event.correlationId === 'loi') throw new Error('mất kết nối');
          if (attempts === 3 && event.correlationId === 'thu-lai') throw new Error('một lần');
          published.push(event.correlationId);
        },
      },
      { log },
    );
    expect(() => push.incoming(T, { ...incomingPayload, callId: 'loi' })).not.toThrow();
    push.incoming(T, { ...incomingPayload, callId: 'thu-lai' });
    await flush();
    expect(published).toEqual(['thu-lai']);
    expect(attempts).toBe(4);
    expect(log).toHaveBeenCalledTimes(1);
  });

  it('broker treo: bỏ cuộc theo thời hạn, không làm treo hàng chờ', async () => {
    jest.useFakeTimers();
    try {
      const log = jest.fn();
      const push = new RabbitCallPush({ publish: () => new Promise<void>(() => undefined) }, { timeoutMs: 100, log });
      push.incoming(T, incomingPayload);
      await jest.advanceTimersByTimeAsync(250);
      expect(log).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('hàng chờ đầy thì bỏ sự kiện mới', async () => {
    const log = jest.fn();
    const push = new RabbitCallPush({ publish: () => new Promise<void>(() => undefined) }, { maxPending: 2, timeoutMs: 10_000, log });
    for (let i = 0; i < 5; i += 1) push.incoming(T, incomingPayload);
    expect(log).toHaveBeenCalledTimes(3);
  });
});

describe('cờ CALL_PUSH_ENABLED', () => {
  it('mặc định bật; chỉ "false" mới tắt', () => {
    expect(callPushEnabled({})).toBe(true);
    expect(callPushEnabled({ CALL_PUSH_ENABLED: '' })).toBe(true);
    expect(callPushEnabled({ CALL_PUSH_ENABLED: 'true' })).toBe(true);
    expect(callPushEnabled({ CALL_PUSH_ENABLED: 'false' })).toBe(false);
    expect(callPushEnabled({ CALL_PUSH_ENABLED: ' FALSE ' })).toBe(false);
  });
});
