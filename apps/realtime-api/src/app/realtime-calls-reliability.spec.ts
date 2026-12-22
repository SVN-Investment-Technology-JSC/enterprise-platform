import type { TenantUserPrincipal } from '@enterprise-platform/contracts-identity';
import type { ChatTypingRecipients } from '@enterprise-platform/contracts-chat';
import type { CallAck, CallPushCancelledPayload, CallState, RealtimeEventEnvelope } from '@enterprise-platform/contracts-realtime';
import { InMemoryCallStore } from './realtime-call-store';
import { RealtimeCalls, type RealtimeCallsOptions } from './realtime-calls';

/**
 * Độ tin cậy của cuộc gọi (sự cố 16-17/12): nhận máy bằng REST không cần socket, socket ngắt không làm rớt cuộc ngay, nhịp tim giữ người trong
 * cuộc, nhật ký vòng đời có đủ để chẩn đoán, và nhặt chuông ghi rõ lý do khi không thấy.
 */

const T = 'tenant-1';
const CONV = '11111111-1111-4111-8111-111111111111';
const U = {
  an: 'aaaaaaaa-0000-4000-8000-000000000001',
  binh: 'aaaaaaaa-0000-4000-8000-000000000002',
  chi: 'aaaaaaaa-0000-4000-8000-000000000003',
};
const principal = (userId: string): TenantUserPrincipal =>
  ({ tenantId: T, userId, sessionId: `s-${userId}`, displayName: `Tên ${userId}` }) as unknown as TenantUserPrincipal;

function setup(options: RealtimeCallsOptions = {}) {
  let clock = 1_800_000_000_000;
  const events: RealtimeEventEnvelope[] = [];
  const logs: { event: string; fields: Record<string, unknown> }[] = [];
  const cancels: CallPushCancelledPayload[] = [];
  const timers: { fn: () => void; at: number; cancelled: boolean }[] = [];
  const conversations = new Map<string, ChatTypingRecipients | null>();
  const store = new InMemoryCallStore(() => clock);
  const calls = new RealtimeCalls(
    store,
    { recipients: async (_cookie, conversationId) => conversations.get(conversationId) ?? null },
    { muteParticipant: async () => undefined, removeParticipant: async () => undefined, deleteRoom: async () => undefined },
    { existing: async (_cookie, ids) => new Set(ids) },
    {
      ringTimeoutMs: 45_000,
      push: { incoming: () => undefined, cancelled: (_tenant, payload) => void cancels.push(payload) },
      log: (event, fields) => void logs.push({ event, fields: { ...fields } }),
      ...options,
    },
    () => clock,
    (fn, ms) => {
      const timer = { fn, at: clock + ms, cancelled: false };
      timers.push(timer);
      return () => {
        timer.cancelled = true;
      };
    },
  );
  const emit = { user: async (event: RealtimeEventEnvelope) => void events.push(event) };
  const advance = async (ms: number) => {
    const target = clock + ms;
    // Chạy lần lượt từng hẹn giờ tới hạn (hẹn giờ mới đặt trong lúc chạy cũng được chạy nếu tới hạn).
    for (;;) {
      const due = timers.filter((entry) => !entry.cancelled && entry.at <= target).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      clock = Math.max(clock, due.at);
      due.cancelled = true;
      due.fn();
      await new Promise((resolve) => setImmediate(resolve));
    }
    clock = target;
    await new Promise((resolve) => setImmediate(resolve));
  };
  const to = (userId: string, event: string) => events.filter((e) => e.userId === userId && e.event === event);
  const lastState = (userId: string) => to(userId, 'call.state').at(-1)?.data as CallState | undefined;
  const logged = (event: string) => logs.filter((entry) => entry.event === event).map((entry) => entry.fields);
  return { calls, emit, events, conversations, store, advance, to, lastState, logs, logged, cancels, now: () => clock };
}

const ok = (ack: CallAck) => {
  if (!ack.ok) throw new Error(`expected ok, got ${ack.error}`);
  return ack.call;
};

async function start(s: ReturnType<typeof setup>, userIds: string[] = [U.binh]) {
  s.conversations.set(CONV, { audience: 'members', userIds });
  return ok(await s.calls.invite(principal(U.an), 'sock-an', 'cookie', { conversationId: CONV, media: 'audio' }, s.emit)).callId;
}

