import type { CustomerContact, CustomerTimelineEntry } from '@enterprise-platform/contracts-crm';
import { numberOrNull, primaryContactOf, timelineTarget, type TimelineHandlers } from './customer.model';

const entry = (patch: Record<string, unknown>) => ({ id: 'e1', at: '2026-11-01T00:00:00Z', actorId: null, ...patch }) as unknown as CustomerTimelineEntry;

describe('timelineTarget', () => {
  const handlers = (): TimelineHandlers & Record<string, jest.Mock> => ({
    onOpenOpportunity: jest.fn(),
    onOpenQuote: jest.fn(),
    onOpenContract: jest.fn(),
    onOpenOrder: jest.fn(),
    onOpenWarranty: jest.fn(),
  });

  it('mở đúng chứng từ theo loại mục', () => {
    const h = handlers();
    timelineTarget(entry({ kind: 'contract', contractId: 'k1' }), h)?.();
    timelineTarget(entry({ kind: 'order', orderId: 'o1' }), h)?.();
    timelineTarget(entry({ kind: 'warranty', caseId: 'w1' }), h)?.();
    timelineTarget(entry({ kind: 'quote', quoteId: 'q1', opportunityId: 'p1' }), h)?.();
    expect(h.onOpenContract).toHaveBeenCalledWith('k1');
    expect(h.onOpenOrder).toHaveBeenCalledWith('o1');
    expect(h.onOpenWarranty).toHaveBeenCalledWith('w1');
    expect(h.onOpenQuote).toHaveBeenCalledWith('q1');
    expect(h.onOpenOpportunity).not.toHaveBeenCalled();
  });

  it('trang không mở được báo giá thì mở dự án gắn với mục', () => {
    const onOpenOpportunity = jest.fn();
    timelineTarget(entry({ kind: 'quote', quoteId: 'q1', opportunityId: 'p1' }), { onOpenOpportunity })?.();
    expect(onOpenOpportunity).toHaveBeenCalledWith('p1');
  });

  it('mục không gắn chứng từ nào thì không có liên kết', () => {
    expect(timelineTarget(entry({ kind: 'activity', opportunityId: null }), handlers())).toBeNull();
    expect(timelineTarget(entry({ kind: 'contract', contractId: 'k1' }), { onOpenOpportunity: jest.fn() })).toBeNull();
  });
});

describe('primaryContactOf', () => {
  const contact = (id: string, isPrimary: boolean) => ({ id, isPrimary }) as CustomerContact;
  it('lấy người đánh dấu chính, không có thì người đầu', () => {
    expect(primaryContactOf([contact('a', false), contact('b', true)])?.id).toBe('b');
    expect(primaryContactOf([contact('a', false), contact('b', false)])?.id).toBe('a');
    expect(primaryContactOf([])).toBeUndefined();
  });
});

describe('numberOrNull', () => {
  it('chuỗi chuẩn của ô số thành số; rỗng là null', () => {
    expect(numberOrNull('1500000')).toBe(1500000);
    expect(numberOrNull(' 30 ')).toBe(30);
    expect(numberOrNull('')).toBeNull();
    expect(numberOrNull('abc')).toBeNull();
  });
});
