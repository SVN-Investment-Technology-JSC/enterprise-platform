import {
  DEFAULT_BUSINESS_PLAN_COST_KINDS,
  DEFAULT_BUSINESS_PLAN_PROCESS_SETTINGS as DEFAULTS,
  type BusinessPlanProcessSettings,
} from '@enterprise-platform/contracts-crm';
import {
  normalizeBusinessPlanProcessSettings,
  parseStoredBusinessPlanProcessSettings,
  resolveBusinessPlanGate,
  type BusinessPlanGateInput,
} from './business-plan-process.js';

const TYPE = '40000000-0000-4000-8000-0000000000aa';
const save = (change: Record<string, unknown>, current: BusinessPlanProcessSettings = DEFAULTS) =>
  normalizeBusinessPlanProcessSettings({ ...DEFAULTS, ...change }, current);
const codeOf = (change: Record<string, unknown>) => {
  try {
    save(change);
    return null;
  } catch (error) {
    return (error as { code: string }).code;
  }
};

describe('normalizeBusinessPlanProcessSettings', () => {
  it('giữ nguyên cấu hình mặc định và chuẩn hoá số, mã loại báo giá', () => {
    expect(save({})).toEqual(DEFAULTS);
    expect(save({ requiredQuoteTypeIds: [TYPE.toUpperCase()], requiredMinAmount: '', minMarginPercent: '-12.5' })).toMatchObject({
      requiredQuoteTypeIds: [TYPE],
      requiredMinAmount: null,
      minMarginPercent: -12.5,
    });
  });

  it('từ chối giá trị sai', () => {
    expect(codeOf({ mode: 'ALWAYS' })).toBe('INVALID_MODE');
    expect(codeOf({ requiredQuoteTypeIds: ['abc'] })).toBe('INVALID_QUOTE_TYPES');
    expect(codeOf({ requiredQuoteTypeIds: [TYPE, TYPE] })).toBe('INVALID_QUOTE_TYPES');
    expect(codeOf({ requiredMinAmount: -1 })).toBe('INVALID_NUMBER');
    expect(codeOf({ minMarginPercent: 101 })).toBe('INVALID_NUMBER');
    expect(codeOf({ minMarginPercent: 1.234 })).toBe('INVALID_NUMBER');
    expect(codeOf({ costKinds: [] })).toBe('INVALID_COST_KINDS');
    const [first] = DEFAULT_BUSINESS_PLAN_COST_KINDS;
    expect(codeOf({ costKinds: [...DEFAULT_BUSINESS_PLAN_COST_KINDS, first] })).toBe('INVALID_COST_KINDS');
    expect(codeOf({ costKinds: DEFAULT_BUSINESS_PLAN_COST_KINDS.map((kind) => ({ ...kind, active: false })) })).toBe('INVALID_COST_KINDS');
    for (const bad of [{ code: 'a', label: 'x' }, { code: 'NEW', label: '  ' }, { code: 'NEW', label: 'x'.repeat(101) }]) {
      expect(codeOf({ costKinds: [...DEFAULT_BUSINESS_PLAN_COST_KINDS, { treatment: 'COST', active: true, ...bad }] })).toBe('INVALID_COST_KIND');
    }
  });

  it('loại đã có: chỉ tắt được, không xoá, không đổi cách tính', () => {
    expect(codeOf({ costKinds: DEFAULT_BUSINESS_PLAN_COST_KINDS.slice(1) })).toBe('COST_KIND_REMOVED');
    expect(codeOf({ costKinds: DEFAULT_BUSINESS_PLAN_COST_KINDS.map((kind) => ({ ...kind, treatment: 'EXTERNAL' })) })).toBe('COST_KIND_TREATMENT');
    const off = DEFAULT_BUSINESS_PLAN_COST_KINDS.map((kind, index) => ({ ...kind, active: index > 0 }));
    expect(save({ costKinds: off }).costKinds[0].active).toBe(false);
  });
});