describe('Nhận máy bằng REST (không cần socket)', () => {
  it('đúng logic như socket: người gọi thấy "đã nhận", thiết bị khác của người nhận tắt chuông (push huỷ handledBy self)', async () => {
    const s = setup();
    const callId = await start(s);
    const call = ok(await s.calls.accept(principal(U.binh), null, { callId }, s.emit, 'rest'));
    expect(call.status).toBe('active');
    expect(s.lastState(U.an)?.participants.find((p) => p.userId === U.binh)?.status).toBe('joined');
    // Các thiết bị khác của chính người nhận cũng nhận trạng thái mới (tắt chuông).
    expect(s.lastState(U.binh)?.status).toBe('active');
    expect(s.cancels).toEqual([expect.objectContaining({ callId, reason: 'accepted', handledBy: 'self', recipientUserIds: [U.binh] })]);
    expect(s.logged('call.accept')).toEqual([expect.objectContaining({ callId, userId: U.binh, via: 'rest', ok: true })]);
  });

  it('nhận lại lần hai vẫn ok (idempotent); người ngoài bị từ chối; cuộc đã hết trả "ended"', async () => {
    const s = setup();
    const callId = await start(s);
    ok(await s.calls.accept(principal(U.binh), null, { callId }, s.emit, 'rest'));
    ok(await s.calls.accept(principal(U.binh), null, { callId }, s.emit, 'rest'));
    const outsider = await s.calls.accept(principal(U.chi), null, { callId }, s.emit, 'rest');
    expect(outsider.ok ? 'ok' : outsider.error).toBe('forbidden');
    await s.calls.end(principal(U.an), { callId }, s.emit);
    const late = await s.calls.accept(principal(U.binh), null, { callId }, s.emit, 'rest');
    expect(late.ok ? 'ok' : late.error).toBe('ended');
  });

  it('nhận bằng REST rồi im lặng (app chết, không nhịp tim) quá hạn thì bị cho rời; có nhịp tim REST thì ở lại', async () => {
    const s = setup();
    const callId = await start(s);
    ok(await s.calls.accept(principal(U.binh), null, { callId }, s.emit, 'rest'));
    await s.advance(60_000);
    ok(await s.calls.heartbeat(principal(U.binh), { callId }, null, s.emit));
    await s.advance(60_000);
    expect(s.lastState(U.an)?.status).toBe('active');
    await s.advance(80_000);
    expect(s.lastState(U.an)?.status).toBe('ended');
    expect(s.logged('call.leave')).toEqual([expect.objectContaining({ userId: U.binh, cause: 'heartbeat_lost' })]);
  });

  it('nhận bằng REST rồi socket gửi nhịp tim: socket đó giữ người này (hết hạn REST không cho rời)', async () => {
    const s = setup();
    const callId = await start(s);
    ok(await s.calls.accept(principal(U.binh), null, { callId }, s.emit, 'rest'));
    ok(await s.calls.heartbeat(principal(U.binh), { callId }, 'sock-binh', s.emit));
    await s.advance(200_000);
    expect(s.lastState(U.an)?.status).toBe('active');
  });

  it('từ chối và rời bằng REST dùng chung logic socket', async () => {
    const s = setup();
    const callId = await start(s);
    ok(await s.calls.decline(principal(U.binh), { callId }, s.emit, 'rest'));
    expect(s.lastState(U.an)?.endReason).toBe('declined');
    expect(s.logged('call.decline')).toEqual([expect.objectContaining({ userId: U.binh, via: 'rest', ok: true, changed: true })]);

    const t = setup();
    const second = await start(t);
    ok(await t.calls.end(principal(U.an), { callId: second }, t.emit, 'rest'));
    expect(t.lastState(U.binh)?.endReason).toBe('cancelled');
    expect(t.logged('call.leave')).toEqual([expect.objectContaining({ userId: U.an, cause: 'hangup_rest' })]);
  });
});

