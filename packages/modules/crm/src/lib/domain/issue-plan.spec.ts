import { issuePrecheck, planIssueAll, type IssuePlanOrder } from './issue-plan.js';

type Line = IssuePlanOrder['lines'][number];
const line = (id: string, lineNo: number, extra: Partial<Line> = {}): Line => ({
  id,
  lineNo,
  materialCode: `VT-${lineNo}`,
  materialKind: 'STOCK',
  quantity: 10,
  plannedQuantity: 0,
  warehouseCode: null,
  reservationStatus: null,
  reservationCode: null,
  reservationId: null,
  reservedQuantity: 0,
  ...extra,
});

const base = (extra: Partial<IssuePlanOrder> = {}): IssuePlanOrder => ({ warehouseCode: 'KHO-1', deliveryAddress: 'Địa chỉ', lines: [], deliveries: [], ...extra });

describe('planIssueAll', () => {
  it('giao một phần: chỉ phần còn lại (số đơn trừ số đã chiếm) thành đợt mới', () => {
    const groups = planIssueAll(base({ lines: [line('a', 1, { plannedQuantity: 6 })] }), { plannedDate: '2026-11-01' });
    expect(groups).toEqual([expect.objectContaining({ deliveryId: null, warehouseCode: 'KHO-1', lines: [{ orderLineId: 'a', quantity: 4 }] })]);
  });

  it('chỉ còn dịch vụ: một đợt chỉ có dịch vụ, không có kho', () => {
    const groups = planIssueAll(
      base({ lines: [line('a', 1, { plannedQuantity: 10 }), line('s', 2, { materialKind: 'SERVICE', quantity: 1 })] }),
      { plannedDate: '2026-11-01' },
    );
    expect(groups).toEqual([expect.objectContaining({ warehouseCode: null, lines: [{ orderLineId: 's', quantity: 1 }] })]);
  });

  it('dòng hàng kho không có kho (đơn không giữ hàng): một đợt không kèm kho, Kho tự nhận kho tạm', () => {
    const groups = planIssueAll(base({ warehouseCode: null, lines: [line('a', 1), line('b', 2)] }), { plannedDate: '2026-11-01' });
    expect(groups).toEqual([expect.objectContaining({ warehouseCode: null, lines: expect.arrayContaining([expect.objectContaining({ orderLineId: 'a' })]) })]);
    expect(groups).toHaveLength(1);
  });

  it('vượt số đợt tối đa: từ chối', () => {
    const deliveries = Array.from({ length: 50 }, (_, index) => ({
      id: `d${index}`,
      code: `D${index}`,
      seq: index + 1,
      status: 'ISSUED' as const,
      plannedDate: '2026-10-01',
      warehouseCode: 'KHO-1',
      address: null,
      note: null,
      lines: [],
    }));
    expect(() => planIssueAll(base({ lines: [line('a', 1)], deliveries }), { plannedDate: '2026-11-01' })).toThrow(
      expect.objectContaining({ code: 'TOO_MANY_DELIVERIES' }),
    );
  });
});

describe('issuePrecheck', () => {
  const held = line('a', 1, { warehouseCode: 'KHO-2', reservationStatus: 'HELD', reservationCode: 'GH1', reservationId: 'r1', reservedQuantity: 10 });

  it('không strict (yêu cầu xuất từng đợt): dòng mất phần giữ vẫn xuất từ tồn khả dụng', () => {
    const lost = { ...held, reservationStatus: 'EXPIRED' as const, reservedQuantity: 0 };
    const groups = [{ deliveryCode: 'D1', warehouseCode: 'KHO-2', lines: [{ orderLineId: 'a', quantity: 5 }] }];
    expect(issuePrecheck(base({ lines: [lost] }), groups, { strict: false })).toEqual([]);
    expect(issuePrecheck(base({ lines: [lost] }), groups, { strict: true })).toEqual([expect.objectContaining({ code: 'RESERVATION_LOST' })]);
  });

  it('phần giữ đã xuất đủ (đảo chứng từ sau đó) hay chưa từng giữ: không chặn', () => {
    const groups = [{ deliveryCode: 'D1', warehouseCode: 'KHO-2', lines: [{ orderLineId: 'a', quantity: 5 }] }];
    expect(issuePrecheck(base({ lines: [{ ...held, reservationStatus: 'COMPLETED', reservedQuantity: 0 }] }), groups, { strict: true })).toEqual([]);
    expect(issuePrecheck(base({ lines: [line('a', 1)] }), groups, { strict: true })).toEqual([]);
  });

  it('dòng dịch vụ không kiểm', () => {
    const service = line('s', 1, { materialKind: 'SERVICE', reservationStatus: 'EXPIRED' });
    expect(issuePrecheck(base({ lines: [service] }), [{ deliveryCode: null, warehouseCode: null, lines: [{ orderLineId: 's', quantity: 1 }] }], { strict: true })).toEqual([]);
  });
});
