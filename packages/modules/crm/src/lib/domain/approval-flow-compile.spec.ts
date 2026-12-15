import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { validateApprovalFlowSpec } from '@enterprise-platform/contracts-crm';
import { compileApprovalFlow, selectCodesByField } from './approval-flow-compile.js';
import { SAMPLE_QUOTE_FLOW_SPEC } from './approval-flow-sample.js';

const FIXTURE = join(__dirname, '__fixtures__', 'approval-flow-quote.definition.json');
const input = { flowId: '11111111-2222-4333-8444-555555555555', kind: 'QUOTE' as const, name: 'Duyệt báo giá', version: 1, spec: SAMPLE_QUOTE_FLOW_SPEC };

describe('compileApprovalFlow', () => {
  it('sơ đồ mẫu hợp lệ', () => {
    expect(validateApprovalFlowSpec('QUOTE', SAMPLE_QUOTE_FLOW_SPEC)).toEqual([]);
  });

  it('sinh định nghĩa Quy trình đúng như bản mẫu dùng chung với kiểm thử của Quy trình', () => {
    const compiled = compileApprovalFlow(input);
    if (process.env['UPDATE_FIXTURES'] === '1' || !existsSync(FIXTURE)) writeFileSync(FIXTURE, `${JSON.stringify(compiled, null, 2)}\n`);
    expect(compiled).toEqual(JSON.parse(readFileSync(FIXTURE, 'utf8')));
  });

  it('bước S đầu tiên, bước duyệt vai A, điểm rẽ đứng sau bước liền trước và có đúng một nhánh mặc định', () => {
    const compiled = compileApprovalFlow(input);
    expect(compiled.steps[0]).toMatchObject({ key: 'S', order: 1, assignments: [{ role: 'S', subjectType: 'everyone' }] });
    expect(compiled.steps.slice(1).every((step) => step.assignments.every((assignment) => assignment.role === 'A'))).toBe(true);
    expect(compiled.steps.map((step) => step.order)).toEqual([1, 2, 3, 4, 5]);
    const [gateway] = compiled.gateways;
    expect(gateway.afterStepId).toBe('S');
    expect(gateway.branches.map((branch) => [branch.label, branch.isDefault])).toEqual([
      ['Giá trị lớn', false],
      ['Biên thấp hoặc chiết khấu cao', false],
      ['Nhóm khách VIP', false],
      ['Còn lại', true],
    ]);
    // Nhánh không có bước (duyệt thẳng) vẫn hợp lệ; bước chung sau khối điều kiện là điểm hợp.
    expect(gateway.branches[2].stepIds).toEqual([]);
    expect(compiled.steps.at(-1)).toMatchObject({ name: 'Kế toán kiểm tra', approvalMode: 'all' });
  });

  it('nối điều kiện VÀ/HOẶC và dùng toán tử của Quy trình', () => {
    const [gateway] = compileApprovalFlow(input).gateways;
    expect(gateway.branches[0].condition).toEqual({ combinator: 'and', rules: [expect.objectContaining({ operator: 'gte', value: 1_000_000_000 })] });
    expect(gateway.branches[1].condition?.combinator).toBe('or');
    expect(gateway.branches[1].condition?.rules.map((rule) => rule.operator)).toEqual(['lt', 'gt']);
  });

  it('thuộc tính chỉ gồm trường được dùng; trường danh sách có lựa chọn từ điều kiện', () => {
    const { attributes } = compileApprovalFlow(input);
    expect(attributes.map((attribute) => [attribute.code, attribute.type])).toEqual([
      ['tong_gia_tri', 'money'],
      ['bien_loi_nhuan', 'number'],
      ['chiet_khau_binh_quan', 'number'],
      ['nhom_khach_hang', 'select'],
    ]);
    expect(attributes[3].options).toEqual([{ code: 'grp-vip', label: 'Khách VIP' }]);
  });

  it('quản lý trực tiếp mang người dự phòng; người duyệt theo chức danh, đơn vị, người', () => {
    const compiled = compileApprovalFlow(input);
    const byKey = Object.fromEntries(compiled.steps.map((step) => [step.name, step.assignments[0]]));
    expect(byKey['Quản lý trực tiếp duyệt']).toMatchObject({
      subjectType: 'initiator_manager',
      managerFallback: { subjectType: 'user', subjectId: 'u-backup' },
    });
    expect(byKey['Trưởng đơn vị kinh doanh duyệt']).toMatchObject({ subjectType: 'organization_unit', subjectId: 'unit-kd' });
    expect(byKey['Tổng giám đốc duyệt']).toMatchObject({ subjectType: 'position', subjectId: 'pos-tgd' });
    expect(byKey['Kế toán kiểm tra']).toMatchObject({ subjectType: 'user', subjectId: 'u-ketoan-1' });
  });

  it('điều kiện đơn vị được mở rộng sang đơn vị con', () => {
    const spec = {
      nodes: [
        {
          type: 'decision' as const,
          id: 'd',
          branches: [
            {
              id: 'b',
              name: 'Miền Nam',
              match: 'all' as const,
              conditions: [{ id: 'c', field: 'don_vi_nguoi_phu_trach', op: 'in' as const, value: ['unit-nam'] }],
              steps: [{ type: 'step' as const, id: 's', name: 'Duyệt', approvers: [{ type: 'user' as const, id: 'u', label: 'U' }], mode: 'any' as const }],
            },
          ],
          otherwise: [],
        },
      ],
    };
    const context = { unitWithDescendants: (id: string) => [id, `${id}-1`, `${id}-2`] };
    const compiled = compileApprovalFlow({ ...input, spec }, context);
    expect(compiled.gateways[0].branches[0].condition?.rules[0].value).toEqual(['unit-nam', 'unit-nam-1', 'unit-nam-2']);
    expect(compiled.attributes[0].options?.map((option) => option.code)).toEqual(['unit-nam', 'unit-nam-1', 'unit-nam-2']);
    expect([...(selectCodesByField({ ...input, spec }, context).get('don_vi_nguoi_phu_trach') ?? [])]).toEqual(['unit-nam', 'unit-nam-1', 'unit-nam-2']);
  });

  it('khối điều kiện ở cuối và khối điều kiện đứng sau bước duyệt đặt cổng sau đúng bước đó', () => {
    const step = (id: string) => ({ type: 'step' as const, id, name: id, approvers: [{ type: 'user' as const, id: `u-${id}`, label: id }], mode: 'any' as const });
    const decision = (id: string) => ({
      type: 'decision' as const,
      id,
      branches: [{ id: `${id}b`, name: 'x', match: 'all' as const, conditions: [{ id: `${id}c`, field: 'co_dong_tu_do', op: 'is' as const, value: true }], steps: [step(`${id}s`)] }],
      otherwise: [],
    });
    const spec = { nodes: [step('a'), decision('d1'), step('b'), decision('d2')] };
    expect(validateApprovalFlowSpec('QUOTE', spec)).toEqual([]);
    const compiled = compileApprovalFlow({ ...input, spec });
    expect(compiled.gateways.map((gateway) => gateway.afterStepId)).toEqual(['B1', 'B3']);
  });
});

