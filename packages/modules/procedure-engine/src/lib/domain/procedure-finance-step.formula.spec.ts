import type {
  CreateProcedureStepInput,
  ProcedureAttributeDefinition,
  ProcedureDefinition,
  ProcedureInstance,
  ProcedureInstanceStep,
  ProcedureStepDefinition,
  ProcedureStepIntegration,
} from '@enterprise-platform/contracts-procedure-engine';
import {
  collectFinanceStepIssues,
  normalizeStepIntegrations,
  resolveFinanceVoucherValues,
  validateStepIntegrationDraft,
} from './procedure-finance-step.js';

const attribute = (code: string, type: ProcedureAttributeDefinition['type']): ProcedureAttributeDefinition => ({
  id: `attr-${code}`,
  code,
  name: code,
  type,
  required: false,
});

const integration = (extra: Partial<ProcedureStepIntegration> = {}): ProcedureStepIntegration => ({
  module: 'finance',
  action: 'voucher',
  voucherKind: 'PAYMENT',
  ...extra,
});

/** B1 (người lập, nhập chi phí và ghi chú) → TC (bước Tài chính). Thuộc tính cấp quy trình: phi, ty_le. */
function definitionWith(finance: ProcedureStepIntegration): ProcedureDefinition {
  const steps: ProcedureStepDefinition[] = [
    {
      id: 's1',
      key: 'B1',
      order: 1,
      name: 'Lập đề nghị',
      assignments: [{ id: 'a1', role: 'S', subjectType: 'user', subjectId: 'u1' }],
      attributes: [attribute('chi_phi', 'money'), attribute('ghi_chu', 'text')],
    },
    {
      id: 's2',
      key: 'TC',
      order: 2,
      name: 'Kế toán chi',
      assignments: [{ id: 'a2', role: 'R', subjectType: 'user', subjectId: 'u2' }],
      integration: finance,
    },
  ];
  return {
    id: 'd1',
    code: 'D1',
    name: 'Đề xuất chi',
    kind: 'process',
    status: 'draft',
    versionNumber: 1,
    steps,
    attributes: [attribute('phi', 'number'), attribute('ty_le', 'percent'), attribute('mo_ta', 'text')],
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  } as unknown as ProcedureDefinition;
}

const messages = (finance: ProcedureStepIntegration) =>
  collectFinanceStepIssues(definitionWith(finance)).errors.map((issue) => issue.message);

describe('bước Tài chính: công thức cho Số tiền, lưu nháp', () => {
  const draft = (value: unknown) =>
    ({ key: 'TC', order: 2, name: 'Kế toán chi', assignments: [], integration: value }) as unknown as CreateProcedureStepInput;

  it('nhận công thức dạng chuỗi cho trường số tiền', () => {
    expect(() => validateStepIntegrationDraft(draft(integration({ formulas: { amount: '[chi_phi] * 1.1' } })))).not.toThrow();
  });

  it('từ chối trường không tính được bằng công thức, công thức không phải chuỗi hoặc quá dài', () => {
    expect(() => validateStepIntegrationDraft(draft({ ...integration(), formulas: { content: '[a]' } }))).toThrow('không tính được bằng công thức');
    expect(() => validateStepIntegrationDraft(draft({ ...integration(), formulas: { amount: 5 } }))).toThrow('tối đa 500');
    expect(() => validateStepIntegrationDraft(draft({ ...integration(), formulas: { amount: '1 +'.repeat(300) } }))).toThrow('tối đa 500');
    expect(() => validateStepIntegrationDraft(draft({ ...integration(), formulas: [] }))).toThrow('bảng công thức không hợp lệ');
  });

  it('chuẩn hoá giữ công thức đã cắt khoảng trắng và bỏ công thức rỗng', () => {
    const steps = definitionWith(integration({ formulas: { amount: '  [chi_phi] + [phi]  ' } })).steps;
    normalizeStepIntegrations(steps);
    expect(steps[1]?.integration?.formulas).toEqual({ amount: '[chi_phi] + [phi]' });

    const empty = definitionWith(integration({ formulas: { amount: '   ' } })).steps;
    normalizeStepIntegrations(empty);
    expect(empty[1]?.integration?.formulas).toBeUndefined();
  });
});

describe('bước Tài chính: công thức cho Số tiền, kiểm lúc công bố', () => {
  it('công thức hợp lệ trên thuộc tính số cấp quy trình và cấp bước: không lỗi, không đòi ánh xạ Số tiền', () => {
    expect(messages(integration({ formulas: { amount: '[B1.chi_phi] * (1 + [ty_le] / 100) + [phi]' } }))).toEqual([]);
  });

  it('sai cú pháp: báo lỗi kèm vị trí', () => {
    const [message] = messages(integration({ formulas: { amount: '[phi] +' } }));
    expect(message).toContain('công thức “Số tiền”');
    expect(message).toContain('sai cú pháp');
  });

  it('biến không tồn tại, bước lạ, hoặc kiểu không phải số: báo lỗi', () => {
    expect(messages(integration({ formulas: { amount: '[khong_co]' } }))[0]).toContain('không tồn tại');
    expect(messages(integration({ formulas: { amount: '[B9.chi_phi]' } }))[0]).toContain('bước “B9” không tồn tại');
    expect(messages(integration({ formulas: { amount: '[B1.ghi_chu]' } }))[0]).toContain('không dùng được');
    expect(messages(integration({ formulas: { amount: '[mo_ta]' } }))[0]).toContain('không dùng được');
  });

  it('biến thuộc chính bước Tài chính: báo lỗi vì chưa nhập trước bước', () => {
    expect(messages(integration({ formulas: { amount: '[TC.chi_phi]' } }))[0]).toContain('không chắc chắn đã đi qua');
  });

  it('không có công thức và không có thuộc tính số tiền khớp: vẫn đòi ánh xạ như trước (hồi quy)', () => {
    expect(messages(integration())[0]).toContain('cần thuộc tính số tiền');
  });
});

