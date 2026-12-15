import { buildApprovalProgress, type ProcedureStepOverview } from './approval-flow-progress.js';

const overview = (extra: Partial<ProcedureStepOverview> = {}): ProcedureStepOverview => ({
  instanceCode: 'PR-1',
  status: 'running',
  steps: [
    { id: 's0', name: 'Người lập gửi duyệt', order: 1, status: 'completed', roleStage: null, assigneeLabel: 'Mọi người' },
    { id: 's1', name: 'Giám đốc duyệt', order: 2, status: 'active', roleStage: 'A', assigneeLabel: 'Giám đốc' },
    { id: 's2', name: 'Trưởng đơn vị duyệt', order: 3, status: 'pending', roleStage: 'A', assigneeLabel: 'Trưởng KD' },
    { id: 's3', name: 'Kế toán kiểm tra', order: 4, status: 'pending', roleStage: 'A', assigneeLabel: 'Kế toán' },
  ],
  gateways: [
    {
      id: 'g1',
      afterStepId: 's0',
      chosenBranchId: 'b1',
      branches: [
        { id: 'b1', label: 'Giá trị lớn', isDefault: false, stepIds: ['s1'] },
        { id: 'b2', label: 'Biên thấp', isDefault: false, stepIds: ['s2'] },
        { id: 'b3', label: 'Còn lại', isDefault: true, stepIds: [] },
      ],
    },
  ],
  ...extra,
});

describe('buildApprovalProgress', () => {
  it('bỏ bước người lập, chỉ giữ bước trên nhánh đã chọn và bước chung sau điểm hợp', () => {
    const progress = buildApprovalProgress(overview(), 'Luồng A');
    expect(progress.steps.map((step) => [step.name, step.state])).toEqual([
      ['Giám đốc duyệt', 'current'],
      ['Kế toán kiểm tra', 'waiting'],
    ]);
    expect(progress).toMatchObject({ flowName: 'Luồng A', instanceCode: 'PR-1', status: 'running', branchLabel: 'Giá trị lớn' });
  });

  it('điểm rẽ chưa tới: không liệt kê bước của nhánh nào', () => {
    const base = overview();
    const progress = buildApprovalProgress(
      overview({
        gateways: [{ ...(base.gateways?.[0] as NonNullable<ProcedureStepOverview['gateways']>[number]), chosenBranchId: undefined }],
      }),
      'A',
    );
    expect(progress.steps.map((step) => step.name)).toEqual(['Kế toán kiểm tra']);
    expect(progress.branchLabel).toBeNull();
  });

  it('nhánh mặc định hiện là "Còn lại"; hồ sơ bị từ chối đánh dấu bước bị từ chối', () => {
    const progress = buildApprovalProgress(
      overview({
        status: 'rejected',
        steps: [
          { id: 's0', name: 'Người lập gửi duyệt', order: 1, status: 'completed', roleStage: null, assigneeLabel: '' },
          { id: 's1', name: 'Giám đốc duyệt', order: 2, status: 'rejected', roleStage: 'A', assigneeLabel: 'Giám đốc' },
        ],
        gateways: [{ id: 'g1', afterStepId: 's0', chosenBranchId: 'b3', branches: [{ id: 'b3', label: 'x', isDefault: true, stepIds: ['s1'] }] }],
      }),
      'A',
    );
    expect(progress.steps).toEqual([{ name: 'Giám đốc duyệt', assignee: 'Giám đốc', state: 'rejected' }]);
    expect(progress.branchLabel).toBe('Còn lại');
  });
});
