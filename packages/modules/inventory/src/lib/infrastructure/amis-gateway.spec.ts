import { AmisApiError } from '../domain/amis.js';
import { HttpAmisGateway } from './amis-gateway.js';

const APP = { clientId: 'client-id-giả', baseUrl: 'https://misa.example/apis' };

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function setup(responses: Response[]) {
  let now = Date.parse('2026-12-28T00:00:00Z');
  const calls: { url: string; init: RequestInit }[] = [];
  const sleeps: number[] = [];
  const fetcher = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const next = responses.shift();
    if (!next) throw new Error('hết phản hồi giả');
    return next;
  }) as unknown as typeof fetch;
  const gateway = new HttpAmisGateway(fetcher, async (ms) => {
    sleeps.push(ms);
    now += ms;
  }, () => now, 0);
  return { gateway, calls, sleeps, advance: (ms: number) => (now += ms) };
}

describe('HttpAmisGateway', () => {
  it('gửi ClientID ở mọi lời gọi, token ở lời gọi nghiệp vụ; lấy token từ Data', async () => {
    const { gateway, calls } = setup([json({ Success: true, Data: { access_token: 'tok' } }), json({ Success: true, Data: [] })]);
    const token = await gateway.token(APP, 'ma-ket-noi', 'posotec');
    expect(token.token).toBe('tok');
    await gateway.call(APP, 'tok', '/amiskt/v1/get_dictionary', { data_type: 3 });
    expect(calls[0].url).toBe('https://misa.example/apis/amiskt/v1/token');
    expect((calls[0].init.headers as Record<string, string>).ClientID).toBe('client-id-giả');
    expect((calls[0].init.headers as Record<string, string>)['X-MISA-AccessToken']).toBeUndefined();
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ access_code: 'ma-ket-noi', org_company_code: 'posotec' });
    expect((calls[1].init.headers as Record<string, string>)['X-MISA-AccessToken']).toBe('tok');
  });

  it('TooManyRequests: chờ tới RetryAt rồi gọi lại một lần', async () => {
    const { gateway, calls, sleeps } = setup([
      json({ Success: false, ErrorCode: 'TooManyRequests', RetryAt: '2026-12-28T00:00:30Z' }),
      json({ Success: true, Data: [] }),
    ]);
    await expect(gateway.call(APP, 'tok', '/x', {})).resolves.toMatchObject({ success: true });
    expect(calls).toHaveLength(2);
    expect(sleeps.some((ms) => ms >= 30_000)).toBe(true);
  });

  it('KeyBlocked: ghi nhận giờ mở khoá và từ chối mọi lời gọi sau đó mà không gọi MISA (Client ID dùng chung)', async () => {
    const { gateway, calls, advance } = setup([json({ Success: false, ErrorCode: 'KeyBlocked', UnblockAt: '2026-12-28T00:10:00Z' }, 403), json({ Success: true, Data: [] })]);
    await expect(gateway.call(APP, 'tok', '/x', {})).rejects.toMatchObject({ code: 'KeyBlocked' });
    expect(gateway.blockedUntil()?.toISOString()).toBe('2026-12-28T00:10:00.000Z');
    await expect(gateway.call(APP, 'tok', '/x', {})).rejects.toBeInstanceOf(AmisApiError);
    expect(calls).toHaveLength(1);
    advance(11 * 60_000);
    expect(gateway.blockedUntil()).toBeUndefined();
    await expect(gateway.call(APP, 'tok', '/x', {})).resolves.toMatchObject({ success: true });
  });

  it('lỗi MISA, lỗi mạng, phản hồi không phải JSON đều thành AmisApiError có mã', async () => {
    const network = new HttpAmisGateway((async () => { throw new TypeError('fetch failed'); }) as unknown as typeof fetch, async () => undefined, () => 0, 0);
    await expect(network.call(APP, 't', '/x', {})).rejects.toMatchObject({ code: 'AMIS_NETWORK' });
    const { gateway } = setup([json({ Success: false, ErrorCode: 'InvalidAccessToken' }, 401), new Response('<html>', { status: 502 })]);
    await expect(gateway.call(APP, 't', '/x', {})).rejects.toMatchObject({ code: 'InvalidAccessToken', isTokenError: true });
    await expect(gateway.call(APP, 't', '/x', {})).rejects.toMatchObject({ code: 'HTTP_502' });
  });
});
