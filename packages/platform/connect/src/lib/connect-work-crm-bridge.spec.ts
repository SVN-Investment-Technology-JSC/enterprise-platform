import { MAINTENANCE_REPORT_ACTIONS, maintenanceReportCard, type ConnectErpCard } from '@enterprise-platform/contracts-connect';
import { NotFoundException } from '@nestjs/common';
import { ErpCardActionRegistry, registerPaymentTermActions } from './connect-erp-cards.js';
import { paymentTermCardPort, registerWorkCardActions } from './connect-work-crm-bridge.js';
import type { ConnectModuleClient } from './connect-work-modules.js';
import type { ConnectDatabases } from './connect-deps.js';

const OCC = '11111111-1111-4111-8111-111111111111';
const CHAT = '22222222-2222-4222-8222-222222222222';
const TERM = '33333333-3333-4333-8333-333333333333';

const reportCard = (): ConnectErpCard =>
  maintenanceReportCard({ occurrenceId: OCC, code: 'MT-1', title: 'Máy ép', assetCode: 'A1', priority: 'High', status: 'completed', assigneeName: 'Dũng', slaResolveDueAt: null, checkedInAt: null, completedAt: null, completionNote: 'Đã thay cảm biến', acceptance: null });

describe('Nối W5 ↔ W4: nút thẻ "Báo cáo xử lý" và thẻ hoá đơn', () => {
  it('đăng ký Nghiệm thu / Chưa đạt của sự cố vào cùng sổ đăng ký nút thẻ với đợt thanh toán', () => {
    const registry = new ErpCardActionRegistry();
    registerPaymentTermActions(registry);
    registerWorkCardActions(registry, { databases: {} as ConnectDatabases, modules: {} as ConnectModuleClient, limiter: null });
    expect(registry.has('crm.payment_term', 'confirm')).toBe(true);
    expect(registry.has('maintenance.incident', MAINTENANCE_REPORT_ACTIONS.accept)).toBe(true);
    expect(registry.has('maintenance.incident', MAINTENANCE_REPORT_ACTIONS.reject)).toBe(true);
  });

  it('thẻ phiếu (không phải thẻ báo cáo) thì từ chối 404; nhân viên bấm thì bộ xử lý của W5 từ chối', async () => {
    const registry = new ErpCardActionRegistry();
    registerWorkCardActions(registry, { databases: {} as ConnectDatabases, modules: {} as ConnectModuleClient, limiter: null });
    const handler = registry.get('maintenance.incident', MAINTENANCE_REPORT_ACTIONS.accept);
    if (!handler) throw new Error('thiếu bộ xử lý');
    const base = { tenantId: 't', conversationId: CHAT, messageId: 'm', note: null, portalPermissions: [], crmCustomerId: null };
    const action = reportCard().actions[0];
    await expect(handler({ ...base, viewer: { type: 'customer', id: 'c', name: 'Khách' }, card: { ...reportCard(), variant: 'ticket' }, action })).rejects.toBeInstanceOf(NotFoundException);
    await expect(handler({ ...base, viewer: { type: 'staff', id: 's', name: 'NV' }, card: reportCard(), action })).rejects.toThrow('Chỉ khách hàng nghiệm thu');
  });

  it('cổng CONNECT_PAYMENT_TERM_CARDS gửi thẻ crm.payment_term bằng bộ gửi thẻ W4, phiên của chính nhân viên', async () => {
    const sendCard = jest.fn().mockResolvedValue({ message: { id: 'card-1' } });
    const port = paymentTermCardPort({ sendCard } as never);
    const viewer = { type: 'staff' as const, id: 'u1', name: 'Lan', scope: undefined };
    await expect(port.send({ tenantId: 't', conversationId: CHAT, contractId: 'k', paymentTermId: TERM, replyToMessageId: 'r1', actor: { id: 'u1', name: 'Lan' }, viewer, forward: { token: 'tok', csrf: 'c' } })).resolves.toEqual({ messageId: 'card-1' });
    expect(sendCard).toHaveBeenCalledWith('t', viewer, CHAT, { source: 'crm.payment_term', recordId: TERM, replyToMessageId: 'r1' }, { token: 'tok', csrf: 'c' });
    await expect(port.send({ tenantId: 't', conversationId: CHAT, contractId: 'k', paymentTermId: TERM, replyToMessageId: null, actor: { id: 'u1', name: 'Lan' } })).rejects.toThrow('đăng nhập lại');
  });
});
