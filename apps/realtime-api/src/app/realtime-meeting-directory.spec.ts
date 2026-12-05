import { HttpMeetingDirectoryClient } from './realtime-meeting-directory';

const ID = 'bbbbbbbb-0000-4000-8000-000000000001';
const OWNER = 'AAAAAAAA-0000-4000-8000-000000000001';

function client(response: { ok: boolean; status: number; body?: unknown } | Error) {
  const calls: { url: string; cookie?: string }[] = [];
  const fetcher = async (url: string, init?: { headers?: Record<string, string> }) => {
    calls.push({ url, cookie: init?.headers?.['cookie'] });
    if (response instanceof Error) throw response;
    return { ok: response.ok, status: response.status, json: async () => response.body };
  };
  return { calls, directory: new HttpMeetingDirectoryClient('http://core:3333/', fetcher) };
}

describe('HttpMeetingDirectoryClient', () => {
  it('hỏi core bằng đúng cookie phiên của người vào và trả thông tin cuộc họp', async () => {
    const { calls, directory } = client({ ok: true, status: 200, body: { id: ID, title: 'Họp', createdBy: OWNER, code: 'x' } });
    const result = await directory.lookup('theme=dark; ep_access=abc; ep_refresh=zzz', 'k3m9x2tq7d4h');
    expect(calls).toEqual([{ url: 'http://core:3333/api/platform/v1/meetings/by-code/k3m9x2tq7d4h', cookie: 'ep_access=abc' }]);
    expect(result).toEqual({ ok: true, meeting: { id: ID, code: 'k3m9x2tq7d4h', title: 'Họp', createdBy: OWNER.toLowerCase() } });
  });

  it('không có cookie đăng nhập, 404/401/403: not_found; 429: rate_limited; lỗi khác hoặc phản hồi sai dạng: unavailable', async () => {
    expect(await client({ ok: true, status: 200 }).directory.lookup(undefined, 'k3m9x2tq7d4h')).toEqual({ ok: false, reason: 'not_found' });
    for (const status of [404, 401, 403]) {
      expect(await client({ ok: false, status }).directory.lookup('ep_access=a', 'k3m9x2tq7d4h')).toEqual({ ok: false, reason: 'not_found' });
    }
    expect(await client({ ok: false, status: 429 }).directory.lookup('ep_access=a', 'k3m9x2tq7d4h')).toEqual({ ok: false, reason: 'rate_limited' });
    expect(await client({ ok: false, status: 503 }).directory.lookup('ep_access=a', 'k3m9x2tq7d4h')).toEqual({ ok: false, reason: 'unavailable' });
    expect(await client({ ok: true, status: 200, body: { id: 'x', title: 1 } }).directory.lookup('ep_access=a', 'k3m9x2tq7d4h')).toEqual({ ok: false, reason: 'unavailable' });
    await expect(client(new Error('timeout')).directory.lookup('ep_access=a', 'k3m9x2tq7d4h')).rejects.toThrow('timeout');
  });
});
