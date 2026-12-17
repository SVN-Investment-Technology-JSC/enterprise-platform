import type { TenantUserPrincipal } from '@enterprise-platform/contracts-identity';
import type { CallAck, CallState, RealtimeEventEnvelope } from '@enterprise-platform/contracts-realtime';
import type { MeetingLookup } from './realtime-call-ports';
import { InMemoryCallStore } from './realtime-call-store';
import { RealtimeCalls } from './realtime-calls';

const T = 'tenant-1';
const CODE = 'k3m9x2tq7d4h';
const MEETING = 'bbbbbbbb-0000-4000-8000-000000000001';
const U = {
  an: 'aaaaaaaa-0000-4000-8000-000000000001',
  binh: 'aaaaaaaa-0000-4000-8000-000000000002',
  chi: 'aaaaaaaa-0000-4000-8000-000000000003',
  dung: 'aaaaaaaa-0000-4000-8000-000000000004',
};
const principal = (userId: string, tenantId = T): TenantUserPrincipal =>
  ({ tenantId, userId, sessionId: `s-${userId}`, displayName: userId } as unknown as TenantUserPrincipal);

interface Setup {
  readonly maxParticipants?: number;
}

function setup(options: Setup = {}) {
  let clock = 1_000_000;
  const events: RealtimeEventEnvelope[] = [];
  const mediaCalls: string[] = [];
  const pushed: string[] = [];
  const ended: string[] = [];
  const lookups: { cookie: string | undefined; code: string }[] = [];
  /** Cuộc họp của từng công ty (máy chủ thật: core API tra theo công ty của phiên). */
  const meetings = new Map<string, MeetingLookup>([[`${T}:${CODE}`, { ok: true, meeting: { id: MEETING, code: CODE, title: 'Họp giao ban', createdBy: U.an } }]]);
  const failure = { lookup: false };
  const people = new Set<string>(Object.values(U));
  const store = new InMemoryCallStore(() => clock);
  const calls = new RealtimeCalls(
    store,
    { recipients: async () => null },
    {
      muteParticipant: async (room, identity) => void mediaCalls.push(`mute:${room}:${identity}`),
      removeParticipant: async (room, identity) => void mediaCalls.push(`kick:${room}:${identity}`),
      deleteRoom: async (room) => void mediaCalls.push(`delete:${room}`),
    },
    { existing: async (_cookie, ids) => new Set(ids.filter((id) => people.has(id))) },
    {
      ringTimeoutMs: 45_000,
      maxParticipants: options.maxParticipants ?? 25,
      push: {
        incoming: (_tenant, payload) => void pushed.push(`incoming:${payload.callId}`),
        cancelled: (_tenant, payload) => void pushed.push(`cancelled:${payload.callId}`),
      },
      ended: { ended: (_tenant, payload) => void ended.push(payload.callId) },
      meetings: {
        lookup: async (cookie, code) => {
          lookups.push({ cookie, code });
          if (failure.lookup) throw new Error('core down');
          // Tra theo công ty của phiên: cookie mang công ty (ở đây suy từ chuỗi cookie `tenant=...`).
          const tenant = /tenant=([^;]+)/.exec(cookie ?? '')?.[1] ?? T;
          return meetings.get(`${tenant}:${code}`) ?? { ok: false, reason: 'not_found' };
        },
      },
    },
    () => clock,
    () => () => undefined,
  );
  const emit = { user: async (event: RealtimeEventEnvelope) => void events.push(event) };
  const to = (userId: string, event: string) => events.filter((e) => e.userId === userId && e.event === event);
  const lastState = (userId: string) => to(userId, 'call.state').at(-1)?.data as CallState | undefined;
  const join = (userId: string, socket = `sock-${userId}`, code: unknown = CODE, tenantId = T) =>
    calls.joinMeeting(principal(userId, tenantId), socket, `ep_access=x; tenant=${tenantId}`, { code }, emit);
  return {
    calls,
    emit,
    events,
    store,
    to,
    lastState,
    join,
    mediaCalls,
    pushed,
    ended,
    lookups,
    meetings,
    failure,
    people,
    advance: (ms: number) => void (clock += ms),
  };
}

const ok = (ack: CallAck) => {
  if (!ack.ok) throw new Error(`expected ok, got ${ack.error}: ${ack.message}`);
  return ack.call;
};
const err = (ack: CallAck) => {
  if (ack.ok) throw new Error('expected error');
  return ack.error;
};