describe('validateApprovalFlowSpec', () => {
  const step = { type: 'step' as const, id: 's', name: 'Duyệt', approvers: [{ type: 'user' as const, id: 'u', label: 'U' }], mode: 'any' as const };

  it('báo thiếu người duyệt, thiếu giá trị điều kiện, hai khối điều kiện liền nhau', () => {
    const decision = (id: string) => ({
      type: 'decision' as const,
      id,
      branches: [{ id: `${id}b`, name: 'Nhánh', match: 'all' as const, conditions: [{ id: `${id}c`, field: 'tong_gia_tri', op: 'gt' as const }], steps: [] }],
      otherwise: [],
    });
    const issues = validateApprovalFlowSpec('QUOTE', { nodes: [decision('d1'), decision('d2'), { ...step, id: 'x', approvers: [] }] }).map((issue) => issue.message);
    expect(issues.some((message) => message.includes('nhập một số'))).toBe(true);
    expect(issues.some((message) => message.includes('liền nhau'))).toBe(true);
    expect(issues.some((message) => message.includes('chưa chọn người duyệt'))).toBe(true);
  });

  it('quản lý trực tiếp cần người thay thế; sơ đồ rỗng hoặc không có bước duyệt bị báo', () => {
    const manager = { ...step, id: 'm', approvers: [{ type: 'manager' as const, label: 'Quản lý' }] };
    expect(validateApprovalFlowSpec('QUOTE', { nodes: [manager] })[0].message).toContain('thay thế');
    expect(validateApprovalFlowSpec('QUOTE', { nodes: [] })[0].message).toContain('chưa có bước nào');
  });

  it('trường không thuộc đối tượng bị từ chối', () => {
    const spec = {
      nodes: [
        { type: 'decision' as const, id: 'd', branches: [{ id: 'b', name: 'n', match: 'all' as const, conditions: [{ id: 'c', field: 'gia_tri_don', op: 'gt' as const, value: 1 }], steps: [step] }], otherwise: [] },
      ],
    };
    expect(validateApprovalFlowSpec('QUOTE', spec).some((issue) => issue.message.includes('không còn dùng được'))).toBe(true);
    expect(validateApprovalFlowSpec('ORDER_CREDIT', spec)).toEqual([]);
  });
});
