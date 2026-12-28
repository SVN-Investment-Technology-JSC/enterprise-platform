import type { CallAcceptResponse, CallAck, CallDeclineResponse, CallIncoming, CallMedia, CallStartResponse, CallState, CallTokenResponse } from '@enterprise-platform/contracts-realtime';
import type { CallParticipantView, CallRoom, CallRoomHandlers } from '@enterprise-platform/feature-chat/call-room';
import type { CustomerCallApi } from './customer-call-api';
import { callInitials, callPeerTitle, callQualityText, CustomerCallController, customerEndedText, ENDED_SCREEN_MS, networkLabel } from './customer-call-controller';

const ME = 'cccccccc-0000-4000-8000-00000000000a';
const STAFF = 'aaaaaaaa-0000-4000-8000-000000000001';
const CONV = '11111111-1111-4111-8111-111111111111';
const OTHER = 'cccccccc-0000-4000-8000-00000000000b';
const TOKEN: CallTokenResponse = { url: 'wss://lk', token: 't', roomName: 'r', identity: ME, isHost: false };

const BASE_CONNECT: NonNullable<CallState['connect']> = { conversationId: CONV, customerId: ME, customerName: 'Khách', staffName: 'Lan', callerType: 'staff', tenantCode: 'savina', businessName: 'SAVINA' };
const call = (over: Partial<CallState> = {}): CallState => ({
  callId: 'call-1',
  connect: BASE_CONNECT,
  media: 'audio',
  initiatorId: STAFF,
  hostId: STAFF,
  mode: 'pair',
  status: 'ringing',
  participants: [
    { userId: STAFF, status: 'joined' },
    { userId: ME, status: 'invited' },
  ],
  maxParticipants: 2,
  startedAt: '2026-12-18T01:00:00.000Z',
  ...over,
});

function setup() {
  let now = 1_800_000_000_000;
  const timers: { fn: () => void; at: number; off: boolean }[] = [];
  let handlers: CallRoomHandlers | null = null;
  const people: CallParticipantView[] = [];
  const room: CallRoom = {
    connect: jest.fn(async () => undefined),
    disconnect: jest.fn(),
    setMic: jest.fn(async () => undefined),
    setCamera: jest.fn(async () => undefined),
    setScreenShare: jest.fn(async () => false),
    switchDevice: jest.fn(async () => undefined),
    sendChat: jest.fn(async () => undefined),
    sendFile: jest.fn(async () => undefined),
    audioTracks: () => [],
    participants: () => people,
    activeSpeakers: () => [],
    micEnabled: true,
    cameraEnabled: false,
    screenEnabled: false,
    startAudio: jest.fn(async () => undefined),
  };
  const api: jest.Mocked<CustomerCallApi> = {
    config: jest.fn(async () => ({ enabled: true, maxParticipants: 2 })),
    start: jest.fn(async (_conversationId: string, _media: CallMedia): Promise<CallStartResponse> => ({ ok: true as const, call: call({ initiatorId: ME, hostId: ME, connect: { ...BASE_CONNECT, callerType: 'customer', staffName: null }, participants: [{ userId: ME, status: 'joined' }] }), token: TOKEN })),
    accept: jest.fn(async (_callId: string): Promise<CallAcceptResponse> => ({ ok: true as const, call: call({ status: 'active', answeredAt: '2026-12-18T01:00:05.000Z', participants: [{ userId: STAFF, status: 'joined' }, { userId: ME, status: 'joined' }] }), token: TOKEN })),
    decline: jest.fn(async (_callId: string): Promise<CallDeclineResponse> => ({ ok: true as const })),
    end: jest.fn(async (_callId: string): Promise<CallDeclineResponse> => ({ ok: true as const })),
    heartbeat: jest.fn(async (_callId: string): Promise<CallAck> => ({ ok: false, error: 'unavailable', message: '' })),
    token: jest.fn(async (_callId: string) => TOKEN),
    ringing: jest.fn(async (): Promise<readonly CallIncoming[]> => []),
    endOnUnload: jest.fn((_callId: string) => undefined),
    add: jest.fn(async (_callId: string, _people: { userIds?: readonly string[]; customerIds?: readonly string[] }): Promise<CallAck> => ({
      ok: true,
      call: call({ status: 'active', mode: 'room', connect: { ...BASE_CONNECT, group: true }, participants: [{ userId: STAFF, status: 'joined' }, { userId: ME, status: 'joined' }, { userId: OTHER, status: 'invited' }] }),
    })),
  };
  const controller = new CustomerCallController({
    me: ME,
    api,
    createRoom: (h) => {
      handlers = h;
      return room;
    },
    now: () => now,
    setTimer: (fn, ms) => {
      const timer = { fn, at: now + ms, off: false };
      timers.push(timer);
      return () => {
        timer.off = true;
      };
    },
  });
  const advance = async (ms: number) => {
    const goal = now + ms;
    for (;;) {
      const due = timers.filter((t) => !t.off && t.at <= goal).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      now = due.at;
      due.off = true;
      due.fn();
      await Promise.resolve();
    }
    now = goal;
  };
  return { controller, api, room, people, advance, handlers: () => handlers };
}

