import type { TenantUserPrincipal } from '@enterprise-platform/contracts-identity';
import type { ChatTypingRecipients } from '@enterprise-platform/contracts-chat';
import type {
  CallAck,
  CallIncoming,
  CallPushCancelledPayload,
  CallPushIncomingPayload,
  CallState,
  ConnectCallEndedPayload,
  ConnectCallPushCancelledPayload,
  ConnectCallPushIncomingPayload,
  RealtimeEventEnvelope,
} from '@enterprise-platform/contracts-realtime';
import { InMemoryCallStore } from './realtime-call-store';
import type { ConnectCallTarget } from './realtime-call-ports';
import { CONNECT_CUSTOMER_CALLS_PER_MINUTE, connectCustomerView, RealtimeCalls, type RealtimeCallsOptions } from './realtime-calls';
import { parseConnectCallTarget } from './realtime-connect';

/**
 * Cuộc gọi giữa KHÁCH và NHÂN VIÊN (SVN Connect): dùng lại máy trạng thái cuộc gọi nội bộ, nhưng khách chỉ chạm cuộc của chính mình, không thấy danh sách
 * nhân viên đang đổ chuông, nhân viên nhận trước thì được, đẩy chuông đi đúng kênh (thiết bị khách / điện thoại nhân viên), thẻ cuộc gọi chỉ có hai người.
 */

const T = 'tenant-1';
const T2 = 'tenant-2';
const CONV = '11111111-1111-4111-8111-111111111111';
const CONV_B = '22222222-2222-4222-8222-222222222222';
const CHAT_CONV = '33333333-3333-4333-8333-333333333333';
const STAFF = {
  lan: 'aaaaaaaa-0000-4000-8000-000000000001',
  minh: 'aaaaaaaa-0000-4000-8000-000000000002',
  ngoc: 'aaaaaaaa-0000-4000-8000-000000000003',
};
const KH_A = 'cccccccc-0000-4000-8000-00000000000a';
const KH_B = 'cccccccc-0000-4000-8000-00000000000b';

const staff = (userId: string, tenantId = T): TenantUserPrincipal =>
  ({ tenantId, userId, sessionId: `s-${userId}`, displayName: userId === STAFF.lan ? 'Lan' : 'Minh', email: '', roles: [], permissions: [] }) as unknown as TenantUserPrincipal;
const cust = (customerId: string, tenantId = T) => ({ tenantId, customerId });

