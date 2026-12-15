import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { approvalFlowField, validateApprovalFlowSpec } from '@enterprise-platform/contracts-crm';
import { ApprovalFlowCompileError, compileApprovalFlow, orgAttributeCode } from './approval-flow-compile.js';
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
    expect(compiled.steps.map((step) => step.order)).toEqual([1, 2, 3, 4, 5, 6]);
    const [gateway] = compiled.gateways;
    expect(gateway.afterStepId).toBe('S');
    expect(gateway.branches.map((branch) => [branch.label, branch.isDefault])).toEqual([
      ['Giá trị lớn', false],
      ['Biên thấp hoặc chiết khấu cao (nhóm 1)', false],
      ['Biên thấp hoặc chiết khấu cao (nhóm 2)', false],
      ['Nhóm khách VIP', false],
      ['Phòng thí nghiệm, đơn nhỏ', false],
      ['Khách lẻ, không phải miền Nam', false],
      ['Còn lại', true],
    ]);
    // Nhiều nhóm (HOẶC) tách thành nhiều nhánh, mỗi nhánh một bản sao bước.
    expect(gateway.branches[1].stepIds).toHaveLength(1);
    expect(gateway.branches[2].stepIds).toHaveLength(1);
    expect(gateway.branches[1].stepIds[0]).not.toBe(gateway.branches[2].stepIds[0]);
    // Nhánh không có bước (duyệt thẳng) vẫn hợp lệ; bước chung sau khối điều kiện là điểm hợp.
    expect(gateway.branches[3].stepIds).toEqual([]);
    expect(compiled.steps.at(-1)).toMatchObject({ name: 'Kế toán kiểm tra', approvalMode: 'all' });
  });

  it('nhóm là VÀ: mọi dòng của nhóm nằm chung một nhánh; mỗi nhóm HOẶC là một nhánh', () => {
    const [gateway] = compileApprovalFlow(input).gateways;
    expect(gateway.branches[0].condition).toEqual({ combinator: 'and', rules: [expect.objectContaining({ operator: 'gte', value: 1_000_000_000 })] });
    expect(gateway.branches[1].condition?.rules.map((rule) => ('operator' in rule ? rule.operator : ''))).toEqual(['lt']);
    expect(gateway.branches[2].condition?.rules.map((rule) => ('operator' in rule ? rule.operator : ''))).toEqual(['gt']);
    expect(gateway.branches[4].condition?.combinator).toBe('and');
    expect(gateway.branches[4].condition?.rules).toHaveLength(2);
  });

  it('"thuộc đơn vị/chức danh" thành công thức max của các thuộc tính 0/1; "không thuộc" là nhỏ hơn 1', () => {
    const { gateways, attributes } = compileApprovalFlow(input);
    const member = gateways[0].branches[4].condition?.rules[0];
    expect(member).toMatchObject({ kind: 'formula', operator: 'gte', left: `max([${orgAttributeCode('nguoi_tao_thuoc', 'unit-tn')}], [${orgAttributeCode('nguoi_tao_thuoc', 'pos-pho')}])`, right: '1' });
    const notMember = gateways[0].branches[5].condition?.rules[2];
    expect(notMember).toMatchObject({ kind: 'formula', operator: 'lt', left: `[${orgAttributeCode('nguoi_tao_thuoc', 'unit-tn')}]` });
    expect(attributes.filter((attribute) => attribute.code.startsWith('ntt_')).map((attribute) => [attribute.code, attribute.type])).toEqual([
      ['ntt_unittn', 'number'],
      ['ntt_pospho', 'number'],
    ]);
  });

  it('"không thuộc" của danh sách là không bằng từng giá trị; trong khoảng có cận trên', () => {
    const rules = compileApprovalFlow(input).gateways[0].branches[5].condition?.rules ?? [];
    expect(rules.filter((rule) => 'operator' in rule && rule.operator === 'is_not').map((rule) => ('value' in rule ? rule.value : null))).toEqual(['grp-vip', 'grp-dn']);
    expect(rules.at(-1)).toMatchObject({ operator: 'between', value: 20_000_000, valueTo: 30_000_000 });
  });

  it('thuộc tính chỉ gồm trường được dùng; trường danh sách có lựa chọn từ điều kiện', () => {
    const { attributes } = compileApprovalFlow(input);
    expect(attributes.filter((attribute) => !attribute.code.startsWith('ntt_')).map((attribute) => [attribute.code, attribute.type])).toEqual([
      ['tong_gia_tri', 'money'],
      ['bien_loi_nhuan', 'number'],
      ['chiet_khau_binh_quan', 'number'],
      ['nhom_khach_hang', 'select'],
    ]);
    expect(attributes.find((attribute) => attribute.code === 'nhom_khach_hang')?.options).toEqual([
      { code: 'grp-vip', label: 'Khách VIP' },
      { code: 'grp-dn', label: 'Đại lý' },
      { code: '__none__', label: '(Chưa có)' },
    ]);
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

  it('giá trị chưa VAT và sau VAT là hai trường riêng, đều biên dịch thành thuộc tính tiền', () => {
    const condition = (id: string, field: string) => ({ id, field, op: 'lt' as const, value: 1_000_000_000 });
    const step = { type: 'step' as const, id: 's', name: 'Duyệt', approvers: [{ type: 'user' as const, id: 'u', label: 'U' }], mode: 'any' as const };
    const spec = {
      nodes: [
        {
          type: 'decision' as const,
          id: 'd',
          branches: [{ id: 'b', name: 'Nhỏ', groups: [{ id: 'g', conditions: [condition('c1', 'gia_tri_chua_vat'), condition('c2', 'tong_gia_tri')] }], steps: [step] }],
          otherwise: [],
        },
      ],
    };
    expect(validateApprovalFlowSpec('QUOTE', spec)).toEqual([]);
    expect(approvalFlowField('QUOTE', 'gia_tri_chua_vat')?.label).toBe('Giá trị báo giá (chưa VAT)');
    expect(approvalFlowField('QUOTE', 'tong_gia_tri')?.label).toBe('Giá trị báo giá (sau VAT)');
    expect(approvalFlowField('ORDER', 'gia_tri_don_chua_vat')?.type).toBe('money');
    const { attributes } = compileApprovalFlow({ ...input, spec });
    expect(attributes.map((attribute) => [attribute.code, attribute.type])).toEqual([
      ['gia_tri_chua_vat', 'money'],
      ['tong_gia_tri', 'money'],
    ]);
  });

  it('quá nhiều nhánh sau khi tách nhóm HOẶC thì báo lỗi rõ', () => {
    const group = (id: string) => ({ id, conditions: [{ id: `${id}c`, field: 'co_dong_tu_do', op: 'is' as const, value: true }] });
    const spec = {
      nodes: [
        {
          type: 'decision' as const,
          id: 'd',
          branches: [{ id: 'b', name: 'Quá nhiều', groups: Array.from({ length: 20 }, (_, index) => group(`g${index}`)), steps: [] }],
          otherwise: [],
        },
      ],
    };
    expect(() => compileApprovalFlow({ ...input, spec })).toThrow(ApprovalFlowCompileError);
  });

  it('khối điều kiện ở cuối và khối điều kiện đứng sau bước duyệt đặt cổng sau đúng bước đó', () => {
    const step = (id: string) => ({ type: 'step' as const, id, name: id, approvers: [{ type: 'user' as const, id: `u-${id}`, label: id }], mode: 'any' as const });
    const decision = (id: string) => ({
      type: 'decision' as const,
      id,
      branches: [{ id: `${id}b`, name: 'x', groups: [{ id: `${id}g`, conditions: [{ id: `${id}c`, field: 'co_dong_tu_do', op: 'is' as const, value: true }] }], steps: [step(`${id}s`)] }],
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
      branches: [{ id: `${id}b`, name: 'Nhánh', groups: [{ id: `${id}g`, conditions: [{ id: `${id}c`, field: 'tong_gia_tri', op: 'gt' as const }] }], steps: [] }],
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
        { type: 'decision' as const, id: 'd', branches: [{ id: 'b', name: 'n', groups: [{ id: 'g', conditions: [{ id: 'c', field: 'gia_tri_don', op: 'gt' as const, value: 1 }] }], steps: [step] }], otherwise: [] },
      ],
    };
    expect(validateApprovalFlowSpec('QUOTE', spec).some((issue) => issue.message.includes('không còn dùng được'))).toBe(true);
    expect(validateApprovalFlowSpec('ORDER_CREDIT', spec)).toEqual([]);
  });
});
