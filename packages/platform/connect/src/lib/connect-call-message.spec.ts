import type { ConnectCallEndedPayload } from '@enterprise-platform/contracts-realtime';
import { connectCallDurationSeconds, connectCallFallbackBody, connectCallMetaOf, customerMissed, parseConnectCallEnded } from './connect-call-message.js';

/** Thẻ cuộc gọi Connect: thời lượng tính từ lúc hai bên có tiếng (`connectedAt`), cuộc nhận máy mà không nối được (`join_timeout`) không tính thời lượng. */

const CALL = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const CONV = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const KH = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const NV = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

const call = (overrides: Partial<ConnectCallEndedPayload> = {}): ConnectCallEndedPayload => ({
  callId: CALL,
  conversationId: CONV,
  customerId: KH,
  callerType: 'staff',
  initiatorId: NV,
  staffId: NV,
  staffName: 'Lan',
  customerName: 'Khách A',
  media: 'audio',
  startedAt: '2026-12-22T01:00:00.000Z',
  answeredAt: '2026-12-22T01:00:09.000Z',
  endedAt: '2026-12-22T01:01:09.000Z',
  endReason: 'hangup',
  participants: [
    { type: 'staff', id: NV, status: 'left' },
    { type: 'customer', id: KH, status: 'left' },
  ],
  missedStaffIds: [],
  ...overrides,
});

describe('thẻ cuộc gọi Connect', () => {
  it('thời lượng: từ connectedAt nếu có, không thì từ lúc nhận máy (máy chủ cũ); đọc sự kiện giữ connectedAt', () => {
    expect(connectCallDurationSeconds(call())).toBe(60);
    const talked = call({ connectedAt: '2026-12-22T01:00:21.000Z' });
    expect(connectCallDurationSeconds(talked)).toBe(48);
    const parsed = parseConnectCallEnded(talked) as ConnectCallEndedPayload;
    expect(parsed.connectedAt).toBe('2026-12-22T01:00:21.000Z');
    expect(connectCallMetaOf(parsed).durationSeconds).toBe(48);
    expect(connectCallFallbackBody(parsed)).toBe('Cuộc gọi thoại · 00:48');
    // Không ai nhận thì connectedAt vô nghĩa, bị bỏ.
    expect(parseConnectCallEnded(call({ answeredAt: undefined, connectedAt: '2026-12-22T01:00:21.000Z' }))?.connectedAt).toBeUndefined();
  });

  it('join_timeout (nhận máy mà không nối được): đọc được, thời lượng 0, chữ "không kết nối được", khách không bị báo nhỡ', () => {
    const failed = parseConnectCallEnded(call({ endReason: 'join_timeout', endedAt: '2026-12-22T01:00:26.000Z' })) as ConnectCallEndedPayload;
    expect(failed.endReason).toBe('join_timeout');
    expect(connectCallDurationSeconds(failed)).toBe(0);
    expect(connectCallMetaOf(failed)).toMatchObject({ endReason: 'join_timeout', durationSeconds: 0 });
    expect(connectCallFallbackBody(failed)).toBe('Cuộc gọi thoại · không kết nối được');
    expect(customerMissed(failed)).toBe(false);
  });
});
