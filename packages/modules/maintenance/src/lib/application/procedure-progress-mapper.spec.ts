import type { MaintenanceOccurrence } from '@enterprise-platform/contracts-maintenance';
import { mapProcedureProgress, normalizeStepStatus, normalizeTaskStatus, projectionProgress } from './procedure-progress-mapper.js';

const NOW = new Date('2026-11-29T05:00:00.000Z');
const occurrence = (overrides: Partial<MaintenanceOccurrence> = {}): MaintenanceOccurrence => ({
  id: 'occ-1', kind: 'preventive', title: 'Bảo trì MBA', assetCode: 'MBA-T1', dueAt: '2026-11-29T00:00:00.000Z', priority: 'Normal',
  status: 'generated', createdAt: '2026-11-01T00:00:00.000Z', procedureInstanceId: 'inst-1', procedureInstanceCode: 'PR-1',
  procedure: { attempt: 1, instanceId: 'inst-1', instanceCode: 'PR-1', status: 'running', currentStepName: 'Thực hiện', updatedAt: '2026-11-28T00:00:00.000Z' },
  ...overrides,
});

describe('chuẩn hoá trạng thái bước', () => {
  it.each([
    ['pending', 'pending'], ['active', 'in_progress'], ['ready', 'ready'], ['completed', 'completed'], ['returned', 'pending'],
    ['rejected', 'rejected'], ['cancelled', 'cancelled'], ['skipped', 'skipped'], ['lạ', 'pending'], [undefined, 'pending'],
  ])('%s -> %s', (raw, expected) => expect(normalizeStepStatus(raw)).toBe(expected));
});

describe('ánh xạ tiến độ đọc trực tiếp từ Quy trình', () => {
  const live = {
    instanceId: 'inst-1', instanceCode: 'PR-1', status: 'running', currentStepId: 's2', currentStepName: 'Quản lý xác nhận',
    currentAssigneeName: 'Trưởng phòng KT',
    steps: [
      { id: 's2', name: 'Quản lý xác nhận', status: 'active', order: 2, roleTitle: 'Duyệt' },
      { id: 's1', name: 'Thực hiện', status: 'completed', order: 1, roleTitle: 'Thực hiện', completedByName: 'Tài', completedAt: '2026-11-29T01:00:00.000Z' },
    ],
    subtasks: [
      { id: 't1', title: 'Đo cách điện', done: true, doneByName: 'Tài' },
      { id: 't2', title: 'Vệ sinh', done: false },
    ],
    progress: { completed: 1, total: 3, isEstimate: true },
  };

  it('bước sắp theo thứ tự, trạng thái chuẩn hoá, checklist từ subtasks, tổng ước lượng', () => {
    const { progress } = mapProcedureProgress(live, occurrence(), NOW);
    expect(progress.source).toBe('live');
    expect(progress.steps.map((step) => [step.id, step.status])).toEqual([['s1', 'completed'], ['s2', 'in_progress']]);
    expect(progress.checklist).toHaveLength(2);
    expect(progress.stepsEstimated).toBe(true);
    expect(progress.summary).toMatchObject({
      status: 'running', currentStepName: 'Quản lý xác nhận', currentAssigneeLabel: 'Trưởng phòng KT',
      stepsDone: 1, stepsTotal: 3, checklistDone: 1, checklistTotal: 2,
    });
  });

  it('khác bản chiếu thì trả cập nhật cho bản chiếu; y hệt thì không', () => {
    const first = mapProcedureProgress(live, occurrence(), NOW);
    expect(first.projection).toMatchObject({ status: 'running', stepName: 'Quản lý xác nhận', stepsDone: 1, stepsTotal: 3, checklistTotal: 2 });
    const same = mapProcedureProgress(live, occurrence({ procedure: first.progress.summary }), NOW);
    expect(same.projection).toBeUndefined();
  });

  it('hồ sơ bị từ chối: lý do, người từ chối và bước nằm trong rejection', () => {
    const { progress, projection } = mapProcedureProgress(
      { ...live, status: 'rejected', rejection: { reason: 'Thiếu biên bản đo', byName: 'Quản lý A', stepName: 'Quản lý xác nhận' } },
      occurrence(),
      NOW,
    );
    expect(progress.rejection).toMatchObject({ reason: 'Thiếu biên bản đo', byName: 'Quản lý A' });
    expect(progress.summary.status).toBe('rejected');
    expect(progress.summary.currentAssigneeLabel).toBeUndefined();
    expect(projection).toMatchObject({ status: 'rejected', rejectionReason: 'Thiếu biên bản đo' });
  });

  it('thiếu trường tuỳ chọn thì bỏ qua êm', () => {
    const { progress } = mapProcedureProgress({ instanceId: 'inst-1' }, occurrence(), NOW);
    expect(progress.steps).toEqual([]);
    expect(progress.checklist).toEqual([]);
    expect(progress.summary.status).toBe('running');
    expect(progress.summary.currentStepName).toBe('Thực hiện');
  });
});

