import type { MaintenanceStore } from './maintenance-store.port.js';
import { MaintenanceApplication } from './maintenance.application.js';

const UUID_A = '11111111-1111-4111-8111-111111111111';
const manager = { tenantId: 'tenant', userId: 'user', displayName: 'Quản lý', canManage: true };
const technician = { tenantId: 'tenant', userId: 'tech', displayName: 'Kỹ thuật viên', canManage: false, canHandleOccurrences: true };
const viewer = { tenantId: 'tenant', userId: 'viewer', displayName: 'Người xem', canManage: false, canHandleOccurrences: false };

const appWith = (store: Record<string, unknown>) => new MaintenanceApplication(store as unknown as MaintenanceStore);

describe('đóng phiếu bắt buộc nội dung (đường do người dùng gọi)', () => {
  it('thiếu, rỗng hoặc chỉ khoảng trắng: 400 "Phải ghi nội dung đã thực hiện.", không chạm store', async () => {
    const completeOccurrence = jest.fn();
    const app = appWith({ completeOccurrence });
    for (const note of [undefined, '', '   \n ', 123 as unknown as string]) {
      await expect(app.completeOccurrence(technician, 'occ-1', note)).rejects.toMatchObject({
        code: 'validation', message: 'Phải ghi nội dung đã thực hiện.',
      });
    }
    expect(completeOccurrence).not.toHaveBeenCalled();
  });

  it('có nội dung: cắt khoảng trắng rồi chuyển cho store', async () => {
    const completeOccurrence = jest.fn().mockResolvedValue({ id: 'occ-1' });
    await appWith({ completeOccurrence }).completeOccurrence(technician, 'occ-1', '  Đã thay dầu  ');
    expect(completeOccurrence).toHaveBeenCalledWith('tenant', technician, 'occ-1', 'Đã thay dầu');
  });

  it('không có quyền xử lý phiếu thì vẫn bị chặn trước khi kiểm nội dung', async () => {
    await expect(appWith({}).completeOccurrence(viewer, 'occ-1', 'xong')).rejects.toMatchObject({ code: 'forbidden' });
  });
});

describe('giao người sau khi tạo phiếu', () => {
  it('cần quyền xử lý phiếu', async () => {
    const assignOccurrence = jest.fn();
    await expect(appWith({ assignOccurrence }).assignOccurrence(viewer, 'occ-1', { assigneeId: UUID_A })).rejects.toMatchObject({ code: 'forbidden' });
    expect(assignOccurrence).not.toHaveBeenCalled();
  });

  it('kỹ thuật viên (chỉ có quyền xử lý phiếu) giao được; tên được cắt khoảng trắng', async () => {
    const assignOccurrence = jest.fn().mockResolvedValue({ id: 'occ-1' });
    await appWith({ assignOccurrence }).assignOccurrence(technician, 'occ-1', { assigneeId: UUID_A, assigneeName: '  Nguyễn Tài ' });
    expect(assignOccurrence).toHaveBeenCalledWith('tenant', technician, 'occ-1', { assigneeId: UUID_A, assigneeName: 'Nguyễn Tài' });
  });

  it('assigneeId null là bỏ người: tên cũng bị bỏ dù có gửi kèm', async () => {
    const assignOccurrence = jest.fn().mockResolvedValue({});
    await appWith({ assignOccurrence }).assignOccurrence(technician, 'occ-1', { assigneeId: null, assigneeName: 'Tên thừa' });
    expect(assignOccurrence).toHaveBeenCalledWith('tenant', technician, 'occ-1', { assigneeId: null, assigneeName: null });
  });

  it('assigneeId không phải uuid (hoặc thiếu) là 400, không chạm store', async () => {
    const assignOccurrence = jest.fn();
    const app = appWith({ assignOccurrence });
    for (const body of [{ assigneeId: 'abc' }, {}, { assigneeId: 5 }, undefined, { assigneeId: '' }]) {
      await expect(app.assignOccurrence(technician, 'occ-1', body as never)).rejects.toMatchObject({
        code: 'validation', message: 'Người phụ trách không hợp lệ.',
      });
    }
    expect(assignOccurrence).not.toHaveBeenCalled();
  });

  it('lỗi 409/404 của store đi qua nguyên vẹn', async () => {
    const assignOccurrence = jest.fn().mockRejectedValue(Object.assign(new Error('đã đóng'), { code: 'conflict' }));
    await expect(appWith({ assignOccurrence }).assignOccurrence(technician, 'occ-1', { assigneeId: UUID_A })).rejects.toMatchObject({ code: 'conflict' });
  });
});