describe('Socket ngắt giữa cuộc gọi (mất mạng, đổi mạng, token hết hạn)', () => {
  it('socket nối lại và gửi nhịp tim trong thời gian chờ: không rớt cuộc gọi', async () => {
    const s = setup();
    const callId = await start(s);
    ok(await s.calls.accept(principal(U.binh), 'sock-binh', { callId }, s.emit));
    await s.calls.forgetSocket('sock-binh', s.emit);
    await s.advance(5_000);
    ok(await s.calls.heartbeat(principal(U.binh), { callId }, 'sock-binh-2', s.emit));
    await s.advance(60_000);
    expect(s.lastState(U.an)?.status).toBe('active');
    expect(s.logged('call.socket_lost')).toEqual([expect.objectContaining({ callId, userId: U.binh, graceMs: 30_000 })]);
    expect(s.logged('call.reattach')).toEqual([expect.objectContaining({ callId, userId: U.binh, via: 'socket' })]);
    // Socket mới ngắt hẳn thì vẫn rời như trước.
    await s.calls.forgetSocket('sock-binh-2', s.emit);
    await s.advance(30_000);
    expect(s.lastState(U.an)?.status).toBe('ended');
  });

  it('nhịp tim ở replica khác (chỉ thấy qua kho chung) cũng giữ người đó lại', async () => {
    const s = setup();
    const callId = await start(s);
    ok(await s.calls.accept(principal(U.binh), 'sock-binh', { callId }, s.emit));
    await s.calls.forgetSocket('sock-binh', s.emit);
    await s.advance(10_000);
    await s.store.markSeen(T, callId, U.binh, 75_000);
    await s.advance(25_000);
    expect(s.lastState(U.an)?.status).toBe('active');
    // Sau đó im lặng quá một lượt nhịp tim thì rời.
    await s.advance(60_000);
    expect(s.lastState(U.an)?.status).toBe('ended');
  });

  it('còn tab/thiết bị khác của cùng người đang giữ cuộc gọi thì không cần chờ', async () => {
    const s = setup();
    const callId = await start(s);
    ok(await s.calls.accept(principal(U.binh), 'sock-binh', { callId }, s.emit));
    ok(await s.calls.heartbeat(principal(U.binh), { callId }, 'sock-binh-tab2', s.emit));
    await s.calls.forgetSocket('sock-binh', s.emit);
    await s.advance(120_000);
    expect(s.lastState(U.an)?.status).toBe('active');
    expect(s.logged('call.socket_lost')).toHaveLength(0);
  });

  it('cúp máy chủ động trong lúc chờ: rời ngay, hẹn giờ chờ không chạy lại', async () => {
    const s = setup();
    const callId = await start(s);
    ok(await s.calls.accept(principal(U.binh), 'sock-binh', { callId }, s.emit));
    await s.calls.forgetSocket('sock-binh', s.emit);
    ok(await s.calls.end(principal(U.binh), { callId }, s.emit, 'rest'));
    expect(s.lastState(U.an)?.status).toBe('ended');
    await s.advance(60_000);
    expect(s.logged('call.end')).toHaveLength(1);
  });

  it('reconnectGraceMs = 0 giữ hành vi cũ (rời ngay)', async () => {
    const s = setup({ reconnectGraceMs: 0 });
    const callId = await start(s);
    ok(await s.calls.accept(principal(U.binh), 'sock-binh', { callId }, s.emit));
    await s.calls.forgetSocket('sock-binh', s.emit);
    expect(s.lastState(U.an)?.status).toBe('ended');
  });
});

describe('Nhật ký vòng đời cuộc gọi', () => {
  it('đủ các mốc mời / chuông / push / nhận / thẻ / kết thúc, chỉ có id và số đo (không tên)', async () => {
    const s = setup();
    const callId = await start(s);
    await s.advance(3_000);
    ok(await s.calls.accept(principal(U.binh), null, { callId }, s.emit, 'rest'));
    await s.advance(10_000);
    ok(await s.calls.end(principal(U.binh), { callId }, s.emit));
    const names = s.logs.map((entry) => entry.event);
    expect(names).toEqual(expect.arrayContaining(['call.invite', 'call.push', 'call.ring', 'call.accept', 'call.leave', 'call.end']));
    expect(s.logged('call.invite')[0]).toMatchObject({ callId, userId: U.an, outcome: 'ringing', invited: [U.binh] });
    expect(s.logged('call.accept')[0]).toMatchObject({ sinceStartMs: 3_000 });
    expect(s.logged('call.end')[0]).toMatchObject({ callId, reason: 'hangup', talkMs: 10_000, sinceStartMs: 13_000 });
    // Không lộ tên hiển thị.
    expect(JSON.stringify(s.logs)).not.toContain('Tên ');
  });

  it('hết giờ chuông ghi danh sách người nhỡ', async () => {
    const s = setup();
    const callId = await start(s);
    await s.advance(45_000);
    expect(s.logged('call.timeout')).toEqual([expect.objectContaining({ callId, missed: [U.binh] })]);
    expect(s.logged('call.end')).toEqual([expect.objectContaining({ callId, reason: 'timeout' })]);
  });

  it('ghi nhật ký hỏng (ném lỗi) không làm hỏng cuộc gọi', async () => {
    const s = setup({
      log: () => {
        throw new Error('log down');
      },
    });
    const callId = await start(s);
    ok(await s.calls.accept(principal(U.binh), null, { callId }, s.emit, 'rest'));
  });
});

