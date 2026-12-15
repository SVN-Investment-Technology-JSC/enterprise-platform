import { CRM_NO_CAPABILITIES } from '@enterprise-platform/contracts-crm';
import { BusinessPlanService } from './business-plan.service.js';
import type { CrmActor } from './crm-actor.js';

const actor = (extra: Partial<CrmActor> = {}): CrmActor => ({ ...CRM_NO_CAPABILITIES, tenantId: 't1', userId: 'u1', displayName: 'U1', canWriteQuote: true, ...extra });
const QUOTE_ID = '40000000-0000-4000-8000-000000000001';

describe('BusinessPlanService: lập, sửa phương án kinh doanh cần xem được giá vốn', () => {
  it('người chỉ lập báo giá (không có crm.quote.cost.read): 403 trước khi đọc hay ghi bất cứ gì', async () => {
    const plans = { findByVersion: jest.fn(), create: jest.fn(), update: jest.fn() };
    const quotes = { loadForEdit: jest.fn() };
    const scopes = { resolve: jest.fn() };
    const service = new BusinessPlanService(plans as never, quotes as never, scopes as never);
    await expect(service.save(actor(), QUOTE_ID, '1', { lines: [] })).rejects.toMatchObject({ statusCode: 403 });
    expect(quotes.loadForEdit).not.toHaveBeenCalled();
    expect(plans.create).not.toHaveBeenCalled();
    expect(plans.update).not.toHaveBeenCalled();
  });

  it('người có quyền (cấp riêng, duyệt báo giá, quản trị bán hàng) qua được cổng quyền', async () => {
    for (const extra of [{ canViewQuoteCost: true }, { canApproveQuote: true }, { canManage: true }, { isTenantAdmin: true }]) {
      const quotes = { loadForEdit: jest.fn().mockResolvedValue(undefined) };
      const service = new BusinessPlanService({} as never, quotes as never, { resolve: jest.fn().mockResolvedValue({ kind: 'all' }) } as never);
      // Không có báo giá nên 404: đến được bước đọc báo giá nghĩa là đã qua cổng quyền.
      await expect(service.save(actor(extra), QUOTE_ID, '1', { lines: [] })).rejects.toMatchObject({ statusCode: 404 });
      expect(quotes.loadForEdit).toHaveBeenCalled();
    }
  });
});
