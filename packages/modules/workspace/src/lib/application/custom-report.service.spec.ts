import type { CustomReportDocument } from '@enterprise-platform/contracts-workspace';
import type { CustomReportProvider } from './custom-reports/custom-report.provider.js';
import { savinaProjectReport } from './custom-reports/savina-du-an.report.js';
import { CustomReportService, CUSTOM_REPORTS_KEY } from './custom-report.service.js';
import type { ReportService } from './report.service.js';
import type { WorkspaceActor } from './workspace.application.js';
import type { WorkspaceStore } from './workspace-store.port.js';

const actor = (over: Partial<WorkspaceActor> = {}): WorkspaceActor =>
  ({ tenantId: 't1', userId: 'u1', displayName: 'U', isTenantAdmin: false, canManage: false, canWriteTasks: true, ...over }) as WorkspaceActor;

const doc = (key: string): CustomReportDocument => ({ key, title: key, generatedAt: 'now', blocks: [] });

function setup(saved?: unknown, providers?: CustomReportProvider[]) {
  const settings = { value: saved as unknown, set: jest.fn(async (_t: string, _k: string, v: unknown) => { settings.value = v; }) };
  const run = jest.fn(async (_c, _p) => doc('a'));
  const list = providers ?? [
    { key: 'a', name: 'Báo cáo A', description: 'mô tả A', run },
    { key: 'b', name: 'Báo cáo B', description: 'mô tả B', run: async () => doc('b') },
  ];
  const store = { settings: { get: async () => settings.value, set: settings.set } } as unknown as WorkspaceStore;
  const scope = { timezone: 'Asia/Ho_Chi_Minh', today: '2026-12-04', fromDay: '2026-11-30', toDay: '2026-12-06', projectIds: ['p1', 'p2'], level: 'managed' as const };
  const reports = { customScope: jest.fn(async () => scope) } as unknown as ReportService;
  return { service: new CustomReportService(store, reports, list), settings, run, reports, scope };
}

describe('CustomReportService', () => {
  it('tenant chưa cấu hình: không báo cáo riêng nào hiện (công ty khác không thấy gì)', async () => {
    const { service } = setup(undefined);
    expect(await service.list(actor())).toEqual([]);
    expect(await service.list(actor({ isTenantAdmin: true }))).toEqual([]);
  });

  it('chỉ báo cáo đã bật mới hiện; dữ liệu hỏng thì coi như chưa bật', async () => {
    const { service } = setup({ available: ['a', 'b'], reports: [{ key: 'a', enabled: true, audience: 'everyone' }, { key: 'b', enabled: false }] });
    expect((await service.list(actor())).map((item) => item.key)).toEqual(['a']);
    expect(await setup({ available: ['a'], reports: 'hỏng' }).service.list(actor())).toEqual([]);
    expect(await setup('hỏng').service.list(actor())).toEqual([]);
  });

  it('đối tượng "chỉ quản trị": người thường không thấy và không chạy được, quản trị thì có', async () => {
    const { service } = setup({ available: ['a'], reports: [{ key: 'a', enabled: true, audience: 'admins' }] });
    expect(await service.list(actor())).toEqual([]);
    await expect(service.run(actor(), 'a', {})).rejects.toBeInstanceOf(Error);
    expect((await service.list(actor({ canManage: true }))).map((item) => item.key)).toEqual(['a']);
    expect((await service.list(actor({ isTenantAdmin: true }))).map((item) => item.key)).toEqual(['a']);
  });

  it('chạy báo cáo: dùng đúng phạm vi dự án của người gọi và chuyển tham số', async () => {
    const { service, run, reports, scope } = setup({ available: ['a'], reports: [{ key: 'a', enabled: true, audience: 'everyone' }] });
    const me = actor();
    const result = await service.run(me, 'a', { from: '2026-11-30', projectIds: 'p1' });
    expect(result.key).toBe('a');
    expect(reports.customScope).toHaveBeenCalledWith(me, { from: '2026-11-30', projectIds: 'p1' });
    const [context] = run.mock.calls[0] as unknown as [{ projectIds: string[]; actor: WorkspaceActor }];
    expect(context.projectIds).toEqual(scope.projectIds);
    expect(context.actor).toBe(me);
  });

  it('báo cáo chưa bật hoặc không có: từ chối, không chạy provider', async () => {
    const { service, run } = setup({ available: ['a'], reports: [{ key: 'a', enabled: false, audience: 'everyone' }] });
    await expect(service.run(actor(), 'a', {})).rejects.toBeInstanceOf(Error);
    await expect(service.run(actor(), 'khong-co', {})).rejects.toBeInstanceOf(Error);
    expect(run).not.toHaveBeenCalled();
  });

  it('cài đặt: trả danh mục + trạng thái từng báo cáo (mặc định tắt); chỉ quản trị lưu', async () => {
    const { service } = setup({ available: ['a', 'b'] });
    const view = await service.settings(actor());
    expect(view.catalog.map((entry) => entry.key)).toEqual(['a', 'b']);
    expect(view.settings).toEqual([
      { key: 'a', enabled: false, audience: 'everyone' },
      { key: 'b', enabled: false, audience: 'everyone' },
    ]);
    expect(view.canEdit).toBe(false);
    await expect(service.save(actor(), { settings: [] })).rejects.toBeInstanceOf(Error);
  });

  it('lưu cài đặt: chuẩn hoá, bỏ trùng, từ chối khoá lạ, rồi chính người đó thấy báo cáo', async () => {
    const { service, settings } = setup({ available: ['a', 'b'] });
    const admin = actor({ isTenantAdmin: true });
    const saved = await service.save(admin, {
      settings: [
        { key: 'a', enabled: true, audience: 'admins' },
        { key: 'a', enabled: false, audience: 'everyone' },
        { key: 'b', enabled: true, audience: 'bậy' as never },
      ],
    });
    expect(settings.set).toHaveBeenCalledWith('t1', CUSTOM_REPORTS_KEY, expect.objectContaining({ available: ['a', 'b'] }), 'u1');
    expect(saved.settings).toEqual([
      { key: 'a', enabled: true, audience: 'admins' },
      { key: 'b', enabled: true, audience: 'everyone' },
    ]);
    await expect(service.save(admin, { settings: [{ key: 'lạ', enabled: true, audience: 'everyone' }] })).rejects.toBeInstanceOf(Error);
    expect((await service.list(admin)).map((item) => item.key)).toEqual(['a', 'b']);
  });
});

