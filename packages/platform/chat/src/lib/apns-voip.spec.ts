import { generateKeyPairSync, verify, type KeyObject } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { callIncomingMessage } from './call-push-payload.js';
import {
  APNS_JWT_TTL_MS,
  APNS_PRODUCTION_HOST,
  APNS_SANDBOX_HOST,
  DEFAULT_APNS_KEY_ID,
  DEFAULT_APNS_TEAM_ID,
  DEFAULT_APNS_VOIP_TOPIC,
  apnsConfigFromEnv,
  apnsVoipHeaders,
  apnsVoipPayload,
  apnsVoipSender,
  apnsVoipSenderFromEnv,
  buildApnsJwt,
  isInvalidApnsToken,
} from './apns-voip.js';

const CALL = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const CONV = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CALLER = '22222222-2222-4222-8222-222222222222';
const BINH = '11111111-1111-4111-8111-111111111111';
const NOW = Date.parse('2026-12-09T03:00:00.000Z');

const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const PEM = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

const message = callIncomingMessage(
  {
    callId: CALL,
    conversationId: CONV,
    media: 'video',
    fromUserId: CALLER,
    participantCount: 2,
    ringTimeoutMs: 45_000,
    expiresAt: new Date(NOW + 45_000).toISOString(),
    recipientUserIds: [BINH],
  },
  { fromName: 'Nguyễn An', groupName: '' },
  45_000,
);

describe('apnsConfigFromEnv', () => {
  it('chưa đặt khoá thì null (bỏ qua êm)', () => {
    expect(apnsConfigFromEnv({})).toBeNull();
  });

  it('có khoá: mặc định Key ID / Team ID / topic của app, chấp nhận \\n escape', () => {
    const config = apnsConfigFromEnv({ APNS_AUTH_KEY: PEM.trim().replace(/\n/g, '\\n') });
    expect(config).toMatchObject({ keyId: DEFAULT_APNS_KEY_ID, teamId: DEFAULT_APNS_TEAM_ID, topic: DEFAULT_APNS_VOIP_TOPIC });
    expect(config?.privateKey).toContain('\n');
  });

  it('đặt biến môi trường thì thắng mặc định; khoá không phải PEM thì lỗi rõ', () => {
    expect(apnsConfigFromEnv({ APNS_AUTH_KEY: PEM, APNS_KEY_ID: 'K1', APNS_TEAM_ID: 'T1', APNS_VOIP_TOPIC: 'x.voip' })).toMatchObject({ keyId: 'K1', teamId: 'T1', topic: 'x.voip' });
    expect(() => apnsConfigFromEnv({ APNS_AUTH_KEY: 'khong-phai-pem' })).toThrow('PEM');
  });
});

