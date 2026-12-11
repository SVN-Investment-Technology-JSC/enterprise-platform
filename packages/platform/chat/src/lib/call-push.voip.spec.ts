import type { CallPushCancelledPayload, CallPushIncomingPayload } from '@enterprise-platform/contracts-realtime';
import type { ApnsSendResult, ApnsVoipSender } from './apns-voip.js';
import { FcmPushDispatcher, type FcmMulticastSender } from './fcm-dispatcher.js';

const CALLER = '22222222-2222-4222-8222-222222222222';
const BINH = '11111111-1111-4111-8111-111111111111';
const CALL = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const CONV = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const NOW = Date.parse('2026-12-09T03:00:00.000Z');

const incoming = (): CallPushIncomingPayload => ({
  callId: CALL,
  conversationId: CONV,
  media: 'audio',
  fromUserId: CALLER,
  participantCount: 2,
  ringTimeoutMs: 45_000,
  expiresAt: new Date(NOW + 40_000).toISOString(),
  recipientUserIds: [BINH],
});
const cancelled = (): CallPushCancelledPayload => ({ callId: CALL, reason: 'accepted', handledBy: 'self', recipientUserIds: [BINH] });

interface Row {
  id: string;
  user_id: string;
  token: string;
  platform: 'ios' | 'android';
  voip_token?: string | null;
  apns_sandbox?: boolean;
}

const IOS_VOIP: Row = { id: 'ios-voip', user_id: BINH, token: 'fcm_ios_token_with_voip_00001', platform: 'ios', voip_token: 'ab'.repeat(32), apns_sandbox: true };
const IOS_PLAIN: Row = { id: 'ios-plain', user_id: BINH, token: 'fcm_ios_token_no_voip_000001', platform: 'ios' };
const ANDROID: Row = { id: 'android', user_id: BINH, token: 'fcm_android_token_0000000001', platform: 'android' };

function makeDb(rows: Row[]) {
  const queries: Array<{ sql: string; params: unknown[] | undefined }> = [];
  const db = {
    query: jest.fn(async (sql: string, params?: unknown[]) => {
      queries.push({ sql: sql.trim(), params });
      if (sql.includes('to_regclass')) return { rows: [{ relation: 'core_schema.fcm_device_tokens' }] };
      if (sql.includes('FROM core_schema.fcm_device_tokens t')) return { rows };
      if (sql.includes('SELECT full_name FROM core_schema.users')) return { rows: [{ full_name: 'Nguyễn An' }] };
      if (sql.includes('FROM chat_schema.conversations')) return { rows: [{ kind: 'direct', title: null }] };
      return { rows: [], rowCount: 1 };
    }),
  };
  return { db, queries };
}

const fcmSender = () => {
  const sender: FcmMulticastSender = {
    sendEachForMulticast: jest.fn(async (tokens) => tokens.map(() => ({ success: true }))),
    sendCallEachForMulticast: jest.fn(async (tokens) => tokens.map(() => ({ success: true }))),
  };
  return sender;
};

const voipSender = (result: (id: string) => Partial<ApnsSendResult> = () => ({})) => {
  const sender: ApnsVoipSender = {
    sendIncoming: jest.fn(async (targets) =>
      targets.map((target) => ({ id: target.id, success: true, invalidToken: false, ...result(target.id) })),
    ),
  };
  return sender;
};

const quiet = { info: jest.fn(), warn: jest.fn() };
const options = (voip: ApnsVoipSender | null, logger: Pick<Console, 'info' | 'warn'> = quiet) => ({ callPushEnabled: true, now: () => NOW, voip, logger });

