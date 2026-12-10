import type { TenantUserPrincipal } from '@enterprise-platform/contracts-identity';
import type { CallAck, CallState, RealtimeEventEnvelope } from '@enterprise-platform/contracts-realtime';
import type { MeetingLookup } from './realtime-call-ports';
import { InMemoryCallStore } from './realtime-call-store';
import { RealtimeCalls } from './realtime-calls';
import {
  guestAsPrincipal,
  HttpMeetingGuestDirectory,
  MEETING_GUEST_COOKIE,
  MEETING_GUEST_TTL_MS,
  MeetingGuestTokens,
  meetingGuestSecret,
  type MeetingGuest,
  type MeetingGuestLookup,
} from './realtime-meeting-guests';

const T = 'cccccccc-0000-4000-8000-000000000001';
const OTHER_T = 'cccccccc-0000-4000-8000-000000000002';
const CODE = 'k3m9x2tq7d4h';
const MEETING = 'bbbbbbbb-0000-4000-8000-000000000001';
const U = {
  an: 'aaaaaaaa-0000-4000-8000-000000000001',
  binh: 'aaaaaaaa-0000-4000-8000-000000000002',
};
const G1 = 'dddddddd-0000-4000-8000-000000000001';
const G2 = 'dddddddd-0000-4000-8000-000000000002';
const principal = (userId: string): TenantUserPrincipal =>
  ({ tenantId: T, userId, sessionId: `s-${userId}`, displayName: userId, roles: [], permissions: [] }) as unknown as TenantUserPrincipal;

const ok = (ack: CallAck) => {
  if (!ack.ok) throw new Error(`expected ok, got ${ack.error}: ${ack.message}`);
  return ack.call;
};
const err = (ack: CallAck) => {
  if (ack.ok) throw new Error('expected error');
  return ack.error;
};

function setup() {
  let clock = 1_000_000;
  const events: RealtimeEventEnvelope[] = [];
  const mediaCalls: string[] = [];
  const staffMeeting: MeetingLookup = { ok: true, meeting: { id: MEETING, code: CODE, title: 'Họp với đối tác', createdBy: U.an } };
  /** Cuộc họp cho khách theo công ty (core trả); `allow` tắt = core trả 404. */
  const state = { allow: true, guestLookups: 0 };
  const store = new InMemoryCallStore(() => clock);
  const calls = new RealtimeCalls(
    store,
    { recipients: async () => null },
    {
      muteParticipant: async (room, identity) => void mediaCalls.push(`mute:${room}:${identity}`),
      removeParticipant: async (room, identity) => void mediaCalls.push(`kick:${room}:${identity}`),
      deleteRoom: async (room) => void mediaCalls.push(`delete:${room}`),
    },
    { existing: async (_cookie, ids) => new Set(ids) },
    {
      ringTimeoutMs: 45_000,
      maxParticipants: 4,
      meetings: { lookup: async () => staffMeeting },
      guestMeetings: {
        lookup: async (tenantId, code): Promise<MeetingGuestLookup> => {
          state.guestLookups += 1;
          if (!state.allow || tenantId !== T || code !== CODE) return { ok: false, reason: 'not_found' };
          return { ok: true, meeting: { id: MEETING, code: CODE, title: 'Họp với đối tác', createdBy: U.an, tenantId: T } };
        },
      },
    },
    () => clock,
    () => () => undefined,
  );
  const emit = { user: async (event: RealtimeEventEnvelope) => void events.push(event) };
  const lastState = (userId: string) =>
    events.filter((e) => e.userId === userId && e.event === 'call.state').at(-1)?.data as CallState | undefined;
  const guest = (guestId = G1, name = 'Chị Lan (Công ty ABC)', tenantId = T): MeetingGuest => ({
    tenantId,
    meetingId: MEETING,
    code: CODE,
    guestId,
    name,
    expiresAt: clock + MEETING_GUEST_TTL_MS,
  });
  const staffJoin = (userId: string) => calls.joinMeeting(principal(userId), `sock-${userId}`, 'ep_access=x', { code: CODE }, emit);
  const guestJoin = (g: MeetingGuest, code: unknown = CODE) => calls.joinMeetingAsGuest(g, `sock-${g.guestId}`, { code }, emit);
  return { calls, emit, events, store, state, mediaCalls, lastState, guest, staffJoin, guestJoin, advance: (ms: number) => void (clock += ms) };
}

