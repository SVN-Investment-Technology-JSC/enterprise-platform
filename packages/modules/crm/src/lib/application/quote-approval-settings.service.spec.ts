import { DEFAULT_QUOTE_APPROVAL_SETTINGS, type QuoteApprovalSettings } from '@enterprise-platform/contracts-crm';
import type { CrmActor } from './crm-actor.js';
import { QuoteApprovalSettingsService } from './quote-approval-settings.service.js';
import type { ProcedureClient, QuoteSettingsStore } from './quote-store.port.js';

const admin = { tenantId: 't1', userId: 'u1', isTenantAdmin: true, canManage: true } as unknown as CrmActor;

function setup(stored: QuoteApprovalSettings) {
  let current = stored;
  const store = {
    approvalSettings: async () => current,
    saveApprovalSettings: async (_tenantId: string, next: QuoteApprovalSettings) => {
      current = next;
    },
  } as unknown as QuoteSettingsStore;
  return new QuoteApprovalSettingsService(store, {} as ProcedureClient);
}

describe('lưu ngưỡng duyệt báo giá', () => {
  const enabled = { ...DEFAULT_QUOTE_APPROVAL_SETTINGS, requireApprovalForFreeLines: true };
  const oldRequest = { roleLimits: { staff: 7, teamLead: 15, manager: null }, minMarginPercent: 8 };

  it('giao diện cũ không gửi lựa chọn dòng tự do thì giữ giá trị đang lưu', async () => {
    await expect(setup(enabled).saveApprovalSettings(admin, oldRequest)).resolves.toEqual({ ...oldRequest, requireApprovalForFreeLines: true });
  });

  it('gửi rõ false thì tắt', async () => {
    const saved = await setup(enabled).saveApprovalSettings(admin, { ...oldRequest, requireApprovalForFreeLines: false });
    expect(saved.requireApprovalForFreeLines).toBe(false);
  });
});
