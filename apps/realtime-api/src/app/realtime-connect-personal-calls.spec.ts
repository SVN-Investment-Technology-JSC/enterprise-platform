import type {
  CallAck,
  CallPushIncomingPayload,
  CallState,
  ConnectCallEndedPayload,
  ConnectCallPushCancelledPayload,
  ConnectCallPushIncomingPayload,
  RealtimeEventEnvelope,
} from '@enterprise-platform/contracts-realtime';
import { callRoomName } from '@enterprise-platform/contracts-realtime';
import { InMemoryCallStore } from './realtime-call-store';
import type { ConnectCallAddCheck, ConnectCallTarget } from './realtime-call-ports';
import { RealtimeCalls } from './realtime-calls';

/**
 * Gọi trong VÙNG CÁ NHÂN (khách ↔ khách, phần "fix gọi cá nhân"): chat bạn bè 1-1 đổ chuông bạn kia, nhóm cá nhân đổ chuông mọi thành viên (dạng `group` để đổ chuông
 * KHÁCH), "Thêm người" chỉ thành viên của chính hội thoại, và cổng `feature.video_call` của gói bị BỎ QUA vì vùng cá nhân không có gói (`target.personal`).
 */

const P = 'tenant-ca-nhan';
const C = 'tenant-cong-ty';
const DIRECT = '11111111-1111-4111-8111-111111111111'; // chat bạn bè 1-1 (A ↔ B)
const GROUP = '22222222-2222-4222-8222-222222222222'; // nhóm cá nhân A, B, C
const KH_A = 'cccccccc-0000-4000-8000-00000000000a';
const KH_B = 'cccccccc-0000-4000-8000-00000000000b';
const KH_C = 'cccccccc-0000-4000-8000-00000000000c';
const NAMES: Record<string, string> = { [KH_A]: 'An', [KH_B]: 'Bình', [KH_C]: 'Cúc' };

const cust = (customerId: string, tenantId = P) => ({ tenantId, customerId, sessionId: `cs-${customerId}` });

interface Setup {
  /** Cổng gói `feature.video_call` của tenant này bị tắt (vùng cá nhân phải vẫn gọi được). */
  videoCallBlocked?: boolean;
}