describe('Cuộc gọi của khách (cổng ERP Connect)', () => {
  it('cuộc gọi đến: đổ chuông, Nghe một lượt REST rồi vào phòng; trạng thái từ máy chủ đưa về "đang nói chuyện"', async () => {
    const s = setup();
    s.controller.onIncoming({ call: call(), ringTimeoutMs: 45_000, ringOn: 'all' });
    expect(s.controller.getSnapshot().phase).toBe('incoming');
    await s.controller.accept();
    expect(s.api.accept).toHaveBeenCalledWith('call-1');
    expect(s.room.connect).toHaveBeenCalledWith('wss://lk', 't', { micOn: true, cameraOn: false });
    expect(s.controller.getSnapshot().phase).toBe('active');
    expect(s.controller.getSnapshot().answeredAt).toBe(Date.parse('2026-12-18T01:00:05.000Z'));
  });

  it('nhận ở máy khác (mình không còn "invited") thì chỉ tắt chuông, không hiện "nhỡ"', () => {
    const s = setup();
    s.controller.onIncoming({ call: call(), ringTimeoutMs: 45_000, ringOn: 'all' });
    s.controller.applyState(call({ status: 'active', participants: [{ userId: STAFF, status: 'joined' }, { userId: ME, status: 'joined' }] }));
    expect(s.controller.getSnapshot().phase).toBe('idle');
    expect(s.controller.getSnapshot().endedText).toBeNull();
    // Tín hiệu muộn của cùng cuộc không bật lại chuông.
    s.controller.onIncoming({ call: call(), ringTimeoutMs: 30_000, ringOn: 'all' });
    expect(s.controller.getSnapshot().phase).toBe('idle');
  });

  it('hết chuông không nghe: màn "Cuộc gọi nhỡ" rồi tự đóng; tín hiệu đến muộn không bật lại chuông', async () => {
    const s = setup();
    s.controller.onIncoming({ call: call(), ringTimeoutMs: 45_000, ringOn: 'all' });
    s.controller.applyState(call({ status: 'ended', endReason: 'timeout', participants: [{ userId: STAFF, status: 'left' }, { userId: ME, status: 'missed' }] }));
    expect(s.controller.getSnapshot()).toMatchObject({ phase: 'ended', endedText: 'Cuộc gọi nhỡ' });
    await s.advance(ENDED_SCREEN_MS);
    expect(s.controller.getSnapshot().phase).toBe('idle');
    s.controller.onIncoming({ call: call(), ringTimeoutMs: 30_000, ringOn: 'all' });
    expect(s.controller.getSnapshot().phase).toBe('idle');
  });

  it('từ chối: gọi REST decline, về trạng thái rảnh', async () => {
    const s = setup();
    s.controller.onIncoming({ call: call(), ringTimeoutMs: 45_000, ringOn: 'all' });
    await s.controller.decline();
    expect(s.api.decline).toHaveBeenCalledWith('call-1');
    expect(s.controller.getSnapshot().phase).toBe('idle');
  });

  it('gọi đi: có thẻ ngay → vào phòng nghe chuông chờ; nhân viên nhận (call.state active) → đang nói chuyện; kết thúc → "Đã kết thúc · mm:ss"', async () => {
    const s = setup();
    await s.controller.start(CONV, 'video');
    expect(s.api.start).toHaveBeenCalledWith(CONV, 'video');
    expect(s.controller.getSnapshot()).toMatchObject({ phase: 'outgoing', cameraOn: true });
    expect(s.room.connect).toHaveBeenCalledWith('wss://lk', 't', { micOn: true, cameraOn: true });
    const active = call({ initiatorId: ME, status: 'active', answeredAt: '2026-12-18T01:00:03.000Z', participants: [{ userId: ME, status: 'joined' }, { userId: STAFF, status: 'joined' }] });
    s.controller.applyState(active);
    expect(s.controller.getSnapshot().phase).toBe('active');
    s.controller.applyState({ ...active, status: 'ended', endReason: 'hangup', endedAt: '2026-12-18T01:03:15.000Z', participants: [{ userId: ME, status: 'left' }, { userId: STAFF, status: 'left' }] });
    expect(s.controller.getSnapshot()).toMatchObject({ phase: 'ended', endedText: 'Đã kết thúc · 03:12' });
    expect(s.room.disconnect).toHaveBeenCalled();
  });

  it('gọi đi: người bên kia vào phòng mà socket chưa báo → vẫn chuyển sang "đang nói chuyện"', async () => {
    const s = setup();
    await s.controller.start(CONV, 'audio');
    s.people.push({ identity: STAFF, name: 'Lan', isLocal: false, speaking: false, micOn: true, cameraOn: false, screenOn: false });
    s.handlers()?.onChange();
    expect(s.controller.getSnapshot().phase).toBe('active');
  });

  it('máy chủ từ chối gọi (bận / không có nhân viên): hiện câu của máy chủ, không vào phòng', async () => {
    const s = setup();
    s.api.start.mockResolvedValueOnce({ ok: false, error: 'unavailable', message: 'Chưa có nhân viên nhận cuộc gọi lúc này, bạn hãy nhắn tin.' });
    await s.controller.start(CONV, 'audio');
    expect(s.controller.getSnapshot()).toMatchObject({ phase: 'ended', endedText: 'Chưa có nhân viên nhận cuộc gọi lúc này, bạn hãy nhắn tin.' });
    expect(s.room.connect).not.toHaveBeenCalled();
  });

  it('huỷ khi đang gọi đi: báo máy chủ (end) và hiện "Đã hủy"', async () => {
    const s = setup();
    await s.controller.start(CONV, 'audio');
    await s.controller.hangup();
    expect(s.api.end).toHaveBeenCalledWith('call-1');
    expect(s.controller.getSnapshot().endedText).toBe('Đã hủy');
  });

  it('nhịp tim mỗi 20 s khi đang gọi; nhịp tim báo cuộc đã hết thì đóng màn', async () => {
    const s = setup();
    await s.controller.start(CONV, 'audio');
    s.api.heartbeat.mockResolvedValueOnce({ ok: true, call: call({ initiatorId: ME, status: 'ended', endReason: 'timeout', participants: [{ userId: ME, status: 'left' }] }) });
    await s.advance(20_000);
    await Promise.resolve();
    expect(s.api.heartbeat).toHaveBeenCalledWith('call-1');
    expect(s.controller.getSnapshot()).toMatchObject({ phase: 'ended', endedText: 'Không trả lời' });
  });

  it('nhặt chuông khi mở trang (bấm thông báo đẩy): cuộc đang đổ chuông hiện màn Nghe/Từ chối', async () => {
    const s = setup();
    s.api.ringing.mockResolvedValueOnce([{ call: call(), ringTimeoutMs: 20_000, ringOn: 'all' }]);
    await s.controller.pickup();
    expect(s.controller.getSnapshot().phase).toBe('incoming');
  });

  it('đóng trang khi đang gọi: báo rời bằng sendBeacon', async () => {
    const s = setup();
    await s.controller.start(CONV, 'audio');
    s.controller.onUnload();
    expect(s.api.endOnUnload).toHaveBeenCalledWith('call-1');
  });

  it('câu kết thúc theo góc nhìn khách không lộ việc nhân viên từ chối', () => {
    const base = call({ initiatorId: ME, status: 'ended', participants: [{ userId: ME, status: 'left' }] });
    expect(customerEndedText({ ...base, endReason: 'declined' }, ME, 0)).toBe('Không trả lời');
    expect(customerEndedText({ ...base, endReason: 'busy' }, ME, 0)).toBe('Đang bận, bạn thử lại sau');
    expect(customerEndedText({ ...base, initiatorId: STAFF, endReason: 'cancelled' }, ME, 0)).toBe('Cuộc gọi nhỡ');
  });

  it('câu kết thúc: nhận máy mà không nối được thì "Không kết nối được"; thời lượng tính từ lúc hai bên có tiếng', () => {
    const base = call({ initiatorId: ME, status: 'ended', participants: [{ userId: ME, status: 'left' }], answeredAt: '2026-12-22T01:00:09.000Z', endedAt: '2026-12-22T01:01:30.000Z' });
    expect(customerEndedText({ ...base, endReason: 'join_timeout' }, ME, 0)).toBe('Không kết nối được');
    expect(customerEndedText({ ...base, endReason: 'hangup', mediaTracked: true, connectedAt: '2026-12-22T01:00:30.000Z' }, ME, 0)).toBe('Đã kết thúc · 01:00');
    expect(customerEndedText({ ...base, endReason: 'hangup' }, ME, 0)).toBe('Đã kết thúc · 01:21');
  });

  it('bị đá khỏi phòng vì cùng khách vừa vào ở máy khác: nhường, không báo máy chủ rời', async () => {
    const s = setup();
    await s.controller.start(CONV, 'audio');
    s.handlers()?.onDisconnected('replaced');
    await Promise.resolve();
    expect(s.controller.getSnapshot()).toMatchObject({ phase: 'ended', endedText: 'Cuộc gọi đã chuyển sang máy khác' });
    expect(s.api.end).not.toHaveBeenCalled();
  });

  it('"Thêm người": gọi REST add với nhân viên/khách đã chọn, cuộc chuyển sang cuộc nhóm', async () => {
    const s = setup();
    s.controller.onIncoming({ call: call(), ringTimeoutMs: 45_000, ringOn: 'all' });
    await s.controller.accept();
    expect(s.controller.canAdd).toBe(true);
    await expect(s.controller.addPeople({ customerIds: [OTHER] })).resolves.toBe(true);
    expect(s.api.add).toHaveBeenCalledWith('call-1', { customerIds: [OTHER] });
    expect(s.controller.getSnapshot().call?.connect?.group).toBe(true);
    (s.api.add as jest.Mock).mockResolvedValueOnce({ ok: false, error: 'forbidden', message: 'Công ty chưa cho khách thêm người vào cuộc gọi.' });
    await expect(s.controller.addPeople({ userIds: [STAFF] })).resolves.toBe(false);
    expect(s.controller.getSnapshot().error).toBe('Công ty chưa cho khách thêm người vào cuộc gọi.');
    await expect(s.controller.addPeople({})).resolves.toBe(false);
  });

  it('không có cuộc đang diễn ra thì không mời được', async () => {
    const s = setup();
    expect(s.controller.canAdd).toBe(false);
    await expect(s.controller.addPeople({ customerIds: [OTHER] })).resolves.toBe(false);
    expect(s.api.add).not.toHaveBeenCalled();
  });

  it('cuộc nhóm: mọi người khác trong phòng vào `remotes`, người đang nói là `remote`', async () => {
    const s = setup();
    await s.controller.start(CONV, 'audio');
    s.people.push(
      { identity: ME, name: 'Tôi', isLocal: true, speaking: false, micOn: true, cameraOn: false, screenOn: false },
      { identity: STAFF, name: 'Lan', isLocal: false, speaking: false, micOn: true, cameraOn: false, screenOn: false, quality: 'good' },
      { identity: OTHER, name: 'Tuấn', isLocal: false, speaking: true, micOn: true, cameraOn: false, screenOn: false, quality: 'poor' },
    );
    s.handlers()?.onChange();
    const snap = s.controller.getSnapshot();
    expect(snap.remotes.map((p) => p.identity)).toEqual([STAFF, OTHER]);
    expect(snap.remote?.identity).toBe(OTHER);
    expect(callQualityText([snap.local, ...snap.remotes], 'wifi')).toBe('Cuộc gọi mã hoá · Wi-Fi yếu');
  });

  it('thiết bị mặc định của khách áp cho cuộc gọi kế tiếp (micro tắt, loa ngoài tắt)', async () => {
    const s = setup();
    s.controller.setDefaults({ micOn: false, speakerOn: false });
    await s.controller.start(CONV, 'audio');
    expect(s.controller.getSnapshot()).toMatchObject({ micOn: false, speakerOn: false });
    expect(s.room.connect).toHaveBeenCalledWith('wss://lk', 't', { micOn: false, cameraOn: false });
  });

  it('cuộc nhóm có nhiều khách: đổ chuông theo đúng mình, không nhầm với khách chính của cuộc', () => {
    const s = setup();
    const ring = { call: call({ connect: { ...BASE_CONNECT, customerId: OTHER, customerIds: [OTHER, ME], group: true }, participants: [{ userId: STAFF, status: 'joined' }, { userId: OTHER, status: 'joined' }, { userId: ME, status: 'invited' }] }), ringTimeoutMs: 45_000, ringOn: 'all' as const };
    s.controller.onIncoming(ring);
    expect(s.controller.getSnapshot().phase).toBe('incoming');
  });
});