describe('bước Tài chính: công thức cho Số tiền, giá trị gửi sang Tài chính', () => {
  const financeStep = {
    id: 'si-2',
    definitionStepId: 's2',
    key: 'TC',
    order: 2,
    name: 'Kế toán chi',
    status: 'active',
    currentRoleStage: 'R',
    assignments: [],
  } as unknown as ProcedureInstanceStep;

  const instanceWith = (
    finance: ProcedureStepIntegration,
    values: Record<string, { type: 'money' | 'number' | 'percent' | 'text'; value: number | string }>,
  ): { instance: ProcedureInstance; step: ProcedureInstanceStep } => {
    const step = { ...financeStep, integration: finance } as ProcedureInstanceStep;
    const first = {
      id: 'si-1',
      definitionStepId: 's1',
      key: 'B1',
      order: 1,
      name: 'Lập đề nghị',
      status: 'completed',
      currentRoleStage: null,
      assignments: [],
      attributes: [attribute('chi_phi', 'money'), attribute('ghi_chu', 'text')],
    } as unknown as ProcedureInstanceStep;
    const instance = {
      id: 'i1',
      steps: [first, step],
      path: [
        { stepInstanceId: 'si-1', enteredAt: '2026-12-01T00:00:00.000Z' },
        { stepInstanceId: 'si-2', enteredAt: '2026-12-01T00:01:00.000Z' },
      ],
      flow: { attributes: [attribute('phi', 'number'), attribute('ty_le', 'percent')], gateways: [] },
      attributeValues: Object.fromEntries(
        Object.entries(values).map(([key, value]) => [key, { value, enteredBy: 'u1', enteredAt: '2026-12-01T00:00:00.000Z' }]),
      ),
      activity: [],
    } as unknown as ProcedureInstance;
    return { instance, step };
  };

  const amountOf = (finance: ProcedureStepIntegration, values: Parameters<typeof instanceWith>[1]) => {
    const { instance, step } = instanceWith(finance, values);
    return resolveFinanceVoucherValues(instance, step).amount;
  };

  it('tính công thức trên thuộc tính cấp quy trình và cấp bước', () => {
    const values = {
      'step:s1:chi_phi': { type: 'money' as const, value: 1_000_000 },
      'process:phi': { type: 'number' as const, value: 50_000 },
      'process:ty_le': { type: 'percent' as const, value: 10 },
    };
    expect(amountOf(integration({ formulas: { amount: '[B1.chi_phi] * (1 + [ty_le] / 100) + [phi]' } }), values)).toBe(1_150_000);
  });

  it('có hàm làm tròn: round([B1.chi_phi] / 3, 0)', () => {
    const values = { 'step:s1:chi_phi': { type: 'money' as const, value: 1234567 } };
    expect(amountOf(integration({ formulas: { amount: 'round([B1.chi_phi] / 3, 0)' } }), values)).toBe(411522);
  });

  it('công thức thắng ánh xạ cùng trường', () => {
    const values = {
      'step:s1:chi_phi': { type: 'money' as const, value: 100 },
      'process:phi': { type: 'number' as const, value: 7 },
    };
    expect(
      amountOf(integration({ mapping: { amount: 'step:s1:chi_phi' }, formulas: { amount: '[phi] * 2' } }), values),
    ).toBe(14);
  });

  it('không tính ra (biến trống, chia 0): số tiền gửi đi là null', () => {
    expect(amountOf(integration({ formulas: { amount: '[B1.chi_phi] * 2' } }), {})).toBeNull();
    const values = { 'step:s1:chi_phi': { type: 'money' as const, value: 5 }, 'process:phi': { type: 'number' as const, value: 0 } };
    expect(amountOf(integration({ formulas: { amount: '[B1.chi_phi] / [phi]' } }), values)).toBeNull();
  });

  it('bước chưa đi qua hoặc biến lạ: null, không đọc nhầm giá trị', () => {
    const values = { 'step:s9:chi_phi': { type: 'money' as const, value: 5 } };
    expect(amountOf(integration({ formulas: { amount: '[B9.chi_phi]' } }), values)).toBeNull();
  });

  it('không có công thức: vẫn lấy theo ánh xạ như trước (hồi quy)', () => {
    const values = { 'step:s1:chi_phi': { type: 'money' as const, value: 321 } };
    expect(amountOf(integration({ mapping: { amount: 'step:s1:chi_phi' } }), values)).toBe(321);
  });
});
