import { CRM_NO_CAPABILITIES } from '@enterprise-platform/contracts-crm';
import { CustomerTimelineService } from './activity.service.js';
import { everythingScopes } from './data-scope.js';
import type { CrmActor } from './crm-actor.js';

const CUSTOMER = '22222222-2222-4222-8222-222222222222';
const actor = (extra: Partial<CrmActor> = {}): CrmActor => ({ ...CRM_NO_CAPABILITIES, tenantId: 't', userId: 'u', displayName: 'U', ...extra });

const entries = [
  { kind: 'activity', id: 'a1', at: '2026-12-01T10:00:00Z' },
  { kind: 'receivable', id: 'r1', at: '2026-12-01T09:00:00Z', subject: 'entry', amount: '5000000' },
  { kind: 'warranty', id: 'w1', at: '2026-12-01T08:00:00Z' },
  { kind: 'receivable', id: 'r2', at: '2026-12-01T07:00:00Z', subject: 'receipt', amount: '2000000' },
];

function service() {
  const timeline = { customerTimeline: jest.fn(async () => ({ items: entries, nextCursor: 'next' })) };
  const customers = { getCustomer: jest.fn(async () => ({ id: CUSTOMER })) };
  const scopes = everythingScopes();
  return new CustomerTimelineService(timeline as never, customers as never, scopes as never);
}

describe('dòng thời gian khách hàng và quyền xem công nợ', () => {
  it('không có crm.receivable.read: bỏ các mục công nợ (khoản nợ, lần thu, điều chỉnh), giữ mục khác và con trỏ trang', async () => {
    const page = await service().list(actor(), CUSTOMER, {});
    expect(page.items.map((item) => item.kind)).toEqual(['activity', 'warranty']);
    expect(page.nextCursor).toBe('next');
  });

  it('có crm.receivable.read hoặc là quản trị tenant: thấy đủ như trước', async () => {
    for (const extra of [{ canReadReceivable: true }, { isTenantAdmin: true }]) {
      const page = await service().list(actor(extra), CUSTOMER, {});
      expect(page.items).toHaveLength(4);
    }
  });
});
