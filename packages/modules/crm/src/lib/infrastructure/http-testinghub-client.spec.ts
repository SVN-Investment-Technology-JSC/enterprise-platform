import type { TestinghubVolumePayload } from '../domain/testinghub-volume.js';
import {
  HttpTestinghubClient,
  TestinghubRejectedError,
  TestinghubUnavailableError,
  testinghubConfigFromEnv,
} from './http-testinghub-client.js';

const config = { baseUrl: 'https://testinghub.test/api/v1', token: 'thk_abc', tenantId: 'tenant-1' };
const payload = { external_ref: 'BG2600001', devices: [] } as unknown as TestinghubVolumePayload;

/** fetch giả trả đúng dạng thân của Testinghub: `{ statusCode, ...payload }` hoặc `{ statusCode, message }`. */
function fakeFetch(status: number, body: unknown) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetcher = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
  return { calls, fetcher };
}

describe('testinghubConfigFromEnv', () => {
  it('đủ ba biến mới bật; bỏ "/" cuối URL, tenant chữ thường', () => {
    expect(
      testinghubConfigFromEnv({ TESTINGHUB_API_URL: 'https://x/api/v1/', TESTINGHUB_API_TOKEN: ' thk_1 ', TESTINGHUB_TENANT_ID: 'ABC' }),
    ).toEqual({ baseUrl: 'https://x/api/v1', token: 'thk_1', tenantId: 'abc' });
    expect(testinghubConfigFromEnv({ TESTINGHUB_API_URL: 'https://x', TESTINGHUB_TENANT_ID: 'abc' })).toBeUndefined();
  });
});

describe('HttpTestinghubClient', () => {
  it('nhập phiếu: gửi Bearer token, đọc id và trạng thái phiếu, mới tạo hay đã có', async () => {
    const { calls, fetcher } = fakeFetch(201, { statusCode: 201, data: { volume_list_id: 42, volume_status: 'draft' }, created: true });
    const result = await new HttpTestinghubClient(config, fetcher).importVolumeList(payload);
    expect(result).toEqual({ created: true, volumeListId: '42', volumeStatus: 'draft' });
    expect(calls[0].url).toBe('https://testinghub.test/api/v1/integrations/erp/volume-lists');
    expect(calls[0].init.method).toBe('POST');
    expect((calls[0].init.headers as Record<string, string>)['authorization']).toBe('Bearer thk_abc');
    expect(JSON.parse(String(calls[0].init.body))).toMatchObject({ external_ref: 'BG2600001' });

    const again = fakeFetch(200, { statusCode: 200, data: { volume_list_id: 42, volume_status: 'confirmed' }, created: false });
    expect(await new HttpTestinghubClient(config, again.fetcher).importVolumeList(payload)).toEqual({
      created: false,
      volumeListId: '42',
      volumeStatus: 'confirmed',
    });
  });

  it('400 là Testinghub từ chối (giữ thông điệp); 403, 5xx, lỗi mạng là không gọi được', async () => {
    const rejected = fakeFetch(400, { statusCode: 400, message: 'ERR_VOLUME::INVALID_PRICE_CODE [X]' });
    await expect(new HttpTestinghubClient(config, rejected.fetcher).importVolumeList(payload)).rejects.toMatchObject({
      constructor: TestinghubRejectedError,
      status: 400,
      body: 'ERR_VOLUME::INVALID_PRICE_CODE [X]',
    });
    const forbidden = fakeFetch(403, { statusCode: 403, message: 'ERR_INTEGRATION::INVALID_TOKEN' });
    await expect(new HttpTestinghubClient(config, forbidden.fetcher).importVolumeList(payload)).rejects.toThrow(
      new TestinghubUnavailableError('Testinghub trả 403. ERR_INTEGRATION::INVALID_TOKEN'),
    );
    const down = (async () => {
      throw new Error('ECONNREFUSED');
    }) as unknown as typeof fetch;
    await expect(new HttpTestinghubClient(config, down).changes(null, 10)).rejects.toBeInstanceOf(TestinghubUnavailableError);
  });

  it('danh sách thay đổi: con trỏ, has_more và từng phiếu', async () => {
    const { calls, fetcher } = fakeFetch(200, {
      statusCode: 200,
      data: [
        { volume_list_id: 7, root_volume_list_id: null, version_no: 1, volume_status: 'confirmed', volume_code: 'KL-7', external_ref: 'BG1', deleted: false },
        { volume_list_id: 9, root_volume_list_id: 8, version_no: 2, volume_status: 'draft', volume_code: null, external_ref: null, deleted: true },
      ],
      cursor: '123:9',
      has_more: true,
    });
    const page = await new HttpTestinghubClient(config, fetcher).changes('120:0', 200);
    expect(calls[0].url).toBe('https://testinghub.test/api/v1/integrations/erp/changes?limit=200&after=120%3A0');
    expect(page).toEqual({
      cursor: '123:9',
      hasMore: true,
      items: [
        { volumeListId: '7', rootVolumeListId: null, versionNo: 1, volumeStatus: 'confirmed', volumeCode: 'KL-7', externalRef: 'BG1', deleted: false },
        { volumeListId: '9', rootVolumeListId: '8', versionNo: 2, volumeStatus: 'draft', volumeCode: null, externalRef: null, deleted: true },
      ],
    });
  });
});
