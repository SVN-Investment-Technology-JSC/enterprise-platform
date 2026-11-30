import type { MaintenanceStore } from './maintenance-store.port.js';
import { MaintenanceApplication } from './maintenance.application.js';
import type { ProcedureProgressReader } from './procedure-progress.port.js';

const manager = { tenantId: 'tenant', userId: 'manager', displayName: 'Quản trị', canManage: true };
const technician = { tenantId: 'tenant', userId: 'tech', displayName: 'Kỹ thuật viên', canManage: false, canHandleOccurrences: true };
const viewer = { tenantId: 'tenant', userId: 'viewer', displayName: 'Người xem', canManage: false, canHandleOccurrences: false };

const appWith = (store: Record<string, unknown>, reader?: ProcedureProgressReader) =>
  new MaintenanceApplication(store as unknown as MaintenanceStore, undefined, undefined, reader);

describe('đóng tay phiếu gắn hồ sơ Quy trình', () => {
  it('đóng thường: store nhận đúng 4 đối số (không cờ override)', async () => {
    const completeOccurrence = jest.fn().mockResolvedValue({ id: 'occ-1' });
    await appWith({ completeOccurrence }).completeOccurrence(technician, 'occ-1', ' xong ');
    expect(completeOccurrence).toHaveBeenCalledWith('tenant', technician, 'occ-1', 'xong');
  });

  it('lỗi chặn của store (409 PROCEDURE_NOT_COMPLETED) đi thẳng ra cho người gọi', async () => {
    const { MaintenanceError } = await import('../domain/maintenance.error.js');
    const completeOccurrence = jest.fn().mockRejectedValue(new MaintenanceError('conflict', 'chặn', 'PROCEDURE_NOT_COMPLETED'));
    await expect(appWith({ completeOccurrence }).completeOccurrence(technician, 'occ-1', 'xong')).rejects.toMatchObject({
      code: 'conflict', detailCode: 'PROCEDURE_NOT_COMPLETED',
    });
  });

  it('override: chỉ người có quyền quản trị; người chỉ xử lý phiếu bị 403 và store không bị chạm', async () => {
    const completeOccurrence = jest.fn();
    await expect(appWith({ completeOccurrence }).completeOccurrence(technician, 'occ-1', 'Quy trình hỏng', { override: true })).rejects.toMatchObject({
      code: 'forbidden',
    });
    expect(completeOccurrence).not.toHaveBeenCalled();
  });

  it('override: bắt buộc có lý do', async () => {
    const completeOccurrence = jest.fn();
    for (const note of [undefined, '', '   ']) {
      await expect(appWith({ completeOccurrence }).completeOccurrence({ ...manager, canOverrideOccurrences: true }, 'occ-1', note, { override: true })).rejects.toMatchObject({
        code: 'validation', message: expect.stringContaining('lý do'),
      });
    }
    expect(completeOccurrence).not.toHaveBeenCalled();
  });

  it('override hợp lệ: chuyển cờ cho store kèm lý do đã cắt khoảng trắng', async () => {
    const completeOccurrence = jest.fn().mockResolvedValue({ id: 'occ-1' });
    await expect(appWith({ completeOccurrence }).completeOccurrence(manager, 'occ-1', 'Lý do', { override: true })).rejects.toMatchObject({ code: 'forbidden' });
    const overrideActor = { ...manager, canOverrideOccurrences: true };
    await appWith({ completeOccurrence }).completeOccurrence(overrideActor, 'occ-1', '  Quy trình hỏng  ', { override: true });
    expect(completeOccurrence).toHaveBeenCalledWith('tenant', overrideActor, 'occ-1', 'Quy trình hỏng', { override: true });
  });
});

describe('gửi lại Quy trình', () => {
  it('cần quyền xử lý phiếu và nội dung việc đã sửa', async () => {
    const resubmitOccurrence = jest.fn().mockResolvedValue({ id: 'occ-1' });
    const app = appWith({ resubmitOccurrence });
    await expect(app.resubmitOccurrence(viewer, 'occ-1', { note: 'đã bổ sung' })).rejects.toMatchObject({ code: 'forbidden' });
    for (const note of [undefined, '', '  ']) {
      await expect(app.resubmitOccurrence(technician, 'occ-1', { note })).rejects.toMatchObject({ code: 'validation' });
    }
    expect(resubmitOccurrence).not.toHaveBeenCalled();
    await app.resubmitOccurrence(technician, 'occ-1', { note: '  Đã bổ sung biên bản  ' });
    expect(resubmitOccurrence).toHaveBeenCalledWith('tenant', technician, 'occ-1', 'Đã bổ sung biên bản');
  });
});