describe('Chữ trên màn cuộc gọi (mẫu màn 13)', () => {
  it('chất lượng thật: tốt / yếu / mất kết nối; chưa đo thì chỉ loại mạng', () => {
    const view = (quality?: 'excellent' | 'good' | 'poor' | 'lost' | 'unknown') => ({ identity: 'x', name: '', isLocal: false, speaking: false, micOn: true, cameraOn: false, screenOn: false, ...(quality ? { quality } : {}) });
    expect(callQualityText([view('excellent'), view('good')], 'wifi')).toBe('Cuộc gọi mã hoá · Wi-Fi tốt');
    expect(callQualityText([view('good'), view('lost')], 'cellular')).toBe('Cuộc gọi mã hoá · 4G/5G mất kết nối');
    expect(callQualityText([view(), null], undefined)).toBe('Cuộc gọi mã hoá · Mạng');
    expect(networkLabel('ethernet')).toBe('Mạng dây');
  });

  it('tiêu đề "<người bên kia> – <doanh nghiệp>", cuộc nhóm "Cuộc gọi nhóm – <doanh nghiệp>"', () => {
    expect(callPeerTitle(call(), ME)).toBe('Lan – SAVINA');
    expect(callPeerTitle(call({ connect: { ...BASE_CONNECT, staffName: null } }), ME)).toBe('SAVINA');
    expect(callPeerTitle(call({ connect: { ...BASE_CONNECT, group: true } }), ME)).toBe('Cuộc gọi nhóm – SAVINA');
    expect(callInitials('Lan Nguyễn')).toBe('LN');
    expect(callInitials('Lan')).toBe('L');
  });
});