function setup(config: Setup = {}) {
  const clock = 1_800_000_000_000;
  const events: { room: 'user' | 'customer'; event: RealtimeEventEnvelope }[] = [];
  const staffPush: CallPushIncomingPayload[] = [];
  const customerPush: ConnectCallPushIncomingPayload[] = [];
  const customerCancels: ConnectCallPushCancelledPayload[] = [];
  const ended: ConnectCallEndedPayload[] = [];
  const timers: { fn: () => void; at: number; cancelled: boolean }[] = [];
  const store = new InMemoryCallStore(() => clock);
  // Thành viên hội thoại cá nhân: DIRECT = A,B; GROUP = A,B,C. Không có nhân viên.
  const members: Record<string, string[]> = { [DIRECT]: [KH_A, KH_B], [GROUP]: [KH_A, KH_B, KH_C] };
  const personalTarget = (customerId: string, conversationId: string): ConnectCallTarget => {
    const m = members[conversationId];
    if (!m || !m.includes(customerId)) return { ok: false, reason: 'not_found' };
    return {
      ok: true,
      personal: true,
      group: true,
      customerId,
      customerName: NAMES[customerId] ?? 'Khách',
      tenantCode: 'ca-nhan',
      businessName: conversationId === GROUP ? 'Nhóm lớp' : 'Cá nhân',
      staffIds: [],
      customers: m.map((id) => ({ id, name: NAMES[id] ?? '' })),
      maxParticipants: 8,
      conversationTitle: conversationId === GROUP ? 'Nhóm lớp' : null,
      staffNames: {},
    };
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
        meetingEnded: () => undefined,
      },
      // Gói tắt gọi video: nếu realtime-api không bỏ cổng cho vùng cá nhân thì cuộc gọi sẽ bị `feature_disabled`.
      limits: {
        participantCeiling: async () => undefined,
        featureDisabledMessage: async (_tenantId, key) => (config.videoCallBlocked && key === 'feature.video_call' ? 'Gói của bạn không có gọi video.' : null),
      },
      connectDirectory: {
        staffTarget: async () => ({ ok: false, reason: 'not_found' }),
        customerTarget: async (_tenantId, customerId, conversationId) => personalTarget(customerId, conversationId),
        customerAddCheck: async (_tenantId, customerId, conversationId, _userIds, customerIds): Promise<ConnectCallAddCheck> => {
          const m = members[conversationId];
          if (!m || !m.includes(customerId)) return { ok: false, reason: 'not_found' };
          return { ok: true, staff: [], customers: customerIds.filter((id) => m.includes(id) && id !== customerId).map((id) => ({ id, name: NAMES[id] ?? '' })), maxParticipants: 8 };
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
  const to = (room: 'user' | 'customer', userId: string, event: string) =>
    events.filter((e) => e.room === room && e.event.userId === userId && e.event.event === event).map((e) => e.event.data);
  const lastState = (room: 'user' | 'customer', userId: string) => to(room, userId, 'call.state').at(-1) as CallState | undefined;
  return { calls, emit, to, lastState, staffPush, customerPush, customerCancels, ended, store, clock: () => clock };
}

const ok = (ack: CallAck) => {
  if (!ack.ok) throw new Error(`expected ok, got ${ack.error}: ${ack.message}`);
  return ack.call;
};

describe('Gọi cá nhân (khách ↔ khách)', () => {
  it('chat bạn bè 1-1: người gọi đổ chuông đúng bạn kia (socket + đẩy), không có nhân viên nào', async () => {
    const s = setup();
    const call = ok(await s.calls.startConnect({ kind: 'customer', customer: cust(KH_A) }, 'sock-a', { conversationId: DIRECT, media: 'audio' }, s.emit, 'rest'));
    expect(call.connect?.group).toBe(true);
    expect(call.connect?.customerIds).toEqual(expect.arrayContaining([KH_A, KH_B]));
    expect(call.participants.find((p) => p.userId === KH_B)?.status).toBe('invited');
    // Bình đổ chuông qua socket phòng khách + đẩy tới thiết bị của Bình; không có đẩy nhân viên.
    expect(s.to('customer', KH_B, 'call.incoming')).toHaveLength(1);
    expect(s.customerPush.at(-1)).toMatchObject({ customerId: KH_B, fromName: 'An' });
    expect(s.staffPush).toHaveLength(0);
    // Khách gọi: không bao giờ bị lộ danh sách nhân viên (không có).
    expect(call.connect?.staffName).toBeNull();
  });

  it('nhóm cá nhân: đổ chuông mọi thành viên khác (như gọi nhóm công ty), người gọi là khách của cuộc', async () => {
    const s = setup();
    const call = ok(await s.calls.startConnect({ kind: 'customer', customer: cust(KH_B) }, 'sock-b', { conversationId: GROUP, media: 'video' }, s.emit));
    expect(call.connect?.customerId).toBe(KH_B);
    expect(call.participants.find((p) => p.userId === KH_A)?.status).toBe('invited');
    expect(call.participants.find((p) => p.userId === KH_C)?.status).toBe('invited');
    expect(s.to('customer', KH_A, 'call.incoming')).toHaveLength(1);
    expect(s.to('customer', KH_C, 'call.incoming')).toHaveLength(1);
    expect(s.customerPush.map((p) => p.customerId)).toEqual(expect.arrayContaining([KH_A, KH_C]));
  });

  it('cổng feature.video_call của gói BỊ BỎ QUA cho vùng cá nhân (target.personal)', async () => {
    const s = setup({ videoCallBlocked: true });
    const call = ok(await s.calls.startConnect({ kind: 'customer', customer: cust(KH_A) }, 'sock-a', { conversationId: DIRECT, media: 'audio' }, s.emit, 'rest'));
    expect(call.connect?.group).toBe(true);
  });

  it('bạn kia nghe máy thì cuộc thành đang gọi; rồi kết thúc ghi thẻ cuộc gọi (worker)', async () => {
    const s = setup();
    const call = ok(await s.calls.startConnect({ kind: 'customer', customer: cust(KH_A) }, 'sock-a', { conversationId: DIRECT, media: 'audio' }, s.emit, 'rest'));
    ok(await s.calls.customerAccept(cust(KH_B), 'sock-b', { callId: call.callId }, s.emit));
    const active = s.lastState('customer', KH_A);
    expect(active?.status).toBe('active');
    ok(await s.calls.customerEnd(cust(KH_A), { callId: call.callId }, s.emit, 'rest'));
    const endedPayload = s.ended.at(-1);
    expect(endedPayload).toMatchObject({ conversationId: DIRECT, group: true, callerType: 'customer' });
  });

  it('"Thêm người" của khách vào nhóm cá nhân: mời lại thành viên đã từ chối (chỉ người của chính hội thoại)', async () => {
    const s = setup();
    const call = ok(await s.calls.startConnect({ kind: 'customer', customer: cust(KH_A) }, 'sock-a', { conversationId: GROUP, media: 'audio' }, s.emit));
    ok(await s.calls.customerAccept(cust(KH_B), 'sock-b', { callId: call.callId }, s.emit));
    // Cúc từ chối rồi được An mời lại (chỉ mời được người của chính hội thoại; không có nhân viên nào).
    ok(await s.calls.customerDecline(cust(KH_C), { callId: call.callId }, s.emit, 'rest'));
    const added = ok(await s.calls.customerAdd(cust(KH_A), { callId: call.callId, customerIds: [KH_C] }, s.emit));
    expect(added.participants.find((p) => p.userId === KH_C)?.status).toBe('invited');
    expect(s.to('customer', KH_C, 'call.incoming').length).toBeGreaterThanOrEqual(1);
  });

  it('cách ly (IDOR): khách vùng cá nhân không chạm được cuộc gọi của tenant khác, và phòng LiveKit gắn tenant', async () => {
    const s = setup();
    const call = ok(await s.calls.startConnect({ kind: 'customer', customer: cust(KH_A) }, 'sock-a', { conversationId: DIRECT, media: 'audio' }, s.emit, 'rest'));
    // Cùng callId nhưng khách khai báo tenant công ty: bản ghi cuộc gọi lưu theo tenant → không tìm thấy.
    const stolen = await s.calls.customerAuthorizeToken(cust(KH_A, C), call.callId);
    expect(stolen.ok).toBe(false);
    // Thẻ LiveKit (nếu cấp) chỉ vào đúng phòng của tenant cá nhân; phòng của hai tenant không bao giờ trùng.
    expect(callRoomName(P, call.callId)).not.toBe(callRoomName(C, call.callId));
  });
});
