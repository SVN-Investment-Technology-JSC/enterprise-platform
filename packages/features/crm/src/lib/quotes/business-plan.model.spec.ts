import { DEFAULT_BUSINESS_PLAN_COST_KINDS } from '@enterprise-platform/contracts-crm';
import { buildPlanLines, copySourceVersion, costKindOptions, draftFigures, draftTotal, externalCostTotal, minMarginVerdict, newLineKind, planActions, planConflictMessage, planDirty, planReasons } from './business-plan.model';

const draft = (amount: string, kind: 'DISCOUNT' | 'OTHER' = 'OTHER', description = '') => ({ key: amount, kind, description, amount });
const admin = { isTenantAdmin: false, canWriteQuote: true, canApproveQuote: false };

describe('business-plan.model', () => {
  it('buildPlanLines kiểm số tiền và bỏ mô tả rỗng', () => {
    expect(buildPlanLines([draft('1.000.000', 'DISCOUNT', ' tặng ')])).toEqual({
      ok: true,
      lines: [{ kind: 'DISCOUNT', description: 'tặng', amount: 1000000 }],
    });
    expect(buildPlanLines([draft('')])).toEqual({ ok: false, message: 'Dòng 1: nhập số tiền hợp lệ.' });
    expect(buildPlanLines([draft('-5')])).toEqual({ ok: false, message: 'Dòng 1: số tiền không được âm.' });
    expect(buildPlanLines([draft('1e20')]).ok).toBe(false);
  });

  it('draftTotal bỏ dòng không hợp lệ', () => {
    expect(draftTotal([draft('100'), draft('x'), draft('50')])).toBe(150);
  });

  it('planDirty nhận ra thay đổi', () => {
    const plan = { note: null, lines: [{ id: 'a', lineNo: 1, kind: 'OTHER' as const, description: null, amount: 100 }] };
    expect(planDirty(plan, [draft('100')], '')).toBe(false);
    expect(planDirty(plan, [draft('200')], '')).toBe(true);
    expect(planDirty(plan, [draft('100')], 'ghi chú')).toBe(true);
  });

  it('planActions theo quyền, trạng thái và người trình', () => {
    expect(planActions({ status: 'DRAFT', editable: true, submittedBy: null }, admin)).toEqual(['save', 'submit']);
    expect(planActions({ status: 'APPROVED', editable: false, submittedBy: 'u1' }, admin)).toEqual([]);
    const approver = { isTenantAdmin: false, canWriteQuote: false, canApproveQuote: true };
    expect(planActions({ status: 'PENDING', editable: false, submittedBy: 'u1' }, approver, 'u2')).toEqual(['approve', 'reject']);
    expect(planActions({ status: 'PENDING', editable: false, submittedBy: 'u1' }, approver, 'u1')).toEqual([]);
  });

  it('planReasons chỉ giữ lý do PAKD', () => {
    const list = [
      { code: 'MARGIN', message: 'a' },
      { code: 'PLAN_DEVIATION', message: 'b' },
      { code: 'BUSINESS_PLAN', message: 'c' },
    ];
    expect(planReasons(list).map((r) => r.code)).toEqual(['PLAN_DEVIATION', 'BUSINESS_PLAN']);
    expect(planReasons(null)).toEqual([]);
  });

  it('copySourceVersion lấy phiên bản trước gần nhất', () => {
    expect(copySourceVersion([1, 2, 3], 3)).toBe(2);
    expect(copySourceVersion([1], 1)).toBeUndefined();
  });

  it('planConflictMessage báo tiếng Việt khi 409', () => {
    expect(planConflictMessage({ statusCode: 409, message: 'x' }, 'f')).toContain('vừa được người khác thay đổi');
    expect(planConflictMessage({ statusCode: 400, message: 'Sai' }, 'f')).toBe('Sai');
    expect(planConflictMessage({}, 'f')).toBe('f');
  });
});

describe('loại chi phí và lợi nhuận tối thiểu theo cấu hình', () => {
  const kinds = [
    ...DEFAULT_BUSINESS_PLAN_COST_KINDS,
    { code: 'OLD', label: 'Loại cũ', treatment: 'COST', active: false },
  ] as const;

  it('loại đã tắt chỉ có ở dòng đang dùng nó', () => {
    expect(costKindOptions(kinds).map((option) => option.value)).not.toContain('OLD');
    expect(costKindOptions(kinds, 'OLD')).toContainEqual({ value: 'OLD', label: 'Loại cũ (đã tắt)' });
  });

  it('chưa cấu hình: dòng mới là Chi phí khác, không có đối ngoại, không xét mức tối thiểu', () => {
    expect(newLineKind(DEFAULT_BUSINESS_PLAN_COST_KINDS)).toBe('OTHER');
    expect(externalCostTotal([{ key: '1', kind: 'OTHER', description: '', amount: '10' }], DEFAULT_BUSINESS_PLAN_COST_KINDS)).toBeUndefined();
    expect(minMarginVerdict(5, null)).toBeUndefined();
  });

  it('đang nhập: lợi nhuận, tỷ suất theo số đang gõ; thiếu giá vốn thì tỷ suất vẫn rỗng', () => {
    const saved = { grossAmount: 1000, revenue: 1000, goodsCost: 200, discountAmount: 0, extraCostTotal: 0, totalCost: 200, profit: 800, marginPercent: 80, discountPercent: 0 };
    expect(draftFigures(saved, 750)).toMatchObject({ extraCostTotal: 750, totalCost: 950, profit: 50, marginPercent: 5 });
    expect(draftFigures({ ...saved, marginPercent: null }, 750).marginPercent).toBeNull();
  });

  it('mức tối thiểu: bằng mức là đảm bảo', () => {
    expect(minMarginVerdict(10, 10)).toEqual({ ok: true, text: 'Đảm bảo lợi nhuận tối thiểu 10%' });
    expect(minMarginVerdict(9, 10)?.ok).toBe(false);
    expect(minMarginVerdict(null, 10)).toBeUndefined();
  });

  it('mức tối thiểu: chưa nhập chi phí nào thì chưa kết luận, không báo đảm bảo', () => {
    expect(minMarginVerdict(100, 10, 0)?.ok).toBeNull();
    expect(minMarginVerdict(100, 10, 0)?.text).toContain('Chưa nhập chi phí nào');
  });
});
