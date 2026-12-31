import { validateApprovalFlowSpec, type ApprovalFlowSpec, type ApprovalProgress } from '@enterprise-platform/contracts-crm';
import {
  addBranch,
  addStepToSlot,
  approvalProgressSteps,
  approvalWaitingText,
  blankDecision,
  blankStep,
  canInsertDecision,
  changeConditionField,
  changeConditionOperator,
  describeApprovers,
  describeBranch,
  describeCondition,
  fieldsOf,
  optionsOfField,
  insertNode,
  moveBranch,
  moveNode,
  moveStepInList,
  numberSteps,
  removeBranch,
  removeNode,
  removeStep,
  replaceBranch,
  replaceStep,
} from './approval-flow.model';

const approver = (id: string, label = id) => ({ type: 'user' as const, id, label });
const step = (id: string, name = id) => ({ type: 'step' as const, id, name, approvers: [approver('u1', 'An')], mode: 'any' as const });

const spec = (): ApprovalFlowSpec => ({
  nodes: [
    step('a'),
    {
      type: 'decision',
      id: 'd',
      branches: [
        { id: 'b1', name: 'Lớn', groups: [{ id: 'g1', conditions: [{ id: 'c1', field: 'tong_gia_tri', op: 'gte', value: 1_000_000 }] }], steps: [step('x')] },
        { id: 'b2', name: 'Nhỏ', groups: [{ id: 'g2', conditions: [{ id: 'c2', field: 'bien_loi_nhuan', op: 'lt', value: 10 }] }], steps: [] },
      ],
      otherwise: [step('y')],
    },
    step('z'),
  ],
});

describe('sửa sơ đồ', () => {
  it('chèn, xoá, đổi chỗ nút; không để hai khối điều kiện sát nhau', () => {
    const base = spec();
    expect(insertNode(base, 1, step('n')).nodes.map((node) => node.id)).toEqual(['a', 'n', 'd', 'z']);
    expect(removeNode(base, 'd').nodes.map((node) => node.id)).toEqual(['a', 'z']);
    expect(moveNode(base, 'z', -1).nodes.map((node) => node.id)).toEqual(['a', 'z', 'd']);
    expect(moveNode(base, 'a', -1)).toBe(base);
    expect(canInsertDecision(base, 1)).toBe(false);
    expect(canInsertDecision(base, 2)).toBe(false);
    expect(canInsertDecision(base, 3)).toBe(true);
    expect(canInsertDecision({ nodes: [step('a'), step('z')] }, 1)).toBe(true);
    // Bước nằm giữa hai khối: dời bước đi sẽ làm hai khối sát nhau nên không đổi.
    const sandwich: ApprovalFlowSpec = { nodes: [blankDecision('QUOTE'), step('m'), blankDecision('QUOTE')] };
    expect(moveNode(sandwich, 'm', -1)).toBe(sandwich);
  });

  it('thêm, sửa, xoá, đổi chỗ bước ở trục chính và trong nhánh', () => {
    let current = addStepToSlot(spec(), { decisionId: 'd', branchId: 'b2' }, step('p'));
    current = addStepToSlot(current, { decisionId: 'd', branchId: 'otherwise' }, step('q'));
    const decision = current.nodes[1];
    expect(decision.type === 'decision' && decision.branches[1].steps.map((item) => item.id)).toEqual(['p']);
    expect(decision.type === 'decision' && decision.otherwise.map((item) => item.id)).toEqual(['y', 'q']);
    const renamed = replaceStep(current, { ...step('x'), name: 'Đổi tên' });
    expect(numberSteps(renamed).size).toBe(6);
    expect(JSON.stringify(renamed)).toContain('Đổi tên');
    expect(JSON.stringify(removeStep(current, 'x'))).not.toContain('"id":"x"');
    const moved = moveStepInList(current, 'q', -1);
    const movedDecision = moved.nodes[1];
    expect(movedDecision.type === 'decision' && movedDecision.otherwise.map((item) => item.id)).toEqual(['q', 'y']);
    expect(moveStepInList(current, 'z', -1).nodes.map((node) => node.id)).toEqual(['a', 'z', 'd']);
  });

  it('thêm, sửa, đổi thứ tự, xoá điều kiện; xoá điều kiện cuối thì xoá cả khối', () => {
    let current = addBranch(spec(), 'd', 'QUOTE');
    const decision = current.nodes[1];
    expect(decision.type === 'decision' && decision.branches).toHaveLength(3);
    current = moveBranch(current, 'd', 'b2', -1);
    const reordered = current.nodes[1];
    expect(reordered.type === 'decision' && reordered.branches[0].id).toBe('b2');
    current = replaceBranch(current, 'd', { id: 'b1', name: 'Đã đổi', groups: [], steps: [] });
    expect(JSON.stringify(current)).toContain('Đã đổi');
    const single: ApprovalFlowSpec = { nodes: [{ type: 'decision', id: 'd', branches: [{ id: 'only', name: 'n', groups: [], steps: [] }], otherwise: [] }] };
    expect(removeBranch(single, 'd', 'only').nodes).toEqual([]);
  });

  it('đánh số bước theo thứ tự xuất hiện, cả trong nhánh', () => {
    const numbers = numberSteps(spec());
    expect([...numbers.entries()]).toEqual([['a', 1], ['x', 2], ['y', 3], ['z', 4]]);
  });

  it('khối điều kiện mới hợp lệ khi điền đủ', () => {
    const decision = blankDecision('QUOTE');
    expect(validateApprovalFlowSpec('QUOTE', { nodes: [decision] }).length).toBeGreaterThan(0);
    expect(blankStep().approvers).toEqual([]);
  });
});