function setup(options: RealtimeCallsOptions = {}) {
  let clock = 1_800_000_000_000;
  const events: { room: 'user' | 'customer'; event: RealtimeEventEnvelope }[] = [];
  const staffPush: CallPushIncomingPayload[] = [];
  const staffCancels: CallPushCancelledPayload[] = [];
  const customerPush: ConnectCallPushIncomingPayload[] = [];
  const customerCancels: ConnectCallPushCancelledPayload[] = [];
  const ended: ConnectCallEndedPayload[] = [];
  const coreEnded: unknown[] = [];
  const timers: { fn: () => void; at: number; cancelled: boolean }[] = [];
  const chat = new Map<string, ChatTypingRecipients | null>();
  /** Hội thoại Connect: (conversationId) → khách + nhân viên đổ chuông; nhân viên thấy được hội thoại nào (theo cookie). */
  const conversations = new Map<string, { customerId: string; staffIds: string[]; tenantId: string }>();
  const staffSees = new Map<string, Set<string>>();
  const store = new InMemoryCallStore(() => clock);
  const target = (conversationId: string, tenantId: string): ConnectCallTarget => {
    const c = conversations.get(conversationId);
    if (!c || c.tenantId !== tenantId) return { ok: false, reason: 'not_found' };
    return { ok: true, customerId: c.customerId, customerName: c.customerId === KH_A ? 'Khách A' : 'Khách B', tenantCode: 'savina', businessName: 'SAVINA', staffIds: c.staffIds };
  };
  const calls = new RealtimeCalls(
    store,
    { recipients: async (_cookie, conversationId) => chat.get(conversationId) ?? null },
    { muteParticipant: async () => undefined, removeParticipant: async () => undefined, deleteRoom: async () => undefined },
    { existing: async (_cookie, ids) => new Set(ids) },
    {
      ringTimeoutMs: 45_000,
      push: { incoming: (_t, payload) => void staffPush.push(payload), cancelled: (_t, payload) => void staffCancels.push(payload) },
      ended: { ended: (_t, payload) => void coreEnded.push(payload) },
      connectEvents: {
        incoming: (_t, payload) => void customerPush.push(payload),
        cancelled: (_t, payload) => void customerCancels.push(payload),
        ended: (_t, payload) => void ended.push(payload),
      },
      connectDirectory: {
        // cookie "cookie-<userId>" (tenant theo T): nhân viên chỉ thấy hội thoại được cấp.
        staffTarget: async (cookie, conversationId) => {
          const userId = cookie?.replace('cookie-', '') ?? '';
          if (!staffSees.get(userId)?.has(conversationId)) return { ok: false, reason: 'not_found' };
          const t = target(conversationId, T);
          return t.ok ? { ...t, staffIds: [] } : t;
        },
        customerTarget: async (tenantId, customerId, conversationId) => {
          const c = conversations.get(conversationId);
          if (!c || c.customerId !== customerId) return { ok: false, reason: 'not_found' };
          return target(conversationId, tenantId);
        },
      },
      log: () => undefined,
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
  const emit = {
    user: async (event: RealtimeEventEnvelope) => void events.push({ room: 'user', event }),
    customer: async (event: RealtimeEventEnvelope) => void events.push({ room: 'customer', event }),
  };
  const advance = async (ms: number) => {
    const goal = clock + ms;
    for (;;) {
      const due = timers.filter((entry) => !entry.cancelled && entry.at <= goal).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      clock = Math.max(clock, due.at);
      due.cancelled = true;
      due.fn();
      await new Promise((resolve) => setImmediate(resolve));
    }
    clock = goal;
    await new Promise((resolve) => setImmediate(resolve));
  };
  const to = (room: 'user' | 'customer', userId: string, event: string) =>
    events.filter((e) => e.room === room && e.event.userId === userId && e.event.event === event).map((e) => e.event.data);
  const lastState = (room: 'user' | 'customer', userId: string) => to(room, userId, 'call.state').at(-1) as CallState | undefined;
  conversations.set(CONV, { customerId: KH_A, staffIds: [STAFF.lan, STAFF.minh], tenantId: T });
  conversations.set(CONV_B, { customerId: KH_B, staffIds: [STAFF.lan], tenantId: T });
  staffSees.set(STAFF.lan, new Set([CONV, CONV_B]));
  staffSees.set(STAFF.minh, new Set([CONV]));
  return { calls, emit, events, to, lastState, advance, staffPush, staffCancels, customerPush, customerCancels, ended, coreEnded, chat, conversations, staffSees, store };
}

const ok = (ack: CallAck) => {
  if (!ack.ok) throw new Error(`expected ok, got ${ack.error}: ${ack.message}`);
  return ack.call;
};

async function staffCallsA(s: ReturnType<typeof setup>, media: 'audio' | 'video' = 'audio') {
  return ok(await s.calls.startConnect({ kind: 'staff', principal: staff(STAFF.lan), cookieHeader: `cookie-${STAFF.lan}` }, 'sock-lan', { conversationId: CONV, media }, s.emit));
}

async function customerACalls(s: ReturnType<typeof setup>) {
  return ok(await s.calls.startConnect({ kind: 'customer', customer: cust(KH_A) }, 'sock-kh-a', { conversationId: CONV, media: 'video' }, s.emit));
}

describe('Nhân viên gọi khách', () => {
  it('đổ chuông khách ở phòng riêng của khách + đẩy thiết bị khách; khách nhận một lượt REST; thẻ cuộc gọi có đúng hai người', async () => {
    const s = setup();
    const call = await staffCallsA(s);
    expect(call.connect).toMatchObject({ conversationId: CONV, customerId: KH_A, staffName: 'Lan', callerType: 'staff', tenantCode: 'savina' });
    expect(call.conversationId).toBeUndefined();
    const incoming = s.to('customer', KH_A, 'call.incoming') as CallIncoming[];
    expect(incoming).toHaveLength(1);
    expect(incoming[0].ringOn).toBe('all');
    // Khách KHÔNG BAO GIỜ nhận gì ở phòng cá nhân của nhân viên.
    expect(s.events.filter((e) => e.room === 'user' && e.event.userId === KH_A)).toEqual([]);
    expect(s.customerPush).toEqual([expect.objectContaining({ callId: call.callId, customerId: KH_A, fromName: 'Lan', tenantCode: 'savina', businessName: 'SAVINA' })]);
    expect(s.staffPush).toEqual([]);

    const accepted = ok(await s.calls.customerAccept(cust(KH_A), null, { callId: call.callId }, s.emit, 'rest'));
    expect(accepted.status).toBe('active');
    expect(s.lastState('user', STAFF.lan)?.status).toBe('active');
    expect(s.customerCancels).toEqual([expect.objectContaining({ callId: call.callId, reason: 'accepted', handledBy: 'self', customerId: KH_A })]);
    const token = await s.calls.customerAuthorizeToken(cust(KH_A), call.callId);
    expect(token.ok && token.roomName).toBe(`ep-${T}-${call.callId}`);

    ok(await s.calls.end(staff(STAFF.lan), { callId: call.callId }, s.emit));
    expect(s.lastState('customer', KH_A)?.status).toBe('ended');
    expect(s.ended).toHaveLength(1);
    expect(s.ended[0]).toMatchObject({ callerType: 'staff', staffId: STAFF.lan, staffName: 'Lan', customerId: KH_A, missedStaffIds: [] });
    expect(s.ended[0].participants.map((p) => p.type).sort()).toEqual(['customer', 'staff']);
    // Không phát thẻ cuộc gọi của chat nội bộ.
    expect(s.coreEnded).toEqual([]);
  });

  it('khách không nghe: hết chuông → khách "nhỡ", thẻ ghi lại, đẩy huỷ chuông tới thiết bị khách', async () => {
    const s = setup();
    const call = await staffCallsA(s);
    await s.advance(45_000);
    expect(s.lastState('customer', KH_A)?.endReason).toBe('timeout');
    expect(s.customerCancels).toEqual([expect.objectContaining({ callId: call.callId, reason: 'timeout' })]);
    expect(s.ended[0].participants.find((p) => p.type === 'customer')?.status).toBe('missed');
  });

  it('khách từ chối → cuộc kết thúc "declined"', async () => {
    const s = setup();
    const call = await staffCallsA(s);
    ok(await s.calls.customerDecline(cust(KH_A), { callId: call.callId }, s.emit));
    expect(s.lastState('user', STAFF.lan)?.endReason).toBe('declined');
  });

  it('nhân viên không thấy hội thoại (ngoài phạm vi / IDOR) → not_found, không đổ chuông ai', async () => {
    const s = setup();
    const ack = await s.calls.startConnect({ kind: 'staff', principal: staff(STAFF.minh), cookieHeader: `cookie-${STAFF.minh}` }, 'sock', { conversationId: CONV_B, media: 'audio' }, s.emit);
    expect(ack).toMatchObject({ ok: false, error: 'not_found' });
    expect(s.events).toEqual([]);
    expect(s.customerPush).toEqual([]);
  });

  it('không có mời thêm / quyền chủ phòng / ghi âm ở cuộc gọi khách', async () => {
    const s = setup();
    const call = await staffCallsA(s);
    ok(await s.calls.customerAccept(cust(KH_A), 'sock-kh', { callId: call.callId }, s.emit));
    expect(await s.calls.add(staff(STAFF.lan), 'c', { callId: call.callId, userIds: [STAFF.minh] }, s.emit)).toMatchObject({ ok: false, error: 'not_supported' });
    expect(await s.calls.moderate(staff(STAFF.lan), { callId: call.callId, userId: KH_A, action: 'kick' }, s.emit)).toMatchObject({ ok: false, error: 'not_supported' });
    expect(await s.calls.authorizeRecording(staff(STAFF.lan), call.callId)).toMatchObject({ ok: false, error: 'forbidden' });
    // "Kết thúc cho tất cả" ở cuộc khách chỉ là rời như thường (không lỗi).
    ok(await s.calls.end(staff(STAFF.lan), { callId: call.callId, all: true }, s.emit));
    expect(s.lastState('customer', KH_A)?.status).toBe('ended');
  });
});

describe('Khách gọi doanh nghiệp', () => {
  it('đổ chuông các nhân viên (push điện thoại kèm tên khách), khách KHÔNG thấy danh sách; người nhận trước được, người còn lại tắt chuông', async () => {
    const s = setup();
    const call = await customerACalls(s);
    // Bản của khách chỉ có chính khách.
    expect(call.participants.map((p) => p.userId)).toEqual([KH_A]);
    expect(call.connect?.staffName).toBeNull();
    expect((s.to('user', STAFF.lan, 'call.incoming')[0] as CallIncoming).call.connect?.customerName).toBe('Khách A');
    expect(s.to('user', STAFF.minh, 'call.incoming')).toHaveLength(1);
    expect(s.staffPush).toEqual([
      expect.objectContaining({ callId: call.callId, conversationId: CONV, fromUserId: KH_A, recipientUserIds: [STAFF.lan, STAFF.minh], connect: { customerName: 'Khách A' } }),
    ]);
    expect(s.customerPush).toEqual([]);

    ok(await s.calls.accept(staff(STAFF.minh), null, { callId: call.callId }, s.emit, 'rest'));
    const forCustomer = s.lastState('customer', KH_A)!;
    expect(forCustomer.status).toBe('active');
    expect(forCustomer.connect?.staffName).toBe('Minh');
    expect(forCustomer.participants.map((p) => p.userId).sort()).toEqual([STAFF.minh, KH_A].sort());
    // Lan tắt chuông: trạng thái "missed", push huỷ lý do "accepted" KHÔNG kèm handledBy.
    expect(s.lastState('user', STAFF.lan)?.participants.find((p) => p.userId === STAFF.lan)?.status).toBe('missed');
    expect(s.staffCancels).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ reason: 'accepted', handledBy: 'self', recipientUserIds: [STAFF.minh] }),
        expect.objectContaining({ reason: 'accepted', recipientUserIds: [STAFF.lan] }),
      ]),
    );
    expect(s.staffCancels.find((c) => c.recipientUserIds.includes(STAFF.lan))?.handledBy).toBeUndefined();
    // Lan bấm nhận muộn: "Đồng nghiệp đã nhận".
    expect(await s.calls.accept(staff(STAFF.lan), null, { callId: call.callId }, s.emit)).toMatchObject({ ok: false, error: 'ended', message: 'Đồng nghiệp đã nhận cuộc gọi này.' });
    // Lan không còn bị giữ bận: gọi được cuộc khác ngay.
    expect(await s.store.userCall(T, STAFF.lan)).toBeNull();

    ok(await s.calls.customerEnd(cust(KH_A), { callId: call.callId }, s.emit));
    expect(s.ended[0]).toMatchObject({ callerType: 'customer', staffId: STAFF.minh, staffName: 'Minh', missedStaffIds: [] });
    expect(s.ended[0].participants.map((p) => p.id).sort()).toEqual([STAFF.minh, KH_A].sort());
  });

  it('không ai nghe → nhỡ, thẻ báo nhỡ cho mọi nhân viên đã đổ chuông', async () => {
    const s = setup();
    await customerACalls(s);
    await s.advance(45_000);
    expect(s.lastState('customer', KH_A)?.endReason).toBe('timeout');
    expect(s.ended[0]).toMatchObject({ staffId: null, missedStaffIds: [STAFF.lan, STAFF.minh] });
    expect(s.ended[0].participants).toEqual([{ type: 'customer', id: KH_A, status: 'left' }]);
  });

  it('một nhân viên từ chối, người kia vẫn đổ chuông; khách huỷ → "cancelled"', async () => {
    const s = setup();
    const call = await customerACalls(s);
    ok(await s.calls.decline(staff(STAFF.lan), { callId: call.callId }, s.emit));
    expect(s.lastState('customer', KH_A)?.status).toBe('ringing');
    ok(await s.calls.customerEnd(cust(KH_A), { callId: call.callId }, s.emit, 'rest'));
    expect(s.lastState('user', STAFF.minh)?.endReason).toBe('cancelled');
  });

  it('mọi nhân viên đang bận → busy, có thẻ "máy bận"', async () => {
    const s = setup();
    s.chat.set(CHAT_CONV, { audience: 'members', userIds: [STAFF.lan, STAFF.minh, STAFF.ngoc] });
    ok(await s.calls.invite(staff(STAFF.ngoc), 'sock-ngoc', 'c', { conversationId: CHAT_CONV, media: 'audio' }, s.emit));
    const ack = await s.calls.startConnect({ kind: 'customer', customer: cust(KH_A) }, null, { conversationId: CONV, media: 'audio' }, s.emit);
    expect(ack).toMatchObject({ ok: false, error: 'busy' });
    expect(s.ended[0]).toMatchObject({ endReason: 'busy', missedStaffIds: [STAFF.lan, STAFF.minh] });
  });

  it('không có nhân viên nào nhận → unavailable, không tạo cuộc', async () => {
    const s = setup();
    s.conversations.set(CONV, { customerId: KH_A, staffIds: [], tenantId: T });
    expect(await s.calls.startConnect({ kind: 'customer', customer: cust(KH_A) }, null, { conversationId: CONV, media: 'audio' }, s.emit)).toMatchObject({
      ok: false,
      error: 'unavailable',
    });
    expect(s.ended).toEqual([]);
  });

  it(`giới hạn khách gọi dồn: tối đa ${CONNECT_CUSTOMER_CALLS_PER_MINUTE} lần/phút`, async () => {
    const s = setup();
    for (let i = 0; i < CONNECT_CUSTOMER_CALLS_PER_MINUTE; i += 1) {
      const call = await customerACalls(s);
      ok(await s.calls.customerEnd(cust(KH_A), { callId: call.callId }, s.emit));
    }
    expect(await s.calls.startConnect({ kind: 'customer', customer: cust(KH_A) }, null, { conversationId: CONV, media: 'audio' }, s.emit)).toMatchObject({
      ok: false,
      error: 'rate_limited',
    });
    await s.advance(61_000);
    await customerACalls(s);
  });

  it('gọi bằng REST (không socket) thì phải có nhịp tim: im quá hạn → rời (cuộc huỷ)', async () => {
    const s = setup();
    const call = ok(await s.calls.startConnect({ kind: 'customer', customer: cust(KH_A) }, null, { conversationId: CONV, media: 'audio' }, s.emit, 'rest'));
    await s.advance(30_000);
    ok(await s.calls.customerHeartbeat(cust(KH_A), { callId: call.callId }, null, s.emit));
    await s.advance(40_000);
    // Chuông đã hết ở 45 s (timeout) trước khi nhịp tim hết hạn.
    expect(s.lastState('customer', KH_A)?.status).toBe('ended');
  });
});