describe('Khách vào họp: phòng và chủ phòng', () => {
  it('phòng chưa có người trong công ty thì khách chờ (not_started), không tự mở phòng', async () => {
    const s = setup();
    expect(err(await s.guestJoin(s.guest()))).toBe('not_started');
    expect(await s.store.meetingRoom(T, MEETING)).toBeNull();
  });

  it('nhân viên đã mở phòng thì khách vào ngay; tên khách có trong call.guests, mọi người nhận trạng thái mới', async () => {
    const s = setup();
    ok(await s.staffJoin(U.an));
    const call = ok(await s.guestJoin(s.guest()));
    expect(call.guests).toEqual({ [G1]: 'Chị Lan (Công ty ABC)' });
    expect(call.participants).toEqual(expect.arrayContaining([expect.objectContaining({ userId: G1, status: 'joined' })]));
    expect(call.hostId).toBe(U.an);
    expect(s.lastState(U.an)?.guests).toEqual({ [G1]: 'Chị Lan (Công ty ABC)' });
    expect(s.lastState(G1)?.callId).toBe(call.callId);
  });

  it('mã gửi lên phải đúng mã của thẻ khách; người tạo tắt "cho khách" thì khách mới không vào được', async () => {
    const s = setup();
    ok(await s.staffJoin(U.an));
    expect(err(await s.guestJoin(s.guest(), 'zzzzzzzzzzzz'))).toBe('not_found');
    s.state.allow = false;
    expect(err(await s.guestJoin(s.guest()))).toBe('not_found');
  });

  it('thẻ khách của công ty khác không vào được phòng công ty này', async () => {
    const s = setup();
    ok(await s.staffJoin(U.an));
    expect(err(await s.guestJoin(s.guest(G1, 'X', OTHER_T)))).toBe('not_found');
  });

  it('khách không bao giờ làm chủ phòng: chủ phòng rời thì quyền chuyển cho nhân viên còn lại, không cho khách', async () => {
    const s = setup();
    const opened = ok(await s.staffJoin(U.an));
    ok(await s.guestJoin(s.guest()));
    ok(await s.staffJoin(U.binh));
    ok(await s.calls.end(principal(U.an), { callId: opened.callId }, s.emit));
    const after = await s.store.get(T, opened.callId);
    expect(after?.status).toBe('active');
    expect(after?.hostId).toBe(U.binh);
  });

  it('nhân viên cuối cùng rời thì cuộc họp đóng cho cả khách', async () => {
    const s = setup();
    const opened = ok(await s.staffJoin(U.an));
    ok(await s.guestJoin(s.guest()));
    ok(await s.guestJoin(s.guest(G2, 'Anh Minh')));
    ok(await s.calls.end(principal(U.an), { callId: opened.callId }, s.emit));
    const after = await s.store.get(T, opened.callId);
    expect(after?.status).toBe('ended');
    expect(s.lastState(G1)?.status).toBe('ended');
  });

  it('chủ phòng không chuyển quyền cho khách; vẫn mời khách ra được và khách đó không tự vào lại', async () => {
    const s = setup();
    const opened = ok(await s.staffJoin(U.an));
    ok(await s.guestJoin(s.guest()));
    expect(err(await s.calls.moderate(principal(U.an), { callId: opened.callId, userId: G1, action: 'make-host' }, s.emit))).toBe('forbidden');
    ok(await s.calls.moderate(principal(U.an), { callId: opened.callId, userId: G1, action: 'kick' }, s.emit));
    expect(s.mediaCalls.some((entry) => entry.startsWith('kick:') && entry.endsWith(G1))).toBe(true);
    expect(err(await s.guestJoin(s.guest()))).toBe('forbidden');
  });

  it('khách không kết thúc họp cho tất cả, không mời thêm người, không ghi âm; được rời và gửi nhịp tim', async () => {
    const s = setup();
    const opened = ok(await s.staffJoin(U.an));
    const g = s.guest();
    ok(await s.guestJoin(g));
    const as = guestAsPrincipal(g);
    expect(err(await s.calls.end(as, { callId: opened.callId, all: true }, s.emit))).toBe('forbidden');
    expect(err(await s.calls.add(as, undefined, { callId: opened.callId, userIds: [U.binh] }, s.emit))).toBe('forbidden');
    const recording = await s.calls.authorizeRecording(as, opened.callId);
    expect(recording.ok).toBe(false);
    ok(await s.calls.heartbeat(as, { callId: opened.callId }));
    const token = await s.calls.authorizeToken(as, opened.callId);
    expect(token.ok && token.isHost).toBe(false);
    ok(await s.calls.end(as, { callId: opened.callId }, s.emit));
    expect((await s.store.get(T, opened.callId))?.status).toBe('active');
  });

  it('phòng đủ người thì khách nhận too_many', async () => {
    const s = setup();
    ok(await s.staffJoin(U.an));
    ok(await s.staffJoin(U.binh));
    ok(await s.guestJoin(s.guest(G1)));
    ok(await s.guestJoin(s.guest(G2, 'B')));
    expect(err(await s.guestJoin(s.guest('dddddddd-0000-4000-8000-000000000003', 'C')))).toBe('too_many');
  });
});