describe('mô tả bằng chữ', () => {
  it('điều kiện số, tiền, danh sách, có/không, khoảng', () => {
    expect(describeCondition('QUOTE', { id: 'c', field: 'tong_gia_tri', op: 'gte', value: 1_500_000_000 })).toBe('Giá trị báo giá (sau VAT) ≥ 1.500.000.000 đ');
    expect(describeCondition('QUOTE', { id: 'c', field: 'bien_loi_nhuan', op: 'lt', value: 12.5 })).toBe('Biên lợi nhuận < 12,5%');
    expect(describeCondition('QUOTE', { id: 'c', field: 'nhom_khach_hang', op: 'in', value: ['g1', 'g2'], valueLabels: { g1: 'VIP', g2: 'Lẻ' } })).toBe('Nhóm khách hàng thuộc VIP, Lẻ');
    expect(describeCondition('QUOTE', { id: 'c', field: 'co_dong_tu_do', op: 'is', value: true })).toBe('Có dòng hàng tự do: Có');
    expect(describeCondition('QUOTE', { id: 'c', field: 'tong_gia_tri', op: 'between', value: 1_000_000, valueTo: 5_000_000 })).toBe('Giá trị báo giá (sau VAT) từ 1.000.000 đ đến dưới 5.000.000 đ');
    expect(describeCondition('BUSINESS_PLAN', { id: 'c', field: 'loi_nhuan', op: 'gte', value: 5_000_000 })).toBe('Lợi nhuận ≥ 5.000.000 đ');
    expect(describeCondition('BUSINESS_PLAN', { id: 'c', field: 'pakd_dat_toi_thieu', op: 'is', value: false })).toBe('Đảm bảo lợi nhuận tối thiểu: Không');
    expect(describeCondition('QUOTE', { id: 'c', field: 'khong_co', op: 'eq', value: 1 })).toBe('Trường không còn dùng được');
    // Nhóm nối "và" trong nhóm, "hoặc" giữa các nhóm.
    const branch = {
      id: 'b',
      name: 'x',
      groups: [
        { id: 'g1', conditions: [{ id: '1', field: 'co_dong_tu_do', op: 'is' as const, value: true }, { id: '2', field: 'tong_gia_tri', op: 'lte' as const, value: 1_000_000_000 }] },
        { id: 'g2', conditions: [{ id: '3', field: 'nguoi_tao_thuoc', op: 'in' as const, value: ['u1'], valueLabels: { u1: 'Công ty › Phòng thí nghiệm' } }] },
      ],
      steps: [],
    };
    expect(describeBranch('QUOTE', branch)).toBe('(Có dòng hàng tự do: Có và Giá trị báo giá (sau VAT) ≤ 1.000.000.000 đ) hoặc (Người tạo thuộc đơn vị/chức danh thuộc Công ty › Phòng thí nghiệm)');
    expect(describeBranch('QUOTE', { ...branch, groups: [branch.groups[0]] })).toContain(' và ');
    expect(describeBranch('QUOTE', { ...branch, groups: [] })).toBe('Chưa có điều kiện');
    expect(describeCondition('QUOTE', { id: 'x', field: 'nhom_khach_hang', op: 'not_in', value: ['a'], valueLabels: { a: 'Lẻ' } })).toBe('Nhóm khách hàng không thuộc Lẻ');
    expect(describeCondition('CONTRACT', { id: 'x', field: 'loai_hop_dong', op: 'is', value: 'SALE' })).toBe('Loại hợp đồng là SALE');
  });

  it('người duyệt: một người, nhiều người một-trong, tất cả, chưa chọn', () => {
    expect(describeApprovers({ ...step('s'), approvers: [] })).toBe('Chưa chọn người duyệt');
    expect(describeApprovers({ ...step('s'), approvers: [{ type: 'unit', id: 'u', label: 'Phòng KD' }] })).toBe('Trưởng Phòng KD');
    expect(describeApprovers({ ...step('s'), approvers: [approver('1', 'An'), approver('2', 'Bình')], mode: 'any' })).toBe('An / Bình (một trong)');
    expect(describeApprovers({ ...step('s'), approvers: [approver('1', 'An'), approver('2', 'Bình')], mode: 'all' })).toBe('An + Bình (tất cả)');
  });

  it('đổi trường và phép so sánh giữ dữ liệu hợp lý', () => {
    const base = { id: 'c', field: 'tong_gia_tri', op: 'between' as const, value: 1, valueTo: 2 };
    expect(changeConditionField('QUOTE', base, 'co_dong_tu_do')).toEqual({ id: 'c', field: 'co_dong_tu_do', op: 'is', value: true });
    expect(changeConditionField('QUOTE', base, 'nhom_khach_hang')).toMatchObject({ op: 'in', value: [] });
    expect(changeConditionField('QUOTE', base, 'nguoi_tao_thuoc')).toMatchObject({ op: 'in', value: [] });
    expect(changeConditionOperator(base, 'gt')).toEqual({ id: 'c', field: 'tong_gia_tri', op: 'gt', value: 1 });
    const list = changeConditionOperator({ id: 'c', field: 'nhom_khach_hang', op: 'is', value: 'g1' }, 'in');
    expect(list.value).toEqual(['g1']);
    expect(changeConditionOperator({ ...list, op: 'in' }, 'is').value).toBe('g1');
    // 'không thuộc' cũng là danh sách
    expect(changeConditionOperator({ id: 'c', field: 'nhom_khach_hang', op: 'is', value: 'g1' }, 'not_in').value).toEqual(['g1']);
  });
});

