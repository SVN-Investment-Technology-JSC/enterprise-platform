import type { TenantUserPrincipal } from '@enterprise-platform/contracts-identity';
import type { CallAck, RealtimeEventEnvelope } from '@enterprise-platform/contracts-realtime';
import { ForbiddenException } from '@nestjs/common';
import { InMemoryCallStore } from './realtime-call-store';
import { RealtimeCalls } from './realtime-calls';
import { PlatformCallTenantLimits, type CallTenantLimits } from './realtime-tenant-limits';

jest.mock('jose', () => ({}));

const T = 'tenant-1';
const CONV = '11111111-1111-4111-8111-111111111111';
const MEETING = 'bbbbbbbb-0000-4000-8000-000000000001';
const CODE = 'k3m9x2tq7d4h';
const U = Array.from({ length: 6 }, (_, n) => `aaaaaaaa-0000-4000-8000-00000000000${n + 1}`);
const principal = (userId: string, permissions: readonly string[] = ['core.chat.call.record'], roles: readonly string[] = ['tenant-user']): TenantUserPrincipal =>
  ({ tenantId: T, userId, sessionId: `s-${userId}`, displayName: userId, permissions, roles }) as unknown as TenantUserPrincipal;

interface LimitsSetup {
  readonly ceiling?: number;
  readonly disabled?: readonly string[];
  readonly failing?: boolean;
}

function fakeLimits(setup: LimitsSetup = {}): CallTenantLimits & { readonly asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    async participantCeiling() {
      if (setup.failing) throw new Error('platform down');
      return setup.ceiling;
    },
    async featureDisabledMessage(_tenantId, featureKey) {
      asked.push(featureKey);
      if (setup.failing) throw new Error('platform down');
      return setup.disabled?.includes(featureKey) ? `Tính năng ${featureKey} chưa bật cho gói của bạn.` : null;
    },
  };
}

function build(options: { systemMax?: number; limits?: CallTenantLimits } = {}) {
  const events: RealtimeEventEnvelope[] = [];
  const store = new InMemoryCallStore(() => 1_000_000);
  const people = new Set<string>(U);
  const calls = new RealtimeCalls(
    store,
    { recipients: async () => ({ audience: 'members', userIds: U.slice(1) }) },
    { muteParticipant: async () => undefined, removeParticipant: async () => undefined, deleteRoom: async () => undefined },
    { existing: async (_cookie, ids) => new Set(ids.filter((id) => people.has(id))) },
    {
      ringTimeoutMs: 45_000,
      maxParticipants: options.systemMax ?? 25,
      limits: options.limits,
      meetings: { lookup: async () => ({ ok: true, meeting: { id: MEETING, code: CODE, title: 'Họp', createdBy: U[0]! } }) },
    },
    () => 1_000_000,
    () => () => undefined,
  );
  const emit = { user: async (event: RealtimeEventEnvelope) => void events.push(event) };
  return { calls, emit, store };
}

const invite = (s: ReturnType<typeof build>, userId = U[0]!) =>
  s.calls.invite(principal(userId), 's1', 'cookie', { conversationId: CONV, media: 'video' }, s.emit);
const errorOf = (ack: CallAck) => (ack.ok ? undefined : ack.error);

describe('Trần số người trong phòng theo gói', () => {
  it('hạn mức của gói nhỏ hơn trần hệ thống thì thu hẹp trần: nhóm 6 người không gọi được khi gói cho 4', async () => {
    const s = build({ limits: fakeLimits({ ceiling: 4 }) });
    const ack = await invite(s);
    expect(errorOf(ack)).toBe('too_many');
    expect(ack.ok ? '' : ack.message).toContain('tối đa 4 người');
  });

  it('không bao giờ nới trần cứng của hệ thống: gói cho 100 nhưng hệ thống 5 thì vẫn là 5', async () => {
    const s = build({ systemMax: 5, limits: fakeLimits({ ceiling: 100 }) });
    expect(errorOf(await invite(s))).toBe('too_many');
    expect(await s.calls.settingsFor(T)).toEqual({ enabled: true, maxParticipants: 5 });
  });

  it('bản ghi cuộc gọi lưu trần đã thu hẹp; giao diện nhận trần của tenant', async () => {
    const s = build({ limits: fakeLimits({ ceiling: 6 }) });
    const ack = await invite(s);
    expect(ack.ok && ack.call.maxParticipants).toBe(6);
    expect(await s.calls.settingsFor(T)).toMatchObject({ maxParticipants: 6 });
  });

  it('không giới hạn, Platform lỗi hoặc không có hạn mức: giữ đúng trần hệ thống như trước', async () => {
    for (const limits of [fakeLimits(), fakeLimits({ failing: true }), undefined]) {
      const s = build({ limits });
      const ack = await invite(s);
      expect(ack.ok && ack.call.maxParticipants).toBe(25);
      expect(await s.calls.settingsFor(T)).toEqual({ enabled: true, maxParticipants: 25 });
    }
  });

  it('phòng họp mới mở lấy trần đã thu hẹp; người thứ ba bị từ chối khi gói cho 2', async () => {
    const s = build({ limits: fakeLimits({ ceiling: 2 }) });
    const join = (userId: string) => s.calls.joinMeeting(principal(userId), `sock-${userId}`, 'c', { code: CODE }, s.emit);
    expect((await join(U[0]!)).ok).toBe(true);
    expect((await join(U[1]!)).ok).toBe(true);
    expect(errorOf(await join(U[2]!))).toBe('too_many');
  });
});