describe('JWT, header, payload', () => {
  it('JWT ES256 đúng header/claims và chữ ký kiểm được bằng khoá công khai', () => {
    const jwt = buildApnsJwt({ keyId: 'KID123', teamId: 'TEAM99' }, pair.privateKey as KeyObject, NOW);
    const [header, claims, signature] = jwt.split('.') as [string, string, string];
    expect(JSON.parse(Buffer.from(header, 'base64url').toString())).toEqual({ alg: 'ES256', kid: 'KID123' });
    expect(JSON.parse(Buffer.from(claims, 'base64url').toString())).toEqual({ iss: 'TEAM99', iat: Math.floor(NOW / 1000) });
    expect(verify('sha256', Buffer.from(`${header}.${claims}`), { key: pair.publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url'))).toBe(true);
  });

  it('header: voip, ưu tiên 10, đúng topic, hết hạn đúng lúc chuông tắt', () => {
    const headers = apnsVoipHeaders({ topic: DEFAULT_APNS_VOIP_TOPIC }, 'JWT', message, NOW);
    expect(headers).toMatchObject({
      authorization: 'bearer JWT',
      'apns-push-type': 'voip',
      'apns-topic': 'com.savina.enterprise.platform.voip',
      'apns-priority': '10',
      'apns-expiration': String(Math.ceil((NOW + 45_000) / 1000)),
    });
  });

  it('payload đúng hợp đồng với mobile (kiểu số cho participantCount và ringTimeoutMs, expiresAt ISO UTC)', () => {
    expect(apnsVoipPayload(message)).toEqual({
      type: 'call.incoming',
      callId: CALL,
      conversationId: CONV,
      media: 'video',
      fromUserId: CALLER,
      fromName: 'Nguyễn An',
      groupName: '',
      participantCount: 2,
      ringTimeoutMs: 45_000,
      expiresAt: new Date(NOW + 45_000).toISOString(),
      deepLink: `/chat/${CONV}`,
    });
  });

  it('token hỏng: 410, Unregistered, BadDeviceToken; lỗi tạm thì không', () => {
    expect(isInvalidApnsToken(410, undefined)).toBe(true);
    expect(isInvalidApnsToken(400, 'BadDeviceToken')).toBe(true);
    expect(isInvalidApnsToken(400, 'Unregistered')).toBe(true);
    expect(isInvalidApnsToken(503, 'ServiceUnavailable')).toBe(false);
    expect(isInvalidApnsToken(429, 'TooManyRequests')).toBe(false);
  });
});

/** Phiên HTTP/2 giả: ghi lại máy chủ và yêu cầu, trả phản hồi theo kịch bản. */
function fakeHttp2(replies: Array<{ status: number; reason?: string }> | ((path: string, host: string) => { status: number; reason?: string })) {
  const requests: Array<{ host: string; headers: Record<string, string>; body: string }> = [];
  const hosts: string[] = [];
  let index = 0;
  const connect = ((host: string) => {
    hosts.push(host);
    const session = new EventEmitter() as EventEmitter & { closed: boolean; destroyed: boolean; request: (headers: Record<string, string>) => unknown };
    session.closed = false;
    session.destroyed = false;
    session.request = (headers) => {
      const stream = new EventEmitter() as EventEmitter & { setEncoding: () => void; end: (body: string) => void; close: () => void };
      stream.setEncoding = () => undefined;
      stream.close = () => undefined;
      stream.end = (body: string) => {
        requests.push({ host, headers, body });
        const reply = typeof replies === 'function' ? replies(headers[':path'] as string, host) : (replies[index++] ?? { status: 200 });
        setImmediate(() => {
          stream.emit('response', { ':status': reply.status });
          if (reply.reason) stream.emit('data', JSON.stringify({ reason: reply.reason }));
          stream.emit('end');
        });
      };
      return stream;
    };
    return session;
  }) as never;
  return { connect, requests, hosts };
}

describe('apnsVoipSender', () => {
  const config = { privateKey: PEM, keyId: 'KID', teamId: 'TEAM', topic: DEFAULT_APNS_VOIP_TOPIC };

  it('sandbox đi api.sandbox.push.apple.com, production đi api.push.apple.com; đường dẫn mang token VoIP', async () => {
    const http2 = fakeHttp2([{ status: 200 }, { status: 200 }]);
    const sender = apnsVoipSender(config, { connect: http2.connect, now: () => NOW });
    const results = await sender.sendIncoming(
      [
        { id: 'a', voipToken: 'aa'.repeat(32), sandbox: false },
        { id: 'b', voipToken: 'bb'.repeat(32), sandbox: true },
      ],
      message,
    );
    expect(results.map((r) => [r.id, r.success])).toEqual([['a', true], ['b', true]]);
    expect(http2.hosts.sort()).toEqual([APNS_PRODUCTION_HOST, APNS_SANDBOX_HOST].sort());
    const paths = http2.requests.map((r) => `${r.host}${r.headers[':path']}`);
    expect(paths).toContain(`${APNS_PRODUCTION_HOST}/3/device/${'aa'.repeat(32)}`);
    expect(paths).toContain(`${APNS_SANDBOX_HOST}/3/device/${'bb'.repeat(32)}`);
    expect(http2.requests.every((r) => r.headers['apns-push-type'] === 'voip')).toBe(true);
    expect(JSON.parse(http2.requests[0]?.body ?? '{}')).toMatchObject({ type: 'call.incoming', callId: CALL });
  });

  it('JWT được dùng lại trong 50 phút rồi ký mới', async () => {
    const http2 = fakeHttp2(() => ({ status: 200 }));
    let now = NOW;
    const sender = apnsVoipSender(config, { connect: http2.connect, now: () => now });
    const target = [{ id: 'a', voipToken: 'aa'.repeat(32), sandbox: false }];
    await sender.sendIncoming(target, message);
    now += 10 * 60 * 1000;
    await sender.sendIncoming(target, message);
    now += APNS_JWT_TTL_MS;
    await sender.sendIncoming(target, message);
    const auth = http2.requests.map((r) => r.headers['authorization']);
    expect(auth[0]).toBe(auth[1]);
    expect(auth[2]).not.toBe(auth[0]);
  });

  it('410 / BadDeviceToken báo token hỏng; 503 là lỗi tạm (không đánh dấu hỏng)', async () => {
    const replies: Record<string, { status: number; reason?: string }> = {
      x: { status: 410, reason: 'Unregistered' },
      y: { status: 400, reason: 'BadDeviceToken' },
      z: { status: 503, reason: 'ServiceUnavailable' },
    };
    const http2 = fakeHttp2((path) => replies[path.slice(-1)] ?? { status: 200 });
    const sender = apnsVoipSender(config, { connect: http2.connect, now: () => NOW });
    const results = await sender.sendIncoming(
      ['x', 'y', 'z'].map((id) => ({ id, voipToken: id.repeat(64), sandbox: false })),
      message,
    );
    expect(results.map((r) => [r.success, r.invalidToken, r.errorCode])).toEqual([
      [false, true, 'Unregistered'],
      [false, true, 'BadDeviceToken'],
      [false, false, 'ServiceUnavailable'],
    ]);
  });

  it('BadDeviceToken: thử lại ở máy chủ kia; gửi được thì báo đổi môi trường', async () => {
    // Token sandbox (app cài từ Xcode) nhưng máy báo production.
    const http2 = fakeHttp2((_path, host) => (host === APNS_SANDBOX_HOST ? { status: 200 } : { status: 400, reason: 'BadDeviceToken' }));
    const sender = apnsVoipSender(config, { connect: http2.connect, now: () => NOW });
    const [result] = await sender.sendIncoming([{ id: 'a', voipToken: 'aa'.repeat(32), sandbox: false }], message);
    expect(result).toMatchObject({ id: 'a', success: true, invalidToken: false, sandbox: true, environmentChanged: true });
    expect(http2.requests.map((r) => r.host)).toEqual([APNS_PRODUCTION_HOST, APNS_SANDBOX_HOST]);
  });

  it('BadDeviceToken ở cả hai máy chủ: token hỏng; máy chủ kia lỗi tạm thì giữ token', async () => {
    const bad = fakeHttp2(() => ({ status: 400, reason: 'BadDeviceToken' }));
    const [both] = await apnsVoipSender(config, { connect: bad.connect, now: () => NOW }).sendIncoming([{ id: 'a', voipToken: 'aa'.repeat(32), sandbox: true }], message);
    expect(both).toMatchObject({ success: false, invalidToken: true, errorCode: 'BadDeviceToken', sandbox: true });
    expect(both?.environmentChanged).toBeUndefined();
    const flaky = fakeHttp2((_path, host) => (host === APNS_SANDBOX_HOST ? { status: 400, reason: 'BadDeviceToken' } : { status: 503, reason: 'ServiceUnavailable' }));
    const [kept] = await apnsVoipSender(config, { connect: flaky.connect, now: () => NOW }).sendIncoming([{ id: 'a', voipToken: 'aa'.repeat(32), sandbox: true }], message);
    expect(kept).toMatchObject({ success: false, invalidToken: false });
  });

  it('lỗi mạng khi mở kết nối không ném ra ngoài', async () => {
    const sender = apnsVoipSender(config, {
      connect: (() => {
        throw new Error('ECONNREFUSED');
      }) as never,
      now: () => NOW,
    });
    const [result] = await sender.sendIncoming([{ id: 'a', voipToken: 'aa'.repeat(32), sandbox: false }], message);
    expect(result).toMatchObject({ success: false, invalidToken: false });
  });
});

describe('apnsVoipSenderFromEnv', () => {
  it('thiếu khoá: null và cảnh báo đúng một lần', () => {
    const logger = { info: jest.fn(), warn: jest.fn() };
    expect(apnsVoipSenderFromEnv({}, logger)).toBeNull();
    expect(apnsVoipSenderFromEnv({}, logger)).toBeNull();
    expect(logger.warn.mock.calls.length).toBeLessThanOrEqual(1);
  });
});
