import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import type { Request } from 'express';
import { AccessToken } from 'livekit-server-sdk';
import { RealtimeLiveKitWebhookController } from './realtime-livekit-webhook.controller';
import type { RealtimeCalls } from './realtime-calls';

/**
 * Webhook LiveKit: chỉ nhận khi chữ ký đúng (JWT ký bằng API secret + băm sha256 của THÂN GỐC), đọc thân gốc chưa parse (`application/webhook+json`), chuyển
 * sự kiện phòng sang `RealtimeCalls.mediaEvent`. Sai chữ ký / thân bị sửa / thân đã bị parse thì 401; chưa cấu hình LiveKit thì 404.
 */

const KEY = 'khoa-api';
const SECRET = 'bi-mat-rat-dai-de-ky-hmac-256-bit-xxxxxxxx';
const ENV = { LIVEKIT_URL: 'wss://call.example.vn', LIVEKIT_API_KEY: KEY, LIVEKIT_API_SECRET: SECRET };
const ROOM = 'ep-tenant-1-11111111-1111-4111-8111-111111111111';
const BINH = 'aaaaaaaa-0000-4000-8000-000000000002';

async function sign(body: string, secret = SECRET): Promise<string> {
  const token = new AccessToken(KEY, secret, { ttl: '5m' });
  token.sha256 = createHash('sha256').update(body).digest('base64');
  return token.toJwt();
}

function request(body: string, headers: Record<string, string>, parsed?: unknown): Request {
  return Object.assign(Readable.from([Buffer.from(body, 'utf8')]), { headers, ...(parsed === undefined ? {} : { body: parsed }) }) as unknown as Request;
}

function setup() {
  const mediaEvent = jest.fn(async () => undefined);
  const lifecycle = jest.fn();
  const emitted: unknown[] = [];
  const controller = new RealtimeLiveKitWebhookController(
    { mediaEvent, lifecycle } as unknown as RealtimeCalls,
    { callEmitter: () => ({ user: async (event: unknown) => void emitted.push(event) }) } as never,
  );
  return { controller, mediaEvent, lifecycle };
}

describe('RealtimeLiveKitWebhookController', () => {
  const saved = { ...process.env };
  beforeEach(() => Object.assign(process.env, ENV));
  afterEach(() => {
    process.env = { ...saved };
  });

  const joined = JSON.stringify({ event: 'participant_joined', id: 'EV_1', room: { name: ROOM }, participant: { identity: BINH, state: 'ACTIVE' }, createdAt: '1766365200' });

  it('chữ ký đúng: chuyển sự kiện phòng (người vào) sang RealtimeCalls; nhận cả tiêu đề có tiền tố Bearer', async () => {
    const s = setup();
    const token = await sign(joined);
    await expect(s.controller.webhook(request(joined, { authorization: token, 'content-type': 'application/webhook+json' }))).resolves.toEqual({ ok: true });
    expect(s.mediaEvent).toHaveBeenCalledWith({ kind: 'participant_joined', roomName: ROOM, identity: BINH, id: 'EV_1' }, expect.anything());
    await s.controller.webhook(request(joined, { authorization: `Bearer ${token}` }));
    expect(s.mediaEvent).toHaveBeenCalledTimes(2);
  });

  it('thân bị sửa, ký bằng khoá khác, thiếu chữ ký, thân đã bị parse: 401, không đụng cuộc gọi; ghi nhật ký tối đa một lần mỗi phút', async () => {
    const s = setup();
    const token = await sign(joined);
    const tampered = joined.replace(BINH, 'aaaaaaaa-0000-4000-8000-000000000003');
    await expect(s.controller.webhook(request(tampered, { authorization: token }))).rejects.toMatchObject({ status: 401 });
    await expect(s.controller.webhook(request(joined, { authorization: await sign(joined, 'khoa-khac-cung-dai-de-ky-hmac-256-bit-yyyyy') }))).rejects.toMatchObject({ status: 401 });
    await expect(s.controller.webhook(request(joined, {}))).rejects.toMatchObject({ status: 401 });
    // Nest đã parse thân thành đối tượng (ai đó gửi `application/json`): không còn thân gốc để kiểm băm.
    await expect(s.controller.webhook(request(joined, { authorization: token }, JSON.parse(joined)))).rejects.toMatchObject({ status: 401 });
    expect(s.mediaEvent).not.toHaveBeenCalled();
    expect(s.lifecycle).toHaveBeenCalledTimes(1);
    expect(s.lifecycle).toHaveBeenCalledWith('call.webhook_rejected', expect.objectContaining({ reason: expect.any(String) }));
  });

  it('sự kiện không dùng (egress...) thì trả ok mà không làm gì; chưa cấu hình LiveKit thì 404', async () => {
    const s = setup();
    const egress = JSON.stringify({ event: 'egress_started', room: { name: ROOM } });
    await expect(s.controller.webhook(request(egress, { authorization: await sign(egress) }))).resolves.toEqual({ ok: true });
    expect(s.mediaEvent).not.toHaveBeenCalled();
    Object.assign(process.env, { LIVEKIT_URL: '', LIVEKIT_API_KEY: '', LIVEKIT_API_SECRET: '' });
    await expect(s.controller.webhook(request(joined, { authorization: await sign(joined) }))).rejects.toMatchObject({ status: 404 });
  });

  it('thân quá lớn: 413', async () => {
    const s = setup();
    const huge = JSON.stringify({ event: 'room_started', room: { name: ROOM }, pad: 'x'.repeat(70 * 1024) });
    await expect(s.controller.webhook(request(huge, { authorization: await sign(huge) }))).rejects.toMatchObject({ status: 413 });
  });
});
