import type { TenantUserPrincipal } from '@enterprise-platform/contracts-identity';
import type { CallAck, CallState, RealtimeEventEnvelope } from '@enterprise-platform/contracts-realtime';
import type { ChatTypingRecipients } from '@enterprise-platform/contracts-chat';
import { InMemoryCallStore } from './realtime-call-store';
import { RealtimeCalls } from './realtime-calls';

const T = 'tenant-1';
const CONV = '11111111-1111-4111-8111-111111111111';
const U = {
  an: 'aaaaaaaa-0000-4000-8000-000000000001',
  binh: 'aaaaaaaa-0000-4000-8000-000000000002',
  chi: 'aaaaaaaa-0000-4000-8000-000000000003',
  dung: 'aaaaaaaa-0000-4000-8000-000000000004',
  em: 'aaaaaaaa-0000-4000-8000-000000000005',
};
const principal = (userId: string): TenantUserPrincipal =>
  ({ tenantId: T, userId, sessionId: `s-${userId}`, displayName: userId } as unknown as TenantUserPrincipal);

function setup(options: { maxParticipants?: number; enabled?: boolean } = {}) {
  let clock = 1_000_000;
  const events: RealtimeEventEnvelope[] = [];
  const timers: { fn: () => void; at: number; cancelled: boolean }[] = [];
  const conversations = new Map<string, ChatTypingRecipients | null>();
  const requests: string[] = [];
  const store = new InMemoryCallStore(() => clock);
  const calls = new RealtimeCalls(
    store,
    {
      recipients: async (_cookie, conversationId) => {
        requests.push(conversationId);
        return conversations.get(conversationId) ?? null;
      },
    },
    { ringTimeoutMs: 45_000, ...options },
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
    clock += ms;
    for (const timer of timers.filter((entry) => !entry.cancelled && entry.at <= clock)) {
      timer.cancelled = true;
      timer.fn();
    }
    await new Promise((resolve) => setImmediate(resolve));
  };
  const to = (userId: string, event: string) => events.filter((e) => e.userId === userId && e.event === event);
  const lastState = (userId: string) => to(userId, 'call.state').at(-1)?.data as CallState | undefined;
  return { calls, emit, events, conversations, requests, store, advance, to, lastState, timers };
}

const ok = (ack: CallAck) => {
  if (!ack.ok) throw new Error(`expected ok, got ${ack.error}`);
  return ack;
};
const err = (ack: CallAck) => {
  if (ack.ok) throw new Error('expected error');
  return ack.error;
};

