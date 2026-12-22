import type { CallState } from '@enterprise-platform/contracts-realtime';
import { callAnsweredByMedia, callAwaitingAnswer, callStateAdvances } from './call-state-merge';

const ME = 'user-me';
const PEER = 'user-peer';
const THIRD = 'user-third';

function call(over: Partial<CallState> = {}): CallState {
  return {
    callId: 'call-1',
    conversationId: 'conv-1',
    media: 'audio',
    initiatorId: ME,
    hostId: ME,
    mode: 'pair',
    status: 'ringing',
    participants: [
      { userId: ME, status: 'joined' },
      { userId: PEER, status: 'invited' },
    ],
    maxParticipants: 50,
    startedAt: '2026-12-18T00:55:22.000Z',
    ...over,
  };
}

const answered = call({
  status: 'active',
  answeredAt: '2026-12-18T00:55:26.000Z',
  participants: [
    { userId: ME, status: 'joined' },
    { userId: PEER, status: 'joined' },
  ],
});

describe('callStateAdvances: chỉ áp trạng thái máy chủ khi MỚI hơn', () => {
  it('có người bắt máy / kết thúc / có người rời / mời thêm → mới hơn', () => {
    expect(callStateAdvances(call(), answered)).toBe(true);
    expect(callStateAdvances(call(), { ...call(), status: 'ended', endReason: 'timeout' })).toBe(true);
    expect(callStateAdvances(answered, { ...answered, participants: [{ userId: ME, status: 'joined' }, { userId: PEER, status: 'left' }] })).toBe(true);
    expect(callStateAdvances(answered, { ...answered, participants: [...answered.participants, { userId: THIRD, status: 'invited' }] })).toBe(true);
  });

  it('máy chủ vừa có mốc "hai bên có tiếng" (connectedAt) → mới hơn (lỡ gói call.state thì nhịp tim vẫn đưa về)', () => {
    const connected = { ...answered, mediaTracked: true, connectedAt: '2026-12-18T00:55:30.000Z' };
    expect(callStateAdvances({ ...answered, mediaTracked: true }, connected)).toBe(true);
    expect(callStateAdvances(connected, connected)).toBe(false);
  });

  it('giống hệt / cũ hơn / thiếu người / khác cuộc / đã kết thúc → không áp', () => {
    expect(callStateAdvances(answered, answered)).toBe(false);
    expect(callStateAdvances(answered, call())).toBe(false);
    expect(callStateAdvances({ ...answered, participants: [...answered.participants, { userId: THIRD, status: 'invited' }] }, answered)).toBe(false);
    expect(callStateAdvances(call(), { ...answered, callId: 'call-2' })).toBe(false);
    expect(callStateAdvances({ ...answered, status: 'ended' }, answered)).toBe(false);
  });
});

describe('callAnsweredByMedia: người được mời đã vào phòng thì coi như đã bắt máy', () => {
  const now = Date.parse('2026-12-18T00:55:27.000Z');

  it('đánh dấu đúng người có mặt, cuộc active, có giờ bắt máy', () => {
    const result = callAnsweredByMedia(call(), [PEER], ME, now);
    expect(result).toMatchObject({ status: 'active', answeredAt: '2026-12-18T00:55:27.000Z' });
    expect(result?.participants.find((p) => p.userId === PEER)?.status).toBe('joined');
  });

  it('chỉ có mình / đã bắt máy / họp bằng link / đã kết thúc → null', () => {
    expect(callAnsweredByMedia(call(), [ME], ME, now)).toBeNull();
    expect(callAnsweredByMedia(answered, [PEER], ME, now)).toBeNull();
    expect(callAnsweredByMedia(call({ meeting: { id: 'm', code: 'abcdefghijkl', title: 'Họp', ownerId: ME } }), [PEER], ME, now)).toBeNull();
    expect(callAnsweredByMedia(call({ status: 'ended' }), [PEER], ME, now)).toBeNull();
  });

  it('callAwaitingAnswer: chỉ khi chưa ai bắt máy và không phải họp', () => {
    expect(callAwaitingAnswer(call())).toBe(true);
    expect(callAwaitingAnswer(answered)).toBe(false);
    expect(callAwaitingAnswer(null)).toBe(false);
  });
});