describe('lịch sử phiếu', () => {
  it('trả danh sách của store; không có phiếu thì 404', async () => {
    const listOccurrenceEvents = jest.fn().mockResolvedValueOnce([{ id: 'e1' }]).mockResolvedValueOnce(undefined);
    const app = appWith({ listOccurrenceEvents });
    await expect(app.getOccurrenceEvents(viewer, 'occ-1')).resolves.toEqual([{ id: 'e1' }]);
    await expect(app.getOccurrenceEvents(viewer, 'occ-x')).rejects.toMatchObject({ code: 'not_found' });
  });
});

describe('tiến độ hồ sơ của phiếu', () => {
  const occurrence = {
    id: 'occ-1', kind: 'preventive', title: 'T', assetCode: 'A', dueAt: 'x', priority: 'Normal', status: 'generated', createdAt: 'x',
    procedureInstanceId: 'inst-1', procedureInstanceCode: 'PR-1',
    procedure: { attempt: 1, instanceId: 'inst-1', instanceCode: 'PR-1', status: 'running', currentStepName: 'Cũ', updatedAt: 'x' },
  };
  const now = new Date('2026-11-29T05:00:00.000Z');

  it('phiếu không gắn hồ sơ: 404 PROCEDURE_NOT_ATTACHED', async () => {
    const app = appWith({ findOccurrence: jest.fn().mockResolvedValue({ ...occurrence, procedureInstanceId: undefined, procedure: undefined }) });
    await expect(app.getProcedureProgress(viewer, 'occ-1', now)).rejects.toMatchObject({ code: 'not_found', detailCode: 'PROCEDURE_NOT_ATTACHED' });
  });

  it('đọc được: trả live và ghi nhẹ bản chiếu khi khác', async () => {
    const saveProcedureProjection = jest.fn().mockResolvedValue(undefined);
    const read = jest.fn().mockResolvedValue({ instanceId: 'inst-1', status: 'running', currentStepName: 'Mới' });
    const app = appWith({ findOccurrence: jest.fn().mockResolvedValue(occurrence), saveProcedureProjection }, { read });
    const progress = await app.getProcedureProgress(viewer, 'occ-1', now);
    expect(read).toHaveBeenCalledWith('tenant', 'inst-1');
    expect(progress).toMatchObject({ source: 'live', summary: { currentStepName: 'Mới' } });
    expect(saveProcedureProjection).toHaveBeenCalledWith('tenant', 'occ-1', 'inst-1', expect.objectContaining({ stepName: 'Mới' }));
  });

  it('đầu việc con đủ trường và plannedTasks đi qua; bản chiếu chỉ đếm việc chưa huỷ; không ghi thêm cột nào khác', async () => {
    const saveProcedureProjection = jest.fn().mockResolvedValue(undefined);
    const read = jest.fn().mockResolvedValue({
      instanceId: 'inst-1',
      status: 'running',
      subtasks: [
        { id: 't1', title: 'Vệ sinh', status: 'completed', done: true, assigneeName: 'Tài', doneByName: 'Tài', doneAt: '2026-11-29T01:00:00.000Z', weight: 60, evidenceCount: 1 },
        { id: 't2', title: 'Đo', status: 'open', done: false, assigneeName: 'Lan', weight: 40 },
        { id: 't3', title: 'Huỷ', status: 'cancelled', done: false },
      ],
      plannedTasks: { stepName: 'Thực hiện', count: 2 },
    });
    const app = appWith({ findOccurrence: jest.fn().mockResolvedValue(occurrence), saveProcedureProjection }, { read });
    const progress = await app.getProcedureProgress(viewer, 'occ-1', now);
    expect(progress.checklist).toHaveLength(3);
    expect(progress.checklist[0]).toMatchObject({ status: 'completed', assigneeName: 'Tài', weight: 60, evidenceCount: 1 });
    expect(progress.plannedTasks).toEqual({ stepName: 'Thực hiện', count: 2 });
    expect(saveProcedureProjection).toHaveBeenCalledWith('tenant', 'occ-1', 'inst-1', expect.objectContaining({ checklistDone: 1, checklistTotal: 2 }));
  });

  it('Quy trình lỗi hoặc không có bộ đọc: trả bản chiếu, không ném lỗi', async () => {
    const store = { findOccurrence: jest.fn().mockResolvedValue(occurrence) };
    const failing = appWith(store, { read: jest.fn().mockRejectedValue(new Error('timeout')) });
    await expect(failing.getProcedureProgress(viewer, 'occ-1', now)).resolves.toMatchObject({ source: 'projection', steps: [] });
    const unavailable = appWith(store, { read: jest.fn().mockResolvedValue(null) });
    await expect(unavailable.getProcedureProgress(viewer, 'occ-1', now)).resolves.toMatchObject({ source: 'projection', summary: { currentStepName: 'Cũ' } });
    await expect(appWith(store).getProcedureProgress(viewer, 'occ-1', now)).resolves.toMatchObject({ source: 'projection' });
  });

  it('ghi bản chiếu lỗi cũng không làm vỡ việc đọc tiến độ', async () => {
    const app = appWith(
      { findOccurrence: jest.fn().mockResolvedValue(occurrence), saveProcedureProjection: jest.fn().mockRejectedValue(new Error('db')) },
      { read: jest.fn().mockResolvedValue({ instanceId: 'inst-1', currentStepName: 'Mới' }) },
    );
    await expect(app.getProcedureProgress(viewer, 'occ-1', now)).resolves.toMatchObject({ source: 'live' });
  });
});

