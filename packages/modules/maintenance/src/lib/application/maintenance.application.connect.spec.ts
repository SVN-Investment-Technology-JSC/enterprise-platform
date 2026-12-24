import { MaintenanceApplication } from './maintenance.application.js';
import type { MaintenanceStore } from './maintenance-store.port.js';

const actor = { tenantId: 'tenant', userId: '44444444-4444-4444-8444-444444444444', displayName: 'Kỹ thuật', canManage: false, canHandleOccurrences: true };
const CHAT = '22222222-2222-4222-8222-222222222222';
const CRM = '55555555-5555-4555-8555-555555555555';

describe('Sự cố từ chat khách: Khẩn cấp, SLA, thiết bị của khách', () => {
  const setup = (settings: unknown[] = []) => {
    const createIncident = jest.fn().mockResolvedValue({ id: 'occ-1', code: 'INC-1', title: 'x' });
    const listSettings = jest.fn().mockResolvedValue(settings);
    const assets = { listAssets: jest.fn().mockResolvedValue([{ code: 'MAC-0103', name: 'Máy ép #3' }]), readTaskTemplate: jest.fn() };
    const app = new MaintenanceApplication({ createIncident, listSettings } as unknown as MaintenanceStore, assets);
    return { app, createIncident, assets };
  };

  it('mức Khẩn cấp được nhận cho sự cố; hạn SLA tính theo cấu hình (mặc định 30 phút · 4 giờ)', async () => {
    const { app, createIncident } = setup();
    const now = new Date('2026-12-23T08:00:00.000Z');
    await app.createIncident(actor, { assetCode: 'MAC-0103', title: 'Lỗi E42', priority: 'Emergency', crmCustomerId: CRM, connect: { conversationId: CHAT } }, now);
    expect(createIncident).toHaveBeenCalledWith('tenant', actor, expect.objectContaining({ priority: 'Emergency', crmCustomerId: CRM, connect: { conversationId: CHAT }, slaResponseDueAt: '2026-12-23T08:30:00.000Z', slaResolveDueAt: '2026-12-23T12:00:00.000Z' }));
  });

  it('SLA theo cấu hình công ty (incident.sla) và theo số nhập ở form', async () => {
    const { app, createIncident } = setup([{ key: 'incident.sla', value: { enabled: true, byPriority: { High: { responseMinutes: 10, resolveMinutes: 60 } } }, version: 1, updatedAt: '' }]);
    const now = new Date('2026-12-23T08:00:00.000Z');
    await app.createIncident(actor, { assetCode: 'MAC-0103', title: 'Rung', priority: 'High' }, now);
    expect(createIncident.mock.calls[0][2]).toMatchObject({ slaResponseDueAt: '2026-12-23T08:10:00.000Z', slaResolveDueAt: '2026-12-23T09:00:00.000Z' });
    await app.createIncident(actor, { assetCode: 'MAC-0103', title: 'Rung', priority: 'High', slaResolveMinutes: 30 }, now);
    expect(createIncident.mock.calls[1][2]).toMatchObject({ slaResolveDueAt: '2026-12-23T08:30:00.000Z' });
  });

  it('thiết bị gõ tự do (của khách) chỉ được nhận khi sự cố gắn khách; không gắn thì vẫn kiểm Kho', async () => {
    const { app, createIncident, assets } = setup();
    await expect(app.createIncident(actor, { assetCode: 'Máy ép #3 – Line B', title: 'x', unlistedAsset: true })).rejects.toMatchObject({ code: 'validation' });
    expect(createIncident).not.toHaveBeenCalled();
    await app.createIncident(actor, { assetCode: 'Máy ép #3 – Line B', title: 'x', unlistedAsset: true, connect: { conversationId: CHAT } });
    expect(createIncident).toHaveBeenCalledTimes(1);
    expect(assets.listAssets).toHaveBeenCalledTimes(1);
  });

  it('mã khách / hội thoại sai dạng: 400 trước khi ghi', async () => {
    const { app, createIncident } = setup();
    await expect(app.createIncident(actor, { assetCode: 'MAC-0103', title: 'x', crmCustomerId: 'abc' })).rejects.toMatchObject({ code: 'validation' });
    await expect(app.createIncident(actor, { assetCode: 'MAC-0103', title: 'x', connect: { conversationId: 'nope' } })).rejects.toMatchObject({ code: 'validation' });
    expect(createIncident).not.toHaveBeenCalled();
  });
});

describe('Check-in hiện trường và nghiệm thu', () => {
  const occurrence = (over: Record<string, unknown> = {}) => ({ id: '11111111-1111-4111-8111-111111111111', kind: 'incident', status: 'in_progress', assigneeId: actor.userId, ...over });

  it('chỉ người được giao (hoặc quản lý) check-in; phiếu đã xong thì 409; ghi chú gọn lại', async () => {
    const checkInOccurrence = jest.fn().mockResolvedValue({});
    const findOccurrence = jest.fn().mockResolvedValue(occurrence());
    const app = new MaintenanceApplication({ findOccurrence, checkInOccurrence } as unknown as MaintenanceStore);
    await app.checkInOccurrence(actor, 'occ', { note: '  Line   B ' });
    expect(checkInOccurrence).toHaveBeenCalledWith('tenant', actor, 'occ', 'Line B');
    findOccurrence.mockResolvedValue(occurrence({ assigneeId: '99999999-9999-4999-8999-999999999999' }));
    await expect(app.checkInOccurrence(actor, 'occ', {})).rejects.toMatchObject({ code: 'forbidden' });
    await app.checkInOccurrence({ ...actor, canManage: true }, 'occ', {});
    findOccurrence.mockResolvedValue(occurrence({ status: 'completed' }));
    await expect(app.checkInOccurrence(actor, 'occ', {})).rejects.toMatchObject({ code: 'conflict' });
  });

  it('nghiệm thu: quyết định phải hợp lệ, "Chưa đạt" bắt buộc ghi chú', async () => {
    const recordAcceptance = jest.fn().mockResolvedValue({});
    const app = new MaintenanceApplication({ recordAcceptance } as unknown as MaintenanceStore);
    const id = '11111111-1111-4111-8111-111111111111';
    await expect(app.recordAcceptance(actor, id, { decision: 'ok' })).rejects.toMatchObject({ code: 'validation' });
    await expect(app.recordAcceptance(actor, id, { decision: 'rejected', note: '  ' })).rejects.toMatchObject({ code: 'validation' });
    await app.recordAcceptance(actor, id, { decision: 'rejected', note: 'còn rò dầu', byName: 'Chị Lan' });
    expect(recordAcceptance).toHaveBeenCalledWith('tenant', actor, id, { decision: 'rejected', note: 'còn rò dầu', byName: 'Chị Lan' });
    await expect(app.recordAcceptance(actor, 'not-uuid', { decision: 'accepted' })).rejects.toMatchObject({ code: 'not_found' });
  });
});