describe('Họp bằng link: vào họp', () => {
  it('người đầu tiên vào tạo phòng: không đổ chuông, không hội thoại, không push, chủ phòng là người đó', async () => {
    const s = setup();
    const call = ok(await s.join(U.binh));
    expect(call.meeting).toEqual({ id: MEETING, code: CODE, title: 'Họp giao ban', ownerId: U.an });
    expect(call.conversationId).toBeUndefined();
    expect(call.mode).toBe('room');
    expect(call.status).toBe('active');
    expect(call.hostId).toBe(U.binh);
    expect(call.participants).toEqual([expect.objectContaining({ userId: U.binh, status: 'joined' })]);
    expect(s.events.filter((e) => e.event === 'call.incoming')).toHaveLength(0);
    expect(s.pushed).toHaveLength(0);
    // Người vào nhận trạng thái phòng qua socket.
    expect(s.lastState(U.binh)?.callId).toBe(call.callId);
    expect(await s.store.userCall(T, U.binh)).toBe(call.callId);
    expect(await s.store.meetingRoom(T, MEETING)).toBe(call.callId);
  });

  it('người sau vào chung phòng, thành joined ngay, mọi người nhận trạng thái mới', async () => {
    const s = setup();
    const first = ok(await s.join(U.binh));
    const second = ok(await s.join(U.chi));
    expect(second.callId).toBe(first.callId);
    expect(second.participants.filter((p) => p.status === 'joined').map((p) => p.userId).sort()).toEqual([U.binh, U.chi].sort());
    expect(s.lastState(U.binh)?.participants).toHaveLength(2);
    expect(s.lastState(U.chi)?.participants).toHaveLength(2);
    expect(s.events.filter((e) => e.event === 'call.incoming')).toHaveLength(0);
    expect(second.hostId).toBe(U.binh);
  });

  it('vào lại khi đã ở trong phòng là idempotent', async () => {
    const s = setup();
    const first = ok(await s.join(U.binh));
    const again = ok(await s.join(U.binh, 'tab-2'));
    expect(again.callId).toBe(first.callId);
    expect(again.participants).toHaveLength(1);
  });

  it('người tạo vào sau thì lấy lại quyền chủ phòng', async () => {
    const s = setup();
    ok(await s.join(U.binh));
    const call = ok(await s.join(U.an));
    expect(call.hostId).toBe(U.an);
  });

  it('cuộc họp không tồn tại, mã sai dạng, hoặc của công ty khác: cùng một lỗi not_found, không lộ tên', async () => {
    const s = setup();
    expect(err(await s.join(U.binh, 's', 'zzzzzzzzzzzz'))).toBe('not_found');
    expect(err(await s.join(U.binh, 's', 'abc'))).toBe('not_found');
    expect(err(await s.join(U.binh, 's', 123))).toBe('not_found');
    const other = await s.join(U.chi, 's2', CODE, 'tenant-khac');
    expect(err(other)).toBe('not_found');
    expect(JSON.stringify(other)).not.toContain('Họp giao ban');
    expect(await s.store.meetingRoom('tenant-khac', MEETING)).toBeNull();
  });

  it('mã sai dạng không tốn một lần hỏi core; mã chữ hoa vẫn vào được', async () => {
    const s = setup();
    await s.join(U.binh, 's', 'abc');
    expect(s.lookups).toHaveLength(0);
    ok(await s.join(U.binh, 's', CODE.toUpperCase()));
    expect(s.lookups[0]?.code).toBe(CODE);
  });

  it('thu hồi/hết hạn: core trả not_found nên người mới không vào được (phòng đang họp vẫn chạy tới khi hết người)', async () => {
    const s = setup();
    const first = ok(await s.join(U.binh));
    s.meetings.delete(`${T}:${CODE}`);
    expect(err(await s.join(U.chi))).toBe('not_found');
    expect((await s.store.get(T, first.callId))?.status).toBe('active');
  });

  it('core lỗi/quá tải: unavailable / rate_limited, không tạo phòng', async () => {
    const s = setup();
    s.failure.lookup = true;
    expect(err(await s.join(U.binh))).toBe('unavailable');
    s.failure.lookup = false;
    s.meetings.set(`${T}:${CODE}`, { ok: false, reason: 'rate_limited' });
    expect(err(await s.join(U.binh))).toBe('rate_limited');
    s.meetings.set(`${T}:${CODE}`, { ok: false, reason: 'unavailable' });
    expect(err(await s.join(U.binh))).toBe('unavailable');
    expect(await s.store.meetingRoom(T, MEETING)).toBeNull();
  });

  it('chưa cấu hình tra cuộc họp hoặc tắt tính năng gọi: not_supported', async () => {
    const store = new InMemoryCallStore();
    const bare = new RealtimeCalls(store, { recipients: async () => null }, { muteParticipant: async () => undefined, removeParticipant: async () => undefined, deleteRoom: async () => undefined }, { existing: async () => new Set() });
    expect(err(await bare.joinMeeting(principal(U.an), 's', 'c', { code: CODE }, { user: async () => undefined }))).toBe('not_supported');
    const off = setup();
    const disabled = new RealtimeCalls(
      new InMemoryCallStore(),
      { recipients: async () => null },
      { muteParticipant: async () => undefined, removeParticipant: async () => undefined, deleteRoom: async () => undefined },
      { existing: async () => new Set() },
      { enabled: false, meetings: { lookup: async () => ({ ok: false, reason: 'not_found' }) } },
    );
    expect(err(await disabled.joinMeeting(principal(U.an), 's', 'c', { code: CODE }, off.emit))).toBe('not_supported');
  });

  it('giới hạn số người: người thứ 26 bị từ chối (too_many), người rời rồi thì có chỗ', async () => {
    const s = setup({ maxParticipants: 25 });
    const ids = Array.from({ length: 25 }, (_, index) => `cccccccc-0000-4000-8000-${String(index + 1).padStart(12, '0')}`);
    for (const id of ids) ok(await s.join(id));
    expect(err(await s.join(U.an))).toBe('too_many');
    await s.calls.end(principal(ids[3]!), { callId: (await s.store.meetingRoom(T, MEETING))! }, s.emit);
    ok(await s.join(U.an));
  });

  it('đang ở cuộc gọi/họp khác thì báo busy', async () => {
    const s = setup();
    await s.store.claimUser(T, U.binh, 'call-khac', 60_000);
    expect(err(await s.join(U.binh))).toBe('busy');
    expect(await s.store.meetingRoom(T, MEETING)).toBeNull();
  });

  it('giới hạn tần suất vào họp theo người (20/phút), qua phút mới thì được lại', async () => {
    const s = setup();
    for (let index = 0; index < 20; index += 1) ok(await s.join(U.binh));
    expect(err(await s.join(U.binh))).toBe('rate_limited');
    ok(await s.join(U.chi));
    s.advance(61_000);
    ok(await s.join(U.binh));
  });
});

