import type { TenantUserPrincipal } from '@enterprise-platform/contracts-identity';
import type { ChatTypingRecipients } from '@enterprise-platform/contracts-chat';
import { callRoomName, type CallAck, type CallEndedPayload, type CallState, type RealtimeEventEnvelope } from '@enterprise-platform/contracts-realtime';
import { InMemoryCallStore } from './realtime-call-store';
import type { CallMediaEvent } from './realtime-call-media';
import { CALL_JOIN_GRACE_MS, CALL_JOIN_TIMEOUT_MS, callJoinTimeoutMs, RealtimeCalls, type RealtimeCallsOptions } from './realtime-calls';

/**
 * Biết chính xác khi nào hai bên có tiếng (webhook LiveKit, hỏi thẳng LiveKit, mốc `remote_audio` của máy khách): thời lượng tính từ lúc có tiếng, cuộc nhận máy
 * mà không bao giờ nối được thành "Không kết nối được" (`failed`), người gọi được báo "đã kết nối", và kiểm "nhận rồi mà không vào phòng" KHÔNG cúp nhầm khi
 * mạng chậm. Không có webhook thì mọi thứ như cũ.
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

type LiveRoom = Array<{ identity: string; active: boolean }> | 'down';

function setup(options: RealtimeCallsOptions = {}) {
  let clock = 1_800_000_000_000;
  const events: RealtimeEventEnvelope[] = [];
  const logs: { event: string; fields: Record<string, unknown> }[] = [];
  const ended: CallEndedPayload[] = [];
  const timers: { fn: () => void; at: number; cancelled: boolean }[] = [];
  const conversations = new Map<string, ChatTypingRecipients | null>();
  const store = new InMemoryCallStore(() => clock);
  const room: { live: LiveRoom; asked: number } = { live: [], asked: 0 };
  const calls = new RealtimeCalls(
    store,
    { recipients: async (_cookie, conversationId) => conversations.get(conversationId) ?? null },
    {
      muteParticipant: async () => undefined,
      removeParticipant: async () => undefined,
      deleteRoom: async () => undefined,
      participants: async () => {
        room.asked += 1;
        if (room.live === 'down') throw new Error('LiveKit không trả lời');
        return room.live;
      },
    },
    { existing: async (_cookie, ids) => new Set(ids) },
    {
      ringTimeoutMs: 45_000,
      ended: { ended: (_tenant, payload) => void ended.push(payload) },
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
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  const advance = async (ms: number) => {
    const target = clock + ms;
    for (;;) {
      const due = timers.filter((entry) => !entry.cancelled && entry.at <= target).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      clock = Math.max(clock, due.at);
      due.cancelled = true;
      due.fn();
      for (let i = 0; i < 5; i += 1) await flush();
    }
    clock = target;
    await flush();
  };
  const media = (kind: CallMediaEvent['kind'], callId: string, identity?: string) =>
    calls.mediaEvent({ kind, roomName: callRoomName(T, callId), ...(identity ? { identity } : {}) }, emit);
  const states = (userId: string) => events.filter((e) => e.userId === userId && e.event === 'call.state').map((e) => e.data as CallState);
  const lastState = (userId: string) => states(userId).at(-1);
  const logged = (event: string) => logs.filter((entry) => entry.event === event).map((entry) => entry.fields);
  return { calls, emit, events, conversations, store, advance, media, room, states, lastState, logged, ended, now: () => clock, setClock: (ms: number) => (clock = ms) };
}

const ok = (ack: CallAck) => {
  if (!ack.ok) throw new Error(`expected ok, got ${ack.error}`);
  return ack.call;
};

async function start(s: ReturnType<typeof setup>, userIds: string[] = [U.binh]) {
  s.conversations.set(CONV, { audience: 'members', userIds });
  return ok(await s.calls.invite(principal(U.an), 'sock-an', 'cookie', { conversationId: CONV, media: 'audio' }, s.emit)).callId;
}

describe('Webhook LiveKit: biết lúc hai bên có tiếng', () => {
  it('người gọi vào phòng lúc đổ chuông: ghi nhận, KHÔNG phát gì tới máy đang đổ chuông; nhận máy: "đang kết nối"; người nhận vào phòng: "đã kết nối"', async () => {
    const s = setup();
    const callId = await start(s);
    await s.advance(1_000);
    await s.media('room_started', callId);
    await s.media('participant_joined', callId, U.an);
    expect(s.states(U.binh)).toHaveLength(0);
    expect((await s.store.get(T, callId))?.mediaTracked).toBe(true);

    await s.advance(8_000);
    ok(await s.calls.accept(principal(U.binh), null, { callId }, s.emit, 'rest'));
    const connecting = s.lastState(U.an) as CallState;
    expect(connecting).toMatchObject({ status: 'active', mediaTracked: true });
    expect(connecting.connectedAt).toBeUndefined();
    expect(connecting.participants.find((p) => p.userId === U.an)).toMatchObject({ inRoom: true });

    await s.advance(6_300);
    await s.media('participant_joined', callId, U.binh);
    const connected = s.lastState(U.an) as CallState;
    expect(connected.connectedAt).toBe(new Date(s.now()).toISOString());
    expect(connected.participants.find((p) => p.userId === U.binh)).toMatchObject({ inRoom: true, roomJoinedAt: connected.connectedAt });
    expect(s.logged('call.connected')).toEqual([expect.objectContaining({ callId, via: 'webhook', answerToConnectMs: 6_300, sinceStartMs: 15_300 })]);
    expect(s.logged('call.media').map((f) => f['kind'])).toEqual(['room_started', 'participant_joined', 'participant_joined']);
  });

  it('thời lượng tính từ lúc có tiếng (không phải lúc bấm nhận): talkMs và connectedAt gửi worker', async () => {
    const s = setup();
    const callId = await start(s);
    await s.media('participant_joined', callId, U.an);
    await s.advance(9_000);
    ok(await s.calls.accept(principal(U.binh), 'sock-binh', { callId }, s.emit));
    await s.advance(18_000);
    await s.media('participant_joined', callId, U.binh);
    await s.advance(60_000);
    ok(await s.calls.end(principal(U.an), { callId }, s.emit));
    expect(s.logged('call.end')[0]).toMatchObject({ reason: 'hangup', talkMs: 60_000, answeredMs: 9_000, connectedMs: 27_000, mediaTracked: true });
    expect(s.ended[0]).toMatchObject({ endReason: 'hangup', answeredAt: expect.any(String), connectedAt: expect.any(String) });
    expect(Date.parse(s.ended[0]!.endedAt) - Date.parse(s.ended[0]!.connectedAt!)).toBe(60_000);
  });

  it('sự cố 4ce70054: nhận máy nhưng không vào được phòng, người gọi nghe im rồi cúp → "Không kết nối được", talkMs 0 (không phải 17 giây)', async () => {
    const s = setup();
    const callId = await start(s);
    await s.media('participant_joined', callId, U.an);
    await s.advance(9_000);
    ok(await s.calls.accept(principal(U.binh), null, { callId }, s.emit, 'rest'));
    await s.advance(17_000);
    ok(await s.calls.end(principal(U.an), { callId }, s.emit));
    expect(s.lastState(U.an)).toMatchObject({ status: 'ended', endReason: 'failed' });
    expect(s.logged('call.end')[0]).toMatchObject({ reason: 'failed', talkMs: 0 });
    expect(s.ended[0]).toMatchObject({ endReason: 'failed' });
    expect(s.ended[0]?.connectedAt).toBeUndefined();
  });

  it('KHÔNG có webhook (máy chủ không theo dõi được phòng): như cũ, thời lượng từ lúc nhận máy, không bao giờ "failed", không kiểm vào phòng', async () => {
    const s = setup();
    const callId = await start(s);
    await s.advance(9_000);
    ok(await s.calls.accept(principal(U.binh), null, { callId }, s.emit, 'rest'));
    ok(await s.calls.heartbeat(principal(U.binh), { callId }, 'sock-binh', s.emit));
    await s.advance(60_000);
    expect(s.room.asked).toBe(0);
    ok(await s.calls.end(principal(U.an), { callId }, s.emit));
    expect(s.lastState(U.an)).toMatchObject({ endReason: 'hangup' });
    expect(s.logged('call.end')[0]).toMatchObject({ reason: 'hangup', talkMs: 60_000, mediaTracked: false });
    expect(s.ended[0]?.connectedAt).toBeUndefined();
    expect(s.logged('call.join_timeout')).toEqual([]);
  });

  it('người rời phòng giữa cuộc (mạng rớt) thì phát trạng thái inRoom=false; cuộc không kết thúc vì việc đó', async () => {
    const s = setup();
    const callId = await start(s);
    await s.media('participant_joined', callId, U.an);
    ok(await s.calls.accept(principal(U.binh), 'sock-binh', { callId }, s.emit));
    await s.media('participant_joined', callId, U.binh);
    await s.media('participant_left', callId, U.binh);
    expect(s.lastState(U.an)?.participants.find((p) => p.userId === U.binh)).toMatchObject({ inRoom: false });
    expect(s.lastState(U.an)?.status).toBe('active');
    expect(s.lastState(U.an)?.connectedAt).toBeDefined();
  });

  it('bấm Nhận ở hai thiết bị: LiveKit đá kết nối cũ (DUPLICATE_IDENTITY) thì người đó vẫn được tính là đang ở trong phòng', async () => {
    const s = setup();
    const callId = await start(s);
    await s.media('participant_joined', callId, U.an);
    ok(await s.calls.accept(principal(U.binh), 'sock-binh', { callId }, s.emit));
    await s.media('participant_joined', callId, U.binh);
    await s.calls.mediaEvent({ kind: 'participant_left', roomName: callRoomName(T, callId), identity: U.binh, reason: 'DUPLICATE_IDENTITY' }, s.emit);
    expect((await s.store.get(T, callId))?.participants.find((p) => p.userId === U.binh)?.inRoom).toBe(true);
    expect(s.logged('call.media').at(-1)).toMatchObject({ kind: 'participant_left', reason: 'DUPLICATE_IDENTITY' });
  });

  it('webhook của cuộc lạ / đã kết thúc / phòng họp: chỉ ghi nhật ký (hoặc bỏ), không đổi gì, không ném', async () => {
    const s = setup();
    await expect(s.calls.mediaEvent({ kind: 'participant_joined', roomName: 'phong-la', identity: U.an }, s.emit)).resolves.toBeUndefined();
    await expect(s.calls.mediaEvent({ kind: 'participant_joined', roomName: callRoomName(T, '99999999-9999-4999-8999-999999999999'), identity: U.an }, s.emit)).resolves.toBeUndefined();
    const callId = await start(s);
    ok(await s.calls.end(principal(U.an), { callId }, s.emit));
    const before = s.events.length;
    await s.media('participant_joined', callId, U.an);
    expect(s.events.length).toBe(before);
    expect((await s.store.get(T, callId))?.mediaTracked).toBeUndefined();
  });
});

describe('Nhận máy mà không vào được phòng (kiểm sau 20 giây)', () => {
  async function answered(s: ReturnType<typeof setup>) {
    const callId = await start(s);
    await s.media('participant_joined', callId, U.an);
    await s.advance(9_000);
    ok(await s.calls.accept(principal(U.binh), 'sock-binh', { callId }, s.emit));
    return callId;
  }

  it('LiveKit xác nhận người nhận không có trong phòng: kết thúc "failed" sau 20 giây, ghi call.join_timeout, thẻ cuộc gọi "không kết nối được"', async () => {
    const s = setup();
    s.room.live = [{ identity: U.an, active: true }];
    const callId = await answered(s);
    await s.advance(CALL_JOIN_TIMEOUT_MS - 1);
    expect(s.lastState(U.an)?.status).toBe('active');
    await s.advance(1);
    expect(s.lastState(U.an)).toMatchObject({ status: 'ended', endReason: 'failed' });
    expect(s.lastState(U.binh)).toMatchObject({ status: 'ended', endReason: 'failed' });
    expect(s.logged('call.join_timeout')).toEqual([expect.objectContaining({ callId, absent: [`${U.binh}:absent`], sinceAnswerMs: CALL_JOIN_TIMEOUT_MS })]);
    expect(s.logged('call.end')[0]).toMatchObject({ reason: 'failed', cause: 'join_timeout', talkMs: 0 });
    expect(s.ended[0]).toMatchObject({ endReason: 'failed' });
    // Người dùng rảnh lại ngay (dấu bận đã bỏ).
    expect(await s.store.userCall(T, U.an)).toBeNull();
    expect(await s.store.userCall(T, U.binh)).toBeNull();
  });

  it('webhook trễ/mất nhưng LiveKit nói người nhận ĐÃ ở trong phòng: ghi nhận "đã kết nối", không cúp', async () => {
    const s = setup();
    s.room.live = [
      { identity: U.an, active: true },
      { identity: U.binh, active: true },
    ];
    const callId = await answered(s);
    await s.advance(CALL_JOIN_TIMEOUT_MS);
    expect(s.lastState(U.an)).toMatchObject({ status: 'active', connectedAt: expect.any(String) });
    expect(s.logged('call.join_check')).toEqual([expect.objectContaining({ callId, result: 'present', userIds: [U.binh] })]);
    expect(s.logged('call.connected')).toEqual([expect.objectContaining({ via: 'livekit_api' })]);
    await s.advance(60_000);
    expect(s.lastState(U.an)?.status).toBe('active');
  });

  it('mạng chậm: LiveKit thấy người nhận đang nối dở → chờ thêm 10 giây; nối xong trong lúc đó thì giữ cuộc gọi', async () => {
    const s = setup();
    s.room.live = [
      { identity: U.an, active: true },
      { identity: U.binh, active: false },
    ];
    const callId = await answered(s);
    await s.advance(CALL_JOIN_TIMEOUT_MS);
    expect(s.logged('call.join_check')).toEqual([expect.objectContaining({ result: 'joining', userIds: [U.binh], graceMs: CALL_JOIN_GRACE_MS })]);
    expect(s.lastState(U.an)?.status).toBe('active');
    await s.advance(4_000);
    await s.media('participant_joined', callId, U.binh);
    await s.advance(CALL_JOIN_GRACE_MS);
    expect(s.lastState(U.an)).toMatchObject({ status: 'active', connectedAt: expect.any(String) });
    expect(s.logged('call.join_timeout')).toEqual([]);
  });

  it('mạng chậm mà hết thời gian chờ thêm vẫn chưa thông: kết thúc "failed" (ghi rõ đang nối dở)', async () => {
    const s = setup();
    s.room.live = [
      { identity: U.an, active: true },
      { identity: U.binh, active: false },
    ];
    await answered(s);
    await s.advance(CALL_JOIN_TIMEOUT_MS + CALL_JOIN_GRACE_MS);
    expect(s.lastState(U.an)).toMatchObject({ status: 'ended', endReason: 'failed' });
    expect(s.logged('call.join_timeout')).toEqual([expect.objectContaining({ absent: [`${U.binh}:joining`], attempt: 1 })]);
  });

  it('LiveKit không trả lời: KHÔNG bao giờ cúp máy', async () => {
    const s = setup();
    s.room.live = 'down';
    await answered(s);
    await s.advance(CALL_JOIN_TIMEOUT_MS + 60_000);
    expect(s.lastState(U.an)?.status).toBe('active');
    expect(s.logged('call.join_check')).toEqual([expect.objectContaining({ result: 'livekit_unavailable' })]);
  });

  it('đã kết nối trước hạn: không hỏi LiveKit, không cúp; tắt bằng joinTimeoutMs = 0', async () => {
    const s = setup();
    const callId = await answered(s);
    await s.media('participant_joined', callId, U.binh);
    await s.advance(CALL_JOIN_TIMEOUT_MS + 5_000);
    expect(s.room.asked).toBe(0);
    expect(s.lastState(U.an)?.status).toBe('active');

    const off = setup({ joinTimeoutMs: 0 });
    off.room.live = [{ identity: U.an, active: true }];
    await answered(off);
    await off.advance(CALL_JOIN_TIMEOUT_MS * 3);
    expect(off.room.asked).toBe(0);
    expect(off.lastState(U.an)?.status).toBe('active');
  });

  it('cuộc nhóm còn người đang đổ chuông: chờ hết chuông rồi mới kiểm (không cắt chuông của người khác)', async () => {
    const s = setup();
    s.room.live = [{ identity: U.an, active: true }];
    const callId = await start(s, [U.binh, U.chi]);
    await s.media('participant_joined', callId, U.an);
    await s.advance(5_000);
    ok(await s.calls.accept(principal(U.binh), 'sock-binh', { callId }, s.emit));
    await s.advance(CALL_JOIN_TIMEOUT_MS);
    expect(s.room.asked).toBe(0);
    expect(s.lastState(U.chi)?.participants.find((p) => p.userId === U.chi)?.status).toBe('invited');
    // Hết chuông của Chi (45 giây) → kiểm → Bình vẫn vắng → "failed".
    await s.advance(25_000);
    expect(s.lastState(U.an)).toMatchObject({ status: 'ended', endReason: 'failed' });
  });

  it('biến môi trường CALL_JOIN_TIMEOUT_MS: 0 tắt, sai/quá ngưỡng thì mặc định', () => {
    expect(callJoinTimeoutMs({})).toBe(CALL_JOIN_TIMEOUT_MS);
    expect(callJoinTimeoutMs({ CALL_JOIN_TIMEOUT_MS: '0' })).toBe(0);
    expect(callJoinTimeoutMs({ CALL_JOIN_TIMEOUT_MS: '30000' })).toBe(30_000);
    expect(callJoinTimeoutMs({ CALL_JOIN_TIMEOUT_MS: '500' })).toBe(CALL_JOIN_TIMEOUT_MS);
    expect(callJoinTimeoutMs({ CALL_JOIN_TIMEOUT_MS: 'abc' })).toBe(CALL_JOIN_TIMEOUT_MS);
  });
});

describe('Đo đạc phía máy khách (POST calls/:id/events)', () => {
  it('ghi mỗi mốc một dòng call.client (giờ máy chủ tính), chỉ người trong cuộc; người ngoài / cuộc lạ bị bỏ lặng lẽ', async () => {
    const s = setup();
    const callId = await start(s);
    await s.advance(9_000);
    const body = {
      platform: 'android',
      appVersion: '2.1.0',
      network: 'cellular',
      events: [
        { stage: 'incoming_shown', at: new Date(s.now() - 8_000).toISOString() },
        { stage: 'answer_tapped', at: new Date(s.now()).toISOString(), detail: 'màn hình khoá' },
      ],
    };
    await s.calls.clientEvents({ tenantId: T, userId: U.binh }, callId, body, s.emit);
    expect(s.logged('call.client')).toEqual([
      expect.objectContaining({ callId, userId: U.binh, stage: 'incoming_shown', sinceStartMs: 1_000, platform: 'android', appVersion: '2.1.0', network: 'cellular' }),
      expect.objectContaining({ stage: 'answer_tapped', sinceStartMs: 9_000, detail: 'màn hình khoá', lagMs: 0 }),
    ]);
    await s.calls.clientEvents({ tenantId: T, userId: U.chi }, callId, body, s.emit);
    await s.calls.clientEvents({ tenantId: T, userId: U.binh }, '99999999-9999-4999-8999-999999999999', body, s.emit);
    await s.calls.clientEvents({ tenantId: T, userId: U.binh }, 'khong-phai-uuid', body, s.emit);
    await s.calls.clientEvents({ tenantId: T, userId: U.binh }, callId, 'rác', s.emit);
    expect(s.logged('call.client')).toHaveLength(2);
    expect(s.logged('call.client_dropped').map((f) => f['reason'])).toEqual(['not_participant', 'not_found', 'invalid']);
  });

  it('cuộc vừa kết thúc vẫn nhận mốc gửi muộn (bản ghi giữ 10 phút)', async () => {
    const s = setup();
    const callId = await start(s);
    ok(await s.calls.end(principal(U.an), { callId }, s.emit));
    await s.advance(5 * 60_000);
    await s.calls.clientEvents({ tenantId: T, userId: U.an }, callId, { platform: 'web', events: [{ stage: 'ended_local', at: new Date(s.now()).toISOString() }] }, s.emit);
    expect(s.logged('call.client')).toEqual([expect.objectContaining({ stage: 'ended_local' })]);
  });

  it('remote_audio khi máy chủ chưa biết mốc có tiếng (không có webhook): lấy làm connectedAt, phát trạng thái, thời lượng tính từ đó', async () => {
    const s = setup();
    const callId = await start(s);
    await s.advance(9_000);
    ok(await s.calls.accept(principal(U.binh), 'sock-binh', { callId }, s.emit));
    await s.advance(3_000);
    await s.calls.clientEvents({ tenantId: T, userId: U.an }, callId, { platform: 'web', events: [{ stage: 'remote_audio', at: new Date(s.now()).toISOString() }] }, s.emit);
    expect(s.lastState(U.binh)?.connectedAt).toBe(new Date(s.now()).toISOString());
    expect(s.logged('call.connected')).toEqual([expect.objectContaining({ via: 'client', answerToConnectMs: 3_000 })]);
    await s.advance(30_000);
    ok(await s.calls.end(principal(U.an), { callId }, s.emit));
    expect(s.logged('call.end')[0]).toMatchObject({ reason: 'hangup', talkMs: 30_000 });
  });

  it('quá 30 lần/phút thì bỏ (ghi call.client_dropped một lần); lỗi bất kỳ không bao giờ ném ra ngoài', async () => {
    const s = setup();
    const callId = await start(s);
    const body = { platform: 'ios', events: [{ stage: 'reconnecting', at: new Date(s.now()).toISOString() }] };
    for (let i = 0; i < 35; i += 1) await s.calls.clientEvents({ tenantId: T, userId: U.an }, callId, body, s.emit);
    expect(s.logged('call.client')).toHaveLength(30);
    expect(s.logged('call.client_dropped')).toEqual([expect.objectContaining({ reason: 'rate_limited' })]);
    const broken = setup();
    jest.spyOn(broken.store, 'get').mockRejectedValue(new Error('valkey down'));
    await expect(broken.calls.clientEvents({ tenantId: T, userId: U.an }, callId, body, broken.emit)).resolves.toBeUndefined();
  });
});

describe('Chuông không bao giờ kẹt khi hẹn giờ chuông bị mất (replica tắt)', () => {
  it('nhịp tim của người gọi thấy chuông đã quá hạn thì cho hết chuông: "Không ai bắt máy", người nhận rảnh lại', async () => {
    const s = setup();
    const callId = await start(s);
    // Mô phỏng replica giữ hẹn giờ đã chết: bỏ hẹn giờ chuông (không chạy).
    s.setClock(s.now() + 52_000);
    const ack = ok(await s.calls.heartbeat(principal(U.an), { callId }, 'sock-an', s.emit));
    expect(ack).toMatchObject({ status: 'ended', endReason: 'timeout' });
    expect(s.lastState(U.an)).toMatchObject({ status: 'ended', endReason: 'timeout' });
    expect(s.logged('call.ring_overdue')).toEqual([expect.objectContaining({ callId, by: U.an })]);
    expect(await s.store.userCall(T, U.binh)).toBeNull();
  });

  it('chuông chưa quá hạn thì nhịp tim không đụng tới', async () => {
    const s = setup();
    const callId = await start(s);
    s.setClock(s.now() + 30_000);
    expect(ok(await s.calls.heartbeat(principal(U.an), { callId }, 'sock-an', s.emit)).status).toBe('ringing');
    expect(s.logged('call.ring_overdue')).toEqual([]);
  });
});