describe('IDOR: khách chỉ chạm cuộc gọi của chính mình', () => {
  it('khách B không nhận/từ chối/kết thúc/xin thẻ/nhịp tim được cuộc của khách A', async () => {
    const s = setup();
    const call = await staffCallsA(s);
    const ref = { callId: call.callId };
    for (const ack of [
      await s.calls.customerAccept(cust(KH_B), null, ref, s.emit),
      await s.calls.customerDecline(cust(KH_B), ref, s.emit),
      await s.calls.customerEnd(cust(KH_B), ref, s.emit),
      await s.calls.customerHeartbeat(cust(KH_B), ref, null, s.emit),
    ]) {
      expect(ack).toMatchObject({ ok: false, error: 'not_found' });
    }
    expect(await s.calls.customerAuthorizeToken(cust(KH_B), call.callId)).toMatchObject({ ok: false, error: 'not_found' });
    expect((await s.calls.customerRinging(cust(KH_B))).items).toEqual([]);
    expect((await s.calls.customerRinging(cust(KH_A))).items).toHaveLength(1);
    expect(s.lastState('user', STAFF.lan)?.status).toBe('ringing');
  });

  it('cùng mã khách nhưng KHÁC công ty → không thấy', async () => {
    const s = setup();
    const call = await staffCallsA(s);
    expect(await s.calls.customerAccept(cust(KH_A, T2), null, { callId: call.callId }, s.emit)).toMatchObject({ ok: false, error: 'not_found' });
  });

  it('khách không chạm được cuộc gọi NỘI BỘ dù biết callId', async () => {
    const s = setup();
    s.chat.set(CHAT_CONV, { audience: 'members', userIds: [STAFF.lan, STAFF.minh] });
    const internal = ok(await s.calls.invite(staff(STAFF.lan), 'sock-lan', 'c', { conversationId: CHAT_CONV, media: 'audio' }, s.emit));
    for (const ack of [
      await s.calls.customerAccept(cust(KH_A), null, { callId: internal.callId }, s.emit),
      await s.calls.customerEnd(cust(KH_A), { callId: internal.callId }, s.emit),
      await s.calls.customerHeartbeat(cust(KH_A), { callId: internal.callId }, null, s.emit),
    ]) {
      expect(ack).toMatchObject({ ok: false, error: 'not_found' });
    }
    expect(await s.calls.customerAuthorizeToken(cust(KH_A), internal.callId)).toMatchObject({ ok: false });
    // Cuộc nội bộ không bị ảnh hưởng, không có gì gửi vào phòng khách.
    expect(s.events.filter((e) => e.room === 'customer')).toEqual([]);
  });

  it('khách không gọi được trong hội thoại của khách khác / nhân viên ngoài hội thoại', async () => {
    const s = setup();
    expect(await s.calls.startConnect({ kind: 'customer', customer: cust(KH_A) }, null, { conversationId: CONV_B, media: 'audio' }, s.emit)).toMatchObject({
      ok: false,
      error: 'not_found',
    });
    // Danh sách nhân viên đổ chuông chỉ do api quyết theo hội thoại: Ngọc (không thuộc hội thoại) không bao giờ đổ chuông.
    await customerACalls(s);
    expect(s.to('user', STAFF.ngoc, 'call.incoming')).toEqual([]);
  });

  it('bản cho khách không lộ nhân viên đang đổ chuông / đã từ chối / bận', () => {
    const view = connectCustomerView({
      callId: 'c',
      connect: { conversationId: CONV, customerId: KH_A, customerName: 'A', staffName: null, callerType: 'customer', tenantCode: 's', businessName: 'S' },
      media: 'audio',
      initiatorId: KH_A,
      hostId: KH_A,
      mode: 'pair',
      status: 'ringing',
      participants: [
        { userId: KH_A, status: 'joined' },
        { userId: STAFF.lan, status: 'invited' },
        { userId: STAFF.minh, status: 'declined' },
        { userId: STAFF.ngoc, status: 'busy' },
      ],
      maxParticipants: 2,
      startedAt: new Date().toISOString(),
      kicked: [STAFF.lan],
    });
    expect(view.participants.map((p) => p.userId)).toEqual([KH_A]);
    expect(view.kicked).toBeUndefined();
  });
});