describe('xoá một lịch', () => {
  it('cần quyền sửa cấu hình, kỹ thuật viên không xoá được', async () => {
    const deleteSchedule = jest.fn();
    await expect(appWith({ deleteSchedule }).deleteSchedule(technician, UUID_A)).rejects.toMatchObject({ code: 'forbidden' });
    expect(deleteSchedule).not.toHaveBeenCalled();
  });

  it('quản lý xoá: gọi store với đúng tenant và id; 409 của store đi qua', async () => {
    const deleteSchedule = jest.fn().mockResolvedValue(undefined);
    await expect(appWith({ deleteSchedule }).deleteSchedule(manager, UUID_A)).rejects.toMatchObject({ code: 'forbidden' });
    await appWith({ deleteSchedule }).deleteSchedule({ ...manager, canDeleteSchedules: true }, UUID_A);
    expect(deleteSchedule).toHaveBeenCalledWith('tenant', UUID_A);
    const refused = jest.fn().mockRejectedValue(Object.assign(new Error('Lịch đã sinh phiếu'), { code: 'conflict' }));
    await expect(appWith({ deleteSchedule: refused }).deleteSchedule({ ...manager, canDeleteSchedules: true }, UUID_A)).rejects.toMatchObject({ code: 'conflict' });
  });
});

describe('giờ xảy ra sự cố', () => {
  const NOW = new Date('2026-11-29T10:00:00.000Z');
  const base = { assetCode: 'TN-MEGGER', title: 'Sự cố', priority: 'High' as const };

  it('bỏ trống: store nhận occurredAt undefined (lấy lúc ghi nhận)', async () => {
    const createIncident = jest.fn().mockResolvedValue({ id: 'i', code: 'INC', title: 'Sự cố' });
    await appWith({ createIncident }).createIncident(technician, base, NOW);
    expect(createIncident.mock.calls[0][2]).toMatchObject({ occurredAt: undefined });
  });

  it('hợp lệ trong 90 ngày: chuẩn hoá ISO rồi chuyển cho store', async () => {
    const createIncident = jest.fn().mockResolvedValue({ id: 'i', code: 'INC', title: 'Sự cố' });
    await appWith({ createIncident }).createIncident(technician, { ...base, occurredAt: '2026-11-29T08:00:00+07:00' }, NOW);
    expect(createIncident.mock.calls[0][2]).toMatchObject({ occurredAt: '2026-11-29T01:00:00.000Z' });
  });

  it('tương lai, quá cũ hoặc không đọc được: 400 và không ghi phiếu', async () => {
    const createIncident = jest.fn();
    const app = appWith({ createIncident });
    await expect(app.createIncident(technician, { ...base, occurredAt: '2026-11-29T12:00:00.000Z' }, NOW)).rejects.toMatchObject({ code: 'validation' });
    await expect(app.createIncident(technician, { ...base, occurredAt: '2026-06-01T00:00:00.000Z' }, NOW)).rejects.toMatchObject({ code: 'validation', message: expect.stringContaining('quá cũ') });
    await expect(app.createIncident(technician, { ...base, occurredAt: 'không phải ngày' }, NOW)).rejects.toMatchObject({ code: 'validation' });
    expect(createIncident).not.toHaveBeenCalled();
  });
});