describe('đầu việc con đủ trường (ai làm gì, lúc nào)', () => {
  const base = { instanceId: 'inst-1', status: 'running', progress: { completed: 0, total: 3 } };
  const subtasks = [
    { id: 't1', title: 'Vệ sinh', status: 'completed', done: true, doneAt: '2026-11-29T02:00:00.000Z', doneByName: 'Tài', assigneeId: 'u1', assigneeName: 'Tài', weight: 30, dueAt: '2026-11-30T00:00:00.000Z', stepName: 'Thực hiện', assignedByName: 'Trưởng ca', evidenceCount: 2 },
    { id: 't2', title: 'Siết đầu cốt', status: 'in_progress', done: false, assigneeName: 'Lan', weight: 50 },
    { id: 't3', title: 'Đo cách điện', status: 'open', done: false, weight: 20 },
    { id: 't4', title: 'Việc thừa', status: 'cancelled', done: false, assigneeName: 'Hùng', weight: 0 },
  ];

  it('ánh xạ đủ trường, giữ thứ tự nhận được, việc đã huỷ vẫn có mặt', () => {
    const { progress } = mapProcedureProgress({ ...base, subtasks }, occurrence(), NOW);
    expect(progress.checklist.map((item) => [item.id, item.status])).toEqual([['t1', 'completed'], ['t2', 'in_progress'], ['t3', 'open'], ['t4', 'cancelled']]);
    expect(progress.checklist[0]).toMatchObject({
      done: true, doneByName: 'Tài', assigneeId: 'u1', assigneeName: 'Tài', weight: 30, dueAt: '2026-11-30T00:00:00.000Z',
      stepName: 'Thực hiện', assignedByName: 'Trưởng ca', evidenceCount: 2,
    });
    expect(progress.checklist[3]).toMatchObject({ done: false, assigneeName: 'Hùng', weight: 0 });
  });

  it('x/y của tóm tắt và bản chiếu chỉ tính việc chưa huỷ', () => {
    const { progress, projection } = mapProcedureProgress({ ...base, subtasks }, occurrence(), NOW);
    expect(progress.summary).toMatchObject({ checklistDone: 1, checklistTotal: 3 });
    expect(projection).toMatchObject({ checklistDone: 1, checklistTotal: 3 });
  });

  it('Quy trình bản cũ không có trường mới: suy trạng thái từ done, bỏ qua trường lạ', () => {
    const { progress } = mapProcedureProgress({ ...base, subtasks: [{ id: 'a', title: 'A', done: true }, { id: 'b', title: 'B', status: 'lạ', weight: -5, evidenceCount: -1 }] }, occurrence(), NOW);
    expect(progress.checklist.map((item) => item.status)).toEqual(['completed', 'open']);
    expect(progress.checklist[1]).toMatchObject({ done: false, weight: undefined, evidenceCount: undefined, assigneeName: undefined });
  });

  it('việc huỷ không bao giờ được tính là xong dù Quy trình gửi done', () => {
    const { progress } = mapProcedureProgress({ ...base, subtasks: [{ id: 'a', title: 'A', status: 'cancelled', done: true }] }, occurrence(), NOW);
    expect(progress.checklist[0]).toMatchObject({ status: 'cancelled', done: false });
    expect(progress.summary).toMatchObject({ checklistDone: 0, checklistTotal: 0 });
  });

  it('plannedTasks: chuyển tiếp khi có số đầu việc mẫu, bỏ khi rỗng hoặc không hợp lệ', () => {
    const planned = mapProcedureProgress({ ...base, subtasks: [], plannedTasks: { stepName: 'Thực hiện bảo trì', count: 4 } }, occurrence(), NOW).progress;
    expect(planned.plannedTasks).toEqual({ stepName: 'Thực hiện bảo trì', count: 4 });
    expect(planned.checklist).toEqual([]);
    expect(mapProcedureProgress({ ...base, plannedTasks: { stepName: 'X', count: 0 } }, occurrence(), NOW).progress.plannedTasks).toBeUndefined();
    expect(mapProcedureProgress(base, occurrence(), NOW).progress.plannedTasks).toBeUndefined();
    expect(mapProcedureProgress({ ...base, plannedTasks: { count: 2 } }, occurrence(), NOW).progress.plannedTasks).toEqual({ stepName: 'Thực hiện', count: 2 });
  });

  it('chuẩn hoá trạng thái đầu việc', () => {
    expect(normalizeTaskStatus('in_progress', false)).toBe('in_progress');
    expect(normalizeTaskStatus(undefined, true)).toBe('completed');
    expect(normalizeTaskStatus('xyz', false)).toBe('open');
  });
});

describe('khi không đọc được Quy trình', () => {
  it('trả bản chiếu đã lưu, không bước, nguồn projection', () => {
    const progress = projectionProgress(occurrence({ procedure: { attempt: 2, instanceId: 'inst-1', instanceCode: 'PR-1', status: 'rejected', rejectionReason: 'Thiếu ảnh', updatedAt: 'x' } }), NOW);
    expect(progress).toMatchObject({ source: 'projection', steps: [], checklist: [], rejection: { reason: 'Thiếu ảnh' } });
    expect(progress.plannedTasks).toBeUndefined();
    expect(progress.summary.attempt).toBe(2);
  });

  it('phiếu chưa có bản chiếu: dựng tóm tắt tối thiểu', () => {
    const progress = projectionProgress(occurrence({ procedure: undefined }), NOW);
    expect(progress.summary).toMatchObject({ instanceId: 'inst-1', instanceCode: 'PR-1', status: 'running', attempt: 1 });
  });
});
