import type { IntegrationEventEnvelope } from '@enterprise-platform/contracts-integration';
import type { ChatTypingRecipients } from '@enterprise-platform/contracts-chat';
import type { CallAck, CallEndedPayload, RealtimeEventEnvelope } from '@enterprise-platform/contracts-realtime';
import type { TenantUserPrincipal } from '@enterprise-platform/contracts-identity';
import { InMemoryCallStore } from './realtime-call-store';
import { RabbitCallPush } from './realtime-call-push';
import type { CallEndedPort } from './realtime-call-ports';
import { RealtimeCalls, type RealtimeCallsOptions } from './realtime-calls';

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

function setup(options: RealtimeCallsOptions & { throwing?: boolean } = {}) {
  let clock = 1_800_000_000_000;
  const ended: { tenantId: string; payload: CallEndedPayload }[] = [];
  const timers: { fn: () => void; at: number; cancelled: boolean }[] = [];
  const conversations = new Map<string, ChatTypingRecipients | null>();
  const store = new InMemoryCallStore(() => clock);
  const port: CallEndedPort = {
    ended: (tenantId, payload) => {
      if (options.throwing) throw new Error('log boom');
      ended.push({ tenantId, payload });
    },
  };
  const { throwing: _throwing, ...rest } = options;
  void _throwing;
  const desktop = new Set<string>();
  const calls = new RealtimeCalls(
    store,
    { recipients: async (_cookie, conversationId) => conversations.get(conversationId) ?? null },
    { muteParticipant: async () => undefined, removeParticipant: async () => undefined, deleteRoom: async () => undefined },
    { existing: async (_cookie, ids) => new Set(ids) },
    { ringTimeoutMs: 45_000, ended: port, ringDevices: { desktopOnline: async (_t, userId) => desktop.has(userId) }, ...rest },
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
  return { calls, emit, events, conversations, store, ended, advance, desktop, now: () => clock };
}

const ok = (ack: CallAck) => {
  if (!ack.ok) throw new Error(`expected ok, got ${ack.error}`);
  return ack;
};

async function start(s: ReturnType<typeof setup>, userIds: string[] = [U.binh], media: 'audio' | 'video' = 'audio') {
  s.conversations.set(CONV, { audience: 'members', userIds });
  return ok(await s.calls.invite(principal(U.an), 'sock-an', 'cookie', { conversationId: CONV, media }, s.emit)).call.callId;
}

const statusOf = (payload: CallEndedPayload, userId: string) => payload.participants.find((p) => p.userId === userId);

describe('RealtimeCalls: báo cuộc gọi đã kết thúc (core.call.ended)', () => {
  it('chưa kết thúc thì chưa báo; cuộc đang đổ chuông/đang nói không phát', async () => {
    const s = setup();
    const callId = await start(s);
    expect(s.ended).toHaveLength(0);
    ok(await s.calls.accept(principal(U.binh), 'sock-binh', { callId }, s.emit));
    expect(s.ended).toHaveLength(0);
  });

  it('có người nhận rồi cúp: đúng MỘT sự kiện, có answeredAt, joinedAt/leftAt và trạng thái cuối left', async () => {
    const s = setup();
    const callId = await start(s, [U.binh], 'video');
    await s.advance(5_000);
    ok(await s.calls.accept(principal(U.binh), 'sock-binh', { callId }, s.emit));
    await s.advance(30_000);
    ok(await s.calls.end(principal(U.an), { callId }, s.emit));
    expect(s.ended).toHaveLength(1);
    const { tenantId, payload } = s.ended[0]!;
    expect(tenantId).toBe(T);
    expect(payload).toMatchObject({ callId, conversationId: CONV, initiatorId: U.an, media: 'video', mode: 'pair', endReason: 'hangup' });
    expect(payload.answeredAt).toBe(new Date(1_800_000_005_000).toISOString());
    expect(payload.endedAt).toBe(new Date(1_800_000_035_000).toISOString());
    expect(statusOf(payload, U.an)).toMatchObject({ status: 'left', joinedAt: new Date(1_800_000_000_000).toISOString(), leftAt: payload.endedAt });
    expect(statusOf(payload, U.binh)).toMatchObject({ status: 'left', joinedAt: payload.answeredAt, leftAt: payload.endedAt });
    // Người còn lại cúp tiếp / kết thúc lặp lại không phát thêm.
    ok(await s.calls.end(principal(U.binh), { callId }, s.emit));
    ok(await s.calls.end(principal(U.an), { callId, all: true }, s.emit));
    expect(s.ended).toHaveLength(1);
  });

  it('người gọi huỷ khi đang đổ chuông: endReason cancelled, người được mời missed, không answeredAt', async () => {
    const s = setup();
    const callId = await start(s, [U.binh, U.chi]);
    ok(await s.calls.end(principal(U.an), { callId }, s.emit));
    expect(s.ended).toHaveLength(1);
    const { payload } = s.ended[0]!;
    expect(payload.endReason).toBe('cancelled');
    expect(payload.answeredAt).toBeUndefined();
    expect(statusOf(payload, U.binh)?.status).toBe('missed');
    expect(statusOf(payload, U.chi)?.status).toBe('missed');
    expect(statusOf(payload, U.an)?.status).toBe('left');
  });

  it('hết chuông không ai nghe: timeout, mọi người được mời missed', async () => {
    const s = setup();
    await start(s, [U.binh, U.chi]);
    await s.advance(45_000);
    expect(s.ended).toHaveLength(1);
    expect(s.ended[0]!.payload.endReason).toBe('timeout');
    expect(s.ended[0]!.payload.participants.filter((p) => p.status === 'missed').map((p) => p.userId).sort()).toEqual([U.binh, U.chi].sort());
  });

  it('người được mời từ chối (1-1): endReason declined, trạng thái declined; còn người khác đổ chuông thì chưa kết thúc', async () => {
    const s = setup();
    const callId = await start(s, [U.binh, U.chi]);
    ok(await s.calls.decline(principal(U.binh), { callId }, s.emit));
    expect(s.ended).toHaveLength(0);
    ok(await s.calls.decline(principal(U.chi), { callId }, s.emit));
    expect(s.ended).toHaveLength(1);
    expect(s.ended[0]!.payload.endReason).toBe('declined');
    expect(statusOf(s.ended[0]!.payload, U.binh)?.status).toBe('declined');
  });

  it('gọi người đang bận (1-1): người gọi nhận lỗi busy, vẫn ghi thẻ cuộc gọi máy bận để hai bên thấy (người bận được báo nhỡ)', async () => {
    const t = setup();
    t.conversations.set(CONV, { audience: 'members', userIds: [U.binh] });
    await t.store.claimUser(T, U.binh, 'other', 600_000);
    const ack = await t.calls.invite(principal(U.an), 's', 'c', { conversationId: CONV, media: 'video' }, t.emit);
    expect(ack).toMatchObject({ ok: false, error: 'busy' });
    expect(t.ended).toHaveLength(1);
    const payload = t.ended[0]!.payload;
    expect(payload).toMatchObject({ conversationId: CONV, initiatorId: U.an, media: 'video', endReason: 'busy' });
    expect(statusOf(payload, U.binh)?.status).toBe('busy');
    expect(statusOf(payload, U.an)?.status).toBe('left');
    expect(payload.answeredAt).toBeUndefined();
    // Người gọi không bị giữ bận: gọi lại được ngay khi người kia rảnh.
    expect(await t.store.userCall(T, U.an)).toBeNull();
  });

  it('một người nhận, một người nhỡ: giữ trạng thái cuối từng người; mọi người bận được ghi busy', async () => {
    const s = setup();
    const callId = await start(s, [U.binh, U.chi]);
    ok(await s.calls.accept(principal(U.binh), 'sock-binh', { callId }, s.emit));
    await s.advance(45_000);
    // Chi hết chuông (nhỡ) nhưng cuộc vẫn tiếp tục vì Bình đang nói; chưa kết thúc.
    expect(s.ended).toHaveLength(0);
    ok(await s.calls.end(principal(U.binh), { callId }, s.emit));
    expect(s.ended).toHaveLength(1);
    const { payload } = s.ended[0]!;
    expect(statusOf(payload, U.chi)?.status).toBe('missed');
    expect(statusOf(payload, U.binh)?.status).toBe('left');

    const busy = setup();
    busy.conversations.set(CONV, { audience: 'members', userIds: [U.binh, U.chi] });
    await busy.store.claimUser(T, U.chi, 'other', 600_000);
    const callBusy = ok(await busy.calls.invite(principal(U.an), 's', 'c', { conversationId: CONV, media: 'audio' }, busy.emit)).call.callId;
    ok(await busy.calls.decline(principal(U.binh), { callId: callBusy }, busy.emit));
    expect(statusOf(busy.ended[0]!.payload, U.chi)?.status).toBe('busy');
    expect(busy.ended[0]!.payload.endReason).toBe('declined');
  });

  it('chủ phòng kết thúc cho tất cả: host_ended; mời thêm thì mode room', async () => {
    const s = setup();
    const callId = await start(s, [U.binh]);
    ok(await s.calls.accept(principal(U.binh), 'sock-binh', { callId }, s.emit));
    ok(await s.calls.add(principal(U.an), 'cookie', { callId, userIds: [U.dung] }, s.emit));
    ok(await s.calls.end(principal(U.an), { callId, all: true }, s.emit));
    expect(s.ended).toHaveLength(1);
    expect(s.ended[0]!.payload).toMatchObject({ endReason: 'host_ended', mode: 'room' });
    expect(statusOf(s.ended[0]!.payload, U.dung)?.status).toBe('missed');
  });

  it('socket ngắt (mất mạng) cũng kết thúc và báo một lần', async () => {
    const s = setup();
    const callId = await start(s);
    ok(await s.calls.accept(principal(U.binh), 'sock-binh', { callId }, s.emit));
    await s.calls.forgetSocket('sock-an', s.emit);
    expect(s.ended).toHaveLength(0);
    await s.advance(30_000);
    expect(s.ended).toHaveLength(1);
    expect(s.ended[0]!.payload.callId).toBe(callId);
  });

  it('báo hỏng (ném lỗi) không làm hỏng cuộc gọi', async () => {
    const s = setup({ throwing: true });
    const callId = await start(s);
    const result = await s.calls.end(principal(U.an), { callId }, s.emit);
    expect(result.ok).toBe(true);
    expect(s.events.some((e) => e.event === 'call.state' && (e.data as { status: string }).status === 'ended')).toBe(true);
  });

  it('không cấu hình cổng báo thì cuộc gọi vẫn chạy bình thường', async () => {
    const s = setup({ ended: undefined });
    const callId = await start(s);
    expect((await s.calls.end(principal(U.an), { callId }, s.emit)).ok).toBe(true);
    expect(s.ended).toHaveLength(0);
  });
});

describe('RealtimeCalls: nhặt cuộc gọi đang đổ chuông (GET calls/ringing)', () => {
  it('trả đúng cuộc của người được mời với thời gian chuông còn lại; người gọi và người ngoài cuộc không thấy', async () => {
    const s = setup();
    const callId = await start(s, [U.binh]);
    await s.advance(10_000);
    const mine = await s.calls.ringing(principal(U.binh));
    expect(mine.items).toHaveLength(1);
    expect(mine.items[0]!.call.callId).toBe(callId);
    expect(mine.items[0]!.ringTimeoutMs).toBe(35_000);
    expect(mine.items[0]!.ringOn).toBe('all');
    expect(await s.calls.ringing(principal(U.an))).toEqual({ items: [] });
    expect(await s.calls.ringing(principal(U.chi))).toEqual({ items: [] });
  });

  it('ringOn desktop khi người nhận có trợ lý máy tính', async () => {
    const s = setup();
    s.desktop.add(U.binh);
    await start(s, [U.binh]);
    expect((await s.calls.ringing(principal(U.binh))).items[0]!.ringOn).toBe('desktop');
  });

  it('hết chuông, đã nhận, đã từ chối, đã kết thúc, tắt tính năng: không trả gì', async () => {
    const s = setup();
    const callId = await start(s, [U.binh, U.chi]);
    ok(await s.calls.decline(principal(U.binh), { callId }, s.emit));
    expect(await s.calls.ringing(principal(U.binh))).toEqual({ items: [] });
    ok(await s.calls.accept(principal(U.chi), 's-chi', { callId }, s.emit));
    expect(await s.calls.ringing(principal(U.chi))).toEqual({ items: [] });
    ok(await s.calls.end(principal(U.an), { callId, all: true }, s.emit));
    expect(await s.calls.ringing(principal(U.chi))).toEqual({ items: [] });

    const late = setup();
    await start(late, [U.binh]);
    await late.advance(44_500);
    expect(await late.calls.ringing(principal(U.binh))).toEqual({ items: [] });

    const off = setup({ enabled: false });
    expect(await off.calls.ringing(principal(U.binh))).toEqual({ items: [] });
  });

  it('kho lỗi thì trả rỗng, không ném', async () => {
    const s = setup();
    await start(s, [U.binh]);
    s.store.userCall = async () => {
      throw new Error('valkey down');
    };
    expect(await s.calls.ringing(principal(U.binh))).toEqual({ items: [] });
  });

  it('mời thêm giữa cuộc: người mới được mời thấy chuông còn lại tính từ lúc được mời', async () => {
    const s = setup();
    const callId = await start(s, [U.binh]);
    ok(await s.calls.accept(principal(U.binh), 's-binh', { callId }, s.emit));
    await s.advance(20_000);
    ok(await s.calls.add(principal(U.an), 'cookie', { callId, userIds: [U.dung] }, s.emit));
    await s.advance(5_000);
    expect((await s.calls.ringing(principal(U.dung))).items[0]!.ringTimeoutMs).toBe(40_000);
  });
});

describe('RabbitCallPush: core.call.ended', () => {
  const payload: CallEndedPayload = {
    callId: 'aaaaaaaa-1111-4111-8111-000000000001',
    conversationId: CONV,
    initiatorId: U.an,
    media: 'audio',
    mode: 'pair',
    startedAt: '2026-12-05T10:00:00.000Z',
    endedAt: '2026-12-05T10:00:45.000Z',
    endReason: 'timeout',
    participants: [{ userId: U.an, status: 'left' }, { userId: U.binh, status: 'missed' }],
  };

  it('phát sự kiện core.call.ended kể cả khi push bị tắt; push bị tắt thì không phát core.call.push.*', async () => {
    const published: IntegrationEventEnvelope[] = [];
    const log = new RabbitCallPush({ publish: async (event) => void published.push(event) }, { pushEnabled: false });
    log.ended(T, payload);
    log.incoming(T, {
      callId: payload.callId,
      conversationId: CONV,
      media: 'audio',
      fromUserId: U.an,
      participantCount: 2,
      ringTimeoutMs: 45_000,
      expiresAt: payload.endedAt,
      recipientUserIds: [U.binh],
    });
    log.cancelled(T, { callId: payload.callId, reason: 'timeout', recipientUserIds: [U.binh] });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(published.map((e) => e.type)).toEqual(['core.call.ended']);
    expect(published[0]).toMatchObject({ tenantId: T, correlationId: payload.callId, payload });
  });

  it('broker lỗi: không ném ra, chỉ ghi log', async () => {
    const logs: string[] = [];
    const log = new RabbitCallPush(
      { publish: async () => Promise.reject(new Error('broker down')) },
      { log: (message) => void logs.push(message), timeoutMs: 50 },
    );
    expect(() => log.ended(T, payload)).not.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(logs.some((m) => m.includes('core.call.ended'))).toBe(true);
  });
});
