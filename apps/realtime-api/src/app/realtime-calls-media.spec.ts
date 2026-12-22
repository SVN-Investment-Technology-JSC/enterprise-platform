import type { TenantUserPrincipal } from '@enterprise-platform/contracts-identity';
import type { ChatTypingRecipients } from '@enterprise-platform/contracts-chat';
import { callRoomName, type CallAck, type CallEndedPayload, type CallState, type RealtimeEventEnvelope } from '@enterprise-platform/contracts-realtime';
import { InMemoryCallStore } from './realtime-call-store';
import type { CallMediaEvent } from './realtime-call-media';
import { CALL_CONNECT_FAILED_MIN_MS, CALL_JOIN_GRACE_MS, CALL_JOIN_TIMEOUT_MS, callJoinTimeoutMs, RealtimeCalls, type RealtimeCallsOptions } from './realtime-calls';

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

type LiveRoom = Array<{ identity: string; active: boolean; joinedAtMs?: number }> | 'down';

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
    expect(s.lastState(U.an)).toMatchObject({ status: 'ended', endReason: 'join_timeout' });
    expect(s.logged('call.end')[0]).toMatchObject({ reason: 'join_timeout', talkMs: 0 });
    expect(s.ended[0]).toMatchObject({ endReason: 'join_timeout' });
    expect(s.ended[0]?.connectedAt).toBeUndefined();
  });

  it('người gọi cúp ngay khi bên kia vừa bấm nghe (dưới 5 giây, chưa kịp có tiếng): cúp bình thường (hangup, 0 giây), không báo "Không kết nối được"', async () => {
    const s = setup();
    const callId = await start(s);
    await s.media('participant_joined', callId, U.an);
    await s.advance(9_000);
    ok(await s.calls.accept(principal(U.binh), null, { callId }, s.emit, 'rest'));
    await s.advance(CALL_CONNECT_FAILED_MIN_MS - 1_000);
    ok(await s.calls.end(principal(U.an), { callId }, s.emit));
    expect(s.lastState(U.binh)).toMatchObject({ status: 'ended', endReason: 'hangup' });
    expect(s.logged('call.end')[0]).toMatchObject({ reason: 'hangup', talkMs: 0 });
    expect(s.ended[0]).toMatchObject({ endReason: 'hangup', answeredAt: expect.any(String) });
  });

  it('KHÔNG có webhook, cuộc ngắn (< 20 giây): như cũ, thời lượng từ lúc nhận máy, không "join_timeout", không hỏi LiveKit', async () => {
    const s = setup();
    const callId = await start(s);
    await s.advance(9_000);
    ok(await s.calls.accept(principal(U.binh), null, { callId }, s.emit, 'rest'));
    ok(await s.calls.heartbeat(principal(U.binh), { callId }, 'sock-binh', s.emit));
    await s.advance(15_000);
    ok(await s.calls.end(principal(U.an), { callId }, s.emit));
    expect(s.room.asked).toBe(0);
    expect(s.lastState(U.an)).toMatchObject({ endReason: 'hangup' });
    expect(s.logged('call.end')[0]).toMatchObject({ reason: 'hangup', talkMs: 15_000, mediaTracked: false });
    expect(s.ended[0]?.connectedAt).toBeUndefined();
    expect(s.logged('call.join_timeout')).toEqual([]);
  });

  it('KHÔNG có webhook, cuộc dài: 20 giây sau khi nhận máy, LiveKit xác nhận hai bên trong phòng → connectedAt theo GIỜ VÀO PHÒNG của LiveKit, thời lượng đúng', async () => {
    const s = setup();
    const callId = await start(s);
    await s.advance(9_000);
    ok(await s.calls.accept(principal(U.binh), 'sock-binh', { callId }, s.emit));
    const answeredAt = s.now();
    s.room.live = [
      { identity: U.an, active: true, joinedAtMs: answeredAt - 8_000 },
      { identity: U.binh, active: true, joinedAtMs: answeredAt + 1_500 },
    ];
    await s.advance(CALL_JOIN_TIMEOUT_MS);
    expect(s.room.asked).toBe(1);
    expect((await s.store.get(T, callId))?.connectedAt).toBe(new Date(answeredAt + 1_500).toISOString());
    await s.advance(40_000);
    ok(await s.calls.end(principal(U.an), { callId }, s.emit));
    expect(s.logged('call.end')[0]).toMatchObject({ reason: 'hangup', talkMs: CALL_JOIN_TIMEOUT_MS + 40_000 - 1_500 });
  });

  it('KHÔNG có webhook, người nhận bấm nghe nhưng không vào phòng (app treo): LiveKit xác nhận vắng → "Không kết nối được" sau 20 giây', async () => {
    const s = setup();
    const callId = await start(s);
    await s.advance(9_000);
    ok(await s.calls.accept(principal(U.binh), null, { callId }, s.emit, 'rest'));
    s.room.live = [{ identity: U.an, active: true }];
    await s.advance(CALL_JOIN_TIMEOUT_MS);
    expect(s.lastState(U.an)).toMatchObject({ status: 'ended', endReason: 'join_timeout' });
    expect(s.ended[0]).toMatchObject({ endReason: 'join_timeout' });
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

  it('LiveKit xác nhận người nhận không có trong phòng: kết thúc "join_timeout" sau 20 giây, ghi call.join_timeout, thẻ cuộc gọi "không kết nối được"', async () => {
    const s = setup();
    s.room.live = [{ identity: U.an, active: true }];
    const callId = await answered(s);
    await s.advance(CALL_JOIN_TIMEOUT_MS - 1);
    expect(s.lastState(U.an)?.status).toBe('active');
    await s.advance(1);
    expect(s.lastState(U.an)).toMatchObject({ status: 'ended', endReason: 'join_timeout' });
    expect(s.lastState(U.binh)).toMatchObject({ status: 'ended', endReason: 'join_timeout' });
    expect(s.logged('call.join_timeout')).toEqual([expect.objectContaining({ callId, absent: [`${U.binh}:absent`], sinceAnswerMs: CALL_JOIN_TIMEOUT_MS })]);
    expect(s.logged('call.end')[0]).toMatchObject({ reason: 'join_timeout', cause: 'join_timeout', talkMs: 0 });
    expect(s.ended[0]).toMatchObject({ endReason: 'join_timeout' });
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

  it('mạng chậm mà hết thời gian chờ thêm vẫn chưa thông: kết thúc "join_timeout" (ghi rõ đang nối dở)', async () => {
    const s = setup();
    s.room.live = [
      { identity: U.an, active: true },
      { identity: U.binh, active: false },
    ];
    await answered(s);
    await s.advance(CALL_JOIN_TIMEOUT_MS + CALL_JOIN_GRACE_MS);
    expect(s.lastState(U.an)).toMatchObject({ status: 'ended', endReason: 'join_timeout' });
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
    // Hết chuông của Chi (45 giây) → kiểm → Bình vẫn vắng → "join_timeout".
    await s.advance(25_000);
    expect(s.lastState(U.an)).toMatchObject({ status: 'ended', endReason: 'join_timeout' });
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

  it('app gửi mốc lạ (lệch hợp đồng): mốc đúng vẫn ghi, mốc lạ ghi tên vào call.client_dropped (unknown_stage) để sửa app', async () => {
    const s = setup();
    const callId = await start(s);
    const at = new Date(s.now()).toISOString();
    await s.calls.clientEvents(
      { tenantId: T, userId: U.binh },
      callId,
      { platform: 'ios', network: 'mobile', events: [{ stage: 'incoming_shown', at }, { stage: 'pushkit_received', at }] },
      s.emit,
    );
    expect(s.logged('call.client')).toEqual([expect.objectContaining({ stage: 'incoming_shown', platform: 'ios', network: 'cellular' })]);
    expect(s.logged('call.client_dropped')).toEqual([expect.objectContaining({ callId, userId: U.binh, reason: 'unknown_stage', stages: ['pushkit_received'], platform: 'ios' })]);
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

describe('Chỉ MỘT thiết bị của một người nhận được cuộc gọi (sự cố 08/08b/08c của robot)', () => {
  /** Cùng người, thiết bị khác = phiên đăng nhập khác. */
  const onDevice = (userId: string, device: number): TenantUserPrincipal =>
    ({ tenantId: T, userId, sessionId: `s-${userId}-may${device}`, displayName: `Tên ${userId}` }) as unknown as TenantUserPrincipal;
  const err = (ack: CallAck) => (ack.ok ? 'ok' : ack.error);

  it('lần nhận đầu thắng; máy 2 nhận muộn (REST hoặc socket) bị từ chối answered_elsewhere, không xin được thẻ; cuộc vẫn của máy 1', async () => {
    const s = setup();
    const callId = await start(s);
    const first = ok(await s.calls.accept(onDevice(U.binh, 1), null, { callId }, s.emit, 'rest'));
    expect(first.participants.find((p) => p.userId === U.binh)?.device).toEqual(expect.any(String));
    const eventsBefore = s.states(U.binh).length;
    expect(err(await s.calls.accept(onDevice(U.binh, 2), null, { callId }, s.emit, 'rest'))).toBe('answered_elsewhere');
    expect(err(await s.calls.accept(onDevice(U.binh, 2), 'sock-may2', { callId }, s.emit))).toBe('answered_elsewhere');
    // Máy 2 được báo lại trạng thái (thôi đổ chuông), dấu bận của người này vẫn giữ (đang nói ở máy 1).
    expect(s.states(U.binh).length).toBeGreaterThan(eventsBefore);
    expect(await s.store.userCall(T, U.binh)).toBe(callId);
    expect(await s.calls.authorizeToken(onDevice(U.binh, 2), callId)).toMatchObject({ ok: false, error: 'answered_elsewhere' });
    expect(await s.calls.authorizeToken(onDevice(U.binh, 1), callId)).toMatchObject({ ok: true });
    // Máy 1 nhận lại (mạng chập chờn, bấm lại) vẫn ok.
    expect(err(await s.calls.accept(onDevice(U.binh, 1), null, { callId }, s.emit, 'rest'))).toBe('ok');
    expect(s.logged('call.accept').filter((f) => f['error'] === 'answered_elsewhere')).toHaveLength(2);
  });

  it('máy không giữ cuộc gửi end (bị đá / đóng cửa sổ cũ): không làm rớt cuộc gọi; máy giữ cuộc cúp thì kết thúc như thường', async () => {
    const s = setup();
    const callId = await start(s);
    ok(await s.calls.accept(onDevice(U.binh, 1), 'sock-may1', { callId }, s.emit));
    ok(await s.calls.end(onDevice(U.binh, 2), { callId }, s.emit, 'rest'));
    expect((await s.store.get(T, callId))?.status).toBe('active');
    expect(s.logged('call.end_ignored')).toEqual([expect.objectContaining({ callId, userId: U.binh, reason: 'other_device' })]);
    ok(await s.calls.end(onDevice(U.binh, 1), { callId }, s.emit));
    expect(s.lastState(U.an)).toMatchObject({ status: 'ended', endReason: 'hangup' });
  });

  it('người gọi: chỉ thiết bị bấm gọi xin được thẻ; thiết bị khác của người gọi không rớt được cuộc', async () => {
    const s = setup();
    s.conversations.set(CONV, { audience: 'members', userIds: [U.binh] });
    const call = ok(await s.calls.invite(onDevice(U.an, 1), 'sock-an', 'cookie', { conversationId: CONV, media: 'audio' }, s.emit));
    expect(await s.calls.authorizeToken(onDevice(U.an, 2), call.callId)).toMatchObject({ ok: false, error: 'answered_elsewhere' });
    ok(await s.calls.end(onDevice(U.an, 2), { callId: call.callId }, s.emit));
    expect((await s.store.get(T, call.callId))?.status).toBe('ringing');
    ok(await s.calls.end(onDevice(U.an, 1), { callId: call.callId }, s.emit));
    expect((await s.store.get(T, call.callId))?.endReason).toBe('cancelled');
  });

  it('bản ghi cũ chưa có thiết bị: lần nhận/xin thẻ đầu ghi thiết bị, như trước không chặn ai; từ chối khi đang chuông không bị ảnh hưởng', async () => {
    const s = setup();
    const callId = await start(s);
    // Bản ghi do bản máy chủ cũ tạo: không có `device`.
    await s.store.mutate(T, callId, (current) => ({
      next: { ...current!, participants: current!.participants.map((p) => ({ userId: p.userId, status: p.status, ...(p.joinedAt ? { joinedAt: p.joinedAt } : {}) })) },
      result: undefined,
    }));
    ok(await s.calls.accept(onDevice(U.binh, 1), null, { callId }, s.emit, 'rest'));
    expect(err(await s.calls.accept(onDevice(U.binh, 2), null, { callId }, s.emit, 'rest'))).toBe('answered_elsewhere');
    const t = setup();
    const second = await start(t);
    ok(await t.calls.decline(onDevice(U.binh, 2), { callId: second }, t.emit, 'rest'));
    expect(t.lastState(U.an)).toMatchObject({ status: 'ended', endReason: 'declined' });
  });
});
