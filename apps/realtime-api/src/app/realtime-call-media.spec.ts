import type { CallState } from '@enterprise-platform/contracts-realtime';
import { callTalkStartedAt } from '@enterprise-platform/contracts-realtime';
import { WebhookEvent } from 'livekit-server-sdk';
import { absentFromRoom, mediaEventOf, parseCallRoomName, withClientConnected, withRoomPresence } from './realtime-call-media';

const T = '7d0f1f7e-0000-4000-8000-000000000001';
const CALL = '11111111-1111-4111-8111-111111111111';
const AN = 'aaaaaaaa-0000-4000-8000-000000000001';
const BINH = 'aaaaaaaa-0000-4000-8000-000000000002';

const base = (overrides: Partial<CallState> = {}): CallState => ({
  callId: CALL,
  conversationId: '22222222-2222-4222-8222-222222222222',
  media: 'audio',
  initiatorId: AN,
  hostId: AN,
  mode: 'pair',
  status: 'active',
  participants: [
    { userId: AN, status: 'joined', joinedAt: '2026-12-22T01:00:00.000Z' },
    { userId: BINH, status: 'joined', joinedAt: '2026-12-22T01:00:09.000Z' },
  ],
  maxParticipants: 50,
  startedAt: '2026-12-22T01:00:00.000Z',
  answeredAt: '2026-12-22T01:00:09.000Z',
  ...overrides,
});

describe('tên phòng LiveKit', () => {
  it('tách được công ty + cuộc gọi; phòng lạ thì null', () => {
    expect(parseCallRoomName(`ep-${T}-${CALL}`)).toEqual({ tenantId: T, callId: CALL });
    expect(parseCallRoomName(`ep-tenant-1-${CALL.toUpperCase()}`)).toEqual({ tenantId: 'tenant-1', callId: CALL });
    expect(parseCallRoomName('phong-khac')).toBeNull();
    expect(parseCallRoomName(`ep--${CALL}`)).toBeNull();
    expect(parseCallRoomName(undefined)).toBeNull();
  });
});

describe('có mặt trong phòng → connectedAt', () => {
  it('một người vào: theo dõi được, chưa kết nối; người thứ hai vào: connectedAt = lúc đó; vào lại không đổi mốc', () => {
    const first = withRoomPresence(base(), AN, true, '2026-12-22T01:00:01.000Z') as CallState;
    expect(first.mediaTracked).toBe(true);
    expect(first.connectedAt).toBeUndefined();
    expect(first.participants[0]).toMatchObject({ inRoom: true, roomJoinedAt: '2026-12-22T01:00:01.000Z' });
    expect(absentFromRoom(first).map((p) => p.userId)).toEqual([BINH]);

    const both = withRoomPresence(first, BINH.toUpperCase(), true, '2026-12-22T01:00:15.000Z') as CallState;
    expect(both.connectedAt).toBe('2026-12-22T01:00:15.000Z');
    expect(absentFromRoom(both)).toEqual([]);
    // Báo trùng: không có gì đổi.
    expect(withRoomPresence(both, BINH, true, '2026-12-22T01:00:20.000Z')).toBeNull();
    // Rời rồi vào lại: inRoom đổi, mốc lần đầu và connectedAt giữ nguyên.
    const left = withRoomPresence(both, BINH, false, '2026-12-22T01:01:00.000Z') as CallState;
    expect(left.participants[1]).toMatchObject({ inRoom: false, roomJoinedAt: '2026-12-22T01:00:15.000Z' });
    const back = withRoomPresence(left, BINH, true, '2026-12-22T01:01:05.000Z') as CallState;
    expect(back.participants[1]).toMatchObject({ inRoom: true, roomJoinedAt: '2026-12-22T01:00:15.000Z' });
    expect(back.connectedAt).toBe('2026-12-22T01:00:15.000Z');
  });

  it('chỉ tính người đang trong cuộc (joined): người đã rời cuộc vẫn còn trong phòng không làm thành "đã kết nối"', () => {
    const call = base({ participants: [{ userId: AN, status: 'left', inRoom: true }, { userId: BINH, status: 'joined' }] });
    expect((withRoomPresence(call, BINH, true, '2026-12-22T01:00:15.000Z') as CallState).connectedAt).toBeUndefined();
  });

  it('danh tính không thuộc cuộc: chỉ đánh dấu theo dõi được (một lần)', () => {
    const tracked = withRoomPresence(base(), 'nguoi-la', true, '2026-12-22T01:00:01.000Z') as CallState;
    expect(tracked.mediaTracked).toBe(true);
    expect(tracked.participants.every((p) => p.inRoom === undefined)).toBe(true);
    expect(withRoomPresence(tracked, 'nguoi-la', true, '2026-12-22T01:00:02.000Z')).toBeNull();
  });

  it('máy khách nghe được tiếng (remote_audio): mốc kẹp trong [lúc nhận máy, bây giờ]; đã có mốc / chưa ai nhận / đã kết thúc thì bỏ', () => {
    const now = Date.parse('2026-12-22T01:00:30.000Z');
    expect(withClientConnected(base(), Date.parse('2026-12-22T01:00:12.000Z'), now)?.connectedAt).toBe('2026-12-22T01:00:12.000Z');
    expect(withClientConnected(base(), Date.parse('2026-12-22T00:59:00.000Z'), now)?.connectedAt).toBe('2026-12-22T01:00:09.000Z');
    expect(withClientConnected(base(), Date.parse('2026-12-22T02:00:00.000Z'), now)?.connectedAt).toBe('2026-12-22T01:00:30.000Z');
    expect(withClientConnected(base({ connectedAt: '2026-12-22T01:00:10.000Z' }), now, now)).toBeNull();
    expect(withClientConnected(base({ answeredAt: undefined, status: 'ringing' }), now, now)).toBeNull();
    expect(withClientConnected(base({ status: 'ended' }), now, now)).toBeNull();
  });
});

