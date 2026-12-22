import type { TenantUserPrincipal } from '@enterprise-platform/contracts-identity';
import type { CallAck, CallState, RealtimeEventEnvelope } from '@enterprise-platform/contracts-realtime';
import type { ChatTypingRecipients } from '@enterprise-platform/contracts-chat';
import { InMemoryCallStore } from './realtime-call-store';
import { RealtimeCalls, type RealtimeCallsOptions } from './realtime-calls';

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

function setup(options: RealtimeCallsOptions = {}) {
  let clock = 1_000_000;
  const events: RealtimeEventEnvelope[] = [];
  const timers: { fn: () => void; at: number; cancelled: boolean }[] = [];
  const conversations = new Map<string, ChatTypingRecipients | null>();
  const requests: string[] = [];
  const mediaCalls: string[] = [];
  const mediaFailure = { next: false };
  const tenantPeople = new Set<string>(Object.values(U));
  /** Người đang có trợ lý máy tính mở trang chat (máy chủ thật hỏi trạng thái trực tuyến trong Valkey). */
  const desktop = new Set<string>();
  const desktopFailure = { next: false };
  const store = new InMemoryCallStore(() => clock);
  const media = {
    muteParticipant: async (room: string, identity: string) => {
      if (mediaFailure.next) throw new Error('livekit down');
      mediaCalls.push(`mute:${room}:${identity}`);
    },
    removeParticipant: async (room: string, identity: string) => {
      if (mediaFailure.next) throw new Error('livekit down');
      mediaCalls.push(`kick:${room}:${identity}`);
    },
    deleteRoom: async (room: string) => void mediaCalls.push(`delete:${room}`),
  };
  const directory = {
    existing: async (_cookie: string | undefined, ids: readonly string[]) => new Set(ids.filter((id) => tenantPeople.has(id))),
  };
  const calls = new RealtimeCalls(
    store,
    {
      recipients: async (_cookie, conversationId) => {
        requests.push(conversationId);
        return conversations.get(conversationId) ?? null;
      },
    },
    media,
    directory,
    {
      ringTimeoutMs: 45_000,
      ringDevices: {
        desktopOnline: async (_tenantId, userId) => {
          if (desktopFailure.next) throw new Error('valkey down');
          return desktop.has(userId);
        },
      },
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
    clock += ms;
    for (const timer of timers.filter((entry) => !entry.cancelled && entry.at <= clock)) {
      timer.cancelled = true;
      timer.fn();
    }
    await new Promise((resolve) => setImmediate(resolve));
  };
  const to = (userId: string, event: string) => events.filter((e) => e.userId === userId && e.event === event);
  const lastState = (userId: string) => to(userId, 'call.state').at(-1)?.data as CallState | undefined;
  return { calls, emit, events, conversations, requests, store, advance, to, lastState, timers, mediaCalls, mediaFailure, tenantPeople, desktop, desktopFailure };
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
      // Thiết bị bấm gọi (băm phiên) giữ người gọi trong cuộc: thiết bị khác của người gọi không xin được thẻ.
      { userId: U.an, status: 'joined', joinedAt: expect.any(String), device: expect.any(String) },
      { userId: U.binh, status: 'invited', invitedAt: expect.any(String) },
    ]);
    expect(ack.call.hostId).toBe(U.an);
    expect(ack.call.mode).toBe('pair');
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

  it('nhận máy: cuộc thành "đang diễn ra", mọi người nhận trạng thái mới', async () => {
    const s = setup();
    const callId = await started(s);
    const ack = ok(await s.calls.accept(principal(U.binh), 'sock-binh', { callId }, s.emit));
    expect(ack.call.status).toBe('active');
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

  it('nhóm: người được mời vẫn nhận được khi cuộc đã diễn ra (vào giữa chừng)', async () => {
    const s = setup({ maxParticipants: 4 });
    const callId = await started(s, [U.binh, U.chi]);
    await s.calls.accept(principal(U.binh), 'sock-binh', { callId }, s.emit);
    const ack = ok(await s.calls.accept(principal(U.chi), 'sock-chi', { callId }, s.emit));
    expect(ack.call.participants.filter((p) => p.status === 'joined').map((p) => p.userId).sort()).toEqual([U.an, U.binh, U.chi].sort());
  });

  it('socket ngắt (đóng tab, mất mạng) mà không nối lại trong thời gian chờ thì người đó rời cuộc gọi', async () => {
    const s = setup();
    const callId = await started(s);
    await s.calls.accept(principal(U.binh), 'sock-binh', { callId }, s.emit);
    await s.calls.forgetSocket('sock-binh', s.emit);
    // Chưa rời ngay: chờ thiết bị nối lại.
    expect(s.lastState(U.an)?.status).toBe('active');
    await s.advance(30_000);
    expect(s.lastState(U.an)?.status).toBe('ended');
    expect(await s.store.claimUser(T, U.binh, 'new', 1000)).toBeNull();
  });

  it('đóng có chủ ý (immediate) thì rời ngay như trước', async () => {
    const s = setup();
    const callId = await started(s);
    await s.calls.accept(principal(U.binh), 'sock-binh', { callId }, s.emit);
    await s.calls.forgetSocket('sock-binh', s.emit, { immediate: true });
    expect(s.lastState(U.an)?.status).toBe('ended');
  });

  it('người gọi đóng tab khi đang đổ chuông: cuộc bị huỷ (sau thời gian chờ nối lại)', async () => {
    const s = setup();
    await started(s);
    await s.calls.forgetSocket('sock-an', s.emit);
    expect(s.to(U.binh, 'call.state')).toHaveLength(0);
    await s.advance(30_000);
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


describe('RealtimeCalls: phòng họp (mời thêm, chủ phòng)', () => {
  async function active(s: ReturnType<typeof setup>, userIds = [U.binh]) {
    s.conversations.set(CONV, { audience: 'members', userIds });
    const callId = ok(await s.calls.invite(principal(U.an), 'sock-an', 'c', { conversationId: CONV, media: 'video' }, s.emit)).call.callId;
    for (const userId of userIds) await s.calls.accept(principal(userId), `sock-${userId}`, { callId }, s.emit);
    return callId;
  }
  const room = (callId: string) => `ep-${T}-${callId}`;

  it('chủ phòng mời thêm người cùng công ty: họ nhận call.incoming, cuộc thành "phòng họp", mọi người thấy trạng thái mới', async () => {
    const s = setup();
    const callId = await active(s);
    const ack = ok(await s.calls.add(principal(U.an), 'c', { callId, userIds: [U.chi, U.dung] }, s.emit));
    expect(ack.call.mode).toBe('room');
    expect(ack.call.participants.filter((p) => p.status === 'invited').map((p) => p.userId).sort()).toEqual([U.chi, U.dung].sort());
    expect(s.to(U.chi, 'call.incoming')).toHaveLength(1);
    expect(s.lastState(U.binh)?.participants.find((p) => p.userId === U.chi)?.status).toBe('invited');
  });

  it('chỉ chủ phòng mới mời thêm; người ngoài công ty, id sai dạng, danh sách rỗng hoặc quá dài bị từ chối', async () => {
    const s = setup();
    const callId = await active(s);
    expect(err(await s.calls.add(principal(U.binh), 'c', { callId, userIds: [U.chi] }, s.emit))).toBe('forbidden');
    s.tenantPeople.delete(U.chi);
    expect(err(await s.calls.add(principal(U.an), 'c', { callId, userIds: [U.chi] }, s.emit))).toBe('forbidden');
    expect(err(await s.calls.add(principal(U.an), 'c', { callId, userIds: [] }, s.emit))).toBe('invalid');
    expect(err(await s.calls.add(principal(U.an), 'c', { callId, userIds: ['khong-phai-uuid'] }, s.emit))).toBe('invalid');
    expect(err(await s.calls.add(principal(U.an), 'c', { callId, userIds: [U.an] }, s.emit))).toBe('invalid');
    expect(s.to(U.chi, 'call.incoming')).toHaveLength(0);
  });

  it('không mời được người đang bận ở cuộc khác, và vượt số người tối đa thì từ chối (không để lại dấu bận)', async () => {
    const s = setup({ maxParticipants: 3 });
    const callId = await active(s);
    await s.store.claimUser(T, U.chi, 'other', 60_000);
    expect(err(await s.calls.add(principal(U.an), 'c', { callId, userIds: [U.chi] }, s.emit))).toBe('busy');
    ok(await s.calls.add(principal(U.an), 'c', { callId, userIds: [U.dung] }, s.emit));
    s.tenantPeople.add(U.em);
    expect(err(await s.calls.add(principal(U.an), 'c', { callId, userIds: [U.em] }, s.emit))).toBe('too_many');
    expect(await s.store.claimUser(T, U.em, 'new', 1000)).toBeNull();
  });

  it('người được mời thêm có chuông riêng: nhỡ máy sau 45 giây tính từ lúc được mời, cuộc đang diễn ra không bị kết thúc', async () => {
    const s = setup();
    const callId = await active(s);
    await s.advance(30_000);
    ok(await s.calls.add(principal(U.an), 'c', { callId, userIds: [U.chi] }, s.emit));
    await s.advance(20_000);
    expect(s.lastState(U.an)?.participants.find((p) => p.userId === U.chi)?.status).toBe('invited');
    await s.advance(30_000);
    const state = s.lastState(U.an)!;
    expect(state.participants.find((p) => p.userId === U.chi)?.status).toBe('missed');
    expect(state.status).toBe('active');
    expect(await s.store.claimUser(T, U.chi, 'new', 1000)).toBeNull();
  });

  it('phòng họp: chủ phòng ở lại một mình vẫn giữ phòng; cuộc 1-1 thì kết thúc khi còn một người', async () => {
    const pair = setup();
    const pairId = await active(pair);
    await pair.calls.end(principal(U.binh), { callId: pairId }, pair.emit);
    expect(pair.lastState(U.an)?.status).toBe('ended');

    const s = setup();
    const callId = await active(s);
    ok(await s.calls.add(principal(U.an), 'c', { callId, userIds: [U.chi] }, s.emit));
    await s.calls.accept(principal(U.chi), 'sock-chi', { callId }, s.emit);
    await s.calls.end(principal(U.binh), { callId }, s.emit);
    await s.calls.end(principal(U.chi), { callId }, s.emit);
    expect(s.lastState(U.an)?.status).toBe('active');
    await s.calls.end(principal(U.an), { callId }, s.emit);
    expect(s.lastState(U.an)?.status).toBe('ended');
  });

  it('chủ phòng rời mà còn người khác: quyền chủ phòng chuyển cho người đang nghe đầu tiên', async () => {
    const s = setup();
    const callId = await active(s, [U.binh, U.chi]);
    await s.calls.end(principal(U.an), { callId }, s.emit);
    const state = s.lastState(U.binh)!;
    expect(state.status).toBe('active');
    expect(state.hostId).toBe(U.binh);
  });

  it('chủ phòng chuyển quyền cho người đang nghe; người khác không chuyển được', async () => {
    const s = setup();
    const callId = await active(s, [U.binh, U.chi]);
    expect(err(await s.calls.moderate(principal(U.binh), { callId, userId: U.chi, action: 'make-host' }, s.emit))).toBe('forbidden');
    ok(await s.calls.moderate(principal(U.an), { callId, userId: U.chi, action: 'make-host' }, s.emit));
    expect(s.lastState(U.binh)?.hostId).toBe(U.chi);
    expect(err(await s.calls.moderate(principal(U.an), { callId, userId: U.binh, action: 'mute' }, s.emit))).toBe('forbidden');
  });

  it('tắt mic: chỉ chủ phòng, chỉ với người đang tham gia, thi hành qua máy chủ LiveKit đúng phòng và đúng người', async () => {
    const s = setup();
    const callId = await active(s, [U.binh, U.chi]);
    expect(err(await s.calls.moderate(principal(U.binh), { callId, userId: U.chi, action: 'mute' }, s.emit))).toBe('forbidden');
    expect(err(await s.calls.moderate(principal(U.an), { callId, userId: U.an, action: 'mute' }, s.emit))).toBe('forbidden');
    expect(err(await s.calls.moderate(principal(U.an), { callId, userId: U.dung, action: 'mute' }, s.emit))).toBe('forbidden');
    expect(err(await s.calls.moderate(principal(U.an), { callId, userId: U.chi, action: 'bay' }, s.emit))).toBe('invalid');
    ok(await s.calls.moderate(principal(U.an), { callId, userId: U.chi, action: 'mute' }, s.emit));
    expect(s.mediaCalls).toContain(`mute:${room(callId)}:${U.chi}`);
    s.mediaFailure.next = true;
    expect(err(await s.calls.moderate(principal(U.an), { callId, userId: U.chi, action: 'mute' }, s.emit))).toBe('unavailable');
  });

  it('mời ra khỏi phòng: người đó bị đưa ra khỏi LiveKit, thành "đã rời", được giải phóng và mọi người thấy trạng thái mới', async () => {
    const s = setup();
    const callId = await active(s, [U.binh, U.chi]);
    ok(await s.calls.moderate(principal(U.an), { callId, userId: U.chi, action: 'kick' }, s.emit));
    expect(s.mediaCalls).toContain(`kick:${room(callId)}:${U.chi}`);
    expect(s.lastState(U.chi)?.participants.find((p) => p.userId === U.chi)?.status).toBe('left');
    expect(s.lastState(U.an)?.status).toBe('active');
    expect(await s.store.claimUser(T, U.chi, 'new', 1000)).toBeNull();
    // Bị mời ra thì không vào lại bằng thẻ cũ.
    expect((await s.calls.authorizeToken(principal(U.chi), callId)).ok).toBe(false);
  });

  it('kết thúc cho tất cả: chỉ chủ phòng; mọi người ra, phòng LiveKit bị đóng, lý do "host_ended"', async () => {
    const s = setup();
    const callId = await active(s, [U.binh, U.chi]);
    expect(err(await s.calls.end(principal(U.binh), { callId, all: true }, s.emit))).toBe('forbidden');
    ok(await s.calls.end(principal(U.an), { callId, all: true }, s.emit));
    const state = s.lastState(U.chi)!;
    expect(state.status).toBe('ended');
    expect(state.endReason).toBe('host_ended');
    expect(s.mediaCalls).toContain(`delete:${room(callId)}`);
    expect(await s.store.claimUser(T, U.binh, 'new', 1000)).toBeNull();
  });

  it('mọi cuộc gọi kết thúc đều đóng phòng LiveKit', async () => {
    const s = setup();
    const callId = await active(s);
    await s.calls.end(principal(U.binh), { callId }, s.emit);
    expect(s.mediaCalls).toContain(`delete:${room(callId)}`);
  });
});

describe('RealtimeCalls: cấp quyền vào phòng LiveKit', () => {
  it('chỉ người đang tham gia (đã nhận máy, hoặc là người gọi) mới có quyền lấy thẻ; chủ phòng được đánh dấu', async () => {
    const s = setup();
    s.conversations.set(CONV, { audience: 'members', userIds: [U.binh] });
    const callId = ok(await s.calls.invite(principal(U.an), 'sock-an', 'c', { conversationId: CONV, media: 'audio' }, s.emit)).call.callId;
    const host = await s.calls.authorizeToken(principal(U.an), callId);
    expect(host).toMatchObject({ ok: true, isHost: true, roomName: `ep-${T}-${callId}` });
    // Mới được mời, chưa nhận: chưa vào phòng được.
    expect(await s.calls.authorizeToken(principal(U.binh), callId)).toMatchObject({ ok: false, error: 'forbidden' });
    await s.calls.accept(principal(U.binh), 'sock-binh', { callId }, s.emit);
    expect(await s.calls.authorizeToken(principal(U.binh), callId)).toMatchObject({ ok: true, isHost: false });
    expect(await s.calls.authorizeToken(principal(U.chi), callId)).toMatchObject({ ok: false, error: 'forbidden' });
    expect(await s.calls.authorizeToken(principal(U.an), 'sai')).toMatchObject({ ok: false, error: 'invalid' });
    await s.calls.end(principal(U.an), { callId }, s.emit);
    expect(await s.calls.authorizeToken(principal(U.an), callId)).toMatchObject({ ok: false, error: 'ended' });
  });

  it('tắt tính năng (chưa cấu hình LiveKit) thì không cấp thẻ', async () => {
    const s = setup({ enabled: false });
    expect(await s.calls.authorizeToken(principal(U.an), '99999999-9999-4999-8999-999999999999')).toMatchObject({ ok: false, error: 'not_supported' });
  });
});

describe('RealtimeCalls: có trợ lý máy tính thì chỉ trợ lý đổ chuông', () => {
  const incomingOf = (s: ReturnType<typeof setup>, userId: string) =>
    s.to(userId, 'call.incoming').map((e) => e.data as { call: CallState; ringTimeoutMs: number; ringOn?: string });

  async function ringBinh(s: ReturnType<typeof setup>, userIds = [U.binh]) {
    s.conversations.set(CONV, { audience: 'members', userIds });
    return ok(await s.calls.invite(principal(U.an), 's1', 'c', { conversationId: CONV, media: 'audio' }, s.emit)).call;
  }

  it('người nhận có trợ lý đang mở trang chat: call.incoming mang ringOn "desktop"; không có trợ lý: "all" (web đổ chuông)', async () => {
    const s = setup();
    s.desktop.add(U.binh);
    await ringBinh(s, [U.binh, U.chi]);
    expect(incomingOf(s, U.binh).map((d) => d.ringOn)).toEqual(['desktop']);
    expect(incomingOf(s, U.chi).map((d) => d.ringOn)).toEqual(['all']);
  });

  it('không biết được (Valkey lỗi) hoặc không cấu hình: đổ chuông mọi nơi', async () => {
    const s = setup();
    s.desktop.add(U.binh);
    s.desktopFailure.next = true;
    await ringBinh(s);
    expect(incomingOf(s, U.binh)[0]?.ringOn).toBe('all');
    const plain = setup({ ringDevices: undefined });
    plain.desktop.add(U.binh);
    await ringBinh(plain);
    expect(incomingOf(plain, U.binh)[0]?.ringOn).toBe('all');
  });

  it('mời thêm giữa cuộc cũng theo luật này', async () => {
    const s = setup();
    const call = await ringBinh(s);
    ok(await s.calls.accept(principal(U.binh), 's2', { callId: call.callId }, s.emit));
    s.desktop.add(U.chi);
    ok(await s.calls.add(principal(U.an), 'c', { callId: call.callId, userIds: [U.chi] }, s.emit));
    expect(incomingOf(s, U.chi).map((d) => d.ringOn)).toEqual(['desktop']);
  });

  it('trợ lý rớt giữa lúc đổ chuông: sau một nhịp chờ, gửi lại call.incoming "all" với thời gian chuông còn lại để web đổ chuông', async () => {
    const s = setup();
    s.desktop.add(U.binh);
    const call = await ringBinh(s);
    await s.advance(10_000);
    s.desktop.delete(U.binh);
    s.calls.desktopLeft(T, U.binh, s.emit);
    await s.advance(4_000);
    expect(incomingOf(s, U.binh)).toHaveLength(1);
    await s.advance(2_000);
    const again = incomingOf(s, U.binh);
    expect(again).toHaveLength(2);
    expect(again[1]).toMatchObject({ ringOn: 'all', ringTimeoutMs: 45_000 - 16_000 });
    expect(again[1]!.call.callId).toBe(call.callId);
    // Người gọi không nhận gì thêm.
    expect(s.to(U.an, 'call.incoming')).toHaveLength(0);
  });

  it('trợ lý nối lại ngay (tải lại trang) thì không chuyển sang web', async () => {
    const s = setup();
    s.desktop.add(U.binh);
    await ringBinh(s);
    s.calls.desktopLeft(T, U.binh, s.emit);
    await s.advance(5_000);
    expect(incomingOf(s, U.binh)).toHaveLength(1);
  });

  it('không gửi lại khi cuộc gọi đã được nhận/từ chối/kết thúc, hoặc không có cuộc gọi nào đang đổ chuông', async () => {
    const s = setup();
    s.desktop.add(U.binh);
    const call = await ringBinh(s);
    ok(await s.calls.accept(principal(U.binh), 'desk', { callId: call.callId }, s.emit));
    s.desktop.delete(U.binh);
    s.calls.desktopLeft(T, U.binh, s.emit);
    await s.advance(5_000);
    expect(incomingOf(s, U.binh)).toHaveLength(1);

    const idle = setup();
    idle.calls.desktopLeft(T, U.binh, idle.emit);
    await idle.advance(5_000);
    expect(idle.events).toHaveLength(0);
  });

  it('chuông sắp hết giờ thì thôi không chuyển', async () => {
    const s = setup();
    s.desktop.add(U.binh);
    await ringBinh(s);
    await s.advance(38_000);
    s.desktop.delete(U.binh);
    s.calls.desktopLeft(T, U.binh, s.emit);
    await s.advance(6_000);
    expect(incomingOf(s, U.binh)).toHaveLength(1);
  });
});