describe('Đọc phản hồi "ai gọi được ai" của api', () => {
  it('404 → not_found; 403 → forbidden; lỗi nghiệp vụ giữ lý do; danh sách nhân viên bị cắt 20 và lọc UUID', () => {
    expect(parseConnectCallTarget(404, null)).toEqual({ ok: false, reason: 'not_found' });
    expect(parseConnectCallTarget(403, null)).toEqual({ ok: false, reason: 'forbidden' });
    expect(parseConnectCallTarget(502, null)).toEqual({ ok: false, reason: 'unavailable' });
    expect(parseConnectCallTarget(200, { ok: false, reason: 'not_supported', message: 'Nhóm' })).toEqual({ ok: false, reason: 'not_supported', message: 'Nhóm' });
    expect(parseConnectCallTarget(200, { ok: false, reason: 'hack' })).toEqual({ ok: false, reason: 'unavailable' });
    const ids = Array.from({ length: 25 }, (_, i) => `aaaaaaaa-0000-4000-8000-${String(i).padStart(12, '0')}`);
    const parsed = parseConnectCallTarget(200, { customerId: KH_A, customerName: 'A', tenantCode: 's', businessName: 'S', staffIds: [...ids, 'x'] });
    expect(parsed.ok && parsed.staffIds).toHaveLength(20);
    expect(parseConnectCallTarget(200, { customerId: 'nope' })).toEqual({ ok: false, reason: 'unavailable' });
  });
});