describe('FcmPushDispatcher: cuộc gọi đến qua APNs VoIP khi app iPhone tắt hẳn', () => {
  it('iPhone có token VoIP: đi APNs VoIP (đúng sandbox), KHÔNG gửi thêm gói alert của FCM cho máy đó; Android vẫn data-only FCM', async () => {
    const { db } = makeDb([IOS_VOIP, ANDROID]);
    const fcm = fcmSender();
    const voip = voipSender();
    const outcome = await new FcmPushDispatcher(fcm, options(voip)).handleCallIncoming(db as never, incoming());
    expect(voip.sendIncoming).toHaveBeenCalledTimes(1);
    const [targets, message] = jest.mocked(voip.sendIncoming).mock.calls[0] as unknown as [Array<{ id: string; voipToken: string; sandbox: boolean }>, { callId: string }];
    expect(targets).toEqual([{ id: 'ios-voip', voipToken: 'ab'.repeat(32), sandbox: true }]);
    expect(message.callId).toBe(CALL);
    expect(jest.mocked(fcm.sendCallEachForMulticast!).mock.calls[0]?.[0]).toEqual([ANDROID.token]);
    expect(outcome.sent).toBe(2);
  });

  it('iPhone không có token VoIP (app cũ): vẫn đi gói alert của FCM như trước, không gọi APNs', async () => {
    const { db } = makeDb([IOS_PLAIN]);
    const fcm = fcmSender();
    const voip = voipSender();
    await new FcmPushDispatcher(fcm, options(voip)).handleCallIncoming(db as never, incoming());
    expect(voip.sendIncoming).not.toHaveBeenCalled();
    expect(jest.mocked(fcm.sendCallEachForMulticast!).mock.calls[0]?.[0]).toEqual([IOS_PLAIN.token]);
  });

  it('chưa cấu hình khoá APNs (voip = null): mọi iPhone đi FCM như trước', async () => {
    const { db } = makeDb([IOS_VOIP]);
    const fcm = fcmSender();
    await new FcmPushDispatcher(fcm, options(null)).handleCallIncoming(db as never, incoming());
    expect(jest.mocked(fcm.sendCallEachForMulticast!).mock.calls[0]?.[0]).toEqual([IOS_VOIP.token]);
  });

  it('APNs lỗi tạm: máy đó rơi về FCM để cuộc gọi vẫn tới', async () => {
    const { db } = makeDb([IOS_VOIP]);
    const fcm = fcmSender();
    const voip = voipSender(() => ({ success: false, errorCode: 'timeout' }));
    await new FcmPushDispatcher(fcm, options(voip)).handleCallIncoming(db as never, incoming());
    expect(jest.mocked(fcm.sendCallEachForMulticast!).mock.calls[0]?.[0]).toEqual([IOS_VOIP.token]);
  });

  it('APNs báo token hỏng: bỏ token VoIP (giữ token FCM) và rơi về FCM', async () => {
    const { db, queries } = makeDb([IOS_VOIP]);
    const fcm = fcmSender();
    const voip = voipSender(() => ({ success: false, errorCode: 'Unregistered', invalidToken: true }));
    await new FcmPushDispatcher(fcm, options(voip)).handleCallIncoming(db as never, incoming());
    expect(queries.some((q) => q.sql.includes('SET voip_token = NULL') && JSON.stringify(q.params).includes('ios-voip'))).toBe(true);
    expect(jest.mocked(fcm.sendCallEachForMulticast!).mock.calls[0]?.[0]).toEqual([IOS_VOIP.token]);
  });

  it('token gửi được ở môi trường kia (app cài từ Xcode): lưu lại apns_sandbox, không gửi FCM, ghi log từng máy', async () => {
    const { db, queries } = makeDb([{ ...IOS_VOIP, apns_sandbox: false }]);
    const fcm = fcmSender();
    const logger = { info: jest.fn(), warn: jest.fn() };
    const voip = voipSender(() => ({ sandbox: true, environmentChanged: true }));
    await new FcmPushDispatcher(fcm, options(voip, logger)).handleCallIncoming(db as never, incoming());
    const update = queries.find((q) => q.sql.includes('SET apns_sandbox = $2'));
    expect(update?.params).toEqual([['ios-voip'], true]);
    expect(fcm.sendCallEachForMulticast).not.toHaveBeenCalled();
    expect(String(logger.info.mock.calls[0]?.[0])).toContain('ios-voip: OK (sandbox, đã đổi môi trường)');
  });

  it('APNs lỗi: ghi log lý do để dò', async () => {
    const { db } = makeDb([IOS_VOIP]);
    const logger = { info: jest.fn(), warn: jest.fn() };
    const voip = voipSender(() => ({ success: false, errorCode: 'BadDeviceToken', invalidToken: true, sandbox: true }));
    await new FcmPushDispatcher(fcmSender(), options(voip, logger)).handleCallIncoming(db as never, incoming());
    expect(String(logger.warn.mock.calls[0]?.[0])).toContain('lỗi BadDeviceToken (sandbox), bỏ token VoIP');
  });

  it('không có bộ gửi FCM nhưng có APNs: iPhone vẫn đổ chuông', async () => {
    const { db } = makeDb([IOS_VOIP]);
    const voip = voipSender();
    const outcome = await new FcmPushDispatcher(null, options(voip)).handleCallIncoming(db as never, incoming());
    expect(voip.sendIncoming).toHaveBeenCalledTimes(1);
    expect(outcome.sent).toBe(1);
  });

  it('call.cancelled TUYỆT ĐỐI không đi APNs VoIP: chỉ FCM (gói nền)', async () => {
    const { db } = makeDb([IOS_VOIP, ANDROID]);
    const fcm = fcmSender();
    const voip = voipSender();
    await new FcmPushDispatcher(fcm, options(voip)).handleCallCancelled(db as never, cancelled());
    expect(voip.sendIncoming).not.toHaveBeenCalled();
    expect(jest.mocked(fcm.sendCallEachForMulticast!).mock.calls[0]?.[0]).toEqual([IOS_VOIP.token, ANDROID.token]);
  });

  it('quá hạn chuông: không gửi gì (cả APNs lẫn FCM)', async () => {
    const { db } = makeDb([IOS_VOIP, ANDROID]);
    const fcm = fcmSender();
    const voip = voipSender();
    const late = { ...incoming(), expiresAt: new Date(NOW - 1_000).toISOString() };
    await new FcmPushDispatcher(fcm, options(voip)).handleCallIncoming(db as never, late);
    expect(voip.sendIncoming).not.toHaveBeenCalled();
    expect(fcm.sendCallEachForMulticast).not.toHaveBeenCalled();
  });
});