describe('Tính năng theo gói ở cuộc gọi và họp', () => {
  it('feature.video_call tắt: bắt đầu cuộc gọi bị chặn bằng ack lỗi tiếng Việt, không tạo cuộc gọi', async () => {
    const s = build({ limits: fakeLimits({ disabled: ['feature.video_call'] }) });
    const ack = await invite(s);
    expect(errorOf(ack)).toBe('feature_disabled');
    expect(ack.ok ? '' : ack.message).toContain('chưa bật cho gói');
    expect(await s.store.userCall(T, U[0]!)).toBeNull();
  });

  it('feature.video_call tắt không chặn NHẬN cuộc gọi', async () => {
    const open = build();
    const started = await invite(open);
    const callId = started.ok ? started.call.callId : '';
    const limits = fakeLimits({ disabled: ['feature.video_call'] });
    const s = { ...open, calls: new RealtimeCalls(open.store, { recipients: async () => null }, { muteParticipant: async () => undefined, removeParticipant: async () => undefined, deleteRoom: async () => undefined }, { existing: async () => new Set() }, { limits }, () => 1_000_000, () => () => undefined) };
    expect((await s.calls.accept(principal(U[1]!), 'sock-2', { callId }, open.emit)).ok).toBe(true);
    expect(limits.asked).not.toContain('feature.video_call');
  });

  it('feature.meeting_link tắt: vào họp bằng link bị chặn; bật thì vào như cũ', async () => {
    const blocked = build({ limits: fakeLimits({ disabled: ['feature.meeting_link'] }) });
    const denied = await blocked.calls.joinMeeting(principal(U[0]!), 'sock', 'c', { code: CODE }, blocked.emit);
    expect(errorOf(denied)).toBe('feature_disabled');
    const open = build({ limits: fakeLimits() });
    expect((await open.calls.joinMeeting(principal(U[0]!), 'sock', 'c', { code: CODE }, open.emit)).ok).toBe(true);
  });

  it('feature.call_recording tắt: không được ghi; bật hoặc Platform lỗi thì được; phải đang tham gia cuộc gọi', async () => {
    const start = async (limits?: CallTenantLimits) => {
      const s = build({ limits });
      const ack = await invite(s);
      return { s, callId: ack.ok ? ack.call.callId : '' };
    };
    const off = await start(fakeLimits({ disabled: ['feature.call_recording'] }));
    expect(await off.s.calls.authorizeRecording(principal(U[0]!), off.callId)).toMatchObject({ ok: false, error: 'feature_disabled' });
    const on = await start(fakeLimits());
    expect(await on.s.calls.authorizeRecording(principal(U[0]!), on.callId)).toEqual({ ok: true });
    const failing = await start(fakeLimits({ failing: true }));
    expect(await failing.s.calls.authorizeRecording(principal(U[0]!), failing.callId)).toEqual({ ok: true });
    // Ghi âm cần quyền riêng `core.chat.call.record`: không có thì bị chặn dù đang trong cuộc; quản trị tenant luôn được.
    expect(await on.s.calls.authorizeRecording(principal(U[0]!, []), on.callId)).toMatchObject({ ok: false, error: 'forbidden' });
    expect(await on.s.calls.authorizeRecording(principal(U[0]!, [], ['tenant-admin']), on.callId)).toEqual({ ok: true });
    // Người chưa nhận máy (còn là "invited") thì chưa được ghi.
    expect(await on.s.calls.authorizeRecording(principal(U[1]!), on.callId)).toMatchObject({ ok: false, error: 'forbidden' });
  });
});

describe('PlatformCallTenantLimits', () => {
  const limitsOf = (limit: Record<string, unknown> | undefined) =>
    new PlatformCallTenantLimits({
      limits: async () => ({ tenantId: T, features: [], limits: limit ? [{ resourceKey: 'call_participants_max', ...limit }] : [] }) as never,
      assertFeature: async () => undefined,
    });

  it('chế độ giới hạn: lấy con số, tối thiểu 2; không giới hạn hoặc không có dòng: không thu hẹp; bị chặn: 2', async () => {
    expect(await limitsOf({ mode: 'limited', limitValue: 8 }).participantCeiling(T)).toBe(8);
    expect(await limitsOf({ mode: 'limited', limitValue: 1 }).participantCeiling(T)).toBe(2);
    expect(await limitsOf({ mode: 'unlimited', limitValue: null }).participantCeiling(T)).toBeUndefined();
    expect(await limitsOf(undefined).participantCeiling(T)).toBeUndefined();
    expect(await limitsOf({ mode: 'blocked', limitValue: null }).participantCeiling(T)).toBe(2);
  });

  it('Platform không trả lời (limits null): không thu hẹp', async () => {
    const limits = new PlatformCallTenantLimits({ limits: async () => null, assertFeature: async () => undefined });
    expect(await limits.participantCeiling(T)).toBeUndefined();
  });

  it('feature: 403 của client thành thông báo; lỗi khác cho qua', async () => {
    const forbid = new PlatformCallTenantLimits({
      limits: async () => null,
      assertFeature: async () => {
        throw new ForbiddenException({ statusCode: 403, code: 'TENANT_FEATURE_DISABLED', message: 'Chưa bật.' });
      },
    });
    expect(await forbid.featureDisabledMessage(T, 'feature.video_call')).toBe('Chưa bật.');
    const broken = new PlatformCallTenantLimits({ limits: async () => null, assertFeature: async () => { throw new Error('boom'); } });
    expect(await broken.featureDisabledMessage(T, 'feature.video_call')).toBeNull();
  });
});
