import { fileNameOf, HttpCrmContractSource } from './http-crm-contract-source.js';

const VIEWER = { tenantId: 'tenant-1', userId: 'user-1', accessToken: 'token-abc' };
const CONTRACT_ID = '11111111-1111-4111-8111-111111111111';
const DOC_ID = '22222222-2222-4222-8222-222222222222';
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const codeOf = async (promise: Promise<unknown>) => {
  try {
    await promise;
    return 'ok';
  } catch (error) {
    return `${(error as { code: string }).code}:${(error as { statusCode: number }).statusCode}`;
  }
};

describe('HttpCrmContractSource (BE-28, BE-29)', () => {
  it('đọc hợp đồng bằng Bearer của người dùng; bỏ đơn giá; bỏ đợt đã huỷ', async () => {
    const fetcher = jest.fn().mockResolvedValue(
      json({
        id: CONTRACT_ID,
        code: 'HD-01',
        type: 'SALE',
        title: 'Cung cấp tủ RMU',
        status: 'ACTIVE',
        customerId: 'c-1',
        customerName: 'Công ty A',
        validFrom: '2027-01-05',
        validTo: null,
        signedDate: '2027-01-04T00:00:00.000Z',
        value: 1200000000,
        warrantyMonths: 24,
        lines: [{ materialName: 'Tủ RMU', quantity: 4, unit: 'Bộ', unitPrice: 300000000 }, { quantity: 1 }],
        paymentTerms: [
          { seq: 1, name: 'Tạm ứng', percent: 30, amount: 360000000, condition: 'SIGN', dueDays: 7, status: 'PENDING' },
          { seq: 2, name: 'Huỷ', condition: 'DATE', status: 'CANCELLED' },
        ],
      }),
    );
    const record = await new HttpCrmContractSource('http://crm.test/api/crm', fetcher).contract(VIEWER, CONTRACT_ID);
    const [url, init] = fetcher.mock.calls[0];
    expect(url).toBe(`http://crm.test/api/crm/v1/contracts/${CONTRACT_ID}`);
    expect(init.headers).toMatchObject({ authorization: 'Bearer token-abc', 'x-tenant-id': 'tenant-1' });
    expect(init.redirect).toBe('error');
    expect(record).toMatchObject({ code: 'HD-01', status: 'ACTIVE', customerId: 'c-1', signedDate: '2027-01-04', value: 1200000000 });
    expect(record.facts.typeLabel).toBe('Hợp đồng mua bán');
    expect(record.facts.lines).toEqual([{ name: 'Tủ RMU', quantity: 4, unit: 'Bộ' }]);
    expect(record.facts.paymentTerms).toEqual([{ seq: 1, name: 'Tạm ứng', conditionLabel: 'Khi ký hợp đồng', percent: 30, dueDays: 7 }]);
    expect(JSON.stringify(record.facts)).not.toContain('300000000');
  });

  it('id sai, 404, 403, lỗi mạng, 500 đổi thành lỗi Workspace', async () => {
    const make = (response: Response | Error) =>
      new HttpCrmContractSource('http://crm.test', response instanceof Error ? jest.fn().mockRejectedValue(response) : jest.fn().mockResolvedValue(response));
    expect(await codeOf(make(json({})).contract(VIEWER, '../x'))).toBe('CRM_CONTRACT_NOT_FOUND:404');
    expect(await codeOf(make(json({}, 404)).contract(VIEWER, CONTRACT_ID))).toBe('CRM_CONTRACT_NOT_FOUND:404');
    expect(await codeOf(make(json({}, 403)).contract(VIEWER, CONTRACT_ID))).toBe('CRM_FORBIDDEN:403');
    expect(await codeOf(make(new Error('down')).contract(VIEWER, CONTRACT_ID))).toBe('CRM_UNAVAILABLE:503');
    expect(await codeOf(make(json({}, 500)).contract(VIEWER, CONTRACT_ID))).toBe('CRM_UNAVAILABLE:503');
    expect(await codeOf(make(json({ code: 'x' })).contract(VIEWER, CONTRACT_ID))).toBe('CRM_UNAVAILABLE:503');
  });

  it('đọc byte tệp kèm đối tượng gốc và tên tệp; 413 là quá lớn', async () => {
    const fetcher = jest.fn().mockResolvedValue(
      new Response(new Uint8Array([1, 2, 3]), {
        status: 200,
        headers: {
          'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent('Hợp đồng.docx')}`,
          'x-crm-entity-type': 'contract',
          'x-crm-entity-id': CONTRACT_ID,
        },
      }),
    );
    const file = await new HttpCrmContractSource('http://crm.test', fetcher).documentContent(VIEWER, DOC_ID, 1000);
    expect(fetcher.mock.calls[0][0]).toBe(`http://crm.test/v1/documents/${DOC_ID}/content?maxBytes=1000`);
    expect(file).toMatchObject({ fileName: 'Hợp đồng.docx', entityType: 'contract', entityId: CONTRACT_ID });
    expect(Array.from(file.body)).toEqual([1, 2, 3]);
    const big = new HttpCrmContractSource('http://crm.test', jest.fn().mockResolvedValue(json({}, 413)));
    expect(await codeOf(big.documentContent(VIEWER, DOC_ID, 10))).toBe('CONTRACT_TOO_LARGE:413');
    const over = new HttpCrmContractSource('http://crm.test', jest.fn().mockResolvedValue(new Response(new Uint8Array(20))));
    expect(await codeOf(over.documentContent(VIEWER, DOC_ID, 10))).toBe('CONTRACT_TOO_LARGE:413');
  });

  it('fileNameOf đọc filename* rồi filename', () => {
    expect(fileNameOf(`attachment; filename*=UTF-8''a%20b.pdf`)).toBe('a b.pdf');
    expect(fileNameOf('attachment; filename="c.docx"')).toBe('c.docx');
    expect(fileNameOf(null)).toBeUndefined();
  });
});
