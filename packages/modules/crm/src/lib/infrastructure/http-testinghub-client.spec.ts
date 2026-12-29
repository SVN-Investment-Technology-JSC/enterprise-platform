import type { TestinghubVolumePayload } from '../domain/testinghub-volume.js';
import {
  HttpTestinghubClient,
  TestinghubRejectedError,
  TestinghubUnavailableError,
  parseVolumeDetail,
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
  it('danh mục loại thiết bị: tên có chữ; chưa có đường này hay danh mục trống thì rỗng; lỗi khác thì báo', async () => {
    const { calls, fetcher } = fakeFetch(200, { statusCode: 200, data: ['Máy cắt', ' ', 3, 'Dao cách ly'] });
    expect(await new HttpTestinghubClient(config, fetcher).deviceTypes()).toEqual(['Máy cắt', 'Dao cách ly']);
    expect(calls[0].url).toBe('https://testinghub.test/api/v1/integrations/erp/device-types');
    expect(await new HttpTestinghubClient(config, fakeFetch(404, {}).fetcher).deviceTypes()).toBeNull();
    expect(await new HttpTestinghubClient(config, fakeFetch(200, { data: [] }).fetcher).deviceTypes()).toBeNull();
    await expect(new HttpTestinghubClient(config, fakeFetch(502, {}).fetcher).deviceTypes()).rejects.toBeInstanceOf(TestinghubUnavailableError);
  });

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
        {
          volume_list_id: 9,
          root_volume_list_id: 8,
          version_no: 2,
          volume_status: 'draft',
          volume_code: null,
          external_ref: null,
          deleted: true,
          created_at: '2026-12-21T08:00:00.000Z',
        },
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
        { volumeListId: '7', rootVolumeListId: null, versionNo: 1, volumeStatus: 'confirmed', volumeCode: 'KL-7', externalRef: 'BG1', deleted: false, createdAt: null },
        {
          volumeListId: '9',
          rootVolumeListId: '8',
          versionNo: 2,
          volumeStatus: 'draft',
          volumeCode: null,
          externalRef: null,
          deleted: true,
          createdAt: '2026-12-21T08:00:00.000Z',
        },
      ],
    });
  });
});

describe('parseVolumeDetail', () => {
  it('phẳng cây Nhà máy › Cấp áp › Thiết bị: nhà máy là nút plant phía trên, cấp áp thực, số lượng thực của chỉ tiêu', () => {
    const detail = parseVolumeDetail({
      volume_list_id: 12,
      root_volume_list_id: 10,
      version_no: 2,
      volume_status: 'confirmed',
      volume_code: 'KL-12',
      external_ref: null,
      customer_name: ' Công ty A ',
      customer_address: null,
      scope_name: 'TBA 110 kV',
      received_date: '2026-12-20',
      volume_note: null,
      discount_percent: '5',
      created_by_email: 'NV1@Savina.vn',
      created_by_name: 'Nhân viên 1',
      nodes: [
        { volume_node_id: 1, parent_id: null, node_type: 'plant', node_name: 'TBA Hoà Khánh', indicators: [] },
        { volume_node_id: 2, parent_id: 1, node_type: 'voltage', node_name: '110 kV', voltage_kv: 110, indicators: [] },
        {
          volume_node_id: 3,
          parent_id: 2,
          node_type: 'device',
          node_name: 'MBA T1',
          device_type: 'Máy biến áp',
          effective_voltage_kv: 110,
          indicators: [
            { price_code: 'MBA-01', testing_category_name: 'Đo cách điện', quantity: null, effective_quantity: 2, unit_price: 900000 },
            { price_code: null, testing_category_name: 'Hạng mục riêng', quantity: 1, effective_quantity: 1, unit_price: null },
          ],
        },
      ],
    });
    expect(detail).toMatchObject({
      id: '12',
      rootId: '10',
      versionNo: 2,
      status: 'confirmed',
      customerName: 'Công ty A',
      discountPercent: 5,
      createdByEmail: 'nv1@savina.vn',
      devices: [
        {
          plantName: 'TBA Hoà Khánh',
          voltageKv: 110,
          deviceName: 'MBA T1',
          deviceType: 'Máy biến áp',
          indicators: [
            { priceCode: 'MBA-01', categoryName: 'Đo cách điện', quantity: 2, unitPrice: 900000 },
            { priceCode: null, categoryName: 'Hạng mục riêng', quantity: 1, unitPrice: null },
          ],
        },
      ],
    });
  });
});