describe('RealtimeCalls: bắt đầu cuộc gọi', () => {
  it('chỉ gọi được khi core xác nhận mình thuộc cuộc trò chuyện (không tin client)', async () => {
    const s = setup();
    expect(err(await s.calls.invite(principal(U.an), 's1', 'cookie', { conversationId: CONV, media: 'audio' }, s.emit))).toBe('forbidden');
    expect(s.events).toHaveLength(0);
  });

  it('dữ liệu sai dạng bị từ chối; cuộc chung toàn công ty không gọi được; tắt tính năng thì không gọi', async () => {
    const s = setup();
    expect(err(await s.calls.invite(principal(U.an), 's1', 'c', { conversationId: 'x', media: 'audio' }, s.emit))).toBe('invalid');
    expect(err(await s.calls.invite(principal(U.an), 's1', 'c', { conversationId: CONV, media: 'screen' }, s.emit))).toBe('invalid');
    expect(err(await s.calls.invite(principal(U.an), 's1', 'c', null, s.emit))).toBe('invalid');
    s.conversations.set(CONV, { audience: 'company' });
    expect(err(await s.calls.invite(principal(U.an), 's1', 'c', { conversationId: CONV, media: 'audio' }, s.emit))).toBe('not_supported');
    const off = setup({ enabled: false });
    expect(err(await off.calls.invite(principal(U.an), 's1', 'c', { conversationId: CONV, media: 'audio' }, off.emit))).toBe('not_supported');
  });

  it('gọi 1-1: người nhận nhận call.incoming, người gọi nhận trạng thái "đang đổ chuông"; cookie của người gọi được chuyển cho core', async () => {
    const s = setup();
    s.conversations.set(CONV, { audience: 'members', userIds: [U.binh] });
    const ack = ok(await s.calls.invite(principal(U.an), 's1', 'cookie', { conversationId: CONV, media: 'video' }, s.emit));
    expect(ack.call.status).toBe('ringing');
    expect(ack.call.media).toBe('video');
    expect(ack.call.initiatorId).toBe(U.an);
    expect(ack.call.participants).toEqual([
      { userId: U.an, status: 'joined' },
      { userId: U.binh, status: 'invited' },
    ]);
    const incoming = s.to(U.binh, 'call.incoming');
    expect(incoming).toHaveLength(1);
    expect((incoming[0]!.data as { ringTimeoutMs: number }).ringTimeoutMs).toBe(45_000);
    expect(s.lastState(U.an)?.status).toBe('ringing');
    expect(s.requests).toEqual([CONV]);
  });

  it('người nhận đang bận thì báo bận và không để lại dấu bận cho người gọi', async () => {
    const s = setup();
    s.conversations.set(CONV, { audience: 'members', userIds: [U.binh] });
    await s.store.claimUser(T, U.binh, 'other-call', 60_000);
    expect(err(await s.calls.invite(principal(U.an), 's1', 'c', { conversationId: CONV, media: 'audio' }, s.emit))).toBe('busy');
    expect(await s.store.claimUser(T, U.an, 'next', 60_000)).toBeNull();
  });

  it('người gọi đang trong cuộc khác thì không gọi thêm được', async () => {
    const s = setup();
    s.conversations.set(CONV, { audience: 'members', userIds: [U.binh] });
    await s.store.claimUser(T, U.an, 'other-call', 60_000);
    expect(err(await s.calls.invite(principal(U.an), 's1', 'c', { conversationId: CONV, media: 'audio' }, s.emit))).toBe('busy');
  });

  it('nhóm vượt số người tối đa (mesh) bị từ chối; trong giới hạn cho phép, người bận bị đánh dấu "bận" nhưng cuộc vẫn gọi', async () => {
    const s = setup({ maxParticipants: 3 });
    s.conversations.set(CONV, { audience: 'members', userIds: [U.binh, U.chi, U.dung] });
    expect(err(await s.calls.invite(principal(U.an), 's1', 'c', { conversationId: CONV, media: 'audio' }, s.emit))).toBe('too_many');
    s.conversations.set(CONV, { audience: 'members', userIds: [U.binh, U.chi] });
    await s.store.claimUser(T, U.chi, 'other-call', 60_000);
    const ack = ok(await s.calls.invite(principal(U.an), 's1', 'c', { conversationId: CONV, media: 'audio' }, s.emit));
    expect(ack.call.participants.find((p) => p.userId === U.chi)?.status).toBe('busy');
    expect(s.to(U.chi, 'call.incoming')).toHaveLength(0);
    expect(s.to(U.binh, 'call.incoming')).toHaveLength(1);
  });

  it('giới hạn tần suất: tối đa 6 lần gọi mỗi phút mỗi người', async () => {
    const s = setup();
    s.conversations.set(CONV, { audience: 'members', userIds: [U.binh] });
    for (let i = 0; i < 6; i += 1) {
      const ack = ok(await s.calls.invite(principal(U.an), 's1', 'c', { conversationId: CONV, media: 'audio' }, s.emit));
      await s.calls.end(principal(U.an), { callId: ack.call.callId }, s.emit);
    }
    expect(err(await s.calls.invite(principal(U.an), 's1', 'c', { conversationId: CONV, media: 'audio' }, s.emit))).toBe('rate_limited');
    await s.advance(61_000);
    ok(await s.calls.invite(principal(U.an), 's1', 'c', { conversationId: CONV, media: 'audio' }, s.emit));
  });
});