describe('đối chiếu kết quả hồ sơ Quy trình (lưới an toàn khi sự kiện bị lỡ)', () => {
  const candidate = { occurrenceId: 'occ-1', instanceId: 'inst-1', instanceCode: 'PR-1', procedureStatus: 'running' };
  const reader = (snapshot: Record<string, unknown> | null): ProcedureProgressReader => ({ read: jest.fn().mockResolvedValue(snapshot) });

  it('hồ sơ đã hoàn thành: phiếu được đóng theo hồ sơ, kèm người xác nhận ở bước cuối', async () => {
    const applyProcedureOutcome = jest.fn().mockResolvedValue('applied');
    const store = { listProcedureResultsToReconcile: jest.fn().mockResolvedValue([candidate]), applyProcedureOutcome, saveProcedureProjection: jest.fn() };
    const app = appWith(store, reader({ status: 'completed', completedAt: '2026-11-29T04:11:16.000Z', steps: [
      { name: 'Thực hiện', status: 'completed', completedByName: 'Hồ Thọ' },
      { name: 'Quản lý xác nhận', status: 'completed', completedByName: 'Tổng Giám đốc' },
    ] }));
    expect(await app.reconcileProcedureResults('tenant')).toBe(1);
    expect(applyProcedureOutcome).toHaveBeenCalledWith('tenant', expect.objectContaining({
      occurrenceId: 'occ-1', instanceId: 'inst-1', status: 'completed', actorName: 'Tổng Giám đốc', finalStepName: 'Quản lý xác nhận',
    }));
  });

  it('hồ sơ bị từ chối: áp kèm lý do, người từ chối và bước', async () => {
    const applyProcedureOutcome = jest.fn().mockResolvedValue('applied');
    const store = { listProcedureResultsToReconcile: jest.fn().mockResolvedValue([candidate]), applyProcedureOutcome, saveProcedureProjection: jest.fn() };
    await appWith(store, reader({ status: 'rejected', rejection: { reason: 'Thiếu biên bản', byName: 'Giám đốc', stepName: 'Duyệt' } })).reconcileProcedureResults('tenant');
    expect(applyProcedureOutcome).toHaveBeenCalledWith('tenant', expect.objectContaining({ status: 'rejected', reason: 'Thiếu biên bản', actorName: 'Giám đốc', finalStepName: 'Duyệt' }));
  });

  it('hồ sơ còn chạy: không đóng phiếu, chỉ ghi dấu đã kiểm; Quy trình không trả lời thì bỏ qua êm', async () => {
    const applyProcedureOutcome = jest.fn();
    const saveProcedureProjection = jest.fn().mockResolvedValue(undefined);
    const store = { listProcedureResultsToReconcile: jest.fn().mockResolvedValue([candidate]), applyProcedureOutcome, saveProcedureProjection };
    expect(await appWith(store, reader({ status: 'running' })).reconcileProcedureResults('tenant')).toBe(0);
    expect(applyProcedureOutcome).not.toHaveBeenCalled();
    expect(saveProcedureProjection).toHaveBeenCalledWith('tenant', 'occ-1', 'inst-1', { status: 'running' });
    expect(await appWith(store, reader(null)).reconcileProcedureResults('tenant')).toBe(0);
    expect(await appWith(store).reconcileProcedureResults('tenant')).toBe(0);
  });

  it('mở chi tiết phiếu: hồ sơ đã hoàn thành mà phiếu còn mở thì áp luôn kết quả', async () => {
    const applyProcedureOutcome = jest.fn().mockResolvedValue('applied');
    const occurrence = { id: 'occ-1', status: 'generated', procedureInstanceId: 'inst-1', procedureInstanceCode: 'PR-1', createdAt: '2026-11-29T00:00:00.000Z' };
    const store = {
      listOccurrences: jest.fn(), getOccurrence: jest.fn().mockResolvedValue(occurrence), applyProcedureOutcome, saveProcedureProjection: jest.fn(),
    };
    const app = appWith(store, reader({ instanceId: 'inst-1', status: 'completed', steps: [] }));
    jest.spyOn(app, 'getOccurrence').mockResolvedValue(occurrence as never);
    await app.getProcedureProgress(manager, 'occ-1');
    expect(applyProcedureOutcome).toHaveBeenCalledWith('tenant', expect.objectContaining({ occurrenceId: 'occ-1', status: 'completed' }));
  });
});
