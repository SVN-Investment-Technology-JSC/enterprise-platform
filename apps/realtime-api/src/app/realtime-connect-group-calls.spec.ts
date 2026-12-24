import type { TenantUserPrincipal } from '@enterprise-platform/contracts-identity';
import type {
  CallAck,
  CallPushIncomingPayload,
  CallState,
  ConnectCallEndedPayload,
  ConnectCallPushCancelledPayload,
  ConnectCallPushIncomingPayload,
  ConnectMeetingRoomEndedPayload,
  RealtimeEventEnvelope,
} from '@enterprise-platform/contracts-realtime';
import { InMemoryCallStore } from './realtime-call-store';
import type { ConnectCallAddCheck, ConnectCallTarget, ConnectMeetingAccess } from './realtime-call-ports';
import { connectCustomerView, RealtimeCalls } from './realtime-calls';
import { parseConnectCallAddCheck, parseConnectCallTarget, parseConnectMeetingAccess } from './realtime-connect';

/**
 * Gọi NHÓM và HỌP ONLINE với khách (ERP Connect theo mẫu, phần W6): "👥 Thêm người" nâng cuộc 1-1 thành cuộc nhóm (nhân viên và khách của hội thoại), gọi cả nhóm trong
 * hội thoại nhóm, quyền mời do api quyết, khách chỉ thấy người được phép, thẻ cuộc gọi nhóm/cuộc gọi nhỡ, và khách vào phòng họp bằng thẻ khách (chỉ đúng phòng đó).
 */

const T = 'tenant-1';
const CONV = '11111111-1111-4111-8111-111111111111';
const GROUP = '44444444-4444-4444-8444-444444444444';
const OTHER = '55555555-5555-4555-8555-555555555555';
const MEETING = '66666666-6666-4666-8666-666666666666';
const ROOM_MEETING = '77777777-7777-4777-8777-777777777777';
const STAFF = {
  lan: 'aaaaaaaa-0000-4000-8000-000000000001',
  minh: 'aaaaaaaa-0000-4000-8000-000000000002',
  tuan: 'aaaaaaaa-0000-4000-8000-000000000003',
};
const KH_A = 'cccccccc-0000-4000-8000-00000000000a';
const KH_B = 'cccccccc-0000-4000-8000-00000000000b';
const KH_C = 'cccccccc-0000-4000-8000-00000000000c';
const NAMES: Record<string, string> = { [KH_A]: 'Chị Lan', [KH_B]: 'Anh Bình', [KH_C]: 'Chị Cúc', [STAFF.lan]: 'Lan', [STAFF.minh]: 'Minh', [STAFF.tuan]: 'Tuấn' };

const staff = (userId: string): TenantUserPrincipal =>
  ({ tenantId: T, userId, sessionId: `s-${userId}`, displayName: NAMES[userId] ?? 'NV', email: '', roles: [], permissions: [] }) as unknown as TenantUserPrincipal;
const cust = (customerId: string) => ({ tenantId: T, customerId, sessionId: `cs-${customerId}` });

interface Setup {
  /** Khách "Thêm người" có được bật (cài đặt công ty `customerAddPeople`). */
  customerAdd?: boolean;
  /** Phòng họp Connect của khách nào (khách thuộc hội thoại của cuộc họp). */
  meetingCustomers?: string[];
}