describe('RealtimeCalls: nhận, từ chối, kết thúc, hết giờ chuông', () => {
  async function started(s: ReturnType<typeof setup>, userIds = [U.binh]) {
    s.conversations.set(CONV, { audience: 'members', userIds });
    const ack = ok(await s.calls.invite(principal(U.an), 'sock-an', 'c', { conversationId: CONV, media: 'audio' }, s.emit));
    return ack.call.callId;
  }

  it('nhận máy: cuộc thành "đang diễn ra", danh sách người đang nghe để người mới gửi offer, mọi người nhận trạng thái mới', async () => {
    const s = setup();
    const callId = await started(s);
    const ack = ok(await s.calls.accept(principal(U.binh), 'sock-binh', { callId }, s.emit));
    expect(ack.call.status).toBe('active');
    expect(ack.peers).toEqual([U.an]);
    expect(s.lastState(U.an)?.participants.find((p) => p.userId === U.binh)?.status).toBe('joined');
    expect(s.lastState(U.binh)?.status).toBe('active');
  });

  it('người không được mời không nhận được; nhận lần hai (thiết bị khác) vẫn ổn', async () => {
    const s = setup();
    const callId = await started(s);
    expect(err(await s.calls.accept(principal(U.chi), 'x', { callId }, s.emit))).toBe('forbidden');
    ok(await s.calls.accept(principal(U.binh), 'sock-binh', { callId }, s.emit));
    ok(await s.calls.accept(principal(U.binh), 'sock-binh-2', { callId }, s.emit));
    // Đang trong cuộc này thì nhận cuộc khác là "bận"; cuộc không tồn tại thì "không còn" và không để lại dấu bận.
    expect(err(await s.calls.accept(principal(U.binh), 'x', { callId: '99999999-9999-4999-8999-999999999999' }, s.emit))).toBe('busy');
    expect(err(await s.calls.accept(principal(U.dung), 'x', { callId: '99999999-9999-4999-8999-999999999999' }, s.emit))).toBe('not_found');
    expect(await s.store.claimUser(T, U.dung, 'new', 1000)).toBeNull();
  });

  it('từ chối cuộc 1-1: cuộc kết thúc với lý do "declined" và hai người đều được giải phóng để gọi cuộc khác', async () => {
    const s = setup();
    const callId = await started(s);
    await s.calls.decline(principal(U.binh), { callId }, s.emit);
    const state = s.lastState(U.an)!;
    expect(state.status).toBe('ended');
    expect(state.endReason).toBe('declined');
    expect(await s.store.claimUser(T, U.an, 'new', 1000)).toBeNull();
    expect(await s.store.claimUser(T, U.binh, 'new', 1000)).toBeNull();
  });

  it('người gọi huỷ khi đang đổ chuông: cả cuộc kết thúc "cancelled", người nhận thành "nhỡ"', async () => {
    const s = setup();
    const callId = await started(s);
    await s.calls.end(principal(U.an), { callId }, s.emit);
    const state = s.lastState(U.binh)!;
    expect(state.status).toBe('ended');
    expect(state.endReason).toBe('cancelled');
    expect(state.participants.find((p) => p.userId === U.binh)?.status).toBe('missed');
  });

  it('hết giờ chuông (45 giây): nhỡ máy, cuộc kết thúc "timeout", dấu bận được dọn', async () => {
    const s = setup();
    const callId = await started(s);
    await s.advance(44_000);
    expect(s.lastState(U.an)?.status).toBe('ringing');
    await s.advance(2_000);
    const state = s.lastState(U.an)!;
    expect(state.callId).toBe(callId);
    expect(state.status).toBe('ended');
    expect(state.endReason).toBe('timeout');
    expect(state.participants.find((p) => p.userId === U.binh)?.status).toBe('missed');
    expect(await s.store.claimUser(T, U.binh, 'new', 1000)).toBeNull();
  });

  it('đã nhận máy thì hết giờ chuông không làm gì', async () => {
    const s = setup();
    const callId = await started(s);
    await s.calls.accept(principal(U.binh), 'sock-binh', { callId }, s.emit);
    await s.advance(60_000);
    expect(s.lastState(U.an)?.status).toBe('active');
  });

  it('cuộc đang diễn ra: một bên cúp thì cả cuộc 1-1 kết thúc "hangup"', async () => {
    const s = setup();
    const callId = await started(s);
    await s.calls.accept(principal(U.binh), 'sock-binh', { callId }, s.emit);
    await s.calls.end(principal(U.binh), { callId }, s.emit);
    const state = s.lastState(U.an)!;
    expect(state.status).toBe('ended');
    expect(state.endReason).toBe('hangup');
  });

  it('nhóm: một người từ chối, một người nhận; người nhận rời thì cuộc kết thúc, người từ chối rời thì cuộc vẫn tiếp tục', async () => {
    const s = setup({ maxParticipants: 4 });
    const callId = await started(s, [U.binh, U.chi]);
    await s.calls.decline(principal(U.binh), { callId }, s.emit);
    expect(s.lastState(U.an)?.status).toBe('ringing');
    await s.calls.accept(principal(U.chi), 'sock-chi', { callId }, s.emit);
    expect(s.lastState(U.an)?.status).toBe('active');
    await s.calls.end(principal(U.chi), { callId }, s.emit);
    expect(s.lastState(U.an)?.status).toBe('ended');
  });

  it('nhóm: người vào giữa chừng (đang được mời) vẫn nhận được khi cuộc đang diễn ra', async () => {
    const s = setup({ maxParticipants: 4 });
    const callId = await started(s, [U.binh, U.chi]);
    await s.calls.accept(principal(U.binh), 'sock-binh', { callId }, s.emit);
    const ack = ok(await s.calls.accept(principal(U.chi), 'sock-chi', { callId }, s.emit));
    expect(ack.peers?.sort()).toEqual([U.an, U.binh].sort());
  });

  it('socket ngắt (đóng tab, mất mạng) thì người đó rời cuộc gọi', async () => {
    const s = setup();
    const callId = await started(s);
    await s.calls.accept(principal(U.binh), 'sock-binh', { callId }, s.emit);
    await s.calls.forgetSocket('sock-binh', s.emit);
    expect(s.lastState(U.an)?.status).toBe('ended');
    expect(await s.store.claimUser(T, U.binh, 'new', 1000)).toBeNull();
  });

  it('người gọi đóng tab khi đang đổ chuông: cuộc bị huỷ', async () => {
    const s = setup();
    await started(s);
    await s.calls.forgetSocket('sock-an', s.emit);
    expect(s.lastState(U.binh)?.endReason).toBe('cancelled');
  });

  it('nhịp tim gia hạn dấu bận và trả trạng thái; người ngoài hoặc cuộc đã mất thì báo lỗi', async () => {
    const s = setup();
    const callId = await started(s);
    expect(ok(await s.calls.heartbeat(principal(U.an), { callId })).call.status).toBe('ringing');
    expect(err(await s.calls.heartbeat(principal(U.chi), { callId }))).toBe('forbidden');
    expect(err(await s.calls.heartbeat(principal(U.an), { callId: '99999999-9999-4999-8999-999999999999' }))).toBe('not_found');
  });
});

