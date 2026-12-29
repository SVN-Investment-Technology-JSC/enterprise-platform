import { randomUUID } from 'node:crypto';
import type { ApnsVoipSender, ApnsVoipTarget, FcmCallMessagePayload } from '@enterprise-platform/platform-chat/push';
import { ConnectCallPushDispatcher, type ConnectCallPushDb } from './connect-call-push';
import { bridgeSessionSql, isBridgeSession, releaseDeviceTokens } from './connect-store';

/**
 * Máy đăng ký qua CẦU NỐI tài khoản ERP (máy đang ở phiên nhân viên) không bao giờ nhận VoIP: iOS bắt hiện CallKit khi nhận VoIP nên máy sẽ loé màn nghe máy mà
 * không vào được cuộc. Và khi máy đó đăng ký qua cầu nối, mọi dòng thiết bị khác cùng token đẩy / token VoIP trong doanh nghiệp bị tắt.
 * (Kiểm bằng DB giả: không chạy được kiểm thử tích hợp khi cổng 5432 cục bộ là đường hầm tới DB thật.)
 */

const CUSTOMER = randomUUID();

function fakeDb(devices: Record<string, unknown>[]) {
  const queries: { text: string; values?: unknown[] }[] = [];
  const db: ConnectCallPushDb = {
    async query<R>(text: string, values?: unknown[]) {
      queries.push({ text, values });
      if (text.includes('to_regclass')) return { rows: [{ relation: 'connect_schema.customer_devices', column: true, source: true }] as R[] };
      if (text.includes('FROM connect_schema.customer_devices d')) return { rows: devices as R[] };
      return { rows: [] as R[], rowCount: 0 };
    },
  };
  return { db, queries };
}

describe('Đổ chuông khách: thiết bị của cầu nối tài khoản ERP', () => {
  it('iPhone đăng ký qua cầu nối có token VoIP: KHÔNG gửi VoIP, gửi FCM; iPhone thường vẫn chỉ VoIP', async () => {
    const voipToken = 'ab'.repeat(32);
    const bridgeVoip = 'cd'.repeat(32);
    const { db, queries } = fakeDb([
      { id: 'd-normal', kind: 'fcm', platform: 'ios', token: 'ios-normal-token-xxxxxxxxxxxx', keys: null, voip_token: voipToken, apns_sandbox: false, notify_prefs: null, bridge: false },
      { id: 'd-bridge', kind: 'fcm', platform: 'ios', token: 'ios-bridge-token-xxxxxxxxxxxx', keys: null, voip_token: bridgeVoip, apns_sandbox: false, notify_prefs: null, bridge: true },
    ]);
    const voipSent: string[] = [];
    const fcmSent: { tokens: readonly string[]; message: FcmCallMessagePayload }[] = [];
    const dispatcher = new ConnectCallPushDispatcher(
      null,
      {
        sendEachForMulticast: async () => [],
        sendCallEachForMulticast: async (tokens, message) => {
          fcmSent.push({ tokens, message });
          return tokens.map(() => ({ success: true }));
        },
      },
      { sendIncoming: async (targets: readonly ApnsVoipTarget[]) => targets.map((t) => (voipSent.push(t.voipToken), { id: t.id, success: true, sandbox: t.sandbox })) } as unknown as ApnsVoipSender,
      async () => ({ subject: 'mailto:x@y.z', publicKey: 'p', privateKey: 'k' }),
    );
    const outcome = await dispatcher.handleIncoming(db, {
      callId: randomUUID(),
      conversationId: randomUUID(),
      customerId: CUSTOMER,
      tenantCode: 'abc',
      businessName: 'ABC',
      media: 'audio',
      fromName: 'Sale',
      ringTimeoutMs: 45_000,
      expiresAt: new Date(Date.now() + 45_000).toISOString(),
    });
    expect(voipSent).toEqual([voipToken]);
    expect(fcmSent.map((sent) => sent.tokens)).toEqual([['ios-bridge-token-xxxxxxxxxxxx']]);
    expect(outcome).toEqual({ webpush: 0, fcm: 1, voip: 1 });
    // Biết phiên cầu nối bằng cột `source` của phiên (LEFT JOIN: thiết bị không còn phiên vẫn đổ chuông như cũ).
    const select = queries.find((q) => q.text.includes('FROM connect_schema.customer_devices d'));
    expect(select?.text).toContain('LEFT JOIN connect_schema.customer_sessions s ON s.id = d.session_id');
    expect(select?.text).toContain("s.source = 'erp'");
  });

  it('nhận phiên cầu nối: có cột source thì theo source = erp; DB cũ theo thiết bị "SVN ERP (<mã>)" không gắn phiên định danh', async () => {
    expect(bridgeSessionSql('s', true)).toBe("coalesce(s.source = 'erp', false)");
    expect(bridgeSessionSql('s', false)).toContain("s.user_agent LIKE 'SVN ERP (%'");
    const db = {
      query: jest.fn(async (text: string) => (text.includes('information_schema') ? { rows: [{ ready: true }] } : { rows: [{ bridge: true }] })),
    };
    await expect(isBridgeSession(db as never, 'sess-1')).resolves.toBe(true);
    expect(db.query.mock.calls[1]?.[0]).toContain("s.source = 'erp'");
  });

  it('tắt dòng cùng token đẩy hoặc cùng token VoIP ở mọi tài khoản (không lọc theo tài khoản)', async () => {
    const db = { query: jest.fn(async () => ({ rows: [], rowCount: 2 })) };
    await expect(releaseDeviceTokens(db as never, { kind: 'fcm', token: 'fcm-token', voipToken: 'ab'.repeat(32) })).resolves.toBe(2);
    const [text, values] = db.query.mock.calls[0] as unknown as [string, unknown[]];
    expect(text).toContain('SET disabled_at = now()');
    expect(text).toContain('(kind = $1 AND token = $2) OR ($3::text IS NOT NULL AND voip_token = $3::text)');
    expect(text).not.toContain('account_id');
    expect(values).toEqual(['fcm', 'fcm-token', 'ab'.repeat(32)]);
  });
});