describe('danh mục lựa chọn của trường', () => {
  const catalog = {
    people: [{ id: 'u1', name: 'An' }],
    positions: [],
    units: [],
    customerGroups: [{ id: 'g1', name: 'VIP' }],
    quoteTypes: [{ id: 't1', name: 'Thiết bị' }],
  };
  it('trường danh sách lấy từ danh mục hoặc lựa chọn cố định (loại hợp đồng, nguồn đơn)', () => {
    const field = (kind: 'QUOTE' | 'CONTRACT' | 'ORDER', code: string) => fieldsOf(kind).find((item) => item.code === code) as NonNullable<ReturnType<typeof fieldsOf>[number]>;
    expect(optionsOfField(field('QUOTE', 'nhom_khach_hang'), catalog)).toEqual([{ value: 'g1', label: 'VIP' }]);
    expect(optionsOfField(field('QUOTE', 'nguoi_tao'), catalog)).toEqual([{ value: 'u1', label: 'An' }]);
    expect(optionsOfField(field('CONTRACT', 'loai_hop_dong'), undefined).map((option) => option.value)).toEqual(['SALE', 'FRAMEWORK', 'PRINCIPLE']);
    expect(optionsOfField(field('ORDER', 'nguon_don'), undefined).map((option) => option.value)).toEqual(['QUOTE', 'CONTRACT', 'DIRECT']);
    expect(optionsOfField(field('QUOTE', 'tong_gia_tri'), catalog)).toEqual([]);
  });
});

describe('tiến trình duyệt', () => {
  const progress = (patch: Partial<ApprovalProgress> = {}): ApprovalProgress => ({
    flowName: 'Luồng A',
    instanceCode: 'PR-1',
    status: 'running',
    branchLabel: 'Giá trị lớn',
    steps: [
      { name: 'Giám đốc duyệt', assignee: 'Giám đốc', state: 'done' },
      { name: 'Kế toán kiểm tra', assignee: 'Kế toán', state: 'current' },
      { name: 'Cuối', assignee: 'X', state: 'waiting' },
    ],
    ...patch,
  });

  it('thanh bước: gửi duyệt xong, các bước, kết quả chưa tới', () => {
    expect(approvalProgressSteps(progress()).map((item) => [item.label, item.state])).toEqual([
      ['Gửi duyệt', 'done'],
      ['Giám đốc duyệt', 'done'],
      ['Kế toán kiểm tra', 'current'],
      ['Cuối', 'pending'],
      ['Duyệt xong', 'pending'],
    ]);
    expect(approvalWaitingText(progress())).toBe('Đang chờ Kế toán (Kế toán kiểm tra)');
  });

  it('đã duyệt, bị từ chối, đã huỷ', () => {
    expect(approvalProgressSteps(progress({ status: 'completed' })).at(-1)).toMatchObject({ label: 'Đã duyệt', state: 'done' });
    expect(approvalProgressSteps(progress({ status: 'rejected' })).at(-1)).toMatchObject({ label: 'Bị từ chối', state: 'rejected' });
    expect(approvalProgressSteps(progress({ status: 'cancelled' })).at(-1)).toMatchObject({ label: 'Đã huỷ', state: 'rejected' });
    expect(approvalWaitingText(progress({ status: 'completed' }))).toBe('');
  });
});