describe('lưu ma trận không tạm dừng lịch của tần suất đã tắt', () => {
  const schedule = (id: string, frequency: string, status = 'active') => ({
    id, code: id, title: `Bảo trì ${id}`, assetCode: 'MBA-T1', frequency, priority: 'Normal', status,
    startDate: '2026-01-01', timezone: 'Asia/Ho_Chi_Minh', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
  });
  const option = (code: string, isActive: boolean, sortOrder: number) => ({ code, label: code, intervalUnit: 'month', intervalCount: 1, sortOrder, isActive });
  const catalogSetting = (options: ReturnType<typeof option>[]) => ({
    key: 'catalog.frequency', value: { options }, version: 3, updatedAt: '2026-11-01T00:00:00.000Z',
  });
  const build = (schedules: unknown[], settings: unknown[]) => {
    const updateSchedule = jest.fn().mockResolvedValue({});
    const listSettings = jest.fn().mockResolvedValue(settings);
    const store = {
      read: jest.fn().mockResolvedValue({ assets: [], jobPlans: [], occurrences: [], procedureCatalog: [], schedules }),
      updateSchedule,
      listSettings,
    };
    return { app: appWith(store), updateSchedule, listSettings };
  };

  it('tần suất đã tắt (isActive false) giữ nguyên, tần suất đang bật vắng mặt thì vẫn bị tạm dừng', async () => {
    const { app, updateSchedule } = build(
      [schedule('s-week', 'week'), schedule('s-month', 'month'), schedule('s-year', 'year')],
      [catalogSetting([option('week', true, 1), option('month', false, 2), option('year', true, 3)])],
    );
    const result = await app.saveMatrix(manager, { entries: [{ assetCode: 'MBA-T1', frequencies: ['week'] }] });
    expect(updateSchedule).toHaveBeenCalledTimes(1);
    expect(updateSchedule).toHaveBeenCalledWith('tenant', 's-year', { status: 'paused' });
    expect(result.paused).toBe(1);
  });

  it('tần suất đã bị xoá khỏi danh mục cũng giữ nguyên trạng thái', async () => {
    const { app, updateSchedule } = build(
      [schedule('s-old', 'bimonthly'), schedule('s-week', 'week')],
      [catalogSetting([option('week', true, 1), option('month', true, 2)])],
    );
    await app.saveMatrix(manager, { entries: [{ assetCode: 'MBA-T1', frequencies: [] }] });
    expect(updateSchedule).toHaveBeenCalledTimes(1);
    expect(updateSchedule).toHaveBeenCalledWith('tenant', 's-week', { status: 'paused' });
  });

  it('chưa lưu danh mục: dùng danh mục mặc định (cả năm tần suất đang bật), bỏ tick thì tạm dừng như trước', async () => {
    const { app, updateSchedule } = build([schedule('s-q', 'quarter'), schedule('s-m', 'month')], []);
    const result = await app.saveMatrix(manager, { entries: [{ assetCode: 'MBA-T1', frequencies: ['month'] }] });
    expect(updateSchedule).toHaveBeenCalledWith('tenant', 's-q', { status: 'paused' });
    expect(result.paused).toBe(1);
  });

  it('so khớp mã không phân biệt hoa thường; lịch đã tạm dừng không bị đụng lại', async () => {
    const { app, updateSchedule } = build(
      [schedule('s-week', 'WEEK'), schedule('s-month', 'month', 'paused')],
      [catalogSetting([option('week', true, 1), option('month', true, 2)])],
    );
    await app.saveMatrix(manager, { entries: [{ assetCode: 'MBA-T1', frequencies: [] }] });
    expect(updateSchedule).toHaveBeenCalledTimes(1);
    expect(updateSchedule).toHaveBeenCalledWith('tenant', 's-week', { status: 'paused' });
  });

  it('không có lịch nào cần tạm dừng thì không đọc cấu hình', async () => {
    const { app, listSettings } = build([schedule('s-week', 'week')], []);
    await app.saveMatrix(manager, { entries: [{ assetCode: 'MBA-T1', frequencies: ['week'] }] });
    expect(listSettings).not.toHaveBeenCalled();
  });

  it('ngày bắt đầu sai định dạng: 400 trước khi ghi bất kỳ dòng nào', async () => {
    const createSchedule = jest.fn();
    const store = { read: jest.fn().mockResolvedValue({ procedureCatalog: [], schedules: [] }), createSchedule };
    await expect(
      appWith(store).saveMatrix(manager, {
        entries: [
          { assetCode: 'A', frequencies: ['week'] },
          { assetCode: 'B', frequencies: ['week'], startDates: { week: '20/11/2026' } },
        ],
      }),
    ).rejects.toMatchObject({ code: 'validation', message: expect.stringContaining('YYYY-MM-DD') });
    expect(createSchedule).not.toHaveBeenCalled();
  });
});