describe('CustomReportService: báo cáo chỉ hiện với tenant được cấp (available)', () => {
  it('chưa được cấp: không thấy trong danh sách, không chạy, không thấy trong danh mục Cài đặt, dù đã "bật"', async () => {
    const { service, run } = setup({ reports: [{ key: 'a', enabled: true, audience: 'everyone' }] });
    expect(await service.list(actor())).toEqual([]);
    await expect(service.run(actor(), 'a', {})).rejects.toBeInstanceOf(Error);
    const view = await service.settings(actor({ isTenantAdmin: true }));
    expect(view.catalog).toEqual([]);
    expect(view.settings).toEqual([]);
    expect(run).not.toHaveBeenCalled();
  });

  it('chỉ thấy phần được cấp: cấp "a" thì "b" không lộ ra', async () => {
    const { service } = setup({ available: ['a'], reports: [{ key: 'a', enabled: true, audience: 'everyone' }, { key: 'b', enabled: true, audience: 'everyone' }] });
    expect((await service.list(actor())).map((item) => item.key)).toEqual(['a']);
    expect((await service.settings(actor())).catalog.map((entry) => entry.key)).toEqual(['a']);
  });

  it('quản trị tenant không tự cấp thêm được báo cáo, và lưu cài đặt không làm mất phần được cấp', async () => {
    const { service, settings } = setup({ available: ['a'], reports: [] });
    const admin = actor({ isTenantAdmin: true });
    await expect(service.save(admin, { settings: [{ key: 'b', enabled: true, audience: 'everyone' }] })).rejects.toBeInstanceOf(Error);
    await service.save(admin, { settings: [{ key: 'a', enabled: true, audience: 'everyone' }] });
    expect((settings.value as { available: string[] }).available).toEqual(['a']);
  });
});

describe('Báo cáo Savina (khung mẫu)', () => {
  it('dựng KPI và bảng từ dự án trong phạm vi, không truy vấn khi phạm vi rỗng', async () => {
    const projectProgress = jest.fn(async () => [
      { projectId: 'p1', projectCode: 'DA-2', projectName: 'Hai', status: 'active', progressPercent: 40, totalItems: 10, closedItems: 4, overdueItems: 2 },
      { projectId: 'p2', projectCode: 'DA-1', projectName: 'Một', status: 'completed', progressPercent: 100, totalItems: 5, closedItems: 5, overdueItems: 0 },
    ]);
    const base = { actor: actor(), timezone: 'Asia/Ho_Chi_Minh', today: '2026-12-04', fromDay: '2026-11-30', toDay: '2026-12-06', level: 'tenant' as const };
    const store = { report: { projectProgress } } as unknown as WorkspaceStore;
    const result = await savinaProjectReport.run({ ...base, store, projectIds: ['p1', 'p2'] }, {});
    const [kpis, table] = result.blocks;
    expect(kpis).toMatchObject({ type: 'kpis' });
    expect((kpis as unknown as { items: { value: string }[] }).items.map((item) => item.value)).toEqual(['2', '1', '1', '2']);
    expect((table as unknown as { rows: { code: string }[] }).rows.map((row) => row.code)).toEqual(['DA-1', 'DA-2']);
    expect(projectProgress).toHaveBeenCalledWith('t1', ['p1', 'p2'], '2026-12-04');

    projectProgress.mockClear();
    const empty = await savinaProjectReport.run({ ...base, store, projectIds: [] }, {});
    expect(projectProgress).not.toHaveBeenCalled();
    expect((empty.blocks[1] as unknown as { rows: unknown[] }).rows).toEqual([]);
  });
});