describe('Nhặt chuông (GET calls/ringing): ghi rõ vì sao không thấy', () => {
  it('đang được mời thì thấy; ghi found + thời gian còn lại', async () => {
    const s = setup();
    const callId = await start(s);
    await s.advance(36_000);
    const found = await s.calls.ringing(principal(U.binh));
    expect(found.items).toHaveLength(1);
    expect(found.items[0]!.ringTimeoutMs).toBe(9_000);
    expect(s.logged('call.ringing')).toEqual([expect.objectContaining({ callId, userId: U.binh, found: true, leftMs: 9_000 })]);
  });

  it('app hỏi dồn mỗi 3 giây lúc đổ chuông: lần nào cũng trả kết quả mới nhưng nhật ký chỉ ghi một dòng mỗi 30 giây', async () => {
    const s = setup();
    const callId = await start(s);
    for (let i = 0; i < 8; i += 1) {
      const found = await s.calls.ringing(principal(U.binh));
      expect(found.items[0]?.call.callId).toBe(callId);
      expect(found.items[0]?.ringTimeoutMs).toBe(45_000 - i * 3_000);
      await s.advance(3_000);
    }
    expect(s.logged('call.ringing')).toHaveLength(1);
    await s.advance(6_000);
    await s.calls.ringing(principal(U.binh));
    expect(s.logged('call.ringing')).toHaveLength(2);
  });

  it('không có dấu bận / đã nhận / cuộc đã hết: rỗng kèm lý do', async () => {
    const s = setup();
    expect((await s.calls.ringing(principal(U.chi))).items).toEqual([]);
    const callId = await start(s);
    ok(await s.calls.accept(principal(U.binh), 'sock-binh', { callId }, s.emit));
    expect((await s.calls.ringing(principal(U.binh))).items).toEqual([]);
    expect(s.logged('call.ringing').map((entry) => entry['reason'])).toEqual(['no_busy_key', 'not_invited']);
    expect(s.logged('call.ringing')[1]).toMatchObject({ callId, status: 'joined' });
  });

  it('người nhận vừa làm mới phiên (socket chưa nối) vẫn nhặt được chuông bằng REST và nhận máy luôn bằng REST', async () => {
    const s = setup();
    const callId = await start(s);
    await s.advance(30_000);
    // Không socket nào của người nhận từng nối: mọi thứ qua REST.
    const picked = await s.calls.ringing(principal(U.binh));
    expect(picked.items[0]?.call.callId).toBe(callId);
    const call = ok(await s.calls.accept(principal(U.binh), null, { callId }, s.emit, 'rest'));
    expect(call.answeredAt).toBeDefined();
    await s.advance(20_000);
    // Đã nhận: hết giờ chuông không làm gì.
    expect(s.lastState(U.an)?.status).toBe('active');
  });
});

describe('Gọi cho người đang bận', () => {
  it('người bận (đang ở cuộc khác) được báo ngay bằng call.state của cuộc "máy bận"', async () => {
    const s = setup();
    // Bình đang trong cuộc khác.
    await s.store.claimUser(T, U.binh, 'other-call', 60_000);
    s.conversations.set(CONV, { audience: 'members', userIds: [U.binh] });
    const ack = await s.calls.invite(principal(U.an), 'sock-an', 'cookie', { conversationId: CONV, media: 'audio' }, s.emit);
    expect(ack.ok ? 'ok' : ack.error).toBe('busy');
    const state = s.lastState(U.binh);
    expect(state).toMatchObject({ status: 'ended', endReason: 'busy', initiatorId: U.an });
    expect(state?.participants.find((p) => p.userId === U.binh)?.status).toBe('busy');
    // Người gọi nhận lỗi qua ack, không nhận thêm sự kiện.
    expect(s.to(U.an, 'call.state')).toHaveLength(0);
    expect(s.logged('call.invite')).toEqual([expect.objectContaining({ outcome: 'busy' })]);
  });
});

describe('Báo cuộc gọi nhỡ cho trợ lý máy tính (onMissed)', () => {
  it('hết chuông: báo đúng người nhỡ một lần; nhận máy hay từ chối thì không báo', async () => {
    const s = setup();
    const seen: string[][] = [];
    s.calls.onMissed((_tenant, _call, ids) => void seen.push([...ids]));
    await start(s);
    await s.advance(45_000);
    expect(seen).toEqual([[U.binh]]);

    const t = setup();
    const quiet: string[][] = [];
    t.calls.onMissed((_tenant, _call, ids) => void quiet.push([...ids]));
    const callId = await start(t);
    ok(await t.calls.decline(principal(U.binh), { callId }, t.emit));
    const second = await start(t);
    ok(await t.calls.accept(principal(U.binh), null, { callId: second }, t.emit, 'rest'));
    ok(await t.calls.end(principal(U.an), { callId: second }, t.emit));
    expect(quiet).toEqual([]);
  });

  it('người gọi huỷ khi đang đổ chuông: người được mời là nhỡ', async () => {
    const s = setup();
    const seen: string[][] = [];
    s.calls.onMissed((_tenant, _call, ids) => void seen.push([...ids]));
    const callId = await start(s);
    ok(await s.calls.end(principal(U.an), { callId }, s.emit));
    expect(seen).toEqual([[U.binh]]);
  });
});