describe('mốc tính thời lượng (callTalkStartedAt)', () => {
  it('có connectedAt thì từ đó; theo dõi được phòng mà chưa nối thì chưa tính; không theo dõi được thì như cũ (answeredAt); failed thì không', () => {
    expect(callTalkStartedAt(base({ connectedAt: '2026-12-22T01:00:15.000Z', mediaTracked: true }))).toBe('2026-12-22T01:00:15.000Z');
    expect(callTalkStartedAt(base({ mediaTracked: true }))).toBeUndefined();
    expect(callTalkStartedAt(base())).toBe('2026-12-22T01:00:09.000Z');
    expect(callTalkStartedAt(base({ endReason: 'join_timeout', connectedAt: '2026-12-22T01:00:15.000Z' }))).toBeUndefined();
  });
});

describe('webhook LiveKit → sự kiện phòng', () => {
  it('đọc đúng người vào/rời (kèm lý do), track âm thanh; bỏ sự kiện không dùng', () => {
    const joined = WebhookEvent.fromJson({ event: 'participant_joined', id: 'EV_1', room: { name: `ep-${T}-${CALL}` }, participant: { identity: BINH, state: 'ACTIVE' } });
    expect(mediaEventOf(joined)).toEqual({ kind: 'participant_joined', roomName: `ep-${T}-${CALL}`, identity: BINH, id: 'EV_1' });
    const left = WebhookEvent.fromJson({ event: 'participant_left', room: { name: `ep-${T}-${CALL}` }, participant: { identity: BINH, disconnectReason: 'SIGNAL_CLOSE' } });
    expect(mediaEventOf(left)).toMatchObject({ kind: 'participant_left', identity: BINH, reason: 'SIGNAL_CLOSE' });
    const track = WebhookEvent.fromJson({
      event: 'track_published',
      room: { name: `ep-${T}-${CALL}` },
      participant: { identity: AN },
      track: { type: 'AUDIO', source: 'MICROPHONE', muted: false },
    });
    expect(mediaEventOf(track)).toMatchObject({ kind: 'track_published', identity: AN, track: { type: 'audio', source: 'microphone', muted: false } });
    expect(mediaEventOf(WebhookEvent.fromJson({ event: 'egress_started', room: { name: `ep-${T}-${CALL}` } }))).toBeNull();
    expect(mediaEventOf(WebhookEvent.fromJson({ event: 'room_started' }))).toBeNull();
  });
});