describe('RealtimeCalls: chuyển tín hiệu WebRTC', () => {
  async function active(s: ReturnType<typeof setup>) {
    s.conversations.set(CONV, { audience: 'members', userIds: [U.binh] });
    const callId = ok(await s.calls.invite(principal(U.an), 'sock-an', 'c', { conversationId: CONV, media: 'audio' }, s.emit)).call.callId;
    await s.calls.accept(principal(U.binh), 'sock-binh', { callId }, s.emit);
    return callId;
  }
  const offer = (callId: string, to: string) => ({ callId, to, kind: 'offer', sdp: 'v=0\r\no=- 1 1 IN IP4 0.0.0.0\r\n' });

  it('offer/answer/candidate chỉ chuyển giữa hai người đang tham gia; người gửi do máy chủ gắn, không lấy từ client', async () => {
    const s = setup();
    const callId = await active(s);
    ok(await s.calls.signal(principal(U.binh), 'sock-binh', { ...offer(callId, U.an), from: U.chi }, s.emit));
    const received = s.to(U.an, 'call.signal');
    expect(received).toHaveLength(1);
    expect(received[0]!.data).toMatchObject({ callId, from: U.binh, kind: 'offer' });
    ok(
      await s.calls.signal(
        principal(U.an),
        'sock-an',
        { callId, to: U.binh, kind: 'candidate', candidate: { candidate: 'candidate:1 1 udp 1 1.2.3.4 5 typ host', sdpMid: '0', sdpMLineIndex: 0 } },
        s.emit,
      ),
    );
    expect(s.to(U.binh, 'call.signal')[0]!.data).toMatchObject({ from: U.an, kind: 'candidate' });
  });

  it('người ngoài cuộc, hoặc gửi tới người chưa vào cuộc, hoặc tự gửi cho mình đều bị từ chối', async () => {
    const s = setup();
    s.conversations.set(CONV, { audience: 'members', userIds: [U.binh] });
    const callId = ok(await s.calls.invite(principal(U.an), 'sock-an', 'c', { conversationId: CONV, media: 'audio' }, s.emit)).call.callId;
    // Bình mới được mời, chưa nhận: chưa nhận được tín hiệu.
    expect(err(await s.calls.signal(principal(U.an), 'sock-an', offer(callId, U.binh), s.emit))).toBe('forbidden');
    await s.calls.accept(principal(U.binh), 'sock-binh', { callId }, s.emit);
    expect(err(await s.calls.signal(principal(U.chi), 'sock-chi', offer(callId, U.an), s.emit))).toBe('forbidden');
    expect(err(await s.calls.signal(principal(U.an), 'sock-an', offer(callId, U.an), s.emit))).toBe('forbidden');
    expect(err(await s.calls.signal(principal(U.an), 'sock-an', offer(callId, U.chi), s.emit))).toBe('forbidden');
    expect(s.to(U.chi, 'call.signal')).toHaveLength(0);
  });

  it('kiểm tra dữ liệu: SDP phải bắt đầu bằng v=0 và không quá dài, candidate đúng dạng, cuộc đã kết thúc thì không chuyển', async () => {
    const s = setup();
    const callId = await active(s);
    expect(err(await s.calls.signal(principal(U.an), 'sock-an', { callId, to: U.binh, kind: 'offer', sdp: 'rác' }, s.emit))).toBe('invalid');
    expect(err(await s.calls.signal(principal(U.an), 'sock-an', { callId, to: U.binh, kind: 'offer', sdp: `v=0${'a'.repeat(70_000)}` }, s.emit))).toBe('invalid');
    expect(err(await s.calls.signal(principal(U.an), 'sock-an', { callId, to: U.binh, kind: 'candidate', candidate: { candidate: 5 } }, s.emit))).toBe('invalid');
    expect(err(await s.calls.signal(principal(U.an), 'sock-an', { callId, to: U.binh, kind: 'x' }, s.emit))).toBe('invalid');
    await s.calls.end(principal(U.an), { callId }, s.emit);
    expect(err(await s.calls.signal(principal(U.an), 'sock-an', offer(callId, U.binh), s.emit))).toBe('ended');
  });

  it('giới hạn tần suất tín hiệu theo socket', async () => {
    const s = setup();
    const callId = await active(s);
    const send = () =>
      s.calls.signal(principal(U.an), 'sock-an', { callId, to: U.binh, kind: 'candidate', candidate: { candidate: 'candidate:1' } }, s.emit);
    let limited = 0;
    for (let i = 0; i < 450; i += 1) if (!(await send()).ok) limited += 1;
    expect(limited).toBe(50);
    await s.advance(11_000);
    expect((await send()).ok).toBe(true);
  });
});