describe('Họp bằng link: chủ phòng', () => {
  async function room() {
    const s = setup();
    const call = ok(await s.join(U.an));
    ok(await s.join(U.binh));
    ok(await s.join(U.chi));
    return { s, callId: call.callId };
  }

  it('chủ phòng tắt mic người khác; người không phải chủ phòng thì không', async () => {
    const { s, callId } = await room();
    ok(await s.calls.moderate(principal(U.an), { callId, userId: U.binh, action: 'mute' }, s.emit));
    expect(s.mediaCalls).toContain(`mute:ep-${T}-${callId}:${U.binh}`);
    expect(err(await s.calls.moderate(principal(U.binh), { callId, userId: U.chi, action: 'mute' }, s.emit))).toBe('forbidden');
    expect(err(await s.calls.moderate(principal(U.binh), { callId, userId: U.chi, action: 'kick' }, s.emit))).toBe('forbidden');
  });

  it('mời ra: người đó rời, bị ghi vào danh sách và KHÔNG tự vào lại bằng link', async () => {
    const { s, callId } = await room();
    ok(await s.calls.moderate(principal(U.an), { callId, userId: U.binh, action: 'kick' }, s.emit));
    expect(s.mediaCalls).toContain(`kick:ep-${T}-${callId}:${U.binh}`);
    const state = (await s.store.get(T, callId))!;
    expect(state.participants.find((p) => p.userId === U.binh)?.status).toBe('left');
    expect(state.kicked).toEqual([U.binh]);
    expect(err(await s.join(U.binh))).toBe('forbidden');
    // Người khác vẫn vào bình thường.
    ok(await s.join(U.dung));
  });

  it('chủ phòng mời lại người đã bị mời ra thì họ vào lại được; hết phòng thì danh sách chặn mất', async () => {
    const { s, callId } = await room();
    await s.calls.moderate(principal(U.an), { callId, userId: U.binh, action: 'kick' }, s.emit);
    const added = ok(await s.calls.add(principal(U.an), 'c', { callId, userIds: [U.binh] }, s.emit));
    expect(added.kicked).toEqual([]);
    expect(s.pushed).toHaveLength(0);
    // Người được mời nhận chuông qua socket, có call.meeting.
    const incoming = s.to(U.binh, 'call.incoming').at(-1)?.data as { call: CallState } | undefined;
    expect(incoming?.call.meeting?.id).toBe(MEETING);
    ok(await s.calls.accept(principal(U.binh), 'sock-binh', { callId }, s.emit));
    expect((await s.store.get(T, callId))?.participants.find((p) => p.userId === U.binh)?.status).toBe('joined');
  });

  it('kết thúc cho tất cả: mọi người ra, phòng LiveKit đóng, không thẻ cuộc gọi; link mở được phòng mới', async () => {
    const { s, callId } = await room();
    expect(err(await s.calls.end(principal(U.binh), { callId, all: true }, s.emit))).toBe('forbidden');
    const done = ok(await s.calls.end(principal(U.an), { callId, all: true }, s.emit));
    expect(done.status).toBe('ended');
    expect(done.endReason).toBe('host_ended');
    expect(s.mediaCalls).toContain(`delete:ep-${T}-${callId}`);
    expect(s.ended).toHaveLength(0);
    expect(await s.store.meetingRoom(T, MEETING)).toBeNull();
    expect(await s.store.userCall(T, U.binh)).toBeNull();
    const fresh = ok(await s.join(U.binh));
    expect(fresh.callId).not.toBe(callId);
    expect(fresh.kicked).toBeUndefined();
  });

  it('chủ phòng rời thì quyền chuyển cho người đang nghe; hết người thì phòng đóng và link vẫn dùng được', async () => {
    const { s, callId } = await room();
    await s.calls.end(principal(U.an), { callId }, s.emit);
    expect((await s.store.get(T, callId))?.hostId).not.toBe(U.an);
    await s.calls.end(principal(U.binh), { callId }, s.emit);
    await s.calls.end(principal(U.chi), { callId }, s.emit);
    expect((await s.store.get(T, callId))?.status).toBe('ended');
    expect(await s.store.meetingRoom(T, MEETING)).toBeNull();
    expect(s.ended).toHaveLength(0);
    const fresh = ok(await s.join(U.an));
    expect(fresh.callId).not.toBe(callId);
    expect(fresh.hostId).toBe(U.an);
  });

  it('chuyển quyền chủ phòng', async () => {
    const { s, callId } = await room();
    const next = ok(await s.calls.moderate(principal(U.an), { callId, userId: U.chi, action: 'make-host' }, s.emit));
    expect(next.hostId).toBe(U.chi);
  });

  it('mời thêm (call.add) vẫn qua kiểm danh bạ công ty và chỉ chủ phòng làm được', async () => {
    const { s, callId } = await room();
    expect(err(await s.calls.add(principal(U.binh), 'c', { callId, userIds: [U.dung] }, s.emit))).toBe('forbidden');
    ok(await s.calls.add(principal(U.an), 'c', { callId, userIds: [U.dung] }, s.emit));
    expect(s.to(U.dung, 'call.incoming')).toHaveLength(1);
    expect(s.pushed).toHaveLength(0);
  });

  it('socket ngắt: người đó tự rời phòng họp', async () => {
    const { s, callId } = await room();
    // Hết thời gian chờ nối lại (đi thẳng: bộ hẹn giờ của bài thử này không chạy).
    await s.calls.forgetSocket(`sock-${U.chi}`, s.emit, { immediate: true });
    expect((await s.store.get(T, callId))?.participants.find((p) => p.userId === U.chi)?.status).toBe('left');
    expect(await s.store.userCall(T, U.chi)).toBeNull();
  });

  it('thẻ vào phòng chỉ cấp cho người đang ở trong phòng họp', async () => {
    const { s, callId } = await room();
    expect((await s.calls.authorizeToken(principal(U.chi), callId)).ok).toBe(true);
    expect((await s.calls.authorizeToken(principal(U.dung), callId)).ok).toBe(false);
  });
});