function setup(config: Setup = {}) {
  let clock = 1_800_000_000_000;
  const events: { room: 'user' | 'customer'; event: RealtimeEventEnvelope }[] = [];
  const staffPush: CallPushIncomingPayload[] = [];
  const customerPush: ConnectCallPushIncomingPayload[] = [];
  const customerCancels: ConnectCallPushCancelledPayload[] = [];
  const ended: ConnectCallEndedPayload[] = [];
  const meetingEnded: ConnectMeetingRoomEndedPayload[] = [];
  const addChecks: { by: string; userIds: readonly string[]; customerIds: readonly string[] }[] = [];
  const timers: { fn: () => void; at: number; cancelled: boolean }[] = [];
  const store = new InMemoryCallStore(() => clock);
  /** Thành viên hội thoại: CONV = 1-1 với KH_A (thêm được KH_B là người liên hệ cùng công ty); GROUP = nhóm KH_A, KH_B, KH_C + Lan, Minh. */
  const members: Record<string, { customers: string[]; staff: string[] }> = {
    [CONV]: { customers: [KH_A, KH_B], staff: [STAFF.lan, STAFF.minh] },
    [GROUP]: { customers: [KH_A, KH_B, KH_C], staff: [STAFF.lan, STAFF.minh] },
  };
  const check = (conversationId: string, userIds: readonly string[], customerIds: readonly string[], allStaff: boolean): ConnectCallAddCheck => {
    const m = members[conversationId];
    if (!m) return { ok: false, reason: 'not_found' };
    const staffOk = userIds.filter((id) => allStaff || m.staff.includes(id));
    return {
      ok: true,
      staff: staffOk.map((id) => ({ id, name: NAMES[id] ?? '' })),
      customers: customerIds.filter((id) => m.customers.includes(id)).map((id) => ({ id, name: NAMES[id] ?? '' })),
      maxParticipants: 4,
    };
  };
  const target = (conversationId: string): ConnectCallTarget => {
    if (conversationId === CONV) return { ok: true, customerId: KH_A, customerName: 'Chị Lan', tenantCode: 'abc', businessName: 'ABC Logistics', staffIds: [STAFF.lan] };
    if (conversationId === GROUP) {
      return {
        ok: true,
        customerId: KH_A,
        customerName: 'Chị Lan',
        tenantCode: 'abc',
        businessName: 'ABC Logistics',
        staffIds: [STAFF.lan, STAFF.minh],
        group: true,
        customers: [KH_A, KH_B, KH_C].map((id) => ({ id, name: NAMES[id] ?? '' })),
        maxParticipants: 6,
        conversationTitle: 'Dự án kho',
        staffNames: { [STAFF.lan]: 'Lan', [STAFF.minh]: 'Minh' },
      };
    }
    return { ok: false, reason: 'not_found' };
  };
  const calls = new RealtimeCalls(
    store,
    { recipients: async () => null },
    { muteParticipant: async () => undefined, removeParticipant: async () => undefined, deleteRoom: async () => undefined },
    { existing: async (_cookie, ids) => new Set(ids) },
    {
      ringTimeoutMs: 45_000,
      push: { incoming: (_t, payload) => void staffPush.push(payload), cancelled: () => undefined },
      connectEvents: {
        incoming: (_t, payload) => void customerPush.push(payload),
        cancelled: (_t, payload) => void customerCancels.push(payload),
        ended: (_t, payload) => void ended.push(payload),
        meetingEnded: (_t, payload) => void meetingEnded.push(payload),
      },
      meetings: { lookup: async () => ({ ok: true, meeting: { id: ROOM_MEETING, code: 'k3m9x2tq7d4h', title: 'Review tiến độ dự án kho', createdBy: STAFF.lan } }) },
      connectDirectory: {
        staffTarget: async (_cookie, conversationId) => {
          const t = target(conversationId);
          if (!t.ok) return t;
          // Nhân viên gọi: không có danh sách đổ chuông 1-1; cuộc nhóm: nhân viên thành viên (trừ người gọi do realtime-api lọc).
          return t.group ? t : { ...t, staffIds: [] };
        },
        customerTarget: async (_tenantId, customerId, conversationId) => {
          const t = target(conversationId);
          if (!t.ok) return t;
          return t.group ? { ...t, customerId } : t;
        },
        staffAddCheck: async (cookie, conversationId, userIds, customerIds) => {
          addChecks.push({ by: cookie ?? '', userIds, customerIds });
          return check(conversationId, userIds, customerIds, true);
        },
        customerAddCheck: async (_tenantId, customerId, conversationId, userIds, customerIds) => {
          addChecks.push({ by: customerId, userIds, customerIds });
          if (config.customerAdd === false) return { ok: false, reason: 'forbidden', message: 'Công ty chưa cho khách thêm người vào cuộc gọi.' };
          return check(conversationId, userIds, customerIds, false);
        },
        customerMeeting: async (_tenantId, customerId, meetingId): Promise<ConnectMeetingAccess> => {
          if (meetingId !== MEETING || !(config.meetingCustomers ?? [KH_A]).includes(customerId)) return { ok: false, reason: 'not_found' };
          return { ok: true, meeting: { id: ROOM_MEETING, code: 'k3m9x2tq7d4h', title: 'Review tiến độ dự án kho', createdBy: STAFF.lan }, customerName: NAMES[customerId] ?? 'Khách', conversationId: CONV };
        },
      },
      log: () => undefined,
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
  return { calls, emit, events, to, lastState, advance, staffPush, customerPush, customerCancels, ended, meetingEnded, addChecks, store };
}

const ok = (ack: CallAck) => {
  if (!ack.ok) throw new Error(`expected ok, got ${ack.error}: ${ack.message}`);
  return ack.call;
};

/** Lan gọi Chị Lan (1-1), khách nghe máy. */
async function activeOneToOne(s: ReturnType<typeof setup>) {
  const call = ok(await s.calls.startConnect({ kind: 'staff', principal: staff(STAFF.lan), cookieHeader: `cookie-${STAFF.lan}` }, 'sock-lan', { conversationId: CONV, media: 'audio' }, s.emit));
  ok(await s.calls.customerAccept(cust(KH_A), 'sock-kh-a', { callId: call.callId }, s.emit));
  return call;
}

describe('Thêm người vào cuộc gọi với khách (nâng 1-1 thành cuộc nhóm)', () => {
  it('nhân viên đang trong cuộc mời đồng nghiệp và khách của hội thoại: cuộc thành nhóm, người được mời đổ chuông đúng kênh', async () => {
    const s = setup();
    const call = await activeOneToOne(s);
    const added = ok(await s.calls.add(staff(STAFF.lan), `cookie-${STAFF.lan}`, { callId: call.callId, userIds: [STAFF.tuan], customerIds: [KH_B] }, s.emit));
    expect(added.mode).toBe('room');
    expect(added.connect?.group).toBe(true);
    expect(added.connect?.customerIds).toEqual(expect.arrayContaining([KH_A, KH_B]));
    expect(added.maxParticipants).toBe(4);
    expect(added.participants.find((p) => p.userId === STAFF.tuan)?.status).toBe('invited');
    expect(added.participants.find((p) => p.userId === KH_B)?.status).toBe('invited');
    // Api được hỏi bằng cookie của chính người mời.
    expect(s.addChecks.at(-1)).toEqual({ by: `cookie-${STAFF.lan}`, userIds: [STAFF.tuan], customerIds: [KH_B] });
    // Nhân viên: đẩy cuộc gọi nội bộ (tên hiện = người mời); khách: đẩy tới thiết bị của ĐÚNG khách được mời, đánh dấu cuộc nhóm.
    expect(s.staffPush.at(-1)).toMatchObject({ recipientUserIds: [STAFF.tuan], connect: { customerName: 'Lan' } });
    expect(s.customerPush.at(-1)).toMatchObject({ customerId: KH_B, fromName: 'Lan', group: true });
    // Chuông qua socket: khách B ở phòng riêng của khách, Tuấn ở phòng cá nhân.
    expect(s.to('customer', KH_B, 'call.incoming')).toHaveLength(1);
    expect(s.to('user', STAFF.tuan, 'call.incoming')).toHaveLength(1);
  });

  it('khách chỉ thấy khách khác và nhân viên đã vào; tên của nhân viên chỉ đang đổ chuông không lộ', async () => {
    const s = setup();
    const call = await activeOneToOne(s);
    ok(await s.calls.add(staff(STAFF.lan), `cookie-${STAFF.lan}`, { callId: call.callId, userIds: [STAFF.tuan], customerIds: [KH_B] }, s.emit));
    const seenByA = s.lastState('customer', KH_A);
    expect(seenByA).toBeDefined();
    const ids = seenByA!.participants.map((p) => p.userId);
    expect(ids).toEqual(expect.arrayContaining([KH_A, KH_B, STAFF.lan]));
    expect(ids).not.toContain(STAFF.tuan);
    expect(Object.keys(seenByA!.connect?.names ?? {})).not.toContain(STAFF.tuan);
    expect(seenByA!.connect?.names?.[KH_B]).toBe('Anh Bình');
    // Tuấn nghe máy: từ đó khách thấy Tuấn (có tên).
    ok(await s.calls.accept(staff(STAFF.tuan), 'sock-tuan', { callId: call.callId }, s.emit));
    const after = s.lastState('customer', KH_A)!;
    expect(after.participants.map((p) => p.userId)).toContain(STAFF.tuan);
    expect(after.connect?.names?.[STAFF.tuan]).toBe('Tuấn');
  });

  it('người được thêm vào nghe máy không làm người khác đang đổ chuông bị "nhỡ" (khác cuộc khách gọi 1-1)', async () => {
    const s = setup();
    const call = await activeOneToOne(s);
    ok(await s.calls.add(staff(STAFF.lan), `cookie-${STAFF.lan}`, { callId: call.callId, userIds: [STAFF.tuan, STAFF.minh] }, s.emit));
    const after = ok(await s.calls.accept(staff(STAFF.tuan), 'sock-tuan', { callId: call.callId }, s.emit));
    expect(after.participants.find((p) => p.userId === STAFF.minh)?.status).toBe('invited');
  });

  it('khách đang trong cuộc mời người của hội thoại; công ty tắt "khách thêm người" thì bị chặn; người ngoài hội thoại bị lọc', async () => {
    const s = setup();
    const call = await activeOneToOne(s);
    const added = ok(await s.calls.customerAdd(cust(KH_A), { callId: call.callId, customerIds: [KH_B], userIds: [STAFF.tuan] }, s.emit));
    // Tuấn không phải thành viên hội thoại: api (đường của khách) bỏ ra.
    expect(added.participants.map((p) => p.userId)).toContain(KH_B);
    expect(s.addChecks.at(-1)?.by).toBe(KH_A);
    const internal = await s.calls.ringing(staff(STAFF.tuan));
    expect(internal.items).toHaveLength(0);

    const blocked = setup({ customerAdd: false });
    const c2 = await activeOneToOne(blocked);
    const denied = await blocked.calls.customerAdd(cust(KH_A), { callId: c2.callId, customerIds: [KH_B] }, blocked.emit);
    expect(denied).toMatchObject({ ok: false, error: 'forbidden' });
  });

  it('khách không mời được khi chưa vào cuộc, và không chạm được cuộc của người khác', async () => {
    const s = setup();
    const call = ok(await s.calls.startConnect({ kind: 'staff', principal: staff(STAFF.lan), cookieHeader: `cookie-${STAFF.lan}` }, 'sock-lan', { conversationId: CONV, media: 'audio' }, s.emit));
    // Đang đổ chuông, khách chưa nghe máy.
    expect(await s.calls.customerAdd(cust(KH_A), { callId: call.callId, customerIds: [KH_B] }, s.emit)).toMatchObject({ ok: false, error: 'forbidden' });
    // Khách C không thuộc cuộc: "không còn" (không lộ cuộc có tồn tại hay không).
    expect(await s.calls.customerAdd(cust(KH_C), { callId: call.callId, customerIds: [KH_B] }, s.emit)).toMatchObject({ ok: false, error: 'not_found' });
    // Danh sách sai dạng.
    ok(await s.calls.customerAccept(cust(KH_A), 'sock-kh-a', { callId: call.callId }, s.emit));
    expect(await s.calls.customerAdd(cust(KH_A), { callId: call.callId, customerIds: ['khong-phai-uuid'] }, s.emit)).toMatchObject({ ok: false, error: 'invalid' });
    expect(await s.calls.customerAdd(cust(KH_A), { callId: call.callId }, s.emit)).toMatchObject({ ok: false, error: 'invalid' });
  });

  it('khách được thêm vào nghe máy, xin thẻ LiveKit của đúng cuộc đó; thẻ không dùng được cho cuộc khác', async () => {
    const s = setup();
    const call = await activeOneToOne(s);
    ok(await s.calls.add(staff(STAFF.lan), `cookie-${STAFF.lan}`, { callId: call.callId, customerIds: [KH_B] }, s.emit));
    const ringing = await s.calls.customerRinging(cust(KH_B));
    expect(ringing.items.map((i) => i.call.callId)).toEqual([call.callId]);
    ok(await s.calls.customerAccept(cust(KH_B), null, { callId: call.callId }, s.emit));
    const token = await s.calls.customerAuthorizeToken(cust(KH_B), call.callId);
    expect(token.ok).toBe(true);
    // Một cuộc khác của nhân viên Minh (không có B): B không xin được thẻ.
    const other = ok(await s.calls.startConnect({ kind: 'staff', principal: staff(STAFF.minh), cookieHeader: 'cookie-minh' }, 'sock-minh', { conversationId: GROUP, media: 'audio' }, s.emit));
    expect(await s.calls.customerAuthorizeToken(cust(KH_B), other.callId)).toMatchObject({ ok: false });
  });

  it('cuộc nhóm còn một người là kết thúc (không thành phòng một người), thẻ cuộc gọi có mọi khách và người đã vào, khách không nghe được báo nhỡ', async () => {
    const s = setup();
    const call = await activeOneToOne(s);
    ok(await s.calls.add(staff(STAFF.lan), `cookie-${STAFF.lan}`, { callId: call.callId, userIds: [STAFF.tuan], customerIds: [KH_B] }, s.emit));
    ok(await s.calls.accept(staff(STAFF.tuan), 'sock-tuan', { callId: call.callId }, s.emit));
    await s.advance(46_000); // KH_B không nghe máy → nhỡ
    ok(await s.calls.customerEnd(cust(KH_A), { callId: call.callId }, s.emit));
    ok(await s.calls.end(staff(STAFF.tuan), { callId: call.callId }, s.emit));
    expect(s.lastState('user', STAFF.lan)?.status).toBe('ended');
    const card = s.ended.at(-1)!;
    expect(card.group).toBe(true);
    expect(card.mode).toBe('room');
    expect(card.participants.map((p) => p.id)).toEqual(expect.arrayContaining([KH_A, KH_B, STAFF.lan, STAFF.tuan]));
    expect(card.missedCustomerIds).toEqual([KH_B]);
    expect(card.customerIds).toEqual(expect.arrayContaining([KH_A, KH_B]));
    expect(card.names?.[STAFF.tuan]).toBe('Tuấn');
  });
});

describe('Gọi cả nhóm trong hội thoại nhóm Connect', () => {
  it('nhân viên gọi nhóm: đổ chuông mọi khách và nhân viên khác của nhóm, trần số người theo cài đặt công ty', async () => {
    const s = setup();
    const call = ok(await s.calls.startConnect({ kind: 'staff', principal: staff(STAFF.lan), cookieHeader: `cookie-${STAFF.lan}` }, 'sock-lan', { conversationId: GROUP, media: 'video' }, s.emit));
    expect(call.connect).toMatchObject({ group: true, conversationKind: 'group', staffName: 'Lan' });
    expect(call.maxParticipants).toBe(6);
    const invited = call.participants.filter((p) => p.status === 'invited').map((p) => p.userId);
    expect(invited).toEqual(expect.arrayContaining([KH_A, KH_B, KH_C, STAFF.minh]));
    expect(invited).not.toContain(STAFF.lan);
    expect(s.customerPush.map((p) => p.customerId).sort()).toEqual([KH_A, KH_B, KH_C].sort());
    expect(s.staffPush.at(-1)?.recipientUserIds).toEqual([STAFF.minh]);
  });

  it('khách gọi nhóm: đổ chuông khách khác và nhân viên; một người nghe máy, những người khác vẫn đổ chuông', async () => {
    const s = setup();
    const call = ok(await s.calls.startConnect({ kind: 'customer', customer: cust(KH_B) }, 'sock-kh-b', { conversationId: GROUP, media: 'audio' }, s.emit));
    expect(call.connect?.customerId).toBe(KH_B);
    // Bản của khách gọi: thấy các khách của nhóm, KHÔNG thấy nhân viên đang đổ chuông; nhân viên vẫn được đổ chuông.
    expect(call.participants.map((p) => p.userId).sort()).toEqual([KH_A, KH_B, KH_C].sort());
    expect(s.to('user', STAFF.lan, 'call.incoming')).toHaveLength(1);
    expect(s.to('user', STAFF.minh, 'call.incoming')).toHaveLength(1);
    ok(await s.calls.accept(staff(STAFF.minh), 'sock-minh', { callId: call.callId }, s.emit));
    const view = s.lastState('customer', KH_A)!;
    expect(view.participants.find((p) => p.userId === KH_A)?.status).toBe('invited');
    expect(s.lastState('user', STAFF.lan)?.participants.find((p) => p.userId === STAFF.lan)?.status).toBe('invited');
  });
});

describe('Khách vào phòng họp Connect (mẫu màn 14)', () => {
  it('phòng chưa có nhân viên: chờ; nhân viên mở phòng thì khách vào, có tên, không thấy mã link; thẻ chỉ cho đúng phòng', async () => {
    const s = setup();
    expect(await s.calls.joinMeetingAsCustomer(cust(KH_A), null, { meetingId: MEETING }, s.emit)).toMatchObject({ ok: false, error: 'not_started' });
    const room = ok(await s.calls.joinMeeting(staff(STAFF.lan), 'sock-lan', 'cookie-lan', { code: 'k3m9x2tq7d4h' }, s.emit));
    const joined = ok(await s.calls.joinMeetingAsCustomer(cust(KH_A), null, { meetingId: MEETING }, s.emit));
    expect(joined.callId).toBe(room.callId);
    expect(joined.meeting?.code).toBe('');
    expect(joined.connectGuests).toEqual([KH_A]);
    expect(joined.guests?.[KH_A]).toBe('Chị Lan');
    // Nhân viên thấy khách trong phòng (bản đầy đủ có mã), tín hiệu tới khách đi phòng riêng của khách.
    expect(s.lastState('user', STAFF.lan)?.connectGuests).toEqual([KH_A]);
    expect(s.lastState('customer', KH_A)?.meeting?.code).toBe('');
    expect((await s.calls.customerAuthorizeToken(cust(KH_A), room.callId)).ok).toBe(true);
    // Vào lại (tab khác / REST lặp): idempotent.
    expect(ok(await s.calls.joinMeetingAsCustomer(cust(KH_A), null, { meetingId: MEETING }, s.emit)).callId).toBe(room.callId);
  });

  it('khách không thuộc hội thoại của cuộc họp: "không tồn tại"; khách không mời được ai vào phòng họp', async () => {
    const s = setup({ meetingCustomers: [KH_A] });
    const room = ok(await s.calls.joinMeeting(staff(STAFF.lan), 'sock-lan', 'cookie-lan', { code: 'k3m9x2tq7d4h' }, s.emit));
    expect(await s.calls.joinMeetingAsCustomer(cust(KH_C), null, { meetingId: MEETING }, s.emit)).toMatchObject({ ok: false, error: 'not_found' });
    expect(await s.calls.joinMeetingAsCustomer(cust(KH_A), null, { meetingId: OTHER }, s.emit)).toMatchObject({ ok: false, error: 'not_found' });
    ok(await s.calls.joinMeetingAsCustomer(cust(KH_A), null, { meetingId: MEETING }, s.emit));
    expect(await s.calls.customerAdd(cust(KH_A), { callId: room.callId, customerIds: [KH_B] }, s.emit)).toMatchObject({ ok: false, error: 'not_supported' });
    // Khách C không ở phòng: không xin được thẻ.
    expect((await s.calls.customerAuthorizeToken(cust(KH_C), room.callId)).ok).toBe(false);
  });

  it('nhân viên cuối cùng rời thì phòng đóng (khách không ở lại một mình) và worker nhận biên bản phiên họp', async () => {
    const s = setup();
    const room = ok(await s.calls.joinMeeting(staff(STAFF.lan), 'sock-lan', 'cookie-lan', { code: 'k3m9x2tq7d4h' }, s.emit));
    ok(await s.calls.joinMeetingAsCustomer(cust(KH_A), 'sock-kh-a', { meetingId: MEETING }, s.emit));
    await s.advance(30 * 60_000);
    ok(await s.calls.end(staff(STAFF.lan), { callId: room.callId }, s.emit));
    expect(s.lastState('customer', KH_A)?.status).toBe('ended');
    const session = s.meetingEnded.at(-1)!;
    expect(session).toMatchObject({ meetingId: ROOM_MEETING, callId: room.callId, title: 'Review tiến độ dự án kho' });
    expect(session.participants).toEqual(
      expect.arrayContaining([expect.objectContaining({ type: 'staff', id: STAFF.lan }), expect.objectContaining({ type: 'customer', id: KH_A, name: 'Chị Lan' })]),
    );
  });
});

describe('Bản gửi khách và đọc phản hồi api', () => {
  it('connectCustomerView lọc tên theo người khách được thấy', () => {
    const view = connectCustomerView({
      callId: 'c',
      connect: {
        conversationId: CONV, customerId: KH_A, customerName: 'Chị Lan', staffName: 'Lan', callerType: 'staff', tenantCode: 'abc', businessName: 'ABC', group: true,
        customerIds: [KH_A, KH_B], names: { [KH_A]: 'Chị Lan', [KH_B]: 'Anh Bình', [STAFF.lan]: 'Lan', [STAFF.tuan]: 'Tuấn' },
      },
      media: 'audio', initiatorId: STAFF.lan, hostId: STAFF.lan, mode: 'room', status: 'active', maxParticipants: 4, startedAt: new Date(0).toISOString(),
      participants: [
        { userId: STAFF.lan, status: 'joined' }, { userId: KH_A, status: 'joined' }, { userId: KH_B, status: 'invited' }, { userId: STAFF.tuan, status: 'invited' },
      ],
    });
    expect(view.participants.map((p) => p.userId)).toEqual([STAFF.lan, KH_A, KH_B]);
    expect(view.connect?.names).toEqual({ [KH_A]: 'Chị Lan', [KH_B]: 'Anh Bình', [STAFF.lan]: 'Lan' });
  });

  it('đọc "ai gọi được" của hội thoại nhóm, "mời thêm được ai" và "khách vào họp được không"', () => {
    const group = parseConnectCallTarget(200, {
      ok: true, customerId: KH_A, customerName: 'A', tenantCode: 'abc', businessName: 'ABC', staffIds: [STAFF.lan], group: true, customers: [{ id: KH_A.toUpperCase(), name: 'A' }, { id: 'x', name: 'lạ' }], maxParticipants: 99,
    });
    expect(group).toMatchObject({ ok: true, group: true, customers: [{ id: KH_A, name: 'A' }], maxParticipants: 8 });
    expect(parseConnectCallAddCheck(200, { ok: true, staff: [{ id: STAFF.tuan, name: 'Tuấn' }], customers: [], maxParticipants: 5 })).toEqual({ ok: true, staff: [{ id: STAFF.tuan, name: 'Tuấn' }], customers: [], maxParticipants: 5 });
    expect(parseConnectCallAddCheck(200, { ok: false, reason: 'forbidden', message: 'Không' })).toEqual({ ok: false, reason: 'forbidden', message: 'Không' });
    expect(parseConnectCallAddCheck(404, null)).toEqual({ ok: false, reason: 'not_found' });
    expect(parseConnectCallAddCheck(500, null)).toEqual({ ok: false, reason: 'unavailable' });
    expect(parseConnectMeetingAccess(200, { ok: true, meeting: { id: ROOM_MEETING, code: 'k3m9x2tq7d4h', title: 'Họp', createdBy: STAFF.lan }, customerName: 'A', conversationId: CONV })).toMatchObject({ ok: true, customerName: 'A' });
    expect(parseConnectMeetingAccess(200, { ok: true, meeting: { id: ROOM_MEETING, code: 'sai', title: 'Họp', createdBy: STAFF.lan }, conversationId: CONV })).toMatchObject({ ok: false });
    expect(parseConnectMeetingAccess(404, null)).toEqual({ ok: false, reason: 'not_found' });
  });
});