describe('Thẻ phiên khách', () => {
  const secret = 'x'.repeat(40);

  it('ký rồi kiểm lại được; sửa nội dung, sai khoá hay hết hạn đều bị từ chối', () => {
    let now = 5_000;
    const tokens = new MeetingGuestTokens(secret, () => now);
    const { token, guest } = tokens.issue({ tenantId: T, meetingId: MEETING, code: CODE, name: 'Khách A' });
    expect(tokens.verify(token)).toEqual(guest);
    expect(tokens.fromCookie(`a=b; ${MEETING_GUEST_COOKIE}=${token}`)).toEqual(guest);
    const [body, sig] = token.split('.');
    const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body!, 'base64url').toString()), m: 'bbbbbbbb-0000-4000-8000-000000000009' })).toString('base64url');
    expect(tokens.verify(`${forged}.${sig}`)).toBeUndefined();
    expect(new MeetingGuestTokens('y'.repeat(40), () => now).verify(token)).toBeUndefined();
    now += MEETING_GUEST_TTL_MS + 1;
    expect(tokens.verify(token)).toBeUndefined();
    expect(tokens.verify(undefined)).toBeUndefined();
    expect(tokens.verify('rác')).toBeUndefined();
  });

  it('giữ mã khách cũ khi đổi tên trong cùng cuộc họp', () => {
    const tokens = new MeetingGuestTokens(secret);
    const first = tokens.issue({ tenantId: T, meetingId: MEETING, code: CODE, name: 'Tên cũ' }).guest;
    const renamed = tokens.issue({ tenantId: T, meetingId: MEETING, code: CODE, name: 'Tên mới', guestId: first.guestId }).guest;
    expect(renamed.guestId).toBe(first.guestId);
    expect(renamed.name).toBe('Tên mới');
  });

  it('khoá: MEETING_GUEST_SECRET riêng, hoặc dẫn xuất từ INTERNAL_SERVICE_TOKEN (khác mã dịch vụ); thiếu cả hai thì tắt', () => {
    expect(meetingGuestSecret({ MEETING_GUEST_SECRET: 'z'.repeat(40) } as NodeJS.ProcessEnv)).toBe('z'.repeat(40));
    const derived = meetingGuestSecret({ INTERNAL_SERVICE_TOKEN: 'service-token' } as NodeJS.ProcessEnv);
    expect(derived).toBeTruthy();
    expect(derived).not.toBe('service-token');
    expect(meetingGuestSecret({} as NodeJS.ProcessEnv)).toBeUndefined();
  });

  it('khách dưới dạng người dùng: không vai trò, không quyền, phiên riêng', () => {
    const as = guestAsPrincipal({ tenantId: T, meetingId: MEETING, code: CODE, guestId: G1, name: 'A', expiresAt: 1 });
    expect(as).toMatchObject({ userId: G1, tenantId: T, roles: [], permissions: [], sessionId: `guest:${G1}` });
  });
});

describe('Tra cuộc họp cho khách ở core (đường nội bộ)', () => {
  it('gửi mã dịch vụ, đọc kết quả; 404 / 429 / lỗi khác thành lý do gọn', async () => {
    const seen: { url: string; token?: string }[] = [];
    let status = 200;
    const directory = new HttpMeetingGuestDirectory('http://api:3333/', 'svc', async (url, init) => {
      seen.push({ url, token: init?.headers?.['x-service-token'] });
      return { ok: status === 200, status, json: async () => ({ id: MEETING, title: 'Họp', createdBy: U.an }) };
    });
    expect(await directory.lookup(T, CODE)).toEqual({ ok: true, meeting: { id: MEETING, code: CODE, title: 'Họp', createdBy: U.an, tenantId: T } });
    expect(seen[0]).toEqual({ url: `http://api:3333/api/platform/internal/v1/meetings/guest/${T}/${CODE}`, token: 'svc' });
    status = 404;
    expect(await directory.lookup(T, CODE)).toEqual({ ok: false, reason: 'not_found' });
    status = 429;
    expect(await directory.lookup(T, CODE)).toEqual({ ok: false, reason: 'rate_limited' });
    status = 500;
    expect(await directory.lookup(T, CODE)).toEqual({ ok: false, reason: 'unavailable' });
    expect(await directory.lookup('không-phải-uuid', CODE)).toEqual({ ok: false, reason: 'not_found' });
  });
});