describe('parseStoredBusinessPlanProcessSettings', () => {
  it('rỗng hoặc hỏng hoàn toàn: mặc định, không ném', () => {
    for (const value of [null, 'x', 5, {}]) expect(parseStoredBusinessPlanProcessSettings(value)).toEqual(DEFAULTS);
  });

  it('một phần hỏng không làm mất quy định bắt buộc', () => {
    const parsed = parseStoredBusinessPlanProcessSettings({ ...DEFAULTS, mode: 'REQUIRED', minMarginPercent: 'x', costKinds: [{ code: '?' }] });
    expect(parsed).toMatchObject({ mode: 'REQUIRED', minMarginPercent: null, costKinds: DEFAULT_BUSINESS_PLAN_COST_KINDS });
  });
});

describe('resolveBusinessPlanGate', () => {
  const gate = (change: Partial<BusinessPlanGateInput> = {}, settings: Partial<BusinessPlanProcessSettings> = {}) =>
    resolveBusinessPlanGate({
      settings: { ...DEFAULTS, mode: 'REQUIRED', ...settings },
      quoteTypeId: TYPE,
      amountBeforeVat: 100,
      planStatus: null,
      hasApprovedBaseline: false,
      deviationExceeded: false,
      hasOwnFlow: false,
      ...change,
    });

  it('mặc định (tuỳ chọn): không bắt buộc, PAKD đang soạn đi kèm báo giá như trước', () => {
    expect(gate({ planStatus: 'DRAFT' }, { mode: 'OPTIONAL' })).toEqual({ required: false, draftAttachable: true, blocker: null });
    expect(gate({}, { mode: 'OPTIONAL' }).blocker).toBeNull();
    expect(gate({ planStatus: 'PENDING' }, { mode: 'OPTIONAL' }).blocker?.code).toBe('PLAN_PENDING');
    expect(gate({ planStatus: 'REJECTED' }, { mode: 'OPTIONAL' }).blocker?.code).toBe('PLAN_REJECTED');
  });

  it('không dùng: không chặn gì', () => {
    expect(gate({ planStatus: 'REJECTED', hasOwnFlow: true }, { mode: 'OFF' })).toEqual({ required: false, draftAttachable: false, blocker: null });
  });

  it('áp theo loại báo giá và ngưỡng giá trị (bằng ngưỡng thì áp)', () => {
    expect(gate().required).toBe(true);
    expect(gate({}, { requiredQuoteTypeIds: [TYPE] }).required).toBe(true);
    expect(gate({ quoteTypeId: null }, { requiredQuoteTypeIds: [TYPE] }).required).toBe(false);
    expect(gate({}, { requiredMinAmount: 100 }).required).toBe(true);
    expect(gate({}, { requiredMinAmount: 101 })).toMatchObject({ required: false, blocker: null, draftAttachable: false });
  });

  it('bắt buộc: chỉ qua khi có phương án đã duyệt còn khớp', () => {
    expect(gate().blocker?.code).toBe('PLAN_REQUIRED');
    expect(gate({ planStatus: 'DRAFT', hasApprovedBaseline: true }).blocker?.code).toBe('PLAN_REQUIRED');
    expect(gate({ planStatus: 'PENDING' }).blocker?.code).toBe('PLAN_PENDING');
    expect(gate({ planStatus: 'REJECTED' }).blocker?.code).toBe('PLAN_REJECTED');
    expect(gate({ planStatus: 'APPROVED', hasApprovedBaseline: true }).blocker).toBeNull();
    expect(gate({ hasApprovedBaseline: true }).blocker).toBeNull();
    expect(gate({ planStatus: 'APPROVED', hasApprovedBaseline: true, deviationExceeded: true }).blocker?.message).toContain('lập lại');
    expect(gate({ hasApprovedBaseline: true, deviationExceeded: true }).blocker?.code).toBe('PLAN_OUTDATED');
  });

  it('có luồng duyệt PAKD riêng: bản đang soạn không đi kèm báo giá, kể cả khi tuỳ chọn', () => {
    expect(gate({ planStatus: 'DRAFT', hasOwnFlow: true }, { mode: 'OPTIONAL' })).toMatchObject({
      draftAttachable: false,
      blocker: { code: 'PLAN_OWN_FLOW' },
    });
  });
});
