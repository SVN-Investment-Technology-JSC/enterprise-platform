import { HttpInventoryClient } from './http-inventory-client.js';

describe('HttpInventoryClient (giữ hàng, yêu cầu xuất qua API nội bộ của Kho)', () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
  });

  const reply = (status: number, body: unknown) => jest.fn().mockResolvedValue(new Response(JSON.stringify(body), { status }));

  it('giữ hàng: gửi khoá chống lặp, nguồn, hạn, từng dòng theo kho; đọc id, mã, trạng thái', async () => {
    const fetchMock = reply(200, { id: 'r-id', reservationCode: 'GH001', status: 'RESERVED', expiresAt: '2026-11-03T16:59:59.000Z' });
    global.fetch = fetchMock as unknown as typeof fetch;
    const client = new HttpInventoryClient('http://inv/api/inventory/', () => 'token');
    const reserved = await client.reserve('t1', {
      idempotencyKey: 'crm-order:o1',
      sourceType: 'crm_order',
      sourceId: 'o1',
      expiresAt: '2026-11-03T16:59:59.000Z',
      lines: [{ materialCode: 'CAP', warehouseCode: 'KHO-1', quantity: 10 }],
    });
    expect(reserved).toEqual({ reservationId: 'r-id', reservationCode: 'GH001', status: 'RESERVED', expiresAt: '2026-11-03T16:59:59.000Z' });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://inv/api/inventory/v1/internal/reservations');
    expect(init.headers).toMatchObject({ 'x-tenant-id': 't1', 'x-service-token': 'token' });
    expect(JSON.parse(init.body)).toEqual({
      idempotencyKey: 'crm-order:o1',
      sourceType: 'crm_order',
      sourceId: 'o1',
      expiresAt: '2026-11-03T16:59:59.000Z',
      items: [{ materialCode: 'CAP', warehouseCode: 'KHO-1', quantityReserved: 10 }],
    });
  });

  it('thiếu tồn: giữ mã, thông điệp và danh sách dòng thiếu của Kho (409)', async () => {
    global.fetch = reply(409, {
      code: 'RESERVATION_INSUFFICIENT_STOCK',
      message: 'Không đủ tồn khả dụng để giữ hàng.',
      shortages: [{ materialCode: 'CAP', warehouseCode: 'KHO-1', requested: 10, available: 5 }],
    }) as unknown as typeof fetch;
    const client = new HttpInventoryClient('http://inv', () => 'token');
    await expect(
      client.reserve('t1', { idempotencyKey: 'k', sourceType: 'crm_order', sourceId: 'o', expiresAt: 'x', lines: [] }),
    ).rejects.toMatchObject({ statusCode: 409, code: 'RESERVATION_INSUFFICIENT_STOCK', details: { shortages: [expect.objectContaining({ available: 5 })] } });
  });

  it('giữ hàng, yêu cầu xuất chờ 45 giây; lệnh khác giữ 10 giây', async () => {
    const timeout = jest.spyOn(AbortSignal, 'timeout');
    global.fetch = jest.fn(async () => new Response(JSON.stringify({ id: 'r', reservationCode: 'GH', documentId: 'd', documentCode: 'PX' }))) as unknown as typeof fetch;
    const client = new HttpInventoryClient('http://inv', () => 'token');
    await client.reserve('t1', { idempotencyKey: 'k', sourceType: 'crm_order', sourceId: 'o', expiresAt: 'x', lines: [] });
    await client.createIssueRequest('t1', { idempotencyKey: 'k', warehouseCode: 'KHO-1', sourceType: 'crm_delivery', sourceId: 'd', lines: [] });
    await client.release('t1', 'GH');
    expect(timeout.mock.calls).toEqual([[45_000], [45_000], [10_000]]);
    timeout.mockRestore();
  });

  it('lỗi hạ tầng, 5xx, thiếu token thành 503', async () => {
    global.fetch = reply(502, {}) as unknown as typeof fetch;
    await expect(new HttpInventoryClient('http://inv', () => 'token').release('t1', 'GH001')).rejects.toMatchObject({ statusCode: 503 });
    global.fetch = jest.fn().mockRejectedValue(new Error('ECONNREFUSED')) as unknown as typeof fetch;
    await expect(new HttpInventoryClient('http://inv', () => 'token').release('t1', 'GH001')).rejects.toMatchObject({ code: 'INVENTORY_UNAVAILABLE' });
    await expect(new HttpInventoryClient('http://inv', () => undefined).release('t1', 'GH001')).rejects.toMatchObject({ statusCode: 503 });
  });

  it('yêu cầu xuất: loại ISSUE_SALES, đọc id và mã chứng từ nháp', async () => {
    const fetchMock = reply(200, { documentId: 'd1', documentCode: 'PX001', docType: 'ISSUE_SALES', status: 'DRAFT' });
    global.fetch = fetchMock as unknown as typeof fetch;
    const result = await new HttpInventoryClient('http://inv', () => 'token').createIssueRequest('t1', {
      idempotencyKey: 'crm-delivery:d',
      warehouseCode: 'KHO-1',
      sourceType: 'crm_delivery',
      sourceId: 'd',
      lines: [{ materialCode: 'CAP', quantity: 4, reservationId: 'r-id' }],
    });
    expect(result).toEqual({ documentId: 'd1', documentCode: 'PX001', status: 'DRAFT' });
    expect(fetchMock.mock.calls[0][0]).toBe('http://inv/v1/internal/issue-requests');
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({ docType: 'ISSUE_SALES', sourceType: 'crm_delivery' });
  });

  it('huỷ yêu cầu xuất: gửi nguồn và người làm tới đúng chứng từ; Kho đã ghi sổ thì giữ mã lỗi 409 của Kho', async () => {
    const fetchMock = reply(200, { documentId: 'd1', documentCode: 'PX001', status: 'CANCELLED' });
    global.fetch = fetchMock as unknown as typeof fetch;
    const client = new HttpInventoryClient('http://inv', () => 'token');
    const result = await client.cancelIssueRequest('t1', { documentId: 'd1', sourceId: 'dl', reason: 'Huỷ đơn', actorUserId: 'u1' });
    expect(result).toEqual({ documentId: 'd1', documentCode: 'PX001', status: 'CANCELLED' });
    expect(fetchMock.mock.calls[0][0]).toBe('http://inv/v1/internal/issue-requests/d1/cancel');
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ sourceType: 'crm_delivery', sourceId: 'dl', reason: 'Huỷ đơn', actorUserId: 'u1' });
    global.fetch = reply(409, { code: 'ISSUE_REQUEST_POSTED', message: 'Kho đã ghi sổ xuất chứng từ PX001.' }) as unknown as typeof fetch;
    await expect(client.cancelIssueRequest('t1', { documentId: 'd1', sourceId: 'dl', reason: null, actorUserId: null })).rejects.toMatchObject({
      statusCode: 409,
      code: 'ISSUE_REQUEST_POSTED',
    });
  });

  it('yêu cầu nhập trả: gửi khoá, nguồn, người làm tới đúng chứng từ xuất; giữ mã lỗi 409 của Kho', async () => {
    const fetchMock = reply(200, { documentId: 'r1', documentCode: 'PN001', status: 'DRAFT' });
    global.fetch = fetchMock as unknown as typeof fetch;
    const client = new HttpInventoryClient('http://inv', () => 'token');
    const input = { documentId: 'd1', sourceId: 'dl', idempotencyKey: 'crm-delivery-return:dl', reason: 'Huỷ đơn', actorUserId: 'u1' };
    expect(await client.createIssueReturn('t1', input)).toEqual({ documentId: 'r1', documentCode: 'PN001', status: 'DRAFT' });
    expect(fetchMock.mock.calls[0][0]).toBe('http://inv/v1/internal/issue-requests/d1/return');
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      idempotencyKey: 'crm-delivery-return:dl',
      sourceType: 'crm_delivery',
      sourceId: 'dl',
      reason: 'Huỷ đơn',
      actorUserId: 'u1',
    });
    global.fetch = reply(409, { code: 'NOTHING_TO_RETURN', message: 'Đã trả hết.' }) as unknown as typeof fetch;
    await expect(client.createIssueReturn('t1', input)).rejects.toMatchObject({ statusCode: 409, code: 'NOTHING_TO_RETURN' });
  });

  it('trạng thái chứng từ theo đợt: GET có nguồn crm_delivery, đọc dòng đã ghi sổ', async () => {
    const fetchMock = reply(200, [
      {
        documentId: 'd1',
        documentCode: 'PX001',
        status: 'POSTED',
        sourceId: 'dl',
        reversesDocumentId: null,
        postedAt: '2026-10-28T02:00:00.000Z',
        actorUserId: 'u1',
        lines: [{ materialId: 'm1', materialCode: 'CAP', quantity: 4, costAmount: 40, serials: ['S1'], direction: 'OUT', reservationId: 'r1' }],
      },
      { bad: true },
    ]);
    global.fetch = fetchMock as unknown as typeof fetch;
    const statuses = await new HttpInventoryClient('http://inv', () => 'token').issueRequestStatuses('t1', ['dl', 'd2']);
    expect(fetchMock.mock.calls[0][0]).toBe('http://inv/v1/internal/issue-requests?sourceType=crm_delivery&sourceIds=dl%2Cd2');
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: 'GET' });
    expect(fetchMock.mock.calls[0][1].body).toBeUndefined();
    expect(statuses).toEqual([
      expect.objectContaining({
        documentId: 'd1',
        status: 'POSTED',
        docType: null,
        returnsDocumentId: null,
        lines: [{ materialId: 'm1', materialCode: 'CAP', quantity: 4, costAmount: 40, serials: ['S1'], direction: 'OUT', reservationId: 'r1', sourceLineId: null }],
      }),
    ]);
    expect(await new HttpInventoryClient('http://inv', () => 'token').issueRequestStatuses('t1', [])).toEqual([]);
  });
});
