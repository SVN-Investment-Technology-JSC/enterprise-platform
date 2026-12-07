import { HttpProjectExtrasReader, MAX_VOUCHER_PROJECTS } from './http-project-extras.js';

const viewer = { tenantId: 't1', userId: 'u1', accessToken: 'tok-123' };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function reader(handler: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const fetchImpl = jest.fn(async (url: string | URL | Request, init?: RequestInit) => handler(String(url), init ?? {}));
  return { reader: new HttpProjectExtrasReader('http://fin/api/finance', 'http://inv/api/inventory', fetchImpl as unknown as typeof fetch), fetchImpl };
}

describe('thu chi từ module Tài chính', () => {
  it('gọi đúng đường dẫn dưới danh nghĩa người xem (Bearer + tenant) và gom tổng, bỏ phiếu chỉ liên quan', async () => {
    const { reader: r, fetchImpl } = reader(() =>
      json({
        totals: { received: 1_200_000_000, paid: 300_000_000, pendingReceived: 50_000_000, pendingPaid: 0 },
        items: [
          { kind: 'RECEIPT', code: 'PT1', voucherDate: '2026-02-01', postingDate: '2026-02-03', content: 'Thu đợt 1', status: 'APPROVED', totalAmount: 1_200_000_000, link: 'ALLOCATION' },
          { kind: 'PAYMENT', code: 'PC1', voucherDate: '2026-03-01', content: 'Chi', status: 'APPROVED', totalAmount: 300_000_000, link: 'ALLOCATION' },
          { kind: 'PAYMENT', code: 'PC2', voucherDate: '2026-03-02', content: 'Chỉ liên quan', status: 'APPROVED', totalAmount: 5, link: 'RELATED' },
        ],
      }),
    );
    const result = await r.vouchers(viewer, ['p1']);
    expect(result.failure).toBeUndefined();
    const [url, init] = fetchImpl.mock.calls[0] ?? [];
    expect(String(url)).toBe('http://fin/api/finance/v1/projects/p1/vouchers');
    expect((init?.headers as Record<string, string>)['authorization']).toBe('Bearer tok-123');
    expect((init?.headers as Record<string, string>)['x-tenant-id']).toBe('t1');
    const summary = result.byProject.get('p1');
    expect(summary).toMatchObject({ received: 1_200_000_000, paid: 300_000_000, pendingReceived: 50_000_000 });
    expect(summary?.vouchers.map((v) => v.code)).toEqual(['PT1', 'PC1']);
    expect(summary?.vouchers[0]?.date).toBe('2026-02-03');
  });

  it('403: dừng sớm với lý do "không có quyền", không gọi thêm dự án khác', async () => {
    const { reader: r, fetchImpl } = reader(() => json({ message: 'no' }, 403));
    const result = await r.vouchers(viewer, Array.from({ length: 20 }, (_, i) => `p${i}`));
    expect(result.failure).toBe('forbidden');
    expect(fetchImpl.mock.calls.length).toBeLessThanOrEqual(6);
  });

  it('404 / module tắt: "chưa bật"; mạng lỗi: "không trả lời"', async () => {
    expect((await reader(() => json({}, 404)).reader.vouchers(viewer, ['p1'])).failure).toBe('unavailable');
    expect((await reader(() => { throw new Error('ECONNREFUSED'); }).reader.vouchers(viewer, ['p1'])).failure).toBe('unreachable');
    expect((await reader(() => json({}, 500)).reader.vouchers(viewer, ['p1'])).failure).toBe('unreachable');
  });

  it('quá trần số dự án: chỉ đọc phần đầu và báo số dự án bị bỏ', async () => {
    const { reader: r, fetchImpl } = reader(() => json({ totals: {}, items: [] }));
    const ids = Array.from({ length: MAX_VOUCHER_PROJECTS + 15 }, (_, i) => `p${i}`);
    const result = await r.vouchers(viewer, ids);
    expect(fetchImpl).toHaveBeenCalledTimes(MAX_VOUCHER_PROJECTS);
    expect(result.skipped).toBe(15);
    expect(result.byProject.size).toBe(MAX_VOUCHER_PROJECTS);
  });

  it('không có dự án: không gọi mạng', async () => {
    const { reader: r, fetchImpl } = reader(() => json({}));
    expect((await r.vouchers(viewer, [])).byProject.size).toBe(0);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('vật tư xuất kho từ module Kho', () => {
  const doc = (code: string, sourceId: string, status = 'POSTED', lines = [{ materialCode: 'VT1', materialName: 'Vật tư 1', unit: 'Cái', quantity: 2, costAmount: 200_000 }]) => ({
    code, status, warehouseCode: 'KHO1', documentDate: '2026-03-01', sourceType: 'project', sourceId, lines,
  });

  it('lọc chứng từ xuất dự án theo đúng dự án, bỏ phiếu nháp và đã huỷ, giữ giá vốn khi có', async () => {
    const { reader: r, fetchImpl } = reader(() =>
      json({ total: 4, items: [doc('PX1', 'P1'), doc('PX2', 'p2'), doc('PX3', 'P1', 'CANCELLED'), doc('PX4', 'P1', 'DRAFT')] }),
    );
    const result = await r.materialIssues(viewer, ['p1']);
    expect(String(fetchImpl.mock.calls[0]?.[0])).toContain('/v1/stock-documents?docType=ISSUE_PROJECT&sourceType=project');
    expect(result.byProject.get('p1')?.map((issue) => issue.code)).toEqual(['PX1']);
    expect(result.byProject.get('p1')?.[0]?.lines[0]).toMatchObject({ materialCode: 'VT1', quantity: 2, amount: 200_000 });
    expect(result.byProject.has('p2')).toBe(false);
  });

  it('người xem không được xem giá vốn: số tiền là null, không phải 0', async () => {
    const { reader: r } = reader(() => json({ total: 1, items: [doc('PX1', 'p1', 'POSTED', [{ materialCode: 'VT1', materialName: 'V', unit: 'c', quantity: 1, costAmount: undefined as never }])] }));
    expect((await r.materialIssues(viewer, ['p1'])).byProject.get('p1')?.[0]?.lines[0]?.amount).toBeNull();
  });

  it('phân trang theo tổng số, dừng khi đủ', async () => {
    const { reader: r, fetchImpl } = reader((url) => json({ total: 450, items: [doc(url.includes('offset=0') ? 'A' : 'B', 'p1')] }));
    const result = await r.materialIssues(viewer, ['p1']);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(result.byProject.get('p1')?.map((issue) => issue.code)).toEqual(['A', 'B', 'B']);
  });

  it('403 hoặc lỗi: trả lý do, không ném', async () => {
    expect((await reader(() => json({}, 403)).reader.materialIssues(viewer, ['p1'])).failure).toBe('forbidden');
    expect((await reader(() => { throw new Error('x'); }).reader.materialIssues(viewer, ['p1'])).failure).toBe('unreachable');
  });
});
